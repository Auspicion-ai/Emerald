import { createHash } from 'node:crypto'
import {
  FAULTS,
  ID_PATTERNS,
  REFUSAL_NAMES,
  limitValue,
  isRefusalName
} from '../../src/shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../src/shared/emerald/canonical-json.js'
import { emitRefusal, type LogSink } from '../../src/shared/emerald/log.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject, validateId, validateIsoUtc } from '../../src/shared/emerald/validate.js'

export interface HarnessContext {
  readonly correlationId: string
  readonly requestId?: string
}

export const HARNESS_SUBSYSTEM = 'oracle-harness' as const
export const FIXED_CLOCK_AT = '2026-01-01T00:00:00.000Z'
export const FIXED_CORRELATION_ID = 'corr-harness-0001'
export const FIXED_REQUEST_ID = 'req-harness-0001'

let harnessLogSink: LogSink | undefined
export function setHarnessLogSink(sink: LogSink | undefined): void { harnessLogSink = sink }
export function getHarnessLogSink(): LogSink | undefined { return harnessLogSink }

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

export function deepFreeze<T>(value: T): T {
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return
    Object.freeze(v)
    if (Array.isArray(v)) for (const item of v) walk(item)
    else for (const key of Object.keys(v as Record<string, unknown>)) walk((v as Record<string, unknown>)[key])
  }
  walk(value)
  return value
}

export function deepCloneFreeze<T>(value: T): T {
  const clone = JSON.parse(JSON.stringify(value)) as T
  return deepFreeze(clone)
}

export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

export function sanitizeKey(key: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(key) ? key : '<redacted-key>'
}

export function logRefusal(operation: string, refusal: { readonly name: string; readonly correlationId: string; readonly subject?: string; readonly field?: string; readonly detail?: string }, clockAt: string = FIXED_CLOCK_AT): void {
  if (!harnessLogSink) return
  try {
    const clean = {
      ...refusal,
      name: isRefusalName(refusal.name) ? refusal.name : 'InternalError',
      correlationId: refusal.correlationId,
      at: clockAt
    }
    emitRefusal(harnessLogSink, HARNESS_SUBSYSTEM, operation, operation, clean as never, { now: () => clockAt })
  } catch { /* logging must never throw */ }
}

export function fail<T>(
  operation: string,
  name: Parameters<typeof refuse>[0],
  ctx: CorrelationContext,
  spec: { subject?: string; field?: string; detail?: string } = {}
): Outcome<T> {
  const out = refuse(name, ctx, spec)
  logRefusal(operation, out.refusal)
  return out as Outcome<T>
}

export function validateHarnessContext(operation: string, input: unknown): Outcome<HarnessContext & CorrelationContext> {
  const baseCtx: CorrelationContext = { correlationId: 'unknown' }
  if (!isPlainObject(input)) return fail(operation, 'InvalidArgument', baseCtx, { field: '/context', detail: 'expected HarnessContext object' })
  for (const key of Object.keys(input)) {
    if (key !== 'correlationId' && key !== 'requestId') {
      return fail(operation, 'UnknownField', { correlationId: typeof input.correlationId === 'string' ? input.correlationId : 'unknown' }, { field: `/${sanitizeKey(key)}`, detail: 'HarnessContext carries only correlationId/requestId' })
    }
  }
  if (!Object.prototype.hasOwnProperty.call(input, 'correlationId') || input.correlationId === undefined) {
    return fail(operation, 'MissingField', baseCtx, { field: '/correlationId', detail: 'required field missing' })
  }
  if (typeof input.correlationId !== 'string' || input.correlationId.length === 0 || input.correlationId.length > limitValue('MAX_CORRELATION_ID_CHARS') || hasLoneSurrogate(input.correlationId)) {
    return fail(operation, 'InvalidArgument', baseCtx, { field: '/correlationId', detail: 'invalid correlationId' })
  }
  if (!new RegExp(ID_PATTERNS.correlation).test(input.correlationId)) {
    return fail(operation, 'InvalidArgument', { correlationId: input.correlationId }, { field: '/correlationId', detail: 'correlationId does not match canonical pattern' })
  }
  if (input.requestId !== undefined) {
    if (typeof input.requestId !== 'string' || input.requestId.length === 0 || input.requestId.length > limitValue('MAX_CORRELATION_ID_CHARS') || hasLoneSurrogate(input.requestId)) {
      return fail(operation, 'InvalidArgument', { correlationId: input.correlationId }, { field: '/requestId', detail: 'invalid requestId' })
    }
    if (!new RegExp(ID_PATTERNS.request).test(input.requestId)) {
      return fail(operation, 'InvalidArgument', { correlationId: input.correlationId }, { field: '/requestId', detail: 'requestId does not match canonical pattern' })
    }
  }
  return ok({
    correlationId: input.correlationId,
    ...(typeof input.requestId === 'string' ? { requestId: input.requestId } : {})
  })
}

export function closedObject(
  operation: string,
  input: unknown,
  allowed: readonly string[],
  required: readonly string[],
  ctx: CorrelationContext,
  prefix = ''
): Outcome<Record<string, unknown>> {
  if (!isPlainObject(input)) return fail(operation, 'InvalidArgument', ctx, { field: prefix || '/', detail: 'expected plain object' })
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(input)) {
    if (!allowedSet.has(key)) return fail(operation, 'UnknownField', ctx, { field: `${prefix}/${sanitizeKey(key)}`, detail: 'unrecognized key' })
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(input, key) || input[key] === undefined) {
      return fail(operation, 'MissingField', ctx, { field: `${prefix}/${key}`, detail: 'required field missing' })
    }
  }
  return ok(input)
}

export function checkPayloadBound(operation: string, value: unknown, ctx: CorrelationContext, field = '/', limitKey = 'MAX_GRAPH_PAYLOAD_BYTES'): Outcome<string> {
  let canonical: string
  try {
    canonical = canonicalJsonString(value)
    parseJsonStrict(canonical, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: field })
  } catch (err) {
    if (err instanceof Error && /depth/i.test(err.message)) return fail(operation, 'OversizeInput', ctx, { field, detail: `limit ${'MAX_BLOCK_DEPTH'} exceeded` })
    return fail(operation, 'InvalidArgument', ctx, { field, detail: 'input must be canonical JSON' })
  }
  if (Buffer.byteLength(canonical, 'utf8') > limitValue(limitKey)) {
    return fail(operation, 'OversizeInput', ctx, { field, subject: limitKey, detail: `limit ${limitKey} exceeded` })
  }
  return ok(canonical)
}

export function canonicalRefusalName(value: unknown, operation: string, ctx: CorrelationContext, field: string): Outcome<string> {
  if (typeof value !== 'string' || value.length === 0) return fail(operation, 'InvalidArgument', ctx, { field, detail: 'refusal name must be a string' })
  if (!isRefusalName(value)) return fail(operation, 'SchemaMismatch', ctx, { field, detail: 'noncanonical refusal name' })
  return ok(value)
}

export function isCanonicalFaultId(value: unknown): value is string {
  return typeof value === 'string' && (FAULTS.faults as readonly { id: string }[]).some((f) => f.id === value)
}

export function validateTimestamp(value: unknown, ctx: CorrelationContext, field = 'at'): Outcome<string> {
  return validateIsoUtc(value, ctx, field)
}

export function validateCanonicalPath(value: unknown, ctx: CorrelationContext, field = 'path'): Outcome<string> {
  if (typeof value !== 'string') return fail('fixture-load', 'InvalidArgument', ctx, { field, detail: 'path must be a string' })
  if (value.length === 0) return fail('fixture-load', 'PathInvalid', ctx, { field, detail: 'empty path' })
  if (hasLoneSurrogate(value)) return fail('fixture-load', 'PathInvalid', ctx, { field, detail: 'path contains lone surrogate' })
  if (Array.from(value).length > limitValue('MAX_PATH_CHARS')) return fail('fixture-load', 'PathInvalid', ctx, { field: `${field}`, detail: 'path exceeds MAX_PATH_CHARS' })
  if (value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    return fail('fixture-load', 'PathInvalid', ctx, { field, detail: 'path must be relative POSIX' })
  }
  for (const seg of value.split('/')) {
    if (seg.length === 0 || seg === '.' || seg === '..' || /\s$/.test(seg)) {
      return fail('fixture-load', 'PathInvalid', ctx, { field, detail: 'invalid path segment' })
    }
    for (let i = 0; i < seg.length; i += 1) {
      const code = seg.charCodeAt(i)
      if (code < 0x20 || code === 0x7f) return fail('fixture-load', 'PathInvalid', ctx, { field, detail: 'control character in path' })
    }
  }
  return ok(value)
}

export function validateCanonicalStringArray(value: unknown, ctx: CorrelationContext, field: string, maxItems = limitValue('MAX_PROJECT_FILES'), maxChars = 256): Outcome<string[]> {
  if (!Array.isArray(value)) return fail('input', 'InvalidArgument', ctx, { field, detail: 'expected array' })
  if (value.length > maxItems) return fail('input', 'OversizeInput', ctx, { field, detail: 'array exceeds bound' })
  const out: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i]
    if (typeof item !== 'string' || item.length === 0 || item.length > maxChars || hasLoneSurrogate(item)) {
      return fail('input', 'InvalidArgument', ctx, { field: `${field}/${i}`, detail: 'invalid string item' })
    }
    out.push(item)
  }
  return ok(out)
}

export function validateIdValue(kind: 'document' | 'correlation' | 'request' | 'review' | 'preview' | 'project', value: unknown, ctx: CorrelationContext): Outcome<string> {
  if (typeof value !== 'string' || value.length === 0 || hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field: kind })
  if (kind === 'review') {
    if (!/^rev-[a-f0-9]{16,64}$/.test(value)) return refuse('InvalidArgument', ctx, { field: kind })
    return ok(value)
  }
  return validateId(kind as never, value, ctx)
}

export function refusalNameOf(outcome: unknown): string | undefined {
  if (!isPlainObject(outcome) || outcome.ok !== false || !isPlainObject(outcome.refusal)) return undefined
  return typeof outcome.refusal.name === 'string' ? outcome.refusal.name : undefined
}

export function sanitizeMismatchValue(value: unknown, max = 160): string {
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = '<unserializable>'
  }
  if (typeof text !== 'string') text = String(text)
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
  text = text.replace(/(?:file:\/\/|\/|~\/|[A-Za-z]:[\\/]|\\\\)[^\n\r"'}\]\),;]*/g, '<redacted-path>')
  text = text.replace(/(?:token|secret|password|cookie|capability|authorization|stack)\s*[:=]\s*\S+/gi, '<redacted>')
  return Array.from(text).slice(0, max).join('')
}

export { REFUSAL_NAMES, canonicalJsonString, parseJsonStrict, isRefusalName }
