import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type ChangeOrigin, type ClockPort, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import { isRefusalName } from '../../shared/emerald/canonical.js'
import { isPlainObject, validateId } from '../../shared/emerald/validate.js'
import type { SourceFileGraph } from '../../code-graph/schema.js'
import { redactDetail } from '../../shared/emerald/log.js'
import { validateReviewId, type ReviewHighlightRange, type ReviewTarget } from '../../shared/emerald/review.js'
import type { FilePlan, PreviewFileRecord, RangeEdit, RefactorContext, RenameRequest } from './plan.js'
import { emitEvent, subscribeEvent, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'

export interface RefactorReviewCandidate {
  readonly kind: 'refactor-cascade'
  readonly schema: 'emerald-code-graph/1'
  readonly request: RenameRequest
  readonly files: Array<{
    readonly path: string
    readonly documentId: string
    readonly baseRevision: number
    readonly graphHash: string
    readonly candidateGraphHash: string
    readonly graph: SourceFileGraph
    readonly highlightRanges: ReviewHighlightRange[]
    readonly priorState: 'existing'
  }>
}

export interface ReviewStageRequestPayload {
  readonly kind: 'refactor-cascade'
  readonly correlationId: string
  readonly requestId?: string
  readonly projectId: string
  readonly origin: ChangeOrigin
  readonly actingAgent: { readonly principalId: string; readonly transport: string; readonly tool: string; readonly correlationId: string }
  readonly target: ReviewTarget[]
  readonly candidateChange: RefactorReviewCandidate
  readonly createdAt: string
  readonly expiresAt: string
}

export interface StagedReplyValue {
  readonly reviewId: string
  readonly expiresAt: string
  readonly correlationId: string
  readonly requestId?: string
}

function mergeRanges(lines: readonly number[]): ReviewHighlightRange[] {
  const sorted = [...new Set(lines.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
  const out: ReviewHighlightRange[] = []
  for (const line of sorted) {
    const last = out[out.length - 1]
    if (last && line <= last.endLine + 1) out[out.length - 1] = { startLine: last.startLine, endLine: line }
    else out.push({ startLine: line, endLine: line })
  }
  return out
}

export function buildReviewCandidate(
  files: readonly PreviewFileRecord[],
  request: RenameRequest,
  ctx: CorrelationContext
): Outcome<{ readonly candidate: RefactorReviewCandidate; readonly targets: ReviewTarget[] }> {
  try {
    if (!Array.isArray(files) || files.length === 0) return refuse('InvalidArgument', ctx, { field: 'files', detail: 'preview files required' })
    if (files.length > limitValue('MAX_CASCADE_FILES')) return refuse('OversizeInput', ctx, { subject: 'MAX_CASCADE_FILES', detail: 'files exceed MAX_CASCADE_FILES' })
    const copiedFiles: RefactorReviewCandidate['files'][number][] = []
    const targets: ReviewTarget[] = []
    for (const file of files) {
      const graph = JSON.parse(JSON.stringify(file.graph)) as SourceFileGraph
      const highlightRanges = mergeRanges((file.edits as readonly RangeEdit[]).map((e: RangeEdit) => e.line))
      copiedFiles.push({
        path: file.path,
        documentId: file.documentId,
        baseRevision: file.baseRevision,
        graphHash: file.graphHash,
        candidateGraphHash: file.candidateGraphHash,
        graph,
        highlightRanges,
        priorState: 'existing'
      })
      targets.push({
        documentId: file.documentId,
        path: file.path,
        baseRevision: file.baseRevision,
        graphHash: file.graphHash,
        candidateGraphHash: file.candidateGraphHash,
        highlightRanges: highlightRanges.map((r) => ({ ...r })),
        priorState: 'existing'
      })
    }
    const candidate: RefactorReviewCandidate = {
      kind: 'refactor-cascade',
      schema: 'emerald-code-graph/1',
      request: { ...request },
      files: copiedFiles
    }
    return ok({ candidate, targets })
  } catch {
    return refuse('InternalError', ctx, { detail: 'review candidate build failed' })
  }
}

export function buildStageRequest(
  candidate: RefactorReviewCandidate,
  targets: readonly ReviewTarget[],
  ctx: RefactorContext,
  clock: ClockPort
): Outcome<ReviewStageRequestPayload> {
  const corr: CorrelationContext = { correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(ctx.correlationId)) return refuse('InvalidArgument', corr, { field: '/correlationId' })
  if (ctx.requestId !== undefined && !/^[A-Za-z0-9._:-]{8,128}$/.test(ctx.requestId)) return refuse('InvalidArgument', corr, { field: '/requestId' })
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > limitValue('MAX_CASCADE_FILES')) {
    return refuse('OversizeInput', corr, { subject: 'MAX_CASCADE_FILES', field: '/target', detail: 'target bounds invalid' })
  }
  const nowRaw = clock.now()
  const nowMs = Date.parse(nowRaw)
  if (!Number.isFinite(nowMs)) return refuse('InternalError', corr, { detail: 'clock unavailable' })
  const createdAt = new Date(nowMs).toISOString()
  const expiresAt = new Date(nowMs + limitValue('MAX_PENDING_REVIEW_AGE_MS')).toISOString()
  const payload: ReviewStageRequestPayload = {
    kind: 'refactor-cascade',
    correlationId: ctx.correlationId,
    ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
    projectId: candidate.request.projectId,
    origin: ctx.origin,
    actingAgent: {
      principalId: ctx.principalId,
      transport: ctx.transport,
      tool: 'emerald.refactor.apply',
      correlationId: ctx.correlationId
    },
    target: targets.map((t) => ({
      documentId: t.documentId,
      ...(t.path !== undefined ? { path: t.path } : {}),
      baseRevision: t.baseRevision,
      graphHash: t.graphHash,
      candidateGraphHash: t.candidateGraphHash,
      highlightRanges: (t.highlightRanges as readonly ReviewHighlightRange[]).map((r: ReviewHighlightRange) => ({ ...r })),
      priorState: t.priorState
    })),
    candidateChange: candidate,
    createdAt,
    expiresAt
  }
  try {
    if (Buffer.byteLength(canonicalJsonString(payload), 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', corr, { subject: 'MAX_GRAPH_PAYLOAD_BYTES', detail: 'stage request exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
  } catch {
    return refuse('InvalidArgument', corr, { detail: 'stage request not canonical JSON' })
  }
  return ok(payload)
}

export interface ReviewStageClientDeps {
  readonly events: EventBus
  readonly logger?: RefusalLogger
  readonly clock?: ClockPort
  readonly timeoutMs?: number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  readonly limits?: LimitOverrides
}

interface PendingEntry {
  readonly correlationId: string
  readonly requestId?: string
  readonly ctx: CorrelationContext
  readonly resolve: (outcome: Outcome<StagedReplyValue>) => void
  readonly timer: unknown
  done: boolean
}

function validRefusalObject(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && typeof value.name === 'string' && isRefusalName(value.name)
}

export class ReviewStageClient {
  private readonly deps: ReviewStageClientDeps
  private readonly pending = new Map<string, PendingEntry>()
  private readonly unsubscribe: () => void

  constructor(deps: ReviewStageClientDeps) {
    this.deps = deps
    this.unsubscribe = subscribeEvent(deps.events, 'emerald.review.stageReply', (payload) => this.onReply(payload))
  }

  private timeout(): number {
    const override = this.deps.limits?.STAGE_REPLY_TIMEOUT_MS
    if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override
    return this.deps.timeoutMs ?? 5000
  }

  private finish(entry: PendingEntry, outcome: Outcome<StagedReplyValue>): void {
    if (entry.done) return
    entry.done = true
    this.pending.delete(entry.correlationId)
    try {
      if (this.deps.clearTimer) this.deps.clearTimer(entry.timer)
      else clearTimeout(entry.timer as ReturnType<typeof setTimeout>)
    } catch { /* ignore */ }
    entry.resolve(outcome)
  }

  onReply(payload: unknown): void {
    try {
      if (!isPlainObject(payload)) return
      const correlationId = payload.correlationId
      if (typeof correlationId !== 'string') return
      const entry = this.pending.get(correlationId)
      if (!entry) return
      // Request id mismatch leaves the reply ignored for a still-pending correlation.
      if (entry.requestId !== undefined && payload.requestId !== undefined && payload.requestId !== entry.requestId) return
      const ctx = entry.ctx
      if (payload.ok === true && payload.status === 'review-required') {
        const reviewId = validateReviewId(payload.reviewId, ctx)
        if (!reviewId.ok) return this.finish(entry, refuse('InternalError', ctx, { field: '/reviewId', detail: 'malformed stage reply' }))
        if (typeof payload.expiresAt !== 'string') return this.finish(entry, refuse('InternalError', ctx, { field: '/expiresAt', detail: 'malformed stage reply' }))
        return this.finish(entry, ok({
          reviewId: reviewId.value,
          expiresAt: payload.expiresAt,
          correlationId,
          ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {})
        }))
      }
      if (payload.kind === 'staged') {
        const reviewId = validateReviewId(payload.reviewId, ctx)
        if (!reviewId.ok) return this.finish(entry, refuse('InternalError', ctx, { field: '/reviewId', detail: 'malformed stage reply' }))
        if (typeof payload.expiresAt !== 'string') return this.finish(entry, refuse('InternalError', ctx, { field: '/expiresAt', detail: 'malformed stage reply' }))
        return this.finish(entry, ok({
          reviewId: reviewId.value,
          expiresAt: payload.expiresAt,
          correlationId,
          ...(typeof payload.requestId === 'string' ? { requestId: payload.requestId } : {})
        }))
      }
      if (payload.ok === true && isPlainObject(payload.result)) {
        const r = payload.result as Record<string, unknown>
        const reviewId = validateReviewId(r.reviewId, ctx)
        if (!reviewId.ok) return this.finish(entry, refuse('InternalError', ctx, { field: '/reviewId', detail: 'malformed stage reply' }))
        const expiresAt = typeof payload.expiresAt === 'string' ? payload.expiresAt
          : new Date(Date.parse((this.deps.clock?.now?.() ?? new Date().toISOString())) + limitValue('MAX_PENDING_REVIEW_AGE_MS')).toISOString()
        return this.finish(entry, ok({ reviewId: reviewId.value, expiresAt, correlationId }))
      }
      if ((payload.ok === false && payload.status === 'refused' && validRefusalObject(payload.refusal)) || (payload.kind === 'refused' && validRefusalObject(payload.refusal))) {
        const r = payload.refusal as Record<string, unknown>
        const name = r.name as Parameters<typeof refuse>[0]
        const spec: { subject?: string; field?: string; detail?: string } = {}
        if (typeof r.subject === 'string' && r.subject.length > 0) spec.subject = redactDetail(r.subject, 128)
        if (typeof r.field === 'string' && r.field.length > 0) spec.field = redactDetail(r.field, 128)
        if (typeof r.detail === 'string' && r.detail.length > 0) spec.detail = redactDetail(r.detail, limitValue('MAX_LOG_DETAIL_CHARS'))
        return this.finish(entry, refuse(name, ctx, spec))
      }
      return this.finish(entry, refuse('InternalError', ctx, { field: '/stageReply', detail: 'malformed stage reply' }))
    } catch {
      /* malformed replies must not throw */
    }
  }

  request(payload: ReviewStageRequestPayload, ctx: CorrelationContext): Promise<Outcome<StagedReplyValue>> {
    return new Promise((resolve) => {
      const cctx: CorrelationContext = { correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) }
      const correlationId = payload.correlationId
      if (this.pending.has(correlationId)) {
        resolve(refuse('InternalError', cctx, { field: '/correlationId', detail: 'duplicate correlation in flight' }))
        return
      }
      const timer = this.deps.setTimer
        ? this.deps.setTimer(() => {
            const entry = this.pending.get(correlationId)
            if (entry) this.finish(entry, refuse('InternalError', cctx, { field: '/stageReply', detail: 'stage reply timeout' }))
          }, this.timeout())
        : setTimeout(() => {
            const entry = this.pending.get(correlationId)
            if (entry) this.finish(entry, refuse('InternalError', cctx, { field: '/stageReply', detail: 'stage reply timeout' }))
          }, this.timeout())
      const entry: PendingEntry = {
        correlationId,
        ...(payload.requestId !== undefined ? { requestId: payload.requestId } : {}),
        ctx: cctx,
        resolve,
        timer,
        done: false
      }
      this.pending.set(correlationId, entry)
      try {
        emitEvent(this.deps.events, 'emerald.review.stageRequest', payload)
      } catch {
        this.finish(entry, refuse('InternalError', cctx, { field: '/stageRequest', detail: 'stage publish failed' }))
      }
    })
  }

  withdraw(): void {
    for (const entry of [...this.pending.values()]) {
      this.finish(entry, refuse('InternalError', entry.ctx, { field: '/stageReply', detail: 'stage client withdrawn' }))
    }
    try { this.unsubscribe() } catch { /* ignore */ }
  }
}

void createHash
void validateId
