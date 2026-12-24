import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type InvocationHandle } from '../../../src/shared/emerald/result.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import { EmeraldEditorModule } from '../../../src/modules/emerald-editor/main.js'
import { makeEnv, makeReviewCtx, makeStageRequest, makePrincipal, setupCatalog, CORR, FIXED_NOW } from './helpers.js'

function reviewRef(id: string) {
  return { reviewId: id }
}

async function stageExistingReview(env: ReturnType<typeof makeEnv>, options: {
  projectId?: string
  documentId?: string
  path?: string
  origin?: 'llm' | 'mcp'
  tool?: string
  candidateText?: string
  candidateKind?: string
  targetRevision?: number
} = {}) {
  const documentId = options.documentId ?? 'doc-1'
  const path = options.path ?? 'src/a.ts'
  const current = env.store.docs.get(documentId)
  if (!current) throw new Error('seed doc first')
  const candidateText = options.candidateText ?? current.graph.lines.map((l) => l.text).join('\n') + (current.graph.file.finalNewline ? '\n' : '')
  const candidateGraph = await env.parseSource(candidateText.endsWith('\n') ? candidateText : candidateText + '\n', path)
  const currentHash = env.graph.validateGraph({ graph: current.graph, correlationId: CORR })
  const candidateHash = env.graph.validateGraph({ graph: candidateGraph, correlationId: CORR })
  if (!currentHash.ok || !candidateHash.ok) throw new Error('hash failed')
  const tool = options.tool ?? 'emerald.file.save'
  const target = {
    documentId,
    path,
    baseRevision: options.targetRevision ?? current.revision,
    graphHash: currentHash.value.graphHash,
    candidateGraphHash: candidateHash.value.graphHash,
    highlightRanges: [{ startLine: 1, endLine: Math.max(1, candidateGraph.lines.length) }],
    priorState: 'existing' as const
  }
  const candidateChange = options.candidateKind === 'staged-batch'
    ? {
        kind: 'staged-batch',
        operations: [{
          documentId,
          baseRevision: current.revision,
          graph: candidateGraph,
          title: path,
          tags: ['emerald:doc:source-file'],
          expectedGraphHash: currentHash.value.graphHash
        }]
      }
    : {
        kind: 'save',
        documentId,
        path,
        language: current.graph.file.language,
        graph: candidateGraph,
        title: current.title,
        tags: current.tags,
        baseRevision: current.revision
      }
  const request = makeStageRequest({
    projectId: options.projectId ?? 'prj-aaa',
    origin: options.origin ?? 'mcp',
    tool,
    actingAgent: { principalId: 'principal-agent-1', transport: 'http', tool, correlationId: CORR },
    target: [target],
    candidateChange
  })
  const staged = await (env.module as any).reviewStore.stage(request)
  if (!staged.ok) throw new Error(`stage failed: ${JSON.stringify(staged)}`)
  return { reviewId: staged.value.reviewId as string, candidateGraph, currentHash: currentHash.value.graphHash, candidateHash: candidateHash.value.graphHash }
}

describe('editor review actions: single actions, comments, authority', () => {
  it('approve existing file: silent vs comment, redaction of logs/events, feedback intact', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const first = await stageExistingReview(env, { candidateText: 'export const a = 2;\n' })
    const silent = await env.module.reviewApprove(reviewRef(first.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(silent.ok).toBe(true)
    if (!silent.ok) return
    expect(silent.value.status).toBe('approved')
    expect(silent.value.commentDelivered).toBe(false)
    expect(silent.value.feedback).toBeUndefined()
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(1)
    const commit = env.store.calls.find((c) => c.op === 'commitFile')!.input as any
    expect(commit.expectedGraphHash).toBe(first.currentHash)
    expect(commit.baseRevision).toBe(1)
    expect(env.events.events('emerald.review.comment').length).toBe(0)
    expect(env.events.events('emerald.review.approved').length).toBe(1)
    const second = await stageExistingReview(env, { candidateText: 'export const a = 3;\n' })
    const comment = 'please keep Bearer secret-review-token; /home/user/private.ts'
    const withComment = await env.module.reviewApprove({ reviewId: second.reviewId, comment }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(withComment.ok).toBe(true)
    if (!withComment.ok) return
    expect(withComment.value.commentDelivered).toBe(true)
    expect(withComment.value.feedback?.comment).toBe(comment)
    expect(withComment.value.feedback?.retryRequested).toBe(false)
    const commentEvents = env.events.events('emerald.review.comment')
    expect(commentEvents.length).toBe(1)
    expect(JSON.stringify(commentEvents[0])).not.toContain('secret-review-token')
    expect(JSON.stringify(commentEvents[0])).not.toContain('/home/user/private.ts')
    expect(JSON.stringify(env.sink)).not.toContain('secret-review-token')
    expect(env.sink.some((r) => r.event === 'emerald.review.comment' && r.subject === second.reviewId)).toBe(true)
  })

  it('stale/expired/missing/late approve or reject returns ConflictError, stale tombstone clears candidate', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const missing = await env.module.reviewApprove(reviewRef('rev-aaaaaaaaaaaaaaaa'), makeReviewCtx())
    expect(!missing.ok && missing.refusal.name).toBe('ConflictError')
    const staged = await stageExistingReview(env, { candidateText: 'export const a = 2;\n' })
    env.store.docs.get('doc-1')!.revision = 9
    const stale = await env.module.reviewApprove(reviewRef(staged.reviewId), makeReviewCtx())
    expect(!stale.ok && stale.refusal.name).toBe('ConflictError')
    const listPending = env.module.reviewList({})
    expect(listPending.rows.some((r) => r.reviewId === staged.reviewId)).toBe(false)
    const listStale = env.module.reviewList({ status: 'stale' })
    const tomb = listStale.rows.find((r) => r.reviewId === staged.reviewId)
    expect(tomb?.status).toBe('stale')
    expect(tomb?.candidateChange).toBeNull()
    const late = await env.module.reviewApprove(reviewRef(staged.reviewId), makeReviewCtx())
    expect(!late.ok && late.refusal.name).toBe('ConflictError')
    // Expiry via clock also produces ConflictError and stale tombstone
    env.store.docs.get('doc-1')!.revision = 1
    const staged2 = await stageExistingReview(env, { candidateText: 'export const a = 3;\n' })
    env.clock.advance(limitValue('MAX_PENDING_REVIEW_AGE_MS') + 1)
    const expired = await env.module.reviewReject(reviewRef(staged2.reviewId), makeReviewCtx({ tool: 'emerald.review.reject' }))
    expect(!expired.ok && expired.refusal.name).toBe('ConflictError')
    expect(env.module.reviewList({ status: 'stale' }).rows.some((r) => r.reviewId === staged2.reviewId)).toBe(true)
  })

  it('reject/revise semantics, comments, ping, zero authority mutation, malformed args', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const s1 = await stageExistingReview(env, { candidateText: 'export const a = 2;\n' })
    const authCallsBefore = env.store.calls.filter((c) => ['commitFile', 'approveStagedBatch', 'approveNewSourceDocument', 'approvePendingFact', 'createFact'].includes(c.op)).length
    const rejected = await env.module.reviewReject({ reviewId: s1.reviewId, comment: 'no thanks' }, makeReviewCtx({ tool: 'emerald.review.reject' }))
    expect(rejected.ok).toBe(true)
    if (rejected.ok) {
      expect(rejected.value.status).toBe('rejected')
      expect(rejected.value.commentDelivered).toBe(true)
      expect(rejected.value.feedback?.comment).toBe('no thanks')
    }
    expect(env.store.calls.filter((c) => ['commitFile', 'approveStagedBatch', 'approveNewSourceDocument', 'approvePendingFact', 'createFact'].includes(c.op)).length).toBe(authCallsBefore)
    expect(env.events.events('emerald.review.rejected').length).toBe(1)
    const s2 = await stageExistingReview(env, { candidateText: 'export const a = 3;\n' })
    const revised = await env.module.reviewRevise(reviewRef(s2.reviewId), makeReviewCtx({ tool: 'emerald.review.revise' }))
    expect(revised.ok).toBe(true)
    if (revised.ok) {
      expect(revised.value.status).toBe('revise-requested')
      expect(revised.value.agentPinged).toBe(true)
      expect(revised.value.commentDelivered).toBe(false)
      expect(revised.value.feedback?.retryRequested).toBe(true)
    }
    expect(env.events.events('emerald.review.revise').length).toBe(1)
    expect(env.events.events('emerald.review.comment').length).toBe(1)
    expect((env.events.events('emerald.review.comment')[0] as any).action).toBe('reject')
    const s3 = await stageExistingReview(env, { candidateText: 'export const a = 4;\n' })
    const ctx = makeReviewCtx({ tool: 'emerald.review.revise' })
    const extra = await env.module.reviewRevise({ reviewId: s3.reviewId, origin: 'human' }, ctx)
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
    const missing = await env.module.reviewRevise({}, ctx)
    expect(!missing.ok && missing.refusal.name).toBe('MissingField')
    const badId = await env.module.reviewRevise({ reviewId: 'rev-bad-Bearer-x' }, ctx)
    expect(!badId.ok && badId.refusal.name).toBe('InvalidArgument')
    const overComment = await env.module.reviewRevise({ reviewId: s3.reviewId, comment: 'x'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS') + 1) }, ctx)
    expect(!overComment.ok && overComment.refusal.name).toBe('OversizeInput')
    expect(env.module.reviewList({}).rows.some((r) => r.reviewId === s3.reviewId)).toBe(true)
  })

  it('reviews authority matrix: window admin human only, session required, self-approval denied, MCP rejected', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const staged = await stageExistingReview(env, { candidateText: 'export const a = 2;\n' })
    const base = makeReviewCtx({ tool: 'emerald.review.approve' })
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ transport: 'http', kind: 'human', origin: 'mcp' }, 'NotAuthorized'],
      [{ transport: 'window', kind: 'agent', roles: [], origin: 'human' }, 'NotAuthorized'],
      [{ transport: 'window', kind: 'human', roles: ['user'], origin: 'human' }, 'NotAuthorized'],
      [{ transport: 'window', kind: 'human', roles: ['guest'], origin: 'human' }, 'NotAuthorized'],
      [{ transport: 'window', kind: 'human', roles: ['admin'], origin: 'human', sessionId: undefined }, 'SessionRequired'],
      [{ transport: 'window', kind: 'human', roles: ['admin'], origin: 'human', principal: 'principal-agent-1' }, 'NotAuthorized']
    ]
    for (const [overrides, refusal] of cases) {
      const ctx = { ...base, ...overrides } as typeof base
      const out = await env.module.reviewApprove(reviewRef(staged.reviewId), ctx)
      expect(!out.ok && out.refusal.name, JSON.stringify(overrides)).toBe(refusal)
    }
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    expect(env.module.reviewList({}).rows.some((r) => r.reviewId === staged.reviewId)).toBe(true)
    // Still approvable by proper window admin
    const good = await env.module.reviewApprove(reviewRef(staged.reviewId), base)
    expect(good.ok).toBe(true)
  })
})

describe('editor review actions: staged refactor, facts, bulk', () => {
  it('sole staged-refactor approver calls approveStagedBatch once; conflict maps to ConflictError + stale tombstone', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const staged = await stageExistingReview(env, { tool: 'emerald.refactor.apply', candidateKind: 'staged-batch', candidateText: 'export const a = 2;\n' })
    const approved = await env.module.reviewApprove(reviewRef(staged.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok).toBe(true)
    const stagedCalls = env.store.calls.filter((c) => c.op === 'approveStagedBatch')
    expect(stagedCalls.length).toBe(1)
    expect(env.store.calls.filter((c) => c.op === 'commitBatch').length).toBe(0)
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    expect(env.store.docs.get('doc-1')!.revision).toBe(2)
    // store conflict from approveStagedBatch -> ConflictError (never CascadePlanStale) + stale tombstone
    const env2 = makeEnv()
    const graph2 = await env2.parseSource('export const b = 1;\n')
    env2.store.seedDoc('doc-2', 'src/b.ts', graph2)
    const staged2 = await stageExistingReview(env2, { documentId: 'doc-2', path: 'src/b.ts', tool: 'emerald.refactor.apply', candidateKind: 'staged-batch', candidateText: 'export const b = 2;\n' })
    env2.store.flags.failApproveStaged = 'ConflictError'
    const conflict = await env2.module.reviewApprove(reviewRef(staged2.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    if (!conflict.ok) expect(conflict.refusal.name).not.toBe('CascadePlanStale')
    const tomb = env2.module.reviewList({ status: 'stale' }).rows.find((r) => r.reviewId === staged2.reviewId)
    expect(tomb?.candidateChange).toBeNull()
    expect(env2.events.events('emerald.review.approved').length).toBe(0)
    // drift before approve marks stale with zero approveStagedBatch call
    const env3 = makeEnv()
    const graph3 = await env3.parseSource('export const c = 1;\n')
    env3.store.seedDoc('doc-3', 'src/c.ts', graph3)
    const staged3 = await stageExistingReview(env3, { documentId: 'doc-3', path: 'src/c.ts', tool: 'emerald.refactor.apply', candidateKind: 'staged-batch', candidateText: 'export const c = 2;\n' })
    env3.store.docs.get('doc-3')!.revision = 9
    const drift = await env3.module.reviewApprove(reviewRef(staged3.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!drift.ok && drift.refusal.name).toBe('ConflictError')
    expect(env3.store.calls.filter((c) => c.op === 'approveStagedBatch').length).toBe(0)
    expect(env3.module.reviewList({ status: 'stale' }).rows.some((r) => r.reviewId === staged3.reviewId)).toBe(true)
  })

  it('pending fact approval uses approvePendingFact after absence revalidation; conflict stale', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedProject('prj-aaa', 'Fact Test')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const validated = env.graph.validateGraph({ graph: env.store.docs.get('doc-1')!.graph, correlationId: CORR })
    if (!validated.ok) throw new Error('invalid graph')
    const target = {
      documentId: 'doc-1',
      baseRevision: 1,
      graphHash: validated.value.graphHash,
      candidateGraphHash: validated.value.graphHash,
      highlightRanges: [{ startLine: 1, endLine: 1 }],
      priorState: 'absent' as const
    }
    const req = makeStageRequest({
      projectId: 'prj-aaa',
      origin: 'mcp',
      tool: 'emerald.fact.compile',
      actingAgent: { principalId: 'principal-agent-1', transport: 'http', tool: 'emerald.fact.compile', correlationId: CORR },
      target: [target],
      candidateChange: {
        kind: 'pending-fact',
        wikiId: 'wiki-prj-aaa',
        documentId: 'doc-1',
        factKey: 'fact-1',
        value: 'v',
        citations: [{ documentId: 'doc-1', nodeId: 'l:1' }]
      }
    })
    const staged = await (env.module as any).reviewStore.stage(req)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    const approved = await env.module.reviewApprove(reviewRef(staged.value.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok).toBe(true)
    expect(env.store.calls.filter((c) => c.op === 'approvePendingFact').length).toBe(1)
    expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(0)
    expect(env.store.facts.some((f) => f.factKey === 'fact-1')).toBe(true)
    // Conflict when the fact already exists
    const req2 = makeStageRequest({
      projectId: 'prj-aaa',
      origin: 'mcp',
      tool: 'emerald.fact.compile',
      actingAgent: { principalId: 'principal-agent-1', transport: 'http', tool: 'emerald.fact.compile', correlationId: CORR },
      target: [target],
      candidateChange: {
        kind: 'pending-fact',
        wikiId: 'wiki-prj-aaa',
        documentId: 'doc-1',
        factKey: 'fact-1',
        value: 'v',
        citations: [{ documentId: 'doc-1', nodeId: 'l:1' }]
      }
    })
    const staged2 = await (env.module as any).reviewStore.stage(req2)
    if (!staged2.ok) throw new Error('stage2 failed')
    const conflict = await env.module.reviewApprove(reviewRef(staged2.value.reviewId), makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    expect(env.store.calls.filter((c) => c.op === 'approvePendingFact').length).toBe(1)
    expect(env.module.reviewList({ status: 'stale' }).rows.some((r) => r.reviewId === staged2.value.reviewId)).toBe(true)
  })

  it('bulk approve: exact snapshot scope, deterministic projectId/reviewId groups, conflict stops further groups', async () => {
    const env = makeEnv()
    for (const [doc, p, text] of [['doc-a', 'src/a.ts', 'export const a = 1;\n'], ['doc-b', 'src/b.ts', 'export const b = 1;\n'], ['doc-c', 'src/c.ts', 'export const c = 1;\n']] as const) {
      const g = await env.parseSource(text, p)
      env.store.seedDoc(doc, p, g)
    }
    const a = await stageExistingReview(env, { projectId: 'prj-aaa', documentId: 'doc-a', path: 'src/a.ts', candidateText: 'export const a = 2;\n' })
    const b = await stageExistingReview(env, { projectId: 'prj-bbb', documentId: 'doc-b', path: 'src/b.ts', candidateText: 'export const b = 2;\n' })
    const c = await stageExistingReview(env, { projectId: 'prj-ccc', documentId: 'doc-c', path: 'src/c.ts', candidateText: 'export const c = 2;\n' })
    const bulkCtx = makeReviewCtx({ tool: 'emerald.review.bulk' })
    // hidden item not matching filter must not be included; here all match {} so use filter by project? filter has no project; use agent filter maybe all same. Use snapshot subset? snapshot must equal active filtered set, so test exact all.
    const result = await env.module.reviewBulk({
      bulkAction: 'approve-all',
      filter: {},
      reviewIdSnapshot: [c.reviewId, b.reviewId, a.reviewId],
      expectedCount: 3
    }, bulkCtx)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.snapshotCount).toBe(3)
      expect(result.value.processedGroups).toEqual(['prj-aaa', 'prj-bbb', 'prj-ccc'])
      expect(result.value.committed).toEqual([{ reviewId: a.reviewId }, { reviewId: b.reviewId }, { reviewId: c.reviewId }])
    }
    expect(env.store.docs.get('doc-a')!.revision).toBe(2)
    expect(env.store.docs.get('doc-b')!.revision).toBe(2)
    expect(env.store.docs.get('doc-c')!.revision).toBe(2)
    expect(env.module.reviewList({}).rows).toEqual([])
    // conflict in middle group stops further groups
    const env2 = makeEnv()
    for (const [doc, p, text] of [['doc-a', 'src/a.ts', 'export const a = 1;\n'], ['doc-b', 'src/b.ts', 'export const b = 1;\n'], ['doc-c', 'src/c.ts', 'export const c = 1;\n']] as const) {
      const g = await env2.parseSource(text, p)
      env2.store.seedDoc(doc, p, g)
    }
    const a2 = await stageExistingReview(env2, { projectId: 'prj-aaa', documentId: 'doc-a', path: 'src/a.ts', candidateText: 'export const a = 2;\n' })
    const b2 = await stageExistingReview(env2, { projectId: 'prj-bbb', documentId: 'doc-b', path: 'src/b.ts', candidateText: 'export const b = 2;\n' })
    const c2 = await stageExistingReview(env2, { projectId: 'prj-ccc', documentId: 'doc-c', path: 'src/c.ts', candidateText: 'export const c = 2;\n' })
    env2.store.docs.get('doc-b')!.revision = 7
    const partial = await env2.module.reviewBulk({
      bulkAction: 'approve-all',
      filter: {},
      reviewIdSnapshot: [a2.reviewId, b2.reviewId, c2.reviewId],
      expectedCount: 3
    }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(partial.ok).toBe(true)
    if (partial.ok) {
      expect(partial.value.committed).toEqual([{ reviewId: a2.reviewId }])
      expect(partial.value.stopGroup).toBe('prj-bbb')
      expect(partial.value.processedGroups).toEqual(['prj-aaa'])
    }
    expect(env2.store.docs.get('doc-a')!.revision).toBe(2)
    expect(env2.store.docs.get('doc-c')!.revision).toBe(1)
    expect(env2.module.reviewList({}).rows.map((r) => r.reviewId)).toEqual([c2.reviewId])
    expect(env2.module.reviewList({ status: 'stale' }).rows.some((r) => r.reviewId === b2.reviewId)).toBe(true)
    // snapshot drift/new item refusal zero mutation
    const drift = await env2.module.reviewBulk({
      bulkAction: 'approve-all',
      filter: {},
      reviewIdSnapshot: [c2.reviewId, b2.reviewId],
      expectedCount: 2
    }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(!drift.ok && drift.refusal.name).toBe('ConflictError')
    expect(env2.store.docs.get('doc-c')!.revision).toBe(1)
    const zero = await env2.module.reviewBulk({ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: [], expectedCount: 0 }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(!zero.ok && zero.refusal.name).toBe('InvalidArgument')
  })

  it('bulk reject/revise act only snapshot with shared comments and hidden items untouched', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const llm1 = await stageExistingReview(env, { projectId: 'prj-aaa', origin: 'llm', candidateText: 'export const a = 2;\n' })
    const llm2 = await stageExistingReview(env, { projectId: 'prj-bbb', origin: 'llm', candidateText: 'export const a = 3;\n' })
    const mcpHidden = await stageExistingReview(env, { projectId: 'prj-ccc', origin: 'mcp', candidateText: 'export const a = 4;\n' })
    const snapshot = {
      filter: { origin: 'llm' as const },
      reviewIdSnapshot: [llm1.reviewId, llm2.reviewId],
      expectedCount: 2
    }
    const sharedComment = 'bulk comment Bearer secret-bulk-token'
    const rejected = await env.module.reviewBulk({ bulkAction: 'reject-all', ...snapshot, comment: sharedComment }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(rejected.ok).toBe(true)
    if (rejected.ok) {
      expect(rejected.value.snapshotCount).toBe(2)
      expect(rejected.value.committed).toEqual([])
      expect(rejected.value.commentDeliveries).toBe(2)
    }
    expect(env.module.reviewList({}).rows.map((r) => r.reviewId)).toEqual([mcpHidden.reviewId])
    expect(env.events.events('emerald.review.rejected').length).toBe(2)
    const feedbacks = (env.module as any).feedbackDeliveries as unknown[]
    expect(feedbacks.length).toBe(2)
    expect((feedbacks[0] as any).comment).toBe(sharedComment)
    expect(JSON.stringify(env.events.events('emerald.review.comment'))).not.toContain('secret-bulk-token')
    expect(JSON.stringify(env.sink)).not.toContain('secret-bulk-token')
    const stagedMcp = await stageExistingReview(env, { projectId: 'prj-ccc', origin: 'mcp', candidateText: 'export const a = 5;\n' })
    const llm3 = await stageExistingReview(env, { projectId: 'prj-aaa', origin: 'llm', candidateText: 'export const a = 6;\n' })
    const reviseResult = await env.module.reviewBulk({
      bulkAction: 'revise-all',
      filter: { origin: 'llm' },
      reviewIdSnapshot: [llm3.reviewId],
      expectedCount: 1
    }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(reviseResult.ok).toBe(true)
    if (reviseResult.ok) {
      expect(reviseResult.value.commentDeliveries).toBe(0)
    }
    expect(env.events.events('emerald.review.revise').length).toBe(1)
    expect(env.module.reviewList({}).rows.map((r) => r.reviewId).sort()).toEqual([mcpHidden.reviewId, stagedMcp.reviewId].sort())
  })

  it('review tool catalog gate routes window admin and denies MCP/agent before handler', async () => {
    const env = makeEnv()
    const handles = new Map<string, InvocationHandle>()
    const principals = new Map<InvocationHandle, any>()
    const catalog = setupCatalog(handles, principals, env.log, env.clock, env.ids)
    const mod = new EmeraldEditorModule({
      store: env.store,
      graph: env.graph,
      fs: env.fs,
      importProfiles: env.profiles,
      catalog,
      clock: env.clock,
      ids: env.ids,
      logger: env.log,
      events: env.events,
      drafts: env.drafts
    })
    mod.registerTools({ events: env.events })
    env.module = mod
    const waHandle = { opaque: Symbol('wa') } as unknown as InvocationHandle
    const agentHandle = { opaque: Symbol('agent') } as unknown as InvocationHandle
    handles.set('wa', waHandle)
    handles.set('agent', agentHandle)
    principals.set(waHandle, makePrincipal({ actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', authorship: 'Operator', grantedGroups: ['read', 'emerald-edit', 'emerald-review'], sessionId: 'session-admin' }))
    principals.set(agentHandle, makePrincipal({ actorId: 'agent-1', transport: 'http', roles: [], kind: 'agent', authorship: 'Agent', grantedGroups: ['read', 'emerald-edit', 'emerald-review'], sessionId: undefined }))
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const staged = await stageExistingReview(env, { candidateText: 'export const a = 2;\n' })
    const denied = await catalog.invoke({ tool: 'emerald.review.approve', args: { reviewId: staged.reviewId }, invocation: agentHandle, origin: 'mcp', correlationId: CORR } as never)
    expect(!denied.ok && denied.refusal.name).toBe('NotAuthorized')
    expect(env.module.reviewList({}).rows.some((r) => r.reviewId === staged.reviewId)).toBe(true)
    const okApprove = await catalog.invoke({ tool: 'emerald.review.approve', args: { reviewId: staged.reviewId }, invocation: waHandle, origin: 'human', correlationId: CORR } as never)
    expect(okApprove.ok).toBe(true)
    if (okApprove.ok) expect((okApprove.value.data as any).status).toBe('approved')
    const reserved = await catalog.invoke({ tool: 'emerald.review.approve', args: { reviewId: staged.reviewId, origin: 'human' }, invocation: waHandle, origin: 'human', correlationId: CORR } as never)
    expect(!reserved.ok && reserved.refusal.name).toBe('UnknownField')
  })
})
