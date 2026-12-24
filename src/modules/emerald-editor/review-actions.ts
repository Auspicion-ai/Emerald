import { createHash } from 'node:crypto'
import {
  GATED_TOOLS,
  ID_PATTERNS,
  REVIEW_POLICY,
  TOOL_BY_NAME,
  limitValue
} from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { emitInfo, emitRefusal, redactDetail, type LogSink } from '../../shared/emerald/log.js'
import { compareStrings, sortBulkReviewItems } from '../../shared/emerald/ordering.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdPort, type InvocationHandle, type Outcome } from '../../shared/emerald/result.js'
import {
  buildReviewAgentFeedback,
  redactReviewCommentForLog,
  requireReviewActionAuthority,
  validateReviewBulkAction,
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewId,
  type PendingReview,
  type ReviewActingAgent,
  type ReviewAgentFeedback,
  type ReviewBulkAction,
  type ReviewBulkSnapshot,
  type ReviewFilter,
  type ReviewTarget,
  type ReviewSelfApprovalInput,
  type TrustedCallerContext,
  validateGitReviewCandidate,
  validateReviewTargetsForGitCandidate,
  validateReviewTargetDeletionExtension,
  type GitReviewCandidateKind
} from '../../shared/emerald/review.js'
import { GIT_ABSENT_GRAPH_HASH, validateApproveStagedDeletionInput, type StagedDeletionReceipt } from '../../shared/emerald/git.js'
import { isPlainObject } from '../../shared/emerald/validate.js'
import { resolveAgentFenceContext, type AgentFencePolicySnapshot, requireAgentFenceReviewCurrent } from '../../shared/emerald/agent-fence.js'
import type { CodeGraphPort, CodeStorePort, ToolContext } from '../../shared/emerald/ports.js'
import { emitEvent, isLogSink, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'
import type { ReviewStore } from './review-store.js'

export type PendingReviewTarget = ReviewTarget

export interface ReviewActionResult {
  readonly reviewId: string
  readonly action: 'approve' | 'reject' | 'revise'
  readonly status: 'approved' | 'rejected' | 'revise-requested'
  readonly committedTargets?: ReviewTarget[]
  readonly agentPinged?: boolean
  readonly commentDelivered: boolean
  readonly feedback?: ReviewAgentFeedback
  readonly deletionReceipt?: StagedDeletionReceipt
}

export interface ReviewBulkCommittedEntry {
  readonly reviewId: string
  readonly deletionReceipt?: StagedDeletionReceipt
}

export interface ReviewBulkResult {
  readonly bulkAction: ReviewBulkAction
  readonly snapshotCount: number
  readonly processedGroups: string[]
  readonly committed: ReviewBulkCommittedEntry[]
  readonly stopGroup?: string
  readonly commentDeliveries: number
}

export type AgentFeedbackSink =
  | { readonly deliver: (feedback: ReviewAgentFeedback) => unknown }
  | { readonly send?: (feedback: ReviewAgentFeedback) => unknown }
  | ((feedback: ReviewAgentFeedback) => unknown)

export interface EditorActionContext extends ToolContext {}

export interface ReviewActionsDeps {
  readonly store: ReviewStore
  readonly codeStore: CodeStorePort
  readonly graph: CodeGraphPort
  readonly logger?: RefusalLogger
  readonly events: EventBus
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly feedback?: AgentFeedbackSink
  readonly limits?: LimitOverrides
  readonly fencePolicy?: AgentFencePolicySnapshot | null
  readonly fencePolicyProvider?: () => Outcome<AgentFencePolicySnapshot | null>
}

interface CommentDelivery {
  readonly commentDelivered: boolean
  readonly feedback?: ReviewAgentFeedback
}

interface InternalApproval {
  readonly targets: ReviewTarget[]
  readonly deletionReceipt?: StagedDeletionReceipt
}


const RESERVED_TAG_PREFIXES = ['emerald', 'emerald:doc:', 'emerald:project:', 'emerald:path:', 'emerald:nonce:']

function descriptiveTags(tags: unknown, fallback: readonly string[] = []): string[] {
  const raw = Array.isArray(tags) ? tags : fallback
  const out: string[] = []
  for (const tag of raw) {
    if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) continue
    if (RESERVED_TAG_PREFIXES.some((p) => tag === p || tag.startsWith(p))) continue
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

const APPROVAL_CTX_FALLBACK: CorrelationContext = { correlationId: 'review-action' }

function safeLog(sink: RefusalLogger | undefined): LogSink | undefined {
  if (!sink) return undefined
  return isLogSink(sink) ? sink : undefined
}

function limit(deps: { readonly limits?: LimitOverrides }, key: string): number {
  const override = deps.limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function ctxOf(ctx: Partial<ToolContext> | undefined): CorrelationContext & { readonly requestId?: string; readonly actor?: string } {
  const raw = ctx && typeof ctx.correlationId === 'string' && new RegExp(ID_PATTERNS.correlation).test(ctx.correlationId)
    ? ctx.correlationId
    : 'review-action'
  return {
    correlationId: raw,
    ...(ctx && typeof ctx.requestId === 'string' ? { requestId: ctx.requestId } : {}),
    ...(ctx && typeof ctx.actor === 'string' ? { actor: ctx.actor } : {})
  }
}

function callerFromCtx(ctx: EditorActionContext | undefined, correlationId: string): TrustedCallerContext {
  return {
    transport: typeof ctx?.transport === 'string' ? ctx.transport : '',
    roles: Array.isArray(ctx?.roles) ? [...ctx.roles] : [],
    kind: ctx?.kind === 'human' ? 'human' : 'agent',
    origin: ctx?.origin === 'human' || ctx?.origin === 'llm' || ctx?.origin === 'mcp' ? ctx.origin : 'mcp',
    principal: typeof ctx?.principal === 'string' ? ctx.principal : '',
    ...(typeof ctx?.sessionId === 'string' ? { sessionId: ctx.sessionId } : {}),
    correlationId,
    ...(typeof ctx?.requestId === 'string' ? { requestId: ctx.requestId } : {})
  }
}

function targetMetadata(targets: readonly ReviewTarget[]): unknown[] {
  return targets.map((t) => ({
    documentId: t.documentId,
    ...(t.path !== undefined ? { path: t.path } : {}),
    baseRevision: t.baseRevision,
    graphHash: t.graphHash,
    candidateGraphHash: t.candidateGraphHash,
    highlightRanges: t.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })),
    priorState: t.priorState
  }))
}

function plainComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined> {
  const v = validateReviewComment(value, ctx)
  if (!v.ok) return refuse(v.refusal.name, ctx, { field: '/comment', detail: v.refusal.detail })
  if (v.value === undefined) return ok(undefined)
  // Empty comment is normalized to omitted; whitespace-only comments are allowed as text unless control-only.
  if (v.value.length === 0) return ok(undefined)
  return ok(v.value)
}

function validateSingleActionArgs(args: unknown, ctx: CorrelationContext): Outcome<{ readonly reviewId: string; readonly comment?: string }> {
  if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
  for (const key of Object.keys(args)) {
    if (key !== 'reviewId' && key !== 'comment') {
      return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized key' })
    }
  }
  if (!Object.prototype.hasOwnProperty.call(args, 'reviewId') || args.reviewId === undefined) {
    return refuse('MissingField', ctx, { field: '/reviewId', detail: 'required field missing' })
  }
  const reviewId = validateReviewId(args.reviewId, ctx)
  if (!reviewId.ok) return refuse(reviewId.refusal.name, ctx, { field: '/reviewId', detail: reviewId.refusal.detail })
  const comment = plainComment(args.comment, ctx)
  if (!comment.ok) return comment
  return ok({ reviewId: reviewId.value, ...(comment.value !== undefined ? { comment: comment.value } : {}) })
}

function validateBulkArgs(args: unknown, ctx: CorrelationContext): Outcome<{
  readonly bulkAction: ReviewBulkAction
  readonly snapshot: ReviewBulkSnapshot
  readonly comment?: string
}> {
  if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
  const allowed = new Set(['bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount', 'comment'])
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized key' })
  }
  for (const key of ['bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount'] as const) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
      return refuse('MissingField', ctx, { field: `/${key}`, detail: 'required field missing' })
    }
  }
  if (typeof args.bulkAction !== 'string') return refuse('InvalidArgument', ctx, { field: '/bulkAction' })
  const bulkAction = validateReviewBulkAction(args.bulkAction, ctx)
  // Shared validateReviewBulkAction maps unknown values to SchemaMismatch; user args use ValueOutOfRange.
  const allowedBulk = REVIEW_POLICY.queuePane.bulkActions as readonly string[]
  if (!allowedBulk.includes(args.bulkAction)) {
    return refuse('ValueOutOfRange', ctx, { field: '/bulkAction', detail: 'unknown bulk action' })
  }
  if (!bulkAction.ok) return refuse('ValueOutOfRange', ctx, { field: '/bulkAction', detail: 'unknown bulk action' })
  const snapshot = validateReviewBulkSnapshot({
    filter: args.filter,
    reviewIdSnapshot: args.reviewIdSnapshot,
    expectedCount: args.expectedCount
  }, ctx)
  if (!snapshot.ok) return snapshot
  const comment = plainComment(args.comment, ctx)
  if (!comment.ok) return comment
  return ok({
    bulkAction: snapshot.value ? (args.bulkAction as ReviewBulkAction) : (args.bulkAction as ReviewBulkAction),
    snapshot: snapshot.value,
    ...(comment.value !== undefined ? { comment: comment.value } : {})
  })
}

function graphContainsNode(graph: unknown, nodeId: string): boolean {
  if (!graph || typeof graph !== 'object') return false
  const g = graph as any
  if (g.root?.id === nodeId) return true
  for (const key of ['blocks', 'lines', 'declarations', 'invocations']) {
    if (Array.isArray(g[key]) && g[key].some((n: any) => n && n.id === nodeId)) return true
  }
  return false
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export class ReviewActions {
  private readonly deps: ReviewActionsDeps
  private lastGroupFailure: { readonly refusal: { readonly name: Parameters<typeof refuse>[0]; readonly subject?: string; readonly field?: string; readonly detail?: string; readonly correlationId: string } } | undefined

  constructor(deps: ReviewActionsDeps) {
    this.deps = deps
  }

  private now(): string {
    try {
      const value = this.deps.clock.now()
      if (typeof value === 'string' && value.length > 0) return value
    } catch {
      /* fall through */
    }
    return '1970-01-01T00:00:00.000Z'
  }

  private operationName(action: 'approve' | 'reject' | 'revise' | 'bulk'): string {
    return action === 'bulk' ? 'review-bulk' : `review-${action}`
  }

  private logRefusal(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    refusal: { readonly name: Parameters<typeof refuse>[0]; readonly correlationId: string; readonly subject?: string; readonly field?: string; readonly detail?: string },
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): void {
    const sink = safeLog(this.deps.logger)
    if (!sink) return
    if (refusal.name === 'Unauthenticated') return
    emitRefusal(sink, 'editor-ui', this.operationName(action), this.operationName(action), refusal as never, this.deps.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
    })
  }

  private failure<T>(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    name: Parameters<typeof refuse>[0],
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    spec: { readonly subject?: string; readonly field?: string; readonly detail?: string },
    log = true
  ): Outcome<T> {
    const out = refuse(name, ctx, spec)
    if (log) this.logRefusal(action, out.refusal, ctx)
    return out
  }

  private failFrom<T>(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    outcome: Outcome<unknown>,
    log = true
  ): Outcome<T> {
    if (!outcome.ok) {
      if (log) this.logRefusal(action, outcome.refusal, ctx)
      return outcome as Outcome<T>
    }
    return outcome as unknown as Outcome<T>
  }

  private checkAuthority(
    action: 'approve' | 'reject' | 'revise' | 'bulk' | ReviewBulkAction,
    ctx: EditorActionContext | undefined,
    correlationId: string,
    actingAgentPrincipalId?: string,
    selfApproval?: ReviewSelfApprovalInput
  ): Outcome<true> {
    const caller = callerFromCtx(ctx, correlationId)
    const mapped = action === 'bulk' ? 'approve-all' : action
    return requireReviewActionAuthority(caller, mapped, actingAgentPrincipalId, selfApproval)
  }

  private selfApprovalFor(review: PendingReview, action: 'approve' | 'approve-all'): ReviewSelfApprovalInput | undefined {
    if (!isPlainObject(review.candidateChange)) return undefined
    const kind = review.candidateChange.candidateKind
    if (kind !== 'git-import-modify' && kind !== 'git-import-add' && kind !== 'git-import-delete') return undefined
    const delivery = this.deps.store.getDelivery?.(review.reviewId)
    return {
      reviewOrigin: review.origin,
      action,
      tool: review.actingAgent.tool,
      candidateKind: kind as GitReviewCandidateKind,
      actingAgentPrincipalId: review.actingAgent.principalId,
      actingAgentKind: (delivery?.principalKind ?? 'agent') as 'human' | 'agent',
      delivery: delivery as never
    }
  }

  private deliverFeedback(feedback: ReviewAgentFeedback | null): void {
    if (!feedback) return
    const sink = this.deps.feedback as unknown
    if (!sink) return
    try {
      if (typeof sink === 'function') (sink as (f: ReviewAgentFeedback) => unknown)(feedback)
      else if (isPlainObject(sink) && typeof (sink as { deliver?: unknown }).deliver === 'function') (sink as { deliver: (f: ReviewAgentFeedback) => unknown }).deliver(feedback)
      else if (isPlainObject(sink) && typeof (sink as { send?: unknown }).send === 'function') (sink as { send: (f: ReviewAgentFeedback) => unknown }).send(feedback)
    } catch {
      // Feedback transport is owned by the trusted channel; delivery failure is contained.
    }
  }

  private emitCommentAndFeedback(
    action: 'approve' | 'reject' | 'revise',
    review: PendingReview,
    comment: string | undefined,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): CommentDelivery {
    const at = this.now()
    const sink = safeLog(this.deps.logger)
    if (comment !== undefined) {
      const redacted = redactReviewCommentForLog(comment)
      const payload = {
        reviewId: review.reviewId,
        action,
        comment: redacted,
        actingAgent: { ...review.actingAgent },
        target: targetMetadata(review.target),
        at
      }
      emitEvent(this.deps.events, 'emerald.review.comment', payload, { quiet: true })
      if (sink) {
        emitInfo(sink, 'editor-ui', 'emerald.review.comment', this.operationName(action), ctx, this.deps.clock, {
          subject: review.reviewId,
          detail: redactDetail(payload, limit(this.deps, 'MAX_LOG_DETAIL_CHARS'))
        })
      }
    }
    const built = buildReviewAgentFeedback({
      review,
      action,
      ...(comment !== undefined ? { comment } : {}),
      at
    })
    if (!built.ok) {
      // Feedback construction is defensive: on malformed stored review data, log a bounded warning only.
      if (sink) {
        emitRefusal(sink, 'editor-ui', this.operationName(action), this.operationName(action), built.refusal, this.deps.clock, {
          ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
          subject: review.reviewId
        })
      }
      return { commentDelivered: false }
    }
    const feedback = built.value
    if (feedback !== null) this.deliverFeedback(feedback)
    return {
      commentDelivered: comment !== undefined && feedback !== null && feedback.comment !== undefined,
      ...(feedback !== null ? { feedback } : {})
    }
  }

  private emitLifecycle(
    event: 'emerald.review.approved' | 'emerald.review.rejected' | 'emerald.review.revise',
    action: 'approve' | 'reject' | 'revise',
    review: PendingReview,
    extra: { readonly committedTargets?: readonly ReviewTarget[] } = {}
  ): void {
    const at = this.now()
    emitEvent(this.deps.events, event, {
      reviewId: review.reviewId,
      action,
      origin: review.origin,
      actingAgent: { ...review.actingAgent },
      target: targetMetadata(review.target),
      at,
      ...(extra.committedTargets ? { committedTargets: targetMetadata(extra.committedTargets) } : {})
    }, { quiet: true })
  }

  private async expireAndLookup(
    action: 'approve' | 'reject' | 'revise',
    reviewId: string,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<PendingReview>> {
    const expired = this.deps.store.expireDue(ctx)
    if (!expired.ok) return this.failFrom(action, ctx, expired)
    const got = this.deps.store.get(reviewId, ctx)
    if (!got.ok) {
      return this.failure(action, 'ConflictError', ctx, { subject: reviewId, field: 'reviewId', detail: 'review not found or not pending' })
    }
    if (got.value.status !== 'pending') {
      return this.failure(action, 'ConflictError', ctx, { subject: reviewId, field: 'status', detail: 'late action on non-pending review' })
    }
    if (Date.parse(got.value.expiresAt) <= Date.parse(this.now())) {
      this.deps.store.markStale(reviewId, 'expired', ctx)
      return this.failure(action, 'ConflictError', ctx, { subject: reviewId, field: 'expiresAt', detail: 'review expired' })
    }
    return got
  }

  private isFactCandidate(candidate: Record<string, unknown>): boolean {
    return candidate.kind === 'pending-fact' || candidate.kind === 'fact' || typeof candidate.factKey === 'string'
  }

  private isBatchCandidate(candidate: Record<string, unknown>): boolean {
    if (candidate.kind === 'save' || candidate.kind === 'import' || candidate.kind === 'fact' || candidate.kind === 'pending-fact') return false
    return candidate.kind === 'staged-batch' || candidate.kind === 'refactor-batch' || candidate.kind === 'refactor' || candidate.kind === 'refactor-cascade' ||
      (candidate.kind === undefined && (Array.isArray(candidate.operations) || Array.isArray(candidate.files)))
  }

  private candidateGraph(candidate: Record<string, unknown>): unknown {
    if (candidate.graph !== undefined) return candidate.graph
    if (candidate.candidateGraph !== undefined) return candidate.candidateGraph
    if (candidate.candidate !== undefined) return candidate.candidate
    return undefined
  }

  private async markStaleConflict<T>(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    reviewId: string,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    detail: string,
    log?: boolean
  ): Promise<Outcome<T>> {
    this.deps.store.markStale(reviewId, 'conflict', ctx)
    const shouldLog = log ?? (action !== 'bulk')
    return this.failure(action, 'ConflictError', ctx, { subject: reviewId, field: 'status', detail }, shouldLog)
  }

  private async verifyExistingTarget(
    target: ReviewTarget,
    ctx: CorrelationContext
  ): Promise<Outcome<true>> {
    const current = await this.deps.codeStore.getFileDocument({ documentId: target.documentId, correlationId: ctx.correlationId })
    if (!current.ok) {
      if (current.refusal.name === 'DocumentNotFound' || current.refusal.name === 'FileNotFound' || current.refusal.name === 'ConflictError') {
        return refuse('ConflictError', ctx, { subject: target.documentId, field: 'target', detail: 'target document missing or stale' })
      }
      return current
    }
    if (current.value.revision !== target.baseRevision) {
      return refuse('ConflictError', ctx, { subject: target.documentId, field: 'baseRevision', detail: 'target base revision changed' })
    }
    const currentGraph = this.deps.graph.validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
    if (!currentGraph.ok) return currentGraph
    if (currentGraph.value.graphHash !== target.graphHash) {
      return refuse('ConflictError', ctx, { subject: target.documentId, field: 'graphHash', detail: 'target graph hash changed' })
    }
    return ok(true)
  }

  private async verifyAbsentTarget(
    review: PendingReview,
    target: ReviewTarget,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext
  ): Promise<Outcome<true>> {
    // Fact candidates target existing citation documents; citation/document revalidation happens in verifyFactCandidate.
    if (this.isFactCandidate(candidate)) return ok(true)
    const earlyPath = target.path ?? (typeof candidate.path === 'string' ? candidate.path : undefined)
    if (earlyPath === undefined) return ok(true)
    const project = await this.deps.codeStore.getProject({ projectId: review.projectId, correlationId: ctx.correlationId })
    if (!project.ok) {
      if (project.refusal.name === 'ProjectNotFound' || project.refusal.name === 'ConflictError') {
        return refuse('ConflictError', ctx, { subject: target.documentId, field: 'projectId', detail: 'project unavailable for absent-state revalidation' })
      }
      return project
    }
    const files = await this.deps.codeStore.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId })
    if (!files.ok) return files
    const targetPath = target.path ?? (typeof candidate.path === 'string' ? candidate.path : undefined)
    if (targetPath !== undefined && files.value.some((f) => f.path === targetPath)) {
      return refuse('ConflictError', ctx, { subject: target.documentId, field: 'path', detail: 'absent target path now exists' })
    }
    return ok(true)
  }

  private async verifyTargetsAndCandidate(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    review: PendingReview,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<{ readonly candidate: Record<string, unknown> }>> {
    const candidateRaw = review.candidateChange
    if (!isPlainObject(candidateRaw)) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'pending review missing candidate payload')
    }
    const candidate = candidateRaw as Record<string, unknown>
    for (const target of review.target) {
      if (target.priorState === 'absent' && target.path !== undefined &&
          typeof candidate.path === 'string' && candidate.path !== target.path) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'absent target path does not match candidate')
      }
      const verified = target.priorState === 'absent'
        ? await this.verifyAbsentTarget(review, target, candidate, ctx)
        : await this.verifyExistingTarget(target, ctx)
      if (!verified.ok) {
        if (verified.refusal.name === 'ConflictError') {
          return this.markStaleConflict(action, review.reviewId, ctx, 'target revalidation failed')
        }
        return this.failFrom(action, ctx, verified)
      }
      // Candidate graph/hash verification when a graph is present in the candidate.
      const graphRaw = this.isBatchCandidate(candidate) ? undefined : this.candidateGraph(candidate)
      if (graphRaw !== undefined) {
        const validated = this.deps.graph.validateGraph({ graph: graphRaw as never, correlationId: ctx.correlationId })
        if (!validated.ok) {
          this.deps.store.markStale(review.reviewId, 'conflict', ctx)
          return this.failFrom(action, ctx, validated)
        }
        if (validated.value.graphHash !== target.candidateGraphHash) {
          return this.markStaleConflict(action, review.reviewId, ctx, 'candidate graph hash mismatch')
        }
      }
    }
    return ok({ candidate })
  }

  private async approveByStagedBatch(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const isCascade = candidate.kind === 'refactor-cascade' && Array.isArray(candidate.files)
    const rawOps = isCascade
      ? (candidate.files as unknown[]).map((rawFile) => {
          if (!isPlainObject(rawFile)) return rawFile
          return {
            documentId: rawFile.documentId,
            baseRevision: rawFile.baseRevision,
            graph: rawFile.graph,
            title: typeof rawFile.path === 'string' && rawFile.path.length > 0 ? rawFile.path : String(rawFile.documentId ?? 'file'),
            tags: [],
            expectedGraphHash: rawFile.graphHash
          }
        })
      : candidate.operations
    if (!Array.isArray(rawOps) || rawOps.length === 0) {
      return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: isCascade ? '/candidateChange/files' : '/candidateChange/operations', detail: 'staged batch candidate requires operations' })
    }
    if (rawOps.length > limit(this.deps, 'MAX_CASCADE_FILES')) {
      return this.failure(action, 'OversizeInput', ctx, { subject: review.reviewId, field: '/candidateChange/operations', detail: 'operations exceed MAX_CASCADE_FILES' })
    }
    const targetByDoc = new Map(review.target.map((t) => [t.documentId, t]))
    const seenDocs = new Set<string>()
    const operations: Array<{
      documentId: string
      baseRevision: number
      graph: unknown
      title: string
      tags: readonly string[]
      expectedGraphHash: string
      label?: string
    }> = []
    for (let i = 0; i < rawOps.length; i += 1) {
      const raw = rawOps[i]
      if (!isPlainObject(raw)) {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/operations/${i}` })
      }
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0 || seenDocs.has(raw.documentId)) {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/operations/${i}/documentId` })
      }
      seenDocs.add(raw.documentId)
      const target = targetByDoc.get(raw.documentId)
      if (!target) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged operation target missing from review')
      }
      if (typeof raw.baseRevision !== 'number' || raw.baseRevision !== target.baseRevision) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged operation base revision mismatch')
      }
      const expectedGraphHash = typeof raw.expectedGraphHash === 'string' ? raw.expectedGraphHash : target.graphHash
      if (expectedGraphHash !== target.graphHash) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged operation expected graph hash mismatch')
      }
      if (typeof raw.title !== 'string' || raw.title.length === 0 || raw.title.length > limit(this.deps, 'MAX_TITLE_CHARS')) {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/operations/${i}/title` })
      }
      if (!Array.isArray(raw.tags) || raw.tags.some((t) => typeof t !== 'string')) {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/operations/${i}/tags` })
      }
      const filteredTags = descriptiveTags(raw.tags)
      const graphCheck = this.deps.graph.validateGraph({ graph: raw.graph as never, correlationId: ctx.correlationId })
      if (!graphCheck.ok) {
        this.deps.store.markStale(review.reviewId, 'conflict', ctx)
        return this.failFrom(action, ctx, graphCheck)
      }
      if (graphCheck.value.graphHash !== target.candidateGraphHash) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged operation candidate graph hash mismatch')
      }
      operations.push({
        documentId: raw.documentId,
        baseRevision: raw.baseRevision,
        graph: raw.graph,
        title: raw.title,
        tags: filteredTags,
        expectedGraphHash,
        ...(typeof raw.label === 'string' && raw.label.length > 0 ? { label: raw.label } : {})
      })
    }
    if (seenDocs.size !== targetByDoc.size) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'staged operations do not cover all review targets')
    }
    const approved = await this.deps.codeStore.approveStagedBatch({
      reviewId: review.reviewId,
      correlationId: ctx.correlationId,
      operations: operations as never
    })
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged batch approval conflict')
      }
      return this.failFrom(action, ctx, approved)
    }
    return ok({ targets: review.target.map((t) => ({ ...t })) })
  }

  private async resolveFactCitationDocument(
    action: 'approve' | 'bulk',
    review: PendingReview,
    documentId: string,
    nodeId: string | undefined,
    projectWikiId: string,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<{ readonly revision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly source: boolean }>> {
    let docRes: Outcome<any> | undefined
    try {
      docRes = await this.deps.codeStore.getFileDocument({ documentId, correlationId: ctx.correlationId })
    } catch {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation revalidation failed')
    }
    if (docRes.ok) {
      const doc = docRes.value
      if (!doc || doc.documentId !== documentId || doc.graph?.documentType !== 'source-file') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation source document mismatch')
      }
      const validated = this.deps.graph.validateGraph({ graph: doc.graph, correlationId: ctx.correlationId })
      if (!validated.ok) return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation source graph invalid')
      if (nodeId !== undefined && !graphContainsNode(doc.graph, nodeId)) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation source node missing')
      }
      return ok({ revision: doc.revision, graphHash: validated.value.graphHash, candidateGraphHash: validated.value.graphHash, source: true })
    }
    const refusalName = docRes.refusal.name
    if (refusalName !== 'DocumentNotFound' && refusalName !== 'FileNotFound' && refusalName !== 'SchemaMismatch') {
      return this.failFrom(action, ctx, docRes, refusalName !== 'Unauthenticated')
    }
    let nodeRes: Outcome<any>
    try {
      nodeRes = await this.deps.codeStore.readDocumentNode({
        documentId,
        ...(nodeId !== undefined ? { nodeId } : {}),
        wikiId: projectWikiId,
        correlationId: ctx.correlationId
      })
    } catch {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation evidence read failed')
    }
    if (!nodeRes.ok) {
      if (['DocumentNotFound', 'InvalidArgument', 'WikiNotFound'].includes(nodeRes.refusal.name)) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation evidence missing or foreign')
      }
      return this.failFrom(action, ctx, nodeRes, nodeRes.refusal.name !== 'Unauthenticated')
    }
    const view = nodeRes.value
    if (!view || view.documentId !== documentId || (nodeId !== undefined && view.nodeId !== nodeId)) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation evidence node mismatch')
    }
    if (Array.isArray(view.tags) && view.tags.includes('emerald:doc:source-file')) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation source document not in manifest')
    }
    const value = typeof view.value === 'string' ? view.value : ''
    let hash: string
    try {
      hash = sha256Hex(canonicalJsonString({ documentId, revision: view.revision, nodeId: view.nodeId, value }))
    } catch {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation evidence hash failed')
    }
    return ok({ revision: view.revision, graphHash: hash, candidateGraphHash: hash, source: false })
  }

  private async verifyFactCandidate(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<{
    readonly wikiId: string
    readonly documentId: string
    readonly factKey: string
    readonly value: string
    readonly citations: readonly { readonly documentId: string; readonly nodeId?: string }[]
    readonly homeDocumentId?: string
  }>> {
    const wikiId = candidate.wikiId
    const documentId = candidate.documentId
    const factKey = candidate.factKey
    const value = candidate.value
    const citations = candidate.citations
    if (typeof wikiId !== 'string' || wikiId.length === 0 || wikiId.length > 128 ||
        typeof documentId !== 'string' || documentId.length === 0 || documentId.length > 128 ||
        typeof factKey !== 'string' || factKey.length === 0 || factKey.length > limit(this.deps, 'MAX_FACT_KEY_CHARS') ||
        typeof value !== 'string' || value.length === 0 || !Array.isArray(citations) || citations.length === 0 || citations.length > limitValue('MAX_PROJECT_FILES')) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'malformed pending fact candidate')
    }
    if (candidate.homeDocumentId !== undefined && (typeof candidate.homeDocumentId !== 'string' || candidate.homeDocumentId.length === 0 || candidate.homeDocumentId.length > 128)) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'malformed pending fact homeDocumentId')
    }
    const project = await this.deps.codeStore.getProject({ projectId: review.projectId, correlationId: ctx.correlationId })
    if (!project.ok) {
      if (project.refusal.name === 'ProjectNotFound' || project.refusal.name === 'ConflictError') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'review project unavailable')
      }
      return this.failFrom(action, ctx, project, project.refusal.name !== 'Unauthenticated')
    }
    const projectWikiId = project.value.wikiId
    if (wikiId !== projectWikiId) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'fact candidate wiki scope mismatch')
    }
    const targetsByDoc = new Map<string, ReviewTarget>()
    for (const target of review.target) targetsByDoc.set(target.documentId, target)
    const checkedDocs = new Map<string, { readonly revision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly source: boolean }>()
    const normalizedCitations: Array<{ readonly documentId: string; readonly nodeId?: string }> = []
    const seenCitationKeys = new Set<string>()
    for (let i = 0; i < citations.length; i += 1) {
      const raw = citations[i]
      if (!isPlainObject(raw) || typeof raw.documentId !== 'string' || raw.documentId.length === 0 || raw.documentId.length > 128) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'malformed pending fact citation')
      }
      for (const key of Object.keys(raw)) {
        if (key !== 'documentId' && key !== 'nodeId') return this.markStaleConflict(action, review.reviewId, ctx, 'malformed pending fact citation')
      }
      if (raw.nodeId !== undefined && (typeof raw.nodeId !== 'string' || raw.nodeId.length === 0 || raw.nodeId.length > 128)) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'malformed pending fact citation node')
      }
      const ckey = `${raw.documentId}\u0000${typeof raw.nodeId === 'string' ? raw.nodeId : ''}`
      if (seenCitationKeys.has(ckey)) continue
      seenCitationKeys.add(ckey)
      const resolved = await this.resolveFactCitationDocument(action, review, raw.documentId, typeof raw.nodeId === 'string' ? raw.nodeId : undefined, projectWikiId, ctx)
      if (!resolved.ok) return resolved as unknown as Outcome<never>
      const target = targetsByDoc.get(raw.documentId)
      if (target) {
        if (target.baseRevision !== resolved.value.revision || target.graphHash !== resolved.value.graphHash ||
            target.candidateGraphHash !== resolved.value.candidateGraphHash) {
          return this.markStaleConflict(action, review.reviewId, ctx, 'fact citation target is stale')
        }
      }
      checkedDocs.set(raw.documentId, resolved.value)
      normalizedCitations.push({ documentId: raw.documentId, ...(typeof raw.nodeId === 'string' ? { nodeId: raw.nodeId } : {}) })
    }
    for (const target of review.target) {
      if (checkedDocs.has(target.documentId)) continue
      const resolved = await this.resolveFactCitationDocument(action, review, target.documentId, undefined, projectWikiId, ctx)
      if (!resolved.ok) return resolved as unknown as Outcome<never>
      if (target.baseRevision !== resolved.value.revision) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'fact target revision is stale')
      }
      if (resolved.value.source && (target.graphHash !== resolved.value.graphHash || target.candidateGraphHash !== resolved.value.candidateGraphHash)) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'fact target graph hash is stale')
      }
      checkedDocs.set(target.documentId, resolved.value)
    }
    const extraDocs = [documentId, ...(typeof candidate.homeDocumentId === 'string' ? [candidate.homeDocumentId] : [])]
    for (const docId of extraDocs) {
      if (checkedDocs.has(docId)) continue
      const resolved = await this.resolveFactCitationDocument(action, review, docId, undefined, projectWikiId, ctx)
      if (!resolved.ok) return resolved as unknown as Outcome<never>
      checkedDocs.set(docId, resolved.value)
    }
    if (typeof (this.deps.codeStore as unknown as { readFacts?: unknown }).readFacts === 'function') {
      const facts = await this.deps.codeStore.readFacts({ wikiId: projectWikiId, factKey, correlationId: ctx.correlationId })
      if (!facts.ok) {
        return this.failFrom(action, ctx, facts, facts.refusal.name !== 'Unauthenticated')
      }
      if (facts.value.some((f) => f.factKey === factKey)) {
        return this.markStaleConflict(action, review.reviewId, ctx, 'pending fact already exists')
      }
    }
    return ok({
      wikiId: projectWikiId,
      documentId,
      factKey,
      value,
      citations: normalizedCitations,
      ...(typeof candidate.homeDocumentId === 'string' ? { homeDocumentId: candidate.homeDocumentId } : {})
    })
  }

  private async approveByFact(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const verified = await this.verifyFactCandidate(action, review, candidate, ctx)
    if (!verified.ok) return verified as unknown as Outcome<never>
    const input: Record<string, unknown> = {
      reviewId: review.reviewId,
      wikiId: verified.value.wikiId,
      documentId: verified.value.documentId,
      factKey: verified.value.factKey,
      value: verified.value.value,
      citations: verified.value.citations,
      correlationId: ctx.correlationId
    }
    if (verified.value.homeDocumentId !== undefined) input.homeDocumentId = verified.value.homeDocumentId
    const approved = await this.deps.codeStore.approvePendingFact(input as never)
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'pending fact approval conflict')
      }
      return this.failFrom(action, ctx, approved)
    }
    return ok({ targets: review.target.map((t) => ({ ...t })) })
  }

  private async approveByNewSourceDocument(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const target = review.target[0]
    if (!target || target.priorState !== 'absent') {
      return this.failure(action, 'ConflictError', ctx, { subject: review.reviewId, field: 'target', detail: 'absent target required for new source document approval' })
    }
    const graphRaw = this.candidateGraph(candidate)
    const path = typeof candidate.path === 'string' ? candidate.path : target.path
    const language = candidate.language
    const title = typeof candidate.title === 'string' ? candidate.title : path
    const tags = Array.isArray(candidate.tags) && candidate.tags.every((t) => typeof t === 'string')
      ? descriptiveTags(candidate.tags)
      : []
    const manifestBaseRevision = typeof candidate.manifestBaseRevision === 'number' && Number.isInteger(candidate.manifestBaseRevision) && candidate.manifestBaseRevision >= 0
      ? candidate.manifestBaseRevision
      : target.baseRevision
    if (typeof path !== 'string' || typeof language !== 'string' || typeof title !== 'string' || graphRaw === undefined) {
      return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange', detail: 'malformed new source document candidate' })
    }
    const approved = await this.deps.codeStore.approveNewSourceDocument({
      reviewId: review.reviewId,
      projectId: review.projectId,
      path,
      language,
      graph: graphRaw as never,
      title,
      tags,
      manifestBaseRevision,
      correlationId: ctx.correlationId
    })
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'new source document approval conflict')
      }
      return this.failFrom(action, ctx, approved)
    }
    return ok({
      targets: review.target.map((t) => t === target ? { ...t, documentId: approved.value.documentId } : { ...t })
    })
  }

  private async approveByCommitFile(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    if (review.target.length !== 1) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'single-file approval requires one target')
    }
    const target = review.target[0]!
    if (target.priorState !== 'existing') {
      return this.markStaleConflict(action, review.reviewId, ctx, 'existing target required')
    }
    const graphRaw = this.candidateGraph(candidate)
    if (graphRaw === undefined) {
      return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange/graph', detail: 'candidate graph missing' })
    }
    const title = typeof candidate.title === 'string' && candidate.title.length > 0
      ? candidate.title
      : (target.path ?? target.documentId)
    const tags = Array.isArray(candidate.tags) && candidate.tags.every((t) => typeof t === 'string')
      ? descriptiveTags(candidate.tags)
      : []
    const committed = await this.deps.codeStore.commitFile({
      documentId: target.documentId,
      baseRevision: target.baseRevision,
      graph: graphRaw as never,
      title,
      tags,
      expectedGraphHash: target.graphHash,
      correlationId: ctx.correlationId
    })
    if (!committed.ok) {
      if (committed.refusal.name === 'ConflictError') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'single-file approval conflict')
      }
      return this.failFrom(action, ctx, committed)
    }
    return ok({ targets: review.target.map((t) => ({ ...t })) })
  }

  private fenceCurrent(review: PendingReview, ctx: CorrelationContext): Outcome<true> {
    if (!review.fence || !review.fence.active) return ok(true)
    let snapshot: AgentFencePolicySnapshot | null
    if (typeof this.deps.fencePolicyProvider === 'function') {
      let loaded: Outcome<AgentFencePolicySnapshot | null>
      try { loaded = this.deps.fencePolicyProvider() } catch { return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: 'agent fence current policy unavailable' }) }
      if (!loaded.ok) return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: 'agent fence current policy unavailable' })
      snapshot = loaded.value
    } else {
      snapshot = this.deps.fencePolicy ?? null
    }
    const resolved = resolveAgentFenceContext({
      snapshot,
      identity: { principalId: review.fence.principalId, kind: 'agent', transport: review.actingAgent.transport, tool: review.actingAgent.tool, origin: review.origin },
      tool: review.actingAgent.tool,
      origin: review.origin
    }, ctx)
    if (!resolved.ok) return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: 'agent fence current policy unavailable or invalid' })
    const cur = resolved.value
    if (!cur.active) return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: 'agent fence revoked or inactive' })
    const current = requireAgentFenceReviewCurrent(review.fence, cur, ctx)
    if (!current.ok) return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: current.refusal.detail ?? 'agent fence changed or revoked' })
    return ok(true)
  }

  private async verifyGitManifestBinding(review: PendingReview, candidate: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<true>> {
    const project = await this.deps.codeStore.getProject({ projectId: review.projectId, correlationId: ctx.correlationId })
    if (!project.ok) {
      if (project.refusal.name === 'ProjectNotFound' || project.refusal.name === 'ConflictError') return refuse('ConflictError', ctx, { subject: review.reviewId, field: 'projectId', detail: 'review project unavailable' })
      return project
    }
    const files = await this.deps.codeStore.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId })
    if (!files.ok) return files
    const entries = files.value
    const kind = candidate.candidateKind
    if (kind === 'git-import-modify') {
      const cFiles = candidate.files as any[]
      for (let i = 0; i < cFiles.length; i += 1) {
        const f = cFiles[i]
        if (!isPlainObject(f)) return refuse('InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/files/${i}` })
        const pathMatches = entries.filter((e) => e.path === f.path)
        const docMatches = entries.filter((e) => e.documentId === f.documentId)
        if (pathMatches.length !== 1 || docMatches.length !== 1 || pathMatches[0]!.documentId !== f.documentId || docMatches[0]!.path !== f.path) {
          return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/manifest', detail: 'manifest path/documentId binding missing or ambiguous' })
        }
      }
      return ok(true)
    }
    if (kind === 'git-import-add') {
      if (typeof candidate.path !== 'string') return refuse('InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange/path' })
      if (entries.some((e) => e.path === candidate.path)) {
        return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/manifest', detail: 'absent target path already bound' })
      }
      return ok(true)
    }
    if (kind === 'git-import-delete') {
      if (typeof candidate.path !== 'string' || typeof candidate.documentId !== 'string') return refuse('InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange' })
      const pathMatches = entries.filter((e) => e.path === candidate.path)
      const docMatches = entries.filter((e) => e.documentId === candidate.documentId)
      if (pathMatches.length !== 1 || docMatches.length !== 1 || pathMatches[0]!.documentId !== candidate.documentId || docMatches[0]!.path !== candidate.path) {
        return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/manifest', detail: 'manifest path/documentId binding missing or ambiguous' })
      }
      return ok(true)
    }
    return refuse('InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange/candidateKind' })
  }

  private async approveByGitModify(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const files = candidate.files as any[]
    const targetByPath = new Map(review.target.map((t) => [t.path, t]))
    const operations: any[] = []
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i]
      if (!isPlainObject(f) || typeof f.path !== 'string') return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: `/candidateChange/files/${i}` })
      const target = targetByPath.get(f.path)
      if (!target || target.documentId !== f.documentId || target.baseRevision !== f.baseRevision || target.graphHash !== f.graphHash || target.candidateGraphHash !== f.candidateGraphHash || target.changeKind !== 'modify' || target.priorState !== 'existing') {
        return this.markStaleConflict(action, review.reviewId, ctx, 'staged modify candidate target mismatch')
      }
      const graphCheck = this.deps.graph.validateGraph({ graph: f.candidateGraph as never, correlationId: ctx.correlationId })
      if (!graphCheck.ok) {
        this.deps.store.markStale(review.reviewId, 'conflict', ctx)
        return this.failFrom(action, ctx, graphCheck)
      }
      if (graphCheck.value.graphHash !== f.candidateGraphHash) return this.markStaleConflict(action, review.reviewId, ctx, 'staged modify candidate graph hash mismatch')
      operations.push({ projectId: review.projectId, path: f.path, documentId: f.documentId, baseRevision: f.baseRevision, graph: f.candidateGraph, expectedGraphHash: target.graphHash, candidateGraphHash: target.candidateGraphHash })
    }
    if (operations.length !== review.target.length) return this.markStaleConflict(action, review.reviewId, ctx, 'staged modify operations do not cover all targets')
    const approved = await this.deps.codeStore.approveStagedBatch({ reviewId: review.reviewId, correlationId: ctx.correlationId, candidateKind: 'git-import-modify', operations } as never)
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') return this.markStaleConflict(action, review.reviewId, ctx, 'staged modify approval conflict')
      return this.failFrom(action, ctx, approved)
    }
    return ok({ targets: review.target.map((t) => ({ ...t })) })
  }

  private async approveByGitAdd(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const target = review.target[0]
    if (!target || target.priorState !== 'absent' || target.changeKind !== 'add') return this.markStaleConflict(action, review.reviewId, ctx, 'Git add target mismatch')
    if (typeof candidate.path !== 'string' || typeof candidate.language !== 'string' || typeof candidate.title !== 'string' ||
        typeof candidate.manifestBaseRevision !== 'number' || !Array.isArray(candidate.tags) || candidate.candidateGraph === undefined) {
      return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange', detail: 'malformed Git add candidate' })
    }
    const approved = await this.deps.codeStore.approveNewSourceDocument({
      reviewId: review.reviewId,
      projectId: review.projectId,
      path: candidate.path,
      language: candidate.language,
      graph: candidate.candidateGraph as never,
      title: candidate.title,
      tags: candidate.tags as string[],
      manifestBaseRevision: candidate.manifestBaseRevision,
      correlationId: ctx.correlationId
    })
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') return this.markStaleConflict(action, review.reviewId, ctx, 'Git add approval conflict')
      if (approved.refusal.name === 'InvalidArgument' && approved.refusal.field === 'tags') {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/tags', detail: approved.refusal.detail ?? 'reserved authority tag' })
      }
      return this.failFrom(action, ctx, approved)
    }
    return ok({ targets: [{ ...target, documentId: approved.value.documentId }] })
  }

  private async approveByGitDelete(
    action: 'approve' | 'bulk',
    review: PendingReview,
    candidate: Record<string, unknown>,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<InternalApproval>> {
    const target = review.target[0]
    if (!target) return this.markStaleConflict(action, review.reviewId, ctx, 'Git delete target missing')
    const ext = validateReviewTargetDeletionExtension(target, ctx)
    if (!ext.ok) return this.failure(action, ext.refusal.name, ctx, { subject: review.reviewId, field: ext.refusal.field, detail: ext.refusal.detail })
    if (candidate.candidateKind !== 'git-import-delete' || candidate.path !== target.path || candidate.documentId !== target.documentId ||
        candidate.baseRevision !== target.baseRevision || candidate.graphHash !== target.graphHash ||
        candidate.candidateGraphHash !== GIT_ABSENT_GRAPH_HASH || candidate.manifestBaseRevision !== target.manifestBaseRevision) {
      return this.markStaleConflict(action, review.reviewId, ctx, 'Git delete candidate target mismatch')
    }
    const input = {
      reviewId: review.reviewId,
      correlationId: ctx.correlationId,
      projectId: review.projectId,
      documentId: target.documentId,
      path: target.path!,
      manifestBaseRevision: target.manifestBaseRevision!,
      expectedRevision: target.baseRevision,
      expectedGraphHash: target.graphHash,
      expectedCandidateGraphHash: (candidate as any).candidateGraphHash
    }
    const validatedInput = validateApproveStagedDeletionInput(input, ctx)
    if (!validatedInput.ok) return this.failFrom(action, ctx, validatedInput)
    const approved = await this.deps.codeStore.approveStagedDeletion(validatedInput.value)
    if (!approved.ok) {
      if (approved.refusal.name === 'ConflictError') return this.markStaleConflict(action, review.reviewId, ctx, 'Git delete approval conflict')
      if (approved.refusal.name === 'EngineUnavailable' || approved.refusal.name === 'EngineError') {
        const project = await this.deps.codeStore.getProject({ projectId: review.projectId, correlationId: ctx.correlationId })
        const files = project.ok ? await this.deps.codeStore.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId }) : project
        const doc = await this.deps.codeStore.getFileDocument({ documentId: target.documentId, correlationId: ctx.correlationId })
        if (project.ok && files.ok) {
          const entryAbsent = !files.value.some((f) => f.path === target.path && f.documentId === target.documentId)
          const docAbsent = !doc.ok && doc.refusal.name === 'DocumentNotFound'
          const landed = project.value.revision === validatedInput.value.manifestBaseRevision + 1 && entryAbsent && docAbsent
          if (landed) {
            return ok({
              targets: [{ ...target }],
              deletionReceipt: {
                documentId: target.documentId,
                projectId: review.projectId,
                path: target.path!,
                manifestDocumentId: project.value.manifestDocumentId,
                manifestRevision: project.value.revision,
                status: 'reconciled',
                deleted: true
              }
            })
          }
          const nothingApplied = project.value.revision === validatedInput.value.manifestBaseRevision && !entryAbsent && doc.ok
          if (!nothingApplied) return this.failFrom(action, ctx, refuse('EngineError', ctx, { subject: review.reviewId, field: '/deletion', detail: 'deletion approval outcome ambiguous' }))
        }
        return this.failFrom(action, ctx, refuse('EngineError', ctx, { subject: review.reviewId, field: '/deletion', detail: 'deletion approval unconfirmed' }))
      }
      return this.failFrom(action, ctx, approved)
    }
    return ok({ targets: [{ ...target }], deletionReceipt: approved.value })
  }

  private async approveReviewInternal(
    action: 'approve' | 'reject' | 'revise' | 'bulk',
    review: PendingReview,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    logConflict: boolean
  ): Promise<Outcome<InternalApproval>> {
    const fenceOk = this.fenceCurrent(review, ctx)
    if (!fenceOk.ok) return this.failure(action, fenceOk.refusal.name, ctx, { subject: review.reviewId, field: '/fence', detail: 'agent fence changed or was revoked' }) as unknown as Outcome<InternalApproval>
    const verified = await this.verifyTargetsAndCandidate(action, review, ctx)
    if (!verified.ok) return verified as Outcome<never> as unknown as Outcome<InternalApproval>
    const candidate = verified.value.candidate
    const reviewTool = review.actingAgent.tool
    const gitKind = candidate.candidateKind
    if (gitKind === 'git-import-modify' || gitKind === 'git-import-add' || gitKind === 'git-import-delete') {
      if (reviewTool !== 'emerald.git.import_apply') {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/actingAgent/tool', detail: 'Git candidate requires emerald.git.import_apply' })
      }
      const validatedCandidate = validateGitReviewCandidate(candidate, ctx)
      if (!validatedCandidate.ok) return this.failFrom(action, ctx, validatedCandidate)
      if (validatedCandidate.value.projectId !== review.projectId) {
        return this.failFrom(action, ctx, refuse('InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange/projectId', detail: 'candidate projectId must match review projectId' }))
      }
      const targetsOk = validateReviewTargetsForGitCandidate(review.target, validatedCandidate.value, ctx)
      if (!targetsOk.ok) return this.failFrom(action, ctx, targetsOk)
      const manifestOk = await this.verifyGitManifestBinding(review, validatedCandidate.value as unknown as Record<string, unknown>, ctx)
      if (!manifestOk.ok) {
        if (manifestOk.refusal.name === 'ConflictError') return this.markStaleConflict(action, review.reviewId, ctx, 'Git manifest binding stale or ambiguous')
        return this.failFrom(action, ctx, manifestOk)
      }
      if (gitKind === 'git-import-modify') return this.approveByGitModify(action as 'approve' | 'bulk', review, validatedCandidate.value as unknown as Record<string, unknown>, ctx)
      if (gitKind === 'git-import-add') return this.approveByGitAdd(action as 'approve' | 'bulk', review, validatedCandidate.value as unknown as Record<string, unknown>, ctx)
      return this.approveByGitDelete(action as 'approve' | 'bulk', review, validatedCandidate.value as unknown as Record<string, unknown>, ctx)
    }
    if (this.isFactCandidate(candidate)) {
      if (reviewTool !== 'emerald.fact.compile' && reviewTool !== 'emerald.attribution.propose') {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange', detail: 'fact candidate tool mismatch' })
      }
      return this.approveByFact(action as 'approve' | 'bulk', review, candidate, ctx)
    }
    if (this.isBatchCandidate(candidate)) {
      if (reviewTool !== 'emerald.refactor.apply') {
        return this.failure(action, 'InvalidArgument', ctx, { subject: review.reviewId, field: '/candidateChange', detail: 'batch candidate tool mismatch' })
      }
      return this.approveByStagedBatch(action as 'approve' | 'bulk', review, candidate, ctx)
    }
    if (review.target.length > 0 && review.target.every((t) => t.priorState === 'absent')) {
      return this.approveByNewSourceDocument(action as 'approve' | 'bulk', review, candidate, ctx)
    }
    void logConflict
    return this.approveByCommitFile(action as 'approve' | 'bulk', review, candidate, ctx)
  }

  async approve(args: unknown, ctx: EditorActionContext): Promise<Outcome<ReviewActionResult>> {
    const cctx = ctxOf(ctx)
    const action = 'approve' as const
    try {
      const authority = this.checkAuthority(action, ctx, cctx.correlationId)
      if (!authority.ok) return this.failFrom(action, cctx, authority)
      const parsed = validateSingleActionArgs(args, cctx)
      if (!parsed.ok) return this.failFrom(action, cctx, parsed)
      const review = await this.expireAndLookup(action, parsed.value.reviewId, cctx)
      if (!review.ok) return review as unknown as Outcome<ReviewActionResult>
      const selfCheck = this.checkAuthority(action, ctx, cctx.correlationId, review.value.actingAgent.principalId, this.selfApprovalFor(review.value, 'approve'))
      if (!selfCheck.ok) return this.failFrom(action, cctx, selfCheck)
      const approved = await this.approveReviewInternal(action, review.value, cctx, true)
      if (!approved.ok) return approved as unknown as Outcome<ReviewActionResult>
      this.deps.store.remove(review.value.reviewId)
      this.emitLifecycle('emerald.review.approved', 'approve', review.value, { committedTargets: approved.value.targets })
      const delivered = this.emitCommentAndFeedback('approve', review.value, parsed.value.comment, cctx)
      return ok({
        reviewId: review.value.reviewId,
        action: 'approve',
        status: 'approved',
        committedTargets: approved.value.targets,
        commentDelivered: delivered.commentDelivered,
        ...(delivered.feedback !== undefined ? { feedback: delivered.feedback } : {}),
        ...(approved.value.deletionReceipt !== undefined ? { deletionReceipt: approved.value.deletionReceipt } : {})
      })
    } catch {
      return this.failure(action, 'InternalError', cctx, { subject: typeof (args as any)?.reviewId === 'string' ? 'invalid-reviewId' : 'review-action', detail: 'review approve failed' })
    }
  }

  async reject(args: unknown, ctx: EditorActionContext): Promise<Outcome<ReviewActionResult>> {
    const cctx = ctxOf(ctx)
    const action = 'reject' as const
    try {
      const authority = this.checkAuthority(action, ctx, cctx.correlationId)
      if (!authority.ok) return this.failFrom(action, cctx, authority)
      const parsed = validateSingleActionArgs(args, cctx)
      if (!parsed.ok) return this.failFrom(action, cctx, parsed)
      const review = await this.expireAndLookup(action, parsed.value.reviewId, cctx)
      if (!review.ok) return review as unknown as Outcome<ReviewActionResult>
      const selfCheck = this.checkAuthority(action, ctx, cctx.correlationId, review.value.actingAgent.principalId)
      if (!selfCheck.ok) return this.failFrom(action, cctx, selfCheck)
      this.deps.store.remove(review.value.reviewId)
      this.emitLifecycle('emerald.review.rejected', 'reject', review.value)
      const delivered = this.emitCommentAndFeedback('reject', review.value, parsed.value.comment, cctx)
      return ok({
        reviewId: review.value.reviewId,
        action: 'reject',
        status: 'rejected',
        commentDelivered: delivered.commentDelivered,
        ...(delivered.feedback !== undefined ? { feedback: delivered.feedback } : {})
      })
    } catch {
      return this.failure(action, 'InternalError', cctx, { subject: 'review-action', detail: 'review reject failed' })
    }
  }

  async revise(args: unknown, ctx: EditorActionContext): Promise<Outcome<ReviewActionResult>> {
    const cctx = ctxOf(ctx)
    const action = 'revise' as const
    try {
      const authority = this.checkAuthority(action, ctx, cctx.correlationId)
      if (!authority.ok) return this.failFrom(action, cctx, authority)
      const parsed = validateSingleActionArgs(args, cctx)
      if (!parsed.ok) return this.failFrom(action, cctx, parsed)
      const review = await this.expireAndLookup(action, parsed.value.reviewId, cctx)
      if (!review.ok) return review as unknown as Outcome<ReviewActionResult>
      const selfCheck = this.checkAuthority(action, ctx, cctx.correlationId, review.value.actingAgent.principalId)
      if (!selfCheck.ok) return this.failFrom(action, cctx, selfCheck)
      this.deps.store.remove(review.value.reviewId)
      this.emitLifecycle('emerald.review.revise', 'revise', review.value)
      const delivered = this.emitCommentAndFeedback('revise', review.value, parsed.value.comment, cctx)
      return ok({
        reviewId: review.value.reviewId,
        action: 'revise',
        status: 'revise-requested',
        agentPinged: true,
        commentDelivered: delivered.commentDelivered,
        ...(delivered.feedback !== undefined ? { feedback: delivered.feedback } : {})
      })
    } catch {
      return this.failure(action, 'InternalError', cctx, { subject: 'review-action', detail: 'review revise failed' })
    }
  }

  private async approveGroupAtomically(
    group: readonly PendingReview[],
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<Array<{ readonly review: PendingReview; readonly targets: ReviewTarget[]; readonly deletionReceipt?: StagedDeletionReceipt }>>> {
    if (group.length === 1) {
      const review = group[0]!
      const approved = await this.approveReviewInternal('bulk', review, ctx, false)
      if (!approved.ok) return approved as unknown as Outcome<never>
      return ok([{ review, targets: approved.value.targets, ...(approved.value.deletionReceipt !== undefined ? { deletionReceipt: approved.value.deletionReceipt } : {}) }])
    }
    const candidates: Array<{ review: PendingReview; candidate: Record<string, unknown> }> = []
    let allSimple = true
    for (const review of group) {
      const raw = review.candidateChange
      if (!isPlainObject(raw)) {
        const failed = await this.markStaleConflict<never>('bulk', review.reviewId, ctx, 'bulk group review missing candidate payload')
        return failed as unknown as Outcome<never>
      }
      const candidate = raw as Record<string, unknown>
      candidates.push({ review, candidate })
      if (review.target.length !== 1 || review.target[0]!.priorState !== 'existing' ||
          this.isFactCandidate(candidate) || this.isBatchCandidate(candidate) || this.candidateGraph(candidate) === undefined) {
        allSimple = false
      }
    }
    if (candidates.some(({ candidate }) => this.isFactCandidate(candidate))) {
      // Fact-create approval has no atomic multi-item batch port operation; reject before any mutation so a
      // same-project multi-fact group cannot partially commit and later fail stale.
      return refuse('OperationUnsupported', ctx, {
        subject: group[0]?.reviewId ?? 'review-bulk',
        field: '/items',
        detail: 'multi-fact project group requires atomic batch approval'
      })
    }
    // Prevalidate every target/candidate in the group before any mutation in the group.
    for (const { review } of candidates) {
      const fenceOk = this.fenceCurrent(review, ctx)
      if (!fenceOk.ok) {
        for (const { review: r } of candidates) this.deps.store.markStale(r.reviewId, 'conflict', ctx)
        return refuse('ConflictError', ctx, { subject: review.reviewId, field: '/fence', detail: 'bulk review fence stale' }) as unknown as Outcome<never>
      }
      const verified = await this.verifyTargetsAndCandidate('bulk', review, ctx)
      if (!verified.ok) return verified as unknown as Outcome<never>
    }
    if (allSimple) {
      const operations = candidates.map(({ review, candidate }) => {
        const target = review.target[0]!
        const graphRaw = this.candidateGraph(candidate)
        const title = typeof candidate.title === 'string' && candidate.title.length > 0 ? candidate.title : (target.path ?? target.documentId)
        const tags = Array.isArray(candidate.tags) && candidate.tags.every((x) => typeof x === 'string')
          ? descriptiveTags(candidate.tags)
          : []
        return {
          documentId: target.documentId,
          baseRevision: target.baseRevision,
          graph: graphRaw as never,
          title,
          tags,
          expectedGraphHash: target.graphHash
        }
      })
      const approved = await this.deps.codeStore.approveStagedBatch({
        reviewId: candidates[0]!.review.reviewId,
        correlationId: ctx.correlationId,
        operations
      })
      if (!approved.ok) {
        if (approved.refusal.name === 'ConflictError') {
          for (const { review } of candidates) this.deps.store.markStale(review.reviewId, 'conflict', ctx)
          return this.failure('bulk', 'ConflictError', ctx, { subject: candidates[0]!.review.reviewId, field: 'status', detail: 'approval group conflict' }, false) as unknown as Outcome<never>
        }
        return this.failFrom('bulk', ctx, approved, approved.refusal.name !== 'Unauthenticated') as unknown as Outcome<never>
      }
      return ok(candidates.map(({ review }) => ({ review, targets: review.target.map((t) => ({ ...t })) })))
    }
    // Mixed/non-simple group: all targets were prevalidated above; commit entries in reviewId order.
    const out: Array<{ readonly review: PendingReview; readonly targets: ReviewTarget[]; readonly deletionReceipt?: StagedDeletionReceipt }> = []
    for (const { review } of candidates.slice().sort((a, b) => compareStrings(a.review.reviewId, b.review.reviewId))) {
      const approved = await this.approveReviewInternal('bulk', review, ctx, false)
      if (!approved.ok) {
        if (out.length > 0) {
          this.lastGroupFailure = { refusal: approved.refusal }
          return ok(out)
        }
        return approved as unknown as Outcome<never>
      }
      out.push({ review, targets: approved.value.targets, ...(approved.value.deletionReceipt !== undefined ? { deletionReceipt: approved.value.deletionReceipt } : {}) })
    }
    return ok(out)
  }

  async bulk(args: unknown, ctx: EditorActionContext): Promise<Outcome<ReviewBulkResult>> {
    const cctx = ctxOf(ctx)
    const action = 'bulk' as const
    try {
      const authority = this.checkAuthority(action, ctx, cctx.correlationId)
      if (!authority.ok) return this.failFrom(action, cctx, authority)
      const parsed = validateBulkArgs(args, cctx)
      if (!parsed.ok) return this.failFrom(action, cctx, parsed)
      const { bulkAction, snapshot, comment } = parsed.value
      if (snapshot.expectedCount === 0 || snapshot.reviewIdSnapshot.length === 0) {
        return this.failure(action, 'InvalidArgument', cctx, { field: '/reviewIdSnapshot', detail: 'zero-match bulk call refused' })
      }
      this.deps.store.expireDue(cctx)
      const revalidated = this.deps.store.revalidateSnapshot(snapshot, cctx)
      if (!revalidated.ok) return this.failFrom(action, cctx, revalidated)
      const reviews = revalidated.value
      // Whole-snapshot self-approval check before any mutation.
      for (const review of reviews) {
        const selfCheck = this.checkAuthority(action, ctx, cctx.correlationId, review.actingAgent.principalId, bulkAction === 'approve-all' ? this.selfApprovalFor(review, 'approve-all') : undefined)
        if (!selfCheck.ok) return this.failFrom(action, cctx, selfCheck)
      }
      let commentDeliveries = 0
      const delivered = (count: boolean, result: CommentDelivery): void => {
        if (count && result.commentDelivered) commentDeliveries += 1
      }
      if (bulkAction === 'reject-all' || bulkAction === 'revise-all') {
        const processed: string[] = []
        const sorted = [...reviews].sort((a, b) => compareStrings(a.reviewId, b.reviewId))
        for (const review of sorted) {
          this.deps.store.remove(review.reviewId)
          if (bulkAction === 'reject-all') {
            this.emitLifecycle('emerald.review.rejected', 'reject', review)
            delivered(comment !== undefined, this.emitCommentAndFeedback('reject', review, comment, cctx))
          } else {
            this.emitLifecycle('emerald.review.revise', 'revise', review)
            delivered(comment !== undefined, this.emitCommentAndFeedback('revise', review, comment, cctx))
          }
          if (!processed.includes(review.projectId)) processed.push(review.projectId)
        }
        processed.sort(compareStrings)
        return ok({
          bulkAction,
          snapshotCount: reviews.length,
          processedGroups: processed,
          committed: [],
          commentDeliveries
        })
      }
      // approve-all: whole snapshot revalidated first; deterministic projectId asc, reviewId asc groups.
      const ordered = sortBulkReviewItems(reviews)
      const groups = new Map<string, PendingReview[]>()
      for (const review of ordered) {
        const list = groups.get(review.projectId) ?? []
        list.push(review)
        groups.set(review.projectId, list)
      }
      const projectIds = [...groups.keys()].sort(compareStrings)
      const processedGroups: string[] = []
      const committed: ReviewBulkCommittedEntry[] = []
      let stopGroup: string | undefined
      for (const projectId of projectIds) {
        const group = groups.get(projectId)!.sort((a, b) => compareStrings(a.reviewId, b.reviewId))
        this.lastGroupFailure = undefined
        const groupResult = await this.approveGroupAtomically(group, cctx)
        if (!groupResult.ok) {
          stopGroup = projectId
          if (groupResult.refusal.name === 'ConflictError') {
            // Conflict mapping logs one bounded warning for the failing group.
            this.logRefusal(action, groupResult.refusal, cctx)
            break
          }
          return groupResult as unknown as Outcome<ReviewBulkResult>
        }
        for (const entry of groupResult.value) {
          const { review, targets, deletionReceipt } = entry
          this.deps.store.remove(review.reviewId)
          this.emitLifecycle('emerald.review.approved', 'approve', review, { committedTargets: targets })
          delivered(comment !== undefined, this.emitCommentAndFeedback('approve', review, comment, cctx))
          committed.push({ reviewId: review.reviewId, ...(deletionReceipt !== undefined ? { deletionReceipt } : {}) })
        }
        processedGroups.push(projectId)
        const groupFailure: any = (this as any).lastGroupFailure
        if (groupFailure !== undefined) {
          ;(this as any).lastGroupFailure = undefined
          stopGroup = projectId
          if (groupFailure.refusal.name === 'ConflictError') { this.logRefusal(action, groupFailure.refusal, cctx); break }
          return groupFailure.refusal as unknown as Outcome<ReviewBulkResult>
        }
      }
      return ok({
        bulkAction,
        snapshotCount: reviews.length,
        processedGroups,
        committed,
        ...(stopGroup !== undefined ? { stopGroup } : {}),
        commentDeliveries
      })
    } catch {
      return this.failure(action, 'InternalError', cctx, { subject: 'review-action', detail: 'review bulk failed' })
    }
  }
}

void APPROVAL_CTX_FALLBACK
void GATED_TOOLS
void TOOL_BY_NAME
void emitEvent
