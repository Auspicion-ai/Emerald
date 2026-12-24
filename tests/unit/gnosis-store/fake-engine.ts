import { ok, refuse, type CorrelationContext, type Outcome } from '../../../src/shared/emerald/result.js'
import type {
  EngineChangeBatch,
  EngineDocument,
  EngineFactView,
  EngineGraph,
  EngineQueryResult,
  EngineWiki,
  GnosisEngine
} from '../../../src/gnosis/engine.js'

interface StoredDoc {
  documentId: string
  updatedAt?: string
  wikiId: string
  title: string
  tags: string[]
  revision: number
  graph?: EngineGraph
}

export class FakeGnosisEngine implements GnosisEngine {
  wikis = new Map<string, EngineWiki>()
  docs = new Map<string, StoredDoc>()
  facts: EngineFactView[] = []
  ontologyCalls: { path: string; body: unknown }[] = []
  ontology = new Map<string, unknown>()
  private wikiSeq = 1
  private docSeq = 1
  batchConflict = false
  batchDeleteDocument = true
  batchDeleteUnsupported = false
  loseNextDeleteBatchReplyAfterApply = false
  failDeleteBatchBeforeApply = false
  postCommitWarning = false
  loseNextUpdateReply = false
  loseNextFactReply = false
  malformedCreateResult = false
  ontologyConflict = false
  ontologyFailOnce = false
  batchDelayMs = 0
  loseNextBatchReplyAfterApply = false
  failNextDelete = false
  filterSeen: Record<string, unknown> | undefined
  ignoreFactScope = false
  queryHitsCount: number | null = null
  badQueryCitation = false
  factWikiOverride: string | null = null
  failListAfterNextUpdateReply = false
  failNextListCount = 0
  applyDespiteAbort = false
  queryDegraded = false
  malformedQuery = false
  unavailableDocument: string | null = null
  factValueOverride: string | null = null
  loseNextCreateReply = false
  provenance: { op: string; documentId?: string; caller?: string; authorship?: string }[] = []
  changesFixture: EngineChangeBatch = { cursor: '0', events: [] }

  async listWikis(): Promise<Outcome<readonly EngineWiki[]>> {
    return ok([...this.wikis.values()])
  }
  async createWiki(name: string): Promise<Outcome<EngineWiki>> {
    const existing = [...this.wikis.values()].find((w) => w.name === name)
    if (existing) return refuse('ConflictError', { correlationId: 'fake' }, { detail: 'wiki exists' })
    const wiki = { id: `wiki-${this.wikiSeq++}`, name }
    this.wikis.set(wiki.id, wiki)
    return ok(wiki)
  }
  async listDocuments(input: { wikiId: string; tags?: readonly string[]; limit?: number; offset?: number }): Promise<Outcome<readonly EngineDocument[]>> {
    if (this.failNextListCount > 0) { this.failNextListCount -= 1; return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'list unavailable' }) }
    let docs = [...this.docs.values()].filter((d) => d.wikiId === input.wikiId)
    if (input.tags && input.tags.length > 0) docs = docs.filter((d) => input.tags!.every((t) => d.tags.includes(t)))
    docs.sort((a, b) => a.documentId.localeCompare(b.documentId))
    const offset = input.offset ?? 0
    const limit = input.limit ?? 100
    return ok(docs.slice(offset, offset + limit).map((d) => ({ ...d, tags: [...d.tags], ...(d.graph ? { graph: d.graph } : {}) })))
  }
  async getDocument(documentId: string): Promise<Outcome<EngineDocument>> {
    if (this.unavailableDocument === documentId) return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'engine unreachable' })
    const doc = this.docs.get(documentId)
    if (!doc) return refuse('DocumentNotFound', { correlationId: 'fake' }, { subject: documentId })
    return ok({ ...doc, tags: [...doc.tags], ...(doc.graph ? { graph: doc.graph } : {}) })
  }
  async createDocument(input: { wikiId: string; title: string; tags: readonly string[]; caller?: string; authorship?: string }): Promise<Outcome<EngineDocument>> {
    if (!this.wikis.has(input.wikiId)) return refuse('WikiNotFound', { correlationId: 'fake' }, { subject: input.wikiId })
    const doc: StoredDoc = { documentId: `doc-${this.docSeq++}`, wikiId: input.wikiId, title: input.title, tags: [...input.tags], revision: 0, updatedAt: '2026-01-01T00:00:00.000Z' }
    this.docs.set(doc.documentId, doc)
    this.provenance.push({ op: 'createDocument', documentId: doc.documentId, ...(input.caller ? { caller: input.caller } : {}), ...(input.authorship ? { authorship: input.authorship } : {}) })
    if (this.loseNextCreateReply) { this.loseNextCreateReply = false; return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'lost create reply' }) }
    return ok({ ...doc, tags: [...doc.tags] })
  }
  async updateDocument(input: { documentId: string; baseRevision: number; graph: EngineGraph; title: string; tags: readonly string[]; caller?: string; authorship?: string }): Promise<Outcome<EngineDocument>> {
    const doc = this.docs.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', { correlationId: 'fake' }, { subject: input.documentId })
    if (doc.revision !== input.baseRevision) return refuse('ConflictError', { correlationId: 'fake' }, { subject: input.documentId, detail: 'revision conflict' })
    doc.revision += 1
    doc.graph = input.graph
    doc.title = input.title
    doc.tags = [...input.tags]
    this.provenance.push({ op: 'updateDocument', documentId: doc.documentId, ...(input.caller ? { caller: input.caller } : {}), ...(input.authorship ? { authorship: input.authorship } : {}) })
    if (this.loseNextUpdateReply) {
      this.loseNextUpdateReply = false
      if (this.failListAfterNextUpdateReply) { this.failListAfterNextUpdateReply = false; this.failNextListCount = 2 }
      return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'lost update reply' })
    }
    return ok({ ...doc, tags: [...doc.tags], graph: input.graph })
  }
  async deleteDocument(documentId: string, ctx?: CorrelationContext): Promise<Outcome<true>> {
    if (this.failNextDelete) { this.failNextDelete = false; return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'delete failed' }) }
    if (!this.docs.has(documentId)) return refuse('DocumentNotFound', { correlationId: 'fake' }, { subject: documentId })
    this.docs.delete(documentId)
    this.provenance.push({ op: 'deleteDocument', documentId, ...(ctx?.actor ? { caller: ctx.actor } : {}) })
    return ok(true)
  }
  async batch(input: { operations: readonly { method: string; args: Record<string, unknown> }[]; atomic: boolean; dryRun: boolean; caller: string; authorship?: string }, ctx?: CorrelationContext): Promise<Outcome<{ applied: boolean; results: readonly { documentId: string; revision: number; graphHash?: string; token?: string; status?: string }[]; failedOp?: number; error?: string; cursor?: string; warnings?: readonly string[] }>> {
    this.provenance.push({ op: 'batch', caller: input.caller, ...(input.authorship ? { authorship: input.authorship } : {}) })
    if (this.batchConflict) {
      this.batchConflict = false
      return refuse('ConflictError', { correlationId: 'fake' }, { detail: 'batch conflict' })
    }
    const planned: { doc: StoredDoc; args: Record<string, unknown>; delete?: boolean }[] = []
    for (let i = 0; i < input.operations.length; i += 1) {
      const op = input.operations[i]!
      const args = op.args
      const documentId = args.documentId as string
      const doc = this.docs.get(documentId)
      if (!doc) return refuse('DocumentNotFound', { correlationId: 'fake' }, { subject: documentId })
      const isDelete = op.method === 'deleteDocument'
      if (!isDelete && doc.revision !== args.base_revision) return refuse('ConflictError', { correlationId: 'fake' }, { subject: documentId })
      planned.push({ doc, args, ...(isDelete ? { delete: true } : {}) })
    }
    if (this.batchDelayMs > 0) await new Promise((r) => setTimeout(r, this.batchDelayMs))
    if (ctx?.signal?.aborted && !this.applyDespiteAbort) return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'aborted' })
    if (input.dryRun) {
      return ok({ applied: true, results: planned.map((p) => ({ documentId: p.doc.documentId, revision: p.doc.revision + 1 })) })
    }
    const results = []
    for (let i = 0; i < planned.length; i += 1) {
      const p = planned[i]!
      this.provenance.push({ op: 'batch-op', documentId: p.doc.documentId, ...(typeof p.args.caller === 'string' ? { caller: p.args.caller } : {}), ...(typeof p.args.authorship === 'string' ? { authorship: p.args.authorship } : {}) })
      if (p.delete) {
        this.docs.delete(p.doc.documentId)
        results.push({ documentId: p.doc.documentId, revision: 0, status: 'deleted' })
      } else {
        p.doc.revision += 1
        p.doc.graph = p.args.graph as EngineGraph
        if (typeof p.args.title === 'string') p.doc.title = p.args.title
        if (Array.isArray(p.args.tags)) p.doc.tags = [...(p.args.tags as string[])]
        results.push({ documentId: p.doc.documentId, revision: p.doc.revision, token: String(i + 1) })
      }
    }
    if (ctx?.signal?.aborted) return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'aborted after commit' })
    if (this.loseNextDeleteBatchReplyAfterApply && planned.some((p) => p.delete)) {
      this.loseNextDeleteBatchReplyAfterApply = false
      return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'lost delete batch reply' })
    }
    if (this.loseNextBatchReplyAfterApply) {
      this.loseNextBatchReplyAfterApply = false
      return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'lost batch reply' })
    }
    return ok({ applied: true, results, cursor: String(planned.length), ...(this.postCommitWarning ? { warnings: ['post-commit-side-effect'] } : {}) })
  }
  async status(): Promise<Outcome<{ readonly capabilities?: { readonly batchDeleteDocument?: boolean } }>> {
    if (this.batchDeleteUnsupported) return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'status unavailable' })
    return ok({ capabilities: { batchDeleteDocument: this.batchDeleteDocument } })
  }
  async changes(input: { cursor?: string; limit: number }): Promise<Outcome<EngineChangeBatch>> {
    return ok({ cursor: this.changesFixture.cursor, events: this.changesFixture.events.slice(0, input.limit) })
  }
  async query(input: { query: string; mode: string; topK: number; filters?: Record<string, unknown> }): Promise<Outcome<EngineQueryResult>> {
    this.filterSeen = input.filters
    if (input.mode === 'vector' && input.query === 'vector-unavailable') {
      return refuse('ProviderUnavailable', { correlationId: 'fake' }, { detail: 'vector index unavailable' })
    }
    if (this.malformedQuery) return ok({ hits: 'bad' as never })
    if (this.queryHitsCount !== null) {
      return ok({ hits: Array.from({ length: this.queryHitsCount }, (_, i) => ({ documentId: `doc-${i + 1}`, nodeId: 'f:root', score: 0.9, snippet: 'hit', ...(this.badQueryCitation ? { citation: { documentId: 'doc-1', evil: true } } : {}) })) })
    }
    if (this.queryDegraded) return ok({ hits: [{ documentId: 'doc-1', nodeId: 'f:root', score: 0.9, snippet: 'hit' }], degraded: 'vector-unavailable' })
    return ok({ hits: [{ documentId: 'doc-1', nodeId: 'f:root', score: 0.9, snippet: 'hit', ...(this.badQueryCitation ? { citation: { documentId: 'doc-1', evil: true } } : {}) }] })
  }
  async createFact(input: Record<string, unknown>): Promise<Outcome<EngineFactView>> {
    const key = input.factKey as string
    if (this.facts.some((f) => f.factKey === key)) return refuse('ConflictError', { correlationId: 'fake' }, { detail: 'duplicate fact key' })
    const view: EngineFactView = {
      documentId: input.documentId as string,
      wikiId: this.factWikiOverride ?? (input.wikiId as string),
      factKey: key,
      value: this.factValueOverride ?? (input.value as string),
      revision: 1,
      citations: (input.citations as { documentId: string; nodeId?: string }[]) ?? [],
      authorship: input.authorship as string
    }
    this.provenance.push({ op: 'createFact', documentId: view.documentId, ...(typeof input.caller === 'string' ? { caller: input.caller } : {}), ...(typeof input.authorship === 'string' ? { authorship: input.authorship } : {}) })
    this.facts.push(view)
    if (this.loseNextFactReply) { this.loseNextFactReply = false; return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'lost fact reply' }) }
    return ok(view)
  }
  async readFacts(wikiId: string, input: { factKey?: string; prefix?: string; limit: number }): Promise<Outcome<readonly EngineFactView[]>> {
    let facts = this.ignoreFactScope ? [...this.facts] : this.facts.filter((f) => f.wikiId === wikiId)
    if (input.factKey !== undefined && !this.ignoreFactScope) facts = facts.filter((f) => f.factKey === input.factKey)
    if (input.prefix !== undefined && !this.ignoreFactScope) facts = facts.filter((f) => f.factKey.startsWith(input.prefix!))
    return ok(facts.slice(0, input.limit))
  }
  async getOntology(): Promise<Outcome<unknown>> {
    return ok({ types: [...this.ontology.keys()] })
  }
  async ontologyPost(path: string, body: unknown, _ctx?: CorrelationContext): Promise<Outcome<unknown>> {
    if (this.ontologyFailOnce) { this.ontologyFailOnce = false; return refuse('EngineUnavailable', { correlationId: 'fake' }, { detail: 'ontology unavailable' }) }
    if (this.ontologyConflict && path === '/ontology/types') return refuse('ConflictError', { correlationId: 'fake' }, { detail: 'ontology conflict' })
    this.ontologyCalls.push({ path, body })
    if (path === '/ontology/types' && body && typeof body === 'object') {
      const name = (body as { name?: string }).name
      if (name) this.ontology.set(name, body)
    }
    return ok({ applied: true })
  }
}

void (null as unknown as CorrelationContext)
