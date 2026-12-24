import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import {
  authorAttributionPane,
  authorSearchStage,
  EmeraldIntelligenceClient,
  forestNodeIds,
  intelligenceRenderRefusalName,
  type AttributionRecord,
  type SemanticSearchResult
} from '../../../src/modules/emerald-intelligence/index.js'
import {
  CORR,
  PROPOSE_ARGS,
  COMPILE_ARGS,
  makeAiEnv,
  makeIntelligenceCtx,
  makeSink,
  makeClock,
  FakeEvents
} from './helpers.js'

function record(i: number): AttributionRecord {
  return {
    id: `attribution:prj-0001:${i}`,
    projectId: 'prj-0001',
    evidenceKind: 'spec',
    evidence: { documentId: 'doc-spec', nodeId: 'n1' },
    segment: { documentId: 'doc-a', nodeId: `l:${i + 1}` },
    score: 0.5,
    rationale: `rationale ${i}`,
    citations: [{ documentId: 'doc-a', nodeId: `l:${i + 1}` }, { documentId: 'doc-spec', nodeId: 'n1' }],
    authorship: 'Agent',
    createdAt: '2026-01-01T00:00:00.000Z'
  }
}

describe('ai-tooling panes, search stage, and client render containment', () => {
  it('authors bounded attribution pane and search stage with citations and open-file actions', () => {
    const many = Array.from({ length: limitValue('MAX_UI_PALETTE_ITEMS') + 20 }, (_, i) => record(i))
    const pane = authorAttributionPane(many, {})
    const ids = forestNodeIds(pane)
    expect(ids).toContain('pane-emerald-attribution')
    expect(ids).toContain('emerald-attribution-list')
    expect(ids).toContain('emerald-attribution-propose')
    const rowCount = ids.filter((id) => id.startsWith('emerald-attribution-row-')).length
    expect(rowCount).toBeLessThanOrEqual(limitValue('MAX_UI_PALETTE_ITEMS'))
    const refused = authorAttributionPane([], { refusal: { name: 'AttributionInvalid', correlationId: CORR } })
    expect(JSON.stringify(refused)).toContain('AttributionInvalid')

    const result: SemanticSearchResult = {
      engine: 'gnosis',
      degraded: 'vector-unavailable',
      hits: [
        {
          documentId: 'doc-a',
          nodeId: 'l:2',
          path: 'src/a.ts',
          line: 1,
          score: 0.9,
          snippet: 'export const a = 1;',
          citation: { documentId: 'doc-a', nodeId: 'l:2' }
        }
      ]
    }
    const stage = authorSearchStage({ query: 'parse graph', result })
    const stageIds = forestNodeIds(stage)
    expect(stageIds).toEqual(expect.arrayContaining(['stage-emerald-search', 'emerald-search-results', 'emerald-search-hit-0', 'emerald-search-open-0']))
    const stageJson = JSON.stringify(stage)
    expect(stageJson).toContain('src/a.ts:1')
    expect(stageJson).toContain('vector-unavailable')
    expect(stageJson).toContain('doc-a')
    const refusedStage = authorSearchStage({ query: 'q', result: null, refusal: { name: 'ProviderUnavailable', correlationId: CORR } })
    expect(JSON.stringify(refusedStage)).toContain('ProviderUnavailable')
  })

  it('client maps render refusals retaining prior paint, logs one redacted record, and emits quiet openFile event', async () => {
    const clock = makeClock()
    const events = new FakeEvents()
    const { sink, records } = makeSink()
    let mode: 'ok' | 'refused' | 'throw' = 'ok'
    const client = new EmeraldIntelligenceClient({
      render: {
        pane: () => ({ author: () => mode === 'throw' ? (() => { throw new Error('render failed') })() : mode === 'refused' ? { status: 'rejected', reason: 'render-foreign' } : { status: 'accepted' } }),
        stage: () => ({ author: () => mode === 'throw' ? (() => { throw new Error('render failed') })() : mode === 'refused' ? { status: 'rejected', reason: 'render-foreign' } : { status: 'accepted' } })
      },
      call: async (tool, args) => {
        if (tool === 'emerald.search.semantic') return { ok: true, value: { engine: 'gnosis', hits: [{ documentId: 'doc-a', nodeId: 'l:2', path: 'src/a.ts', line: 1, score: 0.5, snippet: 'hit', citation: { documentId: 'doc-a', nodeId: 'l:2' } }] } }
        return { ok: true, value: [record(0)] }
      },
      events: events as never,
      clock,
      logger: sink
    })
    const good = client.renderAttributionPane([record(0)], {})
    expect(good.ok).toBe(true)
    const priorPane = client.getLastPaneForest()
    const goodStage = client.renderSearchStage({ engine: 'gnosis', hits: [] }, 'q')
    expect(goodStage.ok).toBe(true)
    const priorStage = client.getLastStageForest()
    mode = 'refused'
    const refused = client.renderAttributionPane([record(1)], {})
    expect(!refused.ok && refused.refusal.name).toBe('InvalidState')
    expect(client.getLastPaneForest()).toBe(priorPane)
    const refusedStage = client.renderSearchStage({ engine: 'gnosis', hits: [] }, 'q')
    expect(!refusedStage.ok && refusedStage.refusal.name).toBe('InvalidState')
    expect(client.getLastStageForest()).toBe(priorStage)
    expect(records.some((r) => r.subsystem === 'ai-tooling' && r.event === 'attribution.render' && r.refusal === 'InvalidState')).toBe(true)
    expect(records.some((r) => r.subsystem === 'ai-tooling' && r.event === 'search.render' && r.refusal === 'InvalidState')).toBe(true)
    mode = 'throw'
    const thrown = client.renderAttributionPane([record(1)], {})
    expect(!thrown.ok && thrown.refusal.name).toBe('InvalidState')
    expect(client.getLastPaneForest()).toBe(priorPane)
    expect(records.filter((r) => r.event === 'attribution.render').every((r) => (r.detail?.length ?? 0) <= limitValue('MAX_LOG_DETAIL_CHARS'))).toBe(true)
    expect(intelligenceRenderRefusalName('render-node-addressable')).toBe('InvalidArgument')
    expect(intelligenceRenderRefusalName('render-foreign')).toBe('InvalidState')

    const opened = client.openSearchHit({ documentId: 'doc-a', line: 3 })
    expect(opened.ok).toBe(true)
    expect(events.events('emerald.search.openFile')).toEqual([{ documentId: 'doc-a', line: 3 }])
    expect(events.emitted.find((e) => e.name === 'emerald.search.openFile')?.opts).toEqual({ quiet: true })
    expect(!client.openSearchHit({ documentId: '', line: 0 }).ok).toBe(true)
    const refreshed = await client.search({ projectId: 'prj-0001', query: 'parse' })
    expect(refreshed.ok).toBe(true)
    expect(client.getLastStageForest()).toBeTruthy()
    const queried = await client.queryAttribution({ projectId: 'prj-0001' })
    expect(queried.ok).toBe(true)
    expect(client.getLastPaneForest()).toBeTruthy()
  })

  it('propagates fail-closed Unauthenticated from every store boundary with zero mutation and no fallback', async () => {
    const env = await makeAiEnv()
    env.store.flags.failUnauthenticated = true
    const calls: Array<[string, unknown, any]> = [
      ['emerald.search.semantic', { projectId: 'prj-0001', query: 'parse' }, makeIntelligenceCtx({ tool: 'emerald.search.semantic', origin: 'llm' })],
      ['emerald.attribution.query', { projectId: 'prj-0001' }, makeIntelligenceCtx({ tool: 'emerald.attribution.query', origin: 'llm' })],
      ['emerald.attribution.propose', PROPOSE_ARGS, makeIntelligenceCtx({ tool: 'emerald.attribution.propose', origin: 'llm', reviewRequired: true })],
      ['emerald.fact.compile', COMPILE_ARGS, makeIntelligenceCtx({ tool: 'emerald.fact.compile', origin: 'mcp', reviewRequired: true })]
    ]
    for (const [tool, args, ctx] of calls) {
      const out = tool === 'emerald.search.semantic'
        ? await env.module.searchSemantic(args, ctx)
        : tool === 'emerald.attribution.query'
          ? await env.module.queryAttribution(args, ctx)
          : tool === 'emerald.attribution.propose'
            ? await env.module.proposeAttribution(args, ctx)
            : await env.module.compileFact(args, ctx)
      expect(!out.ok && out.refusal.name, tool).toBe('Unauthenticated')
    }
    expect(env.store.calls.some((c) => ['createFact', 'commitFile', 'commitBatch', 'createSourceDocument', 'approvePendingFact'].includes(c.op))).toBe(false)
    expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
    expect(env.events.events('emerald.attribution.updated').length).toBe(0)
    const logJson = JSON.stringify(env.records)
    expect(logJson).not.toContain('host capability invalid')
    expect(logJson).not.toContain('Bearer')
    expect(logJson).not.toContain('token')
  })

  it('query attribution never returns staged pending candidates before approval', async () => {
    const env = await makeAiEnv()
    env.events.on('emerald.review.stageRequest', (payload: any) => {
      env.events.emit('emerald.review.stageReply', {
        ok: true,
        status: 'review-required',
        reviewId: 'rev-0123456789abcdef',
        highlights: payload.target.map((t: any) => ({ documentId: t.documentId, ranges: t.highlightRanges })),
        targets: payload.target,
        expiresAt: payload.expiresAt,
        correlationId: payload.correlationId,
        ...(payload.requestId !== undefined ? { requestId: payload.requestId } : {})
      }, { quiet: true })
    })
    const staged = await env.module.proposeAttribution(PROPOSE_ARGS, makeIntelligenceCtx({ tool: 'emerald.attribution.propose', origin: 'llm', reviewRequired: true }))
    expect(staged.ok && (staged.value as any).status).toBe('review-required')
    const queried = await env.module.queryAttribution({ projectId: 'prj-0001' }, makeIntelligenceCtx({ tool: 'emerald.attribution.query', origin: 'llm' }))
    expect(queried.ok).toBe(true)
    if (queried.ok) expect(queried.value).toEqual([])
    expect(env.store.calls.some((c) => c.op === 'createFact')).toBe(false)
  })
})

describe('ai-tooling UI hardening regressions', () => {
  it('bounds stage snippets and contains malformed search results with refusal logging and prior paint retention', async () => {
    const hugeSnippet = 'x'.repeat(limitValue('MAX_LINE_LENGTH_CHARS') + 500)
    const stage = authorSearchStage({
      query: 'q',
      result: {
        engine: 'gnosis',
        hits: [{
          documentId: 'doc-a', nodeId: 'l:2', path: 'src/a.ts', line: 1, score: 0.5,
          snippet: hugeSnippet, citation: { documentId: 'doc-a', nodeId: 'l:2' }
        }]
      }
    })
    const stageJson = JSON.stringify(stage)
    expect(stageJson).not.toContain(hugeSnippet)
    expect(stageJson).not.toMatch(/x{4097}/)

    const clock = makeClock()
    const { sink, records } = makeSink()
    let mode: 'ok' | 'throw' = 'ok'
    const client = new EmeraldIntelligenceClient({
      render: {
        pane: () => ({ author: () => ({ status: 'accepted' }) }),
        stage: () => ({ author: () => ({ status: 'accepted' }) })
      },
      call: async (tool) => {
        if (mode === 'throw') throw new Error('call failed Bearer secret-token')
        if (tool === 'emerald.search.semantic') {
          return { ok: true, value: { engine: 'gnosis', hits: [{ documentId: 'doc-a' }] } }
        }
        return { ok: true, value: [] }
      },
      clock,
      logger: sink
    })
    const good = client.renderSearchStage({ engine: 'gnosis', hits: [] }, 'q')
    expect(good.ok).toBe(true)
    const prior = client.getLastStageForest()
    const malformed = client.renderSearchStage({ engine: 'gnosis', hits: [{ documentId: 'doc-a' }] } as any, 'q')
    expect(!malformed.ok && malformed.refusal.name).toBe('InvalidState')
    expect(client.getLastStageForest()).toBe(prior)
    expect(records.some((r) => r.event === 'search.render' && r.refusal === 'InvalidState')).toBe(true)

    const malformedCall = await client.search({ projectId: 'prj-0001', query: 'q' })
    expect(!malformedCall.ok && malformedCall.refusal.name).toBe('InvalidState')
    expect(records.some((r) => r.event === 'emerald.search.semantic' && r.refusal === 'InvalidState')).toBe(true)
    mode = 'throw'
    const thrown = await client.search({ projectId: 'prj-0001', query: 'q' })
    expect(!thrown.ok && thrown.refusal.name).toBe('InternalError')
    const thrownLog = records.find((r) => r.event === 'emerald.search.semantic' && r.refusal === 'InternalError')
    expect(thrownLog).toBeTruthy()
    expect(JSON.stringify(thrownLog)).not.toContain('secret-token')
    expect(JSON.stringify(thrownLog)).not.toContain('Bearer')
  })
})
