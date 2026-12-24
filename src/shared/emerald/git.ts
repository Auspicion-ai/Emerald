import { CONTRACTS, limitValue } from './canonical.js'
import { createHash } from 'node:crypto'
import { ok, refuse, type CorrelationContext, type Outcome } from './result.js'
import { isPlainObject, validateId, validateIsoUtc, validateProjectPath } from './validate.js'
import type { SourceFileGraph } from './ports.js'

const GM = (CONTRACTS as any).gitManagement as {
  absentGraphHash: string
  pendingDocumentIdPrefix: string
  pendingDocumentIdFormula: string
  reservedAuthorityTagPrefix: string
  reservedAuthorityTagExact: string
  reservedAuthorityTagRule: string
  reservedArgKeys: readonly string[]
}

export const GIT_ABSENT_GRAPH_HASH: string = GM.absentGraphHash
export const GIT_PENDING_DOCUMENT_ID_PREFIX: string = GM.pendingDocumentIdPrefix
export const GIT_PENDING_DOCUMENT_ID_FORMULA: string = GM.pendingDocumentIdFormula
export const GIT_AUTHORITY_TAG_PREFIX: string = GM.reservedAuthorityTagPrefix
export const GIT_AUTHORITY_TAG_EXACT: string = GM.reservedAuthorityTagExact
export const GIT_AUTHORITY_TAG_RULE: string = GM.reservedAuthorityTagRule
export const GIT_RESERVED_ARG_KEYS: readonly string[] = GM.reservedArgKeys

export function isReservedGitAuthorityTag(tag: unknown): boolean {
  return typeof tag === 'string' && (tag === GIT_AUTHORITY_TAG_EXACT || tag.startsWith(GIT_AUTHORITY_TAG_PREFIX))
}

export function gitPendingDocumentId(projectId: string, path: string): string {
  return GIT_PENDING_DOCUMENT_ID_PREFIX + createHash('sha256').update(`${projectId}:${path}`).digest('hex').slice(0, 24)
}

export type GitProfileId = string
export type GitOpaqueRef = string
export type GitBranchName = string
export type GitCommitSha = string
export interface GitCommitAuthor { readonly name: string; readonly email: string }
export interface GitProfileSummary {
  readonly profileId: GitProfileId
  readonly label: string
  readonly projectId: string
  readonly readOnly: boolean
}
export interface GitProfileRecord extends GitProfileSummary {
  readonly worktreeRootRef: GitOpaqueRef
  readonly gitDirRef?: GitOpaqueRef
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedExtensions: readonly string[]
  readonly excludePaths: readonly string[]
  readonly commitAuthor?: GitCommitAuthor
  readonly approvedBy: string
  readonly approvedAt: string
  readonly profileVersion: string
}
export interface GitProfileCatalog {
  list(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]>
  get(profileId: GitProfileId, ctx: CorrelationContext): Outcome<GitProfileRecord>
}
export interface GitRootHandle { readonly opaque: unique symbol }
export interface GitDirHandle { readonly opaque: unique symbol }
export interface GitResolvedProfileRoots {
  readonly root: GitRootHandle
  readonly gitDir?: GitDirHandle
}
export interface GitProfileRootResolver {
  resolve(profile: GitProfileRecord, ctx: CorrelationContext): Outcome<GitResolvedProfileRoots>
  resolveSnapshot(profiles: readonly GitProfileRecord[], ctx: CorrelationContext): Outcome<ReadonlyMap<GitProfileId, GitResolvedProfileRoots>>
}

export interface GitOpInput extends CorrelationContext { readonly profileId: GitProfileId }
export interface GitStatusInput extends GitOpInput { readonly includeUntracked?: boolean }
export type GitStatusCode = 'unmodified' | 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted' | 'ignored' | 'type-changed'
export interface GitStatusEntry { readonly path: string; readonly indexStatus: GitStatusCode; readonly worktreeStatus: GitStatusCode; readonly conflict: boolean }
export interface GitStatusResult {
  readonly profileId: GitProfileId
  readonly branch: string | null
  readonly detached: boolean
  readonly clean: boolean
  readonly headCommit?: GitCommitSha
  readonly entries: readonly GitStatusEntry[]
  readonly truncated: boolean
}
export type GitDiffMode = 'worktree' | 'staged' | 'commit'
export interface GitDiffInput extends GitOpInput { readonly mode: GitDiffMode; readonly commit?: GitCommitSha; readonly paths?: readonly string[] }
export interface GitDiffLine { readonly kind: 'context' | 'add' | 'remove'; readonly text: string; readonly oldLine?: number; readonly newLine?: number }
export interface GitDiffHunk { readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number; readonly lines: readonly GitDiffLine[] }
export interface GitDiffFile { readonly path: string; readonly previousPath?: string; readonly status: GitStatusCode; readonly binary: boolean; readonly hunks: readonly GitDiffHunk[] }
export interface GitDiffResult { readonly profileId: GitProfileId; readonly mode: GitDiffMode; readonly files: readonly GitDiffFile[]; readonly totalFiles: number; readonly totalLines: number; readonly truncated: boolean }
export interface GitLogInput extends GitOpInput { readonly limit?: number; readonly ref?: GitBranchName | GitCommitSha }
export interface GitLogEntry { readonly commit: GitCommitSha; readonly subject: string; readonly authorName: string; readonly authoredAt: string; readonly parents: readonly GitCommitSha[] }
export interface GitLogResult { readonly profileId: GitProfileId; readonly entries: readonly GitLogEntry[]; readonly truncated: boolean }
export interface GitBranchesInput extends GitOpInput {}
export interface GitBranchEntry { readonly name: GitBranchName; readonly current: boolean; readonly commit: GitCommitSha }
export interface GitBranchesResult { readonly profileId: GitProfileId; readonly branches: readonly GitBranchEntry[]; readonly current: string | null; readonly detached: boolean; readonly truncated: boolean }
export interface GitStageInput extends GitOpInput { readonly paths: readonly string[] }
export interface GitStageResult { readonly profileId: GitProfileId; readonly stagedPaths: readonly string[]; readonly clean: boolean }
export interface GitUnstageInput extends GitOpInput { readonly paths: readonly string[] }
export interface GitUnstageResult { readonly profileId: GitProfileId; readonly unstagedPaths: readonly string[]; readonly clean: boolean }
export interface GitCommitInput extends GitOpInput { readonly message: string }
export interface GitCommitResult { readonly profileId: GitProfileId; readonly commit: GitCommitSha; readonly branch: string | null; readonly filesCommitted: number }
export type GitCheckoutTarget =
  | { readonly kind: 'branch'; readonly branch: GitBranchName; readonly create: boolean }
  | { readonly kind: 'commit'; readonly commit: GitCommitSha }
export interface GitCheckoutInput extends GitOpInput { readonly target: GitCheckoutTarget }
export interface GitCheckoutResult { readonly profileId: GitProfileId; readonly branch: string | null; readonly detached: boolean; readonly headCommit: GitCommitSha }
export interface GitListFilesInput extends GitOpInput { readonly includeIgnored?: boolean }
export interface GitWorktreeFile { readonly path: string; readonly size: number; readonly sha256?: string }
export interface GitListFilesResult { readonly profileId: GitProfileId; readonly files: readonly GitWorktreeFile[]; readonly truncated: boolean }
export interface GitReadFileInput extends GitOpInput { readonly path: string }
export interface GitReadFileResult { readonly profileId: GitProfileId; readonly path: string; readonly bytes: Uint8Array; readonly text?: string; readonly binary: boolean; readonly sha256: string; readonly size: number }
export type GitWriteGuard = { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }
export interface GitWriteFileInput extends GitOpInput { readonly path: string; readonly text: string; readonly guard: GitWriteGuard }
export interface GitWriteFileResult { readonly profileId: GitProfileId; readonly path: string; readonly sha256: string; readonly size: number; readonly written: boolean }
export interface GitPort {
  status(input: GitStatusInput): Promise<Outcome<GitStatusResult>>
  diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>>
  log(input: GitLogInput): Promise<Outcome<GitLogResult>>
  branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>>
  stage(input: GitStageInput): Promise<Outcome<GitStageResult>>
  unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>>
  commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>>
  checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>>
  listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>>
  readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>>
  writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>>
  /** Unfiltered worktree dirty-state capability required by checkout preconditions. */
  hasDirtyWorktree(input: GitOpInput): Promise<Outcome<boolean>>
}

export type GitSyncConflictKind =
  | 'worktree-drift' | 'gnosis-drift' | 'dirty-worktree' | 'unsupported' | 'binary' | 'oversize'
  | 'graph-invalid' | 'parse-failed' | 'path-conflict' | 'existing-path' | 'truncated'
export interface GitSyncConflict { readonly path: string; readonly kind: GitSyncConflictKind; readonly detail?: string }
export interface GitExportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId }
export interface GitExportPlanItem {
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly exportSha256: string
  readonly lineCount: number
  readonly expectedWorktreeSha256?: string
  readonly action: 'create' | 'overwrite' | 'unchanged'
}
export interface GitExportPreviewResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly profileVersion: string
  readonly planHash: string
  readonly items: readonly GitExportPlanItem[]
  readonly conflicts: readonly GitSyncConflict[]
  readonly previewToken: string
  readonly expiresAt: string
  readonly correlationId: string
}
export interface GitImportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId }
export type GitImportClassification = 'add' | 'modify' | 'delete' | 'unchanged' | 'unsupported' | 'binary' | 'oversize' | 'graph-invalid' | 'parse-failed' | 'path-conflict' | 'conflict'
export interface GitImportPlanItem {
  readonly path: string
  readonly classification: GitImportClassification
  readonly candidateKind?: 'git-import-modify' | 'git-import-add' | 'git-import-delete'
  readonly documentId?: string
  readonly baseRevision?: number
  readonly graphHash?: string
  readonly candidateGraphHash?: string
  readonly manifestBaseRevision?: number
}
export interface GitImportPreviewResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly profileVersion: string
  readonly planHash: string
  readonly items: readonly GitImportPlanItem[]
  readonly conflicts: readonly GitSyncConflict[]
  readonly previewToken: string
  readonly expiresAt: string
  readonly correlationId: string
}
export interface GitExportApplyInput extends CorrelationContext { readonly previewToken: string }
export interface GitExportApplyResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly writtenPaths: readonly string[]
  readonly unchangedPaths: readonly string[]
  readonly gnosisAuthorityMutated: false
  readonly correlationId: string
}
export interface GitImportApplyInput extends CorrelationContext { readonly previewToken: string }
export interface GitImportModifyFileCandidate {
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly candidateGraphHash: string
  readonly candidateGraph: SourceFileGraph
}
export interface GitImportModifyCandidate {
  readonly candidateKind: 'git-import-modify'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly files: readonly GitImportModifyFileCandidate[]
}
export interface GitImportAddCandidate {
  readonly candidateKind: 'git-import-add'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly path: string
  readonly language: string
  readonly title: string
  readonly tags: readonly string[]
  readonly manifestBaseRevision: number
  readonly candidateGraphHash: string
  readonly candidateGraph: SourceFileGraph
}
export interface GitImportDeleteCandidate {
  readonly candidateKind: 'git-import-delete'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly candidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH
  readonly manifestBaseRevision: number
}
export type GitReviewCandidate = GitImportModifyCandidate | GitImportAddCandidate | GitImportDeleteCandidate

export interface ApproveStagedDeletionInput {
  readonly reviewId: string
  readonly correlationId: string
  readonly projectId: string
  readonly documentId: string
  readonly path: string
  readonly manifestBaseRevision: number
  readonly expectedRevision: number
  readonly expectedGraphHash: string
  readonly expectedCandidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH
}
export interface StagedDeletionReceipt {
  readonly projectId: string
  readonly documentId: string
  readonly path: string
  readonly manifestDocumentId: string
  readonly manifestRevision: number
  readonly status: 'deleted' | 'reconciled'
  readonly deleted: true
}
export interface GitChangedEvent {
  readonly event: 'emerald.git.changed'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly operation: 'stage' | 'unstage' | 'commit' | 'checkout' | 'export-apply'
  readonly headCommit?: GitCommitSha
  readonly changedCount?: number
  readonly correlationId: string
  readonly requestId?: string
  readonly at: string
}

const OPAQUE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\s)(?!.*\.lock(?:\/|$))[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/
const SHA_RE = /^[0-9a-f]{7,64}$/
const HEX64 = /^[a-f0-9]{64}$/
const PROJECT_RE = new RegExp((CONTRACTS as any).ids.project as string)

function closedObject(value: unknown, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext, prefix: string): Outcome<Record<string, unknown>> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: prefix || '/', detail: 'expected plain object' })
  const set = new Set(allowed)
  for (const k of Object.keys(value)) if (!set.has(k)) return refuse('UnknownField', ctx, { field: `${prefix}/${k}`, detail: 'unrecognized field' })
  for (const k of required) if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) return refuse('MissingField', ctx, { field: `${prefix}/${k}`, detail: 'required field missing' })
  return ok(value)
}

function bounded(value: unknown, ctx: CorrelationContext, field: string, max = 256, min = 1): Outcome<string> {
  if (typeof value !== 'string' || value.length < min || value.length > max) return refuse('InvalidArgument', ctx, { field })
  return ok(value)
}

export function validateGitProfileId(value: unknown, ctx: CorrelationContext, field = '/profileId'): Outcome<GitProfileId> {
  if (typeof value !== 'string' || !PROFILE_ID_RE.test(value)) return refuse('InvalidArgument', ctx, { field, detail: 'invalid Git profileId' })
  return ok(value)
}
export function validateGitOpaqueRef(value: unknown, ctx: CorrelationContext, field = '/worktreeRootRef'): Outcome<GitOpaqueRef> {
  if (typeof value !== 'string' || !OPAQUE_REF_RE.test(value)) return refuse('InvalidArgument', ctx, { field, detail: 'opaque ref must not be a host path' })
  return ok(value)
}
export function validateGitWorktreePath(value: unknown, ctx: CorrelationContext, field = '/path'): Outcome<string> {
  const p = validateProjectPath(value, ctx)
  if (!p.ok) return refuse(p.refusal.name, ctx, { field, detail: p.refusal.detail })
  if (p.value.split('/').some((s) => s.toLowerCase() === '.git')) return refuse('PathInvalid', ctx, { field, detail: '.git path is not allowed' })
  return ok(p.value)
}
export function validateGitBranchName(value: unknown, ctx: CorrelationContext, field = '/branch'): Outcome<GitBranchName> {
  if (typeof value !== 'string' || !BRANCH_RE.test(value) || value.startsWith('-') || value.endsWith('/') || value.endsWith('.') || value.includes('..') || value.split('/').some((s) => s === '.' || s === '..' || s.length === 0)) return refuse('InvalidArgument', ctx, { field, detail: 'invalid branch name' })
  return ok(value)
}
export function validateGitCommitSha(value: unknown, ctx: CorrelationContext, field = '/commit'): Outcome<GitCommitSha> {
  if (typeof value !== 'string' || !SHA_RE.test(value)) return refuse('InvalidArgument', ctx, { field, detail: 'invalid commit id' })
  return ok(value)
}
export function validateGitProfileSummary(value: unknown, ctx: CorrelationContext): Outcome<GitProfileSummary> {
  const v = value as Record<string, any>
  const c = closedObject(value, ['profileId', 'label', 'projectId', 'readOnly'], ['profileId', 'label', 'projectId', 'readOnly'], ctx, '/profile')
  if (!c.ok) return c
  const pid = validateGitProfileId(v.profileId, ctx, '/profile/profileId')
  if (!pid.ok) return pid
  const label = bounded(v.label, ctx, '/profile/label', 128)
  if (!label.ok) return label
  if (typeof v.projectId !== 'string' || !PROJECT_RE.test(v.projectId)) return refuse('InvalidArgument', ctx, { field: '/profile/projectId' })
  if (typeof v.readOnly !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/profile/readOnly' })
  return ok({ profileId: pid.value, label: label.value, projectId: v.projectId, readOnly: v.readOnly })
}
export function validateGitProfileRecord(value: unknown, ctx: CorrelationContext): Outcome<GitProfileRecord> {
  const v0 = value as Record<string, any>
  const c = closedObject(value, ['profileId', 'label', 'projectId', 'readOnly', 'worktreeRootRef', 'gitDirRef', 'allowedPathPrefixes', 'allowedExtensions', 'excludePaths', 'commitAuthor', 'approvedBy', 'approvedAt', 'profileVersion'], ['profileId', 'label', 'projectId', 'readOnly', 'worktreeRootRef', 'allowedPathPrefixes', 'allowedExtensions', 'excludePaths', 'approvedBy', 'approvedAt', 'profileVersion'], ctx, '/profile')
  if (!c.ok) return c
  const base = validateGitProfileSummary({ profileId: v0.profileId, label: v0.label, projectId: v0.projectId, readOnly: v0.readOnly }, ctx)
  if (!base.ok) return base
  const root = validateGitOpaqueRef(v0.worktreeRootRef, ctx, '/profile/worktreeRootRef')
  if (!root.ok) return root
  if (v0.gitDirRef !== undefined) { const gd = validateGitOpaqueRef(v0.gitDirRef, ctx, '/profile/gitDirRef'); if (!gd.ok) return gd }
  const strArray = (key: string, maxItems = 256): Outcome<readonly string[]> => {
    const arr = v0[key]
    if (!Array.isArray(arr) || arr.length > maxItems) return refuse('OversizeInput', ctx, { field: `/profile/${key}` })
    const out: string[] = []
    for (let i = 0; i < arr.length; i += 1) {
      const item = arr[i]
      if (key === 'allowedPathPrefixes' || key === 'excludePaths') {
        const p = validateProjectPath(item, ctx)
        if (!p.ok) return refuse(p.refusal.name, ctx, { field: `/profile/${key}/${i}` })
        out.push(p.value)
      } else {
        if (typeof item !== 'string' || !/^\.[A-Za-z0-9]+$/.test(item)) return refuse('InvalidArgument', ctx, { field: `/profile/${key}/${i}` })
        out.push(item)
      }
    }
    return ok(out)
  }
  const prefixes = strArray('allowedPathPrefixes'); if (!prefixes.ok) return prefixes
  const exts = strArray('allowedExtensions'); if (!exts.ok) return exts
  const exclude = strArray('excludePaths'); if (!exclude.ok) return exclude
  let author: GitCommitAuthor | undefined
  if (v0.commitAuthor !== undefined) {
    const a = closedObject(v0.commitAuthor, ['name', 'email'], ['name', 'email'], ctx, '/profile/commitAuthor')
    if (!a.ok) return a
    const n = bounded((v0.commitAuthor as any).name, ctx, '/profile/commitAuthor/name', 128)
    if (!n.ok) return n
    const e = bounded((v0.commitAuthor as any).email, ctx, '/profile/commitAuthor/email', 256)
    if (!e.ok) return e
    author = { name: n.value, email: e.value }
  }
  const by = bounded(v0.approvedBy, ctx, '/profile/approvedBy', 128); if (!by.ok) return by
  const at = validateIsoUtc(v0.approvedAt, ctx, '/profile/approvedAt'); if (!at.ok) return at
  const ver = bounded(v0.profileVersion, ctx, '/profile/profileVersion', 128); if (!ver.ok) return ver
  return ok({
    ...base.value,
    worktreeRootRef: root.value,
    ...(v0.gitDirRef !== undefined ? { gitDirRef: v0.gitDirRef as string } : {}),
    allowedPathPrefixes: prefixes.value,
    allowedExtensions: exts.value,
    excludePaths: exclude.value,
    ...(author ? { commitAuthor: author } : {}),
    approvedBy: by.value,
    approvedAt: at.value,
    profileVersion: ver.value
  })
}

export function validateGitWriteFileInput(value: unknown, ctx: CorrelationContext): Outcome<GitWriteFileInput> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected object' })
  const allowed = ['profileId', 'path', 'text', 'guard', 'correlationId', 'requestId', 'actor']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['profileId', 'path', 'text', 'guard', 'correlationId']) if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  const p = validateGitWorktreePath(value.path, ctx); if (!p.ok) return p
  if (typeof value.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/text' })
  if (Buffer.byteLength(value.text, 'utf8') > limitValue('MAX_EXPORT_BYTES')) return refuse('OversizeInput', ctx, { field: '/text', detail: 'export exceeds MAX_EXPORT_BYTES' })
  const g = validateGitWriteGuard(value.guard, ctx); if (!g.ok) return g
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  let requestId: string | undefined
  if (value.requestId !== undefined) { if (typeof value.requestId !== 'string') return refuse('InvalidArgument', ctx, { field: '/requestId' }); const r = validateId('request', value.requestId, ctx); if (!r.ok) return r; requestId = r.value }
  let actor: string | undefined
  if (value.actor !== undefined) { const a = bounded(value.actor, ctx, '/actor', 128); if (!a.ok) return a; actor = a.value }
  return ok({ profileId: pid.value, path: p.value, text: value.text, guard: g.value, correlationId: corr.value, ...(requestId !== undefined ? { requestId } : {}), ...(actor !== undefined ? { actor } : {}) })
}
export function validateGitWriteGuard(value: unknown, ctx: CorrelationContext, field = '/guard'): Outcome<GitWriteGuard> {
  if (value === undefined) return refuse('MissingField', ctx, { field })
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  if (value.kind === 'absent') {
    for (const k of Object.keys(value)) if (k !== 'kind') return refuse('UnknownField', ctx, { field: `${field}/${k}` })
    return ok({ kind: 'absent' })
  }
  if (value.kind === 'sha256') {
    for (const k of Object.keys(value)) if (k !== 'kind' && k !== 'sha256') return refuse('UnknownField', ctx, { field: `${field}/${k}` })
    if (typeof value.sha256 !== 'string' || !HEX64.test(value.sha256)) return refuse('InvalidArgument', ctx, { field: `${field}/sha256` })
    return ok({ kind: 'sha256', sha256: value.sha256 })
  }
  return refuse('InvalidArgument', ctx, { field: `${field}/kind` })
}

export function validateGitExportPreviewInput(value: unknown, ctx: CorrelationContext): Outcome<GitExportPreviewInput> {
  const c = closedObject(value, ['profileId', 'correlationId', 'requestId', 'actor'], ['profileId', 'correlationId'], ctx, '')
  if (!c.ok) return c as Outcome<never>
  const pid = validateGitProfileId((value as any).profileId, ctx); if (!pid.ok) return pid
  const corr = validateId('correlation', (value as any).correlationId, ctx); if (!corr.ok) return corr
  let requestId: string | undefined
  if ((value as any).requestId !== undefined) { if (typeof (value as any).requestId !== 'string') return refuse('InvalidArgument', ctx, { field: '/requestId' }); const r = validateId('request', (value as any).requestId, ctx); if (!r.ok) return r; requestId = r.value }
  let actor: string | undefined
  if ((value as any).actor !== undefined) { const a = bounded((value as any).actor, ctx, '/actor', 128); if (!a.ok) return a; actor = a.value }
  return ok({ profileId: pid.value, correlationId: corr.value, ...(requestId !== undefined ? { requestId } : {}), ...(actor !== undefined ? { actor } : {}) })
}
export function validateGitImportPreviewInput(value: unknown, ctx: CorrelationContext): Outcome<GitImportPreviewInput> {
  return validateGitExportPreviewInput(value, ctx) as unknown as Outcome<GitImportPreviewInput>
}
export function validateGitExportApplyInput(value: unknown, ctx: CorrelationContext): Outcome<GitExportApplyInput> {
  const c = closedObject(value, ['previewToken', 'correlationId', 'requestId', 'actor'], ['previewToken', 'correlationId'], ctx, '')
  if (!c.ok) return c as Outcome<never>
  if (typeof (value as any).previewToken !== 'string' || !HEX64.test((value as any).previewToken)) return refuse('InvalidArgument', ctx, { field: '/previewToken' })
  const corr = validateId('correlation', (value as any).correlationId, ctx); if (!corr.ok) return corr
  let requestId: string | undefined
  if ((value as any).requestId !== undefined) { if (typeof (value as any).requestId !== 'string') return refuse('InvalidArgument', ctx, { field: '/requestId' }); const r = validateId('request', (value as any).requestId, ctx); if (!r.ok) return r; requestId = r.value }
  let actor: string | undefined
  if ((value as any).actor !== undefined) { const a = bounded((value as any).actor, ctx, '/actor', 128); if (!a.ok) return a; actor = a.value }
  return ok({ previewToken: (value as any).previewToken, correlationId: corr.value, ...(requestId !== undefined ? { requestId } : {}), ...(actor !== undefined ? { actor } : {}) })
}
export function validateGitImportApplyInput(value: unknown, ctx: CorrelationContext): Outcome<GitImportApplyInput> {
  return validateGitExportApplyInput(value, ctx) as unknown as Outcome<GitImportApplyInput>
}

const CONFLICT_KINDS: readonly GitSyncConflictKind[] = ['worktree-drift', 'gnosis-drift', 'dirty-worktree', 'unsupported', 'binary', 'oversize', 'graph-invalid', 'parse-failed', 'path-conflict', 'existing-path', 'truncated']
const IMPORT_CLASSES: readonly GitImportClassification[] = ['add', 'modify', 'delete', 'unchanged', 'unsupported', 'binary', 'oversize', 'graph-invalid', 'parse-failed', 'path-conflict', 'conflict']

function validateConflict(value: unknown, ctx: CorrelationContext, field: string): Outcome<GitSyncConflict> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  for (const k of Object.keys(value)) if (!['path', 'kind', 'detail'].includes(k)) return refuse('UnknownField', ctx, { field: `${field}/${k}` })
  const p = validateGitWorktreePath(value.path, ctx, `${field}/path`); if (!p.ok) return p
  if (typeof value.kind !== 'string' || !(CONFLICT_KINDS as readonly string[]).includes(value.kind)) return refuse('ValueOutOfRange', ctx, { field: `${field}/kind` })
  if (value.detail !== undefined && (typeof value.detail !== 'string' || value.detail.length > limitValue('MAX_LOG_DETAIL_CHARS'))) return refuse('InvalidArgument', ctx, { field: `${field}/detail` })
  return ok({ path: p.value, kind: value.kind as GitSyncConflictKind, ...(typeof value.detail === 'string' ? { detail: value.detail } : {}) })
}
function validateConflicts(value: unknown, ctx: CorrelationContext, field: string): Outcome<readonly GitSyncConflict[]> {
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field })
  if (value.length > limitValue('MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { field })
  const out: GitSyncConflict[] = []
  for (let i = 0; i < value.length; i += 1) { const c = validateConflict(value[i], ctx, `${field}/${i}`); if (!c.ok) return c; out.push(c.value) }
  return ok(out)
}

function validateExportPlanItem(value: unknown, ctx: CorrelationContext, field: string): Outcome<GitExportPlanItem> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  for (const k of Object.keys(value)) if (!['path', 'documentId', 'baseRevision', 'graphHash', 'exportSha256', 'lineCount', 'expectedWorktreeSha256', 'action'].includes(k)) return refuse('UnknownField', ctx, { field: `${field}/${k}` })
  const p = validateGitWorktreePath(value.path, ctx, `${field}/path`); if (!p.ok) return p
  const doc = bounded(value.documentId, ctx, `${field}/documentId`, 128); if (!doc.ok) return doc
  if (typeof value.baseRevision !== 'number' || !Number.isInteger(value.baseRevision) || value.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `${field}/baseRevision` })
  for (const k of ['graphHash', 'exportSha256'] as const) if (typeof value[k] !== 'string' || value[k].length === 0 || value[k].length > 128) return refuse('InvalidArgument', ctx, { field: `${field}/${k}` })
  if (typeof value.lineCount !== 'number' || !Number.isInteger(value.lineCount) || value.lineCount < 0) return refuse('InvalidArgument', ctx, { field: `${field}/lineCount` })
  if (value.expectedWorktreeSha256 !== undefined && (typeof value.expectedWorktreeSha256 !== 'string' || !HEX64.test(value.expectedWorktreeSha256))) return refuse('InvalidArgument', ctx, { field: `${field}/expectedWorktreeSha256` })
  if (value.action !== 'create' && value.action !== 'overwrite' && value.action !== 'unchanged') return refuse('ValueOutOfRange', ctx, { field: `${field}/action` })
  return ok({ path: p.value, documentId: doc.value, baseRevision: value.baseRevision, graphHash: value.graphHash as string, exportSha256: value.exportSha256 as string, lineCount: value.lineCount, ...(value.expectedWorktreeSha256 !== undefined ? { expectedWorktreeSha256: value.expectedWorktreeSha256 as string } : {}), action: value.action })
}
function validateImportPlanItem(value: unknown, ctx: CorrelationContext, field: string): Outcome<GitImportPlanItem> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  for (const k of Object.keys(value)) if (!['path', 'classification', 'candidateKind', 'documentId', 'baseRevision', 'graphHash', 'candidateGraphHash', 'manifestBaseRevision'].includes(k)) return refuse('UnknownField', ctx, { field: `${field}/${k}` })
  const p = validateGitWorktreePath(value.path, ctx, `${field}/path`); if (!p.ok) return p
  if (typeof value.classification !== 'string' || !(IMPORT_CLASSES as readonly string[]).includes(value.classification)) return refuse('ValueOutOfRange', ctx, { field: `${field}/classification` })
  const out: GitImportPlanItem = { path: p.value, classification: value.classification as GitImportClassification }
  if (value.candidateKind !== undefined) {
    if (value.candidateKind !== 'git-import-modify' && value.candidateKind !== 'git-import-add' && value.candidateKind !== 'git-import-delete') return refuse('ValueOutOfRange', ctx, { field: `${field}/candidateKind` })
    ;(out as { candidateKind?: string }).candidateKind = value.candidateKind
  }
  for (const k of ['documentId', 'graphHash', 'candidateGraphHash'] as const) if (value[k] !== undefined) { if (typeof value[k] !== 'string' || value[k].length === 0 || value[k].length > 128) return refuse('InvalidArgument', ctx, { field: `${field}/${k}` }); (out as any)[k] = value[k] }
  for (const k of ['baseRevision', 'manifestBaseRevision'] as const) if (value[k] !== undefined) { if (typeof value[k] !== 'number' || !Number.isInteger(value[k]) || value[k] < 0) return refuse('InvalidArgument', ctx, { field: `${field}/${k}` }); (out as any)[k] = value[k] }
  return ok(out)
}

export function validateGitExportPreviewResult(value: unknown, ctx: CorrelationContext): Outcome<GitExportPreviewResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['profileId', 'projectId', 'profileVersion', 'planHash', 'items', 'conflicts', 'previewToken', 'expiresAt', 'correlationId']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of allowed) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  const ver = bounded(value.profileVersion, ctx, '/profileVersion', 128); if (!ver.ok) return ver
  if (typeof value.planHash !== 'string' || !HEX64.test(value.planHash)) return refuse('InvalidArgument', ctx, { field: '/planHash' })
  if (!Array.isArray(value.items) || value.items.length > limitValue('MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { field: '/items' })
  const items: GitExportPlanItem[] = []
  for (let i = 0; i < value.items.length; i += 1) { const it = validateExportPlanItem(value.items[i], ctx, `/items/${i}`); if (!it.ok) return it; items.push(it.value) }
  const conflicts = validateConflicts(value.conflicts, ctx, '/conflicts'); if (!conflicts.ok) return conflicts
  if (typeof value.previewToken !== 'string' || !HEX64.test(value.previewToken)) return refuse('InvalidArgument', ctx, { field: '/previewToken' })
  const exp = validateIsoUtc(value.expiresAt, ctx, '/expiresAt'); if (!exp.ok) return exp
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  return ok({ profileId: pid.value, projectId: value.projectId, profileVersion: ver.value, planHash: value.planHash, items, conflicts: conflicts.value, previewToken: value.previewToken, expiresAt: exp.value, correlationId: corr.value })
}
export function validateGitImportPreviewResult(value: unknown, ctx: CorrelationContext): Outcome<GitImportPreviewResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['profileId', 'projectId', 'profileVersion', 'planHash', 'items', 'conflicts', 'previewToken', 'expiresAt', 'correlationId']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of allowed) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  const ver = bounded(value.profileVersion, ctx, '/profileVersion', 128); if (!ver.ok) return ver
  if (typeof value.planHash !== 'string' || !HEX64.test(value.planHash)) return refuse('InvalidArgument', ctx, { field: '/planHash' })
  if (!Array.isArray(value.items) || value.items.length > limitValue('MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { field: '/items' })
  const items: GitImportPlanItem[] = []
  for (let i = 0; i < value.items.length; i += 1) { const it = validateImportPlanItem(value.items[i], ctx, `/items/${i}`); if (!it.ok) return it; items.push(it.value) }
  const conflicts = validateConflicts(value.conflicts, ctx, '/conflicts'); if (!conflicts.ok) return conflicts
  if (typeof value.previewToken !== 'string' || !HEX64.test(value.previewToken)) return refuse('InvalidArgument', ctx, { field: '/previewToken' })
  const exp = validateIsoUtc(value.expiresAt, ctx, '/expiresAt'); if (!exp.ok) return exp
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  return ok({ profileId: pid.value, projectId: value.projectId, profileVersion: ver.value, planHash: value.planHash, items, conflicts: conflicts.value, previewToken: value.previewToken, expiresAt: exp.value, correlationId: corr.value })
}
export function validateGitExportApplyResult(value: unknown, ctx: CorrelationContext): Outcome<GitExportApplyResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['profileId', 'projectId', 'writtenPaths', 'unchangedPaths', 'gnosisAuthorityMutated', 'correlationId']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of allowed) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  if (value.gnosisAuthorityMutated !== false) return refuse('ValueOutOfRange', ctx, { field: '/gnosisAuthorityMutated' })
  const arr = (v: unknown, f: string): Outcome<readonly string[]> => {
    if (!Array.isArray(v) || v.length > limitValue('MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { field: f })
    const out: string[] = []
    for (let i = 0; i < v.length; i += 1) { const p = validateGitWorktreePath(v[i], ctx, `${f}/${i}`); if (!p.ok) return p; out.push(p.value) }
    return ok(out)
  }
  const written = arr(value.writtenPaths, '/writtenPaths'); if (!written.ok) return written
  const unchanged = arr(value.unchangedPaths, '/unchangedPaths'); if (!unchanged.ok) return unchanged
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  return ok({ profileId: pid.value, projectId: value.projectId, writtenPaths: written.value, unchangedPaths: unchanged.value, gnosisAuthorityMutated: false, correlationId: corr.value })
}

export function validateApproveStagedDeletionInput(value: unknown, ctx: CorrelationContext): Outcome<ApproveStagedDeletionInput> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['reviewId', 'correlationId', 'projectId', 'documentId', 'path', 'manifestBaseRevision', 'expectedRevision', 'expectedGraphHash', 'expectedCandidateGraphHash']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of allowed) if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
  const rid = validateId('review', value.reviewId, ctx); if (!rid.ok) return rid
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  const doc = bounded(value.documentId, ctx, '/documentId', 128); if (!doc.ok) return doc
  const p = validateGitWorktreePath(value.path, ctx); if (!p.ok) return p
  for (const k of ['manifestBaseRevision', 'expectedRevision'] as const) if (typeof value[k] !== 'number' || !Number.isInteger(value[k]) || value[k] < 0) return refuse('InvalidArgument', ctx, { field: `/${k}` })
  if (typeof value.expectedGraphHash !== 'string' || !HEX64.test(value.expectedGraphHash)) return refuse('InvalidArgument', ctx, { field: '/expectedGraphHash' })
  if (typeof value.expectedCandidateGraphHash !== 'string' || value.expectedCandidateGraphHash !== GIT_ABSENT_GRAPH_HASH) return refuse('InvalidArgument', ctx, { field: '/expectedCandidateGraphHash' })
  return ok({ reviewId: rid.value, correlationId: corr.value, projectId: value.projectId, documentId: doc.value, path: p.value, manifestBaseRevision: value.manifestBaseRevision as number, expectedRevision: value.expectedRevision as number, expectedGraphHash: value.expectedGraphHash, expectedCandidateGraphHash: value.expectedCandidateGraphHash as typeof GIT_ABSENT_GRAPH_HASH })
}
export function validateStagedDeletionReceipt(value: unknown, ctx: CorrelationContext): Outcome<StagedDeletionReceipt> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['projectId', 'documentId', 'path', 'manifestDocumentId', 'manifestRevision', 'status', 'deleted']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of allowed) if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  const doc = bounded(value.documentId, ctx, '/documentId', 128); if (!doc.ok) return doc
  const p = validateGitWorktreePath(value.path, ctx); if (!p.ok) return p
  const mid = bounded(value.manifestDocumentId, ctx, '/manifestDocumentId', 128); if (!mid.ok) return mid
  if (typeof value.manifestRevision !== 'number' || !Number.isInteger(value.manifestRevision) || value.manifestRevision < 0) return refuse('InvalidArgument', ctx, { field: '/manifestRevision' })
  if (value.status !== 'deleted' && value.status !== 'reconciled') return refuse('ValueOutOfRange', ctx, { field: '/status' })
  if (value.deleted !== true) return refuse('ValueOutOfRange', ctx, { field: '/deleted' })
  return ok({ projectId: value.projectId, documentId: doc.value, path: p.value, manifestDocumentId: mid.value, manifestRevision: value.manifestRevision, status: value.status, deleted: true })
}
export function validateGitChangedEvent(value: unknown, ctx: CorrelationContext): Outcome<GitChangedEvent> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['event', 'profileId', 'projectId', 'operation', 'headCommit', 'changedCount', 'correlationId', 'requestId', 'at']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['event', 'profileId', 'projectId', 'operation', 'correlationId', 'at']) if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
  if (value.event !== 'emerald.git.changed') return refuse('ValueOutOfRange', ctx, { field: '/event' })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.projectId !== 'string' || !PROJECT_RE.test(value.projectId)) return refuse('InvalidArgument', ctx, { field: '/projectId' })
  if (!['stage', 'unstage', 'commit', 'checkout', 'export-apply'].includes(value.operation as string)) return refuse('ValueOutOfRange', ctx, { field: '/operation' })
  if (value.headCommit !== undefined) { const h = validateGitCommitSha(value.headCommit, ctx, '/headCommit'); if (!h.ok) return h }
  if (value.changedCount !== undefined && (typeof value.changedCount !== 'number' || !Number.isInteger(value.changedCount) || value.changedCount < 0)) return refuse('InvalidArgument', ctx, { field: '/changedCount' })
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  const at = validateIsoUtc(value.at, ctx, '/at'); if (!at.ok) return at
  let requestId: string | undefined
  if (value.requestId !== undefined) { if (typeof value.requestId !== 'string') return refuse('InvalidArgument', ctx, { field: '/requestId' }); const r = validateId('request', value.requestId, ctx); if (!r.ok) return r; requestId = r.value }
  return ok({ event: 'emerald.git.changed', profileId: pid.value, projectId: value.projectId, operation: value.operation as GitChangedEvent['operation'], ...(value.headCommit !== undefined ? { headCommit: value.headCommit as string } : {}), ...(value.changedCount !== undefined ? { changedCount: value.changedCount as number } : {}), correlationId: corr.value, ...(requestId !== undefined ? { requestId } : {}), at: at.value })
}

const GIT_STATUS_CODES = ['unmodified', 'added', 'modified', 'deleted', 'renamed', 'untracked', 'conflicted', 'ignored', 'type-changed'] as const
function validGitPath(value: unknown, ctx: CorrelationContext, field: string): Outcome<string> { return validateGitWorktreePath(value, ctx, field) }
function isGitStatus(value: unknown): value is GitStatusCode { return typeof value === 'string' && (GIT_STATUS_CODES as readonly string[]).includes(value) }
function validOptSha(value: unknown, ctx: CorrelationContext, field: string): Outcome<string | undefined> {
  if (value === undefined) return ok(undefined)
  const s = validateGitCommitSha(value, ctx, field); if (!s.ok) return s as Outcome<never>
  return ok(s.value)
}

export function validateGitStatusResult(value: unknown, ctx: CorrelationContext): Outcome<GitStatusResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const keys = ['profileId', 'branch', 'detached', 'clean', 'headCommit', 'entries', 'truncated']
  for (const k of Object.keys(value)) if (!keys.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['profileId', 'branch', 'detached', 'clean', 'entries', 'truncated']) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (value.branch !== null && (typeof value.branch !== 'string' || value.branch.length > 128)) return refuse('InvalidArgument', ctx, { field: '/branch' })
  if (typeof value.detached !== 'boolean' || typeof value.clean !== 'boolean' || typeof value.truncated !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/' })
  const head = validOptSha(value.headCommit, ctx, '/headCommit'); if (!head.ok) return head
  if (!Array.isArray(value.entries) || value.entries.length > limitValue('MAX_GIT_FILES')) return refuse('OversizeInput', ctx, { field: '/entries' })
  const entries: GitStatusEntry[] = []
  for (let i = 0; i < value.entries.length; i += 1) {
    const e = value.entries[i]; const f = `/entries/${i}`
    if (!isPlainObject(e)) return refuse('InvalidArgument', ctx, { field: f })
    for (const k of Object.keys(e)) if (!['path', 'indexStatus', 'worktreeStatus', 'conflict'].includes(k)) return refuse('UnknownField', ctx, { field: `${f}/${k}` })
    const p = validGitPath(e.path, ctx, `${f}/path`); if (!p.ok) return p
    if (!isGitStatus(e.indexStatus) || !isGitStatus(e.worktreeStatus)) return refuse('ValueOutOfRange', ctx, { field: `${f}/status` })
    if (typeof e.conflict !== 'boolean') return refuse('InvalidArgument', ctx, { field: `${f}/conflict` })
    entries.push({ path: p.value, indexStatus: e.indexStatus, worktreeStatus: e.worktreeStatus, conflict: e.conflict })
  }
  return ok({ profileId: pid.value, branch: value.branch as string | null, detached: value.detached, clean: value.clean, ...(head.value !== undefined ? { headCommit: head.value } : {}), entries, truncated: value.truncated })
}

export function validateGitDiffResult(value: unknown, ctx: CorrelationContext): Outcome<GitDiffResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const keys = ['profileId', 'mode', 'files', 'totalFiles', 'totalLines', 'truncated']
  for (const k of Object.keys(value)) if (!keys.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of keys) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (value.mode !== 'worktree' && value.mode !== 'staged' && value.mode !== 'commit') return refuse('ValueOutOfRange', ctx, { field: '/mode' })
  if (typeof value.totalFiles !== 'number' || !Number.isInteger(value.totalFiles) || value.totalFiles < 0) return refuse('InvalidArgument', ctx, { field: '/totalFiles' })
  if (typeof value.totalLines !== 'number' || !Number.isInteger(value.totalLines) || value.totalLines < 0) return refuse('InvalidArgument', ctx, { field: '/totalLines' })
  if (typeof value.truncated !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/truncated' })
  if (!Array.isArray(value.files) || value.files.length > limitValue('MAX_GIT_DIFF_FILES')) return refuse('OversizeInput', ctx, { field: '/files' })
  const files: GitDiffFile[] = []
  for (let i = 0; i < value.files.length; i += 1) {
    const f = value.files[i]; const loc = `/files/${i}`
    if (!isPlainObject(f)) return refuse('InvalidArgument', ctx, { field: loc })
    for (const k of Object.keys(f)) if (!['path', 'previousPath', 'status', 'binary', 'hunks'].includes(k)) return refuse('UnknownField', ctx, { field: `${loc}/${k}` })
    const p = validGitPath(f.path, ctx, `${loc}/path`); if (!p.ok) return p
    let previousPath: string | undefined
    if (f.previousPath !== undefined) { const pp = validGitPath(f.previousPath, ctx, `${loc}/previousPath`); if (!pp.ok) return pp; previousPath = pp.value }
    if (!isGitStatus(f.status)) return refuse('ValueOutOfRange', ctx, { field: `${loc}/status` })
    if (typeof f.binary !== 'boolean' || !Array.isArray(f.hunks)) return refuse('InvalidArgument', ctx, { field: loc })
    const hunks: GitDiffHunk[] = []
    for (let h = 0; h < f.hunks.length; h += 1) {
      const hk = f.hunks[h]; const hf = `${loc}/hunks/${h}`
      if (!isPlainObject(hk)) return refuse('InvalidArgument', ctx, { field: hf })
      for (const k of Object.keys(hk)) if (!['oldStart', 'oldLines', 'newStart', 'newLines', 'lines'].includes(k)) return refuse('UnknownField', ctx, { field: `${hf}/${k}` })
      for (const k of ['oldStart', 'oldLines', 'newStart', 'newLines'] as const) if (typeof hk[k] !== 'number' || !Number.isInteger(hk[k]) || hk[k] < 0) return refuse('InvalidArgument', ctx, { field: `${hf}/${k}` })
      const oldStart = hk.oldStart as number; const oldLines = hk.oldLines as number; const newStart = hk.newStart as number; const newLines = hk.newLines as number
      if (!Array.isArray(hk.lines) || hk.lines.length > limitValue('MAX_GIT_DIFF_LINES')) return refuse('OversizeInput', ctx, { field: `${hf}/lines` })
      const lines: GitDiffLine[] = []
      for (let l = 0; l < hk.lines.length; l += 1) {
        const ln = hk.lines[l]; const lf = `${hf}/lines/${l}`
        if (!isPlainObject(ln)) return refuse('InvalidArgument', ctx, { field: lf })
        for (const k of Object.keys(ln)) if (!['kind', 'text', 'oldLine', 'newLine'].includes(k)) return refuse('UnknownField', ctx, { field: `${lf}/${k}` })
        if (ln.kind !== 'context' && ln.kind !== 'add' && ln.kind !== 'remove') return refuse('ValueOutOfRange', ctx, { field: `${lf}/kind` })
        if (typeof ln.text !== 'string' || ln.text.length > limitValue('MAX_LINE_LENGTH_CHARS')) return refuse('OversizeInput', ctx, { field: `${lf}/text` })
        for (const k of ['oldLine', 'newLine'] as const) if (ln[k] !== undefined && (typeof ln[k] !== 'number' || !Number.isInteger(ln[k]) || (ln[k] as number) < 0)) return refuse('InvalidArgument', ctx, { field: `${lf}/${k}` })
        const oldLine = ln.oldLine as number | undefined; const newLine = ln.newLine as number | undefined
        lines.push({ kind: ln.kind, text: ln.text, ...(oldLine !== undefined ? { oldLine } : {}), ...(newLine !== undefined ? { newLine } : {}) })
      }
      hunks.push({ oldStart, oldLines, newStart, newLines, lines })
    }
    files.push({ path: p.value, ...(previousPath !== undefined ? { previousPath } : {}), status: f.status, binary: f.binary, hunks })
  }
  return ok({ profileId: pid.value, mode: value.mode, files, totalFiles: value.totalFiles, totalLines: value.totalLines, truncated: value.truncated })
}

export function validateGitLogResult(value: unknown, ctx: CorrelationContext): Outcome<GitLogResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  for (const k of Object.keys(value)) if (!['profileId', 'entries', 'truncated'].includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['profileId', 'entries', 'truncated']) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.truncated !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/truncated' })
  if (!Array.isArray(value.entries) || value.entries.length > limitValue('MAX_GIT_LOG_ENTRIES')) return refuse('OversizeInput', ctx, { field: '/entries' })
  const entries: GitLogEntry[] = []
  for (let i = 0; i < value.entries.length; i += 1) {
    const e = value.entries[i]; const f = `/entries/${i}`
    if (!isPlainObject(e)) return refuse('InvalidArgument', ctx, { field: f })
    for (const k of Object.keys(e)) if (!['commit', 'subject', 'authorName', 'authoredAt', 'parents'].includes(k)) return refuse('UnknownField', ctx, { field: `${f}/${k}` })
    const c = validateGitCommitSha(e.commit, ctx, `${f}/commit`); if (!c.ok) return c
    if (typeof e.subject !== 'string' || e.subject.length > 512 || typeof e.authorName !== 'string' || e.authorName.length > 128 || typeof e.authoredAt !== 'string') return refuse('InvalidArgument', ctx, { field: f })
    if (!Array.isArray(e.parents)) return refuse('InvalidArgument', ctx, { field: `${f}/parents` })
    const parents: string[] = []
    for (let j = 0; j < e.parents.length; j += 1) { const p = validateGitCommitSha(e.parents[j], ctx, `${f}/parents/${j}`); if (!p.ok) return p; parents.push(p.value) }
    entries.push({ commit: c.value, subject: e.subject, authorName: e.authorName, authoredAt: e.authoredAt, parents })
  }
  return ok({ profileId: pid.value, entries, truncated: value.truncated })
}

export function validateGitBranchesResult(value: unknown, ctx: CorrelationContext): Outcome<GitBranchesResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  for (const k of Object.keys(value)) if (!['profileId', 'branches', 'current', 'detached', 'truncated'].includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['profileId', 'branches', 'current', 'detached', 'truncated']) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const pid = validateGitProfileId(value.profileId, ctx); if (!pid.ok) return pid
  if (typeof value.detached !== 'boolean' || typeof value.truncated !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/' })
  if (value.current !== null) { const cur = validateGitBranchName(value.current, ctx, '/current'); if (!cur.ok) return cur }
  if (!Array.isArray(value.branches) || value.branches.length > limitValue('MAX_GIT_BRANCHES')) return refuse('OversizeInput', ctx, { field: '/branches' })
  const branches: GitBranchEntry[] = []
  for (let i = 0; i < value.branches.length; i += 1) {
    const b = value.branches[i]; const f = `/branches/${i}`
    if (!isPlainObject(b)) return refuse('InvalidArgument', ctx, { field: f })
    for (const k of Object.keys(b)) if (!['name', 'current', 'commit'].includes(k)) return refuse('UnknownField', ctx, { field: `${f}/${k}` })
    const name = validateGitBranchName(b.name, ctx, `${f}/name`); if (!name.ok) return name
    const commit = validateGitCommitSha(b.commit, ctx, `${f}/commit`); if (!commit.ok) return commit
    if (typeof b.current !== 'boolean') return refuse('InvalidArgument', ctx, { field: `${f}/current` })
    branches.push({ name: name.value, current: b.current, commit: commit.value })
  }
  return ok({ profileId: pid.value, branches, current: value.current as string | null, detached: value.detached, truncated: value.truncated })
}

function structuralGraph(value: unknown, ctx: CorrelationContext, field: string): Outcome<true> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  if (value.schema !== 'emerald-code-graph/1' || (value.documentType !== 'source-file' && value.documentType !== 'project-manifest' && value.documentType !== 'test-run')) return refuse('SchemaMismatch', ctx, { field })
  if (!isPlainObject(value.file) || typeof value.file.path !== 'string' || typeof value.file.language !== 'string') return refuse('InvalidArgument', ctx, { field })
  if (!isPlainObject(value.root) || !Array.isArray(value.blocks) || !Array.isArray(value.lines) || !Array.isArray(value.declarations) || !Array.isArray(value.invocations) || !Array.isArray(value.relations)) return refuse('InvalidArgument', ctx, { field })
  return ok(true)
}

export function validateApproveStagedBatchInput(value: unknown, ctx: CorrelationContext): Outcome<import('./ports.js').ApproveStagedBatchInput> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  const allowed = ['reviewId', 'correlationId', 'candidateKind', 'operations', 'requestId', 'actor']
  for (const k of Object.keys(value)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  for (const k of ['reviewId', 'correlationId', 'operations']) if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/${k}` })
  const rid = validateId('review', value.reviewId, ctx); if (!rid.ok) return rid
  const corr = validateId('correlation', value.correlationId, ctx); if (!corr.ok) return corr
  const kind = value.candidateKind
  if (kind !== undefined && kind !== 'refactor-cascade' && kind !== 'git-import-modify') return refuse('ValueOutOfRange', ctx, { field: '/candidateKind' })
  if (!Array.isArray(value.operations) || value.operations.length === 0 || value.operations.length > limitValue('MAX_CASCADE_FILES')) return refuse('OversizeInput', ctx, { field: '/operations' })
  const ops: any[] = []
  const seenPaths = new Set<string>(); const seenDocs = new Set<string>()
  for (let i = 0; i < value.operations.length; i += 1) {
    const o = value.operations[i]; const f = `/operations/${i}`
    if (!isPlainObject(o)) return refuse('InvalidArgument', ctx, { field: f })
    const commonAllowed = ['documentId', 'baseRevision', 'graph', 'expectedGraphHash']
    const modeAllowed = kind === 'git-import-modify' ? ['projectId', 'path', 'candidateGraphHash'] : ['title', 'tags']
    const allowedOp = new Set([...commonAllowed, ...modeAllowed])
    for (const k of Object.keys(o)) if (!allowedOp.has(k)) return refuse('UnknownField', ctx, { field: `${f}/${k}` })
    for (const k of [...commonAllowed, ...modeAllowed]) if (!Object.prototype.hasOwnProperty.call(o, k)) return refuse('MissingField', ctx, { field: `${f}/${k}` })
    const doc = bounded(o.documentId, ctx, `${f}/documentId`, 128); if (!doc.ok) return doc
    if (typeof o.baseRevision !== 'number' || !Number.isInteger(o.baseRevision) || o.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `${f}/baseRevision` })
    const g = structuralGraph(o.graph, ctx, `${f}/graph`); if (!g.ok) return g
    if (typeof o.expectedGraphHash !== 'string' || !HEX64.test(o.expectedGraphHash)) return refuse('InvalidArgument', ctx, { field: `${f}/expectedGraphHash` })
    if (kind === 'git-import-modify') {
      if (typeof o.projectId !== 'string' || !PROJECT_RE.test(o.projectId)) return refuse('InvalidArgument', ctx, { field: `${f}/projectId` })
      const p = validateGitWorktreePath(o.path, ctx, `${f}/path`); if (!p.ok) return p
      if (typeof o.candidateGraphHash !== 'string' || !HEX64.test(o.candidateGraphHash)) return refuse('InvalidArgument', ctx, { field: `${f}/candidateGraphHash` })
      if (seenPaths.has(p.value) || seenDocs.has(doc.value)) return refuse('ConflictError', ctx, { field: f, detail: 'duplicate manifest path or documentId' })
      seenPaths.add(p.value); seenDocs.add(doc.value)
      ops.push({ projectId: o.projectId, path: p.value, documentId: doc.value, baseRevision: o.baseRevision, graph: o.graph, expectedGraphHash: o.expectedGraphHash, candidateGraphHash: o.candidateGraphHash })
    } else {
      const title = bounded(o.title, ctx, `${f}/title`, limitValue('MAX_TITLE_CHARS')); if (!title.ok) return title
      if (!Array.isArray(o.tags) || o.tags.length > 64) return refuse('OversizeInput', ctx, { field: `${f}/tags` })
      for (let j = 0; j < o.tags.length; j += 1) {
        if (typeof o.tags[j] !== 'string' || o.tags[j].length === 0 || o.tags[j].length > 128) return refuse('InvalidArgument', ctx, { field: `${f}/tags/${j}` })
        if (isReservedGitAuthorityTag(o.tags[j])) return refuse('InvalidArgument', ctx, { field: '/tags' })
      }
      if (seenDocs.has(doc.value)) return refuse('ConflictError', ctx, { field: f, detail: 'duplicate documentId' })
      seenDocs.add(doc.value)
      ops.push({ documentId: doc.value, baseRevision: o.baseRevision, graph: o.graph, title: title.value, tags: [...o.tags], expectedGraphHash: o.expectedGraphHash })
    }
  }
  return ok({ reviewId: rid.value, correlationId: corr.value, ...(kind !== undefined ? { candidateKind: kind } : {}), operations: ops } as any)
}
