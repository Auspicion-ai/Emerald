import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { GATED_TOOLS, TOOL_BY_NAME, limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type IdKind, type IdPort, type InvocationHandle, type Outcome } from '../../../src/shared/emerald/result.js'
import type { Principal } from '../../../src/mcp/types.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import { requireReviewActionAuthority } from '../../../src/shared/emerald/review.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { EmeraldIntelligenceModule } from '../../../src/modules/emerald-intelligence/main.js'
import { INTELLIGENCE_MANIFEST } from '../../../src/modules/emerald-intelligence/manifest.js'
import {
  COMPILE_ARGS,
  CORR,
  FakeIntelligenceStore,
  PROPOSE_ARGS,
  makeClock,
  makeSink,
  FakeEvents,
  REQ,
  makeIntelligenceCtx,
  makeAiEnv
} from './helpers.js'
import { registrationFor, makeHandle, makePrincipal, ALL_GROUPS, principals } from '../mcp-contract/helpers.js'

interface GateEnv {
  catalog: ToolCatalog
  module: EmeraldIntelligenceModule
  store: FakeIntelligenceStore
  events: FakeEvents
  records: any[]
  handles: Map<string, InvocationHandle>
  principals: Map<InvocationHandle, Principal>
  addPrincipal(label: string, overrides?: Partial<Principal>): InvocationHandle
  invoke(handle: InvocationHandle, tool: string, args: unknown, origin?: any, extra?: Record<string, unknown>): Promise<Outcome<any>>
  validate(handle: InvocationHandle, tool: string, args: unknown, origin?: any, extra?: Record<string, unknown>): Outcome<any>
  attachReply(): void
}

async function makeGateEnv(options: { limits?: Record<string, number | undefined> } = {}): Promise<GateEnv> {
  const clock = makeClock()
  let seq = 1
  const ids: IdPort = {
    mint(kind: IdKind): string {
      seq += 1
      if (kind === 'review') return `rev-${String(seq).padStart(32, '0')}`
      if (kind === 'correlation') return `corr-gate-${String(seq).padStart(4, '0')}`
      if (kind === 'request') return `req-gate-${String(seq).padStart(4, '0')}`
      return `doc-gate-${seq}`
    }
  }
  const { sink, records } = makeSink()
  const events = new FakeEvents()
  const store = new FakeIntelligenceStore()
  store.seedProject()
  const graph = createCodeGraphPort({ clock })
  const parse = async (text: string, path: string) => {
    const r = await graph.parseFile({ path, language: 'typescript', text, correlationId: CORR }, { clock })
    if (!r.ok) throw new Error('parse')
    return r.value
  }
  store.seedSource('doc-a', await parse('export const a = 1;\nexport function f() { return a; }\n', 'src/a.ts'))
  store.seedSource('doc-b', await parse('export const b = 2;\n', 'src/b.ts'))
  store.seedEvidence('doc-spec', { title: 'specs/feature.md', nodes: [{ nodeId: 'n1', value: 'feature spec alpha beta' }, { nodeId: 'n2', value: 'second evidence' }] })
  const principalsMap = new Map<InvocationHandle, Principal>()
  const handles = new Map<string, InvocationHandle>()
  let callSeq = 0
  const nextCorrelation = (extra: Record<string, unknown>): string => {
    if (typeof extra.correlationId === 'string') return extra.correlationId
    callSeq += 1
    return `corr-gate-${String(callSeq).padStart(4, '0')}`
  }
  const catalog = new ToolCatalog({
    clock,
    ids,
    log: sink,
    principalResolver: {
      resolve(handle) {
        const p = principalsMap.get(handle)
        return p ? ok({ ...p }) : refuse('NotAuthorized', { correlationId: CORR }, { field: 'invocation' })
      }
    }
  })
  const module = new EmeraldIntelligenceModule({
    store,
    graph,
    catalog,
    events,
    clock,
    ids,
    logger: sink,
    ...(options.limits ? { limits: options.limits } : {})
  })
  module.registerTools({ events })
  return {
    catalog,
    module,
    store,
    events,
    records,
    handles,
    principals: principalsMap,
    addPrincipal(label, overrides = {}) {
      const handle = makeHandle(label)
      handles.set(label, handle)
      principalsMap.set(handle, makePrincipal({ actorId: `principal-${label}`, ...overrides }))
      return handle
    },
    invoke(handle, tool, args, origin = 'llm', extra = {}) {
      return catalog.invoke({ tool, args, invocation: handle, origin, correlationId: nextCorrelation(extra), requestId: REQ, ...extra } as never)
    },
    validate(handle, tool, args, origin = 'llm', extra = {}) {
      return catalog.validate({ tool, args, invocation: handle, origin, correlationId: nextCorrelation(extra), requestId: REQ, ...extra } as never) as Outcome<any>
    },
    attachReply() {
      events.on('emerald.review.stageRequest', (payload: any) => {
        events.emit('emerald.review.stageReply', {
          ok: true,
          status: 'review-required',
          reviewId: 'rev-0123456789abcdef',
          highlights: payload.target.map((t: any) => ({ documentId: t.documentId, ...(t.path !== undefined ? { path: t.path } : {}), ranges: t.highlightRanges })),
          targets: payload.target,
          expiresAt: payload.expiresAt,
          correlationId: payload.correlationId,
          ...(payload.requestId !== undefined ? { requestId: payload.requestId } : {})
        }, { quiet: true })
      })
    }
  }
}

describe('ai-tooling gate, AI tier, and canonical metadata', () => {
  it('registers only the four canonical tools with canonical per-tool metadata and manifest alignment', async () => {
    const env = await makeGateEnv()
    expect(env.module.declared()?.ok).toBe(true)
    const entries = env.catalog.listMcp() as any[]
    expect(entries.map((e) => e.tool).sort()).toEqual([
      'emerald.attribution.propose',
      'emerald.attribution.query',
      'emerald.fact.compile',
      'emerald.search.semantic'
    ])
    for (const e of entries) {
      const row = TOOL_BY_NAME.get(e.tool)!
      expect(e.group).toBe(row.group)
      expect(e.mutates).toBe(row.mutates)
      expect(e.minAiTier).toBe(row.minAiTier)
      expect(e.reviewGated).toBe(row.reviewGated)
      expect(e.reviewGated).toBe(GATED_TOOLS.includes(e.tool))
      expect(e.mcpExposed).toBe(true)
    }
    expect(entries.find((e) => e.tool === 'emerald.attribution.propose')).toMatchObject({ mutates: true, minAiTier: 'non-code', reviewGated: true })
    expect(entries.find((e) => e.tool === 'emerald.fact.compile')).toMatchObject({ mutates: true, minAiTier: 'non-code', reviewGated: true })
    expect(entries.find((e) => e.tool === 'emerald.search.semantic')).toMatchObject({ mutates: false, minAiTier: 'non-generative', reviewGated: false })
    expect(entries.find((e) => e.tool === 'emerald.attribution.query')).toMatchObject({ mutates: false, minAiTier: 'non-generative', reviewGated: false })
    // No review action handlers/committer registration in ai-tooling (D-24 sole editor-ui approver).
    expect(entries.some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
    for (const method of ['approve', 'revise', 'reject', 'bulk', 'reviewApprove', 'reviewRevise', 'reviewReject', 'reviewBulk']) {
      expect((env.module as any)[method]).toBeUndefined()
    }
    expect(JSON.stringify(env.module)).not.toContain('approvePendingFact')

    const manifestJson = JSON.parse(readFileSync(resolve(process.cwd(), 'src/modules/emerald-intelligence/manifest.json'), 'utf8'))
    expect(manifestJson.name).toBe('emerald-intelligence')
    expect(manifestJson.tools).toEqual(JSON.parse(JSON.stringify(INTELLIGENCE_MANIFEST.tools)))
    expect(manifestJson.publicTools).toEqual(JSON.parse(JSON.stringify(INTELLIGENCE_MANIFEST.publicTools)))
    expect(manifestJson.toolCatalog).toEqual(JSON.parse(JSON.stringify(INTELLIGENCE_MANIFEST.toolCatalog)))
    expect(manifestJson.toolCatalog.length).toBe(4)
    expect(manifestJson.groups.some((g: any) => g.id === 'emerald-intelligence')).toBe(true)
    expect(manifestJson.panes.map((p: any) => p.id)).toEqual(['pane-emerald-attribution'])
    expect(manifestJson.templates).toEqual([{ key: 'search', label: 'Search', target: 'stage-emerald-search', stage: 'author-search' }])
    expect(manifestJson.services).toEqual([ {
      name: 'gnosis',
      endpoint: 'http://127.0.0.1:3789',
      methods: ['POST'],
      auth: 'host-capability',
      capability: { audience: 'emerald-gnosis', scope: 'emerald-store:gnosis', keyIdRef: 'ring-1' }
    } ])
    expect(manifestJson.events.publish).toEqual(expect.arrayContaining(['emerald.review.stageRequest', 'emerald.attribution.updated', 'emerald.search.openFile']))
    expect(manifestJson.events.subscribe).toEqual(['emerald.review.stageReply'])
    expect(manifestJson.panes.some((p: any) => p.id === 'pane-emerald-review')).toBe(false)
    expect(JSON.stringify(manifestJson)).not.toContain('ReviewStorePort')
    expect(JSON.stringify(manifestJson)).not.toContain('emerald.review.approve')
  })

  it('enforces the four-tier AI matrix independently of reviewRequired with zero handler/store calls on denial', async () => {
    const searchArgs = { projectId: 'prj-0001', query: 'parse graph' }
    const queryArgs = { projectId: 'prj-0001' }
    for (const reviewRequired of [false, true]) {
      // none denies all four even when reviewRequired is enabled.
      {
        const env = await makeGateEnv()
        env.attachReply()
        const h = env.addPrincipal('none', { ...principals.httpAgent(), aiTier: 'none', reviewRequired })
        const before = env.store.calls.length
        for (const [tool, args] of [
          ['emerald.search.semantic', searchArgs],
          ['emerald.attribution.query', queryArgs],
          ['emerald.attribution.propose', PROPOSE_ARGS],
          ['emerald.fact.compile', COMPILE_ARGS]
        ] as const) {
          const out = await env.invoke(h, tool, args, 'llm')
          expect(!out.ok && out.refusal.name, `${tool} review=${reviewRequired}`).toBe('AiTierDenied')
        }
        expect(env.store.calls.length).toBe(before)
        expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
        expect(env.store.calls.some((c) => c.op === 'createFact')).toBe(false)
      }
      // non-generative allows read-only search/query, denies propose/compile with no staging.
      {
        const env = await makeGateEnv()
        env.attachReply()
        const h = env.addPrincipal('nongen', { ...principals.httpAgent(), aiTier: 'non-generative', reviewRequired })
        const search = await env.invoke(h, 'emerald.search.semantic', searchArgs, 'llm')
        expect(search.ok, JSON.stringify(search)).toBe(true)
        const query = await env.invoke(h, 'emerald.attribution.query', queryArgs, 'llm')
        expect(query.ok, JSON.stringify(query)).toBe(true)
        for (const [tool, args] of [
          ['emerald.attribution.propose', PROPOSE_ARGS],
          ['emerald.fact.compile', COMPILE_ARGS]
        ] as const) {
          const out = await env.invoke(h, tool, args, 'llm')
          expect(!out.ok && out.refusal.name, `${tool} review=${reviewRequired}`).toBe('AiTierDenied')
        }
        expect(env.store.calls.some((c) => c.op === 'createFact')).toBe(false)
        expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
        expect(env.store.calls.filter((c) => c.op === 'createFact' || c.op === 'approvePendingFact').length).toBe(0)
      }
    }

    // non-code/full with reviewRequired off commit directly; on + llm/mcp stage; on + human direct.
    for (const aiTier of ['non-code', 'full'] as const) {
      {
        const env = await makeGateEnv()
        env.attachReply()
        const h = env.addPrincipal('off', { ...principals.httpAgent(), aiTier, reviewRequired: false })
        const proposed = await env.invoke(h, 'emerald.attribution.propose', PROPOSE_ARGS, 'llm')
        expect(proposed.ok, JSON.stringify(proposed)).toBe(true)
        const compiled = await env.invoke(h, 'emerald.fact.compile', COMPILE_ARGS, 'mcp')
        expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
        expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(2)
        expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
        expect(env.store.calls.some((c) => ['commitFile', 'commitBatch', 'createSourceDocument'].includes(c.op))).toBe(false)
      }
      {
        const env = await makeGateEnv()
        env.attachReply()
        const h = env.addPrincipal('on', { ...principals.httpAgent(), aiTier, reviewRequired: true })
        const proposed = await env.invoke(h, 'emerald.attribution.propose', PROPOSE_ARGS, 'llm')
        expect(proposed.ok, JSON.stringify(proposed)).toBe(true)
        const compiled = await env.invoke(h, 'emerald.fact.compile', COMPILE_ARGS, 'mcp')
        expect(compiled.ok, JSON.stringify(compiled)).toBe(true)
        expect((proposed as any).value.data.status).toBe('review-required')
        expect((compiled as any).value.data.status).toBe('review-required')
        expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(0)
        expect(env.events.events('emerald.review.stageRequest').length).toBe(2)
        const requests = env.events.events('emerald.review.stageRequest') as any[]
        expect(requests.map((r) => r.origin).sort()).toEqual(['llm', 'mcp'])
        // read-only tools never stage under reviewRequired.
        const search = await env.invoke(h, 'emerald.search.semantic', searchArgs, 'llm')
        expect(search.ok).toBe(true)
        const query = await env.invoke(h, 'emerald.attribution.query', queryArgs, 'llm')
        expect(query.ok).toBe(true)
        expect(env.events.events('emerald.review.stageRequest').length).toBe(2)
      }
      {
        const env = await makeGateEnv()
        const h = env.addPrincipal('human-origin', { ...principals.windowUser(), aiTier, reviewRequired: true })
        const proposed = await env.invoke(h, 'emerald.attribution.propose', PROPOSE_ARGS, 'human')
        expect(proposed.ok, JSON.stringify(proposed)).toBe(true)
        expect((proposed as any).value.data.factKey).toBeTruthy()
        expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
        expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(1)
      }
    }
  })

  it('refuses authority/context/tier overrides in args at the gate before handler, and validates origin fail-closed', async () => {
    const env = await makeGateEnv()
    const h = env.addPrincipal('full', { ...principals.httpAgent(), aiTier: 'full', reviewRequired: true })
    const cases: Array<[string, unknown]> = [
      ['emerald.search.semantic', { ...{ projectId: 'prj-0001', query: 'parse' }, tier: 'full' }],
      ['emerald.search.semantic', { projectId: 'prj-0001', query: 'parse', authority: 'admin' }],
      ['emerald.search.semantic', { projectId: 'prj-0001', query: 'parse', origin: 'llm' }],
      ['emerald.search.semantic', { projectId: 'prj-0001', query: 'parse', changeOrigin: 'mcp' }],
      ['emerald.attribution.query', { projectId: 'prj-0001', tier: 'full' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, tier: 'full' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, origin: 'human' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, changeOrigin: 'mcp' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, actingAgent: {} }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, action: 'approve' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, comment: 'approve' }],
      ['emerald.attribution.propose', { ...PROPOSE_ARGS, reviewId: 'rev-0123456789abcdef' }],
      ['emerald.fact.compile', { ...COMPILE_ARGS, origin: 'llm' }],
      ['emerald.fact.compile', { ...COMPILE_ARGS, changeOrigin: 'mcp' }],
      ['emerald.fact.compile', { ...COMPILE_ARGS, reviewId: 'rev-0123456789abcdef' }],
      ['emerald.fact.compile', { ...COMPILE_ARGS, authority: 'admin' }]
    ]
    for (const [tool, args] of cases) {
      const out = await env.invoke(h, tool, args, 'llm')
      expect(!out.ok && out.refusal.name, `${tool} ${JSON.stringify(args)}`).toBe('UnknownField')
    }
    expect(env.store.calls.filter((c) => ['query', 'readFacts', 'createFact'].includes(c.op)).length).toBe(0)
    expect(env.events.events('emerald.review.stageRequest').length).toBe(0)

    const missingOrigin = await env.catalog.invoke({ tool: 'emerald.attribution.propose', args: PROPOSE_ARGS, invocation: h, correlationId: CORR, requestId: REQ } as never)
    expect(missingOrigin.ok).toBe(false)
    const badOrigin = await env.invoke(h, 'emerald.attribution.propose', PROPOSE_ARGS, 'bogus' as any)
    expect(badOrigin.ok).toBe(false)
    if (!badOrigin.ok) expect(['ValueOutOfRange', 'NotAuthorized', 'InvalidArgument']).toContain(badOrigin.refusal.name)
    expect(env.store.calls.filter((c) => ['createFact', 'readFacts'].includes(c.op)).length).toBe(0)
    expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
  })

  it('enforces group/role gate parity for UI action and MCP calls without handler invocation', async () => {
    const env = await makeGateEnv()
    env.attachReply()
    const disabledGroup = env.addPrincipal('disabled', { ...principals.httpAgent(), aiTier: 'full', grantedGroups: ['read'] as any })
    const mcp = await env.invoke(disabledGroup, 'emerald.attribution.propose', PROPOSE_ARGS, 'mcp')
    expect(!mcp.ok && mcp.refusal.name).toBe('ToolGroupDisabled')
    const ui = await env.invoke(disabledGroup, 'emerald.attribution.propose', PROPOSE_ARGS, 'mcp', { uiAction: 'propose-attribution' })
    expect(!ui.ok && ui.refusal.name).toBe('ToolGroupDisabled')
    expect(env.store.calls.filter((c) => ['createFact', 'readFacts', 'readDocumentNode'].includes(c.op)).length).toBe(0)
    expect(env.events.events('emerald.review.stageRequest').length).toBe(0)
    const guest = env.addPrincipal('guest', { ...principals.httpGuest(), grantedGroups: [...ALL_GROUPS] })
    const guestMutate = await env.invoke(guest, 'emerald.attribution.propose', PROPOSE_ARGS, 'mcp')
    expect(!guestMutate.ok && guestMutate.refusal.name).toBe('NotAuthorized')
    const guestSearch = await env.invoke(guest, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'parse' }, 'mcp')
    expect(guestSearch.ok).toBe(true)
    expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(0)
    const noGroups = env.addPrincipal('nogroups', { ...principals.httpAgent(), aiTier: 'full', grantedGroups: [] as any })
    const noGroupOut = await env.invoke(noGroups, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'parse' }, 'mcp')
    expect(!noGroupOut.ok && noGroupOut.refusal.name).toBe('ToolGroupDisabled')
  })

  it('surfaces schema/metadata declaration conflicts and review-action authority boundary', async () => {
    const base = makeGateEnv()
    void base
    const fresh = async () => {
      const env = await makeGateEnv()
      return env
    }
    {
      const env = await fresh()
      void env
    }
    // Tampered registrations are rejected atomically by the gate catalog.
    const cases: Array<{ name: string; overrides: Record<string, unknown>; expected: string }> = [
      { name: 'propose group drift', overrides: { tool: 'emerald.attribution.propose', group: 'read' }, expected: 'SchemaMismatch' },
      { name: 'compile minAiTier drift', overrides: { tool: 'emerald.fact.compile', minAiTier: 'full' }, expected: 'SchemaMismatch' },
      { name: 'search mutates drift', overrides: { tool: 'emerald.search.semantic', mutates: true }, expected: 'SchemaMismatch' },
      { name: 'reviewGated extra', overrides: { tool: 'emerald.attribution.propose', reviewGated: false }, expected: 'SchemaMismatch' },
      { name: 'reserved origin argSchema', overrides: { tool: 'emerald.attribution.propose', argSchema: { projectId: { type: 'string', required: true }, origin: { type: 'string' } } }, expected: 'SchemaMismatch' }
    ]
    for (const c of cases) {
      const clock = makeClock()
      const { sink } = makeSink()
      const catalog = new ToolCatalog({
        clock,
        ids: { mint: () => 'rev-0123456789abcdef' },
        log: sink,
        principalResolver: { resolve: () => refuse('NotAuthorized', { correlationId: CORR }) }
      })
      const reg = registrationFor(c.overrides.tool as string, 'emerald-intelligence', async () => ok({}), { overrides: c.overrides as any })
      const out = catalog.declare({ module: 'emerald-intelligence', tools: [reg] as any })
      expect(out.ok, c.name).toBe(false)
      if (!out.ok) expect(out.refusal.name, c.name).toBe(c.expected)
      expect(catalog.listMcp().length, c.name).toBe(0)
    }

    // Review actions remain human window admin only and deny self-approval / AI/MCP callers.
    const agentCaller = {
      transport: 'http', roles: [] as string[], kind: 'agent' as const, origin: 'mcp' as const,
      principal: 'agent-http', correlationId: CORR
    }
    const deniedAgent = requireReviewActionAuthority(agentCaller as any, 'approve')
    expect(!deniedAgent.ok && deniedAgent.refusal.name).toBe('NotAuthorized')
    const userCaller = { ...agentCaller, kind: 'human' as const, roles: ['user'], origin: 'human' as const, transport: 'window', sessionId: 'session-user', principal: 'window-user' }
    const deniedUser = requireReviewActionAuthority(userCaller as any, 'approve')
    expect(!deniedUser.ok && deniedUser.refusal.name).toBe('NotAuthorized')
    const noSession = { ...userCaller, roles: ['admin'], principal: 'window-admin', sessionId: undefined }
    const deniedSession = requireReviewActionAuthority(noSession as any, 'approve')
    expect(!deniedSession.ok && deniedSession.refusal.name).toBe('SessionRequired')
    const admin = { ...userCaller, roles: ['admin'], principal: 'window-admin', sessionId: 'session-admin' }
    expect(requireReviewActionAuthority(admin as any, 'approve').ok).toBe(true)
    const self = requireReviewActionAuthority(admin as any, 'approve', 'window-admin')
    expect(!self.ok && self.refusal.name).toBe('NotAuthorized')
    for (const action of ['revise', 'reject', 'approve-all'] as const) {
      const denied = requireReviewActionAuthority(agentCaller as any, action)
      expect(!denied.ok && denied.refusal.name).toBe('NotAuthorized')
    }
  })

  it('executes valid args through the gate with closed schema refusals before handler', async () => {
    const env = await makeGateEnv()
    env.attachReply()
    const h = env.addPrincipal('full', { ...principals.windowUser(), aiTier: 'full', reviewRequired: true })
    const search = await env.invoke(h, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'parse', topK: 3, mode: 'hybrid' }, 'human')
    expect(search.ok, JSON.stringify(search)).toBe(true)
    const propose = await env.invoke(h, 'emerald.attribution.propose', PROPOSE_ARGS, 'human')
    expect(propose.ok, JSON.stringify(propose)).toBe(true)
    const compile = await env.invoke(h, 'emerald.fact.compile', COMPILE_ARGS, 'human')
    expect(compile.ok, JSON.stringify(compile)).toBe(true)
    expect(env.store.calls.filter((c) => c.op === 'createFact').length).toBe(2)
    const query = await env.invoke(h, 'emerald.attribution.query', { projectId: 'prj-0001', limit: 5 }, 'human')
    expect(query.ok, JSON.stringify(query)).toBe(true)
    // Closed schema/gate refusals on bad args/types do not invoke handler.
    const before = env.store.calls.length
    const badSearch = await env.invoke(h, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'x'.repeat(limitValue('MAX_SEARCH_QUERY_CHARS') + 1) }, 'human')
    expect(!badSearch.ok && badSearch.refusal.name).toBe('OversizeInput')
    const badTopK = await env.invoke(h, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'ok', topK: 0 }, 'human')
    expect(!badTopK.ok && badTopK.refusal.name).toBe('ValueOutOfRange')
    const badMode = await env.invoke(h, 'emerald.search.semantic', { projectId: 'prj-0001', query: 'ok', mode: 'bogus' }, 'human')
    expect(!badMode.ok && badMode.refusal.name).toBe('ValueOutOfRange')
    const badPropose = await env.invoke(h, 'emerald.attribution.propose', { ...PROPOSE_ARGS, evidence: { kind: 'bogus', documentId: 'doc-spec' } }, 'human')
    expect(!badPropose.ok && badPropose.refusal.name).toBe('ValueOutOfRange')
    const badCompile = await env.invoke(h, 'emerald.fact.compile', { ...COMPILE_ARGS, extra: 1 }, 'human')
    expect(!badCompile.ok && badCompile.refusal.name).toBe('UnknownField')
    expect(env.store.calls.length).toBe(before)
  })
})
