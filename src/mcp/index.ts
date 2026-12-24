import { TOOL_BY_NAME } from '../shared/emerald/canonical.js'
import type { LogSink } from '../shared/emerald/log.js'
import { refuse, type CorrelationContext, type InvocationHandle, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import { validateModuleDeclaration } from './catalog.js'
import { deepFreeze, emitGateRefusal, gateRefusal, normalizeResolverRefusal, resolveGateCorrelation, safeActionToken, safeToolToken, sanitizeFieldKey, sanitizeFieldPointer } from './errors.js'
import { buildGate, executeGate } from './gate.js'
import { listMcpTools, listVisibleTools, resolveUiAction, validateArgSchema, validateCanonicalCatalog, validateCanonicalLayout, validateEntryAgainstCanonical } from './parity.js'
import { resolvePrincipal } from './principal.js'
import type {
  CatalogEntry,
  DeclaredModule,
  ModuleToolDeclaration,
  ModuleName,
  Principal,
  ToolCatalogDeps,
  ToolCatalogPort,
  ToolGate,
  ToolInvocation,
  ToolOutcome
} from './types.js'

export * from './types.js'
export { resolveUiAction, listVisibleTools, listMcpTools, REVIEW_ACTION_TOOLS, MODULE_OWNERSHIP, isReviewActionTool, validateCanonicalLayout, validateCanonicalCatalog, validateCanonicalReviewPolicy, validateReviewPolicyCandidate, validateEntryAgainstCanonical, validateArgSchema } from './parity.js'
export { validateModuleDeclaration } from './catalog.js'
export { validatePrincipalValue, resolvePrincipal, effectiveRole } from './principal.js'
export { validateOriginShape, validateOriginConsistency } from './provenance.js'
export { validateReviewActionAuthority, validateReviewActionArgs, computeReviewGateMetadata } from './review.js'
export {
  validateReviewStageResult,
  validateReviewStageRequest,
  validateReviewStageReply,
  validateReviewComment,
  validateReviewFilter,
  validateReviewBulkSnapshot,
  validateReviewId,
  validateReviewTarget,
  validatePendingReview,
  expirePendingReview,
  requireReviewActionAuthority,
  buildReviewHighlights,
  buildReviewAgentFeedback,
  redactReviewCommentForLog,
  validateReviewPolicy,
  validateChangeOrigin
} from '../shared/emerald/review.js'
export { validateBridgeControlAck } from '../shared/emerald/capability.js'
export { validateAgentScopedToolRequest, invokeAgentScopedTool, type AgentScopedToolRequest } from './fence-adapter.js'

export interface InvokeActionInput {
  readonly uiAction: string
  readonly args: unknown
  readonly invocation: InvocationHandle
  readonly origin: ToolInvocation['origin']
  readonly correlationId?: string
  readonly requestId?: string
}

const INVOKE_ACTION_KEYS = new Set(['uiAction', 'args', 'invocation', 'origin', 'correlationId', 'requestId'])
const LIST_ENTRY_KEYS = new Set(['tool'])

export class ToolCatalog implements ToolCatalogPort {
  private readonly deps: ToolCatalogDeps
  private readonly modules = new Map<ModuleName, DeclaredModule>()
  private readonly byTool = new Map<string, CatalogEntry>()
  private readonly byInternal = new Map<string, CatalogEntry>()
  private readonly constructorDrift?: { readonly subject?: string; readonly field?: string; readonly detail?: string }

  constructor(deps: ToolCatalogDeps) {
    this.deps = deps
    const ctx: CorrelationContext = { correlationId: 'corr-catalog-0001' }
    const injected = deps.catalog ?? []
    if (injected.length > 0) {
      const layout = validateCanonicalLayout(ctx)
      if (!layout.ok) {
        this.constructorDrift = { subject: 'canonical.layout', field: layout.refusal.field, detail: layout.refusal.detail }
        return
      }
      const cat = validateCanonicalCatalog(ctx, layout.value)
      if (!cat.ok) {
        this.constructorDrift = { subject: 'canonical.toolCatalog', field: cat.refusal.field, detail: cat.refusal.detail }
        return
      }
      const localByTool = new Map<string, CatalogEntry>()
      const localByInternal = new Map<string, CatalogEntry>()
      for (const raw of injected) {
        if (!isPlainObject(raw) || typeof raw.tool !== 'string' || typeof raw.internalName !== 'string') {
          this.constructorDrift = { subject: 'canonical.catalog', field: '/catalog', detail: 'injected catalog entry malformed' }
          return
        }
        const entry = raw as unknown as CatalogEntry
        const checked = validateEntryAgainstCanonical(entry, ctx)
        if (!checked.ok) {
          this.constructorDrift = { subject: checked.refusal.subject ?? 'canonical.catalog', field: checked.refusal.field, detail: checked.refusal.detail }
          return
        }
        const schema = validateArgSchema(entry.argSchema, entry.tool, ctx)
        if (!schema.ok) {
          this.constructorDrift = { subject: entry.tool, field: schema.refusal.field, detail: schema.refusal.detail }
          return
        }
        if (localByTool.has(entry.tool) || localByInternal.has(entry.internalName)) {
          this.constructorDrift = { subject: entry.tool, field: '/catalog', detail: 'duplicate injected catalog entry' }
          return
        }
        const frozen = deepFreeze({
          ...entry,
          allowedTransports: [...entry.allowedTransports],
          allowedRoles: [...entry.allowedRoles]
        })
        localByTool.set(frozen.tool, frozen)
        localByInternal.set(frozen.internalName, frozen)
      }
      for (const [k, v] of localByTool) this.byTool.set(k, v)
      for (const [k, v] of localByInternal) this.byInternal.set(k, v)
      const byModule = new Map<ModuleName, CatalogEntry[]>()
      for (const entry of this.byTool.values()) {
        const list = byModule.get(entry.module) ?? []
        list.push(entry)
        byModule.set(entry.module, list)
      }
      for (const [mod, entries] of byModule) {
        const sorted = Object.freeze([...entries].sort((a, b) => a.tool.localeCompare(b.tool)))
        this.modules.set(mod, Object.freeze({
          module: mod,
          entries: sorted,
          mcpEntries: Object.freeze(sorted.filter((e) => e.mcpExposed === true))
        }))
      }
    }
  }

  private driftRefusal(corr: { correlationId: string; requestId?: string }): { readonly ok: false; readonly refusal: ReturnType<typeof refuse> extends never ? never : any } {
    const ctx: CorrelationContext = { correlationId: corr.correlationId, ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {}) }
    const drift = this.constructorDrift!
    return refuse('SchemaMismatch', ctx, {
      subject: drift.subject ?? 'canonical.catalog',
      field: sanitizeFieldPointer(drift.field ?? '/catalog'),
      detail: drift.detail ?? 'injected catalog failed canonical validation'
    }) as any
  }

  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule> {
    const ctx: CorrelationContext = { correlationId: 'corr-declare-0001' }
    if (this.constructorDrift) {
      const out = this.driftRefusal({ correlationId: ctx.correlationId })
      emitGateRefusal(this.deps.log, this.deps.clock, 'declare', 'declare', out.refusal)
      return out
    }
    let out: Outcome<DeclaredModule>
    try {
      out = validateModuleDeclaration(input, new Set(this.modules.keys()), this.byTool, ctx)
    } catch {
      const refusal = refuse('InternalError', ctx, { subject: 'declare', detail: 'module declaration failed' })
      emitGateRefusal(this.deps.log, this.deps.clock, 'declare', 'declare', refusal.refusal)
      return refusal
    }
    if (!out.ok) {
      const subject = out.refusal.subject
      const token = typeof subject === 'string' && TOOL_BY_NAME.has(subject) ? subject : 'declare'
      emitGateRefusal(this.deps.log, this.deps.clock, token, token, out.refusal)
      return out
    }
    // Copy-on-write atomic swap only after complete validation.
    const nextModules = new Map(this.modules)
    const nextByTool = new Map(this.byTool)
    const nextByInternal = new Map(this.byInternal)
    nextModules.set(out.value.module, out.value)
    for (const entry of out.value.entries) {
      nextByTool.set(entry.tool, entry)
      nextByInternal.set(entry.internalName, entry)
    }
    this.modules.clear()
    for (const [k, v] of nextModules) this.modules.set(k, v)
    this.byTool.clear()
    for (const [k, v] of nextByTool) this.byTool.set(k, v)
    this.byInternal.clear()
    for (const [k, v] of nextByInternal) this.byInternal.set(k, v)
    return out
  }

  validate(input: ToolInvocation): Outcome<ToolGate> {
    try {
      if (this.constructorDrift) {
        const corr = resolveGateCorrelation(this.deps.ids, input)
        const token = safeToolToken(isPlainObject(input) ? input.tool : undefined)
        const out = this.driftRefusal(corr)
        emitGateRefusal(this.deps.log, this.deps.clock, token, token, out.refusal, {
          ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
        })
        return out
      }
      return buildGate(input, this.deps, (tool) => this.byTool.get(tool), 'validate')
    } catch {
      const corr = resolveGateCorrelation(this.deps.ids, input)
      const token = safeToolToken(isPlainObject(input) ? input.tool : undefined)
      const refusal = refuse('InternalError', { correlationId: corr.correlationId }, { subject: token, detail: 'tool validation failed' })
      emitGateRefusal(this.deps.log, this.deps.clock, token, token, refusal.refusal, {
        ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
      })
      return refusal
    }
  }

  async invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>> {
    try {
      if (this.constructorDrift) {
        const corr = resolveGateCorrelation(this.deps.ids, input)
        const token = safeToolToken(isPlainObject(input) ? input.tool : undefined)
        const out = this.driftRefusal(corr)
        emitGateRefusal(this.deps.log, this.deps.clock, token, token, out.refusal, {
          ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
        })
        return out
      }
      const gate = buildGate(input, this.deps, (tool) => this.byTool.get(tool), 'invoke')
      if (!gate.ok) return gate
      const uiAction = isPlainObject(input) && typeof input.uiAction === 'string' ? input.uiAction : undefined
      return await executeGate(gate.value, this.deps, uiAction)
    } catch {
      const corr = resolveGateCorrelation(this.deps.ids, input)
      const token = safeToolToken(isPlainObject(input) ? input.tool : undefined)
      const refusal = refuse('InternalError', { correlationId: corr.correlationId }, { subject: token, detail: 'tool invocation failed' })
      emitGateRefusal(this.deps.log, this.deps.clock, token, token, refusal.refusal, {
        ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
      })
      return refusal
    }
  }

  async invokeAction(input: InvokeActionInput): Promise<Outcome<ToolOutcome>> {
    const corr = resolveGateCorrelation(this.deps.ids, input)
    const rawAction = isPlainObject(input) ? (input as unknown as Record<string, unknown>).uiAction : undefined
    const actionToken = safeActionToken(rawAction)
    let logged = false
    const fail = (name: Parameters<typeof refuse>[0], spec: { subject?: string; field?: string; detail?: string }): Outcome<never> => {
      const field = sanitizeFieldPointer(spec.field)
      const refusal = refuse(name, { correlationId: corr.correlationId, ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {}) }, {
        subject: spec.subject ?? actionToken,
        ...(field !== undefined ? { field } : {}),
        ...(spec.detail !== undefined ? { detail: spec.detail } : {})
      })
      if (!logged) {
        logged = true
        emitGateRefusal(this.deps.log, this.deps.clock, actionToken, actionToken, refusal.refusal, {
          ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
        })
      }
      return refusal
    }
    try {
      if (!isPlainObject(input)) return fail('InvalidArgument', { subject: actionToken, field: '/', detail: 'expected invokeAction input object' })
      for (const key of Object.keys(input)) {
        if (!INVOKE_ACTION_KEYS.has(key)) return fail('UnknownField', { subject: actionToken, field: `/${sanitizeFieldKey(key)}`, detail: 'unrecognized invokeAction field' })
      }
      if (!Object.prototype.hasOwnProperty.call(input, 'uiAction') || input.uiAction === undefined) {
        return fail('MissingField', { subject: actionToken, field: '/uiAction', detail: 'required field missing' })
      }
      if (typeof input.uiAction !== 'string') return fail('InvalidArgument', { subject: actionToken, field: '/uiAction', detail: 'expected string' })
      if (corr.correlationMintFailed) return fail('InternalError', { subject: actionToken, field: '/correlationId', detail: 'correlation id mint failed' })
      if (corr.correlationInvalid) return fail('InvalidArgument', { subject: actionToken, field: '/correlationId', detail: 'invalid correlationId' })
      if (corr.requestInvalid) return fail('InvalidArgument', { subject: actionToken, field: '/requestId', detail: 'invalid requestId' })
      if (this.constructorDrift) {
        const out = this.driftRefusal(corr)
        return fail(out.refusal.name, { subject: actionToken, field: out.refusal.field, detail: out.refusal.detail })
      }
      const resolved = resolveUiAction(input.uiAction)
      if (!resolved.ok) {
        return fail(resolved.refusal.name, { subject: safeActionToken(input.uiAction), field: '/uiAction', detail: resolved.refusal.detail ?? 'unknown ui action' })
      }
      const invocation: ToolInvocation = {
        tool: resolved.value.tool,
        uiAction: resolved.value.action,
        args: (input as unknown as Record<string, unknown>).args,
        invocation: (input as unknown as Record<string, unknown>).invocation as InvocationHandle,
        origin: (input as unknown as Record<string, unknown>).origin as ToolInvocation['origin'],
        correlationId: corr.correlationId,
        ...(corr.requestId !== undefined ? { requestId: corr.requestId } : {})
      }
      const gate = buildGate(invocation, this.deps, (tool) => this.byTool.get(tool), 'invokeAction')
      if (!gate.ok) return gate
      return await executeGate(gate.value, this.deps, resolved.value.action)
    } catch {
      return fail('InternalError', { subject: actionToken, detail: 'ui action invocation failed' })
    }
  }

  listVisible(invocation: InvocationHandle, ctx: { tool?: string; uiAction?: string } = {}): Outcome<readonly CatalogEntry[]> {
    const correlationId = 'corr-list-visible'
    if (this.constructorDrift) {
      const corr = { correlationId, correlationSupplied: true, correlationInvalid: false, correlationMintFailed: false, requestSupplied: false, requestInvalid: false }
      const out = this.driftRefusal(corr)
      emitGateRefusal(this.deps.log, this.deps.clock, 'invalid-tool-name', 'invalid-tool-name', out.refusal)
      return out
    }
    const corrCtx: CorrelationContext = { correlationId }
    try {
      const resolved = resolvePrincipal(this.deps.principalResolver, invocation, {
        tool: typeof ctx.tool === 'string' && ctx.tool.length > 0 ? ctx.tool : 'emerald.capabilities',
        ...(typeof ctx.uiAction === 'string' ? { uiAction: ctx.uiAction } : {})
      }, corrCtx)
      const visibleCorr = {
        correlationId, correlationSupplied: true, correlationInvalid: false, correlationMintFailed: false,
        requestSupplied: false, requestInvalid: false
      }
      if (!resolved.ok) {
        const normalized = normalizeResolverRefusal(visibleCorr, 'list-visible', resolved.refusal)
        emitGateRefusal(this.deps.log, this.deps.clock, 'list-visible', 'list-visible', normalized.refusal)
        return normalized
      }
      const listed = listVisibleTools(resolved.value, [...this.byTool.values()])
      if (!listed.ok) {
        const normalized = normalizeResolverRefusal(visibleCorr, 'list-visible', listed.refusal)
        emitGateRefusal(this.deps.log, this.deps.clock, 'list-visible', 'list-visible', normalized.refusal, { actor: resolved.value.actorId })
        return normalized
      }
      return listed
    } catch {
      const refusal = refuse('InternalError', corrCtx, { subject: 'list-visible', detail: 'visible tool listing failed' })
      emitGateRefusal(this.deps.log, this.deps.clock, 'list-visible', 'list-visible', refusal.refusal)
      return refusal
    }
  }

  listMcp(): readonly CatalogEntry[] {
    if (this.constructorDrift) return Object.freeze([]) as unknown as readonly CatalogEntry[]
    return listMcpTools([...this.byTool.values()])
  }
}

export { ToolCatalogPort }
export type { LogSink }
void LIST_ENTRY_KEYS
