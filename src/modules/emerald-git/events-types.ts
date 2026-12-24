import type { LogRecord, LogSink } from '../../shared/emerald/log.js'
import type { Refusal } from '../../shared/emerald/result.js'

export interface EventBus {
  emit?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  publish?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  dispatch?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  on?(name: string, handler: (payload: unknown, ...args: any[]) => unknown): unknown
  subscribe?(name: string, handler: (payload: unknown, ...args: any[]) => unknown): unknown
}

export type RefusalLogger = LogSink | { readonly write: (record: LogRecord) => void } | {
  emit(subsystem: 'git-management', event: string, operation: string, refusal: Refusal, extra?: Record<string, unknown>): void
}

export interface LimitOverrides { readonly [key: string]: number | undefined }

export interface RefusalLogExtra {
  readonly subject?: string
  readonly field?: string
  readonly requestId?: string
  readonly actor?: string
  readonly policyId?: string
  readonly policyDigest?: string
  readonly stagedCount?: number
  readonly writtenCount?: number
}

export function isLogSink(value: unknown): value is LogSink {
  return value !== null && typeof value === 'object' && typeof (value as { write?: unknown }).write === 'function'
}

export function emitEvent(events: EventBus | undefined, name: string, payload: unknown, opts: { readonly quiet?: boolean } = {}): void {
  if (!events) return
  try {
    if (typeof events.emit === 'function') events.emit(name, payload, { quiet: opts.quiet === true })
    else if (typeof events.publish === 'function') events.publish(name, payload, { quiet: opts.quiet === true })
    else if (typeof events.dispatch === 'function') events.dispatch(name, payload, { quiet: opts.quiet === true })
  } catch { /* contained */ }
}

export function subscribeEvent(events: EventBus | undefined, name: string, handler: (payload: unknown, ...args: any[]) => unknown): () => void {
  if (!events) return () => undefined
  try {
    const subscriber = typeof events.on === 'function' ? events.on : events.subscribe
    if (typeof subscriber !== 'function') return () => undefined
    const off = subscriber.call(events, name, handler)
    if (typeof off === 'function') return off as () => void
  } catch { /* ignore */ }
  return () => undefined
}
