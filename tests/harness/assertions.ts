import {
  FORBIDDEN_LOG_KEYS,
  LOG_SCHEMA,
  limitValue,
  refusalMeta
} from '../../src/shared/emerald/canonical.js'
import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  canonicalRefusalName,
  closedObject,
  fail,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export interface AssertionCheck {
  readonly check: string
  readonly passed: boolean
  readonly field?: string
  readonly expected: string
  readonly actual: string
}

export interface AssertionResult {
  readonly passed: boolean
  readonly checks: AssertionCheck[]
}

const LOG_REQUIRED = new Set<string>(LOG_SCHEMA.required as readonly string[])
const LOG_OPTIONAL = new Set<string>(LOG_SCHEMA.optional as readonly string[])
const LOG_ALLOWED = new Set<string>([...LOG_REQUIRED, ...LOG_OPTIONAL])
const LOG_LEVELS = new Set<string>(LOG_SCHEMA.levels as readonly string[])

function result(checks: AssertionCheck[]): AssertionResult {
  return { passed: checks.every((c) => c.passed), checks }
}

function validateExpectationBase(operation: string, expectation: unknown, ctx: CorrelationContext): Outcome<Record<string, unknown>> {
  return closedObject(operation, expectation, [], [], ctx)
}

export function assertRefusal(candidate: unknown, expectation: unknown, context: HarnessContext): Outcome<AssertionResult> {
  const operation = 'assert-refusal'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const exp = closedObject(operation, expectation, ['name', 'subject', 'field', 'correlationId', 'mutationCheck'], ['name'], ctx)
    if (!exp.ok) return exp
    const e = exp.value
    const name = canonicalRefusalName(e.name, operation, ctx, '/name')
    if (!name.ok) return name
    for (const key of ['subject', 'field', 'correlationId'] as const) {
      if (e[key] !== undefined && (typeof e[key] !== 'string' || (e[key] as string).length === 0 || (e[key] as string).length > 256 || hasLoneSurrogate(e[key] as string))) {
        return fail(operation, 'InvalidArgument', ctx, { field: `/${key}`, detail: 'expected bounded string' })
      }
    }
    let mutationCheck: { beforeHash: string; afterHash: string } | undefined
    if (e.mutationCheck !== undefined) {
      const mc = closedObject(operation, e.mutationCheck, ['beforeHash', 'afterHash'], ['beforeHash', 'afterHash'], ctx, '/mutationCheck')
      if (!mc.ok) return mc
      if (typeof mc.value.beforeHash !== 'string' || typeof mc.value.afterHash !== 'string' || mc.value.beforeHash.length > 256 || mc.value.afterHash.length > 256) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/mutationCheck', detail: 'hashes must be bounded strings' })
      }
      mutationCheck = { beforeHash: mc.value.beforeHash, afterHash: mc.value.afterHash }
    }
    const checks: AssertionCheck[] = []
    if (!isPlainObject(candidate) || candidate.ok !== false || !isPlainObject(candidate.refusal)) {
      checks.push({ check: 'refusal.envelope', passed: false, field: 'refusal', expected: 'canonical refusal envelope', actual: 'missing or malformed refusal' })
      return ok(result(checks))
    }
    const ref = candidate.refusal as Record<string, unknown>
    checks.push({
      check: 'refusal.name',
      passed: ref.name === name.value,
      field: 'refusal/name',
      expected: name.value,
      actual: typeof ref.name === 'string' ? sanitizeMismatchValue(ref.name, 64) : '<missing>'
    })
    for (const key of ['subject', 'field', 'correlationId'] as const) {
      if (e[key] === undefined) continue
      checks.push({
        check: `refusal.${key}`,
        passed: ref[key] === e[key],
        field: `refusal/${key}`,
        expected: sanitizeMismatchValue(e[key], 128),
        actual: ref[key] === undefined ? '<missing>' : sanitizeMismatchValue(ref[key], 128)
      })
    }
    if (mutationCheck) {
      checks.push({
        check: 'mutation.unchanged',
        passed: mutationCheck.beforeHash === mutationCheck.afterHash,
        field: 'mutationCheck',
        expected: 'unchanged',
        actual: mutationCheck.beforeHash === mutationCheck.afterHash ? 'unchanged' : 'changed'
      })
    }
    return ok(result(checks))
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'refusal assertion failed' })
  }
}

function findForbiddenKey(value: unknown, forbidden: ReadonlySet<string>, visited = new Set<unknown>()): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  if (visited.has(value)) return undefined
  visited.add(value)
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findForbiddenKey(item, forbidden, visited)
      if (found) return found
    }
    visited.delete(value)
    return undefined
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (forbidden.has(key)) return key
    const found = findForbiddenKey(child, forbidden, visited)
    if (found) return found
  }
  visited.delete(value)
  return undefined
}

export function assertStructuredLog(source: unknown, expectation: unknown, context: HarnessContext): Outcome<AssertionResult> {
  const operation = 'assert-log'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const exp = closedObject(
      operation,
      expectation,
      ['subsystem', 'event', 'operation', 'refusal', 'level', 'correlationId', 'requestId', 'subject', 'field', 'forbidKeys', 'forbidMarkers', 'single'],
      ['subsystem', 'event', 'operation'],
      ctx
    )
    if (!exp.ok) return exp
    const e = exp.value
    for (const key of ['subsystem', 'event', 'operation', 'correlationId', 'requestId', 'subject', 'field'] as const) {
      if (e[key] !== undefined && (typeof e[key] !== 'string' || (e[key] as string).length === 0 || (e[key] as string).length > 256 || hasLoneSurrogate(e[key] as string))) {
        return fail(operation, 'InvalidArgument', ctx, { field: `/${key}`, detail: 'expected bounded string' })
      }
    }
    let refusalName: string | undefined
    if (e.refusal !== undefined) {
      const rn = canonicalRefusalName(e.refusal, operation, ctx, '/refusal')
      if (!rn.ok) return rn
      refusalName = rn.value
    }
    if (e.level !== undefined && (typeof e.level !== 'string' || !LOG_LEVELS.has(e.level))) {
      return fail(operation, 'ValueOutOfRange', ctx, { field: '/level', detail: 'unknown log level' })
    }
    if (e.single !== undefined && typeof e.single !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/single', detail: 'expected boolean' })
    const extraForbidden = new Set<string>()
    if (e.forbidKeys !== undefined) {
      if (!Array.isArray(e.forbidKeys) || e.forbidKeys.length > 100) return fail(operation, 'InvalidArgument', ctx, { field: '/forbidKeys', detail: 'expected bounded string array' })
      for (let i = 0; i < e.forbidKeys.length; i += 1) {
        const k = e.forbidKeys[i]
        if (typeof k !== 'string' || k.length === 0 || k.length > 128 || hasLoneSurrogate(k)) return fail(operation, 'InvalidArgument', ctx, { field: `/forbidKeys/${i}`, detail: 'invalid forbidden key' })
        extraForbidden.add(k)
      }
    }
    const markers: string[] = []
    if (e.forbidMarkers !== undefined) {
      if (!Array.isArray(e.forbidMarkers) || e.forbidMarkers.length > 100) return fail(operation, 'OversizeInput', ctx, { field: '/forbidMarkers', detail: 'expected bounded marker array' })
      for (let i = 0; i < e.forbidMarkers.length; i += 1) {
        const m = e.forbidMarkers[i]
        if (typeof m !== 'string' || m.length === 0 || m.length > 256 || hasLoneSurrogate(m)) return fail(operation, 'InvalidArgument', ctx, { field: `/forbidMarkers/${i}`, detail: 'invalid marker' })
        markers.push(m)
      }
    }
    let records: unknown[]
    if (Array.isArray(source)) {
      if (e.single === true && source.length !== 1) {
        return ok(result([{ check: 'log.single', passed: false, field: 'source', expected: '1 record', actual: String(source.length) }]))
      }
      if (e.single === true) records = source
      else records = source
    } else {
      records = [source]
    }
    if (records.length === 0) {
      return ok(result([{ check: 'log.present', passed: false, field: 'source', expected: 'at least one record', actual: 'none' }]))
    }
    const forbiddenKeys = new Set<string>([...FORBIDDEN_LOG_KEYS, ...extraForbidden])
    const allChecks: AssertionCheck[] = []
    for (let ri = 0; ri < records.length; ri += 1) {
      const suffix = records.length > 1 ? `[${ri}]` : ''
      const checks: AssertionCheck[] = []
      const record = records[ri]
      if (!isPlainObject(record)) {
        allChecks.push({ check: `log.record${suffix}`, passed: false, field: 'record', expected: 'plain object', actual: 'malformed record' })
        continue
      }
      for (const key of LOG_REQUIRED) {
        const value = record[key]
        checks.push({
          check: `log.required.${key}${suffix}`,
          passed: typeof value === 'string' && value.length > 0 && !hasLoneSurrogate(value),
          field: key,
          expected: 'non-empty string',
          actual: typeof value === 'string' ? sanitizeMismatchValue(value, 64) : '<missing>'
        })
      }
      for (const key of Object.keys(record)) {
        if (!LOG_ALLOWED.has(key)) {
          checks.push({ check: `log.schema.unknownKey${suffix}`, passed: false, field: key, expected: 'canonical log key', actual: 'unexpected key' })
        }
      }
      if (typeof record.level === 'string') {
        checks.push({ check: `log.level${suffix}`, passed: LOG_LEVELS.has(record.level), field: 'level', expected: 'canonical level', actual: LOG_LEVELS.has(record.level) ? record.level : 'unknown' })
      }
      if (typeof record.refusal === 'string') {
        const meta = refusalMeta(record.refusal)
        checks.push({
          check: `log.refusal.canonical${suffix}`,
          passed: Boolean(meta),
          field: 'refusal',
          expected: 'canonical refusal name',
          actual: meta ? record.refusal : 'noncanonical or unknown'
        })
        if (meta) {
          checks.push({
            check: `log.level.canonical${suffix}`,
            passed: record.level === meta.logLevel,
            field: 'level',
            expected: meta.logLevel,
            actual: typeof record.level === 'string' ? (LOG_LEVELS.has(record.level) ? record.level : 'unknown') : '<missing>'
          })
        }
      }
      if (e.level !== undefined) {
        checks.push({ check: `log.level.expected${suffix}`, passed: record.level === e.level, field: 'level', expected: String(e.level), actual: typeof record.level === 'string' ? record.level : '<missing>' })
      }
      for (const key of ['subsystem', 'event', 'operation', 'correlationId', 'requestId', 'subject', 'field'] as const) {
        if (e[key] === undefined) continue
        checks.push({
          check: `log.${key}${suffix}`,
          passed: record[key] === e[key],
          field: key,
          expected: sanitizeMismatchValue(e[key], 128),
          actual: record[key] === undefined ? '<missing>' : sanitizeMismatchValue(record[key], 128)
        })
      }
      if (refusalName !== undefined) {
        checks.push({
          check: `log.refusal${suffix}`,
          passed: record.refusal === refusalName,
          field: 'refusal',
          expected: refusalName,
          actual: typeof record.refusal === 'string' ? sanitizeMismatchValue(record.refusal, 64) : '<missing>'
        })
      }
      const detail = record.detail
      if (detail !== undefined) {
        checks.push({
          check: `log.detail.bound${suffix}`,
          passed: typeof detail === 'string' && Array.from(detail).length <= limitValue('MAX_LOG_DETAIL_CHARS'),
          field: 'detail',
          expected: `<= ${limitValue('MAX_LOG_DETAIL_CHARS')} chars`,
          actual: typeof detail === 'string' ? 'bounded' : 'malformed'
        })
        if (typeof detail === 'string' && /(?:\bat\s+\S+\s*\([^)]*:\d+:\d+\)|\bstack trace\b)/i.test(detail)) {
          checks.push({ check: `log.detail.noStack${suffix}`, passed: false, field: 'detail', expected: 'no stack trace', actual: 'stack-like text present' })
        }
        if (typeof detail === 'string' && /(?:^|[\s"'(])(?:\/(?:home|tmp|var|etc|Users|root)\/|[A-Za-z]:[\\/]|file:\/\/)/.test(detail)) {
          checks.push({ check: `log.detail.noRawPath${suffix}`, passed: false, field: 'detail', expected: 'no raw host path', actual: 'raw host path present' })
        }
      }
      const foundKey = findForbiddenKey(record, forbiddenKeys)
      checks.push({ check: `log.forbiddenKeys${suffix}`, passed: foundKey === undefined, field: 'record', expected: 'no forbidden keys', actual: foundKey === undefined ? 'none' : 'forbidden key present' })
      let serialized = ''
      try { serialized = JSON.stringify(record) ?? '' } catch { serialized = '' }
      for (let i = 0; i < markers.length; i += 1) {
        checks.push({
          check: `log.marker.absent.${i}${suffix}`,
          passed: !serialized.includes(markers[i]!),
          field: 'detail',
          expected: `marker#${i} absent`,
          actual: serialized.includes(markers[i]!) ? `marker#${i} present` : 'absent'
        })
      }
      allChecks.push(...checks)
    }
    return ok(result(allChecks))
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'log assertion failed' })
  }
}

export function assertRedaction(target: unknown, markers: unknown, context: HarnessContext): Outcome<AssertionResult> {
  const operation = 'assert-redaction'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    if (target === undefined) return fail(operation, 'MissingField', ctx, { field: '/target', detail: 'target required' })
    let rawMarkers: unknown
    if (Array.isArray(markers)) rawMarkers = markers
    else if (isPlainObject(markers)) {
      const closed = closedObject(operation, markers, ['markers'], ['markers'], ctx, '/markers')
      if (!closed.ok) return closed
      rawMarkers = closed.value.markers
    } else return fail(operation, 'InvalidArgument', ctx, { field: '/markers', detail: 'expected marker array' })
    if (!Array.isArray(rawMarkers)) return fail(operation, 'InvalidArgument', ctx, { field: '/markers', detail: 'expected marker array' })
    if (rawMarkers.length === 0) return fail(operation, 'InvalidArgument', ctx, { field: '/markers', detail: 'at least one marker required' })
    if (rawMarkers.length > 100) return fail(operation, 'OversizeInput', ctx, { field: '/markers', detail: 'too many markers' })
    const markerList: string[] = []
    for (let i = 0; i < rawMarkers.length; i += 1) {
      const m = rawMarkers[i]
      if (typeof m !== 'string' || m.length === 0 || m.length > 256 || hasLoneSurrogate(m)) {
        return fail(operation, 'InvalidArgument', ctx, { field: `/markers/${i}`, detail: 'invalid marker' })
      }
      markerList.push(m)
    }
    let serialized: string
    try {
      const clean = JSON.stringify(target, (_key, value) => typeof value === 'bigint' ? value.toString() : value)
      if (typeof clean !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/target', detail: 'target is not serializable' })
      if (Buffer.byteLength(clean, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) {
        return fail(operation, 'OversizeInput', ctx, { field: '/target', subject: 'MAX_TOOL_ARG_BYTES', detail: 'target exceeds MAX_TOOL_ARG_BYTES' })
      }
      serialized = clean
    } catch {
      return fail(operation, 'InvalidArgument', ctx, { field: '/target', detail: 'target is not serializable' })
    }
    const checks: AssertionCheck[] = []
    for (let i = 0; i < markerList.length; i += 1) {
      const present = serialized.includes(markerList[i]!)
      checks.push({
        check: `redaction.marker.${i}`,
        passed: !present,
        field: 'target',
        expected: `marker#${i} absent`,
        actual: present ? `marker#${i} present` : 'absent'
      })
    }
    const forbiddenKey = findForbiddenKey(target, FORBIDDEN_LOG_KEYS)
    checks.push({ check: 'redaction.forbiddenKeys', passed: forbiddenKey === undefined, field: 'target', expected: 'no forbidden keys', actual: forbiddenKey === undefined ? 'none' : 'forbidden key present' })
    const hostPathPattern = /(?:^|[\s"'(])(?:\/(?:home|tmp|var|etc|Users|root)\/|[A-Za-z]:[\\/]|file:\/\/)/
    checks.push({ check: 'redaction.rawHostPath', passed: !hostPathPattern.test(serialized), field: 'target', expected: 'no raw host path', actual: hostPathPattern.test(serialized) ? 'raw host path present' : 'absent' })
    const stackPattern = /(?:\bat\s+\S+\s*\([^)]*:\d+:\d+\)|\bstack trace\b)/i
    checks.push({ check: 'redaction.stackTrace', passed: !stackPattern.test(serialized), field: 'target', expected: 'no stack trace', actual: stackPattern.test(serialized) ? 'stack-like text present' : 'absent' })
    return ok(result(checks))
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'redaction assertion failed' })
  }
}

void validateExpectationBase
