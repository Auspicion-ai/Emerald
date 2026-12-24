import { randomBytes as csprngBytes } from 'node:crypto'
import { limitValue, TOOL_BY_NAME } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { emitRefusal, type LogSink } from '../../shared/emerald/log.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, ToolContext } from '../../shared/emerald/ports.js'
import { isPlainObject, validateId } from '../../shared/emerald/validate.js'
import type { ToolCatalogPort, ToolHandler, ToolRegistration } from '../../mcp/types.js'
import { CascadePlanner, type CascadePreview, type RefactorContext, type RefactorApplyResult } from './plan.js'
import { ReviewStageClient } from './review.js'
import { emitEvent, isLogSink, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'

export interface MainHalfCtx {
  readonly events?: EventBus
}

export interface EmeraldRefactorModuleDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly catalog: ToolCatalogPort
  readonly clock: ClockPort
  readonly logger?: RefusalLogger
  readonly log?: RefusalLogger
  readonly randomBytes?: (bytes: number) => Uint8Array
  readonly events: EventBus
  readonly limits?: LimitOverrides
  readonly stage?: ReviewStageClient
  readonly planner?: CascadePlanner
  readonly timeoutMs?: number
}

const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier'
])
const SYMBOL_ID_RE = /^sym:[1-9][0-9]{0,8}$/
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/
const TOKEN_RE = /^[0-9a-f]{64}$/

export class EmeraldRefactorModule {
  private readonly deps: EmeraldRefactorModuleDeps
  private readonly sink: LogSink | undefined
  private readonly stageClient: ReviewStageClient
  private readonly planner: CascadePlanner
  private declaration: Outcome<unknown> | undefined
  private mainCtx: MainHalfCtx | undefined

  constructor(deps: EmeraldRefactorModuleDeps) {
    this.deps = deps
    this.sink = deps.logger && isLogSink(deps.logger) ? deps.logger : (deps.log && isLogSink(deps.log) ? deps.log : undefined)
    this.stageClient = deps.stage ?? new ReviewStageClient({
      events: deps.events,
      ...(deps.logger ? { logger: deps.logger } : deps.log ? { logger: deps.log } : {}),
      clock: deps.clock,
      ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
      ...(deps.limits ? { limits: deps.limits } : {})
    })
    this.planner = deps.planner ?? new CascadePlanner({
      store: deps.store,
      graph: deps.graph,
      clock: deps.clock,
      ...(deps.logger ? { logger: deps.logger } : deps.log ? { log: deps.log } : {}),
      randomBytes: deps.randomBytes ?? ((n: number) => new Uint8Array(csprngBytes(n))),
      stage: this.stageClient,
      events: deps.events,
      ...(deps.limits ? { limits: deps.limits } : {})
    })
  }

  private fail<T>(operation: string, name: Parameters<typeof refuse>[0], ctx: CorrelationContext & { requestId?: string; actor?: string }, spec: { subject?: string; field?: string; detail?: string }): Outcome<T> {
    const out = refuse(name, ctx, spec)
    if (this.sink) {
      emitRefusal(this.sink, 'refactor-cascade', operation, operation, out.refusal, this.deps.clock, {
        ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
        ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
      })
    }
    return out as Outcome<T>
  }

  private validateClosed(args: unknown, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext): Outcome<Record<string, unknown>> {
    if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
    const allowedSet = new Set(allowed)
    for (const key of Object.keys(args)) {
      if (RESERVED_ARG_KEYS.has(key)) return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'transport/authority key not allowed in business args' })
      if (!allowedSet.has(key)) return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized key' })
    }
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
        return refuse('MissingField', ctx, { field: `/${key}`, detail: 'required field missing' })
      }
    }
    try {
      const canonical = canonicalJsonString(args)
      if (Buffer.byteLength(canonical, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) {
        return refuse('OversizeInput', ctx, { field: '/', detail: 'arguments exceed MAX_TOOL_ARG_BYTES' })
      }
    } catch {
      return refuse('InvalidArgument', ctx, { field: '/', detail: 'arguments must be canonical JSON' })
    }
    return ok(args)
  }

  private contextOf(ctx: ToolContext, projectId?: string): RefactorContext {
    const principalId = typeof ctx.actor === 'string' && ctx.actor.length > 0 ? ctx.actor : ctx.principal
    const reviewRequired = (ctx as unknown as { reviewRequired?: unknown }).reviewRequired === true ||
      ctx.review?.stageRequired === true ||
      (ctx.review?.policyEnabled === true && ctx.review?.reviewGated === true && ctx.origin === 'llm') ||
      (ctx.review?.policyEnabled === true && ctx.review?.reviewGated === true && ctx.origin === 'mcp')
    return {
      correlationId: ctx.correlationId,
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}),
      principalId,
      transport: ctx.transport,
      origin: ctx.origin,
      reviewRequired,
      ...(projectId !== undefined ? { projectId } : {})
    }
  }

  async previewRefactor(args: unknown, ctx: ToolContext): Promise<Outcome<CascadePreview>> {
    const cctx: CorrelationContext & { requestId?: string; actor?: string } = {
      correlationId: typeof ctx?.correlationId === 'string' ? ctx.correlationId : 'refactor-preview',
      ...(ctx?.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx?.actor !== undefined ? { actor: ctx.actor } : {})
    }
    try {
      if ((ctx as { fence?: { active?: boolean } }).fence?.active === true) return this.fail('refactor.preview', 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced refactor preview is default-denied' })
      const closed = this.validateClosed(args, ['projectId', 'documentId', 'symbolId', 'newName'], ['projectId', 'documentId', 'symbolId', 'newName'], cctx)
      if (!closed.ok) return this.fail('refactor.preview', closed.refusal.name, cctx, { field: closed.refusal.field, detail: closed.refusal.detail })
      const a = closed.value
      const pid = validateId('project', a.projectId, cctx)
      if (!pid.ok) return this.fail('refactor.preview', pid.refusal.name, cctx, { field: '/projectId', detail: pid.refusal.detail })
      if (typeof a.documentId !== 'string' || a.documentId.length === 0 || a.documentId.length > 128) {
        return this.fail('refactor.preview', 'InvalidArgument', cctx, { subject: 'invalid-document', field: '/documentId' })
      }
      if (typeof a.symbolId !== 'string' || !SYMBOL_ID_RE.test(a.symbolId)) {
        return this.fail('refactor.preview', 'InvalidArgument', cctx, { subject: typeof a.documentId === 'string' ? a.documentId : 'symbol', field: '/symbolId', detail: 'invalid symbolId' })
      }
      if (typeof a.newName !== 'string' || !IDENT_RE.test(a.newName)) {
        return this.fail('refactor.preview', 'InvalidArgument', cctx, { subject: a.documentId, field: '/newName', detail: 'invalid identifier' })
      }
      const rctx = this.contextOf(ctx, pid.value)
      const out = await this.planner.preview({
        projectId: pid.value,
        documentId: a.documentId,
        symbolId: a.symbolId,
        newName: a.newName
      }, rctx)
      return out
    } catch {
      return this.fail('refactor.preview', 'InternalError', cctx, { detail: 'preview failed' })
    }
  }

  async applyRefactor(args: unknown, ctx: ToolContext): Promise<Outcome<RefactorApplyResult>> {
    const cctx: CorrelationContext & { requestId?: string; actor?: string } = {
      correlationId: typeof ctx?.correlationId === 'string' ? ctx.correlationId : 'refactor-apply',
      ...(ctx?.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx?.actor !== undefined ? { actor: ctx.actor } : {})
    }
    try {
      if ((ctx as { fence?: { active?: boolean } }).fence?.active === true) return this.fail('refactor.apply', 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced refactor apply is default-denied' })
      const closed = this.validateClosed(args, ['previewToken'], ['previewToken'], cctx)
      if (!closed.ok) return this.fail('refactor.apply', closed.refusal.name, cctx, { field: closed.refusal.field, detail: closed.refusal.detail })
      const token = closed.value.previewToken
      if (typeof token !== 'string' || !TOKEN_RE.test(token)) {
        return this.fail('refactor.apply', 'InvalidArgument', cctx, { field: '/previewToken', detail: 'invalid preview token shape' })
      }
      const rctx = this.contextOf(ctx)
      return await this.planner.apply(token, rctx)
    } catch {
      return this.fail('refactor.apply', 'InternalError', cctx, { detail: 'apply failed' })
    }
  }

  private handlerFor(tool: string): ToolHandler {
    if (tool === 'emerald.refactor.preview') return async (args, ctx) => this.previewRefactor(args, ctx as unknown as ToolContext)
    return async (args, ctx) => this.applyRefactor(args, ctx as unknown as ToolContext)
  }

  registerTools(ctx: MainHalfCtx): void {
    this.mainCtx = ctx
    const tools: ToolRegistration[] = []
    for (const tool of ['emerald.refactor.preview', 'emerald.refactor.apply'] as const) {
      const row = TOOL_BY_NAME.get(tool)!
      tools.push({
        tool,
        internalName: `module:emerald-refactor.${tool}`,
        group: row.group as never,
        mutates: row.mutates,
        uiAction: row.uiAction,
        minAiTier: row.minAiTier as never,
        argSchema: tool === 'emerald.refactor.preview'
          ? {
              projectId: { type: 'string', required: true, max: 128 },
              documentId: { type: 'string', required: true, max: 128 },
              symbolId: { type: 'string', required: true, max: 64 },
              newName: { type: 'string', required: true, max: 128 }
            }
          : { previewToken: { type: 'string', required: true, max: 64 } },
        handler: this.handlerFor(tool)
      })
    }
    const declared = this.deps.catalog.declare({ module: 'emerald-refactor', tools })
    this.declaration = declared
    if (!declared.ok && this.sink) {
      emitRefusal(this.sink, 'refactor-cascade', 'register-tools', 'register-tools', declared.refusal, this.deps.clock)
    }
  }

  declared(): Outcome<unknown> | undefined { return this.declaration }
  activePreviews(): number { return this.planner.activePreviews() }
  withdraw(): void {
    this.planner.withdraw()
    this.mainCtx = undefined
  }
}
