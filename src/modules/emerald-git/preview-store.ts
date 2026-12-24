import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { GitExportPlanItem, GitImportPlanItem, GitSyncConflict } from '../../shared/emerald/git.js'

export interface PreviewRecordBase {
  readonly tokenHash: string
  readonly principalId: string
  readonly profileId: string
  readonly projectId: string
  readonly profileVersion: string
  readonly planHash: string
  readonly fenceDigest: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly consumed: boolean
}
export interface ExportPreviewRecord extends PreviewRecordBase {
  readonly kind: 'export'
  readonly manifestRevision: number
  readonly items: readonly GitExportPlanItem[]
  readonly conflicts: readonly GitSyncConflict[]
  readonly expectedWorktreeStates: Readonly<Record<string, { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }>>
}
export interface ImportPreviewRecord extends PreviewRecordBase {
  readonly kind: 'import'
  readonly manifestRevision: number
  readonly worktreeSnapshotHash: string
  readonly conflicts: readonly GitSyncConflict[]
  readonly items: readonly GitImportPlanItem[]
  readonly candidateHashes: Readonly<Record<string, string>>
}
export type GitPreviewRecord = ExportPreviewRecord | ImportPreviewRecord

export interface GitPreviewStore {
  put(record: Omit<GitPreviewRecord, 'tokenHash'>, randomBytes: (n: number) => Uint8Array, now: string, ctx: CorrelationContext): Outcome<{ token: string; record: GitPreviewRecord }>
  consume(input: { token: string; kind: 'export' | 'import'; expectedFenceDigest: string; now: string; ctx: CorrelationContext }): Outcome<GitPreviewRecord>
  clear(): void
}

const TOKEN_RE = /^[0-9a-f]{64}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
function validIso(v: unknown): v is string { return typeof v === 'string' && ISO_RE.test(v) && Number.isFinite(Date.parse(v)) }
function sha256(s: string): string { return createHash('sha256').update(s, 'utf8').digest('hex') }
function ctxOf(ctx: CorrelationContext): CorrelationContext {
  const extra = ctx as any
  return { correlationId: typeof ctx?.correlationId === 'string' ? ctx.correlationId : 'unknown' }
}

export class InMemoryGitPreviewStore implements GitPreviewStore {
  private readonly records = new Map<string, GitPreviewRecord>()

  put(record: Omit<GitPreviewRecord, 'tokenHash'>, randomBytes: (n: number) => Uint8Array, now: string, ctx: CorrelationContext): Outcome<{ token: string; record: GitPreviewRecord }> {
    if (typeof record?.principalId !== 'string' || record.principalId.length === 0 || record.principalId.length > 128) {
      return refuse('InvalidArgument', ctxOf(ctx), { field: '/principalId', detail: 'issuer principalId required' })
    }
    if (!validIso(now)) return refuse('InternalError', ctxOf(ctx), { field: '/clock', detail: 'clock unavailable' })
    if (!validIso(record.issuedAt) || !validIso(record.expiresAt)) return refuse('InvalidArgument', ctxOf(ctx), { field: '/expiresAt', detail: 'invalid preview timestamps' })
    if (Date.parse(record.expiresAt) <= Date.parse(now)) return refuse('InvalidArgument', ctxOf(ctx), { field: '/expiresAt', detail: 'preview expiry must be after issue time' })
    // Evict expired records only; live records are never evicted.
    for (const [k, r] of this.records) {
      if (Date.parse(now) >= Date.parse(r.expiresAt)) this.records.delete(k)
    }
    if (this.records.size >= limitValue('MAX_ACTIVE_GIT_PREVIEWS')) {
      return refuse('RateLimited', ctxOf(ctx), { subject: 'git-preview-store', field: '/previewStore', detail: 'live preview capacity reached' })
    }
    let bytes: Uint8Array
    try { bytes = randomBytes(32) } catch { return refuse('InternalError', ctxOf(ctx), { field: '/previewToken', detail: 'CSPRNG unavailable' }) }
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return refuse('InternalError', ctxOf(ctx), { field: '/previewToken', detail: 'CSPRNG invalid output' })
    const token = Buffer.from(bytes).toString('hex')
    if (!TOKEN_RE.test(token)) return refuse('InternalError', ctxOf(ctx), { field: '/previewToken', detail: 'CSPRNG invalid token' })
    const tokenHash = sha256(token)
    const full: GitPreviewRecord = { ...record, tokenHash, consumed: false } as GitPreviewRecord
    this.records.set(tokenHash, full)
    return ok({ token, record: full })
  }

  consume(input: { token: string; kind: 'export' | 'import'; expectedFenceDigest: string; now: string; ctx: CorrelationContext }): Outcome<GitPreviewRecord> {
    const ctx = ctxOf(input.ctx)
    if (typeof input.token !== 'string' || !TOKEN_RE.test(input.token)) return refuse('InvalidArgument', ctx, { field: '/previewToken', detail: 'preview token must be 64 lowercase hex' })
    if (!validIso(input.now)) return refuse('InternalError', ctx, { field: '/clock', detail: 'clock unavailable' })
    const hash = sha256(input.token)
    const record = this.records.get(hash)
    if (!record || record.consumed) return refuse('CascadePreviewRequired', ctx, { subject: hash.slice(0, 16), field: '/previewToken', detail: 'unknown or consumed preview token' })
    const issuer = typeof (input.ctx as any)?.actor === 'string' && (input.ctx as any).actor.length > 0 ? (input.ctx as any).actor : typeof (input.ctx as any)?.principal === 'string' ? (input.ctx as any).principal : ''
    if (issuer.length === 0 || record.principalId !== issuer) {
      // Issuer record is untouched on cross-principal attempt.
      return refuse('NotAuthorized', ctx, { subject: hash.slice(0, 16), field: '/previewToken', detail: 'preview token belongs to another principal' })
    }
    const failAndConsume = (detail: string, field = '/previewToken'): Outcome<never> => {
      this.records.delete(hash)
      return refuse('ConflictError', ctx, { subject: hash.slice(0, 16), field, detail })
    }
    if (record.kind !== input.kind) return failAndConsume('preview token kind mismatch')
    if (Date.parse(input.now) >= Date.parse(record.expiresAt)) return failAndConsume('preview token expired')
    if (record.fenceDigest !== input.expectedFenceDigest) return failAndConsume('preview fence binding mismatch')
    // Atomic single-use consume before returning.
    this.records.delete(hash)
    return ok({ ...record, consumed: true })
  }

  clear(): void { this.records.clear() }
  size(): number { return this.records.size }
  get(token: string): GitPreviewRecord | undefined { return this.records.get(sha256(token)) }
}

export function createGitPreviewStore(): InMemoryGitPreviewStore { return new InMemoryGitPreviewStore() }
