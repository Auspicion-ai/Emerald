import { createHash } from 'node:crypto'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import {
  validateReviewStageReply,
  validateReviewStageRequest,
  type ReviewStageRequest,
  type ReviewStageSuccessReply
} from '../../shared/emerald/review.js'
import type { ToolContext } from '../../shared/emerald/ports.js'
import { emitEvent, subscribeEvent, type EventBus, type LimitOverrides } from './events-types.js'

export interface ReviewStageClient {
  request(payload: ReviewStageRequest, requestId: string, canonicalPayloadHash: string, ctx: ToolContext): Promise<Outcome<ReviewStageSuccessReply>>
  withdraw(): void
}

export function deriveStagingRequestId(planHash: string, itemIndex: number, itemPathKey: string): string {
  const hash = createHash('sha256').update(itemPathKey, 'utf8').digest('hex').slice(0, 16)
  return `git-stage.${planHash.slice(0, 16)}.${itemIndex}.${hash}`
}

export function deriveStagingIdempotencyKey(payload: ReviewStageRequest, canonicalPayloadHash: string): {
  readonly tool: 'emerald.git.import_apply'
  readonly correlationId: string
  readonly requestId: string
  readonly canonicalPayloadHash: string
} {
  return {
    tool: 'emerald.git.import_apply',
    correlationId: payload.correlationId,
    requestId: payload.requestId ?? '',
    canonicalPayloadHash
  }
}

interface PendingEntry {
  readonly key: string
  readonly correlationId: string
  readonly requestId: string
  readonly ctx: CorrelationContext
  readonly resolve: (outcome: Outcome<ReviewStageSuccessReply>) => void
  timer: unknown
  done: boolean
}

export interface ReviewStageClientDeps {
  readonly events: EventBus
  readonly clock: ClockPort
  readonly timeoutMs?: number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  readonly limits?: LimitOverrides
  readonly retries?: number
}

function keyOf(correlationId: string, requestId?: string): string { return `${correlationId}::${requestId ?? ''}` }

export class GitReviewStageClient implements ReviewStageClient {
  private readonly deps: ReviewStageClientDeps
  private readonly pending = new Map<string, PendingEntry>()
  private readonly unsubscribe: () => void

  constructor(deps: ReviewStageClientDeps) {
    this.deps = deps
    this.unsubscribe = subscribeEvent(deps.events, 'emerald.review.stageReply', (payload) => this.onReply(payload))
  }

  private timeoutMs(): number {
    if (typeof this.deps.timeoutMs === 'number' && Number.isFinite(this.deps.timeoutMs) && this.deps.timeoutMs > 0) return this.deps.timeoutMs
    return 10000
  }

  private nowMs(): number {
    try {
      const raw = this.deps.clock?.now?.()
      const ms = typeof raw === 'string' ? Date.parse(raw) : NaN
      if (Number.isFinite(ms)) return ms
    } catch { /* ignore */ }
    return Date.now()
  }

  private clearTimer(handle: unknown): void {
    try { if (this.deps.clearTimer) this.deps.clearTimer(handle); else clearTimeout(handle as ReturnType<typeof setTimeout>) } catch { /* ignore */ }
  }

  private finish(entry: PendingEntry, outcome: Outcome<ReviewStageSuccessReply>): void {
    if (entry.done) return
    entry.done = true
    this.pending.delete(entry.key)
    this.clearTimer(entry.timer)
    entry.resolve(outcome)
  }

  private onReply(payload: unknown): void {
    try {
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return
      const obj = payload as Record<string, unknown>
      const correlationId = obj.correlationId
      const requestId = obj.requestId
      if (typeof correlationId !== 'string') return
      const key = keyOf(correlationId, typeof requestId === 'string' ? requestId : undefined)
      let entry = this.pending.get(key)
      if (!entry && typeof requestId !== 'string') {
        const matches = [...this.pending.values()].filter((e) => e.correlationId === correlationId)
        if (matches.length === 1) entry = matches[0]
      }
      if (!entry) return
      if (typeof requestId === 'string' && requestId !== entry.requestId) return
      const checked = validateReviewStageReply(obj, entry.ctx, {
        correlationId: entry.correlationId,
        requestId: entry.requestId,
        nowMs: this.nowMs()
      })
      if (!checked.ok) {
        this.finish(entry, refuse('InternalError', entry.ctx, { field: '/stageReply', detail: 'malformed matching stage reply' }))
        return
      }
      if (checked.value.ok) {
        this.finish(entry, ok(checked.value))
      } else {
        const r = checked.value.refusal
        const clean: Refusal = {
          name: r.name,
          correlationId: entry.correlationId,
          ...(r.subject !== undefined ? { subject: r.subject } : {}),
          ...(r.field !== undefined ? { field: r.field } : {}),
          ...(r.detail !== undefined ? { detail: r.detail } : {})
        }
        this.finish(entry, { ok: false, refusal: clean, __editorReply: true } as any)
      }
    } catch { /* malformed replies never throw */ }
  }

  private publishStage(payload: ReviewStageRequest): boolean {
    try {
      const events: any = this.deps.events
      if (!events) return false
      if (typeof events.emit === 'function') { events.emit('emerald.review.stageRequest', payload); return true }
      if (typeof events.publish === 'function') { events.publish('emerald.review.stageRequest', payload); return true }
      if (typeof events.dispatch === 'function') { events.dispatch('emerald.review.stageRequest', payload); return true }
      return false
    } catch { return false }
  }

  private async sendOnce(payload: ReviewStageRequest, requestId: string, canonicalPayloadHash: string, ctx: CorrelationContext): Promise<{ readonly outcome: Outcome<ReviewStageSuccessReply>; readonly retryable: boolean }> {
    const full: ReviewStageRequest = { ...payload, requestId }
    const validated = validateReviewStageRequest(full, ctx)
    if (!validated.ok) return { outcome: refuse('InternalError', ctx, { field: '/stageRequest', detail: 'malformed stage request' }), retryable: false }
    void canonicalPayloadHash
    const key = keyOf(full.correlationId, requestId)
    if (this.pending.has(key)) return { outcome: refuse('InternalError', ctx, { field: '/stageReply', detail: 'duplicate stage request in flight' }), retryable: false }
    return await new Promise((resolve) => {
      let entry: PendingEntry
      const timer = (this.deps.setTimer ? this.deps.setTimer : setTimeout)(() => {
        if (typeof entry === 'undefined' || entry.done) return
        this.finish(entry, refuse('InternalError', ctx, { field: '/stageReply', detail: 'stage reply timeout' }))
      }, this.timeoutMs()) as unknown
      entry = {
        key,
        correlationId: full.correlationId,
        requestId,
        ctx,
        resolve: (outcome) => {
          resolve({ outcome, retryable: outcome.ok === false && outcome.refusal.name === 'InternalError' && outcome.refusal.detail === 'stage reply timeout' })
        },
        timer,
        done: false
      }
      this.pending.set(key, entry)
      if (!this.publishStage(full)) {
        this.finish(entry, refuse('InternalError', ctx, { field: '/stageRequest', detail: 'stage publish failed' }))
      }
    })
  }

  async request(payload: ReviewStageRequest, requestId: string, canonicalPayloadHash: string, ctx: ToolContext): Promise<Outcome<ReviewStageSuccessReply>> {
    const corr: CorrelationContext = {
      correlationId: payload.correlationId,
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(typeof ctx.actor === 'string' ? { actor: ctx.actor } : {})
    }
    const maxAttempts = Math.max(1, Math.min(2, 1 + (this.deps.retries ?? 1)))
    let last: Outcome<ReviewStageSuccessReply> = refuse('InternalError', corr, { field: '/stageReply', detail: 'stage reply failed' })
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const res = await this.sendOnce(payload, requestId, canonicalPayloadHash, corr)
      last = res.outcome
      if (last.ok) return last
      // Editor refusals propagate unchanged without GM logging or retry.
      if (!res.retryable) return last
      if (last.refusal.name !== 'InternalError' || last.refusal.detail !== 'stage reply timeout') return last
    }
    return last
  }

  withdraw(): void {
    for (const entry of [...this.pending.values()]) {
      this.finish(entry, refuse('InternalError', entry.ctx, { field: '/stageReply', detail: 'stage client withdrawn' }))
    }
    try { this.unsubscribe() } catch { /* ignore */ }
  }
}

void canonicalJsonString
