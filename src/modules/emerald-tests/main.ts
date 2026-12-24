import { createHash } from 'node:crypto'
import { limitValue, TOOL_BY_NAME } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { emitInfo, emitRefusal, redactRecord, type LogSink } from '../../shared/emerald/log.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdPort, type Outcome } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, ProjectHandle } from '../../shared/emerald/ports.js'
import { isPlainObject, validateId } from '../../shared/emerald/validate.js'
import type { ToolCatalogPort, ToolHandler, ToolRegistration, ToolContext } from '../../mcp/types.js'
import { evaluateAgentFenceDerivedScope, evaluateAgentFenceWholeProjectRead, type AgentFenceContext } from '../../shared/emerald/agent-fence.js'
import { isSufficientDebugSettings, resolveRunnerProfile, type RunnerProfileCatalog } from './profiles.js'
import {
  buildTestRunRecord,
  parseStoredRecord,
  selectMostRecentRun,
  validateRawRun,
  validateRawTrace,
  type LatestTestRunView,
  type TestRunRecord,
  type TestRunSummary
} from './metrics.js'
import { materializeSnapshot } from './snapshot.js'
import type { TestRunnerPort } from './runner.js'
import { emitEvent, isLogSink, subscribeEvent, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'

export interface TestRunReceipt {
  readonly documentId: string
  readonly revision: number
  readonly runId: string
  readonly status: TestRunRecord['status']
  readonly summary: TestRunSummary
  readonly debugSettingsKey: string
  readonly endedAt: string
  readonly correlationId: string
  readonly verification?: 'mismatch'
}

export interface ProjectHandleCache {
  get?(projectId: string): ProjectHandle | undefined
  set?(projectId: string, handle: ProjectHandle): void
  delete?(projectId: string): void
}

export interface EmeraldTestsModuleDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly runner: TestRunnerPort
  readonly catalog: ToolCatalogPort
  readonly profiles: RunnerProfileCatalog
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly logger?: RefusalLogger
  readonly log?: RefusalLogger
  readonly sandboxRoot?: string
  readonly projectHandles?: ProjectHandleCache
  readonly events?: EventBus
  readonly frameworks?: readonly string[]
  readonly limits?: LimitOverrides
}

export interface MainHalfCtx { readonly events?: EventBus }

const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier',
  'command', 'args', 'env', 'cwd', 'timeoutMs', 'shell', 'transform', 'transformSource', 'editSource', 'applyCoverageToSource'
])

function sha256(text: string): string { return createHash('sha256').update(text, 'utf8').digest('hex') }

function activeFenceOf(ctx: unknown): AgentFenceContext | undefined {
  const f = (ctx as { fence?: AgentFenceContext } | undefined)?.fence
  return f && f.active ? f : undefined
}

function fenceTestRunAllowed(fence: AgentFenceContext, access: 'read' | 'write', projectId: string, profileId: string | undefined, ctx: CorrelationContext): Outcome<true> {
  const whole = evaluateAgentFenceWholeProjectRead(fence, projectId, ctx)
  if (!whole.ok) return whole as Outcome<never>
  if (!whole.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'fence', detail: 'fenced test-run requires whole-project read scope' })
  const allowed = evaluateAgentFenceDerivedScope(fence, { kind: 'derived-document', access, documentType: 'test-run', ...(profileId ? { profileId } : {}) }, ctx)
  if (!allowed.ok) return allowed as Outcome<never>
  if (!allowed.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'fence', detail: 'fenced test-run scope denied' })
  return ok(true)
}

export class EmeraldTestsModule {
  private readonly deps: EmeraldTestsModuleDeps
  private readonly sink: LogSink | undefined
  private readonly handleCache = new Map<string, ProjectHandle>()
  private readonly activeProfiles = new Set<string>()
  private readonly activeRuns = new Map<string, string>()
  private declaration: Outcome<unknown> | undefined
  private mainCtx: MainHalfCtx | undefined

  constructor(deps: EmeraldTestsModuleDeps) {
    this.deps = deps
    const rawLogger: any = deps.logger ?? deps.log
    if (rawLogger && isLogSink(rawLogger)) this.sink = rawLogger
    else if (rawLogger && typeof rawLogger.emit === 'function') {
      this.sink = {
        write(record) {
          try {
            rawLogger.emit('test-instrumentation', record.event, record.operation,
              { name: record.refusal ?? 'InternalError', correlationId: record.correlationId, ...(record.subject !== undefined ? { subject: record.subject } : {}), ...(record.field !== undefined ? { field: record.field } : {}), ...(record.detail !== undefined ? { detail: record.detail } : {}) },
              { ...(record.subject !== undefined ? { subject: record.subject } : {}), ...(record.field !== undefined ? { field: record.field } : {}), ...(record.requestId !== undefined ? { requestId: record.requestId } : {}), ...(record.actor !== undefined ? { actor: record.actor } : {}) })
          } catch { /* ignore */ }
        }
      }
    } else this.sink = undefined
  }

  private limit(key: string): number {
    const override = this.deps.limits?.[key]
    if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
    return limitValue(key)
  }

  private logRefusal(event: string, operation: string, refusal: ReturnType<typeof refuse>['refusal'], ctx: CorrelationContext & { requestId?: string; actor?: string }): void {
    if (!this.sink) return
    emitRefusal(this.sink, 'test-instrumentation', event, operation, refusal, this.deps.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
    })
  }

  private fail<T>(event: string, operation: string, name: Parameters<typeof refuse>[0], ctx: CorrelationContext & { requestId?: string; actor?: string }, spec: { subject?: string; field?: string; detail?: string }): Outcome<T> {
    const downstream = new Set(['Unauthenticated', 'EngineUnavailable', 'EngineError', 'ConflictError', 'ProviderError', 'ProviderUnavailable', 'DocumentNotFound', 'FileNotFound', 'ProjectNotFound'])
    const safeSpec = downstream.has(name)
      ? { ...spec, detail: 'operation failed' }
      : spec
    const out = refuse(name, ctx, safeSpec)
    this.logRefusal(event, operation, out.refusal, ctx)
    return out as Outcome<T>
  }

  private closed(args: unknown, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext): Outcome<Record<string, unknown>> {
    if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
    const allowedSet = new Set(allowed)
    for (const key of Object.keys(args)) {
      if (RESERVED_ARG_KEYS.has(key)) return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'reserved/injection key not allowed in business args' })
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

  private corrCtx(ctx: Partial<ToolContext> | CorrelationContext | undefined): CorrelationContext & { requestId?: string; actor?: string; principal?: string } {
    const raw: any = ctx ?? {}
    const correlationId = typeof raw.correlationId === 'string' && /^[A-Za-z0-9._:-]{8,128}$/.test(raw.correlationId) ? raw.correlationId : 'tests-handler'
    return {
      correlationId,
      ...(typeof raw.requestId === 'string' ? { requestId: raw.requestId } : {}),
      ...(typeof raw.actor === 'string' ? { actor: raw.actor } : {}),
      ...(typeof raw.principal === 'string' ? { principal: raw.principal } : {})
    }
  }

  private cacheGet(projectId: string): ProjectHandle | undefined {
    const custom = this.deps.projectHandles
    if (custom && typeof custom.get === 'function') {
      try { return custom.get(projectId) } catch { /* ignore */ }
    }
    return this.handleCache.get(projectId)
  }

  private cacheSet(projectId: string, handle: ProjectHandle): void {
    this.handleCache.set(projectId, handle)
    const custom = this.deps.projectHandles
    if (custom && typeof custom.set === 'function') {
      try { custom.set(projectId, handle) } catch { /* ignore */ }
    }
  }

  private async resolveProject(projectId: string, ctx: CorrelationContext): Promise<Outcome<ProjectHandle>> {
    const cached = this.cacheGet(projectId)
    if (cached) return ok(cached)
    const fetched = await this.deps.store.getProject({ projectId, correlationId: ctx.correlationId })
    if (!fetched.ok) return fetched
    this.cacheSet(projectId, fetched.value)
    return fetched
  }

  async runTests(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<TestRunReceipt>> {
    const cctx = this.corrCtx(ctx)
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(cctx.correlationId) || cctx.correlationId === 'tests-handler') {
      return this.fail('tests.run', 'tests.run', 'InvalidArgument', { ...cctx, correlationId: 'tests-handler' }, { field: '/correlationId', detail: 'valid correlationId required' })
    }
    let snapCleanup: (() => Promise<void>) | undefined
    let runToken: string | undefined
    let profileIdForLock: string | undefined
    let acquiredProfileLock = false
    try {
      const closed = this.closed(args, ['projectId', 'profileId'], ['projectId', 'profileId'], cctx)
      if (!closed.ok) return this.fail('tests.run', 'tests.run', closed.refusal.name, cctx, { field: closed.refusal.field, detail: closed.refusal.detail })
      const a = closed.value
      const pid = validateId('project', a.projectId, cctx)
      if (!pid.ok) return this.fail('tests.run', 'tests.run', pid.refusal.name, cctx, { subject: 'project', field: '/projectId', detail: pid.refusal.detail })
      if (typeof a.profileId !== 'string' || a.profileId.length === 0 || a.profileId.length > 128) {
        return this.fail('tests.run', 'tests.run', 'InvalidArgument', cctx, { subject: 'profile', field: '/profileId' })
      }
      const profileId = a.profileId
      const runFence = activeFenceOf(ctx)
      if (runFence) {
        const allowedRun = fenceTestRunAllowed(runFence, 'write', pid.value, profileId, cctx)
        if (!allowedRun.ok) return this.fail('tests.run', 'tests.run', allowedRun.refusal.name, cctx, { subject: profileId, field: 'fence', detail: 'fenced test-run denied' })
      }
      const profile = await resolveRunnerProfile(this.deps.profiles, profileId, cctx, this.deps.frameworks)
      if (!profile.ok) {
        const event = profile.refusal.name === 'UnsupportedEdit' || profile.refusal.name === 'OperationUnsupported' ? 'tests.run' : 'tests.run'
        return this.fail(event, 'tests.run', profile.refusal.name, cctx, { subject: profile.refusal.subject ?? profileId, field: profile.refusal.field, detail: profile.refusal.detail })
      }
      if (this.activeProfiles.has(profileId)) {
        return this.fail('tests.run', 'tests.run', 'ConflictError', cctx, { subject: profileId, field: '/profileId', detail: 'a run is already active for this profile' })
      }
      this.activeProfiles.add(profileId)
      profileIdForLock = profileId
      acquiredProfileLock = true
      const project = await this.resolveProject(pid.value, cctx)
      if (!project.ok) return this.fail('tests.run', 'tests.run', project.refusal.name, cctx, { subject: project.refusal.subject ?? pid.value, field: project.refusal.field, detail: project.refusal.detail })
      const snapshot = await materializeSnapshot(project.value.wikiId, {
        store: this.deps.store,
        graph: this.deps.graph,
        correlationId: cctx.correlationId,
        ...(this.deps.sandboxRoot !== undefined ? { sandboxRoot: this.deps.sandboxRoot } : {})
      })
      if (!snapshot.ok) {
        const event = snapshot.refusal.name === 'Unauthenticated' ? 'tests.run' : 'tests.snapshot'
        return this.fail(event, 'tests.run', snapshot.refusal.name, cctx, { subject: snapshot.refusal.subject ?? pid.value, field: snapshot.refusal.field, detail: snapshot.refusal.detail })
      }
      snapCleanup = snapshot.value.cleanup
      const raw = await this.deps.runner.runTests({
        profile: profile.value,
        sandboxDir: snapshot.value.dir,
        files: snapshot.value.files,
        correlationId: cctx.correlationId
      })
      if (!raw.ok) return this.fail('tests.run', 'tests.run', raw.refusal.name, cctx, { subject: raw.refusal.subject ?? profileId, field: raw.refusal.field, detail: raw.refusal.detail })
      const run = validateRawRun(raw.value, snapshot.value.files, cctx)
      if (!run.ok) return this.fail('tests.run', 'tests.run', run.refusal.name, cctx, { subject: run.refusal.subject ?? profileId, field: run.refusal.field, detail: run.refusal.detail })
      runToken = run.value.runToken
      this.activeRuns.set(profileId, runToken)
      const trace = await this.deps.runner.collectLineTrace({ runToken, correlationId: cctx.correlationId })
      if (!trace.ok) return this.fail('tests.collect', 'tests.collect', trace.refusal.name, cctx, { subject: trace.refusal.subject ?? profileId, field: trace.refusal.field, detail: trace.refusal.detail })
      const events = validateRawTrace(trace.value, run.value, snapshot.value.files, cctx)
      if (!events.ok) return this.fail('tests.collect', 'tests.collect', events.refusal.name, cctx, { subject: events.refusal.subject ?? profileId, field: events.refusal.field, detail: events.refusal.detail })
      const runId = `run-${this.deps.ids.mint('document')}`
      const record = buildTestRunRecord({
        runId,
        projectId: pid.value,
        wikiId: project.value.wikiId,
        profile: profile.value,
        raw: run.value,
        events: events.value,
        snapshot: snapshot.value.files,
        clock: this.deps.clock,
        ctx: cctx
      })
      if (!record.ok) return this.fail('tests.run', 'tests.run', record.refusal.name, cctx, { subject: runId, field: record.refusal.field, detail: record.refusal.detail })
      let payload: string
      try { payload = canonicalJsonString(record.value) } catch { return this.fail('tests.run', 'tests.run', 'InvalidArgument', cctx, { subject: runId, detail: 'record not canonical JSON' }) }
      if (Buffer.byteLength(payload, 'utf8') > this.limit('MAX_GRAPH_PAYLOAD_BYTES')) {
        return this.fail('tests.run', 'tests.run', 'OversizeInput', cctx, { subject: runId, field: '/payload', detail: 'record payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      const title = `Test run ${runId}`
      if (title.length > limitValue('MAX_TITLE_CHARS')) {
        return this.fail('tests.run', 'tests.run', 'OversizeInput', cctx, { subject: runId, field: '/title', detail: 'title exceeds MAX_TITLE_CHARS' })
      }
      const profileTag = `profile:${profileId}`
      const settingsTag = `debug-settings:${record.value.debugSettingsKey}`
      const tags = [profileTag, settingsTag]
      const written = await this.deps.store.writeDerivedDocument({
        wikiId: project.value.wikiId,
        documentType: 'test-run',
        title,
        tags,
        payload,
        correlationId: cctx.correlationId
      })
      if (!written.ok) return this.fail('tests.run', 'tests.run', written.refusal.name, cctx, { subject: written.refusal.subject ?? runId, field: written.refusal.field, detail: written.refusal.detail })
      const receipt = written.value as any
      if (!isPlainObject(receipt) || typeof receipt.documentId !== 'string' || receipt.documentId.length === 0 || receipt.documentId.length > 128 ||
          typeof receipt.revision !== 'number' || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 ||
          (receipt.status !== 'created' && receipt.status !== 'reconciled') ||
          typeof receipt.payloadSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.payloadSha256) ||
          typeof receipt.title !== 'string' || receipt.title.length === 0 || receipt.title.length > limitValue('MAX_TITLE_CHARS') ||
          !Array.isArray(receipt.tags) || receipt.tags.length > 64 || receipt.tags.some((t: unknown) => typeof t !== 'string' || t.length === 0 || t.length > 128)) {
        return this.fail('tests.run', 'tests.run', 'EngineError', cctx, { subject: runId, detail: 'malformed derived write receipt' })
      }
      let verification: 'mismatch' | undefined
      const expectedDigest = sha256(payload)
      const requiredBridgeTags = ['emerald', 'emerald:doc:test-run', `emerald:project:${pid.value}`]
      const allowedTags = new Set([...requiredBridgeTags, profileTag, settingsTag])
      const receiptTags = receipt.tags as string[]
      const nonceTags = receiptTags.filter((t: string) => t.startsWith('emerald:nonce:'))
      const unexpectedTags = receiptTags.filter((t: string) => !allowedTags.has(t) && !t.startsWith('emerald:nonce:'))
      const tagsOk = requiredBridgeTags.every((t) => receiptTags.includes(t)) &&
        receiptTags.includes(profileTag) && receiptTags.includes(settingsTag) &&
        nonceTags.length <= 1 && unexpectedTags.length === 0
      if (receipt.payloadSha256 !== expectedDigest || receipt.title !== title || !tagsOk) {
        verification = 'mismatch'
        if (this.sink) {
          try {
            this.sink.write(redactRecord({
              level: 'warn', subsystem: 'test-instrumentation', event: 'tests.run', operation: 'tests.run',
              correlationId: cctx.correlationId, at: this.deps.clock.now(), subject: receipt.documentId,
              ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
              ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}),
              detail: 'derived write receipt verification mismatch'
            }))
          } catch { /* ignore */ }
        }
      }
      emitEvent(this.deps.events ?? this.mainCtx?.events, 'emerald.tests.completed', {
        documentId: receipt.documentId,
        revision: receipt.revision,
        runId,
        status: record.value.status,
        summary: record.value.summary
      }, { quiet: true })
      if (this.sink) {
        emitInfo(this.sink, 'test-instrumentation', 'tests.run', 'tests.run', cctx, this.deps.clock, {
          subject: receipt.documentId,
          detail: `runId=${runId} status=${record.value.status} tests=${record.value.summary.totalTests} lines=${record.value.summary.totalLineRows} revision=${receipt.revision}`
        })
      }
      const out: TestRunReceipt = {
        documentId: receipt.documentId,
        revision: receipt.revision,
        runId,
        status: record.value.status,
        summary: record.value.summary,
        debugSettingsKey: record.value.debugSettingsKey,
        endedAt: record.value.endedAt,
        correlationId: cctx.correlationId,
        ...(verification !== undefined ? { verification } : {})
      }
      return ok(out)
    } catch {
      return this.fail('tests.run', 'tests.run', 'InternalError', cctx, { detail: 'internal failure' })
    } finally {
      if (acquiredProfileLock && profileIdForLock) this.activeProfiles.delete(profileIdForLock)
      if (runToken) this.activeRuns.delete(runToken)
      if (snapCleanup) { try { await snapCleanup() } catch { /* ignore */ } }
    }
  }

  async latestTests(args: unknown, ctx: Partial<ToolContext> | CorrelationContext = {}): Promise<Outcome<LatestTestRunView>> {
    const cctx = this.corrCtx(ctx)
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(cctx.correlationId) || cctx.correlationId === 'tests-handler') {
      return this.fail('tests.latest', 'tests.latest', 'InvalidArgument', { ...cctx, correlationId: 'tests-handler' }, { field: '/correlationId', detail: 'valid correlationId required' })
    }
    try {
      const closed = this.closed(args, ['projectId', 'profileId'], ['projectId'], cctx)
      if (!closed.ok) return this.fail('tests.latest', 'tests.latest', closed.refusal.name, cctx, { field: closed.refusal.field, detail: closed.refusal.detail })
      const a = closed.value
      const pid = validateId('project', a.projectId, cctx)
      if (!pid.ok) return this.fail('tests.latest', 'tests.latest', pid.refusal.name, cctx, { subject: 'project', field: '/projectId', detail: pid.refusal.detail })
      let profileId: string | undefined
      if (a.profileId !== undefined) {
        if (typeof a.profileId !== 'string' || a.profileId.length === 0 || a.profileId.length > 128) {
          return this.fail('tests.latest', 'tests.latest', 'InvalidArgument', cctx, { subject: 'profile', field: '/profileId' })
        }
        profileId = a.profileId
      }
      const latestFence = activeFenceOf(ctx)
      if (latestFence) {
        const allowedLatest = fenceTestRunAllowed(latestFence, 'read', pid.value, profileId, cctx)
        if (!allowedLatest.ok) return this.fail('tests.latest', 'tests.latest', allowedLatest.refusal.name, cctx, { subject: profileId ?? pid.value, field: 'fence', detail: 'fenced test-run denied' })
      }
      const project = await this.resolveProject(pid.value, cctx)
      if (!project.ok) return this.fail('tests.latest', 'tests.latest', project.refusal.name, cctx, { subject: project.refusal.subject ?? pid.value, field: project.refusal.field, detail: project.refusal.detail })
      const records: Array<{ documentId: string; revision: number; record: TestRunRecord }> = []
      const pageLimit = limitValue('MAX_SEARCH_TOP_K')
      const maxPages = limitValue('MAX_PROJECT_FILES')
      let offset = 0
      let exhausted = false
      for (let page = 0; page < maxPages; page += 1) {
        const read = await this.deps.store.readDerivedDocuments({
          wikiId: project.value.wikiId,
          documentType: 'test-run',
          ...(profileId !== undefined ? { tags: [`profile:${profileId}`] } : {}),
          limit: pageLimit,
          offset,
          correlationId: cctx.correlationId
        })
        if (!read.ok) return this.fail('tests.latest', 'tests.latest', read.refusal.name, cctx, { subject: read.refusal.subject ?? pid.value, field: read.refusal.field, detail: read.refusal.detail })
        if (read.value.items.length === 0 && read.value.hasMore) {
          return this.fail('tests.latest', 'tests.latest', 'EngineError', cctx, { subject: pid.value, detail: 'malformed derived document page' })
        }
        for (const item of read.value.items) {
          const parsed = parseStoredRecord(item.payload, cctx)
          if (!parsed.ok) return this.fail('tests.latest', 'tests.latest', parsed.refusal.name, cctx, { subject: parsed.refusal.subject ?? item.documentId, field: parsed.refusal.field, detail: parsed.refusal.detail })
          if (parsed.value.projectId !== pid.value || parsed.value.wikiId !== project.value.wikiId) {
            return this.fail('tests.latest', 'tests.latest', 'SchemaMismatch', cctx, { subject: item.documentId, field: '/projectId', detail: 'stored test-run project/wiki mismatch' })
          }
          if (!isSufficientDebugSettings(parsed.value.debugSettings)) continue
          if (profileId !== undefined && parsed.value.profileId !== profileId) continue
          records.push({ documentId: item.documentId, revision: item.revision, record: parsed.value })
        }
        if (!read.value.hasMore) { exhausted = true; break }
        offset += read.value.items.length
      }
      if (!exhausted && records.length === 0) {
        return this.fail('tests.latest', 'tests.latest', 'TooManyFiles', cctx, { subject: 'MAX_PROJECT_FILES', detail: 'latest pagination exceeded MAX_PROJECT_FILES pages' })
      }
      const selected = selectMostRecentRun(records, profileId)
      if (!selected.ok) {
        if (selected.refusal.name === 'TestRunNotFound') {
          const subject = profileId !== undefined ? `${pid.value}/${profileId}` : pid.value
          const out = refuse('TestRunNotFound', cctx, { subject, detail: selected.refusal.detail })
          if (this.sink) {
            emitRefusal(this.sink, 'test-instrumentation', 'tests.latest', 'tests.latest', out.refusal, this.deps.clock, {
              ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
              ...(cctx.actor !== undefined ? { actor: cctx.actor } : {})
            })
          }
          return out
        }
        return this.fail('tests.latest', 'tests.latest', selected.refusal.name, cctx, { detail: selected.refusal.detail })
      }
      if (this.sink) {
        emitInfo(this.sink, 'test-instrumentation', 'tests.latest', 'tests.latest', cctx, this.deps.clock, {
          subject: selected.value.documentId,
          detail: `runId=${selected.value.record.runId} revision=${selected.value.revision}`
        })
      }
      return selected
    } catch {
      return this.fail('tests.latest', 'tests.latest', 'InternalError', cctx, { detail: 'internal failure' })
    }
  }

  private handlerFor(tool: string): ToolHandler {
    if (tool === 'emerald.tests.run') return async (args, ctx) => this.runTests(args, ctx as unknown as ToolContext)
    return async (args, ctx) => this.latestTests(args, ctx as unknown as ToolContext)
  }

  registerTools(ctx: MainHalfCtx): void {
    this.mainCtx = ctx
    const tools: ToolRegistration[] = []
    for (const tool of ['emerald.tests.run', 'emerald.tests.latest'] as const) {
      const row = TOOL_BY_NAME.get(tool)!
      tools.push({
        tool,
        internalName: `module:emerald-tests.${tool}`,
        group: row.group as never,
        mutates: row.mutates,
        uiAction: row.uiAction,
        minAiTier: row.minAiTier as never,
        argSchema: tool === 'emerald.tests.run'
          ? { projectId: { type: 'string', required: true, max: 128 }, profileId: { type: 'string', required: true, max: 128 } }
          : { projectId: { type: 'string', required: true, max: 128 }, profileId: { type: 'string', max: 128 } },
        handler: this.handlerFor(tool)
      })
    }
    const declared = this.deps.catalog.declare({ module: 'emerald-tests', tools })
    this.declaration = declared
    if (!declared.ok && this.sink) emitRefusal(this.sink, 'test-instrumentation', 'register-tools', 'register-tools', declared.refusal, this.deps.clock)
    const events = ctx.events ?? this.deps.events
    if (events) {
      subscribeEvent(events, 'emerald.project.changed', (payload) => {
        try {
          if (isPlainObject(payload) && typeof payload.projectId === 'string' && typeof payload.wikiId === 'string') {
            this.cacheSet(payload.projectId, {
              projectId: payload.projectId,
              wikiId: payload.wikiId,
              manifestDocumentId: typeof payload.manifestDocumentId === 'string' ? payload.manifestDocumentId : '',
              revision: typeof payload.revision === 'number' ? payload.revision : 0,
              name: typeof payload.name === 'string' ? payload.name : payload.projectId
            })
          }
        } catch { /* ignore */ }
      })
    }
  }

  declared(): Outcome<unknown> | undefined { return this.declaration }
  withdraw(): void {
    this.activeProfiles.clear()
    this.activeRuns.clear()
    this.handleCache.clear()
    this.mainCtx = undefined
  }
}
