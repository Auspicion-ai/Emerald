import { ID_PATTERNS, limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdKind, type IdPort, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject, validateId, validateIsoUtc } from '../../src/shared/emerald/validate.js'
import {
  canonicalRefusalName,
  closedObject,
  fail,
  hasLoneSurrogate,
  isCanonicalFaultId,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export interface FixedClockSpec { readonly at: string; readonly tickMs?: number }
export interface IdSequenceSpec {
  readonly document: readonly string[]
  readonly correlation: readonly string[]
  readonly request: readonly string[]
  readonly preview: readonly string[]
  readonly review: readonly string[]
}
export interface FaultInjection {
  readonly fault: string
  readonly refusal: string
  readonly once?: boolean
  readonly subject?: string
  readonly field?: string
}
export type FaultPredicate = (fault: string, detail?: { readonly correlationId: string }) => Outcome<never> | null

class SeamExhausted extends Error {
  readonly kind: string
  constructor(kind: string) { super(`id sequence exhausted: ${kind}`); this.kind = kind }
}
class SeamInvalidOutcome extends Error {}

function asOutcome<T>(value: unknown): Outcome<T> {
  if (isPlainObject(value) && typeof value.ok === 'boolean') return value as Outcome<T>
  return refuse('InternalError', { correlationId: 'harness-seam' }, { detail: 'callback returned malformed outcome' })
}

async function runScoped<T>(operation: string, ctx: CorrelationContext, fn: () => Promise<Outcome<T>> | Outcome<T>): Promise<Outcome<T>> {
  try {
    const result = await Promise.resolve().then(fn)
    return asOutcome<T>(result)
  } catch (err) {
    if (err instanceof SeamExhausted) {
      return fail(operation, 'InvalidState', ctx, { field: `/ids/${err.kind}`, detail: 'id sequence exhausted' })
    }
    return fail(operation, 'InternalError', ctx, { detail: 'callback failed' })
  }
}

export async function withClock<T>(spec: unknown, fn: (clock: ClockPort) => Promise<Outcome<T>> | Outcome<T>, context: HarnessContext): Promise<Outcome<T>> {
  const operation = 'with-clock'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const closed = closedObject(operation, spec, ['at', 'tickMs'], ['at'], ctx)
  if (!closed.ok) return closed
  const atCheck = validateIsoUtc(closed.value.at, ctx, '/at')
  if (!atCheck.ok) {
    const r = atCheck.refusal
    return fail(operation, r.name, ctx, { field: '/at', detail: 'invalid ISO-8601 UTC timestamp' })
  }
  let tickMs = 0
  if (closed.value.tickMs !== undefined) {
    const t = closed.value.tickMs
    if (typeof t !== 'number' || !Number.isFinite(t) || !Number.isInteger(t)) return fail(operation, 'ValueOutOfRange', ctx, { field: '/tickMs', detail: 'tickMs must be a finite integer' })
    if (t < 0) return fail(operation, 'ValueOutOfRange', ctx, { field: '/tickMs', detail: 'tickMs must be non-negative' })
    tickMs = t
  }
  if (typeof fn !== 'function') return fail(operation, 'InvalidArgument', ctx, { field: '/fn', detail: 'callback must be a function' })
  let current = Date.parse(atCheck.value)
  const clock: ClockPort = {
    now(): string {
      const out = new Date(current).toISOString()
      current += tickMs
      return out
    }
  }
  return runScoped(operation, ctx, () => fn(clock))
}

export async function withIdSequence<T>(spec: unknown, fn: (ids: IdPort) => Promise<Outcome<T>> | Outcome<T>, context: HarnessContext): Promise<Outcome<T>> {
  const operation = 'with-id'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const kinds = ['document', 'correlation', 'request', 'preview', 'review'] as const
  const closed = closedObject(operation, spec, kinds, kinds, ctx)
  if (!closed.ok) return closed
  const queues = new Map<IdKind, string[]>()
  const correlationRe = new RegExp(ID_PATTERNS.correlation)
  const requestRe = new RegExp(ID_PATTERNS.request)
  for (const kind of kinds) {
    const raw = closed.value[kind]
    if (!Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}`, detail: 'expected array' })
    if (raw.length > limitValue('MAX_PROJECT_FILES')) return fail(operation, 'OversizeInput', ctx, { field: `/${kind}`, detail: 'id sequence exceeds bound' })
    const seen = new Set<string>()
    const list: string[] = []
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i]
      if (typeof item !== 'string' || item.length === 0 || hasLoneSurrogate(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'invalid id string' })
      if (seen.has(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'duplicate id in sequence' })
      if (kind === 'correlation') {
        if (item.length > limitValue('MAX_CORRELATION_ID_CHARS') || !correlationRe.test(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'correlation id does not match canonical pattern' })
      } else if (kind === 'request') {
        if (item.length > limitValue('MAX_CORRELATION_ID_CHARS') || !requestRe.test(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'request id does not match canonical pattern' })
      } else if (kind === 'review') {
        if (!/^rev-[a-f0-9]{16,64}$/.test(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'review id does not match canonical pattern' })
      } else {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${kind}/${i}`, detail: 'id does not match canonical pattern' })
      }
      seen.add(item)
      list.push(item)
    }
    queues.set(kind, list)
  }
  if (typeof fn !== 'function') return fail(operation, 'InvalidArgument', ctx, { field: '/fn', detail: 'callback must be a function' })
  const ids: IdPort = {
    mint(kind: IdKind): string {
      const queue = queues.get(kind)
      if (!queue) throw new SeamExhausted(String(kind))
      const next = queue.shift()
      if (next === undefined) throw new SeamExhausted(String(kind))
      return next
    }
  }
  return runScoped(operation, ctx, () => fn(ids))
}

export async function withFault<T>(injection: unknown, fn: (fault: FaultPredicate) => Promise<Outcome<T>> | Outcome<T>, context: HarnessContext): Promise<Outcome<T>> {
  const operation = 'with-fault'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const closed = closedObject(operation, injection, ['fault', 'refusal', 'once', 'subject', 'field'], ['fault', 'refusal'], ctx)
  if (!closed.ok) return closed
  const inj = closed.value
  if (!isCanonicalFaultId(inj.fault)) return fail(operation, 'SchemaMismatch', ctx, { field: '/fault', detail: 'unknown canonical fault id' })
  const refusalName = canonicalRefusalName(inj.refusal, operation, ctx, '/refusal')
  if (!refusalName.ok) return refusalName
  if (inj.once !== undefined && typeof inj.once !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/once', detail: 'expected boolean' })
  for (const key of ['subject', 'field'] as const) {
    if (inj[key] !== undefined && (typeof inj[key] !== 'string' || (inj[key] as string).length === 0 || (inj[key] as string).length > 256 || hasLoneSurrogate(inj[key] as string))) {
      return fail(operation, 'InvalidArgument', ctx, { field: `/${key}`, detail: 'expected bounded string' })
    }
  }
  if (typeof fn !== 'function') return fail(operation, 'InvalidArgument', ctx, { field: '/fn', detail: 'callback must be a function' })
  let consumed = false
  const predicate: FaultPredicate = (fault, detail) => {
    if (fault !== inj.fault) return null
    if (inj.once === true && consumed) return null
    consumed = true
    return refuse(refusalName.value as never, { correlationId: detail?.correlationId ?? ctx.correlationId }, {
      ...(typeof inj.subject === 'string' ? { subject: inj.subject } : {}),
      ...(typeof inj.field === 'string' ? { field: inj.field } : {}),
      detail: 'injected canonical fault'
    })
  }
  return runScoped(operation, ctx, () => fn(predicate))
}

void SeamInvalidOutcome
