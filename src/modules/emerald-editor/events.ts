import type { LogRecord, LogSink } from '../../shared/emerald/log.js'

/**
 * Minimal foundation event-bus seam used by the editor module. The real
 * foundation ctx.events exposes emit(name, data, {quiet}) and on(name, fn);
 * test/alternate buses may expose publish/subscribe instead.
 */
export interface EventBus {
  emit?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  publish?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  dispatch?(name: string, data: unknown, opts?: { readonly quiet?: boolean }): unknown
  on?(name: string, handler: (payload: unknown, ...args: any[]) => unknown): unknown
  subscribe?(name: string, handler: (payload: unknown, ...args: any[]) => unknown): unknown
}

export type RefusalLogger = LogSink | { readonly write: (record: LogRecord) => void }

export function isLogSink(value: unknown): value is LogSink {
  return value !== null && typeof value === 'object' && typeof (value as { write?: unknown }).write === 'function'
}

export function emitEvent(
  events: EventBus | undefined,
  name: string,
  payload: unknown,
  opts: { readonly quiet?: boolean } = {}
): void {
  if (!events) return
  try {
    if (typeof events.emit === 'function') {
      events.emit(name, payload, { quiet: opts.quiet === true })
    } else if (typeof events.publish === 'function') {
      events.publish(name, payload, { quiet: opts.quiet === true })
    } else if (typeof events.dispatch === 'function') {
      events.dispatch(name, payload, { quiet: opts.quiet === true })
    }
  } catch {
    // Event publication failures are contained; no throw escapes an event emit.
  }
}

export function subscribeEvent(
  events: EventBus | undefined,
  name: string,
  handler: (payload: unknown, ...args: any[]) => unknown
): (() => void) | void {
  if (!events) return undefined
  try {
    const subscriber = typeof events.on === 'function' ? events.on : events.subscribe
    if (typeof subscriber !== 'function') return undefined
    const off = subscriber.call(events, name, handler)
    if (typeof off === 'function') return off as () => void
    if (events.on && typeof (events as { off?: unknown }).off === 'function') {
      return () => {
        try {
          ;(events as unknown as { off: (n: string, h: unknown) => void }).off(name, handler)
        } catch {
          /* ignore */
        }
      }
    }
    return undefined
  } catch {
    return undefined
  }
}

export interface LimitOverrides {
  readonly [key: string]: number | undefined
}
