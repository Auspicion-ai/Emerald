import { ID_PATTERNS, TOOL_BY_NAME, isRefusalName, limitValue, refusalMeta } from '../shared/emerald/canonical.js'
import { emitRefusal, redactDetail, type LogSink } from '../shared/emerald/log.js'
import { refuse, type ClockPort, type CorrelationContext, type IdPort, type Outcome, type Refusal, type RefusalName } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import type { FaultPredicate } from './types.js'

const CORRELATION_RE = new RegExp(ID_PATTERNS.correlation)
const REQUEST_RE = new RegExp(ID_PATTERNS.request)
const SAFE_TOOL_RE = /^emerald\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/

export interface GateCorrelation {
  readonly correlationId: string
  readonly requestId?: string
  readonly correlationSupplied: boolean
  readonly correlationInvalid: boolean
  readonly correlationMintFailed: boolean
  readonly requestSupplied: boolean
  readonly requestInvalid: boolean
}

export function resolveGateCorrelation(ids: IdPort, input: unknown): GateCorrelation {
  const rawCorr = isPlainObject(input) ? input.correlationId : undefined
  const rawReq = isPlainObject(input) ? input.requestId : undefined
  let correlationId: string
  let correlationSupplied = false
  let correlationInvalid = false
  let correlationMintFailed = false
  if (typeof rawCorr === 'string' && rawCorr.length <= limitValue('MAX_CORRELATION_ID_CHARS') && CORRELATION_RE.test(rawCorr)) {
    correlationId = rawCorr
    correlationSupplied = true
  } else {
    if (rawCorr !== undefined) correlationInvalid = true
    try {
      const minted = ids.mint('correlation')
      if (typeof minted === 'string' && minted.length <= limitValue('MAX_CORRELATION_ID_CHARS') && CORRELATION_RE.test(minted)) correlationId = minted
      else { correlationId = 'corr-00000000'; correlationMintFailed = true; correlationInvalid = true }
    } catch {
      correlationId = 'corr-00000000'
      correlationMintFailed = true
      correlationInvalid = true
    }
  }
  let requestId: string | undefined
  let requestSupplied = false
  let requestInvalid = false
  if (rawReq !== undefined) {
    requestSupplied = true
    if (typeof rawReq === 'string' && rawReq.length > 0 && rawReq.length <= limitValue('MAX_CORRELATION_ID_CHARS') && REQUEST_RE.test(rawReq)) {
      requestId = rawReq
    } else {
      requestInvalid = true
    }
  }
  return {
    correlationId,
    ...(requestId !== undefined ? { requestId } : {}),
    correlationSupplied,
    correlationInvalid,
    correlationMintFailed,
    requestSupplied,
    requestInvalid
  }
}

export function logRequestIdFor(corr: GateCorrelation, input: unknown): string | undefined {
  if (corr.requestId !== undefined) return corr.requestId
  const rawReq = isPlainObject(input) ? input.requestId : undefined
  if (typeof rawReq === 'string' && rawReq.length > 0 && rawReq.length <= limitValue('MAX_CORRELATION_ID_CHARS')) {
    return redactDetail(rawReq, limitValue('MAX_CORRELATION_ID_CHARS'))
  }
  return undefined
}

export function safeToolToken(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return 'invalid-tool-name'
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'invalid-tool-name'
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) return 'invalid-tool-name'
  }
  return SAFE_TOOL_RE.test(value) && TOOL_BY_NAME.has(value) ? value : 'invalid-tool-name'
}

const SAFE_FIELD_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/

export function sanitizeFieldKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) return '<redacted-key>'
  if (!SAFE_FIELD_KEY_RE.test(key)) return '<redacted-key>'
  const red = redactDetail(key, 64)
  if (red !== key || red.includes('<redacted')) return '<redacted-key>'
  return key
}

export function findUnsafeFieldPath(value: unknown, base = ''): string | null {
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (sanitizeFieldKey(key) !== key) return `${base}/<redacted-key>`
      const nested = findUnsafeFieldPath((value as Record<string, unknown>)[key], `${base}/${key}`)
      if (nested !== null) return nested
    }
    return null
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const nested = findUnsafeFieldPath(value[i], `${base}/${i}`)
      if (nested !== null) return nested
    }
  }
  return null
}

export function sanitizeFieldPointer(pointer: string | undefined): string | undefined {
  if (pointer === undefined) return undefined
  if (pointer === '/') return '/'
  if (pointer.length > 256 || pointer.includes('//')) return '/<redacted-key>'
  const parts = pointer.split('/')
  const out = parts.map((seg) => (seg.length === 0 ? '' : sanitizeFieldKey(seg))).join('/')
  return out.length > 256 ? '/<redacted-key>' : out
}

export function safeActionToken(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return 'invalid-ui-action'
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'invalid-ui-action'
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) return 'invalid-ui-action'
  }
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value) ? value : 'invalid-ui-action'
}

export function safeIdToken(value: unknown, max = 128): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return undefined
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || (code >= 0xd800 && code <= 0xdfff)) return undefined
  }
  return redactDetail(value, max)
}

export interface GateRefusalSpec {
  readonly name: RefusalName
  readonly subject?: string
  readonly field?: string
  readonly detail?: string
}

export function gateRefusal(corr: GateCorrelation, spec: GateRefusalSpec): { readonly ok: false; readonly refusal: Refusal } {
  const ctx: CorrelationContext = {
    correlationId: corr.correlationId,
    ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
  }
  const field = sanitizeFieldPointer(spec.field)
  return refuse(spec.name, ctx, {
    ...(spec.subject !== undefined ? { subject: spec.subject } : {}),
    ...(field !== undefined ? { field } : {}),
    ...(spec.detail !== undefined ? { detail: spec.detail } : {})
  })
}

export function emitGateRefusal(
  log: LogSink,
  clock: ClockPort,
  event: string,
  operation: string,
  refusal: Refusal,
  extra?: { requestId?: string; actor?: string; subject?: string; field?: string }
): void {
  try {
    emitRefusal(log, 'mcp-contract', event, operation, refusal, clock, extra)
  } catch { /* logging must not throw */ }
}

export function refusalLevel(name: string): string {
  return refusalMeta(name)?.logLevel ?? 'warn'
}

export function checkFault(fault: FaultPredicate | undefined, point: string, ctx: { correlationId: string; tool?: string; operation?: 'validate' | 'invoke' | 'declare' | 'listVisible' | 'invokeAction' }): boolean {
  if (!fault) return false
  try { return fault(point, ctx) === true } catch { return true }
}

export function errorInternal(corr: GateCorrelation, tool: string, detail = 'internal tool failure'): { readonly ok: false; readonly refusal: Refusal } {
  return gateRefusal(corr, { name: 'InternalError', subject: tool === 'invalid-tool-name' ? undefined : tool, detail })
}

export function normalizeResolverRefusal(corr: GateCorrelation, tool: string, refusal: Refusal | undefined): { readonly ok: false; readonly refusal: Refusal } {
  const ctx: CorrelationContext = { correlationId: corr.correlationId, ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {}) }
  if (!refusal || typeof refusal.name !== 'string' || !isRefusalName(refusal.name)) {
    return refuse('InternalError', ctx, { subject: tool, field: 'invocation', detail: 'malformed principal refusal' })
  }
  const rawSubject = typeof refusal.subject === 'string' && refusal.subject.length > 0 ? redactDetail(refusal.subject, 128) : tool
  const subject = rawSubject.length > 0 ? rawSubject : tool
  const field = sanitizeFieldPointer(refusal.field)
  return refuse(refusal.name, ctx, {
    subject,
    ...(field !== undefined ? { field } : {}),
    ...(refusal.detail !== undefined ? { detail: refusal.detail } : {})
  })
}

export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
  const obj = value as unknown as object
  if (seen.has(obj)) return value
  seen.add(obj)
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item, seen)
    return Object.freeze(value) as T
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key], seen)
    return Object.freeze(value) as T
  }
  return value
}
