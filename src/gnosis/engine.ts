import { ok, refuse, type Authorship, type CorrelationContext, type Outcome, type RefusalName } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import type { GnosisGraphWire } from '../code-graph/schema.js'

export interface EngineWiki {
  readonly id: string
  readonly name: string
}

export interface EngineWireNode {
  readonly document_id: string
  readonly node_id: string
  readonly kind: 'Content' | 'Fact' | 'Reference' | 'Community'
  readonly value: string | null
  readonly fact_key: string | null
  readonly target: [string, string] | null
}

export interface EngineWireEdge {
  readonly source: [string, string]
  readonly target: [string, string]
  readonly kind: string
  readonly state: string | null
  readonly cross_wiki: boolean
  readonly relation_type: string | null
}

export interface EngineGraph {
  readonly nodes: readonly EngineWireNode[]
  readonly edges: readonly EngineWireEdge[]
}

export interface EngineDocument {
  readonly documentId: string
  readonly wikiId: string
  readonly title: string
  readonly tags: readonly string[]
  readonly revision: number
  readonly graph?: EngineGraph
  readonly updatedAt?: string
}

export interface EngineProvenance {
  readonly caller: string
  readonly authorship: Authorship
}

export interface EngineBatchOperation {
  readonly method: 'updateDocument' | 'createDocument' | string
  readonly args: Record<string, unknown>
}

export interface EngineBatchResult {
  readonly applied: boolean
  readonly results: readonly { readonly documentId: string; readonly revision: number; readonly graphHash?: string; readonly token?: string; readonly status?: string }[]
  readonly failedOp?: number
  readonly error?: string
  readonly cursor?: string
  readonly warnings?: readonly string[]
}

export interface EngineQueryResult {
  readonly hits: readonly { readonly documentId: string; readonly nodeId?: string; readonly score: number; readonly snippet?: string; readonly citation?: unknown }[]
  readonly degraded?: string
}

export interface EngineFactView {
  readonly documentId: string
  readonly wikiId?: string
  readonly nodeId?: string
  readonly factKey: string
  readonly value: string
  readonly revision: number
  readonly citations: readonly { readonly wikiId?: string; readonly documentId: string; readonly nodeId?: string }[]
  readonly authorship: string
  readonly updatedAt?: string
  readonly attestation?: unknown
}

export interface EngineChangeBatch {
  readonly cursor: string
  readonly events: readonly { readonly kind: string; readonly documentId: string; readonly revision: number; readonly cursor?: string }[]
  readonly unknownFrames?: number
}

export interface GnosisEngine {
  listWikis(ctx: CorrelationContext): Promise<Outcome<readonly EngineWiki[]>>
  createWiki(name: string, ctx: CorrelationContext): Promise<Outcome<EngineWiki>>
  listDocuments(input: { readonly wikiId: string; readonly tags?: readonly string[]; readonly limit?: number; readonly offset?: number }, ctx: CorrelationContext): Promise<Outcome<readonly EngineDocument[]>>
  getDocument(documentId: string, ctx: CorrelationContext): Promise<Outcome<EngineDocument>>
  createDocument(input: { readonly wikiId: string; readonly title: string; readonly tags: readonly string[]; readonly caller?: string; readonly authorship?: Authorship }, ctx: CorrelationContext): Promise<Outcome<EngineDocument>>
  updateDocument(input: { readonly documentId: string; readonly baseRevision: number; readonly graph: EngineGraph; readonly title: string; readonly tags: readonly string[]; readonly caller?: string; readonly authorship?: Authorship }, ctx: CorrelationContext): Promise<Outcome<EngineDocument>>
  deleteDocument(documentId: string, ctx: CorrelationContext): Promise<Outcome<true>>
  batch(input: { readonly operations: readonly EngineBatchOperation[]; readonly atomic: boolean; readonly dryRun: boolean; readonly caller: string; readonly authorship?: Authorship }, ctx: CorrelationContext): Promise<Outcome<EngineBatchResult>>
  changes(input: { readonly cursor?: string; readonly limit: number }, ctx: CorrelationContext): Promise<Outcome<EngineChangeBatch>>
  query(input: { readonly query: string; readonly mode: string; readonly topK: number; readonly filters?: Record<string, unknown> }, ctx: CorrelationContext): Promise<Outcome<EngineQueryResult>>
  createFact(input: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<EngineFactView>>
  readFacts(wikiId: string, input: { readonly factKey?: string; readonly prefix?: string; readonly limit: number; readonly offset?: number }, ctx: CorrelationContext): Promise<Outcome<readonly EngineFactView[]>>
  getOntology(ctx: CorrelationContext): Promise<Outcome<unknown>>
  ontologyPost(path: string, body: unknown, ctx: CorrelationContext): Promise<Outcome<unknown>>
  status?(ctx: CorrelationContext): Promise<Outcome<{ readonly capabilities?: { readonly batchDeleteDocument?: boolean } }>>
}

export function toEngineGraph(wire: GnosisGraphWire): EngineGraph {
  return {
    nodes: wire.nodes.map((n) => ({
      document_id: n.document_id,
      node_id: n.node_id,
      kind: 'Content',
      value: n.value,
      fact_key: n.fact_key,
      target: n.target
    })),
    edges: wire.edges.map((e) => ({
      source: [e.from.document_id, e.from.node_id],
      target: [e.to.document_id, e.to.node_id],
      kind: e.kind,
      state: e.state ?? null,
      cross_wiki: false,
      relation_type: e.relation_type ?? null
    }))
  }
}

export function fromEngineGraph(documentId: string, graph: EngineGraph): GnosisGraphWire {
  return {
    document_id: documentId,
    nodes: graph.nodes.map((n) => ({
      document_id: n.document_id,
      node_id: n.node_id,
      kind: 'Content',
      value: n.value ?? '',
      fact_key: null,
      target: null
    })),
    edges: graph.edges.map((e) => ({
      document_id: documentId,
      kind: e.kind,
      from: { document_id: e.source[0], node_id: e.source[1] },
      to: { document_id: e.target[0], node_id: e.target[1] },
      ...(e.kind === 'Relation'
        ? {
            ...(e.relation_type !== null && e.relation_type !== undefined ? { relation_type: e.relation_type } : {}),
            state: null,
            cross_wiki: false
          }
        : {})
    }))
  }
}

export interface HttpEngineOptions {
  readonly baseUrl: string
  readonly token: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
}

const ENGINE_MAX_RESPONSE_BYTES = 4 * 1024 * 1024

export function mapEngineHttpError(status: number, body: unknown, ctx: CorrelationContext, notFound: RefusalName = 'DocumentNotFound'): Outcome<never> {
  const err = isPlainObject(body) ? body as { code?: unknown; error?: unknown } : {}
  const nested = isPlainObject(err.error) ? err.error as { code?: unknown } : {}
  const code = typeof err.code === 'string'
    ? err.code
    : typeof err.error === 'string'
      ? err.error
      : typeof nested.code === 'string'
        ? nested.code
        : ''
  if (status === 409 || code === 'conflict') return refuse('ConflictError', ctx, { detail: 'engine conflict' })
  if (status === 401 || code === 'unauthenticated') return refuse('Unauthenticated', ctx, { detail: 'engine unauthenticated' })
  if (status === 404) return refuse(notFound, ctx, { detail: 'engine resource not found' })
  if (status === 503 && code === 'vector_index_unavailable') return refuse('ProviderUnavailable', ctx, { detail: 'vector index unavailable' })
  if (status === 503 || status === 502 || status === 504) return refuse('EngineUnavailable', ctx, { detail: 'engine unavailable' })
  if (status === 400 || status === 422) return refuse('ValidationError', ctx, { detail: 'engine validation error' })
  return refuse('EngineError', ctx, { detail: 'engine request failed' })
}

function parseSseBlock(block: string, ctx: CorrelationContext, target: { events: { kind: string; documentId: string; revision: number; cursor?: string }[]; unknownFrames: number; cursor: string }): Outcome<true> {
  if (block.trim().length === 0) return ok(true)
  let eventName = 'message'
  const dataLines: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) continue
    if (line.startsWith('event:')) eventName = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return ok(true)
  if (eventName !== 'change' && eventName !== 'message') { target.unknownFrames += 1; return ok(true) }
  let parsed: unknown
  try { parsed = JSON.parse(dataLines.join('\n')) } catch { return refuse('EngineError', ctx, { detail: 'malformed engine change frame' }) }
  if (!isPlainObject(parsed)) return refuse('EngineError', ctx, { detail: 'malformed engine change frame' })
  if (typeof parsed.cursor === 'string') target.cursor = parsed.cursor
  const batchEvents = Array.isArray(parsed.events) ? parsed.events : [parsed]
  for (const e of batchEvents) {
    if (!isPlainObject(e)) return refuse('EngineError', ctx, { detail: 'malformed engine change event' })
    if (typeof e.kind !== 'string' || typeof e.documentId !== 'string' || typeof e.revision !== 'number' || !Number.isInteger(e.revision)) {
      target.unknownFrames += 1
      continue
    }
    target.events.push({ kind: e.kind, documentId: e.documentId, revision: e.revision, ...(typeof e.cursor === 'string' ? { cursor: e.cursor } : {}) })
  }
  return ok(true)
}

export function normalizeLoopbackOrigin(raw: string): string | null {
  try {
    const u = new URL(raw)
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1' || u.hostname === '[::1]'
    const cleanPath = u.pathname === '/' || u.pathname === ''
    if (u.protocol !== 'http:' || !loopback || u.username !== '' || u.password !== '' || !cleanPath || u.search !== '' || u.hash !== '') return null
    return u.origin
  } catch { return null }
}

export function isLoopbackHttpUrl(baseUrl: string): boolean {
  return normalizeLoopbackOrigin(baseUrl) !== null
}

export function createHttpGnosisEngine(opts: HttpEngineOptions): GnosisEngine {
  const doFetch = opts.fetchImpl ?? fetch
  const maxBytes = opts.maxResponseBytes ?? ENGINE_MAX_RESPONSE_BYTES
  const timeoutMs = opts.timeoutMs ?? 15000
  const origin = normalizeLoopbackOrigin(opts.baseUrl)
  type CallOpts = { readonly notFound?: RefusalName; readonly allow404?: boolean; readonly sse?: boolean; readonly body?: unknown; readonly noAuth?: boolean }
  const call = async <T>(method: 'GET' | 'POST' | 'DELETE', route: string, body: unknown, ctx: CorrelationContext, callOpts: CallOpts = {}): Promise<Outcome<T>> => {
    if (!origin) return refuse('InvalidArgument', ctx, { field: 'baseUrl', detail: 'engine endpoint must be a loopback HTTP origin' })
    const controller = new AbortController()
    let abortedByCaller = false
    const onAbort = (): void => { abortedByCaller = true; controller.abort() }
    if (ctx.signal) {
      if (ctx.signal.aborted) onAbort()
      else ctx.signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      if (ctx.signal) ctx.signal.removeEventListener('abort', onAbort)
    }
    try {
      const res = await doFetch(`${origin}${route}`, {
        method,
        redirect: 'manual',
        headers: {
          ...(callOpts.noAuth ? {} : { authorization: `Bearer ${opts.token}` }),
          'content-type': 'application/json',
          accept: callOpts.sse ? 'text/event-stream' : 'application/json',
          'x-provident-correlation': ctx.correlationId
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal
      })
      if (res.status >= 300 && res.status < 400) return refuse('EngineError', ctx, { detail: 'engine redirect refused' })
      if (res.status === 401) return refuse('Unauthenticated', ctx, { detail: 'engine unauthenticated' })
      const contentType = res.headers.get('content-type') ?? ''
      if (callOpts.sse && contentType.includes('text/event-stream')) {
        if (!res.ok) return mapEngineHttpError(res.status, null, ctx, callOpts.notFound ?? 'DocumentNotFound')
        return await readSseStream<T>(res, ctx, maxBytes)
      }
      const reader = res.body?.getReader?.()
      let text = ''
      if (reader) {
        const decoder = new TextDecoder()
        let total = 0
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          total += chunk.value.byteLength
          if (total > maxBytes) {
            try { await reader.cancel() } catch { /* ignore */ }
            return refuse('EngineError', ctx, { detail: 'engine response too large' })
          }
          text += decoder.decode(chunk.value, { stream: true })
        }
        text += decoder.decode()
      } else {
        text = await res.text()
        if (Buffer.byteLength(text, 'utf8') > maxBytes) return refuse('EngineError', ctx, { detail: 'engine response too large' })
      }
      let parsed: unknown = null
      if (text.length > 0) {
        try { parsed = JSON.parse(text) } catch {
          if (!res.ok) return mapEngineHttpError(res.status, null, ctx, callOpts.notFound ?? 'DocumentNotFound')
          return refuse('EngineError', ctx, { detail: 'malformed engine envelope' })
        }
      }
      if (callOpts.allow404 && res.status === 404) return refuse(callOpts.notFound ?? 'DocumentNotFound', ctx, { detail: 'engine resource not found' })
      if (!res.ok) return mapEngineHttpError(res.status, parsed, ctx, callOpts.notFound ?? 'DocumentNotFound')
      if (!isPlainObject(parsed)) return refuse('EngineError', ctx, { detail: 'malformed engine envelope' })
      const envelope = parsed as { ok?: unknown; value?: unknown; error?: unknown }
      if (envelope.ok === true && envelope.value !== undefined) return ok(envelope.value as T)
      if (envelope.ok === false) {
        const err = isPlainObject(envelope.error) ? envelope.error : {}
        return mapEngineHttpError(res.status, err, ctx, callOpts.notFound ?? 'DocumentNotFound')
      }
      return refuse('EngineError', ctx, { detail: 'malformed engine envelope' })
    } catch {
      if (abortedByCaller || ctx.signal?.aborted) return refuse('EngineUnavailable', ctx, { detail: 'engine request aborted' })
      return refuse('EngineUnavailable', ctx, { detail: 'engine unreachable' })
    } finally {
      cleanup()
    }
  }
  const readSseStream = async <T>(res: Response, ctx: CorrelationContext, maxBytes: number): Promise<Outcome<T>> => {
    const reader = res.body?.getReader?.()
    if (!reader) return refuse('EngineError', ctx, { detail: 'engine change stream unavailable' })
    const decoder = new TextDecoder()
    const state: { events: { kind: string; documentId: string; revision: number; cursor?: string }[]; unknownFrames: number; cursor: string } = { events: [], unknownFrames: 0, cursor: '0' }
    let text = ''
    let total = 0
    let finishTimer: ReturnType<typeof setTimeout> | null = null
    let settle: ((out: Outcome<T>) => void) | null = null
    const done = new Promise<Outcome<T>>((resolve) => { settle = resolve })
    const finish = (out: Outcome<T>): void => { if (finishTimer) clearTimeout(finishTimer); finishTimer = null; settle?.(out); settle = null }
    const scheduleFinish = (): void => {
      if (state.events.length === 0 || finishTimer) return
      finishTimer = setTimeout(() => { void closeReader(); finish(ok({ cursor: state.cursor, events: state.events, unknownFrames: state.unknownFrames } as unknown as T)) }, 25)
    }
    const closeReader = async (): Promise<void> => { try { await reader.cancel() } catch { /* ignore */ } }
    void (async () => {
      try {
        while (true) {
          const chunk = await reader.read()
          if (chunk.done) break
          total += chunk.value.byteLength
          if (total > maxBytes) { await closeReader(); finish(refuse('EngineError', ctx, { detail: 'engine response too large' })); return }
          text += decoder.decode(chunk.value, { stream: true })
          text = text.replace(/\r\n/g, '\n')
          let idx: number
          while ((idx = text.indexOf('\n\n')) >= 0) {
            const block = text.slice(0, idx)
            text = text.slice(idx + 2)
            const parsedBlock = parseSseBlock(block, ctx, state)
            if (!parsedBlock.ok) { await closeReader(); finish(parsedBlock as Outcome<T>); return }
          }
          scheduleFinish()
        }
        text += decoder.decode()
        text = text.replace(/\r\n/g, '\n')
        if (text.trim().length > 0) {
          const parsedBlock = parseSseBlock(text, ctx, state)
          if (!parsedBlock.ok) { finish(parsedBlock as Outcome<T>); return }
        }
        finish(ok({ cursor: state.cursor, events: state.events, unknownFrames: state.unknownFrames } as unknown as T))
      } catch {
        await closeReader()
        if (ctx.signal?.aborted) finish(refuse('Unauthenticated', ctx, { detail: 'engine request aborted by revocation' }))
        else if (state.events.length > 0) finish(ok({ cursor: state.cursor, events: state.events, unknownFrames: state.unknownFrames } as unknown as T))
        else finish(refuse('EngineUnavailable', ctx, { detail: 'engine change stream closed' }))
      }
    })()
    return done
  }
  const changesWithRetry = async (input: { readonly cursor?: string; readonly limit: number }, ctx: CorrelationContext): Promise<Outcome<EngineChangeBatch>> => {
    let last: Outcome<EngineChangeBatch> = refuse('EngineUnavailable', ctx, { detail: 'engine change stream unavailable' })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const params = new URLSearchParams({ limit: String(input.limit) })
      if (input.cursor !== undefined) params.set('since', input.cursor)
      last = await call<EngineChangeBatch>('GET', `/changes?${params.toString()}`, undefined, ctx, { sse: true })
      if (last.ok) return last
      if (last.refusal.name !== 'EngineUnavailable') return last
      if (attempt < 2) await new Promise((r) => setTimeout(r, 10 * (attempt + 1)))
    }
    return last
  }
  const provenance = (input: { caller?: string; authorship?: string }): Record<string, unknown> => ({
    ...(input.caller !== undefined ? { caller: input.caller } : {}),
    ...(input.authorship !== undefined ? { authorship: input.authorship } : {})
  })
  return {
    listWikis: (ctx) => call('GET', '/wikis', undefined, ctx),
    createWiki: (name, ctx) => call('POST', '/wikis', { name }, ctx),
    listDocuments: (input, ctx) => {
      const params = new URLSearchParams({ wiki_id: input.wikiId })
      if (input.tags && input.tags.length > 0) params.set('tags', input.tags.join(','))
      if (input.limit !== undefined) params.set('limit', String(input.limit))
      if (input.offset !== undefined) params.set('offset', String(input.offset))
      return call('GET', `/documents?${params.toString()}`, undefined, ctx)
    },
    getDocument: (documentId, ctx) => call('GET', `/documents/${encodeURIComponent(documentId)}`, undefined, ctx, { allow404: true, notFound: 'DocumentNotFound' }),
    createDocument: (input, ctx) => call('POST', '/documents', { wikiId: input.wikiId, title: input.title, tags: input.tags, ...provenance(input) }, ctx),
    updateDocument: (input, ctx) => call('POST', `/documents/${encodeURIComponent(input.documentId)}/update`, { base_revision: input.baseRevision, graph: input.graph, title: input.title, tags: input.tags, ...provenance(input) }, ctx, { notFound: 'DocumentNotFound' }),
    deleteDocument: (documentId, ctx) => call('DELETE', `/documents/${encodeURIComponent(documentId)}`, undefined, ctx, { allow404: true, notFound: 'DocumentNotFound' }),
    batch: (input, ctx) => call('POST', '/batch', { schemaVersion: 1, idFormat: 'opaque-string-v1', payload: { operations: input.operations, atomic: input.atomic, dryRun: input.dryRun, caller: input.caller, ...(input.authorship ? { authorship: input.authorship } : {}) } }, ctx),
    changes: (input, ctx) => changesWithRetry(input, ctx),
    query: (input, ctx) => call('POST', '/rag/query', input, ctx),
    createFact: (input, ctx) => call('POST', '/graph/facts', input, ctx),
    readFacts: (wikiId, input, ctx) => {
      if (input.factKey !== undefined) {
        return call('GET', `/wikis/${encodeURIComponent(wikiId)}/facts/${encodeURIComponent(input.factKey)}`, undefined, ctx, { allow404: true, notFound: 'DocumentNotFound' })
          .then((r) => r.ok ? ok([r.value as EngineFactView]) : r)
      }
      const params = new URLSearchParams({ limit: String(input.limit) })
      if (input.prefix !== undefined) params.set('prefix', input.prefix)
      if (input.offset !== undefined) params.set('offset', String(input.offset))
      return call('GET', `/wikis/${encodeURIComponent(wikiId)}/facts?${params.toString()}`, undefined, ctx, { notFound: 'WikiNotFound' })
    },
    getOntology: (ctx) => call('GET', '/ontology', undefined, ctx),
    ontologyPost: (path, body, ctx) => call('POST', path, body, ctx, { notFound: 'InvalidArgument' }),
    status: (ctx) => call('GET', '/engine/status', undefined, ctx, { noAuth: true })
  }
}
