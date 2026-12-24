import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { validateReviewStageReply, type ReviewStageDelivery } from '../../../src/shared/emerald/review.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { createHash } from 'node:crypto'
import { GIT_ABSENT_GRAPH_HASH, gitPendingDocumentId } from '../../../src/shared/emerald/git.js'
import { ReviewStore, ReviewBusEndpoint } from '../../../src/modules/emerald-editor/review-store.js'
import { buildReviewListSnapshot, activeFilterChips, normalizeReviewFilter } from '../../../src/modules/emerald-editor/review-filter.js'
import { makeClock, makeIds, makeSink, FakeEvents, makeStageRequest, FIXED_NOW, CORR } from './helpers.js'

function makeStore(overrides: { limits?: Record<string, number>; expire?: (r: any) => boolean } = {}) {
  const clock = makeClock()
  const ids = makeIds(5)
  const events = new FakeEvents()
  const { sink, records } = makeSink()
  const store = new ReviewStore({
    clock,
    ids,
    logger: sink,
    events,
    ...(overrides.limits ? { limits: overrides.limits } : {}),
    ...(overrides.expire ? { faults: { reviewExpire: overrides.expire } } : {})
  })
  return { clock, ids, events, sink, records, store }
}

describe('ReviewStore', () => {
  it('stages a gated request, mints canonical reviewId, emits metadata-only staged event', async () => {
    const env = makeStore()
    const req = makeStageRequest({ candidateChange: { secret: 'TOP_SECRET_CANDIDATE' } })
    const staged = env.store.stage(req)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    expect(staged.value.reviewId).toMatch(/^rev-[a-f0-9]{16,64}$/)
    expect(staged.value.status).toBe('pending')
    expect(staged.value.expiresAt).toBe('2026-01-01T01:00:00.000Z')
    const stagedEvents = env.events.events('emerald.review.staged')
    expect(stagedEvents.length).toBe(1)
    expect(JSON.stringify(stagedEvents[0])).not.toContain('TOP_SECRET_CANDIDATE')
    expect(stagedEvents[0]).toMatchObject({ reviewId: staged.value.reviewId, status: 'pending', origin: 'mcp' })
    const result = env.store.stageResult(staged.value)
    expect(result.status).toBe('review-required')
    expect(result.reviewId).toBe(staged.value.reviewId)
    expect(result.highlights).toEqual([{ documentId: 'doc-1', path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 2 }] }])
    // store is memory-only and withdraw clears everything
    expect(env.store.size()).toBe(1)
    env.store.withdraw()
    expect(env.store.size()).toBe(0)
  })

  it('refuses non-gated tools, human origin, malformed request and queue cap', () => {
    const env = makeStore({ limits: { MAX_PENDING_REVIEWS: 2 } })
    const human = env.store.stage(makeStageRequest({ origin: 'human' }))
    expect(!human.ok && human.refusal.name).toBe('InvalidArgument')
    const nonGated = env.store.stage(makeStageRequest({ tool: 'emerald.file.export', actingAgent: { principalId: 'agent', transport: 'http', tool: 'emerald.file.export', correlationId: CORR } }))
    expect(!nonGated.ok && nonGated.refusal.name).toBe('InvalidArgument')
    const unknownKey = env.store.stage(makeStageRequest({ extra: { evil: 1 } }))
    expect(!unknownKey.ok && unknownKey.refusal.name).toBe('UnknownField')
    expect(env.store.size()).toBe(0)
    const a = env.store.stage(makeStageRequest())
    const b = env.store.stage(makeStageRequest())
    expect(a.ok && b.ok).toBe(true)
    const third = env.store.stage(makeStageRequest())
    expect(!third.ok && third.refusal.name).toBe('OversizeInput')
    if (!third.ok) {
      expect(third.refusal.subject).toBe('review-store')
      expect(third.refusal.detail).toContain('MAX_PENDING_REVIEWS')
    }
    expect(env.store.size()).toBe(2)
  })

  it('expires pending reviews to stale tombstones clearing candidateChange and pruning deterministically', () => {
    const env = makeStore({ limits: { MAX_PENDING_REVIEWS: 2 } })
    const a = env.store.stage(makeStageRequest({ createdAt: FIXED_NOW, expiresAt: '2026-01-01T01:00:00.000Z' }))
    if (!a.ok) throw new Error('stage failed')
    env.clock.advance(limitValue('MAX_PENDING_REVIEW_AGE_MS') + 1)
    const expired = env.store.expireDue()
    expect(expired.ok).toBe(true)
    if (!expired.ok) return
    expect(expired.value.transitioned).toEqual([a.value.reviewId])
    expect(expired.value.clearedCandidates).toBe(1)
    expect(expired.value.retainedTombstones).toBe(1)
    const tomb = env.store.get(a.value.reviewId)
    expect(tomb.ok).toBe(true)
    if (tomb.ok) {
      expect(tomb.value.status).toBe('stale')
      expect(tomb.value.candidateChange).toBeNull()
    }
    const pendingList = env.store.list({})
    expect(pendingList.rows).toEqual([])
    expect(pendingList.matchCount).toBe(0)
    const staleList = env.store.list({ status: 'stale' })
    expect(staleList.rows.map((r) => r.reviewId)).toEqual([a.value.reviewId])
    const late = env.store.markStale(a.value.reviewId, 'late-action')
    expect(!late.ok && late.refusal.name).toBe('ConflictError')
    // Full queue can prune stale tombstone to admit new pending.
    env.clock.set('2026-01-01T00:00:00.000Z')
    const fresh = env.store.stage(makeStageRequest({ createdAt: FIXED_NOW, expiresAt: '2026-01-01T01:00:00.000Z' }))
    expect(fresh.ok).toBe(true)
    const pruned = env.store.pruneStale()
    expect(pruned.ok).toBe(true)
    if (pruned.ok) expect(pruned.value.pruned).toEqual([a.value.reviewId])
    expect(env.store.get(a.value.reviewId).ok).toBe(false)
  })

  it('filters with AND semantics, canonical metadata search only, chips and zero matches', () => {
    const env = makeStore()
    const reviewA = env.store.stage(makeStageRequest({
      origin: 'llm',
      actingAgent: { principalId: 'agent-a', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
      target: [{ documentId: 'doc-a', path: 'src/alpha/a.ts', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64), highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing' }],
      candidateChange: { secretBody: 'SOURCE_ONLY_TOKEN' },
      createdAt: FIXED_NOW,
      expiresAt: '2026-01-01T01:00:00.000Z'
    }))
    const reviewB = env.store.stage(makeStageRequest({
      origin: 'mcp',
      actingAgent: { principalId: 'agent-b', transport: 'http', tool: 'emerald.file.import', correlationId: CORR },
      target: [{ documentId: 'doc-b', path: 'src/beta/b.ts', baseRevision: 0, graphHash: 'c'.repeat(64), candidateGraphHash: 'd'.repeat(64), highlightRanges: [{ startLine: 1, endLine: 3 }], priorState: 'absent' }],
      candidateChange: { secretBody: 'OTHER_SOURCE_TOKEN' },
      createdAt: FIXED_NOW,
      expiresAt: '2026-01-01T01:00:00.000Z'
    }))
    if (!reviewA.ok || !reviewB.ok) throw new Error('stage failed')
    const all = env.store.list({})
    expect(all.rows.map((r) => r.reviewId)).toEqual([reviewA.value.reviewId, reviewB.value.reviewId].sort())
    expect(all.matchCount).toBe(2)
    expect(env.store.list({ agent: 'agent-a' }).rows.map((r) => r.reviewId)).toEqual([reviewA.value.reviewId])
    expect(env.store.list({ tool: 'emerald.file.import' }).rows.map((r) => r.reviewId)).toEqual([reviewB.value.reviewId])
    expect(env.store.list({ origin: 'llm' }).rows.map((r) => r.reviewId)).toEqual([reviewA.value.reviewId])
    expect(env.store.list({ subdirectory: 'src/alpha' }).rows.map((r) => r.reviewId)).toEqual([reviewA.value.reviewId])
    expect(env.store.list({ targetDocument: 'doc-b' }).rows.map((r) => r.reviewId)).toEqual([reviewB.value.reviewId])
    expect(env.store.list({ agent: 'agent-a', tool: 'emerald.file.import' }).rows).toEqual([])
    expect(env.store.list({ metadataSearch: 'rev-0123' }).rows.length).toBe(0)
    expect(env.store.list({ metadataSearch: reviewA.value.reviewId.slice(-8) }).rows.map((r) => r.reviewId)).toEqual([reviewA.value.reviewId])
    expect(env.store.list({ metadataSearch: 'src/beta' }).rows.map((r) => r.reviewId)).toEqual([reviewB.value.reviewId])
    expect(env.store.list({ metadataSearch: 'SOURCE_ONLY_TOKEN' }).rows).toEqual([])
    expect(env.store.list({ timeRange: { from: '2025-12-31T23:00:00.000Z', to: '2026-01-01T00:30:00.000Z' } }).rows.length).toBe(2)
    expect(env.store.list({ timeRange: { from: '2026-01-02T00:00:00.000Z' } }).rows).toEqual([])
    const snap = buildReviewListSnapshot([reviewA.value, reviewB.value], { agent: 'agent-a', origin: 'llm' })
    expect(snap.matchCount).toBe(1)
    expect(snap.chips).toEqual([{ dimension: 'agent', value: 'agent-a' }, { dimension: 'origin', value: 'llm' }])
    expect(activeFilterChips({ timeRange: { from: FIXED_NOW, to: '2026-01-01T01:00:00.000Z' } })[0]!.nodeId).toBe('emerald-review-filter-chip-time')
    const invalid = normalizeReviewFilter({ metadataSearch: 'source: x' }, { correlationId: CORR })
    expect(!invalid.ok && invalid.refusal.name).toBe('InvalidArgument')
    const oversized = normalizeReviewFilter({ metadataSearch: 'x'.repeat(limitValue('MAX_SEARCH_QUERY_CHARS') + 1) }, { correlationId: CORR })
    expect(!oversized.ok && oversized.refusal.name).toBe('OversizeInput')
  })

  it('revalidates bulk snapshots exactly including pending->stale drift and hidden items', () => {
    const env = makeStore()
    const a = env.store.stage(makeStageRequest({ origin: 'llm' }))
    const b = env.store.stage(makeStageRequest({ origin: 'mcp' }))
    if (!a.ok || !b.ok) throw new Error('stage failed')
    const snapshot = { filter: {}, reviewIdSnapshot: [a.value.reviewId, b.value.reviewId], expectedCount: 2 }
    const okSnap = env.store.revalidateSnapshot(snapshot, { correlationId: CORR })
    expect(okSnap.ok).toBe(true)
    if (okSnap.ok) expect(okSnap.value.map((r) => r.reviewId)).toEqual([a.value.reviewId, b.value.reviewId].sort())
    const hidden = env.store.revalidateSnapshot({ filter: { origin: 'llm' }, reviewIdSnapshot: [a.value.reviewId, b.value.reviewId], expectedCount: 2 }, { correlationId: CORR })
    expect(!hidden.ok && hidden.refusal.name).toBe('ConflictError')
    env.store.markStale(a.value.reviewId, 'conflict')
    const drift = env.store.revalidateSnapshot(snapshot, { correlationId: CORR })
    expect(!drift.ok && drift.refusal.name).toBe('ConflictError')
    const staleFilter = env.store.revalidateSnapshot({ filter: { status: 'stale' }, reviewIdSnapshot: [a.value.reviewId], expectedCount: 1 }, { correlationId: CORR })
    expect(!staleFilter.ok && staleFilter.refusal.name).toBe('ConflictError')
    const empty = env.store.revalidateSnapshot({ filter: {}, reviewIdSnapshot: [], expectedCount: 0 }, { correlationId: CORR })
    expect(!empty.ok && empty.refusal.name).toBe('InvalidArgument')
  })
})

describe('ReviewBusEndpoint', () => {
  async function makeEndpoint(overrides: { limits?: Record<string, number> } = {}) {
    const env = makeStore(overrides)
    const endpoint = new ReviewBusEndpoint({
      store: env.store,
      logger: env.sink,
      events: env.events,
      clock: env.clock,
      ids: env.ids,
      ...(overrides.limits ? { limits: overrides.limits } : {})
    })
    return { ...env, endpoint }
  }

  it('stages valid stageRequest and always emits one correlated stageReply', async () => {
    const env = await makeEndpoint()
    const req = makeStageRequest({ requestId: 'req-stage-0001' })
    const out = await env.endpoint.onStageRequest(req)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.value.ok).toBe(true)
    if (out.value.ok) {
      expect(out.value.reviewId).toMatch(/^rev-[a-f0-9]{16,64}$/)
      expect(out.value.correlationId).toBe(CORR)
      expect(out.value.requestId).toBe('req-stage-0001')
      expect(out.value.highlights[0]).toMatchObject({ documentId: 'doc-1' })
    }
    const replies = env.events.events('emerald.review.stageReply')
    expect(replies.length).toBe(1)
    const validated = validateReviewStageReply(replies[0], { correlationId: CORR }, { correlationId: CORR, requestId: 'req-stage-0001', nowMs: Date.parse(FIXED_NOW) })
    expect(validated.ok).toBe(true)
    expect(env.store.size()).toBe(1)
    expect(env.events.events('emerald.review.staged').length).toBe(1)
  })

  it('accepts the documented legacy top-level tool request shape and emits correlated legacy reply', async () => {
    const env = await makeEndpoint()
    const legacy = {
      requestId: 'req-legacy-0001',
      correlationId: CORR,
      projectId: 'prj-fixture',
      origin: 'mcp',
      actingAgent: { principalId: 'principal-agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
      tool: 'emerald.file.save',
      target: [{
        documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 2 }], priorState: 'existing'
      }],
      candidateChange: { marker: 'candidate' }
    }
    const out = await env.endpoint.onStageRequest(legacy)
    expect(out.ok).toBe(true)
    if (out.ok) {
      const reply = out.value as any
      expect(reply.ok).toBe(true)
      expect(reply.requestId).toBe('req-legacy-0001')
      expect(reply.correlationId).toBe(CORR)
      expect(reply.result.status).toBe('review-required')
      expect(reply.result.reviewId).toMatch(/^rev-[a-f0-9]{16,64}$/)
    }
    expect(env.events.events('emerald.review.stageReply').length).toBe(1)
    expect(env.store.size()).toBe(1)
  })

  it('refuses malformed/human/non-gated/oversized/queue-full requests with one stageReply and one log', async () => {
    const env = await makeEndpoint({ limits: { MAX_PENDING_REVIEWS: 1 } })
    const validReq = makeStageRequest({ requestId: 'req-stage-0002' })
    const cases: Array<[unknown, string]> = [
      [makeStageRequest({ extra: { evil: 1 }, requestId: 'req-stage-0003' }), 'UnknownField'],
      [makeStageRequest({ origin: 'human', requestId: 'req-stage-0004' }), 'InvalidArgument'],
      [makeStageRequest({ tool: 'emerald.file.export', actingAgent: { principalId: 'a', transport: 'http', tool: 'emerald.file.export', correlationId: CORR }, requestId: 'req-stage-0005' }), 'InvalidArgument'],
      [makeStageRequest({ candidateChange: { blob: 'x'.repeat(limitValue('MAX_GRAPH_PAYLOAD_BYTES') + 10) }, requestId: 'req-stage-0006' }), 'OversizeInput'],
      [makeStageRequest({ target: Array.from({ length: limitValue('MAX_CASCADE_FILES') + 1 }, (_, i) => ({
        documentId: `doc-${i}`, path: `src/${i}.ts`, baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing'
      })), requestId: 'req-stage-0007' }), 'OversizeInput']
    ]
    for (const [payload, refusal] of cases) {
      const out = await env.endpoint.onStageRequest(payload)
      expect(out.ok, refusal).toBe(false)
      if (!out.ok) expect(out.refusal.name).toBe(refusal)
    }
    // malformed correlation mints a boundary correlation id for log and reply
    const malformedCorr = makeStageRequest({ correlationId: '/bad path', requestId: 'req-stage-0008' })
    const outBad = await env.endpoint.onStageRequest(malformedCorr)
    expect(!outBad.ok && outBad.refusal.name).toBe('InvalidArgument')
    const replies = env.events.events('emerald.review.stageReply')
    expect(replies.length).toBe(cases.length + 1)
    for (const reply of replies) {
      expect((reply as any).ok).toBe(false)
      expect((reply as any).status).toBe('refused')
      expect(typeof (reply as any).correlationId).toBe('string')
      expect(validateReviewStageReply(reply, { correlationId: (reply as any).correlationId }, { correlationId: (reply as any).correlationId, nowMs: Date.parse(FIXED_NOW), ...((reply as any).requestId ? { requestId: (reply as any).requestId } : {}) })).toMatchObject({ ok: true })
    }
    const logs = env.records.filter((r) => r.subsystem === 'editor-ui' && r.event === 'review-stage')
    expect(logs.length).toBe(cases.length + 1)
    expect(logs.every((r) => r.operation === 'review-stage' && r.refusal !== undefined)).toBe(true)
    // no store mutation from refusals
    expect(env.store.size()).toBe(0)
    // queue full after one valid stage
    const first = await env.endpoint.onStageRequest(validReq)
    expect(first.ok).toBe(true)
    const full = await env.endpoint.onStageRequest(makeStageRequest({ requestId: 'req-stage-0009' }))
    expect(!full.ok && full.refusal.name).toBe('OversizeInput')
    const fullReply = env.events.events('emerald.review.stageReply').at(-1) as any
    expect(fullReply.refusal.name).toBe('OversizeInput')
  })
})

describe('Git import staging idempotency and delivery forwarding', () => {
  const hash = (v: string): string => createHash('sha256').update(v, 'utf8').digest('hex')
  const graph: any = {
    schema: 'emerald-code-graph/1', documentType: 'source-file',
    file: { path: 'src/new.ts', language: 'typescript', contentHash: 'a'.repeat(64), finalNewline: true, lineCount: 1, originalEol: 'lf', adapterVersion: 'ts-1' },
    root: { id: 'f:root', value: { kind: 'file', schema: 'emerald-code-graph/1', path: 'src/new.ts', language: 'typescript' } },
    blocks: [], lines: [], declarations: [], invocations: [], relations: []
  }
  const graphHash = hash(canonicalJsonString(graph))
  const makeGitAdd = (overrides: Record<string, unknown> = {}): any => ({
    projectId: 'prj-fixture',
    origin: 'human',
    actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.git.import_apply', correlationId: CORR },
    target: [{
      documentId: gitPendingDocumentId('prj-fixture', 'src/new.ts'),
      path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: graphHash,
      highlightRanges: [], priorState: 'absent', changeKind: 'add'
    }],
    candidateChange: {
      candidateKind: 'git-import-add', profileId: 'gitp-alpha', projectId: 'prj-fixture', path: 'src/new.ts',
      language: 'typescript', title: 'src/new.ts', tags: [], manifestBaseRevision: 1,
      candidateGraphHash: graphHash, candidateGraph: graph
    },
    createdAt: FIXED_NOW, expiresAt: '2026-01-01T01:00:00.000Z', correlationId: CORR,
    requestId: 'git-stage.aaaaaaaaaaaaaaaa.0.bbbbbbbbbbbbbbbb',
    ...overrides
  })
  const delivery: ReviewStageDelivery = {
    producerModule: 'emerald-git', principalId: 'window-admin', transport: 'window', principalKind: 'human',
    roles: ['admin'], sessionId: 'session-admin', origin: 'human', verified: true
  }

  it('deduplicates identical Git retry and refuses differing payload for same idempotency key', async () => {
    const env = makeStore()
    const req = makeGitAdd()
    const first = env.store.stage(req, delivery)
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const second = env.store.stage(req, delivery)
    expect(second.ok).toBe(true)
    if (first.ok && second.ok) expect(second.value.reviewId).toBe(first.value.reviewId)
    expect(env.store.size()).toBe(1)
    const conflicting = env.store.stage(makeGitAdd({ candidateChange: { ...req.candidateChange, title: 'other' } }), delivery)
    expect(!conflicting.ok && conflicting.refusal.name).toBe('InvalidArgument')
    expect(env.store.size()).toBe(1)
  })

  it('ReviewBusEndpoint.attach forwards host-stamped delivery to store staging', async () => {
    const env = makeStore()
    const handlers = new Map<string, (...args: any[]) => any>()
    const bus: any = {
      emit(name: string, ...args: any[]) { return handlers.get(name)?.(...args) },
      on(name: string, h: (...args: any[]) => any) { handlers.set(name, h); return () => handlers.delete(name) }
    }
    const endpoint = new ReviewBusEndpoint({ store: env.store, logger: env.sink, events: bus, clock: env.clock, ids: env.ids })
    endpoint.attach(bus)
    const req = makeGitAdd()
    const reply = await endpoint.onStageRequest(req, delivery)
    expect(reply.ok).toBe(true)
    // Attach path with delivery passed as second bus argument
    env.store.withdraw()
    let captured: any
    const bus2: any = {
      emit(name: string, ...args: any[]) { captured = args },
      on(name: string, h: (...args: any[]) => any) { handlers.set(name, h); return () => undefined }
    }
    const ep2 = new ReviewBusEndpoint({ store: env.store, logger: env.sink, events: bus2, clock: env.clock, ids: env.ids })
    ep2.attach(bus2)
    const handler = handlers.get('emerald.review.stageRequest')!
    const p = handler(req, delivery)
    if (p && typeof p.then === 'function') await p
    expect(env.store.size()).toBe(1)
    void captured
  })
})

describe('Git staging idempotency expiry cleanup', () => {
  it('cleans stale dedupe mapping on expiry and stages fresh review without deleting tombstone', () => {
    const env = makeStore()
    const makeReq = (): any => {
      const graph: any = {
        schema: 'emerald-code-graph/1', documentType: 'source-file',
        file: { path: 'src/new.ts', language: 'typescript', contentHash: 'a'.repeat(64), finalNewline: true, lineCount: 1, originalEol: 'lf', adapterVersion: 'ts-1' },
        root: { id: 'f:root', value: { kind: 'file', schema: 'emerald-code-graph/1', path: 'src/new.ts', language: 'typescript' } },
        blocks: [], lines: [], declarations: [], invocations: [], relations: []
      }
      const gh = createHash('sha256').update(canonicalJsonString(graph), 'utf8').digest('hex')
      return {
        projectId: 'prj-fixture', origin: 'human',
        actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.git.import_apply', correlationId: CORR },
        target: [{ documentId: gitPendingDocumentId('prj-fixture', 'src/new.ts'), path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: gh, highlightRanges: [], priorState: 'absent', changeKind: 'add' }],
        candidateChange: { candidateKind: 'git-import-add', profileId: 'gitp-alpha', projectId: 'prj-fixture', path: 'src/new.ts', language: 'typescript', title: 'src/new.ts', tags: [], manifestBaseRevision: 1, candidateGraphHash: gh, candidateGraph: graph },
        createdAt: FIXED_NOW, expiresAt: '2026-01-01T01:00:00.000Z', correlationId: CORR, requestId: 'git-stage.bbbbbbbbbbbbbbbb.0.cccccccccccccccc'
      }
    }
    const delivery: ReviewStageDelivery = { producerModule: 'emerald-git', principalId: 'window-admin', transport: 'window', principalKind: 'human', roles: ['admin'], sessionId: 'session-admin', origin: 'human', verified: true }
    const req = makeReq()
    const first = env.store.stage(req, delivery)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    env.clock.advance(limitValue('MAX_PENDING_REVIEW_AGE_MS') + 1)
    const expired = env.store.expireDue()
    expect(expired.ok).toBe(true)
    const retry = env.store.stage(req, delivery)
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    expect(retry.value.reviewId).not.toBe(first.value.reviewId)
    expect(retry.value.status).toBe('pending')
    expect(env.store.get(first.value.reviewId).ok).toBe(true)
  })
})
