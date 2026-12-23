import {
  FORBIDDEN_LOG_KEYS,
  LOG_SCHEMA,
  isRefusalName,
  isSubsystemName,
  limitValue,
  refusalMeta,
  type RefusalName,
  type SubsystemName
} from './canonical.js'
import type { CorrelationContext, Refusal, ClockPort } from './result.js'

export interface LogRecord {
  level: 'debug' | 'info' | 'warn' | 'error'
  subsystem: SubsystemName
  event: string
  operation: string
  correlationId: string
  at: string
  requestId?: string
  refusal?: RefusalName
  actor?: string
  subject?: string
  field?: string
  detail?: string
}

export interface LogSink {
  write(record: LogRecord): void
}

const REQUIRED_KEYS = new Set<string>(LOG_SCHEMA.required as readonly string[])
const OPTIONAL_KEYS = new Set<string>(LOG_SCHEMA.optional as readonly string[])
const ALLOWED_KEYS = new Set<string>([...REQUIRED_KEYS, ...OPTIONAL_KEYS])
const ALLOWED_LEVELS = new Set<string>(LOG_SCHEMA.levels as readonly string[])
const EPOCH = '1970-01-01T00:00:00.000Z'

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function truncateCodePoints(value: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  const points = Array.from(value)
  if (points.length <= maxChars) return value
  return points.slice(0, maxChars).join('')
}

function redactString(input: string): string {
  let text = input
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
  text = text.replace(/\b(?:Authorization|Proxy-Authorization)\s*[:=]\s*(?:Bearer|Basic|Digest)?\s*[^\r\n,;}"']+/gi, '<redacted>')
  // Cookie pairs may contain semicolons; mask the whole value up to a line/quote/brace boundary.
  text = text.replace(/((?:"?(?:cookie)"?\s*[:=]\s*)"?)[^\r\n}"']+/gi, '$1<redacted>')
  // Key/value shapes including JSON-quoted keys and multi-word secret values.
  text = text.replace(
    /("?(?:token|secret|password|passphrase|capability|authorization)"?\s*[:=]\s*)("?)([^\r\n"',;}]+)/gi,
    '$1$2<redacted>'
  )
  text = text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<redacted>')
  // Absolute paths (POSIX, home/tmp, file URL, Windows drive, UNC), including spaces.
  text = text.replace(/(?:file:\/\/|\/|~\/|[A-Za-z]:[\\/]|\\\\)[^\n\r"'}\]\),;]*/g, '<redacted-path>')
  return text
}

function sanitizeValue(value: unknown, seen: Set<unknown>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactString(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (typeof value === 'bigint') return '<redacted>'
  if (typeof value === 'function' || typeof value === 'symbol') return '<redacted>'
  if (Array.isArray(value)) {
    if (seen.has(value)) return '<redacted>'
    seen.add(value)
    const out = value.map((v) => sanitizeValue(v, seen))
    seen.delete(value)
    return out
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '<redacted>'
    seen.add(value)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_LOG_KEYS.has(k)) continue
      if (/^(?:authorization|token|secret|cookie|capability|password|passphrase)$/i.test(k)) continue
      out[k] = sanitizeValue(v, seen)
    }
    seen.delete(value)
    return out
  }
  return '<redacted>'
}

export function redactDetail(value: unknown, maxChars: number): string {
  try {
    let text: string
    if (typeof value === 'string') text = redactString(value)
    else if (value === undefined || value === null) return ''
    else {
      const clean = sanitizeValue(value, new Set())
      text = JSON.stringify(clean)
      if (typeof text !== 'string') return ''
      text = redactString(text)
    }
    const bound = Math.max(0, Math.min(maxChars, limitValue('MAX_LOG_DETAIL_CHARS')))
    return truncateCodePoints(text, bound)
  } catch {
    return ''
  }
}

function safeStringField(value: unknown, maxChars: number, allowEmpty = false, preservePointer = false): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!allowEmpty && value.length === 0) return undefined
  if (hasLoneSurrogate(value)) return undefined
  const base = preservePointer
    ? value.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
    : redactString(value)
  return truncateCodePoints(base, maxChars)
}

function fallbackRecord(record: Partial<LogRecord>): LogRecord {
  const correlation = safeStringField(record?.correlationId, limitValue('MAX_CORRELATION_ID_CHARS')) || 'unknown'
  const at = safeStringField(record?.at, 64) || EPOCH
  const subsystem = isSubsystemName(record?.subsystem) ? record!.subsystem! : 'shared-contracts'
  return {
    level: 'warn',
    subsystem,
    event: 'log.invalid',
    operation: 'log',
    refusal: 'InternalError',
    correlationId: correlation,
    at,
    detail: 'malformed log record replaced'
  }
}

export function redactRecord(record: Partial<LogRecord>): LogRecord {
  if (record === null || typeof record !== 'object') return fallbackRecord({})
  const raw = record as Record<string, unknown>
  for (const key of REQUIRED_KEYS) {
    const value = raw[key]
    if (typeof value !== 'string' || value.length === 0 || hasLoneSurrogate(value)) {
      return fallbackRecord(record)
    }
  }
  if (!ALLOWED_LEVELS.has(raw.level as string)) return fallbackRecord(record)
  if (!isSubsystemName(raw.subsystem)) return fallbackRecord(record)
  if (raw.refusal !== undefined && !isRefusalName(raw.refusal)) return fallbackRecord(record)
  const out: LogRecord = {
    level: raw.level as LogRecord['level'],
    subsystem: raw.subsystem as SubsystemName,
    event: safeStringField(raw.event, 128) || 'log.unknown',
    operation: safeStringField(raw.operation, 128) || 'log',
    correlationId: safeStringField(raw.correlationId, limitValue('MAX_CORRELATION_ID_CHARS')) || 'unknown',
    at: safeStringField(raw.at, 64) || EPOCH
  }
  for (const key of OPTIONAL_KEYS) {
    if (key === 'detail') continue
    const value = raw[key]
    if (value === undefined) continue
    if (key === 'refusal') {
      if (isRefusalName(value)) out.refusal = value
      continue
    }
    const bound = key === 'subject' || key === 'field' ? 256 : (key === 'correlationId' || key === 'requestId' ? limitValue('MAX_CORRELATION_ID_CHARS') : 128)
    const clean = safeStringField(value, bound, false, key === 'field')
    if (clean !== undefined) (out as unknown as Record<string, unknown>)[key] = clean
  }
  if (raw.detail !== undefined) {
    const detail = redactDetail(raw.detail, limitValue('MAX_LOG_DETAIL_CHARS'))
    if (detail.length > 0) out.detail = detail
  }
  return out
}

function safeClockNow(clock: ClockPort | undefined): string {
  try {
    const raw = clock && typeof clock.now === 'function' ? clock.now() : ''
    if (typeof raw === 'string' && raw.length > 0 && raw.length <= 64 && !hasLoneSurrogate(raw)) return raw
  } catch {
    // fall through to deterministic epoch
  }
  return EPOCH
}

function safeWrite(sink: LogSink, record: LogRecord): void {
  try {
    if (!sink || typeof sink.write !== 'function') return
    sink.write(redactRecord(record))
  } catch {
    // sink failures are contained; no throw escapes logging
  }
}

export function emitRefusal(
  sink: LogSink,
  subsystem: SubsystemName,
  event: string,
  operation: string,
  refusal: Refusal,
  clock: ClockPort,
  extra?: { requestId?: string; actor?: string; subject?: string; field?: string }
): void {
  try {
    const name: RefusalName = refusal && isRefusalName(refusal.name) ? refusal.name : 'InternalError'
    const meta = refusalMeta(name)
    const correlationId = safeStringField(refusal?.correlationId, limitValue('MAX_CORRELATION_ID_CHARS')) || 'unknown'
    const record: LogRecord = {
      level: meta?.logLevel ?? 'warn',
      subsystem: isSubsystemName(subsystem) ? subsystem : 'shared-contracts',
      event: typeof event === 'string' && event.length > 0 ? event : 'refusal',
      operation: typeof operation === 'string' && operation.length > 0 ? operation : 'unknown',
      refusal: name,
      correlationId,
      at: safeClockNow(clock)
    }
    const requestId = extra?.requestId ?? undefined
    if (typeof requestId === 'string' && requestId.length > 0) record.requestId = requestId
    const actor = extra?.actor ?? undefined
    if (typeof actor === 'string' && actor.length > 0) record.actor = actor
    const subject = extra?.subject ?? refusal?.subject
    if (subject !== undefined) record.subject = subject
    const field = extra?.field ?? refusal?.field
    if (field !== undefined) record.field = field
    if (refusal?.detail !== undefined) record.detail = redactDetail(refusal.detail, limitValue('MAX_LOG_DETAIL_CHARS'))
    safeWrite(sink, record)
  } catch {
    // logging must never throw
  }
}

export function emitInfo(
  sink: LogSink,
  subsystem: SubsystemName,
  event: string,
  operation: string,
  ctx: CorrelationContext,
  clock: ClockPort,
  extra?: { subject?: string; detail?: string; requestId?: string; actor?: string }
): void {
  try {
    const record: LogRecord = {
      level: 'info',
      subsystem: isSubsystemName(subsystem) ? subsystem : 'shared-contracts',
      event: typeof event === 'string' && event.length > 0 ? event : 'info',
      operation: typeof operation === 'string' && operation.length > 0 ? operation : 'unknown',
      correlationId: typeof ctx?.correlationId === 'string' ? ctx.correlationId : 'unknown',
      at: safeClockNow(clock)
    }
    const requestId = extra?.requestId ?? ctx?.requestId
    if (typeof requestId === 'string' && requestId.length > 0) record.requestId = requestId
    const actor = extra?.actor ?? ctx?.actor
    if (typeof actor === 'string' && actor.length > 0) record.actor = actor
    if (extra?.subject !== undefined) record.subject = extra.subject
    if (extra?.detail !== undefined) record.detail = redactDetail(extra.detail, limitValue('MAX_LOG_DETAIL_CHARS'))
    safeWrite(sink, record)
  } catch {
    // logging must never throw
  }
}
