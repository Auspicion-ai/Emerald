import { describe, expect, it } from 'vitest'
import { GIT_ABSENT_GRAPH_HASH, gitPendingDocumentId } from '../../../src/shared/emerald/git.js'
import type { ReviewStageDelivery } from '../../../src/shared/emerald/review.js'
import { makeEnv, makeReviewCtx, FIXED_NOW, CORR } from './helpers.js'

const humanDelivery: ReviewStageDelivery = {
  producerModule: 'emerald-git', principalId: 'principal-window-admin', transport: 'window', principalKind: 'human',
  roles: ['admin'], sessionId: 'session-admin', origin: 'human', verified: true
}

function gitRequest(overrides: any): any {
  return {
    projectId: 'prj-d31', origin: 'human',
    actingAgent: { principalId: 'principal-window-admin', transport: 'window', tool: 'emerald.git.import_apply', correlationId: CORR },
    createdAt: FIXED_NOW, expiresAt: '2026-01-01T01:00:00.000Z', correlationId: CORR,
    requestId: 'git-stage.aaaaaaaaaaaaaaaa.0.bbbbbbbbbbbbbbbb',
    ...overrides
  }
}

describe('editor-ui D-31 Git approval dispatch', () => {
  it('approves human-origin Git add via approveNewSourceDocument with self-approval allowance', async () => {
    const env = makeEnv()
    env.store.seedProject('prj-d31', 'D31')
    const graph = await env.parseSource('export const n = 1;\n', 'src/new.ts')
    const hv = env.graph.validateGraph({ graph, correlationId: CORR })
    if (!hv.ok) throw new Error('hash')
    const req = gitRequest({
      target: [{ documentId: gitPendingDocumentId('prj-d31', 'src/new.ts'), path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: hv.value.graphHash, highlightRanges: [], priorState: 'absent', changeKind: 'add' }],
      candidateChange: { candidateKind: 'git-import-add', profileId: 'gitp-alpha', projectId: 'prj-d31', path: 'src/new.ts', language: 'typescript', title: 'new.ts', tags: [], manifestBaseRevision: 0, candidateGraphHash: hv.value.graphHash, candidateGraph: graph }
    })
    const staged = (env.module as any).reviewStore.stage(req, humanDelivery)
    expect(staged.ok, JSON.stringify(staged)).toBe(true)
    if (!staged.ok) return
    const approved = await env.module.reviewApprove({ reviewId: staged.value.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok, JSON.stringify(approved)).toBe(true)
    if (!approved.ok) return
    expect(approved.value.status).toBe('approved')
    const call = env.store.calls.find((c) => c.op === 'approveNewSourceDocument')
    expect(call).toBeDefined()
    expect((call!.input as any).title).toBe('new.ts')
    expect((call!.input as any).manifestBaseRevision).toBe(0)
    expect(env.store.calls.filter((c) => c.op === 'deleteSourceDocument').length).toBe(0)
  })

  it('approves Git modify via pinned approveStagedBatch union with no title/tags', async () => {
    const env = makeEnv()
    const project = env.store.seedProject('prj-d31', 'D31')
    project.handle = { ...project.handle, revision: 1 }
    const g1 = await env.parseSource('export const m = 1;\n', 'src/m.ts')
    const doc = env.store.seedDoc('doc-m', 'src/m.ts', g1)
    project.files.set('src/m.ts', { path: 'src/m.ts', documentId: 'doc-m', language: 'typescript', contentHash: doc.contentHash, revision: 1 })
    const g2 = await env.parseSource('export const m = 2;\n', 'src/m.ts')
    const h1 = env.graph.validateGraph({ graph: g1, correlationId: CORR })
    const h2 = env.graph.validateGraph({ graph: g2, correlationId: CORR })
    if (!h1.ok || !h2.ok) throw new Error('hash')
    const req = gitRequest({
      target: [{ documentId: 'doc-m', path: 'src/m.ts', baseRevision: 1, graphHash: h1.value.graphHash, candidateGraphHash: h2.value.graphHash, highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing', changeKind: 'modify' }],
      candidateChange: { candidateKind: 'git-import-modify', profileId: 'gitp-alpha', projectId: 'prj-d31', files: [{ path: 'src/m.ts', documentId: 'doc-m', baseRevision: 1, graphHash: h1.value.graphHash, candidateGraphHash: h2.value.graphHash, candidateGraph: g2 }] },
      requestId: 'git-stage.cccccccccccccccc.0.dddddddddddddddd'
    })
    const staged = (env.module as any).reviewStore.stage(req, humanDelivery)
    expect(staged.ok, JSON.stringify(staged)).toBe(true)
    if (!staged.ok) return
    const approved = await env.module.reviewApprove({ reviewId: staged.value.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok, JSON.stringify(approved)).toBe(true)
    const call = env.store.calls.find((c) => c.op === 'approveStagedBatch')
    expect(call).toBeDefined()
    const input = call!.input as any
    expect(input.candidateKind).toBe('git-import-modify')
    expect(Object.keys(input.operations[0]).sort()).toEqual(['baseRevision', 'candidateGraphHash', 'documentId', 'expectedGraphHash', 'graph', 'path', 'projectId'])
  })

  it('approves Git delete via approveStagedDeletion and surfaces deletionReceipt, while OperationUnsupported stays uncommitted', async () => {
    const env = makeEnv()
    const project = env.store.seedProject('prj-d31', 'D31')
    project.handle = { ...project.handle, revision: 2 }
    const g = await env.parseSource('export const d = 1;\n', 'src/d.ts')
    const doc = env.store.seedDoc('doc-d', 'src/d.ts', g)
    project.files.set('src/d.ts', { path: 'src/d.ts', documentId: 'doc-d', language: 'typescript', contentHash: doc.contentHash, revision: doc.revision })
    const hv = env.graph.validateGraph({ graph: g, correlationId: CORR })
    if (!hv.ok) throw new Error('hash')
    const req = gitRequest({
      target: [{ documentId: 'doc-d', path: 'src/d.ts', baseRevision: doc.revision, graphHash: hv.value.graphHash, candidateGraphHash: GIT_ABSENT_GRAPH_HASH, highlightRanges: [], priorState: 'existing', changeKind: 'delete', manifestBaseRevision: 2 }],
      candidateChange: { candidateKind: 'git-import-delete', profileId: 'gitp-alpha', projectId: 'prj-d31', path: 'src/d.ts', documentId: 'doc-d', baseRevision: doc.revision, graphHash: hv.value.graphHash, candidateGraphHash: GIT_ABSENT_GRAPH_HASH, manifestBaseRevision: 2 },
      requestId: 'git-stage.eeeeeeeeeeeeeeee.0.ffffffffffffffff'
    })
    const staged = (env.module as any).reviewStore.stage(req, humanDelivery)
    expect(staged.ok, JSON.stringify(staged)).toBe(true)
    if (!staged.ok) return
    env.store.flags.failApproveDeletion = 'OperationUnsupported'
    const unsupported = await env.module.reviewApprove({ reviewId: staged.value.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!unsupported.ok && unsupported.refusal.name).toBe('OperationUnsupported')
    expect((env.module as any).reviewStore.get(staged.value.reviewId).ok).toBe(true)
    env.store.flags.failApproveDeletion = false
    const approved = await env.module.reviewApprove({ reviewId: staged.value.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok, JSON.stringify(approved)).toBe(true)
    if (!approved.ok) return
    expect((approved.value as any).deletionReceipt).toMatchObject({ deleted: true, status: 'deleted' })
    const delCall = env.store.calls.find((c) => c.op === 'approveStagedDeletion')
    expect((delCall!.input as any).expectedCandidateGraphHash).toBe(GIT_ABSENT_GRAPH_HASH)
    expect(env.store.calls.filter((c) => c.op === 'deleteSourceDocument').length).toBe(0)
  })
})
