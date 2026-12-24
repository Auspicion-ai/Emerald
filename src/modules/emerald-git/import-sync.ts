import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type ChangeOrigin, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import type { FileDocumentView, FileSummary, ProjectHandle, SourceFileGraph } from '../../shared/emerald/ports.js'
import {
  GIT_ABSENT_GRAPH_HASH,
  gitPendingDocumentId,
  validateGitImportPreviewResult,
  isReservedGitAuthorityTag,
  type GitImportAddCandidate,
  type GitImportDeleteCandidate,
  type GitImportModifyCandidate,
  type GitImportPlanItem,
  type GitImportPreviewResult,
  type GitReviewCandidate,
  type GitSyncConflict
} from '../../shared/emerald/git.js'
import {
  validateGitImportStageResult,
  validateGitReviewStageRequest,
  validateReviewStageRequest,
  type GitImportStageItemResult,
  type GitImportStageResult,
  type ReviewHighlightRange,
  type ReviewStageRequest,
  type ReviewStageSuccessReply,
  type ReviewTarget
} from '../../shared/emerald/review.js'
import {
  composeWorktreeCandidate,
  compareWorktreeText,
  resolveLanguageForProjectPath
} from '../../code-graph/worktree-sync.js'
import { isPathInManagedScope, validateManagedPath } from './path-jail.js'
import { resolveProfileForOperation, type ResolvedGitProfile } from './profiles.js'
import {
  addTitleForPath,
  classifyWorktreeFailure,
  deepClone,
  deriveHighlightRanges,
  graphHashOf,
  sha256Hex
} from './import-classify.js'
import { deriveStagingRequestId, type ReviewStageClient } from './review-stage-client.js'
import type { ImportPreviewRecord } from './preview-store.js'
import type { GitSyncDeps, GitSyncContext } from './export-sync.js'
import { runWithProfileLease, type ProfileLockManager } from './locks.js'

export interface ImportSyncDeps extends GitSyncDeps {
  readonly stage: ReviewStageClient
}

export interface ImportPlanItemInternal {
  readonly item: GitImportPlanItem
  readonly candidateGraph?: SourceFileGraph
  readonly highlightRanges?: readonly ReviewHighlightRange[]
  readonly language?: string
  readonly title?: string
  readonly manifestBaseRevision?: number
}

interface ImportPlan {
  readonly profile: ResolvedGitProfile
  readonly project: ProjectHandle
  readonly manifestRevision: number
  readonly worktreeSnapshotHash: string
  readonly items: readonly ImportPlanItemInternal[]
  readonly conflicts: readonly GitSyncConflict[]
  readonly candidateHashes: Readonly<Record<string, string>>
  readonly planHash: string
}

function limitOf(deps: { readonly limits?: GitSyncDeps['limits'] }, key: string): number {
  const v = deps.limits?.[key]
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  return limitValue(key)
}
function principalOf(ctx: any): string { return typeof ctx?.actor === 'string' ? ctx.actor : typeof ctx?.principal === 'string' ? ctx.principal : '' }
function fenceDigestOf(ctx: any): string {
  const f = ctx?.fence
  return f && f.active === true && typeof f.fenceDigest === 'string' ? f.fenceDigest : 'inactive'
}
function lineCount(text: string): number {
  if (text.length === 0) return 0
  const n = text.replace(/\r\n?/g, '\n')
  return n.endsWith('\n') ? n.split('\n').length - 1 : n.split('\n').length
}

interface ExistingDocInfo {
  readonly summary: FileSummary
  readonly doc: FileDocumentView
  readonly graph: SourceFileGraph
  readonly graphHash: string
  readonly compiledText: string
  readonly exportSha: string
  readonly lineCount: number
  readonly revision: number
}

async function buildImportPlan(profile: ResolvedGitProfile, ctx: CorrelationContext, deps: ImportSyncDeps): Promise<Outcome<ImportPlan>> {
  const pid = profile.record.profileId
  const projectId = profile.record.projectId
  const project = await deps.store.getProject({ projectId, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any)
  if (!project.ok) return project
  const files = await deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any)
  if (!files.ok) return files
  if (files.value.length > limitOf(deps, 'MAX_PROJECT_FILES')) return refuse('TooManyFiles', ctx, { subject: projectId, field: '/files', detail: 'MAX_PROJECT_FILES exceeded' })
  const managedManifest = files.value.filter((s) => isPathInManagedScope(profile.record, s.path)).sort((a, b) => a.path.localeCompare(b.path))
  if (managedManifest.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })
  const docIds = managedManifest.map((f) => f.documentId)
  const docs = docIds.length > 0 ? await deps.store.getFileDocuments({ documentIds: docIds, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) } as any) : ok([] as FileDocumentView[])
  if (!docs.ok) return docs as Outcome<never>

  const conflicts: GitSyncConflict[] = []
  const existingByPath = new Map<string, ExistingDocInfo>()
  const manifestPathSet = new Set<string>()
  const manifestDocSet = new Set<string>()
  for (const summary of managedManifest) {
    if (manifestPathSet.has(summary.path) || manifestDocSet.has(summary.documentId)) {
      conflicts.push({ path: summary.path, kind: 'path-conflict' })
      continue
    }
    manifestPathSet.add(summary.path)
    manifestDocSet.add(summary.documentId)
    const doc = docs.value.find((d) => d.documentId === summary.documentId)
    if (!doc) { conflicts.push({ path: summary.path, kind: 'graph-invalid' }); continue }
    const validated = deps.graph.validateGraph({ graph: doc.graph, correlationId: ctx.correlationId })
    if (!validated.ok) { conflicts.push({ path: summary.path, kind: 'graph-invalid' }); continue }
    const compiled = deps.graph.compileExport({ graph: validated.value.graph, revision: doc.revision, correlationId: ctx.correlationId })
    if (!compiled.ok) { conflicts.push({ path: summary.path, kind: 'graph-invalid' }); continue }
    const exportSha = sha256Hex(compiled.value.text)
    existingByPath.set(summary.path, {
      summary, doc, graph: validated.value.graph, graphHash: validated.value.graphHash,
      compiledText: compiled.value.text, exportSha, lineCount: compiled.value.lineCount, revision: doc.revision
    })
  }

  const listed = await deps.port.listFiles({ profileId: pid, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) })
  if (!listed.ok) return listed
  if (listed.value.truncated) return refuse('OversizeInput', ctx, { subject: pid, field: '/files', detail: 'MAX_GIT_FILES exceeded' })
  if (listed.value.files.length > limitOf(deps, 'MAX_GIT_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/files', detail: 'MAX_GIT_FILES exceeded' })

  const worktreeManaged = listed.value.files
    .filter((f) => isPathInManagedScope(profile.record, f.path))
    .sort((a, b) => a.path.localeCompare(b.path))
  if (worktreeManaged.length > limitOf(deps, 'MAX_GIT_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/files', detail: 'MAX_GIT_FILES exceeded' })
  if (worktreeManaged.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })

  const items: ImportPlanItemInternal[] = []
  const candidateHashes: Record<string, string> = {}
  const snapshotEntries: Array<{ path: string; sha256: string | null; size: number }> = []
  const worktreePathSet = new Set<string>()

  for (const wf of worktreeManaged) {
    const mp = validateManagedPath(profile.record, wf.path, ctx)
    if (!mp.ok) return mp
    const p = mp.value
    worktreePathSet.add(p)
    if (wf.size > limitOf(deps, 'MAX_SOURCE_FILE_BYTES')) {
      conflicts.push({ path: p, kind: 'oversize' })
      snapshotEntries.push({ path: p, sha256: null, size: wf.size })
      continue
    }
    const read = await deps.port.readFile({ profileId: pid, path: p, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) })
    if (!read.ok) {
      if (read.refusal.name === 'FileTooLarge') { conflicts.push({ path: p, kind: 'oversize' }); snapshotEntries.push({ path: p, sha256: null, size: wf.size }); continue }
      if (read.refusal.name === 'PathOutsideProject' || read.refusal.name === 'PathInvalid') return read
      return read
    }
    snapshotEntries.push({ path: p, sha256: read.value.sha256, size: read.value.size })
    if (read.value.binary || read.value.text === undefined) { conflicts.push({ path: p, kind: 'binary' }); continue }
    const text = read.value.text
    if (lineCount(text) > limitOf(deps, 'MAX_SOURCE_FILE_LINES')) { conflicts.push({ path: p, kind: 'oversize' }); continue }
    const language = resolveLanguageForProjectPath(p)
    if (!language) { conflicts.push({ path: p, kind: 'unsupported' }); continue }
    const existing = existingByPath.get(p)
    if (existing) {
      const cmp = compareWorktreeText({ compiled: { text: existing.compiledText, sha256: existing.exportSha, lineCount: existing.lineCount, revision: existing.revision }, worktreeText: text, correlationId: ctx.correlationId })
      if (!cmp.ok) { conflicts.push({ path: p, kind: 'graph-invalid' }); continue }
      if (cmp.value.classification === 'unchanged') continue
      const composed = await composeWorktreeCandidate({ path: p, text, language, previousGraph: existing.graph, revision: existing.revision, correlationId: ctx.correlationId }, { clock: deps.clock })
      if (!composed.ok) {
        const kind = classifyWorktreeFailure(composed.refusal.name)
        if (kind) { conflicts.push({ path: p, kind }); continue }
        return composed as Outcome<never>
      }
      const graph = composed.value.graph
      if (graph.file.language !== language) return refuse('InvalidArgument', ctx, { field: '/language', detail: 'candidate language must equal candidateGraph.language' })
      const candidateGraphHash = graphHashOf(graph)
      if (candidateGraphHash === existing.graphHash) continue
      candidateHashes[p] = candidateGraphHash
      items.push({
        item: { path: p, classification: 'modify', candidateKind: 'git-import-modify', documentId: existing.summary.documentId, baseRevision: existing.revision, graphHash: existing.graphHash, candidateGraphHash },
        candidateGraph: graph,
        highlightRanges: deriveHighlightRanges(existing.compiledText, text)
      })
    } else {
      const composed = await composeWorktreeCandidate({ path: p, text, language, correlationId: ctx.correlationId }, { clock: deps.clock })
      if (!composed.ok) {
        const kind = classifyWorktreeFailure(composed.refusal.name)
        if (kind) { conflicts.push({ path: p, kind }); continue }
        return composed as Outcome<never>
      }
      const graph = composed.value.graph
      if (graph.file.language !== language) return refuse('InvalidArgument', ctx, { field: '/language', detail: 'candidate language must equal candidateGraph.language' })
      const candidateGraphHash = graphHashOf(graph)
      const title = addTitleForPath(p, limitValue('MAX_TITLE_CHARS'))
      if (title.length === 0) return refuse('InvalidArgument', ctx, { field: '/title', detail: 'add title must not be empty' })
      const tags: string[] = []
      if (tags.some((t) => isReservedGitAuthorityTag(t))) return refuse('InvalidArgument', ctx, { field: '/tags' })
      candidateHashes[p] = candidateGraphHash
      items.push({
        item: { path: p, classification: 'add', candidateKind: 'git-import-add', candidateGraphHash, manifestBaseRevision: project.value.revision },
        candidateGraph: graph,
        highlightRanges: deriveHighlightRanges(undefined, text),
        language,
        title,
        manifestBaseRevision: project.value.revision
      })
    }
  }

  // Deletes: managed manifest entries absent in worktree.
  for (const [p, existing] of [...existingByPath.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (worktreePathSet.has(p)) continue
    const manifestBaseRevision = project.value.revision
    candidateHashes[p] = GIT_ABSENT_GRAPH_HASH
    items.push({
      item: {
        path: p, classification: 'delete', candidateKind: 'git-import-delete',
        documentId: existing.summary.documentId, baseRevision: existing.revision,
        graphHash: existing.graphHash, candidateGraphHash: GIT_ABSENT_GRAPH_HASH,
        manifestBaseRevision
      },
      manifestBaseRevision
    })
  }

  if (items.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })
  if (conflicts.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: pid, field: '/conflicts', detail: 'MAX_GIT_SYNC_FILES exceeded' })
  items.sort((a, b) => a.item.path.localeCompare(b.item.path))
  conflicts.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind))
  const snapshotHash = sha256Hex(canonicalJsonString(snapshotEntries))
  const publicItems = items.map((i) => i.item)
  const planHash = sha256Hex(canonicalJsonString({
    profileId: pid,
    profileVersion: profile.record.profileVersion,
    projectId,
    manifestRevision: project.value.revision,
    worktreeSnapshotHash: snapshotHash,
    items: publicItems,
    conflicts,
    candidateHashes
  }))
  return ok({
    profile,
    project: project.value,
    manifestRevision: project.value.revision,
    worktreeSnapshotHash: snapshotHash,
    items,
    conflicts,
    candidateHashes,
    planHash
  })
}

export interface ImportApplyToolContext extends GitSyncContext {
  readonly origin: ChangeOrigin
  readonly principal: string
  readonly actor: string
  readonly transport: string
  readonly kind: 'human' | 'agent'
  readonly roles: readonly string[]
  readonly sessionId?: string
  readonly fence?: any
}

export async function previewImport(profileId: string, ctx: GitSyncContext, deps: ImportSyncDeps): Promise<Outcome<GitImportPreviewResult>> {
  try {
    const resolved = resolveProfileForOperation(deps.profiles, deps.rootResolver, profileId, ctx)
    if (!resolved.ok) return resolved as Outcome<never>
    const plan = await buildImportPlan(resolved.value, ctx, deps)
    if (!plan.ok) return plan as Outcome<never>
    if (plan.value.items.length === 0 && plan.value.conflicts.length === 0) {
      return refuse('NoChanges', ctx, { subject: profileId, field: '/items', detail: 'no import changes' })
    }
    const now = deps.clock.now()
    const issuedMs = Date.parse(now)
    if (!Number.isFinite(issuedMs)) return refuse('InternalError', ctx, { subject: profileId, field: '/clock', detail: 'clock unavailable' })
    const expiresAt = new Date(issuedMs + limitOf(deps, 'MAX_GIT_PREVIEW_AGE_MS')).toISOString()
    const publicItems = plan.value.items.map((i) => i.item)
    const record: Omit<ImportPreviewRecord, 'tokenHash'> = {
      principalId: principalOf(ctx),
      profileId,
      projectId: resolved.value.record.projectId,
      profileVersion: resolved.value.record.profileVersion,
      planHash: plan.value.planHash,
      fenceDigest: fenceDigestOf(ctx),
      issuedAt: now,
      expiresAt,
      consumed: false,
      kind: 'import',
      manifestRevision: plan.value.manifestRevision,
      worktreeSnapshotHash: plan.value.worktreeSnapshotHash,
      conflicts: plan.value.conflicts,
      items: publicItems,
      candidateHashes: plan.value.candidateHashes
    }
    const put = deps.previews.put(record, deps.randomBytes, now, ctx)
    if (!put.ok) return put as Outcome<never>
    const result = {
      profileId,
      projectId: resolved.value.record.projectId,
      profileVersion: resolved.value.record.profileVersion,
      planHash: plan.value.planHash,
      items: publicItems,
      conflicts: plan.value.conflicts,
      previewToken: put.value.token,
      expiresAt,
      correlationId: ctx.correlationId
    }
    const validatedResult = validateGitImportPreviewResult(result, ctx)
    if (!validatedResult.ok) return refuse('InternalError', ctx, { subject: profileId, field: validatedResult.refusal.field, detail: 'invalid import preview result' })
    return ok(validatedResult.value)
  } catch {
    return refuse('InternalError', ctx, { subject: profileId, detail: 'import preview failed' })
  }
}

interface StageWorkItem {
  readonly item: GitImportPlanItem
  readonly candidateKind: GitReviewCandidate['candidateKind']
  readonly paths: readonly string[]
  readonly pathKey: string
  readonly targets: ReviewTarget[]
  readonly candidateChange: GitReviewCandidate
}

function buildStageWorkItems(profileId: string, projectId: string, plan: ImportPlan): StageWorkItem[] {
  const work: StageWorkItem[] = []
  const modifies = plan.items.filter((i) => i.item.classification === 'modify').sort((a, b) => a.item.path.localeCompare(b.item.path))
  if (modifies.length > 0) {
    const files: GitImportModifyCandidate['files'][number][] = []
    const targets: ReviewTarget[] = []
    for (const m of modifies) {
      const it = m.item
      const graph = deepClone(m.candidateGraph!) as SourceFileGraph
      files.push({
        path: it.path,
        documentId: it.documentId!,
        baseRevision: it.baseRevision!,
        graphHash: it.graphHash!,
        candidateGraphHash: it.candidateGraphHash!,
        candidateGraph: graph
      })
      targets.push({
        documentId: it.documentId!,
        path: it.path,
        baseRevision: it.baseRevision!,
        graphHash: it.graphHash!,
        candidateGraphHash: it.candidateGraphHash!,
        highlightRanges: [...(m.highlightRanges ?? [])].map((r) => ({ ...r })),
        priorState: 'existing',
        changeKind: 'modify'
      })
    }
    const candidate: GitImportModifyCandidate = { candidateKind: 'git-import-modify', profileId, projectId, files }
    const paths = modifies.map((m) => m.item.path).sort()
    work.push({ item: modifies[0]!.item, candidateKind: 'git-import-modify', paths, pathKey: paths.join('\n'), targets, candidateChange: candidate })
  }
  const adds = plan.items.filter((i) => i.item.classification === 'add').sort((a, b) => a.item.path.localeCompare(b.item.path))
  for (const a of adds) {
    const it = a.item
    const graph = deepClone(a.candidateGraph!) as SourceFileGraph
    const candidate: GitImportAddCandidate = {
      candidateKind: 'git-import-add',
      profileId,
      projectId,
      path: it.path,
      language: a.language!,
      title: a.title!,
      tags: [],
      manifestBaseRevision: a.manifestBaseRevision!,
      candidateGraphHash: it.candidateGraphHash!,
      candidateGraph: graph
    }
    const target: ReviewTarget = {
      documentId: gitPendingDocumentId(projectId, it.path),
      path: it.path,
      baseRevision: 0,
      graphHash: GIT_ABSENT_GRAPH_HASH,
      candidateGraphHash: it.candidateGraphHash!,
      highlightRanges: [...(a.highlightRanges ?? [])].map((r) => ({ ...r })),
      priorState: 'absent',
      changeKind: 'add'
    }
    work.push({ item: it, candidateKind: 'git-import-add', paths: [it.path], pathKey: it.path, targets: [target], candidateChange: candidate })
  }
  const deletes = plan.items.filter((i) => i.item.classification === 'delete').sort((a, b) => a.item.path.localeCompare(b.item.path))
  for (const d of deletes) {
    const it = d.item
    const candidate: GitImportDeleteCandidate = {
      candidateKind: 'git-import-delete',
      profileId,
      projectId,
      path: it.path,
      documentId: it.documentId!,
      baseRevision: it.baseRevision!,
      graphHash: it.graphHash!,
      candidateGraphHash: GIT_ABSENT_GRAPH_HASH,
      manifestBaseRevision: d.manifestBaseRevision!
    }
    const target: ReviewTarget = {
      documentId: it.documentId!,
      path: it.path,
      baseRevision: it.baseRevision!,
      graphHash: it.graphHash!,
      candidateGraphHash: GIT_ABSENT_GRAPH_HASH,
      highlightRanges: [],
      priorState: 'existing',
      changeKind: 'delete',
      manifestBaseRevision: d.manifestBaseRevision!
    }
    work.push({ item: it, candidateKind: 'git-import-delete', paths: [it.path], pathKey: it.path, targets: [target], candidateChange: candidate })
  }
  return work
}

export async function applyImport(previewToken: string, ctx: ImportApplyToolContext, deps: ImportSyncDeps): Promise<Outcome<GitImportStageResult> & { readonly stagedCount?: number; readonly __editorReply?: boolean }> {
  try {
    const now = deps.clock.now()
    if (!Number.isFinite(Date.parse(now))) return refuse('InternalError', ctx, { subject: 'import', field: '/clock', detail: 'clock unavailable' })
    const consumed = deps.previews.consume({ token: previewToken, kind: 'import', expectedFenceDigest: fenceDigestOf(ctx), now, ctx })
    if (!consumed.ok) return consumed as any
    const rec = consumed.value as ImportPreviewRecord
    const profileId = rec.profileId
    const resolved = resolveProfileForOperation(deps.profiles, deps.rootResolver, profileId, ctx)
    if (!resolved.ok) return resolved as any
    if (resolved.value.record.profileVersion !== rec.profileVersion || resolved.value.record.projectId !== rec.projectId) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/profileVersion', detail: 'profile changed since preview' })
    }
    if (resolved.value.record.readOnly) return refuse('ReadOnlyProject', ctx, { subject: profileId, field: '/profileId', detail: 'profile is read-only' })
    const runApply = async (): Promise<Outcome<GitImportStageResult> & { readonly stagedCount?: number; readonly __editorReply?: boolean }> => {
    const plan = await buildImportPlan(resolved.value, ctx, deps)
    if (!plan.ok) return plan as any
    if (plan.value.planHash !== rec.planHash || plan.value.manifestRevision !== rec.manifestRevision || plan.value.worktreeSnapshotHash !== rec.worktreeSnapshotHash) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/planHash', detail: 'import plan drifted since preview' })
    }
    if (canonicalJsonString(plan.value.items.map((i) => i.item)) !== canonicalJsonString(rec.items) || canonicalJsonString(plan.value.conflicts) !== canonicalJsonString(rec.conflicts) || canonicalJsonString(plan.value.candidateHashes) !== canonicalJsonString(rec.candidateHashes)) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/planHash', detail: 'import plan drifted since preview' })
    }
    if (plan.value.conflicts.length > 0 || rec.conflicts.length > 0) {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/conflicts', detail: 'import preview has conflicts' })
    }
    const work = buildStageWorkItems(profileId, rec.projectId, plan.value)
    if (work.length === 0) return refuse('ConflictError', ctx, { subject: profileId, field: '/items', detail: 'no import items to stage' })
    if (work.length > limitOf(deps, 'MAX_GIT_SYNC_FILES')) return refuse('OversizeInput', ctx, { subject: profileId, field: '/items', detail: 'MAX_GIT_SYNC_FILES exceeded' })

    const createdAt = deps.clock.now()
    const createdMs = Date.parse(createdAt)
    if (!Number.isFinite(createdMs)) return refuse('InternalError', ctx, { subject: profileId, detail: 'clock unavailable' })
    const expiresAt = new Date(createdMs + limitOf(deps, 'MAX_PENDING_REVIEW_AGE_MS')).toISOString()
    const prepared: Array<{ readonly work: StageWorkItem; readonly request: ReviewStageRequest; readonly requestId: string; readonly canonicalPayloadHash: string }> = []
    for (let index = 0; index < work.length; index += 1) {
      const w = work[index]!
      const requestId = deriveStagingRequestId(plan.value.planHash, index, w.pathKey)
      const payload: ReviewStageRequest = {
        projectId: rec.projectId,
        origin: ctx.origin,
        actingAgent: {
          principalId: principalOf(ctx),
          transport: ctx.transport,
          tool: 'emerald.git.import_apply',
          correlationId: ctx.correlationId
        },
        target: w.targets,
        candidateChange: w.candidateChange,
        createdAt,
        expiresAt,
        correlationId: ctx.correlationId,
        requestId
      }
      let canonicalPayload: string
      try { canonicalPayload = canonicalJsonString(payload) } catch {
        return refuse('InvalidArgument', ctx, { subject: profileId, field: '/stageRequest', detail: 'stage request not canonical JSON' })
      }
      if (Buffer.byteLength(canonicalPayload, 'utf8') > limitOf(deps, 'MAX_GRAPH_PAYLOAD_BYTES')) {
        return refuse('OversizeInput', ctx, { subject: profileId, field: '/stageRequest', detail: 'MAX_GRAPH_PAYLOAD_BYTES exceeded' })
      }
      const canonicalPayloadHash = sha256Hex(canonicalPayload)
      const validated = validateGitReviewStageRequest(payload, ctx)
      if (!validated.ok) return validated as Outcome<never>
      prepared.push({ work: w, request: validated.value.request, requestId, canonicalPayloadHash })
    }
    const staged: GitImportStageItemResult[] = []
    for (const p of prepared) {
      let reply: Outcome<ReviewStageSuccessReply>
      try {
        reply = await deps.stage.request(p.request, p.requestId, p.canonicalPayloadHash, ctx as any)
      } catch {
        const out: any = refuse('InternalError', ctx, { subject: profileId, field: '/stageReply', detail: 'import staging failed' })
        if (staged.length > 0) out.stagedCount = staged.length
        return out
      }
      if (!reply.ok) {
        const out: any = { ...reply }
        if (staged.length > 0) out.stagedCount = staged.length
        if ((reply as any).__editorReply === true) out.__editorReply = true
        return out
      }
      const success: ReviewStageSuccessReply = reply.value
      staged.push({
        candidateKind: p.work.candidateKind,
        paths: [...p.work.paths],
        status: 'review-required',
        reviewId: success.reviewId,
        highlights: success.highlights,
        targets: success.targets,
        expiresAt: success.expiresAt
      })
    }
    const result: GitImportStageResult = {
      status: 'review-required',
      profileId,
      projectId: rec.projectId,
      items: staged,
      stagedCount: staged.length,
      zeroAuthorityMutation: true,
      correlationId: ctx.correlationId,
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {})
    }
    const validatedResult = validateGitImportStageResult(result, ctx)
    if (!validatedResult.ok) return refuse('InternalError', ctx, { subject: profileId, detail: 'invalid stage result' })
    return ok(validatedResult.value)
    }
    if (!deps.locks) return refuse('InternalError', ctx, { subject: profileId, field: '/locks', detail: 'profile lock manager unavailable' })
    return await runWithProfileLease(deps.locks, profileId, 'exclusive', ctx, runApply)
  } catch {
    return refuse('InternalError', ctx, { subject: 'import', detail: 'import apply failed' })
  }
}

void validateReviewStageRequest
void (null as unknown as Refusal)
