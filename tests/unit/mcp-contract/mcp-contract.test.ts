import { describe, expect, it } from 'vitest'
import { CONTRACTS, GATED_TOOLS, REVIEW_POLICY, TOOL_BY_NAME, TOOL_CATALOG, limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../../src/shared/emerald/canonical-json.js'
import { ok as okResult, refuse as refuseResult, type Outcome as OutcomeType } from '../../../src/shared/emerald/result.js'
import type { LogRecord } from '../../../src/shared/emerald/log.js'
import {
  ToolCatalog,
  listMcpTools,
  listVisibleTools,
  resolveUiAction,
  validateEntryAgainstCanonical,
  validateCanonicalCatalog,
  validateCanonicalLayout
} from '../../../src/mcp/index.js'
import { MODULE_OWNERSHIP } from '../../../src/mcp/parity.js'
import { registrationFor, schemaFor, sampleArgsFor, makeEnv, makePrincipal, principals, CORR, REQ, makeHandle, TOOL_GROUPS } from './helpers.js'

const reviewId = 'rev-0123456789abcdef'

describe('mcp-contract core', () => {
  it('declares all five modules canonically, freezes entries, excludes review tools from MCP, and lists deterministically', () => {
    const env = makeEnv()
    const declared = env.declareAll() as OutcomeType<any>[]
    expect(declared.every((d) => d.ok)).toBe(true)
    expect(declared.length).toBe(5)
    const editor = declared.find((d) => d.ok && d.value.module === 'emerald-editor')!
    if (!editor.ok) throw new Error('editor')
    expect(editor.value.entries.length).toBe(MODULE_OWNERSHIP['emerald-editor'].length)
    expect(Object.isFrozen(editor.value.entries)).toBe(true)
    expect(Object.isFrozen(editor.value.mcpEntries)).toBe(true)
    for (const e of editor.value.entries) {
      expect(Object.isFrozen(e)).toBe(true)
      expect(Object.isFrozen(e.argSchema)).toBe(true)
      expect(e.reviewGated).toBe(GATED_TOOLS.includes(e.tool))
      expect(e.reviewGated).toBe(TOOL_BY_NAME.get(e.tool)!.reviewGated)
      if (e.tool.startsWith('emerald.review.')) {
        expect(e.group).toBe('emerald-review')
        expect(e.mutates).toBe(true)
        expect(e.minAiTier).toBeNull()
        expect(e.reviewGated).toBe(false)
        expect(e.mcpExposed).toBe(false)
        expect(e.allowedTransports).toEqual(['window'])
        expect(e.allowedRoles).toEqual(['admin'])
        expect(e.selfApprovalDenied).toBe(true)
        expect(editor.value.mcpEntries.some((m: any) => m.tool === e.tool)).toBe(false)
      } else {
        expect(e.mcpExposed).toBe(true)
        expect(e.selfApprovalDenied).toBe(false)
      }
    }
    const projectOpen = editor.value.entries.find((e: any) => e.tool === 'emerald.project.open')
    expect(projectOpen).toMatchObject({ group: 'emerald-edit', mutates: true, minAiTier: null, reviewGated: false })
    expect(editor.value.entries.find((e: any) => e.tool === 'emerald.file.save')).toMatchObject({ reviewGated: true, mutates: true })
    expect(env.calls.length).toBe(0)
    const mcp = env.catalog.listMcp()
    expect(mcp.length).toBe(TOOL_CATALOG.length - 4)
    expect(mcp.some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
    for (const e of mcp) {
      expect('handler' in (e as object)).toBe(false)
      expect('argSchema' in (e as object)).toBe(false)
    }
    // Visible list: review tools only for human window admin with session and emerald-review grant.
    const windowAdmin = principals.windowAdmin()
    const windowAdminHandle = env.addPrincipal('wa', windowAdmin)
    const visibleWindow = env.catalog.listVisible(windowAdminHandle)
    expect(visibleWindow.ok).toBe(true)
    if (visibleWindow.ok) {
      const tools = visibleWindow.value.map((e) => e.tool)
      expect(tools).toContain('emerald.review.approve')
      expect(tools).toEqual(expect.arrayContaining(['emerald.file.save', 'emerald.project.open']))
      for (const e of visibleWindow.value) {
        expect('handler' in (e as object)).toBe(false)
        expect('argSchema' in (e as object)).toBe(false)
      }
      expect(env.catalog.listVisible(windowAdminHandle)).toEqual(visibleWindow)
    }
    const httpAdmin = env.addPrincipal('ha', principals.httpAdmin())
    const visibleHttp = env.catalog.listVisible(httpAdmin)
    expect(visibleHttp.ok).toBe(true)
    if (visibleHttp.ok) expect(visibleHttp.value.some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
    const guest = env.addPrincipal('wg', principals.windowGuest())
    const visibleGuest = env.catalog.listVisible(guest)
    expect(visibleGuest.ok).toBe(true)
    if (visibleGuest.ok) {
      expect(visibleGuest.value.some((e) => e.mutates)).toBe(false)
      expect(visibleGuest.value.some((e) => e.tool === 'emerald.project.list')).toBe(true)
    }
    expect(env.calls.length).toBe(0)
    const canonicalOrder = TOOL_CATALOG.map((r) => r.name).filter((t) => mcp.some((e) => e.tool === t))
    expect(mcp.map((e) => e.tool)).toEqual(canonicalOrder)
  })

  it('refuses declaration mismatches atomically and logs canonical descriptors', () => {
    const env = makeEnv()
    const editorTools = MODULE_OWNERSHIP['emerald-editor'].map((t) => registrationFor(t, 'emerald-editor'))
    expect(env.catalog.declare({ module: 'emerald-editor', tools: editorTools }).ok).toBe(true)
    const before = env.catalog.listMcp().length
    const dup = env.catalog.declare({
      module: 'emerald-refactor',
      tools: [
        registrationFor('emerald.refactor.preview', 'emerald-refactor'),
        registrationFor('emerald.file.save', 'emerald-refactor')
      ]
    })
    expect(dup.ok).toBe(false)
    if (!dup.ok) {
      expect(dup.refusal.name).toBe('SchemaMismatch')
      expect(dup.refusal.field).toBe('/tools/1/tool')
    }
    expect(env.catalog.listMcp().length).toBe(before)
    expect(env.records[env.records.length - 1]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'SchemaMismatch', level: 'error', event: 'emerald.file.save', operation: 'emerald.file.save' })
    // Duplicate public leaf within one module refuses the whole module atomically.
    const dupModule = makeEnv()
    const dupOut = dupModule.catalog.declare({
      module: 'emerald-editor',
      tools: [
        registrationFor('emerald.capabilities', 'emerald-editor'),
        { ...registrationFor('emerald.capabilities', 'emerald-editor'), internalName: 'module:emerald-editor.capabilities' }
      ]
    })
    expect(dupOut.ok).toBe(false)
    if (!dupOut.ok) expect(dupOut.refusal.name).toBe('app-namespace-claimed')
    expect(dupModule.records[dupModule.records.length - 1]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'app-namespace-claimed', level: 'warn', subject: 'emerald.capabilities' })
    expect(dupModule.records[dupModule.records.length - 1]!.correlationId).toMatch(/^[A-Za-z0-9._:-]{8,128}$/)
    // Whole module refused atomically; valid preview registration was not applied.
    expect(env.calls.length).toBe(0)
    const probe = env.addPrincipal('probe', principals.httpAdmin())
    expect(env.validate(probe, 'emerald.refactor.preview', {}, 'mcp').ok).toBe(false)

    const cases: { name: string; module?: any; tools: any; expected: string; field?: string; extraTop?: boolean }[] = [
      { name: 'unknown tool', tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), tool: 'emerald.unknown' }], expected: 'SchemaMismatch' },
      { name: 'wrong owner', module: 'emerald-refactor', tools: [{ ...registrationFor('emerald.file.save', 'emerald-refactor') }], expected: 'SchemaMismatch' },
      { name: 'wrong group', tools: [{ ...registrationFor('emerald.project.open', 'emerald-editor'), group: 'read' }], expected: 'SchemaMismatch', field: '/tools/0/group' },
      { name: 'wrong mutates', tools: [{ ...registrationFor('emerald.project.open', 'emerald-editor'), mutates: false }], expected: 'SchemaMismatch', field: '/tools/0/mutates' },
      { name: 'wrong uiAction', tools: [{ ...registrationFor('emerald.project.open', 'emerald-editor'), uiAction: null }], expected: 'SchemaMismatch', field: '/tools/0/uiAction' },
      { name: 'wrong minAiTier', module: 'emerald-intelligence', tools: [{ ...registrationFor('emerald.search.semantic', 'emerald-intelligence'), minAiTier: 'full' }], expected: 'SchemaMismatch', field: '/tools/0/minAiTier' },
      { name: 'conflicting reviewGated', tools: [{ ...registrationFor('emerald.file.save', 'emerald-editor'), reviewGated: false }], expected: 'SchemaMismatch', field: '/tools/0/reviewGated' },
      { name: 'non-gated marked gated', tools: [{ ...registrationFor('emerald.project.list', 'emerald-editor'), reviewGated: true }], expected: 'SchemaMismatch' },
      { name: 'review action gated', tools: [{ ...registrationFor('emerald.review.approve', 'emerald-editor'), reviewGated: true }], expected: 'SchemaMismatch' },
      { name: 'review action mcp exposed', tools: [{ ...registrationFor('emerald.review.approve', 'emerald-editor'), mcpExposed: true }], expected: 'UnknownField' },
      { name: 'review action transport', tools: [{ ...registrationFor('emerald.review.approve', 'emerald-editor'), allowedTransports: ['http'] as never }], expected: 'UnknownField' },
      { name: 'review action roles', tools: [{ ...registrationFor('emerald.review.approve', 'emerald-editor'), allowedRoles: ['user'] as never }], expected: 'UnknownField' },
      { name: 'review action self approval', tools: [{ ...registrationFor('emerald.review.approve', 'emerald-editor'), selfApprovalDenied: false }], expected: 'UnknownField' },
      { name: 'review action wrong owner', module: 'emerald-refactor', tools: [registrationFor('emerald.review.approve', 'emerald-refactor')], expected: 'SchemaMismatch' },
      { name: 'internal name grammar', tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), internalName: 'bad-name' }], expected: 'InvalidArgument', field: '/tools/0/internalName' },
      { name: 'argSchema reserved origin', tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), argSchema: { origin: { type: 'string' } } as never }], expected: 'SchemaMismatch' },
      { name: 'argSchema bulkAction non-bulk', tools: [{ ...registrationFor('emerald.file.save', 'emerald-editor'), argSchema: { ...schemaFor('emerald.file.save'), bulkAction: { type: 'string', enum: ['approve-all', 'reject-all', 'revise-all'] } } as never }], expected: 'SchemaMismatch' },
      { name: 'argSchema bulkAction enum wrong', tools: [{ ...registrationFor('emerald.review.bulk', 'emerald-editor'), argSchema: { ...schemaFor('emerald.review.bulk'), bulkAction: { type: 'string', required: true, enum: ['approve-all'] } } as never }], expected: 'SchemaMismatch' },
      { name: 'missing field', tools: [{ tool: 'emerald.capabilities', internalName: 'module:emerald-editor.emerald.capabilities' }], expected: 'MissingField' },
      { name: 'extra field', tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), extra: 1 }], expected: 'UnknownField' },
      { name: 'duplicate internal name', tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor') }, { ...registrationFor('emerald.project.list', 'emerald-editor'), internalName: 'module:emerald-editor.emerald.capabilities' }], expected: 'InvalidArgument' },
      { name: 'missing module', module: undefined, tools: [], expected: 'MissingField' },
      { name: 'tools non-array', module: 'emerald-tests', tools: {}, expected: 'InvalidArgument' },
      { name: 'unknown module', module: 'emerald-bogus', tools: [], expected: 'SchemaMismatch' },
      { name: 'extra top-level key', module: 'emerald-tests', tools: [], extraTop: true, expected: 'UnknownField' }
    ]
    for (const c of cases) {
      const fresh = makeEnv()
      let input: any = { module: c.module === undefined ? 'emerald-editor' : c.module, tools: c.tools }
      if (c.name === 'missing module') input = { tools: [] }
      if (c.extraTop) input = { ...input, extraTop: true }
      if (c.name === 'duplicate internal name') {
        // internal name duplicate uses same module/tool pair check; first tool differs tool name so internalName duplicate check fires first
      }
      if (c.name === 'review action wrong owner') input = { module: 'emerald-refactor', tools: c.tools }
      const out = fresh.catalog.declare(input)
      expect(out.ok, c.name).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, c.name).toBe(c.expected)
        if (c.field) expect(out.refusal.field, c.name).toBe(c.field)
      }
      expect(fresh.records.length, c.name).toBe(1)
      expect(fresh.records[0]!.subsystem, c.name).toBe('mcp-contract')
      expect(fresh.records[0]!.detail?.length ?? 0, c.name).toBeLessThanOrEqual(limitValue('MAX_LOG_DETAIL_CHARS'))
      expect(JSON.stringify(fresh.records), c.name).not.toContain('Bearer')
    }
    // Atomic multi-tool declaration: valid + invalid registers nothing.
    const atomic = makeEnv()
    const mixed = atomic.catalog.declare({
      module: 'emerald-tests',
      tools: [
        registrationFor('emerald.tests.run', 'emerald-tests'),
        { ...registrationFor('emerald.tests.latest', 'emerald-tests'), group: 'emerald-tests' }
      ]
    })
    expect(mixed.ok).toBe(false)
    if (!mixed.ok) expect(mixed.refusal.name).toBe('SchemaMismatch')
    const p = atomic.addPrincipal('p', principals.httpAdmin())
    expect(atomic.validate(p, 'emerald.tests.run', sampleArgsFor('emerald.tests.run'), 'mcp').ok).toBe(false)
    // Duplicate within one module is app-namespace-claimed.
    // Repeat declaration refused InvalidArgument.
    const repeat = env.catalog.declare({ module: 'emerald-editor', tools: [] })
    expect(!repeat.ok && repeat.refusal.name).toBe('InvalidArgument')
  })

  it('validates and invokes happy path with frozen gate/context/outcome and pre/post conditions', async () => {
    const env = makeEnv(true)
    const handle = env.addPrincipal('wu', principals.windowUser())
    const gate = env.validate(handle, 'emerald.project.list', {}, 'human', { correlationId: CORR, requestId: REQ })
    expect(gate.ok).toBe(true)
    if (!gate.ok) return
    const g: any = gate.value
    expect(Object.isFrozen(g)).toBe(true)
    expect(Object.isFrozen(g.normalizedArgs)).toBe(true)
    expect(Object.isFrozen(g.principal)).toBe(true)
    expect(Object.isFrozen(g.review)).toBe(true)
    expect(Object.isFrozen(g.review.actingAgent)).toBe(true)
    expect(g.actor).toBe('window-user')
    expect(g.authorship).toBe('User')
    expect(g.roles).toEqual(['user'])
    expect(g.kind).toBe('human')
    expect(g.transport).toBe('window')
    expect(g.sessionId).toBe('session-user')
    expect(g.origin).toBe('human')
    expect(g.correlationId).toBe(CORR)
    expect(g.requestId).toBe(REQ)
    expect(g.review).toMatchObject({
      policyEnabled: false,
      reviewGated: false,
      stageRequired: false,
      actingAgent: { principalId: 'window-user', transport: 'window', tool: 'emerald.project.list', correlationId: CORR }
    })
    expect(g.invocation).toBe(handle)
    expect('changeOrigin' in g).toBe(false)
    expect('principalHandle' in g).toBe(false)
    expect('reviewRequired' in g).toBe(false)
    expect(env.calls.length).toBe(0)

    const inputArgs = {}
    const out = await env.invoke(handle, 'emerald.project.list', inputArgs, 'human', { correlationId: CORR, requestId: REQ })
    expect(out.ok).toBe(true)
    if (out.ok) {
      const o: any = out.value
      expect(o.tool).toBe('emerald.project.list')
      expect(o.mutates).toBe(false)
      expect(o.correlationId).toBe(CORR)
      expect(o.requestId).toBe(REQ)
      expect(o.at).toBe('2026-01-01T00:00:00.000Z')
      expect(Object.isFrozen(o)).toBe(true)
      expect(o.data.tool).toBe('emerald.project.list')
    }
    expect(env.calls.length).toBe(1)
    const call = env.calls[0]!
    expect(Object.isFrozen(call.args)).toBe(true)
    expect(call.ctx.principal).toBe('window-user')
    expect(call.ctx.actor).toBe('window-user')
    expect(call.ctx.authorship).toBe('User')
    expect(call.ctx.invocation).toBe(handle)
    expect(call.ctx.origin).toBe('human')
    expect(call.ctx.review.actingAgent.principalId).toBe('window-user')
    expect(call.ctx.tool).toBe('emerald.project.list')
    expect(call.ctx.at).toBe('2026-01-01T00:00:00.000Z')
    expect('changeOrigin' in call.ctx).toBe(false)
    expect('principalHandle' in call.ctx).toBe(false)
    expect(env.records.length).toBe(0)

    // Post-condition called once; pre-commit failure becomes InternalError; post-commit warning passes through.
    const env2 = makeEnv()
    let pcCalls = 0
    const reg = registrationFor('emerald.tests.run', 'emerald-tests', async (args, ctx) => {
      env2.calls.push({ tool: 'emerald.tests.run', args, ctx })
      return okResult({ warning: 'post-commit-verification', verification: 'mismatch' })
    }, { postCondition: () => { pcCalls += 1; return okResult(undefined) } })
    expect(env2.catalog.declare({ module: 'emerald-tests', tools: [reg] }).ok).toBe(true)
    const hp = env2.addPrincipal('a', principals.httpAgent())
    const out2 = await env2.invoke(hp, 'emerald.tests.run', { documentId: 'doc-1' }, 'mcp')
    expect(out2.ok).toBe(true)
    if (out2.ok) expect(out2.value.data).toMatchObject({ warning: 'post-commit-verification', verification: 'mismatch' })
    expect(pcCalls).toBe(1)
    expect(env2.records.length).toBe(0)

    const env3 = makeEnv()
    const pcReg = registrationFor('emerald.tests.run', 'emerald-tests', async () => okResult({}), { postCondition: () => refuseResult('InvalidArgument', { correlationId: 'x' }, { field: 'x', detail: 'pre-commit failed' }) })
    expect(env3.catalog.declare({ module: 'emerald-tests', tools: [pcReg] }).ok).toBe(true)
    const h3 = env3.addPrincipal('a3', principals.httpAgent())
    const out3 = await env3.invoke(h3, 'emerald.tests.run', { documentId: 'doc-1' }, 'mcp')
    expect(out3.ok).toBe(false)
    if (!out3.ok) expect(out3.refusal.name).toBe('InternalError')
    expect(env3.records.length).toBe(1)
    expect(env3.records[0]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'InternalError', level: 'error' })
  })

  it('gives UI and MCP action paths the same gate and handler for ordinary tools, with action mismatch refusals', async () => {
    const env = makeEnv(true)
    const mcpAdmin = env.addPrincipal('mcp-admin', principals.httpAdmin())
    const winAdmin = env.addPrincipal('win-admin', principals.windowAdmin())
    const args = { documentId: 'doc-1', baseRevision: 1, title: 'a.ts' }
    const mcpOut = await env.invoke(mcpAdmin, 'emerald.file.save', args, 'mcp', { correlationId: CORR })
    expect(mcpOut.ok).toBe(true)
    const uiOut = await env.catalog.invokeAction({ uiAction: 'save-file', args, invocation: winAdmin, origin: 'human', correlationId: CORR })
    expect(uiOut.ok).toBe(true)
    if (mcpOut.ok && uiOut.ok) {
      expect(mcpOut.value.data).toEqual(uiOut.value.data)
      expect(mcpOut.value.mutates).toBe(uiOut.value.mutates)
      expect(mcpOut.value.correlationId).toBe(uiOut.value.correlationId)
    }
    expect(env.calls.length).toBe(2)
    expect(env.calls[0]!.args).toEqual(env.calls[1]!.args)
    expect(env.calls[0]!.ctx.origin).toBe('mcp')
    expect(env.calls[1]!.ctx.origin).toBe('human')
    expect(env.calls[1]!.ctx.uiAction).toBe('save-file')
    expect(env.calls[1]!.ctx.tool).toBe('emerald.file.save')
    // Open project via UI action maps to emerald.project.open.
    const openOut = await env.catalog.invokeAction({ uiAction: 'open-project', args: { name: 'Emerald' }, invocation: winAdmin, origin: 'human' })
    expect(openOut.ok).toBe(true)
    if (openOut.ok) expect(out2data(openOut)).toMatchObject({ tool: 'emerald.project.open' })
    function out2data(o: OutcomeType<any>): any { return o.ok ? o.value.data : null }
    const before = env.calls.length
    const unknown = await env.catalog.invokeAction({ uiAction: 'not-an-action', args: {}, invocation: winAdmin, origin: 'human' } as never)
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.refusal.name).toBe('ToolNotFound')
    const mismatch = await env.invoke(winAdmin, 'emerald.file.save', args, 'human', { uiAction: 'open-file' })
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.refusal.name).toBe('SchemaMismatch')
    expect(env.calls.length).toBe(before)
    expect(resolveUiAction('save-file')).toEqual({ ok: true, value: { action: 'save-file', tool: 'emerald.file.save' } })
    expect(resolveUiAction('review-approve')).toEqual({ ok: true, value: { action: 'review-approve', tool: 'emerald.review.approve' } })
    const unknownAction = resolveUiAction('not-an-action')
    expect(unknownAction.ok).toBe(false)
    if (!unknownAction.ok) expect(unknownAction.refusal.name).toBe('ToolNotFound')
  })

  it('validates trusted origin and review policy metadata, including policy snapshot changes', () => {
    const env = makeEnv(true)
    const httpAdmin = env.addPrincipal('ha', principals.httpAdmin())
    const windowUser = env.addPrincipal('wu', principals.windowUser())
    const stdioAdmin = env.addPrincipal('sa', principals.stdioAdmin())
    const httpAgent = env.addPrincipal('ag', principals.httpAgent())
    const windowAdmin = env.addPrincipal('wa', principals.windowAdmin())

    expect(env.validate(windowUser, 'emerald.project.list', {}, 'human').ok).toBe(true)
    const missingOrigin = env.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: windowUser } as never)
    expect(!missingOrigin.ok && missingOrigin.refusal.name).toBe('MissingField')
    expect(!missingOrigin.ok && missingOrigin.refusal.field).toBe('/origin')
    const wrongType = env.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: windowUser, origin: 1 } as never)
    expect(!wrongType.ok && wrongType.refusal.name).toBe('InvalidArgument')
    const unknownEnum = env.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: windowUser, origin: 'bot' } as never)
    expect(!unknownEnum.ok && unknownEnum.refusal.name).toBe('ValueOutOfRange')
    for (const [handle, tool, origin, shouldOk] of [
      [windowUser, 'emerald.project.list', 'mcp', false],
      [httpAdmin, 'emerald.project.list', 'human', false],
      [httpAdmin, 'emerald.project.list', 'mcp', true],
      [httpAdmin, 'emerald.project.list', 'llm', false],
      [stdioAdmin, 'emerald.project.list', 'mcp', true],
      [stdioAdmin, 'emerald.project.list', 'human', false],
      [httpAgent, 'emerald.project.list', 'human', false],
      [httpAgent, 'emerald.project.list', 'mcp', true],
      [httpAgent, 'emerald.project.list', 'llm', true],
      [env.addPrincipal('sa-agent', principals.stdioAgent()), 'emerald.project.list', 'llm', false],
      [windowUser, 'emerald.project.list', 'llm', false]
    ] as const) {
      const out = env.validate(handle, tool, {}, origin)
      expect(out.ok, `${origin}:${shouldOk}`).toBe(shouldOk)
      if (!out.ok) expect(out.refusal.name).toBe('NotAuthorized')
    }
    for (const key of ['origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired']) {
      const out = env.validate(httpAdmin, 'emerald.project.list', { [key]: 'human' }, 'mcp')
      expect(out.ok).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name).toBe('UnknownField')
        expect(out.refusal.field).toBe(`/${key}`)
      }
    }
    // Review Required metadata.
    const gated = ['emerald.file.save', 'emerald.file.import', 'emerald.refactor.apply', 'emerald.attribution.propose', 'emerald.fact.compile']
    const argsFor = (tool: string) => sampleArgsFor(tool)
    const r1 = env.addPrincipal('r1', principals.httpAgent())
    env.setPrincipal(r1, makeWith({ ...principals.httpAgent(), reviewRequired: true }))
    for (const tool of gated) {
      const gate = env.validate(r1, tool, argsFor(tool), 'mcp')
      expect(gate.ok, tool).toBe(true)
      if (gate.ok) {
        expect(gate.value.review.policyEnabled, tool).toBe(true)
        expect(gate.value.review.reviewGated, tool).toBe(true)
        expect(gate.value.review.stageRequired, tool).toBe(true)
      }
      const humanGate = env.validate(windowUser, tool, argsFor(tool), 'human')
      expect(humanGate.ok, tool).toBe(true)
      if (humanGate.ok) expect(humanGate.value.review.stageRequired, tool).toBe(false)
    }
    const notGated = env.validate(r1, 'emerald.project.list', {}, 'mcp')
    expect(notGated.ok && notGated.value.review.stageRequired).toBe(false)
    const reviewTool = env.validate(windowAdmin, 'emerald.review.approve', { reviewId }, 'human')
    expect(reviewTool.ok && reviewTool.value.review.stageRequired).toBe(false)
    // Snapshot toggle on next call only.
    env.setPrincipal(r1, { ...principals.httpAgent(), reviewRequired: false })
    const off = env.validate(r1, 'emerald.file.save', argsFor('emerald.file.save'), 'mcp')
    expect(off.ok && off.value.review.stageRequired).toBe(false)
    // Tier denial precedes argument inspection.
    const low = env.addPrincipal('low', { ...principals.httpAgent(), aiTier: 'none', reviewRequired: true })
    const tier = env.validate(low, 'emerald.search.semantic', {}, 'mcp')
    expect(!tier.ok && tier.refusal.name).toBe('AiTierDenied')
  })

  it('enforces principal mapping, roles, groups, visibility, and malformed resolver/handle refusals', async () => {
    const env = makeEnv(true)
    const guest = env.addPrincipal('g', principals.httpGuest())
    const guestMut = await env.invoke(guest, 'emerald.file.save', sampleArgsFor('emerald.file.save'), 'mcp')
    expect(!guestMut.ok && guestMut.refusal.name).toBe('NotAuthorized')
    const guestRead = await env.invoke(guest, 'emerald.project.list', {}, 'mcp')
    expect(guestRead.ok).toBe(true)

    const limited = env.addPrincipal('lim', { ...principals.httpUser(), grantedGroups: ['read'] })
    const disabled = await env.invoke(limited, 'emerald.file.save', sampleArgsFor('emerald.file.save'), 'mcp')
    expect(!disabled.ok && disabled.refusal.name).toBe('ToolGroupDisabled')
    const vis = listVisibleTools({ ...principals.httpUser(), grantedGroups: ['read'] }, [...env.catalog.listMcp()])
    expect(vis.ok).toBe(true)
    if (vis.ok) {
      expect(vis.value.some((e) => e.group === 'emerald-edit')).toBe(false)
      expect(vis.value.some((e) => e.tool === 'emerald.project.list')).toBe(true)
    }
    env.setPrincipal(limited, principals.httpUser())
    expect((await env.invoke(limited, 'emerald.file.save', sampleArgsFor('emerald.file.save'), 'mcp')).ok).toBe(true)

    const malformed: [string, any, string][] = [
      ['authorship mismatch', { ...principals.windowUser(), authorship: 'Operator' }, 'NotAuthorized'],
      ['agent roles', { ...makePrincipal({ kind: 'agent', roles: ['admin'], authorship: 'Agent' }) }, 'NotAuthorized'],
      ['unknown group', { ...principals.windowUser(), grantedGroups: ['bogus'] }, 'NotAuthorized'],
      ['missing session', (() => { const p: any = { ...principals.windowAdmin() }; delete p.sessionId; return p })(), 'SessionRequired'],
      ['bad tier', { ...principals.windowUser(), aiTier: 'bogus' }, 'NotAuthorized'],
      ['bad reviewRequired', { ...principals.windowUser(), reviewRequired: 'yes' }, 'NotAuthorized'],
      ['extra token key', { ...principals.windowUser(), token: 'Bearer secret' }, 'NotAuthorized']
    ]
    const beforeCalls = env.calls.length
    for (const [name, principal, expected] of malformed) {
      const h = env.addPrincipal(name, principal)
      const out = await env.invoke(h, 'emerald.project.list', {}, 'human')
      expect(out.ok, name).toBe(false)
      if (!out.ok) expect(out.refusal.name, name).toBe(expected)
    }
    expect(env.calls.length).toBe(beforeCalls)
    // Resolver refusals and unknown/forged handles.
    const unauth = env.addPrincipal('unauth', refuseResult('Unauthenticated', { correlationId: 'resolver' }, { field: 'authorization', detail: 'bad token' }))
    const unauthOut = await env.invoke(unauth, 'emerald.project.list', {}, 'mcp')
    expect(!unauthOut.ok && unauthOut.refusal.name).toBe('Unauthenticated')
    const forged = makeHandle('forged')
    const forgedOut = await env.invoke(forged, 'emerald.project.list', {}, 'mcp')
    expect(!forgedOut.ok && forgedOut.refusal.name).toBe('NotAuthorized')
    const absent = await env.catalog.invoke({ tool: 'emerald.project.list', args: {}, invocation: undefined as never, origin: 'mcp' })
    expect(!absent.ok && absent.refusal.name).toBe('NotAuthorized')
    expect(env.calls.length).toBe(beforeCalls)
    // No token/secret leaked in logs.
    const text = JSON.stringify(env.records)
    expect(text).not.toContain('Bearer secret')
    expect(text).not.toContain('secret')
  })

  it('enforces AI permission tiers before arguments and across operator snapshots', async () => {
    const env = makeEnv(true)
    const tiers = ['none', 'non-generative', 'non-code', 'full'] as const
    const tools = [
      ['emerald.search.semantic', 'non-generative'],
      ['emerald.attribution.query', 'non-generative'],
      ['emerald.attribution.propose', 'non-code'],
      ['emerald.fact.compile', 'non-code']
    ] as const
    const order = ['none', 'non-generative', 'non-code', 'full']
    for (const tier of tiers) {
      const h = env.addPrincipal(`tier-${tier}`, { ...principals.httpAdmin(), aiTier: tier })
      for (const [tool, min] of tools) {
        const out = await env.invoke(h, tool, sampleArgsFor(tool), 'mcp')
        const allowed = order.indexOf(tier) >= order.indexOf(min)
        expect(out.ok, `${tier}:${tool}`).toBe(allowed)
        if (!out.ok) expect(out.refusal.name, `${tier}:${tool}`).toBe('AiTierDenied')
      }
      const nonAi = await env.invoke(h, 'emerald.tests.run', sampleArgsFor('emerald.tests.run'), 'mcp')
      expect(nonAi.ok, `${tier}:tests.run`).toBe(true)
    }
    // Tier denial precedes argument inspection.
    const low = env.addPrincipal('tier-low', { ...principals.httpAdmin(), aiTier: 'none' })
    const before = env.calls.length
    const denied = await env.invoke(low, 'emerald.search.semantic', {}, 'mcp')
    expect(!denied.ok && denied.refusal.name).toBe('AiTierDenied')
    expect(env.calls.length).toBe(before)
    for (const key of ['aiTier', 'minAiTier', 'tier']) {
      const out = await env.invoke(low, 'emerald.tests.run', { ...sampleArgsFor('emerald.tests.run'), [key]: 'full' }, 'mcp')
      expect(!out.ok && out.refusal.name).toBe('UnknownField')
      if (!out.ok) expect(out.refusal.field).toBe(`/${key}`)
    }
    // Change operator tier applies on next call.
    env.setPrincipal(low, { ...principals.httpAdmin(), aiTier: 'non-code' })
    const nowAllowed = await env.invoke(low, 'emerald.fact.compile', sampleArgsFor('emerald.fact.compile'), 'mcp')
    expect(nowAllowed.ok).toBe(true)
  })

  it('rejects authority/reserved fields, malformed args, bounds, and invalid ids/request ids without handler calls', async () => {
    const env = makeEnv(true)
    const h = env.addPrincipal('u', principals.windowUser())
    const reserved = ['origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired', 'authority', 'roles', 'role', 'caller', 'principal', 'groups', 'grantedGroups', 'actor', 'authorship', 'correlationId', 'requestId', 'token', 'cookie', 'session', 'sessionId', 'capability', 'aiTier', 'minAiTier', 'tier', 'action', 'bulkAction', 'comment', 'reviewId', 'filter']
    const before = env.calls.length
    for (const key of reserved) {
      const out = await env.invoke(h, 'emerald.project.list', { [key]: 'Bearer secret-marker' }, 'human')
      expect(out.ok, key).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, key).toBe('UnknownField')
        expect(out.refusal.field, key).toBe(`/${key}`)
      }
    }
    expect(JSON.stringify(env.records)).not.toContain('secret-marker')
    expect(env.calls.length).toBe(before)

    const cases: { tool: string; args: unknown; origin?: 'human' | 'mcp'; extra?: Record<string, unknown>; expected: string; field?: string }[] = [
      { tool: 'emerald.file.save', args: { baseRevision: 1 }, origin: 'mcp', expected: 'MissingField' },
      { tool: 'emerald.file.save', args: { documentId: 'd', baseRevision: '1' }, origin: 'mcp', expected: 'InvalidArgument', field: '/baseRevision' },
      { tool: 'emerald.file.save', args: { documentId: 'd', baseRevision: -1 }, origin: 'mcp', expected: 'ValueOutOfRange', field: '/baseRevision' },
      { tool: 'emerald.symbol.find', args: { name: 'x', options: { extra: true } }, origin: 'mcp', expected: 'UnknownField', field: '/options/extra' },
      { tool: 'emerald.symbol.find', args: { name: 'x', options: { limit: 0 } }, origin: 'mcp', expected: 'ValueOutOfRange', field: '/options/limit' },
      { tool: 'emerald.symbol.find', args: { name: 'x', options: 'bad' }, origin: 'mcp', expected: 'InvalidArgument', field: '/options' },
      { tool: 'emerald.project.list', args: [], origin: 'human', expected: 'InvalidArgument' }
    ]
    for (const c of cases) {
      const out = await env.invoke(h, c.tool, c.args, c.origin ?? 'mcp', c.extra)
      expect(out.ok, c.tool).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, c.tool).toBe(c.expected)
        if (c.field) expect(out.refusal.field, c.tool).toBe(c.field)
      }
    }
    expect(env.calls.length).toBe(before)

    // Byte boundary using tests.run/documentId.
    const prefix = '{"documentId":"'
    const suffix = '"}'
    const fillLen = limitValue('MAX_TOOL_ARG_BYTES') - prefix.length - suffix.length
    const exactArgs = { documentId: 'x'.repeat(fillLen) }
    expect(Buffer.byteLength(canonicalJsonString(exactArgs), 'utf8')).toBe(limitValue('MAX_TOOL_ARG_BYTES'))
    const exactGate = env.validate(h, 'emerald.tests.run', exactArgs, 'human')
    expect(exactGate.ok).toBe(true)
    const plusArgs = { documentId: 'x'.repeat(fillLen + 1) }
    const over = await env.invoke(h, 'emerald.tests.run', plusArgs, 'human')
    expect(!over.ok && over.refusal.name).toBe('OversizeInput')
    if (!over.ok) expect(over.refusal.detail).toContain('MAX_TOOL_ARG_BYTES')
    expect(env.records[env.records.length - 1]?.detail?.length ?? 0).toBeLessThanOrEqual(limitValue('MAX_LOG_DETAIL_CHARS'))

    // Depth boundary.
    const nestedEnv = makeEnv()
    function nestedValue(levels: number): unknown { return levels <= 1 ? 'x' : { n: nestedValue(levels - 1) } }
    function nestedSchema(levels: number): any { return levels <= 1 ? { type: 'string' } : { type: 'object', fields: { n: nestedSchema(levels - 1) } } }
    const reg = registrationFor('emerald.tests.run', 'emerald-tests', async () => okResult({}), { argSchema: { n: nestedSchema(63) } })
    expect(nestedEnv.catalog.declare({ module: 'emerald-tests', tools: [reg] }).ok).toBe(true)
    const hn = nestedEnv.addPrincipal('hn', principals.windowUser())
    expect(() => parseJsonStrict(canonicalJsonString({ n: nestedValue(63) }), { maxDepth: limitValue('MAX_BLOCK_DEPTH') })).not.toThrow()
    expect(nestedEnv.validate(hn, 'emerald.tests.run', { n: nestedValue(63) }, 'human').ok).toBe(true)
    const tooDeep = await nestedEnv.invoke(hn, 'emerald.tests.run', { n: nestedValue(64) }, 'human')
    expect(!tooDeep.ok && tooDeep.refusal.name).toBe('OversizeInput')
    if (!tooDeep.ok) expect(tooDeep.refusal.detail).toContain('MAX_BLOCK_DEPTH')

    // Correlation/request id validation and minting.
    const envIds = makeEnv(true)
    const hid = envIds.addPrincipal('u2', principals.windowAdmin())
    const minted = await envIds.invoke(hid, 'emerald.project.list', {}, 'human')
    expect(minted.ok).toBe(true)
    if (minted.ok) {
      expect(minted.value.correlationId).toBe('corr-fixed-0001')
      expect(minted.value.requestId).toBeUndefined()
    }
    const supplied = await envIds.invoke(hid, 'emerald.project.list', {}, 'human', { correlationId: CORR, requestId: REQ })
    expect(supplied.ok).toBe(true)
    if (supplied.ok) {
      expect(supplied.value.correlationId).toBe(CORR)
      expect(supplied.value.requestId).toBe(REQ)
    }
    for (const bad of ['short', 'bad id here', 'x'.repeat(limitValue('MAX_CORRELATION_ID_CHARS') + 1)]) {
      const out = await envIds.invoke(hid, 'emerald.project.list', {}, 'human', { correlationId: bad })
      expect(!out.ok && out.refusal.name).toBe('InvalidArgument')
      if (!out.ok) {
        expect(out.refusal.field).toBe('/correlationId')
        expect(out.refusal.correlationId).toMatch(/^corr-fixed-/)
      }
    }
    const badReq = await envIds.invoke(hid, 'emerald.project.list', {}, 'human', { requestId: 'bad id' })
    expect(!badReq.ok && badReq.refusal.name).toBe('InvalidArgument')
    if (!badReq.ok) expect(badReq.refusal.field).toBe('/requestId')
  })

  it('propagates handler refusals without duplicate logging, contains throws/rejections, and sanitizes unknown tools', async () => {
    const env = makeEnv()
    const handler: any = async (args: any, ctx: any) => {
      env.records.push({
        level: 'warn', subsystem: 'editor-ui', event: 'handler', operation: 'handler', refusal: 'ReadOnlyProject',
        correlationId: ctx.correlationId, at: '2026-01-01T00:00:00.000Z', detail: 'handler owned refusal'
      } as LogRecord)
      return refuseResult('ReadOnlyProject', { correlationId: ctx.correlationId }, { subject: 'doc-1', detail: 'read only' })
    }
    expect(env.catalog.declare({ module: 'emerald-editor', tools: [registrationFor('emerald.project.open', 'emerald-editor', handler)] }).ok).toBe(true)
    const h = env.addPrincipal('h', principals.httpAdmin())
    const out = await env.invoke(h, 'emerald.project.open', { name: 'Emerald' }, 'mcp', { correlationId: CORR })
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.refusal.name).toBe('ReadOnlyProject')
      expect(out.refusal.correlationId).toBe(CORR)
    }
    expect(env.records.length).toBe(1)
    expect(env.records[0]!.subsystem).toBe('editor-ui')

    const envThrow = makeEnv()
    expect(envThrow.catalog.declare({
      module: 'emerald-editor',
      tools: [registrationFor('emerald.project.open', 'emerald-editor', (() => { throw new Error('boom Bearer secret-stack') }) as never)]
    }).ok).toBe(true)
    const ht = envThrow.addPrincipal('ht', principals.httpAdmin())
    const thrown = await envThrow.invoke(ht, 'emerald.project.open', { name: 'Emerald' }, 'mcp')
    expect(!thrown.ok && thrown.refusal.name).toBe('InternalError')
    expect(envThrow.records.length).toBe(1)
    expect(envThrow.records[0]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'InternalError', level: 'error' })
    expect(envThrow.records[0]!.detail).not.toContain('secret-stack')
    expect(envThrow.records[0]!.detail).not.toContain('boom')

    const envReject = makeEnv()
    expect(envReject.catalog.declare({
      module: 'emerald-editor',
      tools: [registrationFor('emerald.project.open', 'emerald-editor', (() => Promise.reject(new Error('async Bearer secret-reject'))) as never)]
    }).ok).toBe(true)
    const hr = envReject.addPrincipal('hr', principals.httpAdmin())
    const rejected = await envReject.invoke(hr, 'emerald.project.open', { name: 'Emerald' }, 'mcp')
    expect(!rejected.ok && rejected.refusal.name).toBe('InternalError')
    expect(envReject.records.length).toBe(1)
    expect(envReject.records[0]!.detail).not.toContain('secret-reject')

    // Unknown and malformed tool names.
    const envTool = makeEnv(true)
    const hTool = envTool.addPrincipal('tool', principals.windowUser())
    for (const name of ['emerald.nope', 'wrong.tool', 'module:emerald-editor.x', '', 'x'.repeat(200)]) {
      const o = await envTool.invoke(hTool, name, {}, 'human')
      expect(o.ok, name).toBe(false)
      if (!o.ok) {
        expect(o.refusal.name, name).toBe('ToolNotFound')
        expect(o.refusal.field, name).toBe('tool')
      }
    }
    expect(envTool.records.every((r) => r.refusal === 'ToolNotFound' && r.level === 'info')).toBe(true)
    expect(envTool.records.some((r) => r.event === 'invalid-tool-name' && r.operation === 'invalid-tool-name')).toBe(true)
    expect(JSON.stringify(envTool.records)).not.toContain('module:emerald-editor.x')
  })

  it('contains log sink failures, injects faults, and detects catalog entry metadata drift', async () => {
    const records: LogRecord[] = []
    const env = makeEnv(true)
    const h = env.addPrincipal('h', principals.windowUser())
    env.fault.predicate = (point) => point === 'auth.principal'
    const faultAuth = await env.invoke(h, 'emerald.project.list', {}, 'human')
    expect(!faultAuth.ok && faultAuth.refusal.name).toBe('NotAuthorized')
    env.fault.predicate = (point) => point === 'mcp.toolCall'
    const faultCall = await env.invoke(h, 'emerald.project.list', {}, 'human')
    expect(!faultCall.ok && faultCall.refusal.name).toBe('InternalError')
    expect(env.calls.length).toBe(0)

    // Throwing sink is contained.
    const badCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: { write: () => { throw new Error('sink exploded Bearer secret-sink') } },
      principalResolver: { resolve: () => okResult(principals.windowUser()) },
      catalog: env.catalog.listMcp()
    })
    const badOut = await badCatalog.invoke({ tool: 'emerald.project.list', args: { origin: 'human' }, invocation: makeHandle('x'), origin: 'human' })
    expect(!badOut.ok && badOut.refusal.name).toBe('SchemaMismatch')
    void records

    // Drift fixture provided through constructor catalog: wrong reviewGated metadata rejected at invocation.
    const row = TOOL_BY_NAME.get('emerald.project.list')!
    const drifted: any = {
      tool: 'emerald.project.list', internalName: 'module:emerald-editor.emerald.project.list', module: 'emerald-editor',
      group: row.group, mutates: row.mutates, uiAction: row.uiAction, minAiTier: row.minAiTier,
      reviewGated: true, mcpExposed: true, allowedTransports: ['stdio', 'http', 'window'], allowedRoles: ['guest', 'user', 'admin'],
      selfApprovalDenied: false, argSchema: {}, handler: async () => okResult({})
    }
    const driftEnv = makeEnv({ catalog: [drifted] })
    const dh = driftEnv.addPrincipal('dh', principals.httpAdmin())
    const driftOut = await driftEnv.invoke(dh, 'emerald.project.list', {}, 'mcp')
    expect(!driftOut.ok && driftOut.refusal.name).toBe('SchemaMismatch')
    expect(driftEnv.records[0]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'SchemaMismatch', level: 'error' })
    // Canonical metadata checks and provider ports.
    const layout = validateCanonicalLayout({ correlationId: 'x' })
    expect(layout.ok).toBe(true)
    if (layout.ok) expect(validateCanonicalCatalog({ correlationId: 'x' }, layout.value).ok).toBe(true)
    for (const row2 of TOOL_CATALOG) expect(row2.reviewGated).toBe(GATED_TOOLS.includes(row2.name))
    expect(JSON.stringify(CONTRACTS.providerPorts)).not.toContain('ReviewStorePort')
    expect((REVIEW_POLICY as any).pendingStore.queueFullRefusal).toBe('OversizeInput')
    expect((REVIEW_POLICY as any).pendingStore.expiryLifecycle.lateActionRefusal).toBe('ConflictError')
    expect((REVIEW_POLICY as any).queuePane.bulkScope.orderingKey).toBe('projectId asc, reviewId asc')
    expect((REVIEW_POLICY as any).events).toContain('emerald.review.stageRequest')
    expect((REVIEW_POLICY as any).events).toContain('emerald.review.stageReply')
    expect((CONTRACTS as any).toolCatalog.every((r: any) => typeof r.reviewGated === 'boolean')).toBe(true)
    expect(validateEntryAgainstCanonical(drifted, { correlationId: 'x' }).ok).toBe(false)
    expect(listMcpTools(env.catalog.listMcp()).every((e) => !e.tool.startsWith('emerald.review.'))).toBe(true)
    void TOOL_GROUPS
  })
})

function makeWith(p: any): any {
  const copy = { ...p }
  if (copy.grantedGroups) copy.grantedGroups = [...copy.grantedGroups]
  if (copy.roles) copy.roles = [...copy.roles]
  return copy
}

void MODULE_OWNERSHIP
