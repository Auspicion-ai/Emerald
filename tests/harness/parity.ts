import { ID_PATTERNS, TOOL_BY_NAME, limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  canonicalRefusalName,
  checkPayloadBound,
  closedObject,
  fail,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export type ParityClass = 'P0' | 'P1' | 'P2' | 'P3'
export interface ParityTrace {
  readonly actor: string
  readonly transport: 'ui' | 'mcp'
  readonly tool: string
  readonly normalizedArgs: string
  readonly handlerTrace: readonly string[]
  readonly outcome: 'ok' | 'refusal'
  readonly refusal?: string
  readonly resultDigest?: string
  readonly revision?: number
  readonly correlationId: string
}
export interface ParityRecord {
  readonly parityClass: ParityClass
  readonly equal: boolean
  readonly ui: ParityTrace
  readonly mcp: ParityTrace
  readonly differences: readonly { readonly field: string; readonly ui: string; readonly mcp: string }[]
  readonly correlationId: string
}

const PARITY_CLASSES = new Set(['P0', 'P1', 'P2', 'P3'])
const FORBIDDEN_KEYS = new Set(['authorization', 'bearer', 'token', 'cookie', 'secret', 'capability', 'password', 'passphrase', 'stack', 'stackTrace', 'sourceText', 'requestBody', 'hostPath'])
const SECRET_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+|"?\b(?:token|secret|password|cookie|capability|authorization)\b"?\s*[:=]|\bFAKE_[A-Z0-9_]*(?:TOKEN|SECRET|COOKIE|BEARER|CAPABILITY|MARKER)[A-Z0-9_]*\b/i

function validateTrace(operation: string, input: unknown, side: 'ui' | 'mcp', ctx: CorrelationContext): Outcome<ParityTrace> {
  if (!isPlainObject(input)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'trace must be an object' })
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) return fail(operation, 'UnknownField', ctx, { field: `/${side}/${key}`, detail: 'forbidden trace key' })
  }
  const closed = closedObject(operation, input, ['actor', 'transport', 'tool', 'normalizedArgs', 'handlerTrace', 'outcome', 'refusal', 'resultDigest', 'revision', 'correlationId'], ['actor', 'transport', 'tool', 'normalizedArgs', 'handlerTrace', 'outcome', 'correlationId'], ctx, `/${side}`)
  if (!closed.ok) return closed
  const t = closed.value
  if (typeof t.actor !== 'string' || t.actor.length === 0 || t.actor.length > 128 || hasLoneSurrogate(t.actor)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/actor`, detail: 'invalid actor' })
  if (t.transport !== 'ui' && t.transport !== 'mcp') return fail(operation, 'ValueOutOfRange', ctx, { field: `/${side}/transport`, detail: 'expected ui or mcp' })
  if (typeof t.tool !== 'string' || !TOOL_BY_NAME.has(t.tool)) return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/tool`, detail: 'noncanonical tool name' })
  if (typeof t.normalizedArgs !== 'string' || t.normalizedArgs.length === 0 || Array.from(t.normalizedArgs).length > limitValue('MAX_TOOL_ARG_BYTES') || hasLoneSurrogate(t.normalizedArgs)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/normalizedArgs`, detail: 'invalid normalizedArgs' })
  }
  const argsBound = checkPayloadBound(operation, t.normalizedArgs, ctx, `/${side}/normalizedArgs`, 'MAX_TOOL_ARG_BYTES')
  if (!argsBound.ok) return argsBound as Outcome<never>
  if (!Array.isArray(t.handlerTrace) || t.handlerTrace.length > limitValue('MAX_PROJECT_FILES')) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/handlerTrace`, detail: 'invalid handlerTrace' })
  const handlerTrace: string[] = []
  for (let i = 0; i < t.handlerTrace.length; i += 1) {
    const step = t.handlerTrace[i]
    if (typeof step !== 'string' || step.length === 0 || step.length > 256 || hasLoneSurrogate(step)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/handlerTrace/${i}`, detail: 'invalid handler trace step' })
    handlerTrace.push(step)
  }
  if (t.outcome !== 'ok' && t.outcome !== 'refusal') return fail(operation, 'ValueOutOfRange', ctx, { field: `/${side}/outcome`, detail: 'expected ok or refusal' })
  let refusal: string | undefined
  if (t.outcome === 'refusal') {
    const rn = canonicalRefusalName(t.refusal, operation, ctx, `/${side}/refusal`)
    if (!rn.ok) return rn
    refusal = rn.value
  } else if (t.refusal !== undefined) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/refusal`, detail: 'refusal not allowed for ok outcome' })
  }
  if (t.resultDigest !== undefined && (typeof t.resultDigest !== 'string' || t.resultDigest.length === 0 || t.resultDigest.length > 128 || hasLoneSurrogate(t.resultDigest))) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/resultDigest`, detail: 'invalid resultDigest' })
  }
  if (t.revision !== undefined && (typeof t.revision !== 'number' || !Number.isInteger(t.revision) || t.revision < 0)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/revision`, detail: 'invalid revision' })
  }
  if (typeof t.correlationId !== 'string' || t.correlationId.length > limitValue('MAX_CORRELATION_ID_CHARS') || !new RegExp(ID_PATTERNS.correlation).test(t.correlationId)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/correlationId`, detail: 'invalid correlationId' })
  }
  const trace: ParityTrace = {
    actor: t.actor,
    transport: t.transport as 'ui' | 'mcp',
    tool: t.tool,
    normalizedArgs: t.normalizedArgs,
    handlerTrace,
    outcome: t.outcome as 'ok' | 'refusal',
    ...(refusal !== undefined ? { refusal } : {}),
    ...(typeof t.resultDigest === 'string' ? { resultDigest: t.resultDigest } : {}),
    ...(typeof t.revision === 'number' ? { revision: t.revision } : {}),
    correlationId: t.correlationId
  }
  // Defect scan: reject secrets/fake markers in string values.
  for (const value of [trace.actor, trace.normalizedArgs, ...trace.handlerTrace, trace.resultDigest ?? '']) {
    if (SECRET_PATTERN.test(value)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'trace contains secret-like material' })
  }
  return ok(trace)
}

export function recordParity(input: unknown, context: HarnessContext): Outcome<ParityRecord> {
  const operation = 'parity'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input, ['parityClass', 'ui', 'mcp'], ['parityClass', 'ui', 'mcp'], ctx)
    if (!closed.ok) return closed
    if (typeof closed.value.parityClass !== 'string' || !PARITY_CLASSES.has(closed.value.parityClass)) {
      return fail(operation, 'InvalidArgument', ctx, { field: '/parityClass', detail: 'unknown parity class' })
    }
    const parityClass = closed.value.parityClass as ParityClass
    const ui = validateTrace(operation, closed.value.ui, 'ui', ctx)
    if (!ui.ok) return ui
    const mcp = validateTrace(operation, closed.value.mcp, 'mcp', ctx)
    if (!mcp.ok) return mcp
    const differences: Array<{ field: string; ui: string; mcp: string }> = []
    const cmp = (field: string, a: unknown, b: unknown): void => {
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        differences.push({ field, ui: sanitizeMismatchValue(a, 128), mcp: sanitizeMismatchValue(b, 128) })
      }
    }
    if (parityClass === 'P0') {
      cmp('tool', ui.value.tool, mcp.value.tool)
      cmp('normalizedArgs', ui.value.normalizedArgs, mcp.value.normalizedArgs)
      cmp('handlerTrace', ui.value.handlerTrace, mcp.value.handlerTrace)
      cmp('outcome', ui.value.outcome, mcp.value.outcome)
      cmp('refusal', ui.value.refusal, mcp.value.refusal)
    } else if (parityClass === 'P1') {
      cmp('tool', ui.value.tool, mcp.value.tool)
      cmp('handlerTrace', ui.value.handlerTrace, mcp.value.handlerTrace)
      cmp('outcome', ui.value.outcome, mcp.value.outcome)
      cmp('refusal', ui.value.refusal, mcp.value.refusal)
    } else if (parityClass === 'P2') {
      // P2 ignores only actor/transport and requires canonical fields/refusal/correlation equality.
      cmp('tool', ui.value.tool, mcp.value.tool)
      cmp('normalizedArgs', ui.value.normalizedArgs, mcp.value.normalizedArgs)
      cmp('handlerTrace', ui.value.handlerTrace, mcp.value.handlerTrace)
      cmp('outcome', ui.value.outcome, mcp.value.outcome)
      cmp('refusal', ui.value.refusal, mcp.value.refusal)
      cmp('resultDigest', ui.value.resultDigest, mcp.value.resultDigest)
      cmp('revision', ui.value.revision, mcp.value.revision)
      cmp('correlationId', ui.value.correlationId, mcp.value.correlationId)
    } else {
      cmp('tool', ui.value.tool, mcp.value.tool)
      cmp('outcome', ui.value.outcome, mcp.value.outcome)
      cmp('resultDigest', ui.value.resultDigest, mcp.value.resultDigest)
      cmp('revision', ui.value.revision, mcp.value.revision)
    }
    const record: ParityRecord = {
      parityClass,
      equal: differences.length === 0,
      ui: ui.value,
      mcp: mcp.value,
      differences,
      correlationId: ctx.correlationId
    }
    return ok(record)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'parity comparison failed' })
  }
}
