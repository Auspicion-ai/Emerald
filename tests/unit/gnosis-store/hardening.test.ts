import { afterEach, describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { mapServiceState } from '../../../src/gnosis/client.js'
import { makeTestBridge, sha256, type BridgeTestContext } from './bridge-fixture.js'
import { clock, corr } from './helpers.js'

const opened: BridgeTestContext[] = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.close()
})

async function make(): Promise<BridgeTestContext> {
  const t = await makeTestBridge()
  opened.push(t)
  return t
}

async function parseGraph(text = 'export const a = 1;\n', path = 'src/a.ts'): Promise<SourceFileGraph> {
  const res = await parseFile({ path, language: 'typescript', text, correlationId: corr }, { clock })
  if (!res.ok) throw new Error('parse failed')
  return res.value
}

const reviewId = 'rev-0123456789abcdef'

describe('gnosis-store bridge hardening', () => {
  it('propagates authenticated provenance on every create/update/batch/fact', async () => {
    const t = await make()
    const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
    const h = open.json.value
    const created = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })
    const docId = created.json.value.documentId
    const graph = await parseGraph()
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'a.ts', tags: [] })
    await t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph, title: 'a.ts', tags: [] }] })
    await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/new.ts', language: 'typescript', graph, title: 'new.ts', tags: [], manifestBaseRevision: (await t.call('/emerald-store/get-project', { projectId: h.projectId })).json.value.revision })
    await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'k', value: 'v', citations: [{ documentId: docId }] }, { module: 'emerald-intelligence' })
    await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'run', tags: [], payload: canonicalJsonString({ a: 1 }) }, { module: 'emerald-tests' })
    const writes = t.engine.provenance.filter((p) => ['createDocument', 'updateDocument', 'batch', 'batch-op', 'createFact'].includes(p.op))
    expect(writes.length).toBeGreaterThan(5)
    for (const w of writes) {
      expect(w.caller, JSON.stringify(w)).toBe('principal-admin')
      expect(w.authorship, JSON.stringify(w)).toBe('Operator')
    }
  })

  it('persists source files in the project manifest, reconciles lost creates, updates hashes, and rejects wrong document types', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const created = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })
    expect(created.status).toBe(200)
    const docId = created.json.value.documentId
    const files1 = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files1.json.value).toEqual([{ path: 'src/a.ts', documentId: docId, language: 'typescript', contentHash: sha256(''), revision: 0 }])

    // Lost create reply reconciles by nonce and still records manifest entry.
    t.engine.loseNextCreateReply = true
    const lost = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/b.ts' })
    expect(lost.status).toBe(200)
    expect(lost.json.value.status).toBe('created')
    const files2 = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files2.json.value.map((f: { path: string }) => f.path)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(files2.json.value.filter((f: { path: string }) => f.path === 'src/b.ts').length).toBe(1)

    // Commit atomically updates both document and manifest; conflict leaves both unchanged.
    const graph = await parseGraph()
    const hash = validateGraph({ graph, correlationId: corr })
    if (!hash.ok) throw new Error('hash')
    t.engine.batchConflict = true
    const conflict = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'a.ts', tags: [] })
    expect(conflict.json.refusal.name).toBe('ConflictError')
    const unchanged = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(unchanged.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 0, contentHash: sha256('') })
    const commit = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'a.ts', tags: ['desc'] })
    expect(commit.status).toBe(200)
    const updated = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(updated.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 1, contentHash: hash.value.graphHash })

    // Batch updates doc and post-commit manifest; dryRun does neither.
    const graph2 = await parseGraph('export const b = 2;\n')
    const hash2 = validateGraph({ graph: graph2, correlationId: corr })
    if (!hash2.ok) throw new Error('hash')
    const dry = await t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: graph2, title: 'a.ts', tags: [] }], dryRun: true })
    expect(dry.json.value.commitTokens).toEqual([])
    const batch = await t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: graph2, title: 'a.ts', tags: [] }] })
    expect(batch.status).toBe(200)
    const afterBatch = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(afterBatch.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 2, contentHash: hash2.value.graphHash })

    // Target type restriction: manifest cannot be overwritten through source commit routes.
    const manifestDocId = h.manifestDocumentId
    const tryManifest = await t.call('/emerald-store/commit-file', { documentId: manifestDocId, baseRevision: 1, graph, title: 'x', tags: [] })
    expect(tryManifest.json.refusal.name).toBe('SchemaMismatch')
    const tryManifestBatch = await t.call('/emerald-store/commit-batch', { operations: [{ documentId: manifestDocId, baseRevision: 1, graph, title: 'x', tags: [] }] })
    expect(tryManifestBatch.json.refusal.name).toBe('SchemaMismatch')
  })

  it('handles new-source review approval lost create, idempotent retry, conflicts, and orphan cleanup', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const manifestRev = h.revision
    const graph = await parseGraph('export function f() { return 1; }\n', 'src/new.ts')
    t.engine.loseNextCreateReply = true
    const approved = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/new.ts', language: 'typescript', graph, title: 'new.ts', tags: [], manifestBaseRevision: manifestRev })
    expect(approved.status).toBe(200)
    expect(approved.json.value).toMatchObject({ revision: 1, manifestRevision: manifestRev + 1, status: 'created' })
    const files = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files.json.value.some((f: { path: string }) => f.path === 'src/new.ts')).toBe(true)
    const retry = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/new.ts', language: 'typescript', graph, title: 'new.ts', tags: [], manifestBaseRevision: manifestRev })
    expect(retry.status).toBe(200)
    expect(retry.json.value).toMatchObject({ documentId: approved.json.value.documentId, status: 'reconciled' })
    // Different graph under same path conflicts.
    const otherGraph = await parseGraph('export function g() { return 2; }\n', 'src/new.ts')
    const different = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/new.ts', language: 'typescript', graph: otherGraph, title: 'new.ts', tags: [], manifestBaseRevision: manifestRev })
    expect(different.json.refusal.name).toBe('ConflictError')
    // Stale manifest revision for a new path conflicts.
    const staleGraph = await parseGraph('export function f() { return 1; }\n', 'src/stale.ts')
    const stale = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/stale.ts', language: 'typescript', graph: staleGraph, title: 'stale.ts', tags: [], manifestBaseRevision: manifestRev })
    expect(stale.json.refusal.name).toBe('ConflictError')
    // Batch conflict cleans the non-authoritative orphan; manifest never lists it.
    t.engine.batchConflict = true
    const currentRev = (await t.call('/emerald-store/get-project', { projectId: h.projectId })).json.value.revision
    const orphanGraph = await parseGraph('export function f() { return 1; }\n', 'src/orphan.ts')
    const conflict = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/orphan.ts', language: 'typescript', graph: orphanGraph, title: 'orphan.ts', tags: [], manifestBaseRevision: currentRev })
    expect(conflict.json.refusal.name).toBe('ConflictError')
    const filesAfter = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(filesAfter.json.value.some((f: { path: string }) => f.path === 'src/orphan.ts')).toBe(false)
    const orphanTag = `emerald:path:${sha256('src/orphan.ts')}`
    expect([...t.engine.docs.values()].some((d) => d.tags.includes(orphanTag))).toBe(false)
  })

  it('validates staged batch duplicates, base/hash revalidation, atomic conflict, and manifest refresh', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const g1 = await parseGraph('export const a = 1;\n')
    const h1 = validateGraph({ graph: g1, correlationId: corr })
    if (!h1.ok) throw new Error('hash')
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'a.ts', tags: [] })
    const g2 = await parseGraph('export const a = 2;\n')
    const h2 = validateGraph({ graph: g2, correlationId: corr })
    if (!h2.ok) throw new Error('hash')
    const dup = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [
      { documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash },
      { documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash }
    ] })
    expect(dup.json.refusal.name).toBe('InvalidArgument')
    const staleHash = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [{ documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h2.value.graphHash }] })
    expect(staleHash.json.refusal.name).toBe('ConflictError')
    const staleBase = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [{ documentId: docId, baseRevision: 2, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash }] })
    expect(staleBase.json.refusal.name).toBe('ConflictError')
    const fresh = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [
      { documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash },
      { documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash, label: 'dup' }
    ] })
    expect(fresh.json.refusal.name).toBe('InvalidArgument')
    // one valid op
    const okOne = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [{ documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [], expectedGraphHash: h1.value.graphHash, label: 'change-a' }] })
    expect(okOne.status).toBe(200)
    expect(okOne.json.value.results[0].revision).toBe(2)
    const files = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files.json.value[0]).toMatchObject({ documentId: docId, revision: 2, contentHash: h2.value.graphHash })
    t.engine.batchConflict = true
    const conflict = await t.call('/emerald-store/approve-staged-batch', { reviewId, operations: [{ documentId: docId, baseRevision: 2, graph: g1, title: 'a.ts', tags: [], expectedGraphHash: h2.value.graphHash }] })
    expect(conflict.json.refusal.name).toBe('ConflictError')
  })

  it('handles derived payload canonicality, lost create reconciliation, project scoping, pagination, and malformed stored payloads', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const graph = await parseGraph()
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'a.ts', tags: [] })
    const payload = canonicalJsonString({ tests: [1, 2] })
    const nonCanon = await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'r', tags: [], payload: '{ "b": 1 }' }, { module: 'emerald-tests' })
    expect(nonCanon.json.refusal.name).toBe('InvalidArgument')
    const r1 = await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'r1', tags: ['debug'], payload }, { module: 'emerald-tests' })
    expect(r1.status).toBe(200)
    expect(r1.json.value).toMatchObject({ status: 'created', payloadSha256: sha256(payload), title: 'r1' })
    expect(r1.json.value.tags).toEqual(expect.arrayContaining(['emerald', 'emerald:doc:test-run', `emerald:project:${h.projectId}`, 'debug']))
    t.engine.loseNextCreateReply = true
    const r2 = await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'r2', tags: ['debug'], payload }, { module: 'emerald-tests' })
    expect(r2.status).toBe(200)
    expect(r2.json.value.status).toBe('reconciled')
    const r3 = await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'r3', tags: [], payload }, { module: 'emerald-tests' })
    expect(r3.status).toBe(200)
    const page1 = await t.call('/emerald-store/derived-documents/read', { wikiId: h.wikiId, documentType: 'test-run', limit: 2, offset: 0 }, { module: 'emerald-tests' })
    expect(page1.json.value.items.length).toBe(2)
    expect(page1.json.value.hasMore).toBe(true)
    const ids = page1.json.value.items.map((i: { documentId: string }) => i.documentId)
    expect([...ids].sort().reverse()).toEqual(ids)
    const page2 = await t.call('/emerald-store/derived-documents/read', { wikiId: h.wikiId, documentType: 'test-run', limit: 2, offset: 2 }, { module: 'emerald-tests' })
    expect(page2.json.value.items.length).toBe(1)
    expect(page2.json.value.hasMore).toBe(false)
    const filtered = await t.call('/emerald-store/derived-documents/read', { wikiId: h.wikiId, documentType: 'test-run', tags: ['debug'] }, { module: 'emerald-tests' })
    expect(filtered.json.value.items.length).toBe(2)
    // Second project's derived doc is never visible from the first project's wiki.
    const h2 = (await t.call('/emerald-store/open-project', { name: 'Second', projectId: 'prj-second01' })).json.value
    await t.call('/emerald-store/derived-documents/write', { wikiId: h2.wikiId, documentType: 'test-run', title: 'other', tags: ['debug'], payload }, { module: 'emerald-tests' })
    const scoped = await t.call('/emerald-store/derived-documents/read', { wikiId: h.wikiId, documentType: 'test-run' }, { module: 'emerald-tests' })
    expect(scoped.json.value.items.every((i: { title: string }) => i.title !== 'other')).toBe(true)
    // Malformed stored payload refusal.
    const stored = t.engine.docs.get(r1.json.value.documentId)!
    stored.graph = { nodes: [{ document_id: stored.documentId, node_id: 'f:root', kind: 'Content', value: 'not-json', fact_key: null, target: null }], edges: [] }
    const malformed = await t.call('/emerald-store/derived-documents/read', { wikiId: h.wikiId, documentType: 'test-run' }, { module: 'emerald-tests' })
    expect(['GraphInvalid', 'SchemaMismatch', 'InvalidArgument']).toContain(malformed.json.refusal.name)
  })

  it('normalizes query answers, supports hybrid degradation, and refuses malformed engine answers', async () => {
    const t = await make()
    const q = await t.call('/emerald-store/query', { query: 'find', mode: 'hybrid', topK: 5 }, { module: 'emerald-intelligence' })
    expect(q.status).toBe(200)
    expect(q.json.value.engine).toBe('gnosis')
    expect(q.json.value.hits).toEqual([{ documentId: 'doc-1', nodeId: 'f:root', score: 0.9, snippet: 'hit' }])
    t.engine.queryDegraded = true
    const degraded = await t.call('/emerald-store/query', { query: 'find', mode: 'hybrid', topK: 5 }, { module: 'emerald-intelligence' })
    expect(degraded.json.value.degraded).toBe('vector-unavailable')
    const vector = await t.call('/emerald-store/query', { query: 'find', mode: 'vector', topK: 5 }, { module: 'emerald-intelligence' })
    expect(vector.status).toBe(503)
    expect(vector.json.refusal.name).toBe('ProviderUnavailable')
    t.engine.malformedQuery = true
    const malformed = await t.call('/emerald-store/query', { query: 'find', mode: 'keyword', topK: 5 }, { module: 'emerald-intelligence' })
    expect(malformed.json.refusal.name).toBe('EngineError')
    void limitValue
  })

  it('reconciles pending-fact lost replies, maps citation failures, and rejects fact metadata/overrides', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const body = { reviewId, wikiId: h.wikiId, documentId: docId, factKey: 'fact-1', value: 'v1', citations: [{ documentId: docId }] }
    t.engine.loseNextFactReply = true
    const reconciled = await t.call('/emerald-store/approve-pending-fact', body)
    expect(reconciled.status).toBe(200)
    expect(reconciled.json.value.factKey).toBe('fact-1')
    expect(t.engine.facts.length).toBe(1)
    const dup = await t.call('/emerald-store/approve-pending-fact', body)
    expect(dup.json.refusal.name).toBe('ConflictError')
    t.engine.loseNextFactReply = true
    t.engine.factValueOverride = 'different'
    const mismatch = await t.call('/emerald-store/approve-pending-fact', { ...body, factKey: 'fact-2' })
    expect(mismatch.json.refusal.name).toBe('EngineError')
    t.engine.factValueOverride = null
    const badWiki = await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'f3', value: 'v', citations: [{ documentId: docId, wikiId: 'other-wiki' }] }, { module: 'emerald-intelligence' })
    expect(badWiki.json.refusal.name).toBe('InvalidArgument')
    const badNode = await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'f4', value: 'v', citations: [{ documentId: docId, nodeId: 'b:999' }] }, { module: 'emerald-intelligence' })
    expect(badNode.json.refusal.name).toBe('InvalidArgument')
    t.engine.unavailableDocument = docId
    const unavailable = await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'f5', value: 'v', citations: [{ documentId: docId }] }, { module: 'emerald-intelligence' })
    expect(unavailable.json.refusal.name).toBe('EngineUnavailable')
    t.engine.unavailableDocument = null
    const empty = await t.call('/emerald-store/facts', { wikiId: h.wikiId, factKey: '' })
    expect(empty.json.refusal.name).toBe('InvalidArgument')
    const large = await t.call('/emerald-store/facts', { wikiId: h.wikiId, prefix: 'k'.repeat(limitValue('MAX_FACT_KEY_CHARS') + 1) })
    expect(large.json.refusal.name).toBe('OversizeInput')
  })

  it('handles change-feed cursors, repeats, gaps, limits, and resync', async () => {
    const t = await make()
    t.engine.changesFixture = { cursor: '7', events: [{ kind: 'updated', documentId: 'doc-1', revision: 1 }, { kind: 'updated', documentId: 'doc-2', revision: 2 }] }
    const first = await t.call('/emerald-store/changes', { cursor: '5', limit: 10 })
    expect(first.status).toBe(200)
    expect(first.json.value.cursor).toBe('7')
    expect(first.json.value.events.length).toBe(2)
    const repeat = await t.call('/emerald-store/changes', { cursor: '6', limit: 10 })
    expect(repeat.status).toBe(200)
    expect(repeat.json.value.events.length).toBe(1)
    const jump = await t.call('/emerald-store/changes', { cursor: '20', limit: 10 })
    expect(jump.json.value.resyncRequired).toBe(true)
    expect(jump.json.value.events).toEqual([])
    const badLimit = await t.call('/emerald-store/changes', { cursor: '5', limit: limitValue('MAX_CHANGE_BATCH_EVENTS') + 1 })
    expect(badLimit.json.refusal.name).toBe('ValueOutOfRange')
    const badCursor = await t.call('/emerald-store/changes', { cursor: '-1' })
    expect(badCursor.json.refusal.name).toBe('InvalidArgument')
  })

  it('declares ontology types/properties/constraints, isolates instance refresh, and maps ontology conflicts', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const types = t.engine.ontologyCalls.filter((c) => c.path === '/ontology/types').map((c) => (c.body as { name: string }).name)
    expect(types).toEqual(['Block', 'Line', 'Declaration', 'Invocation'])
    const constraints = t.engine.ontologyCalls.filter((c) => c.path === '/ontology/constraints').map((c) => (c.body as { name: string }).name)
    expect(constraints.length).toBeGreaterThan(0)
    for (const p of [...types, ...constraints]) {
      expect(p).toMatch(/^[A-Z][A-Za-z0-9]{0,63}$|^[a-z][a-z0-9_]{0,62}$/)
      expect(['Content', 'Fact', 'Reference', 'Community', 'Doc', 'Wiki', 'N', 'Meta', 'Change', 'Alias', 'Canonical', 'node_text', 'node_vec']).not.toContain(p)
    }
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const graph = await parseGraph()
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'a.ts', tags: [] })
    expect(t.engine.ontologyCalls.some((c) => c.path === '/ontology/instances')).toBe(true)
    // Instance refresh failures are ignored (no source refusal).
    const orig = t.engine.ontologyPost.bind(t.engine)
    t.engine.ontologyPost = async (path: string, body: unknown) => path === '/ontology/instances' ? { ok: false as const, refusal: { name: 'EngineError' as const, correlationId: 'x' } } : orig(path, body, { correlationId: corr })
    const graph2 = await parseGraph('export const z = 9;\n')
    const commit2 = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: graph2, title: 'a.ts', tags: [] })
    expect(commit2.status).toBe(200)
    // A new bridge with ontology conflict maps 409 -> ConflictError.
    const t2 = await make()
    t2.engine.ontologyConflict = true
    const conflict = await t2.call('/emerald-store/open-project', { name: 'Emerald' })
    expect(conflict.status).toBe(409)
    expect(conflict.json.refusal.name).toBe('ConflictError')
  })

  it('rejects identity/review body overrides, oversized bodies, wrong methods, guest health, and exposes mapServiceState', async () => {
    const t = await make()
    const overrides = ['caller', 'actor', 'authorship', 'principal', 'authority', 'role', 'roles', 'origin', 'actingAgent', 'action', 'comment', 'filter', 'previewToken', 'tier', 'minAiTier']
    for (const key of overrides) {
      const res = await t.call('/emerald-store/list-projects', { [key]: 'x' })
      expect(res.status, key).toBe(400)
      expect(res.json.refusal.name, key).toBe('UnknownField')
    }
    const getMethod = await t.call('/emerald-store/health', {}, { method: 'GET' })
    expect(getMethod.status).toBe(405)
    const guestHealth = await t.call('/emerald-store/health', {}, { roles: ['guest'] })
    expect(guestHealth.status).toBe(401)
    const oversize = await t.call('/emerald-store/list-projects', {}, { rawBody: JSON.stringify({ padding: 'x'.repeat(limitValue('MAX_TOOL_ARG_BYTES') + 1) }) })
    expect(oversize.status).toBe(413)
    expect(oversize.json.refusal.name).toBe('OversizeInput')
    expect(mapServiceState('ready')).toBeNull()
    expect(mapServiceState('approval-required')).toBe('ApprovalRequired')
    expect(mapServiceState('401')).toBe('Unauthenticated')
    expect(mapServiceState('unreachable')).toBe('EngineUnavailable')
    expect(mapServiceState('not-ready')).toBe('EngineUnavailable')
    expect(mapServiceState('timeout')).toBe('EngineUnavailable')
  })

  it('separates the host control surface, challenges with server nonce, and rejects module/foreign/oversize control calls', async () => {
    const t = await make()
    const moduleControl = await t.call('/emerald-control', {})
    expect(moduleControl.status).toBe(404)
    const challenge = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    expect(challenge.status).toBe(401)
    expect(challenge.nonce).toBeTruthy()
    expect(challenge.nonce).toBe(t.bridge.auth.getNonce())
    // Wrong nonce token fails Unauthenticated without state change.
    const wrongNonce = await t.controlCall({ seq: 1, op: 'controlAuth', capability: (await import('./helpers.js')).controlAuthToken('0'.repeat(32)) })
    expect(wrongNonce.status).toBe(401)
    expect(wrongNonce.json.refusal.name).toBe('Unauthenticated')
    const oversizeToken = await t.controlCallNew({ seq: 1, op: 'controlAuth', capability: 'x'.repeat(limitValue('MAX_CAPABILITY_TOKEN_BYTES') + 1) })
    expect(oversizeToken.status).toBe(401)
    expect(oversizeToken.json.refusal.name).toBe('Unauthenticated')
    const oversizeBody = await t.controlCallNew('x'.repeat(limitValue('MAX_CONTROL_MESSAGE_BYTES') + 1))
    expect(oversizeBody.status).toBe(413)
    expect(oversizeBody.json.refusal.name).toBe('OversizeInput')
    // Reconnect and authenticate before testing an unknown op on a live connection.
    const challenge2 = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    expect(challenge2.status).toBe(401)
    const auth2 = await t.controlCall({ seq: 1, op: 'controlAuth', capability: (await import('./helpers.js')).controlAuthToken(challenge2.nonce!) })
    expect(auth2.status).toBe(200)
    const unknown = await t.controlCall({ seq: 2, op: 'bogus' })
    expect(unknown.status).toBe(400)
    expect(unknown.json.refusal.name).toBe('InvalidArgument')
  })
})
