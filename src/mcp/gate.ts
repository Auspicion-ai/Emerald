import { limitValue, isRefusalName } from '../shared/emerald/canonical.js'
import { CanonicalJsonError, canonicalJsonString, parseJsonStrict } from '../shared/emerald/canonical-json.js'
import { requireAiTier } from '../shared/emerald/ai-tier.js'
import { ok, refuse, type CorrelationContext, type Outcome, type Refusal } from '../shared/emerald/result.js'
import { isPlainObject, validateClosedObject } from '../shared/emerald/validate.js'
import { AI_TIER_ORDER } from '../shared/emerald/ai-tier.js'
import {
  checkFault,
  deepFreeze,
  emitGateRefusal,
  errorInternal,
  gateRefusal,
  logRequestIdFor,
  normalizeResolverRefusal,
  resolveGateCorrelation,
  safeActionToken,
  safeToolToken,
  findUnsafeFieldPath,
  sanitizeFieldKey,
  type GateCorrelation
} from './errors.js'
import { effectiveRole, resolvePrincipal } from './principal.js'
import { validateOriginConsistency, validateOriginShape } from './provenance.js'
import {
  canonicalRow,
  deriveEntryMeta,
  isReviewActionTool,
  RESERVED_ARG_KEYS,
  resolveUiAction,
  validateArgSchema,
  validateCanonicalCatalog,
  validateCanonicalLayout,
  validateEntryAgainstCanonical
} from './parity.js'
import { computeReviewGateMetadata, validateReviewActionArgs, validateReviewActionAuthority } from './review.js'
import type { CatalogEntry, ToolCatalogDeps, ToolContext, ToolGate, ToolInvocation, ToolOutcome } from './types.js'
import { reviewActionForTool } from './parity.js'
import { AGENT_FENCE_RESERVED_ARG_KEYS, inactiveAgentFenceContext, resolveAgentFenceContext, validateAgentFencePolicySnapshot, type AgentFenceContext } from '../shared/emerald/agent-fence.js'

const ENVELOPE_KEYS = new Set(['tool', 'uiAction', 'args', 'invocation', 'origin', 'correlationId', 'requestId', 'requestFence'])
const FENCE_RESERVED = new Set([...AGENT_FENCE_RESERVED_ARG_KEYS, 'fencePolicySnapshot', 'allowedProfiles', 'allowedPaths', 'allowedNodes', 'guardrails', 'guardrail', 'readOnly', 'writePaths', 'requestScope', 'scopeTag', 'scopeField'])
const NON_REVIEW_RESERVED = new Set([...RESERVED_ARG_KEYS, ...FENCE_RESERVED, 'bulkAction', 'comment', 'reviewId', 'filter', 'reviewIdSnapshot', 'expectedCount'])

function corrCtx(corr: GateCorrelation): CorrelationContext {
  return { correlationId: corr.correlationId, ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {}) }
}

export async function executeGate(
  gate: ToolGate,
  deps: ToolCatalogDeps,
  uiAction?: string
): Promise<Outcome<ToolOutcome>> {
  const corr: GateCorrelation = {
    correlationId: gate.correlationId,
    ...(gate.requestId !== undefined ? { requestId: gate.requestId } : {}),
    correlationSupplied: true,
    correlationInvalid: false,
    correlationMintFailed: false,
    requestSupplied: gate.requestId !== undefined,
    requestInvalid: false
  }
  const failInternal = (detail: string): Outcome<ToolOutcome> => {
    const refusal = errorInternal(corr, gate.tool, detail)
    emitGateRefusal(deps.log, deps.clock, gate.tool, gate.tool, refusal.refusal, {
      actor: gate.actor,
      ...(gate.requestId !== undefined ? { requestId: gate.requestId } : {})
    })
    return refusal
  }
  let at: string
  try {
    at = deps.clock.now()
    if (typeof at !== 'string' || at.length === 0) return failInternal('clock returned invalid timestamp')
  } catch {
    return failInternal('clock unavailable')
  }
  const ctx: ToolContext = deepFreeze({
    principal: gate.principal.actorId,
    actor: gate.actor,
    authorship: gate.authorship,
    roles: gate.roles,
    kind: gate.kind,
    transport: gate.transport,
    ...(gate.sessionId !== undefined ? { sessionId: gate.sessionId } : {}),
    invocation: gate.invocation,
    origin: gate.origin,
    review: gate.review,
    ...(gate.fence !== undefined ? { fence: gate.fence } : {}),
    correlationId: gate.correlationId,
    ...(gate.requestId !== undefined ? { requestId: gate.requestId } : {}),
    tool: gate.tool,
    ...(uiAction !== undefined ? { uiAction } : {}),
    at
  })
  let rawOutcome: unknown
  try {
    rawOutcome = await Promise.resolve().then(() => gate.entry.handler(gate.normalizedArgs, ctx))
  } catch {
    return failInternal('handler failed')
  }
  if (!isPlainObject(rawOutcome) || typeof rawOutcome.ok !== 'boolean') return failInternal('handler returned malformed outcome')
  if (!rawOutcome.ok) {
    const refusal = rawOutcome.refusal
    if (!isPlainObject(refusal) || typeof refusal.name !== 'string' || !isRefusalName(refusal.name) || typeof refusal.correlationId !== 'string') {
      return failInternal('handler returned malformed refusal')
    }
    return { ok: false, refusal: refusal as unknown as Refusal }
  }
  const data = rawOutcome.value
  if (gate.entry.postCondition) {
    let pc: unknown
    try {
      pc = await Promise.resolve().then(() => gate.entry.postCondition!(gate.normalizedArgs, data, ctx))
    } catch {
      return failInternal('post-condition failed')
    }
    if (!isPlainObject(pc) || typeof pc.ok !== 'boolean') return failInternal('post-condition failed')
    if (!pc.ok) return failInternal('post-condition failed')
  }
  const outcome: ToolOutcome = deepFreeze({
    tool: gate.tool,
    data,
    mutates: gate.entry.mutates,
    correlationId: gate.correlationId,
    ...(gate.requestId !== undefined ? { requestId: gate.requestId } : {}),
    at
  })
  return ok(outcome)
}

export function buildGate(
  input: ToolInvocation,
  deps: ToolCatalogDeps,
  lookupEntry: (tool: string) => CatalogEntry | undefined,
  operation: 'validate' | 'invoke' | 'invokeAction'
): Outcome<ToolGate> {
  const corr = resolveGateCorrelation(deps.ids, input)
  const rawInput = input as unknown
  const rawTool = isPlainObject(rawInput) ? rawInput.tool : undefined
  const toolToken = safeToolToken(rawTool)
  const logRequestId = (): string | undefined => logRequestIdFor(corr, rawInput)
  let actorForLog: string | undefined

  const fail = (spec: {
    readonly name: Parameters<typeof gateRefusal>[1]['name']
    readonly subject?: string
    readonly field?: string
    readonly detail?: string
  }): Outcome<never> => {
    const subject = spec.subject ?? toolToken
    const refusal = gateRefusal(corr, { ...spec, subject })
    emitGateRefusal(deps.log, deps.clock, toolToken, toolToken, refusal.refusal, {
      ...(logRequestId() !== undefined ? { requestId: logRequestId() } : {}),
      ...(actorForLog !== undefined ? { actor: actorForLog } : {})
    })
    return refusal
  }

  if (!isPlainObject(rawInput)) {
    return fail({ name: 'InvalidArgument', field: '/', detail: 'expected ToolInvocation object' })
  }
  for (const key of Object.keys(rawInput)) {
    if (!ENVELOPE_KEYS.has(key)) {
      return fail({ name: 'UnknownField', field: `/${sanitizeFieldKey(key)}`, detail: 'unrecognized invocation field' })
    }
  }
  if (operation === 'invoke') {
    if (checkFault(deps.fault, 'auth.principal', { correlationId: corr.correlationId, tool: toolToken, operation })) {
      return fail({ name: 'NotAuthorized', field: 'invocation', detail: 'principal resolution fault injected' })
    }
    if (checkFault(deps.fault, 'mcp.toolCall', { correlationId: corr.correlationId, tool: toolToken, operation })) {
      return fail({ name: 'InternalError', field: 'tool', detail: 'tool call fault injected' })
    }
  }
  if (!Object.prototype.hasOwnProperty.call(rawInput, 'tool') || rawInput.tool === undefined) {
    return fail({ name: 'MissingField', field: '/tool', detail: 'required field missing' })
  }
  if (typeof rawInput.tool !== 'string') {
    return fail({ name: 'InvalidArgument', field: '/tool', detail: 'expected string' })
  }
  const tool = rawInput.tool
  if (rawInput.uiAction !== undefined && typeof rawInput.uiAction !== 'string') {
    return fail({ name: 'InvalidArgument', field: '/uiAction', detail: 'expected string' })
  }
  const uiActionRaw = typeof rawInput.uiAction === 'string' ? rawInput.uiAction : undefined

  const resolved = resolvePrincipal(
    deps.principalResolver,
    rawInput.invocation as never,
    { tool, ...(uiActionRaw !== undefined ? { uiAction: uiActionRaw } : {}) },
    corrCtx(corr)
  )
  if (!resolved.ok) {
    const normalized = normalizeResolverRefusal(corr, toolToken, resolved.refusal)
    emitGateRefusal(deps.log, deps.clock, toolToken, toolToken, normalized.refusal, {
      ...(logRequestId() !== undefined ? { requestId: logRequestId() } : {})
    })
    return normalized
  }
  const principal = resolved.value
  actorForLog = principal.actorId

  if (tool.length === 0 || tool.length > 128 || !canonicalRow(tool)) {
    return fail({ name: 'ToolNotFound', subject: safeToolToken(tool), field: 'tool', detail: 'unknown tool' })
  }
  const row = canonicalRow(tool)!
  const isReviewTool = isReviewActionTool(tool)
  let earlyOrigin: ReturnType<typeof validateOriginShape> | null = null
  if (isReviewTool) {
    if (!Object.prototype.hasOwnProperty.call(rawInput, 'origin') || rawInput.origin === undefined) {
      return fail({ name: 'MissingField', field: '/origin', detail: 'origin is required' })
    }
    earlyOrigin = validateOriginShape(rawInput.origin, corrCtx(corr))
    if (!earlyOrigin.ok) {
      return fail({ name: earlyOrigin.refusal.name, field: '/origin', detail: earlyOrigin.refusal.detail })
    }
    const authority = validateReviewActionAuthority(principal, earlyOrigin.value, tool, corrCtx(corr))
    if (!authority.ok) {
      return fail({ name: authority.refusal.name, field: authority.refusal.field, detail: authority.refusal.detail })
    }
  }
  // Step 1 group/role authority (before args/handler).
  if (!principal.grantedGroups.includes(row.group as Parameters<typeof principal.grantedGroups.includes>[0])) {
    return fail({ name: 'ToolGroupDisabled', subject: tool, field: 'group', detail: 'tool group disabled' })
  }
  if (effectiveRole(principal) === 'guest' && row.mutates === true) {
    return fail({ name: 'NotAuthorized', subject: tool, field: 'roles', detail: 'guest role cannot invoke mutating tool' })
  }

  // Step 2 catalog/metadata/AI tier.
  const layout = validateCanonicalLayout(corrCtx(corr))
  if (!layout.ok) return fail({ name: 'SchemaMismatch', subject: layout.refusal.subject ?? 'canonical.layout', field: layout.refusal.field, detail: layout.refusal.detail })
  const catalogCheck = validateCanonicalCatalog(corrCtx(corr), layout.value)
  if (!catalogCheck.ok) return fail({ name: 'SchemaMismatch', subject: catalogCheck.refusal.subject ?? 'canonical.toolCatalog', field: catalogCheck.refusal.field, detail: catalogCheck.refusal.detail })

  const entry = lookupEntry(tool)
  if (!entry) return fail({ name: 'ToolNotFound', subject: tool, field: 'tool', detail: 'tool not declared' })
  const entryCheck = validateEntryAgainstCanonical(entry, corrCtx(corr))
  if (!entryCheck.ok) return fail({ name: entryCheck.refusal.name, subject: entryCheck.refusal.subject ?? tool, field: entryCheck.refusal.field, detail: entryCheck.refusal.detail })
  const schemaCheck = validateArgSchema(entry.argSchema, tool, corrCtx(corr))
  if (!schemaCheck.ok) return fail({ name: 'SchemaMismatch', subject: tool, field: schemaCheck.refusal.field, detail: schemaCheck.refusal.detail })

  if (uiActionRaw !== undefined) {
    const resolvedAction = resolveUiAction(uiActionRaw)
    if (!resolvedAction.ok) {
      return fail({
        name: resolvedAction.refusal.name,
        subject: safeActionToken(uiActionRaw),
        field: '/uiAction',
        detail: resolvedAction.refusal.detail ?? 'unknown ui action'
      })
    }
    if (resolvedAction.value.tool !== tool || row.uiAction !== uiActionRaw || entry.uiAction !== uiActionRaw) {
      return fail({ name: 'SchemaMismatch', subject: tool, field: '/uiAction', detail: 'ui action mapping mismatch' })
    }
  }
  if (entry.minAiTier !== null) {
    if (!AI_TIER_ORDER.includes(entry.minAiTier)) {
      return fail({ name: 'SchemaMismatch', subject: tool, field: '/minAiTier', detail: 'canonical minAiTier invalid' })
    }
    const tier = requireAiTier(principal.aiTier, entry.minAiTier, corrCtx(corr), tool)
    if (!tier.ok) {
      return fail({ name: 'AiTierDenied', subject: tool, field: '/minAiTier', detail: 'AI tier below minAiTier' })
    }
  }

  // Step 3 closed args/bounds and review argument validation.
  if (!Object.prototype.hasOwnProperty.call(rawInput, 'args') || rawInput.args === undefined) {
    return fail({ name: 'MissingField', field: '/args', detail: 'required field missing' })
  }
  if (!isPlainObject(rawInput.args)) {
    return fail({ name: 'InvalidArgument', field: '/', detail: 'expected plain object arguments' })
  }
  let rawCanonicalArgs: string
  try {
    rawCanonicalArgs = canonicalJsonString(rawInput.args)
  } catch {
    return fail({ name: 'InvalidArgument', subject: tool, field: '/', detail: 'arguments must be canonical JSON' })
  }
  if (Buffer.byteLength(rawCanonicalArgs, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) {
    return fail({ name: 'OversizeInput', subject: tool, field: '/', detail: 'limit MAX_TOOL_ARG_BYTES exceeded' })
  }
  try {
    parseJsonStrict(rawCanonicalArgs, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: '' })
  } catch (err) {
    if (err instanceof CanonicalJsonError && /depth/i.test(err.message)) {
      return fail({ name: 'OversizeInput', subject: tool, field: '/', detail: 'limit MAX_BLOCK_DEPTH exceeded' })
    }
    return fail({ name: 'InvalidArgument', subject: tool, field: '/', detail: 'arguments must be canonical JSON' })
  }
  let normalizedArgs: Record<string, unknown>
  if (isReviewTool) {
    const reviewArgs = validateReviewActionArgs(tool, rawInput.args, corrCtx(corr))
    if (!reviewArgs.ok) {
      return fail({ name: reviewArgs.refusal.name, subject: tool, field: reviewArgs.refusal.field, detail: reviewArgs.refusal.detail })
    }
    normalizedArgs = reviewArgs.value
  } else {
    for (const key of Object.keys(rawInput.args)) {
      if (NON_REVIEW_RESERVED.has(key) && !(tool === 'emerald.symbol.find' && key === 'kind')) {
        return fail({ name: 'UnknownField', subject: tool, field: `/${key}`, detail: 'reserved authority/context/provenance key not allowed in business args' })
      }
    }
    const unsafePath = findUnsafeFieldPath(rawInput.args, '')
    if (unsafePath !== null) return fail({ name: 'UnknownField', subject: tool, field: unsafePath, detail: 'unrecognized key' })
    const validated = validateClosedObject<Record<string, unknown>>(entry.argSchema, rawInput.args, corrCtx(corr), '')
    if (!validated.ok) {
      return fail({ name: validated.refusal.name, subject: tool, field: validated.refusal.field, detail: validated.refusal.detail })
    }
    normalizedArgs = validated.value
  }

  // Step 4 correlation/request id validation (minting already occurred once).
  if (corr.correlationMintFailed) return fail({ name: 'InternalError', subject: tool, field: '/correlationId', detail: 'correlation id mint failed' })
  if (corr.correlationInvalid) return fail({ name: 'InvalidArgument', subject: tool, field: '/correlationId', detail: 'invalid correlationId' })
  if (corr.requestInvalid) return fail({ name: 'InvalidArgument', subject: tool, field: '/requestId', detail: 'invalid requestId' })

  // Step 5 trusted origin and Review Required metadata.
  let origin = earlyOrigin && earlyOrigin.ok ? earlyOrigin.value : undefined
  if (!isReviewTool) {
    const shape = validateOriginShape(rawInput.origin, corrCtx(corr))
    if (!shape.ok) return fail({ name: shape.refusal.name, subject: tool, field: '/origin', detail: shape.refusal.detail })
    origin = shape.value
  }
  if (origin === undefined) return fail({ name: 'MissingField', subject: tool, field: '/origin', detail: 'origin is required' })
  // Without an explicit trusted-lineage seam, only authenticated HTTP agent principals are treated as LLM proposal lineage.
  let trustedLlmLineage = principal.kind === 'agent' && principal.transport === 'http'
  const lineageFn = deps.principalResolver.trustedLlmLineage
  if (typeof lineageFn === 'function') {
    try {
      const lineage = lineageFn(rawInput.invocation as never, { tool, ...(uiActionRaw !== undefined ? { uiAction: uiActionRaw } : {}) })
      if (typeof lineage === 'boolean') trustedLlmLineage = lineage
      else if (isPlainObject(lineage) && typeof lineage.ok === 'boolean') trustedLlmLineage = lineage.ok === true && lineage.value === true
      else trustedLlmLineage = false
    } catch { trustedLlmLineage = false }
  }
  const consistency = validateOriginConsistency(principal, origin, corrCtx(corr), trustedLlmLineage)
  if (!consistency.ok) return fail({ name: 'NotAuthorized', subject: tool, field: '/origin', detail: consistency.refusal.detail })
  const review = computeReviewGateMetadata(principal, entry, entryCheck.value.meta, origin, corrCtx(corr))
  if (!review.ok) return fail({ name: 'SchemaMismatch', subject: tool, field: '/review', detail: review.refusal.detail })

  // Step 5.5 D-30 agent work fence resolution/intersection before handler.
  let fence: AgentFenceContext
  let snapshot = deps.fencePolicy ?? null
  const requestFence = (rawInput as Record<string, unknown>).requestFence
  if (typeof deps.fencePolicyProvider === 'function') {
    try {
      const supplied = deps.fencePolicyProvider(corrCtx(corr))
      if (!supplied.ok) return fail({ name: supplied.refusal.name, subject: tool, field: supplied.refusal.field, detail: supplied.refusal.detail })
      snapshot = supplied.value
      if (snapshot !== null) {
        const checked = validateAgentFencePolicySnapshot(snapshot, corrCtx(corr))
        if (!checked.ok) return fail({ name: checked.refusal.name, subject: tool, field: checked.refusal.field, detail: checked.refusal.detail })
        snapshot = checked.value
      }
    } catch {
      return fail({ name: 'InternalError', subject: tool, field: '/fencePolicy', detail: 'operator agent fence policy provider failed' })
    }
  }
  if (principal.kind === 'human' && origin === 'llm' && (snapshot !== null || requestFence !== undefined)) {
    return fail({ name: 'AgentFenceDenied', subject: tool, field: '/origin', detail: 'in-app agent work requires authenticated agent principal while fencing is enabled' })
  }
  try {
    const resolveFn = deps.principalResolver.resolveFence
    if (typeof resolveFn === 'function') {
      const rf = resolveFn({ handle: rawInput.invocation as never, tool, origin, snapshot, ...(requestFence !== undefined ? { requestEnvelope: requestFence } : {}) })
      if (!rf.ok) return fail({ name: rf.refusal.name, subject: tool, field: rf.refusal.field, detail: rf.refusal.detail })
      fence = rf.value
    } else {
      const resolvedFence = resolveAgentFenceContext({
        snapshot,
        identity: { principalId: principal.actorId, kind: principal.kind, roles: principal.roles, module: entry.module, tool, origin, transport: principal.transport },
        tool,
        origin,
        ...(requestFence !== undefined ? { requestEnvelope: requestFence } : {})
      }, corrCtx(corr))
      if (!resolvedFence.ok) return fail({ name: resolvedFence.refusal.name, subject: tool, field: resolvedFence.refusal.field, detail: resolvedFence.refusal.detail })
      fence = resolvedFence.value
    }
  } catch {
    return fail({ name: 'InternalError', subject: tool, field: '/fence', detail: 'agent fence resolution failed' })
  }
  if (!fence.active && principal.kind === 'human') fence = inactiveAgentFenceContext()
  if (fence.active && (tool === 'emerald.tests.run' || tool === 'emerald.tests.latest')) {
    return fail({ name: 'AgentFenceDenied', subject: tool, field: 'fence', detail: 'fenced agent test tools are default-denied' })
  }
  if (fence.active && tool.startsWith('emerald.git.')) {
    return fail({ name: 'AgentFenceDenied', subject: tool, field: 'fence', detail: 'fenced agent Git tools are default-denied' })
  }

  const gate: ToolGate = deepFreeze({
    tool,
    entry,
    principal,
    actor: principal.actorId,
    authorship: principal.authorship,
    roles: principal.roles,
    kind: principal.kind,
    transport: principal.transport,
    ...(principal.sessionId !== undefined ? { sessionId: principal.sessionId } : {}),
    invocation: rawInput.invocation,
    origin,
    review: review.value,
    fence,
    correlationId: corr.correlationId,
    ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {}),
    normalizedArgs: deepFreeze(normalizedArgs)
  }) as ToolGate
  return ok(gate)
}


void deriveEntryMeta
void reviewActionForTool
