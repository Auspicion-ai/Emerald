import { createHash } from 'node:crypto'
import { isRefusalName, limitValue } from '../shared/emerald/canonical.js'
import { canonicalJsonString, parseStructuredValue } from '../shared/emerald/canonical-json.js'
import { emitRefusal, redactDetail, type LogSink } from '../shared/emerald/log.js'
import type {
  ApproveNewSourceDocumentInput,
  ApprovePendingFactInput,
  ApproveStagedBatchInput,
  BatchReceipt,
  ChangeBatch,
  CodeStorePort,
  CommitBatchInput,
  CommitFileInput,
  CommitReceipt,
  CreateFactInput,
  CreateSourceDocumentInput,
  DerivedDocumentView,
  DocumentNodeView,
  FactCitation,
  FactView,
  FileDocumentView,
  FileSummary,
  GetFileInput,
  ListFilesInput,
  NewSourceDocumentReceipt,
  OpenProjectInput,
  ProjectHandle,
  ProjectSummary,
  ReadDerivedDocumentsInput,
  ReadFactsInput,
  StoreQueryInput,
  StoreQueryResult,
  SubscribeInput,
  WriteDerivedDocumentInput,
  FencedProjectionView
} from '../shared/emerald/ports.js'
import { ok, refuse, type Authorship, type ClockPort, type CorrelationContext, type InvocationHandle, type Outcome, type Refusal } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import { validateApproveStagedDeletionInput, validateStagedDeletionReceipt } from '../shared/emerald/git.js'
import { validateGraph } from '../code-graph/validate.js'
import type { SourceFileGraph } from '../code-graph/schema.js'
import { normalizeAttestation, normalizeQueryCitation, validateQueryFilters } from './validate-query.js'
import { normalizeLoopbackOrigin } from './engine.js'

export type BridgeRoute =
  | '/emerald-store/health'
  | '/emerald-store/open-project'
  | '/emerald-store/get-project'
  | '/emerald-store/list-projects'
  | '/emerald-store/list-files'
  | '/emerald-store/get-file'
  | '/emerald-store/get-fenced-file'
  | '/emerald-store/get-files'
  | '/emerald-store/read-document-node'
  | '/emerald-store/create-source-document'
  | '/emerald-store/delete-source-document'
  | '/emerald-store/commit-file'
  | '/emerald-store/commit-batch'
  | '/emerald-store/approve-new-source-document'
  | '/emerald-store/approve-staged-batch'
  | '/emerald-store/approve-staged-deletion'
  | '/emerald-store/approve-pending-fact'
  | '/emerald-store/changes'
  | '/emerald-store/query'
  | '/emerald-store/facts'
  | '/emerald-store/create-fact'
  | '/emerald-store/derived-documents/write'
  | '/emerald-store/derived-documents/read'

export interface BridgeCallContext extends CorrelationContext {
  readonly invocation?: InvocationHandle
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface BridgeClient {
  post<T>(route: BridgeRoute, body: unknown, ctx: BridgeCallContext): Promise<Outcome<T>>
}

export interface HttpBridgeClientOptions {
  readonly baseUrl: string
  readonly headers?: () => Record<string, string>
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
}

const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
const AUTHORSHIPS = new Set<string>(['Agent', 'Operator', 'User'])
const HEX64 = /^[0-9a-f]{64}$/
const DECIMAL = /^(0|[1-9][0-9]{0,15})$/
const RESERVED_TAGS = ['emerald', 'emerald:doc:', 'emerald:project:', 'emerald:path:', 'emerald:nonce:']



export function createHttpBridgeClient(opts: HttpBridgeClientOptions): BridgeClient {
  const doFetch = opts.fetchImpl ?? fetch
  const origin = normalizeLoopbackOrigin(opts.baseUrl)
  return {
    async post<T>(route: BridgeRoute, body: unknown, ctx: BridgeCallContext) {
      if (!origin) return refuse('InvalidArgument', ctx, { field: 'baseUrl', detail: 'bridge endpoint must be loopback HTTP origin' })
      const controller = new AbortController()
      let abortedByCaller = false
      const onExternalAbort = (): void => { abortedByCaller = true; controller.abort() }
      if (ctx.signal) {
        if (ctx.signal.aborted) onExternalAbort()
        else ctx.signal.addEventListener('abort', onExternalAbort, { once: true })
      }
      const timeout = setTimeout(() => controller.abort(), ctx.timeoutMs ?? opts.timeoutMs ?? 30000)
      try {
        let payload: string
        try { payload = JSON.stringify(body) } catch { return refuse('InvalidArgument', ctx, { field: '/body', detail: 'request body is not serializable JSON' }) }
        if (Buffer.byteLength(payload, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) return refuse('OversizeInput', ctx, { field: '/body', detail: 'request body exceeds MAX_TOOL_ARG_BYTES' })
        const res = await doFetch(`${origin}${route}`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            'content-type': 'application/json',
            'x-provident-correlation': ctx.correlationId,
            ...(ctx.requestId ? { 'x-provident-request-id': ctx.requestId } : {}),
            ...(opts.headers?.() ?? {})
          },
          body: payload,
          signal: controller.signal
        })
        if (res.status >= 300 && res.status < 400) return refuse('EngineError', ctx, { detail: 'bridge redirect refused' })
        const maxResponse = opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
        const reader = res.body?.getReader?.()
        let text = ''
        if (reader) {
          const decoder = new TextDecoder()
          let total = 0
          while (true) {
            const chunk = await reader.read()
            if (chunk.done) break
            total += chunk.value.byteLength
            if (total > maxResponse) {
              try { await reader.cancel() } catch { /* ignore */ }
              return refuse('EngineError', ctx, { detail: 'bridge response too large' })
            }
            text += decoder.decode(chunk.value, { stream: true })
          }
          text += decoder.decode()
        } else {
          text = await res.text()
          if (Buffer.byteLength(text, 'utf8') > maxResponse) return refuse('EngineError', ctx, { detail: 'bridge response too large' })
        }
        let parsed: unknown
        try { parsed = text.length ? JSON.parse(text) : null } catch { return refuse('EngineError', ctx, { detail: 'malformed bridge response' }) }
        if (!isPlainObject(parsed) || typeof parsed.ok !== 'boolean') return refuse('EngineError', ctx, { detail: 'malformed bridge response' })
        if (parsed.ok) return ok(parsed.value as T)
        const r = parsed.refusal
        if (!isPlainObject(r) || typeof r.name !== 'string' || !isRefusalName(r.name)) {
          return refuse('EngineError', ctx, { detail: 'malformed bridge refusal' })
        }
        const safeField = typeof r.field === 'string' ? redactDetail(r.field, 256) : undefined
        return {
          ok: false,
          refusal: {
            name: r.name,
            correlationId: typeof r.correlationId === 'string' ? redactDetail(r.correlationId, limitValue('MAX_CORRELATION_ID_CHARS')) : ctx.correlationId,
            ...(typeof r.subject === 'string' ? { subject: redactDetail(r.subject, 256) } : {}),
            ...(safeField ? { field: safeField } : {}),
            ...(typeof r.detail === 'string' ? { detail: redactDetail(r.detail, limitValue('MAX_LOG_DETAIL_CHARS')) } : {})
          }
        }
      } catch {
        return refuse('EngineUnavailable', ctx, { detail: abortedByCaller ? 'bridge request aborted' : 'bridge unreachable' })
      } finally {
        clearTimeout(timeout)
        if (ctx.signal) ctx.signal.removeEventListener('abort', onExternalAbort)
      }
    }
  }
}

export function mapServiceState(state: string): 'Unauthenticated' | 'EngineUnavailable' | 'ApprovalRequired' | null {
  switch (state) {
    case 'ready': return null
    case 'unauthenticated':
    case '401':
      return 'Unauthenticated'
    case 'approval-required':
    case 'service-approval-required':
      return 'ApprovalRequired'
    case 'stopped':
    case 'starting':
    case 'exited':
    case 'refused':
    case 'unreachable':
    case 'timeout':
    case 'not-ready':
      return 'EngineUnavailable'
    default:
      return 'EngineUnavailable'
  }
}

export interface RefusalLogger {
  emit(subsystem: 'gnosis-store', event: string, operation: string, refusal: Refusal, extra?: { subject?: string; field?: string; requestId?: string; actor?: string }): void
}

export interface GnosisCodeStoreDeps {
  readonly bridge: BridgeClient
  readonly clock: ClockPort
  readonly logger?: RefusalLogger
  readonly sink?: LogSink
  readonly fault?: (point: string, ctx: { correlationId: string; operation: string }) => boolean
}

function closed(obj: Record<string, unknown>, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext): Outcome<true> {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}`, detail: 'unrecognized input key' })
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k) || obj[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}`, detail: 'required field missing' })
  }
  return ok(true)
}

function validateCorr(input: unknown, ctx: CorrelationContext): Outcome<string> {
  if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected input object' })
  return validateId('correlation', input.correlationId, ctx)
}

function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string> {
  if (typeof value !== 'string' || !/^rev-[a-f0-9]{16,64}$/.test(value)) return refuse('InvalidArgument', ctx, { field: 'reviewId' })
  return ok(value)
}

function validateTags(value: unknown, ctx: CorrelationContext): Outcome<string[]> {
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field: 'tags' })
  const out: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const tag = value[i]
    if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) return refuse('InvalidArgument', ctx, { field: `tags/${i}` })
    if (tag === 'emerald' || tag.startsWith('emerald:')) return refuse('InvalidArgument', ctx, { field: 'tags', detail: 'reserved authority tag' })
    out.push(tag)
  }
  return ok(out)
}

function validateGraphInput(value: unknown, ctx: CorrelationContext): Outcome<SourceFileGraph> {
  const v = validateGraph({ graph: value as never, correlationId: ctx.correlationId })
  if (!v.ok) return refuse(v.refusal.name, ctx, { field: v.refusal.field, detail: v.refusal.detail })
  if (v.value.graph.documentType !== 'source-file') return refuse('SchemaMismatch', ctx, { field: '/graph/documentType' })
  return ok(v.value.graph)
}

function validateCitationsInput(value: unknown, ctx: CorrelationContext): Outcome<FactCitation[]> {
  if (!Array.isArray(value) || value.length === 0) return refuse('InvalidArgument', ctx, { field: 'citations', detail: 'at least one citation required' })
  if (value.length > limitValue('MAX_PROJECT_FILES')) return refuse('OversizeInput', ctx, { field: 'citations' })
  const out: FactCitation[] = []
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i]
    if (!isPlainObject(c)) return refuse('InvalidArgument', ctx, { field: `citations/${i}` })
    for (const k of Object.keys(c)) if (k !== 'wikiId' && k !== 'documentId' && k !== 'nodeId') return refuse('UnknownField', ctx, { field: `citations/${i}/${k}` })
    if (typeof c.documentId !== 'string' || c.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: `citations/${i}/documentId` })
    if (c.wikiId !== undefined && (typeof c.wikiId !== 'string' || c.wikiId.length === 0)) return refuse('InvalidArgument', ctx, { field: `citations/${i}/wikiId` })
    if (c.nodeId !== undefined && (typeof c.nodeId !== 'string' || c.nodeId.length === 0)) return refuse('InvalidArgument', ctx, { field: `citations/${i}/nodeId` })
    out.push({ documentId: c.documentId, ...(typeof c.wikiId === 'string' ? { wikiId: c.wikiId } : {}), ...(typeof c.nodeId === 'string' ? { nodeId: c.nodeId } : {}) })
  }
  return ok(out)
}

function normalizeCitations(citations: readonly FactCitation[]): string {
  return JSON.stringify(citations.map((c) => ({ documentId: c.documentId, ...(c.wikiId ? { wikiId: c.wikiId } : {}), ...(c.nodeId ? { nodeId: c.nodeId } : {}) }))
    .sort((a, b) => (a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0)))
}

function validateFactView(value: unknown, ctx: CorrelationContext): Outcome<FactView> {
  if (!isPlainObject(value) || typeof value.documentId !== 'string' || value.documentId.length === 0 ||
      typeof value.factKey !== 'string' || value.factKey.length === 0 || typeof value.value !== 'string' ||
      typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 0 ||
      !Array.isArray(value.citations) || typeof value.authorship !== 'string' || !AUTHORSHIPS.has(value.authorship)) {
    return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  }
  if (value.wikiId !== undefined && typeof value.wikiId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  if (value.nodeId !== undefined && typeof value.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  const citations: FactCitation[] = []
  for (const c of value.citations) {
    if (!isPlainObject(c) || typeof c.documentId !== 'string' || c.documentId.length === 0) return refuse('EngineError', ctx, { detail: 'malformed fact view' })
    if (c.wikiId !== undefined && typeof c.wikiId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
    if (c.nodeId !== undefined && typeof c.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
    citations.push({ documentId: c.documentId, ...(typeof c.wikiId === 'string' ? { wikiId: c.wikiId } : {}), ...(typeof c.nodeId === 'string' ? { nodeId: c.nodeId } : {}) })
  }
  const att = normalizeAttestation(value.attestation, ctx)
  if (!att.ok) return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  return ok({
    documentId: value.documentId,
    ...(typeof value.wikiId === 'string' ? { wikiId: value.wikiId } : {}),
    ...(typeof value.nodeId === 'string' ? { nodeId: value.nodeId } : {}),
    factKey: value.factKey,
    value: value.value,
    revision: value.revision,
    citations,
    authorship: value.authorship as Authorship,
    ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}),
    ...(att.value !== undefined ? { attestation: att.value } : {})
  })
}

function validateFileDocumentView(v: unknown, ctx: CorrelationContext): Outcome<FileDocumentView> {
  if (!isPlainObject(v) || typeof v.documentId !== 'string' || v.documentId.length === 0 || typeof v.revision !== 'number' || !Number.isInteger(v.revision) || v.revision < 0 ||
      typeof v.title !== 'string' || !Array.isArray(v.tags) || v.tags.some((t) => typeof t !== 'string') || typeof v.contentHash !== 'string' ||
      !(v.tags as string[]).includes('emerald:doc:source-file')) {
    return refuse('EngineError', ctx, { detail: 'malformed file document view' })
  }
  const graph = validateGraph({ graph: v.graph as never, correlationId: ctx.correlationId })
  if (!graph.ok) return refuse(graph.refusal.name, ctx, { subject: v.documentId, detail: graph.refusal.detail })
  if (graph.value.graph.documentType !== 'source-file' || graph.value.graph.file.contentHash !== v.contentHash) {
    return refuse('EngineError', ctx, { subject: v.documentId, detail: 'malformed file document view' })
  }
  return ok({ documentId: v.documentId, revision: v.revision, title: v.title, tags: v.tags as string[], graph: graph.value.graph, contentHash: v.contentHash })
}

function validateProjectHandle(v: unknown, ctx: CorrelationContext): Outcome<ProjectHandle> {
  if (!isPlainObject(v) || typeof v.projectId !== 'string' || v.projectId.length === 0 || typeof v.wikiId !== 'string' || v.wikiId.length === 0 || typeof v.manifestDocumentId !== 'string' || v.manifestDocumentId.length === 0 ||
      typeof v.revision !== 'number' || !Number.isInteger(v.revision) || v.revision < 0 || typeof v.name !== 'string' || v.name.length === 0) {
    return refuse('EngineError', ctx, { detail: 'malformed project handle' })
  }
  return ok({ projectId: v.projectId, wikiId: v.wikiId, manifestDocumentId: v.manifestDocumentId, revision: v.revision, name: v.name })
}

function validateBatchReceipt(value: unknown, ops: readonly { documentId: string; baseRevision: number; graphHash: string }[], dryRun: boolean, ctx: CorrelationContext): Outcome<BatchReceipt> {
  if (!isPlainObject(value) || !Array.isArray(value.results) || value.results.length !== ops.length || value.valid !== true ||
      !Array.isArray(value.commitTokens) || typeof value.cursor !== 'string' || (value.cursor.length > 0 && !DECIMAL.test(value.cursor))) {
    return refuse('EngineError', ctx, { detail: 'malformed batch receipt' })
  }
  if (dryRun && value.commitTokens.length > 0) return refuse('EngineError', ctx, { detail: 'malformed batch commit tokens' })
  if (value.commitTokens.some((t) => typeof t !== 'string' || t.length === 0)) return refuse('EngineError', ctx, { detail: 'malformed batch commit tokens' })
  const results: { documentId: string; revision: number; graphHash: string }[] = []
  for (let i = 0; i < ops.length; i += 1) {
    const r = value.results[i]
    const op = ops[i]!
    if (!isPlainObject(r) || r.documentId !== op.documentId || r.revision !== op.baseRevision + 1 || r.graphHash !== op.graphHash || !HEX64.test(r.graphHash)) {
      return refuse('EngineError', ctx, { subject: op.documentId, detail: 'malformed batch result' })
    }
    results.push({ documentId: r.documentId, revision: r.revision, graphHash: r.graphHash })
  }
  if (value.warnings !== undefined && (!Array.isArray(value.warnings) || value.warnings.some((w) => typeof w !== 'string'))) {
    return refuse('EngineError', ctx, { detail: 'malformed batch warnings' })
  }
  return ok({
    results,
    commitTokens: [...(value.commitTokens as string[])],
    cursor: value.cursor,
    valid: true,
    ...(Array.isArray(value.warnings) ? { warnings: [...(value.warnings as string[])] } : {})
  })
}

export class GnosisCodeStore implements CodeStorePort {
  private readonly bridge: BridgeClient
  private readonly clock: ClockPort
  private readonly logger?: RefusalLogger
  private readonly sink?: LogSink
  private readonly fault?: (point: string, ctx: { correlationId: string; operation: string }) => boolean

  constructor(deps: GnosisCodeStoreDeps) {
    this.bridge = deps.bridge
    this.clock = deps.clock
    this.logger = deps.logger
    this.sink = deps.sink
    this.fault = deps.fault
    const publicOps = new Set<string>([
      'openProject', 'getProject', 'listProjects', 'listFiles', 'getFileDocument', 'getFileDocuments',
      'readDocumentNode', 'createSourceDocument', 'deleteSourceDocument', 'commitFile', 'commitBatch', 'approveNewSourceDocument',
      'approveStagedBatch', 'approveStagedDeletion', 'approvePendingFact', 'subscribeChanges', 'query', 'readFacts', 'createFact',
      'writeDerivedDocument', 'readDerivedDocuments'
    ])
    const target = this
    const wrapCtx = (arg: unknown): CorrelationContext => {
      const cid = isPlainObject(arg) && typeof arg.correlationId === 'string' && arg.correlationId.length > 0 ? arg.correlationId : 'unknown'
      return { correlationId: cid, ...(isPlainObject(arg) && typeof arg.requestId === 'string' ? { requestId: arg.requestId } : {}) }
    }
    const emitIfRefused = (operation: string, arg: unknown, out: Outcome<unknown>): void => {
      if (!out.ok) target.emit(operation, wrapCtx(arg), out)
    }
    return new Proxy(this, {
      get(t, prop, receiver) {
        const value = Reflect.get(t, prop, receiver)
        if (typeof value === 'function' && typeof prop === 'string' && publicOps.has(prop)) {
          return (...args: unknown[]) => {
            const finish = (out: Outcome<unknown>): Outcome<unknown> => { emitIfRefused(prop, args[0], out); return out }
            try {
              const result = (value as (...a: unknown[]) => unknown).apply(receiver, args)
              if (result && typeof (result as Promise<unknown>).then === 'function') {
                return (result as Promise<Outcome<unknown>>).then(
                  (out) => finish(out),
                  () => finish(refuse('InternalError', wrapCtx(args[0]), { detail: `${prop} failed` }))
                )
              }
              return finish(result as Outcome<unknown>)
            } catch {
              return Promise.resolve(finish(refuse('InternalError', wrapCtx(args[0]), { detail: `${prop} failed` })))
            }
          }
        }
        return value
      }
    })
  }

  private emit(operation: string, ctx: CorrelationContext, out: { ok: false; refusal: Refusal }): void {
    try {
      if (this.logger) this.logger.emit('gnosis-store', operation, operation, out.refusal, { ...(out.refusal.subject ? { subject: out.refusal.subject } : {}), ...(out.refusal.field ? { field: out.refusal.field } : {}), ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.actor ? { actor: ctx.actor } : {}) })
      else if (this.sink) emitRefusal(this.sink, 'gnosis-store', operation, operation, out.refusal, this.clock)
    } catch { /* logging must not throw */ }
  }

  private async invoke<T>(operation: string, route: BridgeRoute, body: unknown, ctx: CorrelationContext, write = false): Promise<Outcome<T>> {
    const fc = { correlationId: ctx.correlationId, operation }
    if (this.fault) {
      if (this.fault('gnosis.request', fc) || this.fault('gnosis.status', fc)) {
        return refuse('EngineUnavailable', ctx, { detail: 'gnosis request fault injected' })
      }
      if (write && this.fault('store.write', fc)) {
        return refuse('EngineUnavailable', ctx, { detail: 'store write fault injected' })
      }
      if (write && this.fault('gnosis.conflict', fc)) {
        return refuse('ConflictError', ctx, { detail: 'gnosis conflict fault injected' })
      }
    }
    return this.bridge.post<T>(route, body, ctx)
  }

  async openProject(input: OpenProjectInput): Promise<Outcome<ProjectHandle>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['projectId', 'name', 'correlationId'], ['name', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.name !== 'string' || input.name.length === 0) return refuse('InvalidArgument', ctx, { field: 'name' })
    if (input.name.length > limitValue('MAX_PROJECT_NAME_CHARS')) return refuse('OversizeInput', ctx, { field: 'name', detail: 'name exceeds MAX_PROJECT_NAME_CHARS' })
    if (input.projectId !== undefined) {
      const p = validateId('project', input.projectId, ctx)
      if (!p.ok) return refuse(p.refusal.name, ctx, { field: 'projectId' })
    }
    const res = await this.invoke<unknown>('openProject', '/emerald-store/open-project', { name: input.name, ...(input.projectId !== undefined ? { projectId: input.projectId } : {}) }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    return validateProjectHandle(res.value, ctx)
  }

  async getProject(input: { projectId: string; correlationId: string }): Promise<Outcome<ProjectHandle>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['projectId', 'correlationId'], ['projectId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    const p = validateId('project', input.projectId, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: 'projectId' })
    const res = await this.invoke<unknown>('getProject', '/emerald-store/get-project', { projectId: p.value }, { correlationId: corr.value })
    if (!res.ok) return res
    return validateProjectHandle(res.value, ctx)
  }

  async listProjects(input: { correlationId: string }): Promise<Outcome<readonly ProjectSummary[]>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['correlationId'], ['correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    const res = await this.invoke<unknown>('listProjects', '/emerald-store/list-projects', {}, { correlationId: corr.value })
    if (!res.ok) return res
    if (!Array.isArray(res.value)) return refuse('EngineError', ctx, { detail: 'malformed project list' })
    const out: ProjectSummary[] = []
    for (const p of res.value) {
      if (!isPlainObject(p) || typeof p.projectId !== 'string' || typeof p.name !== 'string' || typeof p.wikiId !== 'string' ||
          typeof p.manifestDocumentId !== 'string' || typeof p.revision !== 'number' || !Number.isInteger(p.revision) || p.revision < 0) {
        return refuse('EngineError', ctx, { detail: 'malformed project summary' })
      }
      out.push({ projectId: p.projectId, name: p.name, wikiId: p.wikiId, manifestDocumentId: p.manifestDocumentId, revision: p.revision })
    }
    return ok(out)
  }

  async listFiles(input: ListFilesInput): Promise<Outcome<readonly FileSummary[]>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'correlationId'], ['wikiId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    const res = await this.invoke<unknown>('listFiles', '/emerald-store/list-files', { wikiId: input.wikiId }, { correlationId: corr.value })
    if (!res.ok) return res
    if (!Array.isArray(res.value)) return refuse('EngineError', ctx, { detail: 'malformed file list' })
    const out: FileSummary[] = []
    for (const f of res.value) {
      if (!isPlainObject(f) || typeof f.path !== 'string' || typeof f.documentId !== 'string' || typeof f.language !== 'string' ||
          typeof f.contentHash !== 'string' || typeof f.revision !== 'number' || !Number.isInteger(f.revision) || f.revision < 0) {
        return refuse('EngineError', ctx, { detail: 'malformed file summary' })
      }
      out.push({ path: f.path, documentId: f.documentId, language: f.language, contentHash: f.contentHash, revision: f.revision })
    }
    return ok(out)
  }

  async getFileDocument(input: GetFileInput): Promise<Outcome<FileDocumentView>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentId', 'correlationId'], ['documentId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const raw = await this.invoke<unknown>('getFileDocument', '/emerald-store/get-file', { documentId: input.documentId }, { correlationId: corr.value })
    if (!raw.ok) return raw
    return validateFileDocumentView(raw.value, ctx)
  }

  async getFencedFileDocument(input: GetFileInput): Promise<Outcome<FencedProjectionView>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentId', 'correlationId'], ['documentId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const raw = await this.invoke<unknown>('getFencedFileDocument', '/emerald-store/get-fenced-file', { documentId: input.documentId }, { correlationId: corr.value })
    if (!raw.ok) return raw
    const v = raw.value
    if (!isPlainObject(v) || v.projection !== 'fenced-graph-projection' || v.nonAuthoritative !== true || v.sourceSchema !== 'emerald-code-graph/1' ||
        !isPlainObject(v.file) || typeof v.file.path !== 'string' || typeof v.file.language !== 'string' ||
        !Array.isArray(v.lines) || !Array.isArray(v.fragments) || !Array.isArray(v.tokens) || !Array.isArray(v.declarations) ||
        typeof v.policyDigest !== 'string' || typeof v.projectionHash !== 'string' || !/^[a-f0-9]{64}$/.test(v.projectionHash) ||
        typeof v.mode !== 'string' || !['whole', 'line-ranges', 'declaration-signature'].includes(v.mode)) {
      return refuse('EngineError', ctx, { detail: 'malformed fenced projection' })
    }
    return ok(v as unknown as FencedProjectionView)
  }

  async getFileDocuments(input: { documentIds: readonly string[]; correlationId: string }): Promise<Outcome<readonly FileDocumentView[]>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentIds', 'correlationId'], ['documentIds', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (!Array.isArray(input.documentIds)) return refuse('InvalidArgument', ctx, { field: 'documentIds' })
    if (input.documentIds.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentIds' })
    if (input.documentIds.length > limitValue('MAX_PROJECT_FILES')) return refuse('OversizeInput', ctx, { field: 'documentIds', detail: 'documentIds exceeds MAX_PROJECT_FILES' })
    for (const id of input.documentIds) if (typeof id !== 'string' || id.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentIds' })
    const raw = await this.invoke<unknown>('getFileDocuments', '/emerald-store/get-files', { documentIds: [...input.documentIds] }, { correlationId: corr.value })
    if (!raw.ok) return raw
    if (!Array.isArray(raw.value) || raw.value.length !== input.documentIds.length) return refuse('EngineError', ctx, { detail: 'malformed file document list' })
    const out: FileDocumentView[] = []
    for (let i = 0; i < raw.value.length; i += 1) {
      const v = validateFileDocumentView(raw.value[i], ctx)
      if (!v.ok) return v
      if (v.value.documentId !== input.documentIds[i]) return refuse('EngineError', ctx, { detail: 'file document order mismatch' })
      out.push(v.value)
    }
    return ok(out)
  }

  async readDocumentNode(input: { documentId: string; nodeId?: string; wikiId?: string; correlationId: string }): Promise<Outcome<DocumentNodeView>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentId', 'nodeId', 'wikiId', 'correlationId'], ['documentId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    if (input.nodeId !== undefined && (typeof input.nodeId !== 'string' || input.nodeId.length === 0 || input.nodeId.length > 256)) return refuse('InvalidArgument', ctx, { field: 'nodeId' })
    if (input.wikiId !== undefined && (typeof input.wikiId !== 'string' || input.wikiId.length === 0 || input.wikiId.length > 128)) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    const res = await this.invoke<unknown>('readDocumentNode', '/emerald-store/read-document-node', { documentId: input.documentId, ...(input.nodeId !== undefined ? { nodeId: input.nodeId } : {}), ...(input.wikiId !== undefined ? { wikiId: input.wikiId } : {}) }, { correlationId: corr.value })
    if (!res.ok) return res
    const v = res.value
    if (!isPlainObject(v) || typeof v.documentId !== 'string' || typeof v.revision !== 'number' || !Number.isInteger(v.revision) || v.revision < 0 ||
        typeof v.title !== 'string' || !Array.isArray(v.tags) || v.tags.some((t) => typeof t !== 'string') ||
        typeof v.nodeId !== 'string' || typeof v.kind !== 'string' || !['Content', 'Fact', 'Reference', 'Community'].includes(v.kind) ||
        (v.value !== null && typeof v.value !== 'string')) {
      return refuse('EngineError', ctx, { detail: 'malformed document node view' })
    }
    if (v.factKey !== undefined && v.factKey !== null && typeof v.factKey !== 'string') return refuse('EngineError', ctx, { detail: 'malformed document node view' })
    if (v.target !== undefined && v.target !== null && (!Array.isArray(v.target) || v.target.length !== 2 || typeof v.target[0] !== 'string' || typeof v.target[1] !== 'string')) {
      return refuse('EngineError', ctx, { detail: 'malformed document node view' })
    }
    return ok({
      documentId: v.documentId, revision: v.revision, title: v.title, tags: v.tags as string[], nodeId: v.nodeId,
      kind: v.kind as DocumentNodeView['kind'], value: v.value as string | null,
      ...(v.factKey !== undefined ? { factKey: v.factKey as string | null } : {}),
      ...(v.target !== undefined ? { target: v.target as [string, string] | null } : {})
    })
  }

  async createSourceDocument(input: CreateSourceDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled' }>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'projectId', 'path', 'correlationId'], ['wikiId', 'projectId', 'path', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    const p = validateId('project', input.projectId, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: 'projectId' })
    const path = validateProjectPath(input.path, ctx)
    if (!path.ok) return refuse(path.refusal.name, ctx, { field: 'path' })
    const res = await this.invoke<unknown>('createSourceDocument', '/emerald-store/create-source-document', { wikiId: input.wikiId, projectId: p.value, path: path.value }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const v = res.value
    if (!isPlainObject(v) || typeof v.documentId !== 'string' || typeof v.revision !== 'number' || !Number.isInteger(v.revision) || v.revision < 0 ||
        (v.status !== 'created' && v.status !== 'reconciled')) {
      return refuse('EngineError', ctx, { detail: 'malformed source document receipt' })
    }
    return ok({ documentId: v.documentId, revision: v.revision, status: v.status })
  }

  async deleteSourceDocument(input: { documentId: string; correlationId: string }): Promise<Outcome<true>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentId', 'correlationId'], ['documentId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const res = await this.invoke<unknown>('deleteSourceDocument', '/emerald-store/delete-source-document', { documentId: input.documentId }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    if (res.value !== true) return refuse('EngineError', ctx, { subject: input.documentId, detail: 'malformed delete receipt' })
    return ok(true)
  }

  async commitFile(input: CommitFileInput): Promise<Outcome<CommitReceipt>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'correlationId', 'expectedGraphHash', 'requestId', 'actor'], ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    if (typeof input.baseRevision !== 'number' || !Number.isInteger(input.baseRevision) || input.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: 'baseRevision' })
    if (typeof input.title !== 'string') return refuse('InvalidArgument', ctx, { field: 'title' })
    if (input.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title', detail: 'title exceeds MAX_TITLE_CHARS' })
    const tags = validateTags(input.tags, ctx)
    if (!tags.ok) return tags
    const graph = validateGraphInput(input.graph, ctx)
    if (!graph.ok) return graph
    if (input.expectedGraphHash !== undefined && (typeof input.expectedGraphHash !== 'string' || !HEX64.test(input.expectedGraphHash))) return refuse('InvalidArgument', ctx, { field: 'expectedGraphHash' })
    const res = await this.invoke<unknown>('commitFile', '/emerald-store/commit-file', {
      documentId: input.documentId,
      baseRevision: input.baseRevision,
      graph: graph.value,
      title: input.title,
      tags: tags.value,
      ...(input.expectedGraphHash !== undefined ? { expectedGraphHash: input.expectedGraphHash } : {})
    }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const r = res.value
    if (!isPlainObject(r) || r.documentId !== input.documentId || typeof r.revision !== 'number' || r.revision !== input.baseRevision + 1 || typeof r.graphHash !== 'string' || !HEX64.test(r.graphHash) ||
        (r.commitToken !== undefined && (typeof r.commitToken !== 'string' || !DECIMAL.test(r.commitToken)))) {
      return refuse('EngineError', ctx, { subject: input.documentId, detail: 'malformed commit receipt' })
    }
    return ok({ documentId: r.documentId, revision: r.revision, graphHash: r.graphHash, ...(typeof r.commitToken === 'string' ? { commitToken: r.commitToken } : {}) })
  }

  private async validateAndSendBatch(operation: string, route: BridgeRoute, rawOperations: unknown, dryRun: boolean, extraBody: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<BatchReceipt>> {
    if (!Array.isArray(rawOperations) || rawOperations.length === 0) return refuse('InvalidArgument', ctx, { field: 'operations' })
    if (rawOperations.length > limitValue('MAX_CASCADE_FILES')) return refuse('CascadeLimitExceeded', ctx, { field: 'operations' })
    const seen = new Set<string>()
    const ops: { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string; title: string; tags: string[]; expectedGraphHash?: string; label?: string }[] = []
    for (let i = 0; i < rawOperations.length; i += 1) {
      const op = rawOperations[i]
      if (!isPlainObject(op)) return refuse('InvalidArgument', ctx, { field: `operations/${i}` })
      const allowExpected = operation === 'approveStagedBatch'
      const oc = closed(op, allowExpected ? ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'expectedGraphHash', 'label'] : ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'label'], allowExpected ? ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'expectedGraphHash'] : ['documentId', 'baseRevision', 'graph', 'title', 'tags'], ctx)
      if (!oc.ok) return refuse(oc.refusal.name, ctx, { field: `operations/${i}${oc.refusal.field ?? ''}` })
      if (typeof op.documentId !== 'string' || op.documentId.length === 0 || seen.has(op.documentId)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/documentId` })
      seen.add(op.documentId)
      if (allowExpected && (typeof op.expectedGraphHash !== 'string' || !HEX64.test(op.expectedGraphHash))) return refuse('InvalidArgument', ctx, { field: `operations/${i}/expectedGraphHash` })
      if (typeof op.baseRevision !== 'number' || !Number.isInteger(op.baseRevision) || op.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/baseRevision` })
      if (typeof op.title !== 'string') return refuse('InvalidArgument', ctx, { field: `operations/${i}/title` })
      if (op.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: `operations/${i}/title` })
      if (op.label !== undefined && (typeof op.label !== 'string' || op.label.length === 0 || op.label.length > 128)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/label` })
      const tags = validateTags(op.tags, ctx)
      if (!tags.ok) return refuse(tags.refusal.name, ctx, { field: `operations/${i}/${tags.refusal.field ?? 'tags'}` })
      const g = validateGraphInput(op.graph, ctx)
      if (!g.ok) return refuse(g.refusal.name, ctx, { field: `operations/${i}${g.refusal.field ? `/${g.refusal.field}` : ''}`, detail: g.refusal.detail })
      const v = validateGraph({ graph: g.value, correlationId: ctx.correlationId })
      if (!v.ok) return refuse(v.refusal.name, ctx, { detail: v.refusal.detail })
      ops.push({ documentId: op.documentId, baseRevision: op.baseRevision, graph: g.value, graphHash: v.value.graphHash, title: op.title, tags: tags.value, ...(typeof op.expectedGraphHash === 'string' ? { expectedGraphHash: op.expectedGraphHash } : {}), ...(typeof op.label === 'string' ? { label: op.label } : {}) })
    }
    const res = await this.invoke<unknown>(operation, route, { ...extraBody, operations: ops, ...(operation === 'commitBatch' && dryRun ? { dryRun: true } : {}) }, ctx, true)
    if (!res.ok) return res
    return validateBatchReceipt(res.value, ops, dryRun, ctx)
  }

  async commitBatch(input: CommitBatchInput): Promise<Outcome<BatchReceipt>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['operations', 'correlationId', 'dryRun', 'requestId', 'actor'], ['operations', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (input.dryRun !== undefined && typeof input.dryRun !== 'boolean') return refuse('InvalidArgument', ctx, { field: 'dryRun' })
    return this.validateAndSendBatch('commitBatch', '/emerald-store/commit-batch', input.operations, input.dryRun === true, {}, { correlationId: corr.value })
  }

  async approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['reviewId', 'projectId', 'path', 'language', 'graph', 'title', 'tags', 'manifestBaseRevision', 'correlationId'], ['reviewId', 'projectId', 'path', 'language', 'graph', 'title', 'tags', 'manifestBaseRevision', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    const rid = validateReviewId(input.reviewId, ctx)
    if (!rid.ok) return rid
    const p = validateId('project', input.projectId, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: 'projectId' })
    const path = validateProjectPath(input.path, ctx)
    if (!path.ok) return refuse(path.refusal.name, ctx, { field: 'path' })
    if (typeof input.language !== 'string' || input.language.length === 0 || typeof input.title !== 'string') return refuse('InvalidArgument', ctx, { field: 'body' })
    if (input.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title' })
    if (typeof input.manifestBaseRevision !== 'number' || !Number.isInteger(input.manifestBaseRevision) || input.manifestBaseRevision < 0) return refuse('InvalidArgument', ctx, { field: 'manifestBaseRevision' })
    const tags = validateTags(input.tags, ctx)
    if (!tags.ok) return tags
    const graph = validateGraphInput(input.graph, ctx)
    if (!graph.ok) return graph
    const hash = validateGraph({ graph: graph.value, correlationId: corr.value })
    if (!hash.ok) return refuse(hash.refusal.name, ctx, { field: 'graph', detail: hash.refusal.detail })
    const res = await this.invoke<unknown>('approveNewSourceDocument', '/emerald-store/approve-new-source-document', {
      reviewId: rid.value,
      projectId: p.value,
      path: path.value,
      language: input.language,
      graph: graph.value,
      title: input.title,
      tags: tags.value,
      manifestBaseRevision: input.manifestBaseRevision
    }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const r = res.value
    if (!isPlainObject(r) || typeof r.documentId !== 'string' || r.revision !== 1 || r.graphHash !== hash.value.graphHash ||
        typeof r.manifestDocumentId !== 'string' || typeof r.manifestRevision !== 'number' || !Number.isInteger(r.manifestRevision) ||
        (r.status !== 'created' && r.status !== 'reconciled')) {
      return refuse('EngineError', ctx, { subject: rid.value, detail: 'malformed approval receipt' })
    }
    if (r.status === 'created' && r.manifestRevision !== input.manifestBaseRevision + 1) return refuse('EngineError', ctx, { subject: rid.value, detail: 'unexpected manifest revision' })
    if (r.status === 'reconciled' && r.manifestRevision < 1) return refuse('EngineError', ctx, { subject: rid.value, detail: 'unexpected manifest revision' })
    return ok({ documentId: r.documentId, revision: r.revision, graphHash: r.graphHash, manifestDocumentId: r.manifestDocumentId, manifestRevision: r.manifestRevision, status: r.status })
  }

  async approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['reviewId', 'operations', 'candidateKind', 'correlationId', 'requestId', 'actor'], ['reviewId', 'operations', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    const rid = validateReviewId(input.reviewId, ctx)
    if (!rid.ok) return rid
    const kind = (input as any).candidateKind
    if (kind !== undefined && kind !== 'refactor-cascade' && kind !== 'git-import-modify') {
      return refuse('InvalidArgument', ctx, { field: 'candidateKind' })
    }
    if (kind === 'git-import-modify') {
      if (!Array.isArray((input as any).operations) || (input as any).operations.length === 0) return refuse('InvalidArgument', ctx, { field: 'operations' })
      if ((input as any).operations.length > limitValue('MAX_CASCADE_FILES')) return refuse('CascadeLimitExceeded', ctx, { field: 'operations' })
      const ops: any[] = []
      let projectId: string | undefined
      const seen = new Set<string>()
      for (let i = 0; i < (input as any).operations.length; i += 1) {
        const op = (input as any).operations[i]
        if (!isPlainObject(op)) return refuse('InvalidArgument', ctx, { field: `operations/${i}` })
        const oc = closed(op, ['projectId', 'path', 'documentId', 'baseRevision', 'graph', 'expectedGraphHash', 'candidateGraphHash'], ['projectId', 'path', 'documentId', 'baseRevision', 'graph', 'expectedGraphHash', 'candidateGraphHash'], { ...ctx, correlationId: corr.value })
        if (!oc.ok) return refuse(oc.refusal.name, ctx, { field: `operations/${i}${oc.refusal.field ?? ''}`, detail: oc.refusal.detail })
        const pid = validateId('project', op.projectId, ctx)
        if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: `operations/${i}/projectId` })
        if (projectId !== undefined && projectId !== pid.value) return refuse('InvalidArgument', ctx, { field: 'projectId' })
        projectId = pid.value
        if (typeof op.path !== 'string' || op.path.length === 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/path` })
        const pathCheck = validateProjectPath(op.path, ctx)
        if (!pathCheck.ok) return refuse(pathCheck.refusal.name, ctx, { field: `operations/${i}/path` })
        if (typeof op.documentId !== 'string' || op.documentId.length === 0 || seen.has(op.documentId)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/documentId` })
        seen.add(op.documentId)
        if (typeof op.baseRevision !== 'number' || !Number.isInteger(op.baseRevision) || op.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/baseRevision` })
        for (const k of ['expectedGraphHash', 'candidateGraphHash'] as const) if (typeof op[k] !== 'string' || !HEX64.test(op[k])) return refuse('InvalidArgument', ctx, { field: `operations/${i}/${k}` })
        const graph = validateGraphInput(op.graph, ctx)
        if (!graph.ok) return graph
        const hv = validateGraph({ graph: graph.value, correlationId: ctx.correlationId })
        if (!hv.ok) return refuse(hv.refusal.name, ctx, { detail: hv.refusal.detail })
        if (hv.value.graphHash !== op.candidateGraphHash) return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/candidateGraphHash` })
        ops.push({ projectId: pid.value, path: pathCheck.value, documentId: op.documentId, baseRevision: op.baseRevision, graph: graph.value, expectedGraphHash: op.expectedGraphHash, candidateGraphHash: op.candidateGraphHash })
      }
      const res = await this.invoke<unknown>('approveStagedBatch', '/emerald-store/approve-staged-batch', { reviewId: rid.value, candidateKind: 'git-import-modify', operations: ops }, { correlationId: corr.value }, true)
      if (!res.ok) return res
      return validateBatchReceipt(res.value, ops.map((o) => ({ documentId: o.documentId, baseRevision: o.baseRevision, graphHash: o.candidateGraphHash })), false, ctx)
    }
    return this.validateAndSendBatch('approveStagedBatch', '/emerald-store/approve-staged-batch', (input as any).operations, false, { reviewId: rid.value, ...(kind === 'refactor-cascade' ? { candidateKind: kind } : {}) }, { correlationId: corr.value })
  }

  async approveStagedDeletion(input: import('../shared/emerald/git.js').ApproveStagedDeletionInput): Promise<Outcome<import('../shared/emerald/git.js').StagedDeletionReceipt>> {
    const ctx: CorrelationContext = { correlationId: isPlainObject(input) && typeof (input as any).correlationId === 'string' ? (input as any).correlationId : 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['reviewId', 'correlationId', 'projectId', 'documentId', 'path', 'manifestBaseRevision', 'expectedRevision', 'expectedGraphHash', 'expectedCandidateGraphHash'], ['reviewId', 'correlationId', 'projectId', 'documentId', 'path', 'manifestBaseRevision', 'expectedRevision', 'expectedGraphHash', 'expectedCandidateGraphHash'], ctx)
    if (!c.ok) return c
    const validated = validateApproveStagedDeletionInput(input, ctx)
    if (!validated.ok) return validated as Outcome<never>
    const v = validated.value
    const res = await this.invoke<unknown>('approveStagedDeletion', '/emerald-store/approve-staged-deletion', {
      reviewId: v.reviewId, projectId: v.projectId, path: v.path, documentId: v.documentId,
      manifestBaseRevision: v.manifestBaseRevision, expectedRevision: v.expectedRevision,
      expectedGraphHash: v.expectedGraphHash, expectedCandidateGraphHash: v.expectedCandidateGraphHash
    }, { correlationId: v.correlationId }, true)
    if (!res.ok) return res
    const receipt = validateStagedDeletionReceipt(res.value, ctx)
    if (!receipt.ok) return receipt as Outcome<never>
    if (receipt.value.documentId !== v.documentId || receipt.value.projectId !== v.projectId || receipt.value.path !== v.path || receipt.value.manifestRevision !== v.manifestBaseRevision + 1) {
      return refuse('EngineError', ctx, { subject: v.documentId, field: '/receipt', detail: 'malformed deletion receipt binding' })
    }
    return receipt
  }

  async approvePendingFact(input: ApprovePendingFactInput): Promise<Outcome<FactView>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['reviewId', 'wikiId', 'documentId', 'factKey', 'value', 'citations', 'homeDocumentId', 'correlationId'], ['reviewId', 'wikiId', 'documentId', 'factKey', 'value', 'citations', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    const rid = validateReviewId(input.reviewId, ctx)
    if (!rid.ok) return rid
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0 || typeof input.documentId !== 'string' || input.documentId.length === 0 || typeof input.factKey !== 'string' || typeof input.value !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (input.factKey.length === 0) return refuse('InvalidArgument', ctx, { field: 'factKey' })
    if (input.factKey.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'factKey' })
    if (input.value.length === 0) return refuse('InvalidArgument', ctx, { field: 'value' })
    if (input.homeDocumentId !== undefined && (typeof input.homeDocumentId !== 'string' || input.homeDocumentId.length === 0)) return refuse('InvalidArgument', ctx, { field: 'homeDocumentId' })
    const citations = validateCitationsInput(input.citations, ctx)
    if (!citations.ok) return citations
    const res = await this.invoke<unknown>('approvePendingFact', '/emerald-store/approve-pending-fact', {
      reviewId: rid.value,
      wikiId: input.wikiId,
      documentId: input.documentId,
      factKey: input.factKey,
      value: input.value,
      citations: citations.value,
      ...(input.homeDocumentId !== undefined ? { homeDocumentId: input.homeDocumentId } : {})
    }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const view = validateFactView(res.value, ctx)
    if (!view.ok) return view
    if (view.value.documentId !== input.documentId || view.value.wikiId !== input.wikiId || view.value.factKey !== input.factKey || view.value.value !== input.value ||
        normalizeCitations(view.value.citations) !== normalizeCitations(citations.value)) {
      return refuse('EngineError', ctx, { subject: rid.value, detail: 'fact approval postcondition mismatch' })
    }
    return view
  }

  async subscribeChanges(input: SubscribeInput): Promise<Outcome<ChangeBatch>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['cursor', 'limit', 'correlationId'], ['correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (input.cursor !== undefined && (typeof input.cursor !== 'string' || !DECIMAL.test(input.cursor))) return refuse('InvalidArgument', ctx, { field: 'cursor' })
    if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > limitValue('MAX_CHANGE_BATCH_EVENTS'))) {
      return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    }
    const res = await this.invoke<unknown>('subscribeChanges', '/emerald-store/changes', { ...(input.cursor !== undefined ? { cursor: input.cursor } : {}), ...(input.limit !== undefined ? { limit: input.limit } : {}) }, { correlationId: corr.value })
    if (!res.ok) return res
    const v = res.value
    if (!isPlainObject(v) || typeof v.cursor !== 'string' || !DECIMAL.test(v.cursor) || !Array.isArray(v.events) ||
        (v.resyncRequired !== undefined && typeof v.resyncRequired !== 'boolean')) {
      return refuse('EngineError', ctx, { detail: 'malformed change batch' })
    }
    const max = input.limit ?? limitValue('MAX_CHANGE_BATCH_EVENTS')
    if (v.events.length > max) return refuse('EngineError', ctx, { detail: 'change batch exceeds limit' })
    const events: { kind: string; documentId: string; revision: number }[] = []
    for (const e of v.events) {
      if (!isPlainObject(e) || typeof e.kind !== 'string' || e.kind.length === 0 || typeof e.documentId !== 'string' || e.documentId.length === 0 ||
          typeof e.revision !== 'number' || !Number.isInteger(e.revision) || e.revision < 0) {
        return refuse('EngineError', ctx, { detail: 'malformed change event' })
      }
      events.push({ kind: e.kind, documentId: e.documentId, revision: e.revision })
    }
    return ok({ cursor: v.cursor, events, ...(v.resyncRequired === true ? { resyncRequired: true } : {}) })
  }

  async query(input: StoreQueryInput): Promise<Outcome<StoreQueryResult>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['query', 'mode', 'topK', 'filters', 'correlationId'], ['query', 'mode', 'topK', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.query !== 'string' || input.query.length === 0 || input.query.length > limitValue('MAX_SEARCH_QUERY_CHARS')) return refuse('SearchQueryInvalid', ctx, { field: 'query' })
    if (input.mode !== 'keyword' && input.mode !== 'vector' && input.mode !== 'hybrid') return refuse('ValueOutOfRange', ctx, { field: 'mode' })
    if (typeof input.topK !== 'number' || !Number.isInteger(input.topK) || input.topK < 1 || input.topK > limitValue('MAX_SEARCH_TOP_K')) return refuse('ValueOutOfRange', ctx, { field: 'topK' })
    const filters = validateQueryFilters(input.filters, ctx)
    if (!filters.ok) return filters
    const res = await this.invoke<unknown>('query', '/emerald-store/query', { query: input.query, mode: input.mode, topK: input.topK, ...(filters.value !== undefined ? { filters: filters.value } : {}) }, { correlationId: corr.value })
    if (!res.ok) return res
    const v = res.value
    if (!isPlainObject(v) || !Array.isArray(v.hits) || (v.degraded !== undefined && v.degraded !== 'vector-unavailable')) return refuse('EngineError', ctx, { detail: 'malformed query result' })
    if (v.hits.length > input.topK) return refuse('EngineError', ctx, { detail: 'query result exceeds topK' })
    const hits: { documentId: string; nodeId?: string; score: number; snippet?: string; citation?: unknown }[] = []
    for (const h of v.hits) {
      if (!isPlainObject(h) || typeof h.documentId !== 'string' || h.documentId.length === 0 || typeof h.score !== 'number' || !Number.isFinite(h.score)) {
        return refuse('EngineError', ctx, { detail: 'malformed query hit' })
      }
      if (h.nodeId !== undefined && typeof h.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed query hit' })
      if (h.snippet !== undefined && typeof h.snippet !== 'string') return refuse('EngineError', ctx, { detail: 'malformed query hit' })
      const citation = normalizeQueryCitation(h.citation, ctx)
      if (!citation.ok) return citation
      hits.push({ documentId: h.documentId, score: h.score, ...(typeof h.nodeId === 'string' ? { nodeId: h.nodeId } : {}), ...(typeof h.snippet === 'string' ? { snippet: h.snippet } : {}), ...(citation.value !== undefined ? { citation: citation.value } : {}) })
    }
    return ok({ hits, ...(v.degraded === 'vector-unavailable' ? { degraded: 'vector-unavailable' } : {}), engine: 'gnosis' })
  }

  async readFacts(input: ReadFactsInput): Promise<Outcome<readonly FactView[]>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'factKey', 'prefix', 'limit', 'offset', 'correlationId'], ['wikiId', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    if (input.factKey !== undefined && input.prefix !== undefined) return refuse('InvalidArgument', ctx, { field: 'prefix' })
    if (input.factKey !== undefined) {
      if (typeof input.factKey !== 'string' || input.factKey.length === 0) return refuse('InvalidArgument', ctx, { field: 'factKey' })
      if (input.factKey.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'factKey' })
    }
    if (input.prefix !== undefined) {
      if (typeof input.prefix !== 'string' || input.prefix.length === 0) return refuse('InvalidArgument', ctx, { field: 'prefix' })
      if (input.prefix.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'prefix' })
    }
    if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > limitValue('MAX_SEARCH_TOP_K'))) {
      return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    }
    if (input.offset !== undefined && (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0 || input.offset > limitValue('MAX_PROJECT_FILES'))) {
      return refuse('ValueOutOfRange', ctx, { field: 'offset' })
    }
    const raw = await this.invoke<unknown>('readFacts', '/emerald-store/facts', { wikiId: input.wikiId, ...(input.factKey !== undefined ? { factKey: input.factKey } : {}), ...(input.prefix !== undefined ? { prefix: input.prefix } : {}), ...(input.limit !== undefined ? { limit: input.limit } : {}), ...(input.offset !== undefined ? { offset: input.offset } : {}) }, { correlationId: corr.value })
    if (!raw.ok) return raw
    if (!Array.isArray(raw.value)) return refuse('EngineError', ctx, { detail: 'malformed fact list' })
    const effectiveLimit = input.limit ?? limitValue('MAX_SEARCH_TOP_K')
    if (raw.value.length > effectiveLimit) return refuse('EngineError', ctx, { detail: 'fact list exceeds limit' })
    const out: FactView[] = []
    for (const f of raw.value) {
      const v = validateFactView(f, ctx)
      if (!v.ok) return v
      if (v.value.wikiId !== input.wikiId) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact scope mismatch' })
      if (input.factKey !== undefined && v.value.factKey !== input.factKey) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact key mismatch' })
      if (input.prefix !== undefined && !v.value.factKey.startsWith(input.prefix)) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact prefix mismatch' })
      out.push(v.value)
    }
    return ok(out)
  }

  async createFact(input: CreateFactInput): Promise<Outcome<FactView>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'documentId', 'factKey', 'value', 'citations', 'homeDocumentId', 'authorship', 'correlationId'], ['wikiId', 'documentId', 'factKey', 'value', 'citations', 'authorship', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0 || typeof input.documentId !== 'string' || input.documentId.length === 0 || typeof input.factKey !== 'string' || typeof input.value !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (typeof input.authorship !== 'string' || !AUTHORSHIPS.has(input.authorship)) return refuse('InvalidArgument', ctx, { field: 'authorship' })
    if (input.factKey.length === 0) return refuse('InvalidArgument', ctx, { field: 'factKey' })
    if (input.factKey.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'factKey' })
    if (input.value.length === 0) return refuse('InvalidArgument', ctx, { field: 'value' })
    if (input.homeDocumentId !== undefined && (typeof input.homeDocumentId !== 'string' || input.homeDocumentId.length === 0)) return refuse('InvalidArgument', ctx, { field: 'homeDocumentId' })
    const citations = validateCitationsInput(input.citations, ctx)
    if (!citations.ok) return citations
    const res = await this.invoke<unknown>('createFact', '/emerald-store/create-fact', {
      wikiId: input.wikiId,
      documentId: input.documentId,
      factKey: input.factKey,
      value: input.value,
      citations: citations.value,
      ...(input.homeDocumentId !== undefined ? { homeDocumentId: input.homeDocumentId } : {})
    }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const view = validateFactView(res.value, ctx)
    if (!view.ok) return view
    if (view.value.documentId !== input.documentId || view.value.wikiId !== input.wikiId || view.value.factKey !== input.factKey || view.value.value !== input.value ||
        normalizeCitations(view.value.citations) !== normalizeCitations(citations.value)) {
      return refuse('EngineError', ctx, { subject: input.factKey, detail: 'fact create postcondition mismatch' })
    }
    return view
  }

  async writeDerivedDocument(input: WriteDerivedDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled'; payloadSha256: string; title: string; tags: readonly string[] }>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'documentType', 'title', 'tags', 'payload', 'correlationId'], ['wikiId', 'documentType', 'title', 'tags', 'payload', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0 || input.documentType !== 'test-run' || typeof input.title !== 'string' || typeof input.payload !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (input.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title' })
    const tags = validateTags(input.tags, ctx)
    if (!tags.ok) return tags
    const parsed = parseStructuredValue(input.payload, ctx)
    if (!parsed.ok) return refuse(parsed.refusal.name, ctx, { field: 'payload' })
    const canon = canonicalJsonString(parsed.value)
    if (canon !== input.payload) return refuse('InvalidArgument', ctx, { field: 'payload', detail: 'payload must be canonical JSON' })
    if (Buffer.byteLength(canon, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuse('OversizeInput', ctx, { field: 'payload' })
    const expectedSha = createHash('sha256').update(canon, 'utf8').digest('hex')
    const res = await this.invoke<unknown>('writeDerivedDocument', '/emerald-store/derived-documents/write', { wikiId: input.wikiId, documentType: input.documentType, title: input.title, tags: tags.value, payload: canon }, { correlationId: corr.value }, true)
    if (!res.ok) return res
    const v = res.value
    if (!isPlainObject(v) || typeof v.documentId !== 'string' || typeof v.revision !== 'number' || !Number.isInteger(v.revision) || v.revision < 1 ||
        (v.status !== 'created' && v.status !== 'reconciled') || v.payloadSha256 !== expectedSha || v.title !== input.title ||
        !Array.isArray(v.tags) || v.tags.some((t) => typeof t !== 'string') ||
        !v.tags.includes('emerald') || !v.tags.includes('emerald:doc:test-run') || !(v.tags as string[]).some((t) => t.startsWith('emerald:project:'))) {
      return refuse('EngineError', ctx, { detail: 'malformed derived receipt' })
    }
    return ok({ documentId: v.documentId, revision: v.revision, status: v.status, payloadSha256: v.payloadSha256, title: v.title, tags: [...(v.tags as string[])] })
  }

  async readDerivedDocuments(input: ReadDerivedDocumentsInput): Promise<Outcome<{ items: readonly DerivedDocumentView[]; hasMore: boolean }>> {
    const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/' })
    const c = closed(input, ['wikiId', 'documentType', 'tags', 'limit', 'offset', 'correlationId'], ['wikiId', 'documentType', 'correlationId'], ctx)
    if (!c.ok) return c
    const corr = validateCorr(input, ctx)
    if (!corr.ok) return corr
    if (typeof input.wikiId !== 'string' || input.wikiId.length === 0 || input.documentType !== 'test-run') return refuse('InvalidArgument', ctx, { field: 'body' })
    let tagsOut: string[] | undefined
    if (input.tags !== undefined) {
      const t = validateTags(input.tags, ctx)
      if (!t.ok) return t
      tagsOut = t.value
    }
    if (input.limit !== undefined && (typeof input.limit !== 'number' || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > limitValue('MAX_SEARCH_TOP_K'))) return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    if (input.offset !== undefined && (typeof input.offset !== 'number' || !Number.isInteger(input.offset) || input.offset < 0)) return refuse('InvalidArgument', ctx, { field: 'offset' })
    const res = await this.invoke<unknown>('readDerivedDocuments', '/emerald-store/derived-documents/read', {
      wikiId: input.wikiId,
      documentType: input.documentType,
      ...(tagsOut !== undefined ? { tags: tagsOut } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.offset !== undefined ? { offset: input.offset } : {})
    }, { correlationId: corr.value })
    if (!res.ok) return res
    const v = res.value
    const effectiveLimit = input.limit ?? limitValue('MAX_SEARCH_TOP_K')
    if (!isPlainObject(v) || !Array.isArray(v.items) || typeof v.hasMore !== 'boolean') return refuse('EngineError', ctx, { detail: 'malformed derived page' })
    if (v.items.length > effectiveLimit) return refuse('EngineError', ctx, { detail: 'derived page exceeds limit' })
    const items: DerivedDocumentView[] = []
    for (const it of v.items) {
      if (!isPlainObject(it) || typeof it.documentId !== 'string' || typeof it.revision !== 'number' || !Number.isInteger(it.revision) || it.revision < 0 ||
          typeof it.title !== 'string' || !Array.isArray(it.tags) || it.tags.some((t) => typeof t !== 'string') || typeof it.payload !== 'string') {
        return refuse('EngineError', ctx, { detail: 'malformed derived document' })
      }
      items.push({ documentId: it.documentId, revision: it.revision, title: it.title, tags: [...(it.tags as string[])], payload: it.payload })
    }
    return ok({ items, hasMore: v.hasMore })
  }
}
