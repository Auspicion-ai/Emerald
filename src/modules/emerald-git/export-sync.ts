import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, FileDocumentView, FileSummary, ProjectHandle } from '../../shared/emerald/ports.js'
import {
  validateGitChangedEvent,
  validateGitExportPreviewResult,
  type GitExportApplyResult,
  GitExportPlanItem,
  GitExportPreviewResult,
  GitProfileCatalog,
  GitProfileRootResolver,
  GitSyncConflict
} from '../../shared/emerald/git.js'
import type { ExportPreviewRecord, GitPreviewStore } from './preview-store.js'
import type { ResolvedGitProfile } from './profiles.js'
import { resolveProfileForOperation } from './profiles.js'
import type { LimitOverrides, EventBus } from './events-types.js'
import { emitEvent } from './events-types.js'
import { runWithProfileLease, type ProfileLockManager } from './locks.js'
import { isPathInManagedScope } from './path-jail.js'

export type GitSyncStore = Pick<CodeStorePort, 'getProject' | 'listFiles' | 'getFileDocument' | 'getFencedFileDocument' | 'getFileDocuments' | 'readDocumentNode' | 'subscribeChanges'>
export type GitPortPick = import('../../shared/emerald/git.js').GitPort

export interface GitSyncDeps {
  readonly port: GitPortPick
  readonly store: GitSyncStore
  readonly graph: CodeGraphPort
  readonly profiles: GitProfileCatalog
  readonly rootResolver: GitProfileRootResolver
  readonly previews: GitPreviewStore
  readonly events?: EventBus
  readonly clock: ClockPort
  readonly randomBytes: (n: number) => Uint8Array
  readonly limits?: LimitOverrides
  readonly locks?: ProfileLockManager
}

function limitOf(deps: { readonly limits?: LimitOverrides }, key: string): number {
  const v = deps.limits?.[key]
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  return limitValue(key)
}
function sha256Hex(v: string): string { return createHash('sha256').update(v, 'utf8').digest('hex') }
function principalOf(ctx: any): string { return typeof ctx?.actor === 'string' ? ctx.actor : typeof ctx?.principal === 'string' ? ctx.principal : '' }
function fenceDigestOf(ctx: any): string {
  const f = ctx?.fence
  return f && f.active === true && typeof f.fenceDigest === 'string' ? f.fenceDigest : 'inactive'
}

interface ExportPlan {
  readonly profile: ResolvedGitProfile
  readonly project: ProjectHandle
  readonly items: readonly GitExportPlanItem[]
  readonly conflicts: readonly GitSyncConflict[]
  readonly expectedWorktreeStates: Readonly<Record<string, { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }>>
  readonly contents: ReadonlyMap<string, { readonly text: string; readonly sha256: string }>
  readonly manifestRevision: number
  readonly planHash: string
}

function computeExportPlanHash(profileId: string, profileVersion: string, projectId: string, manifestRevision: number, items: readonly GitExportPlanItem[], conflicts: readonly GitSyncConflict[], expected: Record<string, unknown>): string {
  return sha256Hex(canonicalJsonString({ profileId, profileVersion, projectId, manifestRevision, items, conflicts, expectedWorktreeStates: expected }))
}

async function buildExportPlan(profile: ResolvedGitProfile, ctx: CorrelationContext, deps: GitSyncDeps): Promise<Outcome<ExportPlan>> {
  const pid = profile.record.profileId
  const projectId = profile.record.projectId
  const project = await deps.store.getProject({ projectId, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any)
  if (!project.ok) return project
  const files = await deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any)
  if (!files.ok) return files
  if (files.value.length > limitOf(deps, 'MAX_PROJECT_FILES')) return refuse('TooManyFiles', ctx, { subject: profile.record.projectId, field: '/files', detail: 'project file count exceeds MAX_PROJECT_FILES' })
  const docIds = files.value.map((f) => f.documentId)
  const docs = docIds.length > 0 ? await deps.store.getFileDocuments({ documentIds: docIds, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any) : ok([] as FileDocumentView[])
  if (!docs.ok) return docs
  const docByPath = new Map<string, { summary: FileSummary; doc: FileDocumentView }>()
  for (const doc of docs.value) {
    const summary = files.value.find((f) => f.documentId === doc.documentId)
    if (summary) docByPath.set(summary.path, { summary, doc })
  }
  const listed = await deps.port.listFiles({ profileId: pid, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) })
  if (!listed.ok) return listed
  if (listed.value.truncated) return refuse('OversizeInput', ctx, { subject: pid, field: '/files', detail: 'MAX_GIT_FILES exceeded' })
  const worktreeByPath = new Map(listed.value.files.map((f) => [f.path, f]))
  const status = await deps.port.status({ profileId: pid, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) })
  if (!status.ok) return status
  const statusByPath = new Map(status.value.entries.map((e) => [e.path, e]))

  const items: GitExportPlanItem[] = []
  const expected: Record<string, { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }> = {}
  const contents = new Map<string, { readonly text: string; readonly sha256: string }>()
  const conflicts: GitSyncConflict[] = []

  const managedFiles = files.value
    .filter((s) => s.path.split('/').every((seg) => seg.toLowerCase() !== '.git'))
    .filter((s) => isPathInManagedScope(profile.record, s.path))
    .sort((a, b) => a.path.localeCompare(b.path))

  if (managedFiles.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })

  for (const summary of managedFiles) {
    const entry = docByPath.get(summary.path)
    if (!entry) return refuse('GraphInvalid', ctx, { subject: summary.documentId, field: '/graph', detail: 'source document missing' })
    const validated = deps.graph.validateGraph({ graph: entry.doc.graph, correlationId: ctx.correlationId })
    if (!validated.ok) return validated as Outcome<never>
    const compiled = deps.graph.compileExport({ graph: validated.value.graph, revision: entry.doc.revision, correlationId: ctx.correlationId })
    if (!compiled.ok) return compiled as Outcome<never>
    if (compiled.value.text.includes('\r')) return refuse('SchemaMismatch', ctx, { subject: summary.documentId, field: '/export', detail: 'compiled export must be canonical LF' })
    if (Buffer.byteLength(compiled.value.text, 'utf8') > limitOf(deps, 'MAX_EXPORT_BYTES')) return refuse('OversizeInput', ctx, { subject: summary.documentId, field: '/export', detail: 'MAX_EXPORT_BYTES exceeded' })
    if (compiled.value.lineCount > limitOf(deps, 'MAX_SOURCE_FILE_LINES')) return refuse('OversizeInput', ctx, { subject: summary.documentId, field: '/export', detail: 'MAX_SOURCE_FILE_LINES exceeded' })
    const exportSha = sha256Hex(compiled.value.text)
    if (compiled.value.sha256 !== exportSha) return refuse('ExportFailed', ctx, { subject: summary.documentId, field: '/export', detail: 'compiled export digest mismatch' })
    const existing = worktreeByPath.get(summary.path)
    let action: 'create' | 'overwrite' | 'unchanged'
    let expectedWorktreeSha256: string | undefined
    if (!existing) {
      action = 'create'
      expected[summary.path] = { kind: 'absent' }
    } else {
      const read = await deps.port.readFile({ profileId: pid, path: summary.path, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) })
      if (!read.ok) return read
      expectedWorktreeSha256 = read.value.sha256
      expected[summary.path] = { kind: 'sha256', sha256: read.value.sha256 }
      action = read.value.sha256 === exportSha ? 'unchanged' : 'overwrite'
    }
    const dirty = statusByPath.get(summary.path)
    if (action !== 'unchanged' && dirty && (dirty.conflict || dirty.indexStatus !== 'unmodified' || dirty.worktreeStatus !== 'unmodified')) {
      return refuse('GitWorktreeDirty', ctx, { subject: pid, field: '/worktree', detail: 'planned export target has local Git changes' })
    }
    items.push({
      path: summary.path,
      documentId: summary.documentId,
      baseRevision: entry.doc.revision,
      graphHash: validated.value.graphHash,
      exportSha256: exportSha,
      lineCount: compiled.value.lineCount,
      ...(expectedWorktreeSha256 !== undefined ? { expectedWorktreeSha256 } : {}),
      action
    })
    contents.set(summary.path, { text: compiled.value.text, sha256: exportSha })
  }
  if (items.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })
  const planHash = computeExportPlanHash(pid, profile.record.profileVersion, projectId, project.value.revision, items, conflicts, expected)
  return ok({ profile: profile, project: project.value, items, conflicts, expectedWorktreeStates: expected, contents, manifestRevision: project.value.revision, planHash })
}

export interface GitSyncContext extends CorrelationContext {
  readonly requestId?: string
  readonly actor?: string
  readonly principal?: string
  readonly fence?: { readonly active?: boolean; readonly fenceDigest?: string }
}

export async function previewExport(profileId: string, ctx: GitSyncContext, deps: GitSyncDeps): Promise<Outcome<GitExportPreviewResult>> {
  try {
    const resolved = resolveProfileForOperation(deps.profiles, deps.rootResolver, profileId, ctx)
    if (!resolved.ok) return resolved as Outcome<never>
    const plan = await buildExportPlan(resolved.value, ctx, deps)
    if (!plan.ok) return plan as Outcome<never>
    if (!plan.value.items.some((i) => i.action !== 'unchanged') && plan.value.conflicts.length === 0) {
      return refuse('NoChanges', ctx, { subject: profileId, field: '/items', detail: 'all managed exports unchanged' })
    }
    const now = deps.clock.now()
    const issuedMs = Date.parse(now)
    if (!Number.isFinite(issuedMs)) return refuse('InternalError', ctx, { subject: profileId, field: '/clock', detail: 'clock unavailable' })
    const expiresAt = new Date(issuedMs + limitOf(deps, 'MAX_GIT_PREVIEW_AGE_MS')).toISOString()
    const record: Omit<ExportPreviewRecord, 'tokenHash'> = {
      principalId: principalOf(ctx),
      profileId,
      projectId: resolved.value.record.projectId,
      profileVersion: resolved.value.record.profileVersion,
      planHash: plan.value.planHash,
      fenceDigest: fenceDigestOf(ctx),
      issuedAt: now,
      expiresAt,
      consumed: false,
      kind: 'export',
      manifestRevision: plan.value.manifestRevision,
      items: plan.value.items,
      conflicts: plan.value.conflicts,
      expectedWorktreeStates: plan.value.expectedWorktreeStates
    }
    const put = deps.previews.put(record, deps.randomBytes, now, ctx)
    if (!put.ok) return put as Outcome<never>
    const result = {
      profileId,
      projectId: resolved.value.record.projectId,
      profileVersion: resolved.value.record.profileVersion,
      planHash: plan.value.planHash,
      items: plan.value.items,
      conflicts: plan.value.conflicts,
      previewToken: put.value.token,
      expiresAt,
      correlationId: ctx.correlationId
    }
    const validatedResult = validateGitExportPreviewResult(result, ctx)
    if (!validatedResult.ok) return refuse('InternalError', ctx, { subject: profileId, field: validatedResult.refusal.field, detail: 'invalid export preview result' })
    return ok(validatedResult.value)
  } catch {
    return refuse('InternalError', ctx, { subject: profileId, detail: 'export preview failed' })
  }
}

function emitChanged(deps: GitSyncDeps, ctx: GitSyncContext, profileId: string, projectId: string, operation: 'export-apply', changedCount: number, headCommit?: string): void {
  const payload = {
    event: 'emerald.git.changed' as const,
    profileId,
    projectId,
    operation,
    ...(headCommit !== undefined ? { headCommit } : {}),
    changedCount,
    correlationId: ctx.correlationId,
    ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
    at: deps.clock.now()
  }
  const validated = validateGitChangedEvent(payload, ctx)
  if (!validated.ok) return
  emitEvent(deps.events, 'emerald.git.changed', validated.value, { quiet: true })
}

export async function applyExport(previewToken: string, ctx: GitSyncContext, deps: GitSyncDeps, profileIdHint?: string): Promise<Outcome<GitExportApplyResult> & { readonly writtenCount?: number }> {
  try {
    const now = deps.clock.now()
    if (!Number.isFinite(Date.parse(now))) return refuse('InternalError', ctx, { subject: profileIdHint ?? 'export', field: '/clock', detail: 'clock unavailable' })
    const consumed = deps.previews.consume({ token: previewToken, kind: 'export', expectedFenceDigest: fenceDigestOf(ctx), now, ctx })
    if (!consumed.ok) return consumed as any
    const rec = consumed.value as ExportPreviewRecord
    const profileId = profileIdHint ?? rec.profileId
    const resolved = resolveProfileForOperation(deps.profiles, deps.rootResolver, profileId, ctx)
    if (!resolved.ok) return resolved as any
    if (resolved.value.record.profileVersion !== rec.profileVersion || resolved.value.record.projectId !== rec.projectId) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/profileVersion', detail: 'profile changed since preview' })
    }
    if (resolved.value.record.readOnly) return refuse('ReadOnlyProject', ctx, { subject: profileId, field: '/profileId', detail: 'profile is read-only' })
    const runApply = async (): Promise<Outcome<GitExportApplyResult> & { readonly writtenCount?: number }> => {
    const plan = await buildExportPlan(resolved.value, ctx, deps)
    if (!plan.ok) return plan as any
    if (plan.value.planHash !== rec.planHash || plan.value.manifestRevision !== rec.manifestRevision) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/planHash', detail: 'export plan drifted since preview' })
    }
    if (canonicalJsonString(plan.value.items) !== canonicalJsonString(rec.items) || canonicalJsonString(plan.value.expectedWorktreeStates) !== canonicalJsonString(rec.expectedWorktreeStates)) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/planHash', detail: 'export plan drifted since preview' })
    }
    if (plan.value.conflicts.length > 0 || rec.conflicts.length > 0) return refuse('ConflictError', ctx, { subject: profileId, field: '/conflicts', detail: 'export preview has conflicts' })
    const writes = plan.value.items.filter((i) => i.action !== 'unchanged').sort((a, b) => a.path.localeCompare(b.path))
    const unchangedPaths = plan.value.items.filter((i) => i.action === 'unchanged').map((i) => i.path).sort()
    const writtenPaths: string[] = []
    const failPartial = (out: Outcome<GitExportApplyResult>): Outcome<GitExportApplyResult> & { readonly writtenCount?: number } => {
      const anyOut: any = { ...out }
      if (writtenPaths.length > 0) {
        anyOut.writtenCount = writtenPaths.length
        emitChanged(deps, ctx, profileId, rec.projectId, 'export-apply', writtenPaths.length)
      }
      return anyOut
    }
    try {
      for (const item of writes) {
        const content = plan.value.contents.get(item.path)
        if (!content) return failPartial(refuse('InternalError', ctx, { subject: profileId, detail: 'planned export content missing' }))
        const guard = item.action === 'create' ? { kind: 'absent' as const } : { kind: 'sha256' as const, sha256: item.expectedWorktreeSha256 ?? '' }
        const write = await deps.port.writeFile({
          profileId,
          path: item.path,
          text: content.text,
          guard,
          correlationId: ctx.correlationId,
          ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
          ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
        })
        if (!write.ok) {
          if ((write as any).__written === true) writtenPaths.push(item.path)
          return failPartial(write)
        }
        writtenPaths.push(item.path)
        const verify = await deps.port.readFile({ profileId, path: item.path, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}), ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}) })
        if (!verify.ok) return failPartial(verify)
        if (verify.value.sha256 !== item.exportSha256) {
          return failPartial(refuse('ExportMismatch', ctx, { subject: profileId, field: '/path', detail: 'post-write export digest mismatch' }))
        }
      }
    } catch {
      return failPartial(refuse('InternalError', ctx, { subject: profileId, detail: 'export apply failed after partial write' }))
    }
    emitChanged(deps, ctx, profileId, rec.projectId, 'export-apply', writtenPaths.length)
    return ok({
      profileId,
      projectId: rec.projectId,
      writtenPaths,
      unchangedPaths,
      gnosisAuthorityMutated: false,
      correlationId: ctx.correlationId
    })
    }
    if (!deps.locks) return refuse('InternalError', ctx, { subject: profileId, field: '/locks', detail: 'profile lock manager unavailable' })
    return await runWithProfileLease(deps.locks, profileId, 'exclusive', ctx, runApply)
  } catch {
    return refuse('InternalError', ctx, { subject: profileIdHint ?? 'export', detail: 'export apply failed' })
  }
}

export function isExportPreviewRecord(rec: unknown): rec is ExportPreviewRecord {
  return !!rec && typeof rec === 'object' && (rec as any).kind === 'export'
}

void (null as unknown as Refusal)
