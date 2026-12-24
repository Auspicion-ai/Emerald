import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { redactDetail } from '../../shared/emerald/log.js'
import { ok, refuse, type ChangeOrigin, type ClockPort, type CorrelationContext, type Outcome, type Refusal, type Authorship } from '../../shared/emerald/result.js'
import {
  validateReviewStageReply,
  validateReviewStageRequest,
  type ReviewActingAgent,
  type ReviewHighlightRange,
  type ReviewStageReply,
  type ReviewStageRequest,
  type ReviewStageResult,
  type ReviewTarget,
  type AgentFenceReviewBinding,
  type AgentFenceScopeSnapshot
} from '../../shared/emerald/review.js'
import { isPlainObject } from '../../shared/emerald/validate.js'
import { emitEvent, subscribeEvent, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'
import type { Citation, ResolvedNode } from './evidence.js'
import { compareStrings } from '../../shared/emerald/ordering.js'

export type PendingReviewTarget = ReviewTarget

export interface FactReviewCandidate {
  readonly kind: 'pending-fact'
  readonly schema: 'emerald-code-graph/1'
  readonly tool: string
  readonly projectId: string
  readonly wikiId: string
  readonly documentId: string
  readonly factKey: string
  readonly value: string
  readonly citations: Citation[]
  readonly homeDocumentId: string
  readonly authorship: Authorship
}

export interface StageRequestBuildInput {
  readonly projectId: string
  readonly wikiId: string
  readonly tool: string
  readonly origin: ChangeOrigin
  readonly principalId: string
  readonly transport: string
  readonly correlationId: string
  readonly requestId?: string
  readonly candidate: FactReviewCandidate
  readonly resolvedNodes: readonly ResolvedNode[]
  readonly clock: ClockPort
  readonly limits?: LimitOverrides
  readonly fence?: AgentFenceReviewBinding
  readonly fenceScope?: AgentFenceScopeSnapshot
}

function limitFrom(limits: LimitOverrides | undefined, key: string): number {
  const override = limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function deepCloneFreeze<T>(value: T): T {
  const clone = JSON.parse(JSON.stringify(value)) as T
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== 'object') return
    if (Object.isFrozen(v)) return
    Object.freeze(v)
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
    } else {
      for (const key of Object.keys(v as Record<string, unknown>)) walk((v as Record<string, unknown>)[key])
    }
  }
  walk(clone)
  return clone
}

export { deepCloneFreeze }

function mergeLines(lines: readonly number[]): ReviewHighlightRange[] {
  const sorted = [...new Set(lines.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
  const out: ReviewHighlightRange[] = []
  for (const line of sorted) {
    const last = out[out.length - 1]
    if (last && line <= last.endLine + 1) out[out.length - 1] = { startLine: last.startLine, endLine: line }
    else out.push({ startLine: line, endLine: line })
  }
  return out
}

export function buildReviewTargets(
  resolvedNodes: readonly ResolvedNode[],
  ctx: CorrelationContext,
  limits?: LimitOverrides
): Outcome<PendingReviewTarget[]> {
  try {
    const byDoc = new Map<string, { node: ResolvedNode; lines: number[] }>()
    for (const node of resolvedNodes) {
      const existing = byDoc.get(node.documentId)
      const line = typeof node.line === 'number' ? [node.line] : []
      if (existing) existing.lines.push(...line)
      else byDoc.set(node.documentId, { node, lines: line })
    }
    const maxTargets = limitFrom(limits, 'MAX_CASCADE_FILES')
    if (byDoc.size > maxTargets) {
      return refuse('OversizeInput', ctx, { subject: 'MAX_CASCADE_FILES', field: '/target', detail: 'review targets exceed MAX_CASCADE_FILES' })
    }
    const targets: PendingReviewTarget[] = []
    for (const documentId of [...byDoc.keys()].sort(compareStrings)) {
      const info = byDoc.get(documentId)!
      const node = info.node
      targets.push({
        documentId,
        ...(typeof node.path === 'string' ? { path: node.path } : {}),
        baseRevision: node.baseRevision,
        graphHash: node.graphHash,
        candidateGraphHash: node.candidateGraphHash,
        highlightRanges: mergeLines(info.lines),
        priorState: 'absent'
      })
    }
    if (targets.length === 0) {
      return refuse('InvalidArgument', ctx, { field: '/target', detail: 'at least one review target required' })
    }
    return ok(deepCloneFreeze(targets))
  } catch {
    return refuse('InternalError', ctx, { field: '/target', detail: 'review target construction failed' })
  }
}

export function buildFactReviewCandidate(input: {
  readonly tool: string
  readonly projectId: string
  readonly wikiId: string
  readonly documentId: string
  readonly homeDocumentId: string
  readonly factKey: string
  readonly value: string
  readonly citations: readonly Citation[]
  readonly authorship: Authorship
}): FactReviewCandidate {
  return deepCloneFreeze<FactReviewCandidate>({
    kind: 'pending-fact',
    schema: 'emerald-code-graph/1',
    tool: input.tool,
    projectId: input.projectId,
    wikiId: input.wikiId,
    documentId: input.documentId,
    factKey: input.factKey,
    value: input.value,
    citations: input.citations.map((c) => ({ documentId: c.documentId, nodeId: c.nodeId })),
    homeDocumentId: input.homeDocumentId,
    authorship: input.authorship
  })
}

export function buildFactStageRequest(input: StageRequestBuildInput): Outcome<{ readonly payload: ReviewStageRequest; readonly targets: PendingReviewTarget[] }> {
  const corr: CorrelationContext = {
    correlationId: input.correlationId,
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {})
  }
  try {
    if (input.origin !== 'llm' && input.origin !== 'mcp') {
      return refuse('InvalidArgument', corr, { field: '/origin', detail: 'review staging accepts llm/mcp origins only' })
    }
    if (typeof input.principalId !== 'string' || input.principalId.length === 0 || input.principalId.length > 128) {
      return refuse('NotAuthorized', corr, { field: '/principalId', detail: 'trusted acting agent required' })
    }
    if (typeof input.transport !== 'string' || !['stdio', 'http', 'window', 'mcp', 'ui'].includes(input.transport)) {
      return refuse('NotAuthorized', corr, { field: '/transport', detail: 'trusted transport required' })
    }
    const targets = buildReviewTargets(input.resolvedNodes, corr, input.limits)
    if (!targets.ok) return targets
    let candidateCanonical: string
    try {
      candidateCanonical = canonicalJsonString(input.candidate)
    } catch {
      return refuse('InvalidArgument', corr, { field: '/candidateChange', detail: 'candidate is not canonical JSON' })
    }
    if (Buffer.byteLength(candidateCanonical, 'utf8') > limitFrom(input.limits, 'MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', corr, { subject: 'MAX_GRAPH_PAYLOAD_BYTES', field: '/candidateChange', detail: 'candidate exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    let nowMs: number
    try {
      const rawNow = input.clock.now()
      nowMs = Date.parse(rawNow)
      if (!Number.isFinite(nowMs)) return refuse('InternalError', corr, { detail: 'clock unavailable' })
    } catch {
      return refuse('InternalError', corr, { detail: 'clock unavailable' })
    }
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + limitFrom(input.limits, 'MAX_PENDING_REVIEW_AGE_MS')).toISOString()
    const actingAgent: ReviewActingAgent = {
      principalId: input.principalId,
      transport: input.transport,
      tool: input.tool,
      correlationId: input.correlationId
    }
    const frozenCandidate = deepCloneFreeze(input.candidate)
    const frozenTargets = deepCloneFreeze(targets.value)
    const payload: ReviewStageRequest = {
      ...(input.fence !== undefined ? { fence: input.fence } : {}),
      ...(input.fenceScope !== undefined ? { fenceScope: input.fenceScope } : {}),
      projectId: input.projectId,
      origin: input.origin,
      actingAgent: deepCloneFreeze(actingAgent),
      target: frozenTargets,
      candidateChange: frozenCandidate,
      createdAt,
      expiresAt,
      correlationId: input.correlationId,
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {})
    }
    const validated = validateReviewStageRequest(payload, corr)
    if (!validated.ok) return validated
    const frozenPayload = deepCloneFreeze(validated.value)
    return ok({ payload: frozenPayload, targets: frozenPayload.target })
  } catch {
    return refuse('InternalError', corr, { field: '/stageRequest', detail: 'stage request construction failed' })
  }
}

export interface ReviewStageClientDeps {
  readonly events?: EventBus
  readonly logger?: RefusalLogger
  readonly clock: ClockPort
  readonly timeoutMs?: number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  readonly limits?: LimitOverrides
}

interface PendingEntry {
  readonly correlationId: string
  readonly requestId?: string
  readonly ctx: CorrelationContext
  readonly targets: readonly PendingReviewTarget[]
  readonly resolve: (outcome: Outcome<ReviewStageResult>) => void
  readonly timer: unknown
  done: boolean
}

function refusalFromValidatedReply(r: {
  readonly name: Parameters<typeof refuse>[0]
  readonly subject?: string
  readonly field?: string
  readonly detail?: string
}, ctx: CorrelationContext): Outcome<never> {
  const spec: { subject?: string; field?: string; detail?: string } = {}
  if (typeof r.subject === 'string' && r.subject.length > 0) spec.subject = redactDetail(r.subject, 128)
  if (typeof r.field === 'string' && r.field.length > 0) spec.field = redactDetail(r.field, 32)
  if (typeof r.detail === 'string' && r.detail.length > 0) spec.detail = redactDetail(r.detail, limitValue('MAX_LOG_DETAIL_CHARS'))
  return refuse(r.name, ctx, spec)
}

function sameTargets(left: readonly PendingReviewTarget[], right: readonly PendingReviewTarget[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!
    const b = right[i]!
    if (a.documentId !== b.documentId || a.baseRevision !== b.baseRevision || a.graphHash !== b.graphHash ||
        a.candidateGraphHash !== b.candidateGraphHash || a.priorState !== b.priorState ||
        (a.path ?? '') !== (b.path ?? '') ||
        canonicalJsonString(a.highlightRanges) !== canonicalJsonString(b.highlightRanges)) {
      return false
    }
  }
  return true
}

export class ReviewStageClient {
  private readonly deps: ReviewStageClientDeps
  private readonly pending = new Map<string, PendingEntry>()
  private readonly completed = new Set<string>()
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

  private nowMs(): number {
    try {
      const raw = this.deps.clock?.now?.()
      const ms = typeof raw === 'string' ? Date.parse(raw) : NaN
      if (Number.isFinite(ms)) return ms
    } catch { /* ignore */ }
    return Date.now()
  }

  private finish(entry: PendingEntry, outcome: Outcome<ReviewStageResult>): void {
    if (entry.done) return
    entry.done = true
    this.pending.delete(entry.correlationId)
    this.completed.add(entry.correlationId)
    if (this.completed.size > 128) {
      const oldest = this.completed.values().next().value
      if (oldest !== undefined) this.completed.delete(oldest)
    }
    try {
      if (this.deps.clearTimer) this.deps.clearTimer(entry.timer)
      else clearTimeout(entry.timer as ReturnType<typeof setTimeout>)
    } catch { /* ignore */ }
    entry.resolve(outcome)
  }

  private failInternal(entry: PendingEntry, field: string, detail: string): void {
    this.finish(entry, refuse('InternalError', entry.ctx, { field, detail }))
  }

  onReply(payload: unknown): void {
    try {
      if (!isPlainObject(payload)) return
      const rawCorrelation = payload.correlationId
      const entry = typeof rawCorrelation === 'string' ? this.pending.get(rawCorrelation) : undefined
      if (!entry) {
        if (typeof payload.requestId === 'string') {
          for (const candidate of this.pending.values()) {
            if (candidate.requestId !== undefined && candidate.requestId === payload.requestId) {
              this.failInternal(candidate, '/correlationId', 'stage reply correlation mismatch')
              return
            }
          }
        }
        // Unmatched/duplicate/late replies (including replies belonging to other subscribers on the shared bus)
        // must not fail an unrelated pending request and never mutate state.
        if (typeof rawCorrelation === 'string' && this.completed.has(rawCorrelation)) {
          try {
            this.deps.logger?.write({
              level: 'warn', subsystem: 'ai-tooling', event: 'review.stageReply', operation: 'review.stageReply',
              refusal: 'InternalError', correlationId: rawCorrelation, at: this.deps.clock.now(),
              detail: 'duplicate or late stage reply ignored'
            })
          } catch { /* ignore */ }
        }
        return
      }
      if (entry.done) return
      if (payload.requestId !== undefined && entry.requestId !== undefined && payload.requestId !== entry.requestId) {
        this.failInternal(entry, '/requestId', 'stage reply requestId mismatch')
        return
      }
      const checked = validateReviewStageReply(payload as Partial<ReviewStageReply>, entry.ctx, {
        correlationId: entry.correlationId,
        ...(entry.requestId !== undefined ? { requestId: entry.requestId } : {}),
        nowMs: this.nowMs()
      })
      if (!checked.ok) {
        this.failInternal(entry, checked.refusal.field ?? '/stageReply', 'malformed stage reply')
        return
      }
      if (!checked.value.ok) {
        const out = refusalFromValidatedReply(checked.value.refusal, entry.ctx)
        this.finish(entry, out as Outcome<never>)
        return
      }
      const reply = checked.value
      if (!sameTargets(entry.targets, reply.targets)) {
        this.failInternal(entry, '/targets', 'stage reply targets mismatch')
        return
      }
      this.finish(entry, ok({
        status: 'review-required',
        reviewId: reply.reviewId,
        highlights: reply.highlights,
        targets: reply.targets
      }))
    } catch {
      /* malformed replies for other subscribers must not fail unrelated pending requests */
    }
  }

  request(
    payload: ReviewStageRequest,
    ctx: CorrelationContext,
    targets: readonly PendingReviewTarget[]
  ): Promise<Outcome<ReviewStageResult>> {
    return new Promise((resolve) => {
      const cctx: CorrelationContext = {
        correlationId: ctx.correlationId,
        ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {})
      }
      const correlationId = payload.correlationId
      if (this.pending.has(correlationId) || this.completed.has(correlationId)) {
        resolve(refuse('InternalError', cctx, { field: '/correlationId', detail: 'duplicate or reused correlation id' }))
        return
      }
      const frozenPayload = deepCloneFreeze(payload)
      const frozenTargets = deepCloneFreeze(targets)
      const timer = this.deps.setTimer
        ? this.deps.setTimer(() => {
            const entry = this.pending.get(correlationId)
            if (entry) this.failInternal(entry, '/stageReply', 'stage reply timeout')
          }, this.timeout())
        : setTimeout(() => {
            const entry = this.pending.get(correlationId)
            if (entry) this.failInternal(entry, '/stageReply', 'stage reply timeout')
          }, this.timeout())
      const entry: PendingEntry = {
        correlationId,
        ...(payload.requestId !== undefined ? { requestId: payload.requestId } : {}),
        ctx: cctx,
        targets: frozenTargets,
        resolve,
        timer,
        done: false
      }
      this.pending.set(correlationId, entry)
      try {
        if (!this.deps.events) {
          this.failInternal(entry, '/stageRequest', 'review event bus unavailable')
          return
        }
        emitEvent(this.deps.events, 'emerald.review.stageRequest', frozenPayload)
      } catch {
        this.failInternal(entry, '/stageRequest', 'stage publish failed')
      }
    })
  }

  withdraw(): void {
    for (const entry of [...this.pending.values()]) {
      this.failInternal(entry, '/stageReply', 'stage client withdrawn')
    }
    try { this.unsubscribe() } catch { /* ignore */ }
  }
}
