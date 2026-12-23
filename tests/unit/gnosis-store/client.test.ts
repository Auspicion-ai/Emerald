import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import type { LogRecord } from '../../../src/shared/emerald/log.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { createHttpBridgeClient, GnosisCodeStore, type BridgeCallContext, type BridgeClient, type BridgeRoute } from '../../../src/gnosis/client.js'
import { clock, corr } from './helpers.js'

async function parseGraph(text = 'export const a = 1;\n'): Promise<SourceFileGraph> {
  const res = await parseFile({ path: 'src/a.ts', language: 'typescript', text, correlationId: corr }, { clock })
  if (!res.ok) throw new Error('parse failed')
  return res.value
}

class FakeBridge implements BridgeClient {
  calls: { route: BridgeRoute; body: unknown; ctx: BridgeCallContext }[] = []
  handler: (route: BridgeRoute, body: unknown, ctx: BridgeCallContext) => Promise<Outcome<unknown>> | Outcome<unknown> = () => ({ ok: true, value: null })
  throws = false
  async post<T>(route: BridgeRoute, body: unknown, ctx: BridgeCallContext): Promise<Outcome<T>> {
    this.calls.push({ route, body, ctx })
    if (this.throws) throw new Error('bridge exploded with Bearer secret-token-value')
    return await this.handler(route, body, ctx) as Outcome<T>
  }
}

function makeStore(handler?: FakeBridge['handler'], opts: { fault?: (point: string, ctx: { correlationId: string; operation: string }) => boolean } = {}) {
  const bridge = new FakeBridge()
  if (handler) bridge.handler = handler
  const records: LogRecord[] = []
  const sink = { write: (r: LogRecord) => { records.push(r) } }
  const store = new GnosisCodeStore({ bridge, clock, sink, ...(opts.fault ? { fault: opts.fault } : {}) })
  return { bridge, records, store }
}

const reviewId = 'rev-0123456789abcdef'

describe('gnosis-store client validation, response checks, faults, and logging', () => {
  it('validates closed inputs and bounds before transport', async () => {
    const { bridge, store } = makeStore()
    const graph = await parseGraph()
    const calls = async (p: Promise<Outcome<unknown>>, name: string, field?: string) => {
      const out = await p
      expect(out.ok, name).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, name).toBe(name.startsWith('Unknown') ? 'UnknownField' : name.startsWith('Missing') ? 'MissingField' : name.startsWith('Oversize') ? 'OversizeInput' : name.startsWith('Value') ? 'ValueOutOfRange' : name.startsWith('Cascade') ? 'CascadeLimitExceeded' : name.startsWith('Search') ? 'SearchQueryInvalid' : name.includes('Graph') ? out.refusal.name : 'InvalidArgument')
        if (field) expect(out.refusal.field, name).toContain(field)
      }
    }
    await calls(store.openProject({ name: '', correlationId: corr }), 'Invalid', 'name')
    await calls(store.openProject({ name: 'x'.repeat(limitValue('MAX_PROJECT_NAME_CHARS') + 1), correlationId: corr }), 'Oversize', 'name')
    await calls(store.openProject({ name: 'ok', projectId: 'bad id', correlationId: corr }), 'Invalid', 'projectId')
    await calls(store.commitFile({ documentId: 'doc-1', baseRevision: -1, graph, title: 't', tags: [], correlationId: corr }), 'Invalid', 'baseRevision')
    await calls(store.commitFile({ documentId: 'doc-1', baseRevision: 0, graph, title: 'x'.repeat(limitValue('MAX_TITLE_CHARS') + 1), tags: [], correlationId: corr }), 'Oversize', 'title')
    await calls(store.commitFile({ documentId: 'doc-1', baseRevision: 0, graph, title: 't', tags: [], correlationId: corr, authority: 'admin' } as never), 'Unknown', 'authority')
    await calls(store.commitFile({ documentId: 'doc-1', baseRevision: 0, graph, title: 't', tags: ['emerald:project:x'], correlationId: corr }), 'Invalid', 'tags')
    await calls(store.commitBatch({ operations: Array.from({ length: limitValue('MAX_CASCADE_FILES') + 1 }, (_, i) => ({ documentId: `d${i}`, baseRevision: 0, graph, title: 't', tags: [] })), correlationId: corr }), 'Cascade', 'operations')
    await calls(store.commitBatch({ operations: [{ documentId: 'd1', baseRevision: 0, graph, title: 't', tags: [] }, { documentId: 'd1', baseRevision: 0, graph, title: 't', tags: [] }], correlationId: corr }), 'Invalid', 'operations')
    await calls(store.commitBatch({ operations: [{ documentId: 'd1', baseRevision: 0, graph, title: 't', tags: [] }], correlationId: corr, dryRun: 'yes' } as never), 'Invalid', 'dryRun')
    await calls(store.commitBatch({ operations: [], correlationId: corr }), 'Invalid', 'operations')
    await calls(store.approveNewSourceDocument({ reviewId: 'bad', projectId: 'prj-abc', path: 'src/a.ts', language: 'typescript', graph, title: 'a', tags: [], manifestBaseRevision: 0, correlationId: corr }), 'Invalid', 'reviewId')
    await calls(store.approveNewSourceDocument({ reviewId, projectId: 'prj-abc', path: 'src/a.ts', language: 'typescript', graph, title: 'a', tags: [], manifestBaseRevision: 0, correlationId: corr, comment: 'hi' } as never), 'Unknown', 'comment')
    await calls(store.approveNewSourceDocument({ reviewId, projectId: 'prj-abc', path: 'src/a.ts', language: 'typescript', graph, title: 'a', tags: [], manifestBaseRevision: -1, correlationId: corr }), 'Invalid', 'manifestBaseRevision')
    await calls(store.approveStagedBatch({ reviewId, operations: [{ documentId: 'd1', baseRevision: 0, graph, title: 't', tags: [], expectedGraphHash: '0'.repeat(64), origin: 'llm' } as never], correlationId: corr }), 'Unknown', 'origin')
    await calls(store.approveStagedBatch({ reviewId, operations: [{ documentId: 'd1', baseRevision: 0, graph, title: 't', tags: [] } as never], correlationId: corr }), 'Missing', 'expectedGraphHash')
    await calls(store.approveStagedBatch({ reviewId, operations: [], correlationId: corr }), 'Invalid', 'operations')
    await calls(store.approvePendingFact({ reviewId, wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [], correlationId: corr }), 'Invalid', 'citations')
    await calls(store.approvePendingFact({ reviewId, wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], correlationId: corr, authorship: 'Operator' } as never), 'Unknown', 'authorship')
    await calls(store.approvePendingFact({ reviewId, wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], correlationId: corr, comment: 'x' } as never), 'Unknown', 'comment')
    await calls(store.createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], authorship: 'bogus' as never, correlationId: corr }), 'Invalid', 'authorship')
    await calls(store.createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [], authorship: 'Operator', correlationId: corr }), 'Invalid', 'citations')
    await calls(store.createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1', extra: 1 } as never], authorship: 'Operator', correlationId: corr }), 'Unknown', 'extra')
    await calls(store.createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], authorship: 'Operator', correlationId: corr, tier: 'full' } as never), 'Unknown', 'tier')
    await calls(store.readFacts({ wikiId: 'wiki-1', factKey: 'a', prefix: 'b', correlationId: corr }), 'Invalid', 'prefix')
    await calls(store.readFacts({ wikiId: 'wiki-1', limit: 0, correlationId: corr }), 'Value', 'limit')
    await calls(store.readFacts({ wikiId: 'wiki-1', factKey: 'k'.repeat(limitValue('MAX_FACT_KEY_CHARS') + 1), correlationId: corr }), 'Oversize', 'factKey')
    await calls(store.subscribeChanges({ cursor: 'abc', correlationId: corr }), 'Invalid', 'cursor')
    await calls(store.subscribeChanges({ limit: limitValue('MAX_CHANGE_BATCH_EVENTS') + 1, correlationId: corr }), 'Value', 'limit')
    await calls(store.query({ query: '', mode: 'keyword', topK: 5, correlationId: corr }), 'Search', 'query')
    await calls(store.query({ query: 'q'.repeat(limitValue('MAX_SEARCH_QUERY_CHARS') + 1), mode: 'keyword', topK: 5, correlationId: corr }), 'Search', 'query')
    await calls(store.query({ query: 'q', mode: 'bad' as never, topK: 5, correlationId: corr }), 'Value', 'mode')
    await calls(store.query({ query: 'q', mode: 'keyword', topK: 0, correlationId: corr }), 'Value', 'topK')
    await calls(store.writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 't', tags: ['emerald:project:x'], payload: '{}', correlationId: corr }), 'Invalid', 'tags')
    await calls(store.writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 't', tags: [], payload: '{bad', correlationId: corr }), 'Invalid', 'payload')
    await calls(store.writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 't', tags: [], payload: '{ "a": 1 }', correlationId: corr }), 'Invalid', 'payload')
    await calls(store.writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 'x'.repeat(limitValue('MAX_TITLE_CHARS') + 1), tags: [], payload: '{}', correlationId: corr }), 'Oversize', 'title')
    await calls(store.readDerivedDocuments({ wikiId: 'wiki-1', documentType: 'test-run', tags: ['emerald:doc:x'], correlationId: corr }), 'Invalid', 'tags')
    await calls(store.readDerivedDocuments({ wikiId: 'wiki-1', documentType: 'test-run', limit: 0, correlationId: corr }), 'Value', 'limit')
    await calls(store.readDerivedDocuments({ wikiId: 'wiki-1', documentType: 'test-run', offset: -1, correlationId: corr }), 'Invalid', 'offset')
    await calls(store.getFileDocuments({ documentIds: [], correlationId: corr }), 'Invalid', 'documentIds')
    await calls(store.getFileDocuments({ documentIds: Array.from({ length: limitValue('MAX_PROJECT_FILES') + 1 }, (_, i) => `d${i}`), correlationId: corr }), 'Oversize', 'documentIds')
    await calls(store.readDocumentNode({ documentId: 'doc-1', nodeId: 5 as never, correlationId: corr }), 'Invalid', 'nodeId')
    expect(bridge.calls.length).toBe(0)
  })

  it('validates malformed bridge responses without throwing and emits one redacted refusal log each', async () => {
    const graph = await parseGraph()
    const validCases: { name: string; call: (s: GnosisCodeStore) => Promise<Outcome<unknown>> }[] = [
      { name: 'openProject', call: (s) => s.openProject({ name: 'x', correlationId: corr }) },
      { name: 'getProject', call: (s) => s.getProject({ projectId: 'prj-abc', correlationId: corr }) },
      { name: 'listProjects', call: (s) => s.listProjects({ correlationId: corr }) },
      { name: 'listFiles', call: (s) => s.listFiles({ wikiId: 'wiki-1', correlationId: corr }) },
      { name: 'getFileDocument', call: (s) => s.getFileDocument({ documentId: 'doc-1', correlationId: corr }) },
      { name: 'getFileDocuments', call: (s) => s.getFileDocuments({ documentIds: ['doc-1'], correlationId: corr }) },
      { name: 'readDocumentNode', call: (s) => s.readDocumentNode({ documentId: 'doc-1', correlationId: corr }) },
      { name: 'createSourceDocument', call: (s) => s.createSourceDocument({ wikiId: 'wiki-1', projectId: 'prj-abc', path: 'src/a.ts', correlationId: corr }) },
      { name: 'commitFile', call: (s) => s.commitFile({ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], correlationId: corr }) },
      { name: 'commitBatch', call: (s) => s.commitBatch({ operations: [{ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [] }], correlationId: corr }) },
      { name: 'approveNewSourceDocument', call: (s) => s.approveNewSourceDocument({ reviewId, projectId: 'prj-abc', path: 'src/a.ts', language: 'typescript', graph, title: 'a', tags: [], manifestBaseRevision: 0, correlationId: corr }) },
      { name: 'approveStagedBatch', call: (s) => s.approveStagedBatch({ reviewId, operations: [{ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], expectedGraphHash: '0'.repeat(64) }], correlationId: corr }) },
      { name: 'approvePendingFact', call: (s) => s.approvePendingFact({ reviewId, wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], correlationId: corr }) },
      { name: 'subscribeChanges', call: (s) => s.subscribeChanges({ correlationId: corr }) },
      { name: 'query', call: (s) => s.query({ query: 'q', mode: 'keyword', topK: 5, correlationId: corr }) },
      { name: 'readFacts', call: (s) => s.readFacts({ wikiId: 'wiki-1', correlationId: corr }) },
      { name: 'createFact', call: (s) => s.createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], authorship: 'Operator', correlationId: corr }) },
      { name: 'writeDerivedDocument', call: (s) => s.writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 't', tags: [], payload: '{}', correlationId: corr }) },
      { name: 'readDerivedDocuments', call: (s) => s.readDerivedDocuments({ wikiId: 'wiki-1', documentType: 'test-run', correlationId: corr }) }
    ]
    for (const c of validCases) {
      const { store, records } = makeStore(() => ({ ok: true, value: { bad: true } }))
      const out = await c.call(store)
      expect(out.ok, c.name).toBe(false)
      if (!out.ok) expect(['EngineError', 'GraphInvalid', 'SchemaMismatch'].includes(out.refusal.name), `${c.name}:${out.refusal.name}`).toBe(true)
      expect(records.length, c.name).toBe(1)
      expect(records[0]!.subsystem).toBe('gnosis-store')
      expect(records[0]!.refusal).toBe(out.ok ? '' : out.refusal.name)
    }
    // Bridge throwing / raw token text never escapes and never leaks into logs.
    const bridgeThrows = new FakeBridge(); bridgeThrows.throws = true
    const sinkRecords: LogRecord[] = []
    const s = new GnosisCodeStore({ bridge: bridgeThrows, clock, sink: { write: (r) => { sinkRecords.push(r) } } })
    const out = await s.getProject({ projectId: 'prj-abc', correlationId: corr })
    expect(out.ok).toBe(false)
    if (!out.ok) expect(out.refusal.name).toBe('InternalError')
    expect(sinkRecords.length).toBe(1)
    expect(JSON.stringify(sinkRecords)).not.toContain('secret-token-value')
    expect(JSON.stringify(sinkRecords)).not.toContain('Bearer')
  })

  it('injects fault seams with at most one refusal log per call', async () => {
    const graph = await parseGraph()
    const seen: string[] = []
    const { store, records, bridge } = makeStore(() => ({ ok: true, value: { documentId: 'd', revision: 2, graphHash: 'a'.repeat(64) } }), {
      fault: (point) => { seen.push(point); return point === 'store.write' || point === 'gnosis.conflict' }
    })
    const commit = await store.commitFile({ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], correlationId: corr })
    expect(commit.ok).toBe(false)
    if (!commit.ok) expect(commit.refusal.name).toBe('EngineUnavailable')
    expect(records.length).toBe(1)
    expect(bridge.calls.length).toBe(0)
    const read = await store.getProject({ projectId: 'prj-abc', correlationId: corr })
    expect(read.ok).toBe(false)
    expect(bridge.calls.length).toBe(1)
    expect(records.length).toBe(2)

    const req = makeStore(() => ({ ok: true, value: null }), { fault: (p) => p === 'gnosis.request' })
    const o1 = await req.store.listProjects({ correlationId: corr })
    expect(o1.ok).toBe(false)
    if (!o1.ok) expect(o1.refusal.name).toBe('EngineUnavailable')
    expect(req.records.length).toBe(1)
    const status = makeStore(() => ({ ok: true, value: null }), { fault: (p) => p === 'gnosis.status' })
    const o2 = await status.store.listProjects({ correlationId: corr })
    expect(o2.ok).toBe(false)
    expect(status.records.length).toBe(1)
    expect(seen).toContain('store.write')
    const conflictStore = makeStore(() => ({ ok: true, value: null }), { fault: (p) => p === 'gnosis.conflict' })
    const conflictOut = await conflictStore.store.commitFile({ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], correlationId: corr })
    expect(conflictOut.ok).toBe(false)
    if (!conflictOut.ok) expect(conflictOut.refusal.name).toBe('ConflictError')
    expect(conflictStore.records.length).toBe(1)
  })

  it('rejects bridge success payloads violating postconditions', async () => {
    const graph = await parseGraph()
    const v = validateGraph({ graph, correlationId: corr })
    if (!v.ok) throw new Error('hash')
    const hash = v.value.graphHash
    const cases: { name: string; run: () => Promise<Outcome<unknown>> }[] = []
    const mk = (handler: FakeBridge['handler']) => makeStore(handler).store
    cases.push({ name: 'commit rev', run: () => mk(() => ({ ok: true, value: { documentId: 'doc-1', revision: 3, graphHash: hash } })).commitFile({ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], correlationId: corr }) })
    cases.push({ name: 'approve new manifest rev', run: () => mk(() => ({ ok: true, value: { documentId: 'd', revision: 1, graphHash: hash, manifestDocumentId: 'm', manifestRevision: 9, status: 'created' } })).approveNewSourceDocument({ reviewId, projectId: 'prj-abc', path: 'src/a.ts', language: 'typescript', graph, title: 'a', tags: [], manifestBaseRevision: 0, correlationId: corr }) })
    cases.push({ name: 'batch rev', run: () => mk(() => ({ ok: true, value: { results: [{ documentId: 'doc-1', revision: 5, graphHash: hash }], commitTokens: ['1'], cursor: '1', valid: true } })).commitBatch({ operations: [{ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [] }], correlationId: corr }) })
    cases.push({ name: 'approve fact mismatch', run: () => mk(() => ({ ok: true, value: { documentId: 'doc-1', factKey: 'k', value: 'other', revision: 1, citations: [{ documentId: 'doc-1' }], authorship: 'Operator' } })).approvePendingFact({ reviewId, wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], correlationId: corr }) })
    cases.push({ name: 'create fact mismatch', run: () => mk(() => ({ ok: true, value: { documentId: 'doc-1', factKey: 'k', value: 'other', revision: 1, citations: [{ documentId: 'doc-1' }], authorship: 'Operator' } })).createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], authorship: 'Operator', correlationId: corr }) })
    cases.push({ name: 'create fact wrong wiki', run: () => mk(() => ({ ok: true, value: { documentId: 'doc-1', wikiId: 'wiki-2', factKey: 'k', value: 'v', revision: 1, citations: [{ documentId: 'doc-1' }], authorship: 'Operator' } })).createFact({ wikiId: 'wiki-1', documentId: 'doc-1', factKey: 'k', value: 'v', citations: [{ documentId: 'doc-1' }], authorship: 'Operator', correlationId: corr }) })
    const canon = canonicalJsonString({ a: 1 })
    const sha = createHash('sha256').update(canon, 'utf8').digest('hex')
    cases.push({ name: 'derived sha', run: () => mk(() => ({ ok: true, value: { documentId: 'd', revision: 1, status: 'created', payloadSha256: '0'.repeat(64), title: 't', tags: ['emerald', 'emerald:doc:test-run', 'emerald:project:p'] } })).writeDerivedDocument({ wikiId: 'wiki-1', documentType: 'test-run', title: 't', tags: [], payload: canon, correlationId: corr }) })
    void sha
    cases.push({ name: 'query degraded', run: () => mk(() => ({ ok: true, value: { hits: [], degraded: 'other', engine: 'gnosis' } })).query({ query: 'q', mode: 'hybrid', topK: 5, correlationId: corr }) })
    cases.push({ name: 'changes count', run: () => mk(() => ({ ok: true, value: { cursor: '2', events: [{ kind: 'a', documentId: 'd', revision: 1 }, { kind: 'a', documentId: 'd', revision: 2 }] } })).subscribeChanges({ limit: 1, correlationId: corr }) })
    cases.push({ name: 'facts authorship', run: () => mk(() => ({ ok: true, value: [{ documentId: 'd', factKey: 'k', value: 'v', revision: 1, citations: [{ documentId: 'd' }], authorship: 'bogus' }] })).readFacts({ wikiId: 'wiki-1', correlationId: corr }) })
    cases.push({ name: 'file docs length', run: () => mk(() => ({ ok: true, value: [{ documentId: 'd', revision: 1, title: 't', tags: [], contentHash: hash, graph }] })).getFileDocuments({ documentIds: ['a', 'b'], correlationId: corr }) })
    cases.push({ name: 'derived page', run: () => mk(() => ({ ok: true, value: { items: [{ documentId: 'd' }], hasMore: false } })).readDerivedDocuments({ wikiId: 'wiki-1', documentType: 'test-run', correlationId: corr }) })
    for (const c of cases) {
      const out = await c.run()
      expect(out.ok, c.name).toBe(false)
      if (!out.ok) expect(out.refusal.name, c.name).toBe('EngineError')
    }
  })

  it('handles HTTP bridge client redirects, timeouts, aborts, oversize, malformed, and valid refusals', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/emerald-store/health') {
        const mode = req.headers['x-mode']
        if (mode === 'redirect') { res.writeHead(302, { location: 'http://example.invalid' }); res.end(); return }
        if (mode === 'malformed') { res.writeHead(200); res.end('not json'); return }
        if (mode === 'slow') { setTimeout(() => { res.writeHead(200); res.end('{"ok":true,"value":1}') }, 3500); return }
        if (mode === 'oversize') { res.writeHead(200); res.end(JSON.stringify({ ok: true, value: 'x'.repeat(500) })); return }
        if (mode === 'refuse') { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, refusal: { name: 'ConflictError', correlationId: 'c', subject: 'doc-1', detail: 'x' } })); return }
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, value: { yes: true } })); return
      }
      res.writeHead(404); res.end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      let mode = 'ok'
      const client = createHttpBridgeClient({ baseUrl: `http://127.0.0.1:${port}`, headers: () => ({ 'x-mode': mode }), timeoutMs: 3000, maxResponseBytes: 300 })
      const call = () => client.post('/emerald-store/health', {}, { correlationId: corr })
      mode = 'refuse'
      const refused = await call()
      expect(refused.ok).toBe(false)
      if (!refused.ok) { expect(refused.refusal.name).toBe('ConflictError'); expect(refused.refusal.subject).toBe('doc-1') }
      mode = 'malformed'
      const malformed = await call()
      expect(malformed.ok).toBe(false)
      if (!malformed.ok) expect(malformed.refusal.name).toBe('EngineError')
      mode = 'redirect'
      const redir = await call()
      expect(redir.ok).toBe(false)
      if (!redir.ok) expect(redir.refusal.name).toBe('EngineError')
      mode = 'slow'
      const slow = await call()
      expect(slow.ok).toBe(false)
      if (!slow.ok) expect(slow.refusal.name).toBe('EngineUnavailable')
      mode = 'oversize'
      const over = await call()
      expect(over.ok).toBe(false)
      if (!over.ok) expect(over.refusal.name).toBe('EngineError')
      const controller = new AbortController()
      controller.abort()
      mode = 'ok'
      const aborted = await client.post('/emerald-store/health', {}, { correlationId: corr, signal: controller.signal })
      expect(aborted.ok).toBe(false)
      if (!aborted.ok) expect(aborted.refusal.name).toBe('EngineUnavailable')
      const bigClient = createHttpBridgeClient({ baseUrl: `http://127.0.0.1:${port}`, headers: () => ({ 'x-mode': 'ok' }), maxResponseBytes: 4096 })
      const okRes = await bigClient.post('/emerald-store/health', {}, { correlationId: corr })
      expect(okRes).toEqual({ ok: true, value: { yes: true } })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('validates query filters, source-file views, default page limits, fact scope, and redacts bridge refusals', async () => {
    const graph = await parseGraph()
    const hash = validateGraph({ graph, correlationId: corr })
    if (!hash.ok) throw new Error('hash')

    const base = makeStore()
    const unknownFilter = await base.store.query({ query: 'q', mode: 'keyword', topK: 5, filters: { evil: 'x' } as never, correlationId: corr })
    expect(!unknownFilter.ok && unknownFilter.refusal.name).toBe('UnknownField')
    const badArrayFilter = await base.store.query({ query: 'q', mode: 'keyword', topK: 5, filters: { tags: [{}] } as never, correlationId: corr })
    expect(!badArrayFilter.ok && badArrayFilter.refusal.name).toBe('InvalidArgument')
    const longQuery = await base.store.query({ query: 'q'.repeat(limitValue('MAX_SEARCH_QUERY_CHARS') + 1), mode: 'keyword', topK: 5, correlationId: corr })
    expect(!longQuery.ok && longQuery.refusal.name).toBe('SearchQueryInvalid')
    expect(base.bridge.calls.length).toBe(0)

    const sourceMissingTag = makeStore(() => ({ ok: true, value: { documentId: 'd', revision: 1, title: 't', tags: ['other'], contentHash: hash.value.graphHash, graph } }))
    const noTag = await sourceMissingTag.store.getFileDocument({ documentId: 'd', correlationId: corr })
    expect(!noTag.ok && noTag.refusal.name).toBe('EngineError')
    const hashMismatch = makeStore(() => ({ ok: true, value: { documentId: 'd', revision: 1, title: 't', tags: ['emerald:doc:source-file'], contentHash: '0'.repeat(64), graph } }))
    const badHash = await hashMismatch.store.getFileDocument({ documentId: 'd', correlationId: corr })
    expect(!badHash.ok && badHash.refusal.name).toBe('EngineError')

    const factView = (wikiId: string, key = 'k') => ({ documentId: 'd', wikiId, factKey: key, value: 'v', revision: 1, citations: [{ documentId: 'd' }], authorship: 'Operator' })
    const tooManyFacts = makeStore(() => ({ ok: true, value: Array.from({ length: limitValue('MAX_SEARCH_TOP_K') + 1 }, () => factView('wiki-1')) }))
    const overFacts = await tooManyFacts.store.readFacts({ wikiId: 'wiki-1', correlationId: corr })
    expect(!overFacts.ok && overFacts.refusal.name).toBe('EngineError')
    const wrongWiki = makeStore(() => ({ ok: true, value: [factView('wiki-2')] }))
    const wrongWikiOut = await wrongWiki.store.readFacts({ wikiId: 'wiki-1', correlationId: corr })
    expect(!wrongWikiOut.ok && wrongWikiOut.refusal.name).toBe('EngineError')
    const wrongPrefix = makeStore(() => ({ ok: true, value: [factView('wiki-1', 'other')] }))
    const wrongPrefixOut = await wrongPrefix.store.readFacts({ wikiId: 'wiki-1', prefix: 'fact-', correlationId: corr })
    expect(!wrongPrefixOut.ok && wrongPrefixOut.refusal.name).toBe('EngineError')
    const badCitation = makeStore(() => ({ ok: true, value: { hits: [{ documentId: 'd', score: 1, citation: { documentId: 'd', evil: true } }], engine: 'gnosis' } }))
    const badCitationOut = await badCitation.store.query({ query: 'q', mode: 'keyword', topK: 2, correlationId: corr })
    expect(!badCitationOut.ok && badCitationOut.refusal.name).toBe('EngineError')

    const server = http.createServer((req, res) => {
      res.writeHead(409, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, refusal: { name: 'ConflictError', correlationId: 'c', subject: 's'.repeat(400), field: 'Bearer secret-token-value ' + 'f'.repeat(400), detail: 'Bearer secret-token-value ' + 'x'.repeat(5000) } }))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      const client = createHttpBridgeClient({ baseUrl: `http://127.0.0.1:${port}`, maxResponseBytes: 100000 })
      const refused = await client.post('/emerald-store/health', {}, { correlationId: corr })
      expect(refused.ok).toBe(false)
      if (!refused.ok) {
        expect(refused.refusal.subject!.length).toBeLessThanOrEqual(256)
        expect(refused.refusal.field!.length).toBeLessThanOrEqual(256)
        expect(refused.refusal.detail!.length).toBeLessThanOrEqual(limitValue('MAX_LOG_DETAIL_CHARS'))
        expect(refused.refusal.detail).not.toContain('secret-token-value')
        expect(refused.refusal.field).not.toContain('secret-token-value')
      }
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
