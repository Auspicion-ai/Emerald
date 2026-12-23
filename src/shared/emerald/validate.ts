import { limitValue, ID_PATTERNS } from './canonical.js'
import {
  canonicalJsonStringify as canonicalJsonStringifyImpl,
  parseStructuredValue as parseStructuredValueImpl
} from './canonical-json.js'
import { refuse, type CorrelationContext, type IdKind, type Outcome } from './result.js'

export type FieldSpec =
  | { type: 'string' | 'boolean' | 'number'; required?: boolean; min?: number; max?: number; pattern?: RegExp; enum?: readonly string[] }
  | { type: 'object'; required?: boolean; fields: ClosedSchema }
  | { type: 'array'; required?: boolean; items: FieldSpec; minItems?: number; maxItems?: number }
  | { type: 'union'; required?: boolean; discriminator: string; variants: Record<string, ClosedSchema> }

export type ClosedSchema = Record<string, FieldSpec>

function hasLoneSurrogate(value: string): boolean {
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

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateField(
  spec: FieldSpec,
  value: unknown,
  field: string,
  ctx: CorrelationContext
): Outcome<unknown> {
  if (spec.type === 'string') {
    if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field, detail: 'expected string' })
    if (hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field, detail: 'string contains lone surrogate' })
    if (Array.from(value).length < (spec.min ?? 0)) return refuse('ValueOutOfRange', ctx, { field, detail: 'string too short' })
    if (spec.max !== undefined && Array.from(value).length > spec.max) {
      return refuse('OversizeInput', ctx, { field, detail: 'string exceeds bound' })
    }
    if (spec.enum && !spec.enum.includes(value)) {
      return refuse('ValueOutOfRange', ctx, { field, detail: 'value not in enum' })
    }
    if (spec.pattern && !spec.pattern.test(value)) {
      return refuse('InvalidArgument', ctx, { field, detail: 'string does not match pattern' })
    }
    return { ok: true, value }
  }
  if (spec.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return refuse('InvalidArgument', ctx, { field, detail: 'expected finite number' })
    }
    if (!Number.isInteger(value)) return refuse('InvalidArgument', ctx, { field, detail: 'expected integer' })
    if (spec.min !== undefined && value < spec.min) return refuse('ValueOutOfRange', ctx, { field, detail: 'number below minimum' })
    if (spec.max !== undefined && value > spec.max) return refuse('ValueOutOfRange', ctx, { field, detail: 'number above maximum' })
    return { ok: true, value }
  }
  if (spec.type === 'boolean') {
    if (typeof value !== 'boolean') return refuse('InvalidArgument', ctx, { field, detail: 'expected boolean' })
    return { ok: true, value }
  }
  if (spec.type === 'object') {
    return validateClosedObject(spec.fields, value, ctx, field)
  }
  if (spec.type === 'array') {
    if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field, detail: 'expected array' })
    if (spec.minItems !== undefined && value.length < spec.minItems) {
      return refuse('ValueOutOfRange', ctx, { field, detail: 'array below minimum items' })
    }
    if (spec.maxItems !== undefined && value.length > spec.maxItems) {
      return refuse('OversizeInput', ctx, { field, detail: 'array exceeds maximum items' })
    }
    const out: unknown[] = []
    for (let i = 0; i < value.length; i += 1) {
      const item = validateField(spec.items, value[i], `${field}/${i}`, ctx)
      if (!item.ok) return item
      out.push(item.value)
    }
    return { ok: true, value: out }
  }
  // union
  const union = spec as Extract<FieldSpec, { type: 'union' }>
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field, detail: 'expected object' })
  const disc = value[union.discriminator]
  if (typeof disc !== 'string' || !Object.prototype.hasOwnProperty.call(union.variants, disc)) {
    return refuse('ValueOutOfRange', ctx, { field: `${field}/${union.discriminator}`, detail: 'unknown union variant' })
  }
  return validateClosedObject(union.variants[disc]!, value, ctx, field)
}

export function validateClosedObject<T>(
  schema: ClosedSchema,
  input: unknown,
  ctx: CorrelationContext,
  prefix = ''
): Outcome<T> {
  if (!isPlainObject(input)) {
    return refuse('InvalidArgument', ctx, { field: prefix || '/', detail: 'expected plain object' })
  }
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      return refuse('UnknownField', ctx, { field: `${prefix}/${key}`, detail: 'unrecognized key' })
    }
  }
  const out: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(schema)) {
    const has = Object.prototype.hasOwnProperty.call(input, key)
    const field = `${prefix}/${key}`
    if (!has) {
      if (spec.required) return refuse('MissingField', ctx, { field, detail: 'required field missing' })
      continue
    }
    const value = input[key]
    if (value === undefined) {
      if (spec.required) return refuse('MissingField', ctx, { field, detail: 'required field missing' })
      continue
    }
    const validated = validateField(spec, value, field, ctx)
    if (!validated.ok) return validated
    out[key] = validated.value
  }
  return { ok: true, value: out as T }
}

export function validateId(
  kind: IdKind | 'symbol' | 'node',
  value: unknown,
  ctx: CorrelationContext
): Outcome<string> {
  if (typeof value !== 'string') {
    return refuse('InvalidArgument', ctx, { field: kind, detail: 'identifier must be a string' })
  }
  if (hasLoneSurrogate(value)) {
    return refuse('InvalidArgument', ctx, { field: kind, detail: 'identifier contains lone surrogate' })
  }
  const max = kind === 'correlation' || kind === 'request'
    ? limitValue('MAX_CORRELATION_ID_CHARS')
    : 128
  if (value.length === 0 || value.length > max) {
    return refuse('InvalidArgument', ctx, { field: kind, detail: 'identifier length out of range' })
  }
  const pattern = (ID_PATTERNS as Record<string, string>)[kind] ??
    (kind === 'document' ? '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' : undefined)
  if (!pattern || !new RegExp(pattern).test(value)) {
    return refuse('InvalidArgument', ctx, { field: kind, detail: 'identifier format invalid' })
  }
  return { ok: true, value }
}

export function validateProjectPath(value: unknown, ctx: CorrelationContext): Outcome<string> {
  if (typeof value !== 'string') {
    return refuse('InvalidArgument', ctx, { field: 'path', detail: 'path must be a string' })
  }
  if (value.length === 0) return refuse('PathInvalid', ctx, { field: 'path', detail: 'empty path' })
  if (hasLoneSurrogate(value)) return refuse('PathInvalid', ctx, { field: 'path', detail: 'path contains lone surrogate' })
  if (Array.from(value).length > limitValue('MAX_PATH_CHARS')) {
    return refuse('PathInvalid', ctx, { field: 'path', detail: 'path exceeds MAX_PATH_CHARS' })
  }
  if (value.includes('\0') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    return refuse('PathInvalid', ctx, { field: 'path', detail: 'path must be relative POSIX' })
  }
  const segments = value.split('/')
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..' || /\s$/.test(seg)) {
      return refuse('PathInvalid', ctx, { field: 'path', detail: 'invalid path segment' })
    }
    for (let i = 0; i < seg.length; i += 1) {
      const code = seg.charCodeAt(i)
      if (code < 0x20 || code === 0x7f) {
        return refuse('PathInvalid', ctx, { field: 'path', detail: 'control character in path' })
      }
    }
  }
  return { ok: true, value }
}

export function parseStructuredValue(value: string, ctx: CorrelationContext): Outcome<unknown> {
  return parseStructuredValueImpl(value, ctx)
}

export function canonicalJsonStringify(value: unknown, ctx: CorrelationContext): Outcome<string> {
  return canonicalJsonStringifyImpl(value, ctx)
}

export function rejectTransportKeys(
  input: unknown,
  ctx: CorrelationContext
): Outcome<true> {
  if (!isPlainObject(input)) return { ok: true, value: true }
  const reserved = new Set([
    'principal', 'correlationId', 'requestId', 'actor', 'origin', 'actingAgent',
    'authority', 'action', 'role', 'roles', 'caller', 'authorship', 'review',
    'reviewRequired', 'transport', 'kind', 'sessionId', 'token', 'cookie',
    'capability', 'secret', 'aiTier', 'minAiTier'
  ])
  for (const key of Object.keys(input)) {
    if (reserved.has(key)) {
      return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'transport/authority key not allowed in business args' })
    }
  }
  return { ok: true, value: true }
}

const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/

export function validateIsoUtc(value: unknown, ctx: CorrelationContext, field = 'timestamp'): Outcome<string> {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
    return refuse('InvalidArgument', ctx, { field, detail: 'invalid ISO-8601 UTC timestamp' })
  }
  if (hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field, detail: 'lone surrogate' })
  const m = ISO_UTC_RE.exec(value)
  if (!m) return refuse('InvalidArgument', ctx, { field, detail: 'timestamp must be ISO-8601 UTC Z form' })
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  const ms = Number((m[7] ?? '0').padEnd(3, '0'))
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return refuse('InvalidArgument', ctx, { field, detail: 'invalid calendar timestamp' })
  }
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second ||
    date.getUTCMilliseconds() !== ms
  ) {
    return refuse('InvalidArgument', ctx, { field, detail: 'invalid calendar timestamp' })
  }
  return { ok: true, value }
}

export interface SaveFileInputShape {
  readonly correlationId: string
  readonly projectId: string
  readonly path: string
  readonly baseRevision: number
  readonly operations: readonly unknown[]
}

export function validateSaveFileInput(value: unknown, ctx: CorrelationContext): Outcome<SaveFileInputShape> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected SaveFileInput object' })
  const allowed = new Set(['correlationId', 'projectId', 'path', 'baseRevision', 'operations'])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}`, detail: 'unrecognized key' })
  }
  for (const k of ['correlationId', 'projectId', 'path', 'baseRevision', 'operations'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, k) || value[k] === undefined) {
      return refuse('MissingField', ctx, { field: `/${k}`, detail: 'required field missing' })
    }
  }
  const correlationId = validateId('correlation', value.correlationId, ctx)
  if (!correlationId.ok) return refuse(correlationId.refusal.name, ctx, { field: '/correlationId', detail: correlationId.refusal.detail ?? 'invalid correlationId' })
  const projectId = validateId('project', value.projectId, ctx)
  if (!projectId.ok) return refuse(projectId.refusal.name, ctx, { field: '/projectId', detail: projectId.refusal.detail ?? 'invalid projectId' })
  const path = validateProjectPath(value.path, ctx)
  if (!path.ok) return refuse(path.refusal.name, ctx, { field: '/path', detail: path.refusal.detail ?? 'invalid path' })
  if (typeof value.baseRevision !== 'number' || !Number.isInteger(value.baseRevision) || value.baseRevision < 0) {
    return refuse('InvalidArgument', ctx, { field: '/baseRevision', detail: 'baseRevision must be a non-negative integer' })
  }
  if (!Array.isArray(value.operations) || value.operations.length === 0) {
    return refuse('InvalidArgument', ctx, { field: '/operations', detail: 'operations must be a non-empty array' })
  }
  if (value.operations.length > limitValue('MAX_CASCADE_EDITS')) {
    return refuse('OversizeInput', ctx, { field: '/operations', detail: 'operations exceeds MAX_CASCADE_EDITS' })
  }
  const opAllowed = new Set(['path', 'documentId', 'baseRevision', 'graph', 'title', 'tags'])
  const operations: unknown[] = []
  for (let i = 0; i < value.operations.length; i += 1) {
    const op = value.operations[i]
    if (!isPlainObject(op)) return refuse('InvalidArgument', ctx, { field: `/operations/${i}` })
    for (const k of Object.keys(op)) {
      if (!opAllowed.has(k)) return refuse('UnknownField', ctx, { field: `/operations/${i}/${k}` })
    }
    if (!Object.prototype.hasOwnProperty.call(op, 'baseRevision')) {
      return refuse('MissingField', ctx, { field: `/operations/${i}/baseRevision` })
    }
    if (typeof op.baseRevision !== 'number' || !Number.isInteger(op.baseRevision) || op.baseRevision < 0) {
      return refuse('InvalidArgument', ctx, { field: `/operations/${i}/baseRevision` })
    }
    operations.push({ ...op })
  }
  const canonical = canonicalJsonStringifyImpl(value, ctx)
  if (!canonical.ok) return canonical
  if (Buffer.byteLength(canonical.value, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) {
    return refuse('OversizeInput', ctx, { field: '/', detail: 'SaveFileInput exceeds MAX_TOOL_ARG_BYTES' })
  }
  return {
    ok: true,
    value: {
      correlationId: correlationId.value,
      projectId: projectId.value,
      path: path.value,
      baseRevision: value.baseRevision,
      operations
    }
  }
}
