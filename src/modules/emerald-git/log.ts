import { emitInfo, emitRefusal, redactDetail, type LogRecord, type LogSink } from '../../shared/emerald/log.js'
import { limitValue } from '../../shared/emerald/canonical.js'
import type { ClockPort, CorrelationContext, Refusal } from '../../shared/emerald/result.js'
import { isLogSink, type RefusalLogExtra, type RefusalLogger } from './events-types.js'

export class GitLogger {
  private readonly sink?: LogSink
  private readonly custom?: { emit: (...args: any[]) => unknown }
  private readonly clock: ClockPort
  constructor(logger: RefusalLogger | undefined, clock: ClockPort) {
    this.clock = clock
    if (logger && isLogSink(logger)) this.sink = logger as LogSink
    else if (logger && typeof (logger as any).emit === 'function') this.custom = logger as any
  }

  refusal(event: string, operation: string, refusal: Refusal, ctx: CorrelationContext & { requestId?: string; actor?: string }, extra: RefusalLogExtra = {}): void {
    if (this.custom) {
      try { this.custom.emit('git-management', event, operation, refusal, { ...extra, subject: extra.subject ?? refusal.subject, field: extra.field ?? refusal.field, requestId: extra.requestId ?? ctx.requestId, actor: extra.actor ?? ctx.actor }) } catch { /* ignore */ }
      return
    }
    if (!this.sink) return
    const extraLog = extra as any
    let detail = refusal.detail
    if (extra.writtenCount !== undefined) detail = `${detail ?? 'partial export failure'}; writtenCount=${extra.writtenCount}`
    if (extra.stagedCount !== undefined) detail = `${detail ?? 'staging stopped'}; stagedCount=${extra.stagedCount}`
    emitRefusal(this.sink, 'git-management', event, operation, { ...refusal, ...(detail !== undefined ? { detail } : {}) }, this.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}),
      ...(extra.subject !== undefined ? { subject: extra.subject } : {}),
      ...(extra.field !== undefined ? { field: extra.field } : {}),
      ...(extra.requestId !== undefined ? { requestId: extra.requestId } : {}),
      ...(extra.actor !== undefined ? { actor: extra.actor } : {})
    })
    void extraLog
  }

  localError(event: string, operation: string, ctx: CorrelationContext & { requestId?: string; actor?: string }, subject?: string): void {
    const refusal: Refusal = {
      name: 'InternalError',
      correlationId: typeof ctx?.correlationId === 'string' ? ctx.correlationId : 'unknown',
      ...(subject !== undefined ? { subject } : {}),
      field: '/operation',
      detail: 'git management internal error'
    }
    this.refusal(event, operation, refusal, ctx, { ...(subject !== undefined ? { subject } : {}) })
  }

  info(event: string, operation: string, ctx: CorrelationContext, extra: { subject?: string; detail?: string } = {}): void {
    if (this.custom) {
      try { this.custom.emit('git-management', event, operation, { name: 'NoChanges', correlationId: ctx.correlationId, ...(extra.detail !== undefined ? { detail: redactDetail(extra.detail, limitValue('MAX_LOG_DETAIL_CHARS')) } : {}) } as any, extra) } catch { /* ignore */ }
      return
    }
    if (!this.sink) return
    emitInfo(this.sink, 'git-management', event, operation, ctx, this.clock, extra)
  }
}
