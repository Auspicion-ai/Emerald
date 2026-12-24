import { createHash } from 'node:crypto'
import { APPLIES_TO_ORIGINS, GATED_TOOLS, TOOL_BY_NAME, limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../shared/emerald/canonical-json.js'
import { emitInfo, emitRefusal, redactRecord, type LogSink } from '../../shared/emerald/log.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import {
  mapAuthorship,
  ok,
  refuse,
  type Authorship,
  type ChangeOrigin,
  type ClockPort,
  type CorrelationContext,
  type IdPort,
  type Outcome,
  type Refusal
} from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, FactCitation, FactView, ToolContext } from '../../shared/emerald/ports.js'
import { evaluateAgentFenceDerivedScope, toAgentFenceReviewBinding, type AgentFenceContext, type AgentFenceScopeSnapshot } from '../../shared/emerald/agent-fence.js'
import { isPlainObject, validateId, validateIsoUtc } from '../../shared/emerald/validate.js'
import type { ToolCatalogPort, ToolHandler, ToolRegistration } from '../../mcp/types.js'
import type { EmbeddingPort } from '../../shared/emerald/ports.js'
import {
  createDeterministicAttributionAdapter,
  decodeAttributionRecord,
  deriveAttributionFactKey,
  encodeAttributionRecord,
  EVIDENCE_KINDS,
  isValidEvidenceKind,
  toFactCitations,
  validateAttributionCandidates,
  type AttributionPort,
  type AttributionProposal,
  type AttributionRecord
} from './attribution.js'
import { dedupeCitations, listProjectFiles, resolveCitation, resolveProject, type Citation, type ResolvedNode } from './evidence.js'
import { emitEvent, isLogSink, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'
import {
  buildFactReviewCandidate,
  buildFactStageRequest,
  ReviewStageClient
} from './review.js'
import { runSemanticSearch, validateSearchArgs, SEARCH_MODES, type SemanticSearchResult } from './search.js'
import { IntelligenceEmbeddingService } from './embeddings.js'

export interface MainHalfCtx { readonly events?: EventBus }

export interface EmeraldIntelligenceModuleDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly catalog: ToolCatalogPort
  readonly events?: EventBus
  readonly bus?: EventBus
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly logger?: RefusalLogger
  readonly log?: RefusalLogger
  readonly embeddings?: EmbeddingPort
  readonly embeddingService?: IntelligenceEmbeddingService
  readonly attribution?: AttributionPort
  readonly limits?: LimitOverrides
  readonly timeoutMs?: number
  readonly reviewRequired?: boolean
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
}

const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier', 'tier',
  'authorship', 'review', 'approve', 'revise', 'reject', 'bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount'
])

const CORRELATION_RE = /^[A-Za-z0-9._:-]{8,128}$/

function limitFrom(limits: LimitOverrides | undefined, key: string): number {
  const override = limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function cpLength(value: string): number {
  return Array.from(value).length
}

function safeKeySegment(key: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(key) ? key : '<redacted-key>'
}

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

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function activeFenceOf(ctx: unknown): AgentFenceContext | undefined {
  const f = (ctx as { fence?: AgentFenceContext } | undefined)?.fence
  return f && f.active ? f : undefined
}

function fenceWholeProjectRead(fence: AgentFenceContext, projectId: string): boolean {
  const layers = [...fence.policies.map((p) => p.files), ...(fence.envelope ? [fence.envelope.files] : [])]
  if (layers.length === 0) return false
  return layers.every((rules) => rules.some((r) => r.projectId === projectId && r.read.kind === 'whole' && (r.paths?.length ?? 0) === 0 && (r.pathPrefixes?.length ?? 0) === 0 && (r.excludePaths?.length ?? 0) === 0))
}

function fenceDerivedAllowed(fence: AgentFenceContext, access: 'read' | 'write', ctx: CorrelationContext): boolean {
  const allowed = evaluateAgentFenceDerivedScope(fence, { kind: 'fact', access }, ctx)
  return allowed.ok && allowed.value.allowed
}

export class EmeraldIntelligenceModule {
  private readonly deps: EmeraldIntelligenceModuleDeps
  private readonly sink: LogSink | undefined
  private readonly events: EventBus | undefined
  private readonly stageClient: ReviewStageClient
  private readonly embeddingService: IntelligenceEmbeddingService
  private declaration: Outcome<unknown> | undefined
  private mainCtx: MainHalfCtx | undefined

  constructor(deps: EmeraldIntelligenceModuleDeps) {
    this.deps = deps
    this.events = deps.events ?? deps.bus
    const rawLogger: any = deps.logger ?? deps.log
    if (rawLogger && isLogSink(rawLogger)) this.sink = rawLogger
    else if (rawLogger && typeof rawLogger.emit === 'function') {
      this.sink = {
        write(record) {
          try {
            rawLogger.emit('ai-tooling', record.event, record.operation,
              { name: record.refusal ?? 'InternalError', correlationId: record.correlationId, ...(record.subject !== undefined ? { subject: record.subject } : {}), ...(record.field !== undefined ? { field: record.field } : {}), ...(record.detail !== undefined ? { detail: record.detail } : {}) },
              { ...(record.subject !== undefined ? { subject: record.subject } : {}), ...(record.field !== undefined ? { field: record.field } : {}), ...(record.requestId !== undefined ? { requestId: record.requestId } : {}), ...(record.actor !== undefined ? { actor: record.actor } : {}) })
          } catch { /* ignore */ }
        }
      }
    } else this.sink = undefined
    this.embeddingService = deps.embeddingService ?? new IntelligenceEmbeddingService({
      clock: deps.clock,
      ...(deps.limits ? { limits: deps.limits } : {})
    })
    this.stageClient = new ReviewStageClient({
      events: this.events,
      clock: deps.clock,
      ...(rawLogger ? { logger: rawLogger } : {}),
      ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
      ...(deps.setTimer ? { setTimer: deps.setTimer } : {}),
      ...(deps.clearTimer ? { clearTimer: deps.clearTimer } : {}),
      ...(deps.limits ? { limits: deps.limits } : {})
    })
  }

  private logRefusal(event: string, operation: string, refusal: Refusal, ctx: CorrelationContext & { requestId?: string; actor?: string }): void {
    if (!this.sink) return
    emitRefusal(this.sink, 'ai-tooling', event, operation, refusal, this.deps.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
    })
  }

  private logInfo(event: string, operation: string, ctx: CorrelationContext & { requestId?: string; actor?: string }, subject: string | undefined, detail: string): void {
    if (!this.sink) return
    emitInfo(this.sink, 'ai-tooling', event, operation, ctx, this.deps.clock, {
      ...(subject !== undefined ? { subject } : {}),
      detail
    })
  }

  private fail<T>(
    event: string,
    operation: string,
    name: Parameters<typeof refuse>[0],
    ctx: CorrelationContext & { requestId?: string; actor?: string },
    spec: { subject?: string; field?: string; detail?: string }
  ): Outcome<T> {
    const downstream = new Set([
      'Unauthenticated', 'EngineUnavailable', 'EngineError', 'ConflictError', 'ProviderError',
      'ProviderUnavailable', 'DocumentNotFound', 'FileNotFound', 'ProjectNotFound', 'AttributionInvalid', 'SearchQueryInvalid'
    ])
    const safeSpec = downstream.has(name) && spec.detail !== undefined && name !== 'ConflictError' && name !== 'AttributionInvalid'
      ? { ...spec, detail: 'operation failed' }
      : spec
    const out = refuse(name, ctx, safeSpec)
    this.logRefusal(event, operation, out.refusal, ctx)
    return out as Outcome<T>
  }

  private contextOf(ctx: Partial<ToolContext> | CorrelationContext | undefined): { readonly ctx: CorrelationContext & { requestId?: string; actor?: string }; readonly ok: boolean } {
    const raw: any = ctx ?? {}
    const corr = typeof raw.correlationId === 'string' && CORRELATION_RE.test(raw.correlationId) ? raw.correlationId : 'intelligence-handler'
    const valid = typeof raw.correlationId === 'string' && CORRELATION_RE.test(raw.correlationId)
    return {
      ok: valid,
      ctx: {
        correlationId: corr,
        ...(typeof raw.requestId === 'string' ? { requestId: raw.requestId } : {}),
        ...(typeof raw.actor === 'string' ? { actor: raw.actor } : {})
      }
    }
  }

  private closedArgs(
    args: unknown,
    allowed: readonly string[],
    required: readonly string[],
    ctx: CorrelationContext
  ): Outcome<Record<string, unknown>> {
    if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
    const allowedSet = new Set(allowed)
    for (const key of Object.keys(args)) {
      const shownKey = safeKeySegment(key)
      if (RESERVED_ARG_KEYS.has(key)) {
        return refuse('UnknownField', ctx, { field: `/${shownKey}`, detail: 'reserved authority/context/provenance key not allowed in business args' })
      }
      if (!allowedSet.has(key)) return refuse('UnknownField', ctx, { field: `/${shownKey}`, detail: 'unrecognized key' })
    }
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
        return refuse('MissingField', ctx, { field: `/${key}`, detail: 'required field missing' })
      }
    }
    let canonical: string
    try {
      canonical = canonicalJsonString(args)
      parseJsonStrict(canonical, { maxDepth: limitFrom(this.deps.limits, 'MAX_BLOCK_DEPTH'), pointer: '' })
    } catch (err) {
      if (err instanceof Error && /depth/i.test(err.message)) {
        return refuse('OversizeInput', ctx, { field: '/', detail: 'arguments exceed MAX_BLOCK_DEPTH' })
      }
      return refuse('InvalidArgument', ctx, { field: '/', detail: 'arguments must be canonical JSON' })
    }
    if (Buffer.byteLength(canonical, 'utf8') > limitFrom(this.deps.limits, 'MAX_TOOL_ARG_BYTES')) {
      return refuse('OversizeInput', ctx, { field: '/', detail: 'arguments exceed MAX_TOOL_ARG_BYTES' })
    }
    return ok(args)
  }

  private trustedOrigin(ctx: Partial<ToolContext> | undefined, cctx: CorrelationContext): Outcome<ChangeOrigin> {
    const origin = (ctx as { origin?: unknown } | undefined)?.origin
    if (origin === 'llm' || origin === 'mcp' || origin === 'human') return ok(origin)
    return refuse('NotAuthorized', cctx, { field: '/origin', detail: 'trusted origin required' })
  }

  private trustedAuthorship(ctx: Partial<ToolContext> | undefined, cctx: CorrelationContext): Outcome<Authorship> {
    const raw: any = ctx ?? {}
    const mapped = mapAuthorship({ kind: raw.kind, roles: raw.roles, transport: raw.transport })
    if (!mapped.ok) return refuse('NotAuthorized', cctx, { field: '/principal', detail: 'trusted principal required' })
    return mapped
  }

  private resolveStageDecision(
    tool: string,
    ctx: Partial<ToolContext> | undefined,
    origin: ChangeOrigin,
    cctx: CorrelationContext
  ): Outcome<'stage' | 'direct'> {
    const row = TOOL_BY_NAME.get(tool)
    const canonicalGated = Boolean(row && row.reviewGated && GATED_TOOLS.includes(tool))
    const applies = (APPLIES_TO_ORIGINS as readonly string[]).includes(origin)
    if (!canonicalGated || !applies) return ok('direct')
    const review: any = (ctx as { review?: any } | undefined)?.review
    const depEnabled = typeof this.deps.reviewRequired === 'boolean' ? this.deps.reviewRequired : undefined
    if (depEnabled === undefined && (review === undefined || review === null)) {
      return refuse('NotAuthorized', cctx, { field: '/review', detail: 'trusted review policy context required' })
    }
    if (depEnabled === true) return ok('stage')
    if (review !== undefined && review !== null) {
      if (typeof review !== 'object' || Array.isArray(review)) {
        return refuse('SchemaMismatch', cctx, { field: '/review', detail: 'malformed review metadata' })
      }
      if (review.policyEnabled === true || review.stageRequired === true) return ok('stage')
      if (review.policyEnabled !== false) {
        return refuse('SchemaMismatch', cctx, { field: '/review/policyEnabled', detail: 'malformed review metadata' })
      }
    }
    return ok('direct')
  }

  private actingPrincipalId(ctx: Partial<ToolContext> | undefined, fallbackTool: string): { readonly principalId: string; readonly transport: string; readonly tool: string } {
    const raw: any = ctx ?? {}
    const reviewAgent = raw.review?.actingAgent
    const principalId = typeof raw.actor === 'string' && raw.actor.length > 0
      ? raw.actor
      : typeof raw.principal === 'string' && raw.principal.length > 0
        ? raw.principal
        : typeof reviewAgent?.principalId === 'string' ? reviewAgent.principalId : ''
    const transport = typeof raw.transport === 'string' && raw.transport.length > 0
      ? raw.transport
      : typeof reviewAgent?.transport === 'string' ? reviewAgent.transport : ''
    const tool = typeof raw.tool === 'string' && raw.tool.length > 0
      ? raw.tool
      : typeof reviewAgent?.tool === 'string' && reviewAgent.tool.length > 0 ? reviewAgent.tool : fallbackTool
    return { principalId, transport, tool }
  }

  private async stageFactReview(input: {
    readonly event: string
    readonly operation: string
    readonly tool: string
    readonly projectId: string
    readonly wikiId: string
    readonly documentId: string
    readonly homeDocumentId: string
    readonly factKey: string
    readonly value: string
    readonly citations: readonly Citation[]
    readonly authorship: Authorship
    readonly resolvedNodes: readonly ResolvedNode[]
    readonly origin: ChangeOrigin
    readonly ctx: Partial<ToolContext> | undefined
    readonly cctx: CorrelationContext & { requestId?: string; actor?: string }
  }): Promise<Outcome<{ readonly kind: 'stage-result'; readonly result: import('../../shared/emerald/review.js').ReviewStageResult }> | Outcome<never>> {
    const principal = this.actingPrincipalId(input.ctx, input.tool)
    const candidate = buildFactReviewCandidate({
      tool: input.tool,
      projectId: input.projectId,
      wikiId: input.wikiId,
      documentId: input.documentId,
      homeDocumentId: input.homeDocumentId,
      factKey: input.factKey,
      value: input.value,
      citations: input.citations,
      authorship: input.authorship
    })
    const stageFence = activeFenceOf(input.ctx)
    let fenceBinding = undefined as ReturnType<typeof toAgentFenceReviewBinding> | undefined
    let fenceScope: AgentFenceScopeSnapshot | undefined
    if (stageFence) {
      fenceBinding = toAgentFenceReviewBinding(stageFence)
      fenceScope = {
        files: [...stageFence.policies.flatMap((p) => p.files), ...(stageFence.envelope?.files ?? [])],
        derived: [...stageFence.derived]
      }
    }
    const built = buildFactStageRequest({
      ...(fenceBinding !== undefined ? { fence: fenceBinding } : {}),
      ...(fenceScope !== undefined ? { fenceScope } : {}),
      projectId: input.projectId,
      wikiId: input.wikiId,
      tool: input.tool,
      origin: input.origin,
      principalId: principal.principalId,
      transport: principal.transport,
      correlationId: input.cctx.correlationId,
      ...(input.cctx.requestId !== undefined ? { requestId: input.cctx.requestId } : {}),
      candidate,
      resolvedNodes: input.resolvedNodes,
      clock: this.deps.clock,
      ...(this.deps.limits ? { limits: this.deps.limits } : {})
    })
    if (!built.ok) {
      return this.fail(input.event, input.operation, built.refusal.name, input.cctx, {
        ...(built.refusal.subject !== undefined ? { subject: built.refusal.subject } : {}),
        ...(built.refusal.field !== undefined ? { field: built.refusal.field } : {}),
        ...(built.refusal.detail !== undefined ? { detail: built.refusal.detail } : {})
      })
    }
    const staged = await this.stageClient.request(built.value.payload, input.cctx, built.value.targets)
    if (!staged.ok) {
      return this.fail(input.event, input.operation, staged.refusal.name, input.cctx, {
        ...(staged.refusal.subject !== undefined ? { subject: staged.refusal.subject } : {}),
        ...(staged.refusal.field !== undefined ? { field: staged.refusal.field } : {}),
        ...(staged.refusal.detail !== undefined ? { detail: staged.refusal.detail } : {})
      })
    }
    const result = staged.value
    this.logInfo(
      input.event,
      input.operation,
      input.cctx,
      result.reviewId,
      `review-required origin=${input.origin} tool=${input.tool} targets=${result.targets.length} highlights=${result.highlights.length} status=review-required`
    )
    return ok({ kind: 'stage-result', result })
  }

  async searchSemantic(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<SemanticSearchResult>> {
    const event = 'emerald.search.semantic'
    const { ok: ctxOk, ctx: cctx } = this.contextOf(ctx)
    if (!ctxOk) return this.fail(event, event, 'InvalidArgument', cctx, { field: '/correlationId', detail: 'valid correlationId required' })
    try {
      const validated = validateSearchArgs(args, cctx, this.deps.limits)
      if (!validated.ok) return this.fail(event, event, validated.refusal.name, cctx, { field: validated.refusal.field, detail: validated.refusal.detail })
      const searchFence = activeFenceOf(ctx)
      if (searchFence && !fenceWholeProjectRead(searchFence, validated.value.projectId)) {
        return this.fail(event, event, 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced semantic search requires whole-project read scope' })
      }
      const out = await runSemanticSearch({ store: this.deps.store, graph: this.deps.graph, ...(this.deps.limits ? { limits: this.deps.limits } : {}) }, validated.value, cctx)
      if (!out.ok) {
        return this.fail(event, event, out.refusal.name, cctx, {
          ...(out.refusal.subject !== undefined ? { subject: out.refusal.subject } : { subject: validated.value.projectId }),
          ...(out.refusal.field !== undefined ? { field: out.refusal.field } : {}),
          ...(out.refusal.detail !== undefined ? { detail: out.refusal.detail } : {})
        })
      }
      this.logInfo(event, event, cctx, validated.value.projectId, `mode=${validated.value.mode} hits=${out.value.hits.length} engine=${out.value.engine}${out.value.degraded ? ` degraded=${out.value.degraded}` : ''}`)
      return out
    } catch {
      return this.fail(event, event, 'InternalError', cctx, { detail: 'semantic search failed' })
    }
  }

  async queryAttribution(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<AttributionRecord[]>> {
    const event = 'emerald.attribution.query'
    const { ok: ctxOk, ctx: cctx } = this.contextOf(ctx)
    if (!ctxOk) return this.fail(event, event, 'InvalidArgument', cctx, { field: '/correlationId', detail: 'valid correlationId required' })
    const queryFence = activeFenceOf(ctx)
    if (queryFence && !fenceDerivedAllowed(queryFence, 'read', cctx)) return this.fail(event, event, 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced attribution read requires derived fact read scope' })
    try {
      const closed = this.closedArgs(args, ['projectId', 'evidenceKind', 'evidenceDocumentId', 'limit'], ['projectId'], cctx)
      if (!closed.ok) return this.fail(event, event, closed.refusal.name, cctx, { field: closed.refusal.field, detail: closed.refusal.detail })
      const a = closed.value
      const pid = validateId('project', a.projectId, cctx)
      if (!pid.ok) return this.fail(event, event, pid.refusal.name, cctx, { field: '/projectId', detail: pid.refusal.detail })
      if (a.evidenceKind !== undefined && !isValidEvidenceKind(a.evidenceKind)) {
        return this.fail(event, event, 'ValueOutOfRange', cctx, { field: '/evidenceKind', detail: 'unknown evidence kind' })
      }
      if (a.evidenceDocumentId !== undefined) {
        const did = validateId('document', a.evidenceDocumentId, cctx)
        if (!did.ok) return this.fail(event, event, did.refusal.name, cctx, { field: '/evidenceDocumentId', detail: did.refusal.detail })
      }
      let limit = limitFrom(this.deps.limits, 'MAX_SEARCH_TOP_K')
      if (a.limit !== undefined) {
        if (typeof a.limit !== 'number' || !Number.isInteger(a.limit) || a.limit < 1 || a.limit > limitFrom(this.deps.limits, 'MAX_SEARCH_TOP_K')) {
          return this.fail(event, event, 'ValueOutOfRange', cctx, { field: '/limit', detail: 'limit out of range' })
        }
        limit = a.limit
      }
      const project = await resolveProject(this.deps.store, pid.value, cctx)
      if (!project.ok) return this.fail(event, event, project.refusal.name, cctx, { subject: project.refusal.subject ?? pid.value, detail: project.refusal.detail })
      const pageSize = limitFrom(this.deps.limits, 'MAX_SEARCH_TOP_K')
      const maxScan = limitFrom(this.deps.limits, 'MAX_PROJECT_FILES')
      const allFacts: FactView[] = []
      const seenFactKeys = new Set<string>()
      let offset = 0
      let scannedPages = 0
      while (allFacts.length < maxScan && scannedPages <= Math.max(1, Math.ceil(maxScan / Math.max(1, pageSize)))) {
        scannedPages += 1
        let facts
        try {
          facts = await this.deps.store.readFacts({
            wikiId: project.value.wikiId,
            prefix: 'attribution:',
            limit: pageSize,
            ...(offset > 0 ? { offset } : {}),
            correlationId: cctx.correlationId
          })
        } catch {
          return this.fail(event, event, 'EngineError', cctx, { subject: pid.value, detail: 'fact read failed' })
        }
        if (!facts.ok) return this.fail(event, event, facts.refusal.name, cctx, { subject: facts.refusal.subject ?? pid.value, field: facts.refusal.field, detail: facts.refusal.detail })
        if (!Array.isArray(facts.value)) return this.fail(event, event, 'EngineError', cctx, { subject: pid.value, detail: 'malformed fact list' })
        if (facts.value.length > pageSize) {
          return this.fail(event, event, 'EngineError', cctx, { subject: pid.value, detail: 'fact list exceeds bound' })
        }
        let newCount = 0
        for (const fact of facts.value) {
          const key = typeof fact?.factKey === 'string' ? fact.factKey : ''
          if (key.length > 0 && seenFactKeys.has(key)) continue
          if (key.length > 0) seenFactKeys.add(key)
          newCount += 1
          allFacts.push(fact)
          if (allFacts.length >= maxScan) break
        }
        if (facts.value.length < pageSize || newCount === 0) break
        offset += facts.value.length
      }
      if (allFacts.length >= maxScan && seenFactKeys.size >= maxScan) {
        // Bound is enforced; if more facts may exist we cannot guarantee complete filtered results.
        // We stop at MAX_PROJECT_FILES scanned facts deterministically.
      }
      const records: Array<{ readonly factKey: string; readonly record: AttributionRecord }> = []
      for (const fact of allFacts) {
        const decoded = decodeAttributionRecord(fact, pid.value, cctx)
        if (!decoded.ok) {
          return this.fail(event, event, 'AttributionInvalid', cctx, {
            subject: decoded.refusal.subject ?? (typeof fact?.factKey === 'string' ? fact.factKey : pid.value),
            field: decoded.refusal.field,
            detail: decoded.refusal.detail
          })
        }
        const rec = decoded.value
        if (a.evidenceKind !== undefined && rec.evidenceKind !== a.evidenceKind) continue
        if (a.evidenceDocumentId !== undefined && rec.evidence.documentId !== a.evidenceDocumentId) continue
        records.push({ factKey: typeof fact.factKey === 'string' ? fact.factKey : rec.id, record: rec })
      }
      records.sort((x, y) =>
        (Date.parse(y.record.createdAt) - Date.parse(x.record.createdAt)) ||
        compareStrings(x.factKey, y.factKey))
      const bounded = records.slice(0, limit).map((r) => r.record)
      this.logInfo(event, event, cctx, pid.value, `records=${bounded.length} limit=${limit}`)
      return ok(bounded)
    } catch {
      return this.fail(event, event, 'InternalError', cctx, { detail: 'attribution query failed' })
    }
  }

  private validateFactPostcondition(
    event: string,
    fact: unknown,
    expected: {
      readonly wikiId: string
      readonly documentId: string
      readonly factKey: string
      readonly value: string
      readonly citations: readonly FactCitation[]
      readonly authorship: Authorship
    },
    cctx: CorrelationContext
  ): Outcome<FactView> {
    if (!isPlainObject(fact) || typeof fact.documentId !== 'string' || typeof fact.factKey !== 'string' ||
        typeof fact.value !== 'string' || typeof fact.revision !== 'number' || !Number.isInteger(fact.revision) || fact.revision < 0 ||
        !Array.isArray(fact.citations) || typeof fact.authorship !== 'string') {
      return this.fail(event, event, 'EngineError', cctx, { subject: expected.factKey, detail: 'fact postcondition shape mismatch' })
    }
    if (fact.documentId !== expected.documentId || fact.wikiId !== expected.wikiId || fact.factKey !== expected.factKey ||
        fact.value !== expected.value || fact.authorship !== expected.authorship) {
      return this.fail(event, event, 'EngineError', cctx, { subject: expected.factKey, detail: 'fact postcondition mismatch' })
    }
    const want = expected.citations.map((c) => `${c.documentId}\u0000${c.nodeId ?? ''}`).sort(compareStrings)
    const got: string[] = []
    for (const c of fact.citations as unknown[]) {
      if (!isPlainObject(c) || typeof c.documentId !== 'string') {
        return this.fail(event, event, 'EngineError', cctx, { subject: expected.factKey, detail: 'fact postcondition citation malformed' })
      }
      if (c.nodeId !== undefined && typeof c.nodeId !== 'string') {
        return this.fail(event, event, 'EngineError', cctx, { subject: expected.factKey, detail: 'fact postcondition citation malformed' })
      }
      got.push(`${c.documentId}\u0000${typeof c.nodeId === 'string' ? c.nodeId : ''}`)
    }
    got.sort(compareStrings)
    if (got.length !== want.length || got.some((v, i) => v !== want[i])) {
      return this.fail(event, event, 'EngineError', cctx, { subject: expected.factKey, detail: 'fact postcondition citations mismatch' })
    }
    return ok(fact as unknown as FactView)
  }

  private validateProposeArgs(args: unknown, cctx: CorrelationContext): Outcome<{
    readonly projectId: string
    readonly evidenceKind: 'spec' | 'feature' | 'request' | 'defect'
    readonly evidenceDocumentId: string
    readonly evidenceNodeId?: string
    readonly segmentDocumentId: string
    readonly segmentNodeId: string
    readonly rationale: string
  }> {
    const closed = this.closedArgs(args, ['projectId', 'evidence', 'segment', 'rationale'], ['projectId', 'evidence', 'segment', 'rationale'], cctx)
    if (!closed.ok) return closed as Outcome<never>
    const a = closed.value
    const pid = validateId('project', a.projectId, cctx)
    if (!pid.ok) return refuse(pid.refusal.name, cctx, { field: '/projectId', detail: pid.refusal.detail })
    const evidence = a.evidence
    if (!isPlainObject(evidence)) return refuse('InvalidArgument', cctx, { field: '/evidence', detail: 'expected object' })
    for (const key of Object.keys(evidence)) {
      if (!['kind', 'documentId', 'nodeId'].includes(key)) return refuse('UnknownField', cctx, { field: `/evidence/${safeKeySegment(key)}`, detail: 'unrecognized key' })
    }
    if (!Object.prototype.hasOwnProperty.call(evidence, 'kind') || evidence.kind === undefined) return refuse('MissingField', cctx, { field: '/evidence/kind', detail: 'required field missing' })
    if (!Object.prototype.hasOwnProperty.call(evidence, 'documentId') || evidence.documentId === undefined) return refuse('MissingField', cctx, { field: '/evidence/documentId', detail: 'required field missing' })
    if (!isValidEvidenceKind(evidence.kind)) return refuse('ValueOutOfRange', cctx, { field: '/evidence/kind', detail: 'unknown evidence kind' })
    const evDoc = validateId('document', evidence.documentId, cctx)
    if (!evDoc.ok) return refuse(evDoc.refusal.name, cctx, { field: '/evidence/documentId', detail: evDoc.refusal.detail })
    let evNode: string | undefined
    if (evidence.nodeId !== undefined) {
      if (typeof evidence.nodeId !== 'string' || evidence.nodeId.length === 0 || evidence.nodeId.length > 128) {
        return refuse('InvalidArgument', cctx, { field: '/evidence/nodeId', detail: 'invalid nodeId' })
      }
      evNode = evidence.nodeId
    }
    const segment = a.segment
    if (!isPlainObject(segment)) return refuse('InvalidArgument', cctx, { field: '/segment', detail: 'expected object' })
    for (const key of Object.keys(segment)) {
      if (!['documentId', 'nodeId'].includes(key)) return refuse('UnknownField', cctx, { field: `/segment/${safeKeySegment(key)}`, detail: 'unrecognized key' })
    }
    for (const key of ['documentId', 'nodeId'] as const) {
      if (!Object.prototype.hasOwnProperty.call(segment, key) || segment[key] === undefined) {
        return refuse('MissingField', cctx, { field: `/segment/${key}`, detail: 'required field missing' })
      }
    }
    const segDoc = validateId('document', segment.documentId, cctx)
    if (!segDoc.ok) return refuse(segDoc.refusal.name, cctx, { field: '/segment/documentId', detail: segDoc.refusal.detail })
    if (typeof segment.nodeId !== 'string' || segment.nodeId.length === 0 || segment.nodeId.length > 128) {
      return refuse('InvalidArgument', cctx, { field: '/segment/nodeId', detail: 'invalid nodeId' })
    }
    if (typeof a.rationale !== 'string') return refuse('InvalidArgument', cctx, { field: '/rationale', detail: 'rationale must be a string' })
    if (hasLoneSurrogate(a.rationale)) return refuse('InvalidArgument', cctx, { field: '/rationale', detail: 'rationale contains lone surrogate' })
    if (a.rationale.trim().length === 0) return refuse('InvalidArgument', cctx, { field: '/rationale', detail: 'rationale must be non-empty' })
    if (cpLength(a.rationale) > limitFrom(this.deps.limits, 'MAX_RATIONALE_CHARS')) {
      return refuse('OversizeInput', cctx, { field: '/rationale', detail: 'rationale exceeds MAX_RATIONALE_CHARS' })
    }
    return ok({
      projectId: pid.value,
      evidenceKind: evidence.kind as 'spec' | 'feature' | 'request' | 'defect',
      evidenceDocumentId: evDoc.value,
      ...(evNode !== undefined ? { evidenceNodeId: evNode } : {}),
      segmentDocumentId: segDoc.value,
      segmentNodeId: segment.nodeId,
      rationale: a.rationale
    })
  }

  async proposeAttribution(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<AttributionProposal | import('../../shared/emerald/review.js').ReviewStageResult>> {
    const event = 'emerald.attribution.propose'
    const { ok: ctxOk, ctx: cctx } = this.contextOf(ctx)
    if (!ctxOk) return this.fail(event, event, 'InvalidArgument', cctx, { field: '/correlationId', detail: 'valid correlationId required' })
    const proposeFence = activeFenceOf(ctx)
    if (proposeFence && (!fenceDerivedAllowed(proposeFence, 'read', cctx) || !fenceDerivedAllowed(proposeFence, 'write', cctx))) return this.fail(event, event, 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced attribution write requires derived fact read/write scope' })
    try {
      const parsed = this.validateProposeArgs(args, cctx)
      if (!parsed.ok) return this.fail(event, event, parsed.refusal.name, cctx, { field: parsed.refusal.field, detail: parsed.refusal.detail })
      const a = parsed.value
      const tctx = ctx as Partial<ToolContext>
      const origin = this.trustedOrigin(tctx, cctx)
      if (!origin.ok) return this.fail(event, event, origin.refusal.name, cctx, { field: origin.refusal.field, detail: origin.refusal.detail })
      const authorship = this.trustedAuthorship(tctx, cctx)
      if (!authorship.ok) return this.fail(event, event, authorship.refusal.name, cctx, { field: authorship.refusal.field, detail: authorship.refusal.detail })
      const project = await resolveProject(this.deps.store, a.projectId, cctx)
      if (!project.ok) return this.fail(event, event, project.refusal.name, cctx, { subject: project.refusal.subject ?? a.projectId, detail: project.refusal.detail })
      const files = await listProjectFiles(this.deps.store, project.value, cctx, this.deps.limits)
      if (!files.ok) return this.fail(event, event, files.refusal.name, cctx, { subject: files.refusal.subject ?? a.projectId, detail: files.refusal.detail })
      const segment = await resolveCitation(
        { store: this.deps.store, graph: this.deps.graph, ...(this.deps.limits ? { limits: this.deps.limits } : {}) },
        project.value,
        files.value,
        { documentId: a.segmentDocumentId, nodeId: a.segmentNodeId },
        cctx,
        { requireProjectSource: true, missingName: 'FileNotFound', unresolvedName: 'InvalidArgument', fieldPrefix: '/segment' }
      )
      if (!segment.ok) return this.fail(event, event, segment.refusal.name, cctx, { subject: segment.refusal.subject ?? a.segmentDocumentId, field: segment.refusal.field, detail: segment.refusal.detail })
      const evidence = await resolveCitation(
        { store: this.deps.store, graph: this.deps.graph, ...(this.deps.limits ? { limits: this.deps.limits } : {}) },
        project.value,
        files.value,
        { documentId: a.evidenceDocumentId, ...(a.evidenceNodeId !== undefined ? { nodeId: a.evidenceNodeId } : {}) },
        cctx,
        { missingName: 'DocumentNotFound', unresolvedName: 'AttributionInvalid', fieldPrefix: '/evidence' }
      )
      if (!evidence.ok) return this.fail(event, event, evidence.refusal.name, cctx, { subject: evidence.refusal.subject ?? a.evidenceDocumentId, field: evidence.refusal.field, detail: evidence.refusal.detail })
      const port = this.deps.attribution ?? createDeterministicAttributionAdapter()
      let candidatesRaw: Outcome<readonly { readonly citation: Citation; readonly score: number; readonly rationale: string; readonly citations: readonly Citation[] }[]>
      try {
        candidatesRaw = await port.proposeAttributions({
          evidenceText: evidence.value.text,
          evidence: evidence.value.citation,
          candidates: [{ citation: segment.value.citation, text: segment.value.text }],
          correlationId: cctx.correlationId
        })
      } catch {
        return this.fail(event, event, 'ProviderError', cctx, { subject: 'attribution', detail: 'attribution provider failed' })
      }
      if (!candidatesRaw.ok) return this.fail(event, event, candidatesRaw.refusal.name, cctx, { subject: candidatesRaw.refusal.subject ?? 'attribution', detail: candidatesRaw.refusal.detail })
      const allowedCitations = [segment.value.citation, evidence.value.citation]
      const validatedCandidates = validateAttributionCandidates(candidatesRaw.value, allowedCitations, cctx, { requireExactOneSegment: segment.value.citation })
      if (!validatedCandidates.ok) return this.fail(event, event, validatedCandidates.refusal.name, cctx, { subject: validatedCandidates.refusal.subject ?? 'attribution', field: validatedCandidates.refusal.field, detail: validatedCandidates.refusal.detail })
      const matching = validatedCandidates.value.find((cand) => cand.citation.documentId === segment.value.citation.documentId && cand.citation.nodeId === segment.value.citation.nodeId)!
      if (cpLength(matching.rationale) > limitFrom(this.deps.limits, 'MAX_RATIONALE_CHARS')) {
        return this.fail(event, event, 'OversizeInput', cctx, { field: '/rationale', detail: 'provider rationale exceeds MAX_RATIONALE_CHARS' })
      }
      const citations = dedupeCitations([segment.value.citation, evidence.value.citation])
      const factKey = deriveAttributionFactKey(a.projectId, evidence.value.citation, segment.value.citation)
      let createdAt: string
      try {
        const rawNow = this.deps.clock.now()
        const validNow = validateIsoUtc(rawNow, cctx, '/createdAt')
        if (!validNow.ok) return this.fail(event, event, 'InternalError', cctx, { detail: 'clock unavailable' })
        createdAt = new Date(Date.parse(rawNow)).toISOString()
      } catch {
        return this.fail(event, event, 'InternalError', cctx, { detail: 'clock unavailable' })
      }
      const encoded = encodeAttributionRecord({
        id: factKey,
        projectId: a.projectId,
        evidenceKind: a.evidenceKind,
        evidence: evidence.value.citation,
        segment: segment.value.citation,
        score: matching.score,
        rationale: matching.rationale,
        citations,
        authorship: authorship.value,
        createdAt
      })
      if (!encoded.ok) return this.fail(event, event, encoded.refusal.name, cctx, { subject: factKey, field: encoded.refusal.field, detail: encoded.refusal.detail })
      const value = encoded.value
      let existing
      try {
        existing = await this.deps.store.readFacts({ wikiId: project.value.wikiId, factKey, correlationId: cctx.correlationId })
      } catch {
        return this.fail(event, event, 'EngineError', cctx, { subject: factKey, detail: 'duplicate check failed' })
      }
      if (!existing.ok) return this.fail(event, event, existing.refusal.name, cctx, { subject: existing.refusal.subject ?? factKey, detail: existing.refusal.detail })
      if (!Array.isArray(existing.value)) return this.fail(event, event, 'EngineError', cctx, { subject: factKey, detail: 'malformed duplicate check result' })
      if (existing.value.length > 0) {
        return this.fail(event, event, 'ConflictError', cctx, { subject: factKey, field: '/factKey', detail: 'attribution fact already exists' })
      }
      const homeDocumentId = evidence.value.documentId
      const documentId = homeDocumentId
      const factCitations = toFactCitations(citations)
      const stageDecision = this.resolveStageDecision(event, tctx, origin.value, cctx)
      if (!stageDecision.ok) return this.fail(event, event, stageDecision.refusal.name, cctx, { field: stageDecision.refusal.field, detail: stageDecision.refusal.detail })
      if (stageDecision.value === 'stage') {
        const staged = await this.stageFactReview({
          event,
          operation: event,
          tool: event,
          projectId: a.projectId,
          wikiId: project.value.wikiId,
          documentId,
          homeDocumentId,
          factKey,
          value,
          citations,
          authorship: authorship.value,
          resolvedNodes: [segment.value, evidence.value],
          origin: origin.value,
          ctx: tctx,
          cctx
        })
        if (!staged.ok) return staged as Outcome<never>
        return ok(staged.value.result)
      }
      let created
      try {
        created = await this.deps.store.createFact({
          wikiId: project.value.wikiId,
          documentId,
          factKey,
          value,
          citations: factCitations,
          homeDocumentId,
          authorship: authorship.value,
          correlationId: cctx.correlationId
        })
      } catch {
        return this.fail(event, event, 'EngineError', cctx, { subject: factKey, detail: 'fact create failed' })
      }
      if (!created.ok) return this.fail(event, event, created.refusal.name, cctx, { subject: created.refusal.subject ?? factKey, field: created.refusal.field, detail: created.refusal.detail })
      const checkedFact = this.validateFactPostcondition(event, created.value, {
        wikiId: project.value.wikiId,
        documentId,
        factKey,
        value,
        citations: factCitations,
        authorship: authorship.value
      }, cctx)
      if (!checkedFact.ok) return checkedFact as Outcome<never>
      const fact = checkedFact.value
      emitEvent(this.events, 'emerald.attribution.updated', { projectId: a.projectId, factKey, documentId, tool: event }, { quiet: true })
      this.logInfo(event, event, cctx, factKey, `fact-created score=${matching.score} citations=${citations.length}`)
      return ok({ factKey, value, citations, fact: fact as FactView })
    } catch {
      return this.fail(event, event, 'InternalError', cctx, { detail: 'attribution proposal failed' })
    }
  }

  private validateCompileArgs(args: unknown, cctx: CorrelationContext): Outcome<{
    readonly projectId: string
    readonly factKey: string
    readonly value: string
    readonly citations: Citation[]
    readonly homeDocumentId?: string
  }> {
    const closed = this.closedArgs(args, ['projectId', 'factKey', 'value', 'citations', 'homeDocumentId'], ['projectId', 'factKey', 'value', 'citations'], cctx)
    if (!closed.ok) return closed as Outcome<never>
    const a = closed.value
    const pid = validateId('project', a.projectId, cctx)
    if (!pid.ok) return refuse(pid.refusal.name, cctx, { field: '/projectId', detail: pid.refusal.detail })
    if (typeof a.factKey !== 'string') return refuse('InvalidArgument', cctx, { field: '/factKey', detail: 'factKey must be a string' })
    if (hasLoneSurrogate(a.factKey)) return refuse('InvalidArgument', cctx, { field: '/factKey', detail: 'factKey contains lone surrogate' })
    if (a.factKey.trim().length === 0) return refuse('InvalidArgument', cctx, { field: '/factKey', detail: 'factKey must be non-empty' })
    if (cpLength(a.factKey) > limitFrom(this.deps.limits, 'MAX_FACT_KEY_CHARS')) {
      return refuse('OversizeInput', cctx, { field: '/factKey', detail: 'factKey exceeds MAX_FACT_KEY_CHARS' })
    }
    if (a.factKey.startsWith('attribution:')) {
      return refuse('InvalidArgument', cctx, { field: '/factKey', detail: 'attribution fact-key namespace is reserved' })
    }
    if (typeof a.value !== 'string') return refuse('InvalidArgument', cctx, { field: '/value', detail: 'value must be a string' })
    if (hasLoneSurrogate(a.value)) return refuse('InvalidArgument', cctx, { field: '/value', detail: 'value contains lone surrogate' })
    if (a.value.length === 0) return refuse('InvalidArgument', cctx, { field: '/value', detail: 'value must be non-empty' })
    if (Buffer.byteLength(a.value, 'utf8') > limitFrom(this.deps.limits, 'MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', cctx, { field: '/value', detail: 'value exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    if (!Array.isArray(a.citations) || a.citations.length === 0) {
      return refuse('InvalidArgument', cctx, { field: '/citations', detail: 'citations must be a non-empty array' })
    }
    if (a.citations.length > limitFrom(this.deps.limits, 'MAX_PROJECT_FILES')) {
      return refuse('OversizeInput', cctx, { field: '/citations', detail: 'citations exceed MAX_PROJECT_FILES' })
    }
    const citations: Citation[] = []
    for (let i = 0; i < a.citations.length; i += 1) {
      const raw = a.citations[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', cctx, { field: `/citations/${i}`, detail: 'expected citation object' })
      for (const key of Object.keys(raw)) {
        if (key !== 'documentId' && key !== 'nodeId') return refuse('UnknownField', cctx, { field: `/citations/${i}/${safeKeySegment(key)}`, detail: 'unrecognized key' })
      }
      if (!Object.prototype.hasOwnProperty.call(raw, 'documentId') || raw.documentId === undefined) {
        return refuse('MissingField', cctx, { field: `/citations/${i}/documentId`, detail: 'required field missing' })
      }
      if (!Object.prototype.hasOwnProperty.call(raw, 'nodeId') || raw.nodeId === undefined) {
        return refuse('MissingField', cctx, { field: `/citations/${i}/nodeId`, detail: 'required field missing' })
      }
      const did = validateId('document', raw.documentId, cctx)
      if (!did.ok) return refuse(did.refusal.name, cctx, { field: `/citations/${i}/documentId`, detail: did.refusal.detail })
      if (typeof raw.nodeId !== 'string' || raw.nodeId.length === 0 || raw.nodeId.length > 128) {
        return refuse('InvalidArgument', cctx, { field: `/citations/${i}/nodeId`, detail: 'invalid nodeId' })
      }
      citations.push({ documentId: did.value, nodeId: raw.nodeId })
    }
    let homeDocumentId: string | undefined
    if (a.homeDocumentId !== undefined) {
      const hid = validateId('document', a.homeDocumentId, cctx)
      if (!hid.ok) return refuse(hid.refusal.name, cctx, { field: '/homeDocumentId', detail: hid.refusal.detail })
      homeDocumentId = hid.value
    }
    return ok({
      projectId: pid.value,
      factKey: a.factKey,
      value: a.value,
      citations: dedupeCitations(citations),
      ...(homeDocumentId !== undefined ? { homeDocumentId } : {})
    })
  }

  async compileFact(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<FactView | import('../../shared/emerald/review.js').ReviewStageResult>> {
    const event = 'emerald.fact.compile'
    const { ok: ctxOk, ctx: cctx } = this.contextOf(ctx)
    if (!ctxOk) return this.fail(event, event, 'InvalidArgument', cctx, { field: '/correlationId', detail: 'valid correlationId required' })
    const compileFence = activeFenceOf(ctx)
    if (compileFence && (!fenceDerivedAllowed(compileFence, 'read', cctx) || !fenceDerivedAllowed(compileFence, 'write', cctx))) return this.fail(event, event, 'AgentFenceDenied', cctx, { field: 'fence', detail: 'fenced fact compile requires derived fact read/write scope' })
    try {
      const parsed = this.validateCompileArgs(args, cctx)
      if (!parsed.ok) return this.fail(event, event, parsed.refusal.name, cctx, { field: parsed.refusal.field, detail: parsed.refusal.detail })
      const a = parsed.value
      const tctx = ctx as Partial<ToolContext>
      const origin = this.trustedOrigin(tctx, cctx)
      if (!origin.ok) return this.fail(event, event, origin.refusal.name, cctx, { field: origin.refusal.field, detail: origin.refusal.detail })
      const authorship = this.trustedAuthorship(tctx, cctx)
      if (!authorship.ok) return this.fail(event, event, authorship.refusal.name, cctx, { field: authorship.refusal.field, detail: authorship.refusal.detail })
      const project = await resolveProject(this.deps.store, a.projectId, cctx)
      if (!project.ok) return this.fail(event, event, project.refusal.name, cctx, { subject: project.refusal.subject ?? a.projectId, detail: project.refusal.detail })
      const files = await listProjectFiles(this.deps.store, project.value, cctx, this.deps.limits)
      if (!files.ok) return this.fail(event, event, files.refusal.name, cctx, { subject: files.refusal.subject ?? a.projectId, detail: files.refusal.detail })
      const resolvedNodes: ResolvedNode[] = []
      const resolvedCitations: Citation[] = []
      for (let i = 0; i < a.citations.length; i += 1) {
        const citation = a.citations[i]!
        const resolved = await resolveCitation(
          { store: this.deps.store, graph: this.deps.graph, ...(this.deps.limits ? { limits: this.deps.limits } : {}) },
          project.value,
          files.value,
          citation,
          cctx,
          { missingName: 'DocumentNotFound', unresolvedName: 'InvalidArgument', fieldPrefix: `/citations/${i}` }
        )
        if (!resolved.ok) {
          return this.fail(event, event, resolved.refusal.name, cctx, {
            subject: resolved.refusal.subject ?? citation.documentId,
            field: resolved.refusal.field,
            detail: resolved.refusal.detail
          })
        }
        resolvedNodes.push(resolved.value)
        resolvedCitations.push(resolved.value.citation)
      }
      const homeDocumentId = a.homeDocumentId ?? resolvedCitations[0]!.documentId
      if (!resolvedNodes.some((n) => n.documentId === homeDocumentId)) {
        const homeResolved = await resolveCitation(
          { store: this.deps.store, graph: this.deps.graph, ...(this.deps.limits ? { limits: this.deps.limits } : {}) },
          project.value,
          files.value,
          { documentId: homeDocumentId },
          cctx,
          { missingName: 'DocumentNotFound', unresolvedName: 'InvalidArgument', fieldPrefix: '/homeDocumentId' }
        )
        if (!homeResolved.ok) {
          return this.fail(event, event, homeResolved.refusal.name, cctx, {
            subject: homeResolved.refusal.subject ?? homeDocumentId,
            field: homeResolved.refusal.field,
            detail: homeResolved.refusal.detail
          })
        }
        resolvedNodes.push(homeResolved.value)
      }
      let existing
      try {
        existing = await this.deps.store.readFacts({ wikiId: project.value.wikiId, factKey: a.factKey, correlationId: cctx.correlationId })
      } catch {
        return this.fail(event, event, 'EngineError', cctx, { subject: a.factKey, detail: 'duplicate check failed' })
      }
      if (!existing.ok) return this.fail(event, event, existing.refusal.name, cctx, { subject: existing.refusal.subject ?? a.factKey, detail: existing.refusal.detail })
      if (!Array.isArray(existing.value)) return this.fail(event, event, 'EngineError', cctx, { subject: a.factKey, detail: 'malformed duplicate check result' })
      if (existing.value.length > 0) {
        return this.fail(event, event, 'ConflictError', cctx, { subject: a.factKey, field: '/factKey', detail: 'fact key already exists' })
      }
      const citations = dedupeCitations(resolvedCitations)
      const factCitations = toFactCitations(citations)
      const stageDecision = this.resolveStageDecision(event, tctx, origin.value, cctx)
      if (!stageDecision.ok) return this.fail(event, event, stageDecision.refusal.name, cctx, { field: stageDecision.refusal.field, detail: stageDecision.refusal.detail })
      if (stageDecision.value === 'stage') {
        const staged = await this.stageFactReview({
          event,
          operation: event,
          tool: event,
          projectId: a.projectId,
          wikiId: project.value.wikiId,
          documentId: homeDocumentId,
          homeDocumentId,
          factKey: a.factKey,
          value: a.value,
          citations,
          authorship: authorship.value,
          resolvedNodes,
          origin: origin.value,
          ctx: tctx,
          cctx
        })
        if (!staged.ok) return staged as Outcome<never>
        return ok(staged.value.result)
      }
      let created
      try {
        created = await this.deps.store.createFact({
          wikiId: project.value.wikiId,
          documentId: homeDocumentId,
          factKey: a.factKey,
          value: a.value,
          citations: factCitations,
          homeDocumentId,
          authorship: authorship.value,
          correlationId: cctx.correlationId
        })
      } catch {
        return this.fail(event, event, 'EngineError', cctx, { subject: a.factKey, detail: 'fact create failed' })
      }
      if (!created.ok) return this.fail(event, event, created.refusal.name, cctx, { subject: created.refusal.subject ?? a.factKey, field: created.refusal.field, detail: created.refusal.detail })
      const checkedFact = this.validateFactPostcondition(event, created.value, {
        wikiId: project.value.wikiId,
        documentId: homeDocumentId,
        factKey: a.factKey,
        value: a.value,
        citations: factCitations,
        authorship: authorship.value
      }, cctx)
      if (!checkedFact.ok) return checkedFact as Outcome<never>
      const fact = checkedFact.value
      emitEvent(this.events, 'emerald.attribution.updated', { projectId: a.projectId, factKey: a.factKey, documentId: homeDocumentId, tool: event }, { quiet: true })
      this.logInfo(event, event, cctx, a.factKey, `fact-created citations=${citations.length}`)
      return ok(fact)
    } catch {
      return this.fail(event, event, 'InternalError', cctx, { detail: 'fact compile failed' })
    }
  }

  private handlerFor(tool: string): ToolHandler {
    if (tool === 'emerald.search.semantic') return async (args, ctx) => this.searchSemantic(args, ctx as unknown as ToolContext)
    if (tool === 'emerald.attribution.query') return async (args, ctx) => this.queryAttribution(args, ctx as unknown as ToolContext)
    if (tool === 'emerald.attribution.propose') return async (args, ctx) => this.proposeAttribution(args, ctx as unknown as ToolContext)
    return async (args, ctx) => this.compileFact(args, ctx as unknown as ToolContext)
  }

  private argSchemaFor(tool: string): Record<string, unknown> {
    if (tool === 'emerald.search.semantic') {
      return {
        projectId: { type: 'string', required: true, max: 128 },
        query: { type: 'string', required: true, max: limitFrom(this.deps.limits, 'MAX_SEARCH_QUERY_CHARS') },
        topK: { type: 'number', min: 1, max: limitFrom(this.deps.limits, 'MAX_SEARCH_TOP_K') },
        mode: { type: 'string', enum: [...SEARCH_MODES] }
      }
    }
    if (tool === 'emerald.attribution.query') {
      return {
        projectId: { type: 'string', required: true, max: 128 },
        evidenceKind: { type: 'string', enum: [...EVIDENCE_KINDS] },
        evidenceDocumentId: { type: 'string', max: 128 },
        limit: { type: 'number', min: 1, max: limitFrom(this.deps.limits, 'MAX_SEARCH_TOP_K') }
      }
    }
    if (tool === 'emerald.attribution.propose') {
      return {
        projectId: { type: 'string', required: true, max: 128 },
        evidence: {
          type: 'object',
          required: true,
          fields: {
            kind: { type: 'string', required: true, enum: [...EVIDENCE_KINDS] },
            documentId: { type: 'string', required: true, max: 128 },
            nodeId: { type: 'string', max: 128 }
          }
        },
        segment: {
          type: 'object',
          required: true,
          fields: {
            documentId: { type: 'string', required: true, max: 128 },
            nodeId: { type: 'string', required: true, max: 128 }
          }
        },
        rationale: { type: 'string', required: true, max: limitFrom(this.deps.limits, 'MAX_RATIONALE_CHARS') }
      }
    }
    return {
      projectId: { type: 'string', required: true, max: 128 },
      factKey: { type: 'string', required: true, max: limitFrom(this.deps.limits, 'MAX_FACT_KEY_CHARS') },
      value: { type: 'string', required: true, max: limitFrom(this.deps.limits, 'MAX_GRAPH_PAYLOAD_BYTES') },
      citations: {
        type: 'array',
        required: true,
        minItems: 1,
        maxItems: limitFrom(this.deps.limits, 'MAX_PROJECT_FILES'),
        items: {
          type: 'object',
          fields: {
            documentId: { type: 'string', required: true, max: 128 },
            nodeId: { type: 'string', required: true, max: 128 }
          }
        }
      },
      homeDocumentId: { type: 'string', max: 128 }
    }
  }

  registerTools(ctx: MainHalfCtx = {}): void {
    this.mainCtx = ctx
    const tools: ToolRegistration[] = []
    for (const tool of [
      'emerald.search.semantic',
      'emerald.attribution.query',
      'emerald.attribution.propose',
      'emerald.fact.compile'
    ] as const) {
      const row = TOOL_BY_NAME.get(tool)!
      tools.push({
        tool,
        internalName: `module:emerald-intelligence.${tool}`,
        group: row.group as never,
        mutates: row.mutates,
        uiAction: row.uiAction,
        minAiTier: row.minAiTier as never,
        reviewGated: row.reviewGated,
        argSchema: this.argSchemaFor(tool) as never,
        handler: this.handlerFor(tool)
      })
    }
    const declared = this.deps.catalog.declare({ module: 'emerald-intelligence', tools })
    this.declaration = declared
    if (!declared.ok) {
      if (this.sink) emitRefusal(this.sink, 'ai-tooling', 'register-tools', 'register-tools', declared.refusal, this.deps.clock)
    }
  }

  declared(): Outcome<unknown> | undefined { return this.declaration }
  embeddingCacheSize(): number { return this.embeddingService.cacheSize() }
  embeddingServiceRef(): IntelligenceEmbeddingService { return this.embeddingService }

  withdraw(): void {
    this.stageClient.withdraw()
    this.embeddingService.clear()
    this.mainCtx = undefined
  }

  voidSink(): LogSink | undefined { return this.sink }
}

void sha256
void redactRecord
