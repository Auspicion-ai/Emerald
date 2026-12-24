import { describe, expect, it } from 'vitest'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { GIT_ABSENT_GRAPH_HASH } from '../../../src/shared/emerald/git.js'
import { makeTestBridge, sha256 } from './bridge-fixture.js'
import { clock, corr, policyDigestValue } from './helpers.js'

async function graphFor(path: string, text: string): Promise<any> {
  const p = await parseFile({ path, language: 'typescript', text, correlationId: corr }, { clock })
  if (!p.ok) throw new Error('parse fixture failed')
  return p.value
}

describe('gnosis-store D-31 review approvals', () => {
  it('approveStagedDeletion atomically removes manifest entry and committed document after batchDeleteDocument probe', async () => {
    const t = await makeTestBridge()
    try {
      const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
      const handle = open.json.value
      const created = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/del.ts' })
      const docId = created.json.value.documentId
      const graph = await graphFor('src/del.ts', 'export const del = 1;\n')
      const commit = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph, title: 'del.ts', tags: ['keep-me'] })
      expect(commit.status).toBe(200)
      const file = await t.call('/emerald-store/get-file', { documentId: docId })
      const hv = validateGraph({ graph: file.json.value.graph, correlationId: corr })
      if (!hv.ok) throw new Error('hash failed')
      const proj = await t.call('/emerald-store/get-project', { projectId: handle.projectId })
      const manifestRev = proj.json.value.revision
      const docRev = file.json.value.revision
      // closed input validation before engine/lock
      const missingSentinel = await t.call('/emerald-store/approve-staged-deletion', {
        reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/del.ts', documentId: docId,
        manifestBaseRevision: manifestRev, expectedRevision: docRev, expectedGraphHash: hv.value.graphHash
      })
      expect(missingSentinel.status).toBe(400)
      expect(missingSentinel.json.refusal.name).toBe('MissingField')
      const badSentinel = await t.call('/emerald-store/approve-staged-deletion', {
        reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/del.ts', documentId: docId,
        manifestBaseRevision: manifestRev, expectedRevision: docRev, expectedGraphHash: hv.value.graphHash, expectedCandidateGraphHash: 'a'.repeat(64)
      })
      expect(badSentinel.status).toBe(400)
      expect(badSentinel.json.refusal.name).toBe('InvalidArgument')
      expect(badSentinel.json.refusal.field).toBe('/expectedCandidateGraphHash')
      const stale = await t.call('/emerald-store/approve-staged-deletion', {
        reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/del.ts', documentId: docId,
        manifestBaseRevision: manifestRev + 5, expectedRevision: docRev, expectedGraphHash: hv.value.graphHash, expectedCandidateGraphHash: GIT_ABSENT_GRAPH_HASH
      })
      expect(stale.status).toBe(409)
      expect(stale.json.refusal.name).toBe('ConflictError')
      const ok = await t.call('/emerald-store/approve-staged-deletion', {
        reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/del.ts', documentId: docId,
        manifestBaseRevision: manifestRev, expectedRevision: docRev, expectedGraphHash: hv.value.graphHash, expectedCandidateGraphHash: GIT_ABSENT_GRAPH_HASH
      })
      expect(ok.status, JSON.stringify(ok.json)).toBe(200)
      expect(ok.json.value).toMatchObject({ documentId: docId, projectId: handle.projectId, path: 'src/del.ts', manifestRevision: manifestRev + 1, status: 'deleted', deleted: true })
      expect(t.engine.docs.has(docId)).toBe(false)
      const files = await t.call('/emerald-store/list-files', { wikiId: handle.wikiId })
      expect(files.json.value.some((f: any) => f.path === 'src/del.ts')).toBe(false)
      expect(t.engine.provenance.some((p) => p.op === 'deleteDocument' && p.documentId === docId)).toBe(false)
      const batchOps = t.engine.provenance.filter((p) => p.op === 'batch-op')
      expect(batchOps.length).toBeGreaterThanOrEqual(2)
      // probe unsupported fails closed zero mutation
      const create2 = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/keep.ts' })
      const doc2 = create2.json.value.documentId
      const g2 = await graphFor('src/keep.ts', 'export const keep = 1;\n')
      await t.call('/emerald-store/commit-file', { documentId: doc2, baseRevision: 0, graph: g2, title: 'keep.ts', tags: [] })
      const f2 = await t.call('/emerald-store/get-file', { documentId: doc2 })
      const hv2 = validateGraph({ graph: f2.json.value.graph, correlationId: corr })
      if (!hv2.ok) throw new Error('hash2')
      const proj2 = await t.call('/emerald-store/get-project', { projectId: handle.projectId })
      t.engine.batchDeleteDocument = false
      const unsupported = await t.call('/emerald-store/approve-staged-deletion', {
        reviewId: 'rev-fedcba9876543210', projectId: handle.projectId, path: 'src/keep.ts', documentId: doc2,
        manifestBaseRevision: proj2.json.value.revision, expectedRevision: f2.json.value.revision, expectedGraphHash: hv2.value.graphHash, expectedCandidateGraphHash: GIT_ABSENT_GRAPH_HASH
      })
      expect(unsupported.json.refusal.name).toBe('OperationUnsupported')
      expect(t.engine.docs.has(doc2)).toBe(true)
    } finally { await t.close() }
  })

  it('approveStagedBatch git-import-modify validates manifest binding, preserves committed title/tags, and rejects title/tags override', async () => {
    const t = await makeTestBridge()
    try {
      const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
      const handle = open.json.value
      const created = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/m.ts' })
      const docId = created.json.value.documentId
      const g1 = await graphFor('src/m.ts', 'export const m = 1;\n')
      await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'Committed Title', tags: ['desc-keep'] })
      const file = await t.call('/emerald-store/get-file', { documentId: docId })
      const h1 = validateGraph({ graph: file.json.value.graph, correlationId: corr })
      if (!h1.ok) throw new Error('h1')
      const g2 = await graphFor('src/m.ts', 'export const m = 2;\n')
      const h2 = validateGraph({ graph: g2, correlationId: corr })
      if (!h2.ok) throw new Error('h2')
      const op = { projectId: handle.projectId, path: 'src/m.ts', documentId: docId, baseRevision: 1, graph: g2, expectedGraphHash: h1.value.graphHash, candidateGraphHash: h2.value.graphHash }
      const override = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'rev-0123456789abcdef', candidateKind: 'git-import-modify', operations: [{ ...op, title: 'hacked' }] })
      expect(override.json.refusal.name).toBe('UnknownField')
      const stale = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'rev-0123456789abcdef', candidateKind: 'git-import-modify', operations: [{ ...op, expectedGraphHash: '0'.repeat(64) }] })
      expect(stale.status).toBe(409)
      expect(stale.json.refusal.name).toBe('ConflictError')
      const ok = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'rev-0123456789abcdef', candidateKind: 'git-import-modify', operations: [op] })
      expect(ok.status, JSON.stringify(ok.json)).toBe(200)
      const after = await t.call('/emerald-store/get-file', { documentId: docId })
      expect(after.json.value.revision).toBe(2)
      expect(after.json.value.title).toBe('Committed Title')
      expect(after.json.value.tags).toContain('desc-keep')
    } finally { await t.close() }
  })

  it('approveNewSourceDocument rejects canonical reserved tags and unregistered language', async () => {
    const t = await makeTestBridge()
    try {
      const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
      const handle = open.json.value
      const g = await graphFor('src/new.ts', 'export const n = 1;\n')
      const tag = await t.call('/emerald-store/approve-new-source-document', { reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/new.ts', language: 'typescript', graph: g, title: 'new.ts', tags: ['emerald:custom'], manifestBaseRevision: handle.revision })
      expect(tag.json.refusal.name).toBe('InvalidArgument')
      expect(tag.json.refusal.field).toBe('/tags')
      const badLang = await t.call('/emerald-store/approve-new-source-document', { reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/new.ts', language: 'python', graph: g, title: 'new.ts', tags: [], manifestBaseRevision: handle.revision })
      expect(badLang.json.refusal.name).toBe('UnsupportedLanguage')
      const mismatch = await t.call('/emerald-store/approve-new-source-document', { reviewId: 'rev-0123456789abcdef', projectId: handle.projectId, path: 'src/new.ts', language: 'javascript', graph: g, title: 'new.ts', tags: [], manifestBaseRevision: handle.revision })
      expect(mismatch.json.refusal.name).toBe('InvalidArgument')
      expect(mismatch.json.refusal.field).toBe('/language')
    } finally { await t.close() }
  })
})

void policyDigestValue
void sha256
