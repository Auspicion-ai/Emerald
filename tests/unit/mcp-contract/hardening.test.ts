import { describe, expect, it } from 'vitest'
import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse } from '../../../src/shared/emerald/result.js'
import {
  buildReviewAgentFeedback,
  expirePendingReview,
  validatePendingReview,
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewFilter,
  validateReviewStageReply,
  validateReviewStageRequest,
  validateReviewStageResult
} from '../../../src/shared/emerald/review.js'
import { ToolCatalog, validateReviewPolicyCandidate } from '../../../src/mcp/index.js'
import { REVIEW_POLICY } from '../../../src/shared/emerald/canonical.js'
import { validateReviewPolicy } from '../../../src/shared/emerald/review.js'
import { makeEnv, principals, makePrincipal, makeHandle, registrationFor, schemaFor, sampleArgsFor, CORR } from './helpers.js'

const corrRegex = new RegExp(CONTRACTS.ids.correlation)
const reviewId = 'rev-0123456789abcdef'
const reviewId2 = 'rev-fedcba9876543210'

describe('mcp-contract hardening', () => {
  it('redacts attacker-controlled key names in refusal and log field pointers', async () => {
    const env = makeEnv(true)
    const h = env.addPrincipal('h', principals.windowUser())
    const secrets = ['token=abc123', 'cookie=session-secret', '/home/secret/path', 'Authorization: Bearer secret-value', 'Bearer raw-token']
    for (const key of secrets) {
      const out = await env.invoke(h, 'emerald.project.list', { [key]: 'x' }, 'human')
      expect(out.ok, key).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, key).toBe('UnknownField')
        expect(out.refusal.field, key).toBe('/<redacted-key>')
        expect(JSON.stringify(out.refusal), key).not.toContain('secret')
        expect(JSON.stringify(out.refusal), key).not.toContain('abc123')
      }
    }
    expect(env.records.length).toBe(secrets.length)
    for (const rec of env.records) {
      expect(rec.field).toBe('/<redacted-key>')
      expect(rec.subject).toBe('emerald.project.list')
      expect(JSON.stringify(rec)).not.toContain('secret')
    }
    // Envelope unknown key.
    const env2 = makeEnv(true)
    const h2 = env2.addPrincipal('h2', principals.windowUser())
    const envOut = env2.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: h2, origin: 'human', 'token=abc' : 1 } as never)
    expect(!envOut.ok && envOut.refusal.field).toBe('/<redacted-key>')
    // Nested unknown key.
    const nested = await env2.invoke(h2, 'emerald.symbol.find', { name: 'x', options: { 'token=abc': 1 } } as never, 'human')
    expect(!nested.ok && nested.refusal.name).toBe('UnknownField')
    if (!nested.ok) {
      expect(nested.refusal.field).toBe('/options/<redacted-key>')
      expect(JSON.stringify(nested.refusal)).not.toContain('abc')
    }
    // Review unknown key.
    const wa = env2.addPrincipal('wa', principals.windowAdmin())
    const rev = await env2.invoke(wa, 'emerald.review.approve', { reviewId, 'cookie=abc': 1 } as never, 'human')
    expect(!rev.ok && rev.refusal.name).toBe('UnknownField')
    if (!rev.ok) {
      expect(rev.refusal.field).toBe('/<redacted-key>')
      expect(JSON.stringify(rev.refusal)).not.toContain('abc')
    }
    // Declaration unknown registration key.
    const declEnv = makeEnv()
    const declOut = declEnv.catalog.declare({
      module: 'emerald-editor',
      tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), 'token=abc': 1 } as never]
    })
    expect(!declOut.ok && declOut.refusal.name).toBe('UnknownField')
    if (!declOut.ok) {
      expect(declOut.refusal.field).toBe('/tools/0/<redacted-key>')
      expect(JSON.stringify(declOut.refusal)).not.toContain('abc')
      expect(JSON.stringify(declEnv.records)).not.toContain('abc')
    }
  })

  it('always includes bounded subjects and valid canonical correlation ids on gate/declaration/UI refusals', async () => {
    const env = makeEnv()
    const badDecl = env.catalog.declare({ module: 123, tools: [] } as never)
    expect(badDecl.ok).toBe(false)
    expect(env.records.length).toBe(1)
    expect(env.records[0]!.correlationId).toMatch(corrRegex)
    expect(env.records[0]!.subject).toBeTruthy()
    const env2 = makeEnv(true)
    const wa = env2.addPrincipal('wa', principals.windowAdmin())
    const ha = env2.addPrincipal('ha', principals.httpAdmin())
    const cases = [
      () => env2.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: wa, origin: 'human', extra: 1 } as never),
      () => env2.catalog.validate({ tool: 'emerald.project.list', args: [], invocation: wa, origin: 'human' } as never),
      () => env2.catalog.validate({ tool: 'emerald.project.list', invocation: wa, origin: 'human' } as never),
      () => env2.validate(ha, 'emerald.review.approve', { reviewId }, 'mcp'),
      () => env2.validate(wa, 'emerald.review.approve', { reviewId }, 'mcp'),
      () => env2.validate(env2.addPrincipal('wu2', principals.windowUser()), 'emerald.review.approve', { reviewId }, 'human'),
      () => env2.validate(env2.addPrincipal('nog', { ...principals.windowAdmin(), grantedGroups: ['read'] }), 'emerald.review.approve', { reviewId }, 'human'),
      () => env2.validate(wa, 'emerald.review.approve', { reviewId, comment: 'x'.repeat(1001) }, 'human')
    ]
    for (const run of cases) {
      const out = run()
      expect(out.ok).toBe(false)
      if (!out.ok) {
        expect(out.refusal.subject, out.refusal.name).toBeTruthy()
        expect(out.refusal.correlationId).toMatch(corrRegex)
      }
    }
    for (const rec of env2.records) {
      expect(rec.subject, rec.refusal).toBeTruthy()
      expect(rec.correlationId).toMatch(corrRegex)
    }
    const ui = await env2.catalog.invokeAction({ uiAction: 'not-an-action', args: {}, invocation: wa, origin: 'human', requestId: 'req-fixture-0001' } as never)
    expect(ui.ok).toBe(false)
    if (!ui.ok) expect(ui.refusal.correlationId).toMatch(corrRegex)
    expect(env2.records[env2.records.length - 1]!.requestId).toBe('req-fixture-0001')
    // Resolver failure preserves requestId in log.
    const throwingCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: env2.sink,
      principalResolver: { resolve: () => { throw new Error('resolver boom') } }
    })
    const resolved = await throwingCatalog.invoke({ tool: 'emerald.project.list', args: {}, invocation: makeHandle('x'), origin: 'mcp', requestId: 'req-fixture-0002', correlationId: CORR })
    expect(!resolved.ok && resolved.refusal.name).toBe('InternalError')
    expect(env2.records[env2.records.length - 1]!.requestId).toBe('req-fixture-0002')
    expect(env2.records[env2.records.length - 1]!.correlationId).toBe(CORR)
  })

  it('validates, freezes, and fails closed on constructor-supplied catalog drift', async () => {
    const env = makeEnv()
    const declared = env.declareAll() as any[]
    const entries = declared.flatMap((d) => d.ok ? d.value.entries : [])
    const projectList = entries.find((e: any) => e.tool === 'emerald.project.list')
    const capabilityRow = entries.find((e: any) => e.tool === 'emerald.capabilities')
    const catalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: env.sink,
      principalResolver: { resolve: () => ok(principals.httpAdmin()) },
      catalog: [projectList, capabilityRow]
    })
    const mcp = catalog.listMcp()
    expect(mcp.map((e) => e.tool).sort()).toEqual(['emerald.capabilities', 'emerald.project.list'])
    expect(mcp.every((e) => Object.isFrozen(e))).toBe(true)
    const out = await catalog.invoke({ tool: 'emerald.project.list', args: {}, invocation: makeHandle('x'), origin: 'mcp' })
    expect(out.ok).toBe(true)
    // Drift in a second entry: constructor catalog fails closed for all calls and exposes no entries.
    const badEntry = { ...projectList, group: 'emerald-edit', mutates: true }
    const driftEnv = makeEnv()
    const driftCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: driftEnv.sink,
      principalResolver: { resolve: () => ok(principals.httpAdmin()) },
      catalog: [capabilityRow as any, badEntry as any]
    })
    expect(driftCatalog.listMcp()).toEqual([])
    const driftResult = await driftCatalog.invoke({ tool: 'emerald.project.list', args: {}, invocation: makeHandle('x'), origin: 'mcp', requestId: 'req-fixture-0001' })
    expect(!driftResult.ok && driftResult.refusal.name).toBe('SchemaMismatch')
    expect(driftEnv.records[0]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'SchemaMismatch', level: 'error' })
    expect(driftEnv.records[0]!.requestId).toBe('req-fixture-0001')
    const driftDecl = driftCatalog.declare({ module: 'emerald-tests', tools: [] })
    expect(!driftDecl.ok && driftDecl.refusal.name).toBe('SchemaMismatch')
    const driftVisible = driftCatalog.listVisible(makeHandle('x'))
    expect(!driftVisible.ok && driftVisible.refusal.name).toBe('SchemaMismatch')
  })

  it('rejects malformed argSchema declarations (bounds, regex, enum, union, review schema)', () => {
    const cases: { name: string; tool?: string; module?: any; schema: any }[] = [
      { name: 'NaN min', schema: { x: { type: 'number', min: NaN } } },
      { name: 'noninteger min', schema: { x: { type: 'number', min: 1.5 } } },
      { name: 'inverted bounds', schema: { x: { type: 'number', min: 5, max: 1 } } },
      { name: 'stateful regex', schema: { x: { type: 'string', pattern: /a/g } } },
      { name: 'sticky regex', schema: { x: { type: 'string', pattern: /a/y } } },
      { name: 'empty enum', schema: { x: { type: 'string', enum: [] } } },
      { name: 'duplicate enum', schema: { x: { type: 'string', enum: ['a', 'a'] } } },
      { name: 'union missing discriminator', schema: { x: { type: 'union', discriminator: 'kind', variants: { a: { value: { type: 'string' } } } } } },
      { name: 'union reserved discriminator', schema: { x: { type: 'union', discriminator: 'origin', variants: { a: { origin: { type: 'string' } } } } } },
      { name: 'schema bad key', schema: { 'token=abc': { type: 'string' } } },
      { name: 'review extra schema key', tool: 'emerald.review.approve', module: 'emerald-editor', schema: { reviewId: { type: 'string' }, evil: { type: 'string' } } },
      { name: 'review wrong reviewId type', tool: 'emerald.review.approve', module: 'emerald-editor', schema: { reviewId: { type: 'number' } } },
      { name: 'review wrong comment type', tool: 'emerald.review.approve', module: 'emerald-editor', schema: { reviewId: { type: 'string' }, comment: { type: 'number' } } },
      { name: 'bulk wrong expectedCount', tool: 'emerald.review.bulk', module: 'emerald-editor', schema: { bulkAction: { type: 'string', enum: ['approve-all', 'reject-all', 'revise-all'] }, filter: { type: 'object', fields: {} }, reviewIdSnapshot: { type: 'array', items: { type: 'string' } }, expectedCount: { type: 'string' } } },
      { name: 'bulk wrong snapshot items', tool: 'emerald.review.bulk', module: 'emerald-editor', schema: { bulkAction: { type: 'string', enum: ['approve-all', 'reject-all', 'revise-all'] }, filter: { type: 'object', fields: {} }, reviewIdSnapshot: { type: 'array', items: { type: 'number' } }, expectedCount: { type: 'number' } } },
      { name: 'nested review key', tool: 'emerald.review.approve', module: 'emerald-editor', schema: { reviewId: { type: 'string' }, nested: { type: 'object', fields: { comment: { type: 'string' } } } } }
    ]
    for (const c of cases) {
      const env = makeEnv()
      const tool = c.tool ?? 'emerald.capabilities'
      const module = c.module ?? 'emerald-editor'
      const reg = { ...registrationFor(tool, module), argSchema: c.schema }
      const out = env.catalog.declare({ module, tools: [reg] } as never)
      expect(out.ok, c.name).toBe(false)
      if (!out.ok) expect(out.refusal.name, c.name).toBe('SchemaMismatch')
      expect(env.calls.length, c.name).toBe(0)
    }
  })

  it('requires trusted LLM lineage for origin llm through the resolver seam', async () => {
    const env = makeEnv(true)
    const winHandle = makeHandle('win-lineage')
    const agentHandle = makeHandle('agent-lineage')
    const winPrincipal = makePrincipal({ ...principals.windowAdmin(), reviewRequired: true })
    const agentPrincipal = makePrincipal({ ...principals.httpAgent(), reviewRequired: true })
    const lineage = new Map<unknown, boolean>([[winHandle, true], [agentHandle, false]])
    const catalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: env.sink,
      principalResolver: {
        resolve(handle) {
          if (handle === winHandle) return ok(winPrincipal)
          if (handle === agentHandle) return ok(agentPrincipal)
          return refuse('NotAuthorized', { correlationId: 'resolver' }, { field: 'invocation' })
        },
        trustedLlmLineage(handle) {
          return lineage.get(handle) ?? false
        }
      },
      catalog: env.catalog.listMcp() as any
    })
    // env.catalog.listMcp returns summaries without handler/argSchema, so use constructor drift? Skip catalog; build a fresh environment.
    expect(catalog.listMcp()).toEqual([])
    const env2 = makeEnv()
    const entries = (env2.declareAll() as any[]).flatMap((d) => d.ok ? d.value.entries : [])
    const catalog2 = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: env2.sink,
      principalResolver: {
        resolve(handle) {
          if (handle === winHandle) return ok(winPrincipal)
          if (handle === agentHandle) return ok(agentPrincipal)
          return refuse('NotAuthorized', { correlationId: 'resolver' }, { field: 'invocation' })
        },
        trustedLlmLineage(handle) {
          return lineage.get(handle) ?? false
        }
      },
      catalog: entries as any
    })
    const trustedWindow = catalog2.validate({ tool: 'emerald.file.save', args: sampleArgsFor('emerald.file.save'), invocation: winHandle, origin: 'llm' })
    expect(trustedWindow.ok).toBe(true)
    if (trustedWindow.ok) {
      expect(trustedWindow.value.origin).toBe('llm')
      expect(trustedWindow.value.review.stageRequired).toBe(true)
    }
    const untrustedAgent = catalog2.validate({ tool: 'emerald.project.list', args: {}, invocation: agentHandle, origin: 'llm' })
    expect(!untrustedAgent.ok && untrustedAgent.refusal.name).toBe('NotAuthorized')
    const httpAdmin = makeEnv()
    // HTTP human admin cannot claim llm without lineage.
    const env3 = makeEnv(true)
    const ha = env3.addPrincipal('ha', principals.httpAdmin())
    const humanLlm = await env3.invoke(ha, 'emerald.project.list', {}, 'llm')
    expect(!humanLlm.ok && humanLlm.refusal.name).toBe('NotAuthorized')
    const winHuman = env3.addPrincipal('wh', principals.windowAdmin())
    const windowLlm = await env3.invoke(winHuman, 'emerald.project.list', {}, 'llm')
    expect(!windowLlm.ok && windowLlm.refusal.name).toBe('NotAuthorized')
    void httpAdmin
  })

  it('omits empty comments, contains malformed handler outcomes/fault predicate failures, and scopes faults to invoke', async () => {
    const env = makeEnv()
    const approveHandler = async (args: any, ctx: any) => {
      env.calls.push({ tool: 'emerald.review.approve', args, ctx })
      return ok({ review: 'approved' })
    }
    env.declareAll({ handlers: { 'emerald.review.approve': approveHandler as any } })
    const wa = env.addPrincipal('wa', principals.windowAdmin())
    const empty = await env.invoke(wa, 'emerald.review.approve', { reviewId, comment: '' }, 'human')
    expect(empty.ok).toBe(true)
    expect('comment' in env.calls[env.calls.length - 1]!.args).toBe(false)
    // Reserved keys on review/bulk tools.
    for (const key of ['origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired', 'authority', 'roles', 'action']) {
      const out = await env.invoke(wa, 'emerald.review.bulk', { bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: [reviewId], expectedCount: 1, [key]: 'x' }, 'human')
      expect(!out.ok && out.refusal.name, key).toBe('UnknownField')
    }
    for (const key of ['reviewIdSnapshot', 'expectedCount', 'filter']) {
      const out = await env.invoke(wa, 'emerald.project.list', { [key]: 'x' }, 'human')
      expect(!out.ok && out.refusal.name, key).toBe('UnknownField')
      if (!out.ok) expect(out.refusal.field, key).toBe(`/${key}`)
    }
    // Malformed handler outcomes become InternalError.
    const badEnv = makeEnv()
    const h = badEnv.addPrincipal('h', principals.httpAdmin())
    badEnv.catalog.declare({ module: 'emerald-editor', tools: [registrationFor('emerald.project.open', 'emerald-editor', (async () => null) as never)] })
    const nullOut = await badEnv.invoke(h, 'emerald.project.open', { name: 'x' }, 'mcp')
    expect(!nullOut.ok && nullOut.refusal.name).toBe('InternalError')
    const badEnv2 = makeEnv()
    const h2 = badEnv2.addPrincipal('h2', principals.httpAdmin())
    badEnv2.catalog.declare({ module: 'emerald-editor', tools: [registrationFor('emerald.project.open', 'emerald-editor', (async () => ({ ok: false, refusal: { name: 'ConflictError' } })) as never)] })
    const malformedRefusal = await badEnv2.invoke(h2, 'emerald.project.open', { name: 'x' }, 'mcp')
    expect(!malformedRefusal.ok && malformedRefusal.refusal.name).toBe('InternalError')
    const badEnv3 = makeEnv()
    const h3 = badEnv3.addPrincipal('h3', principals.httpAdmin())
    badEnv3.catalog.declare({ module: 'emerald-editor', tools: [registrationFor('emerald.project.open', 'emerald-editor', async () => ok({}), { postCondition: (() => { throw new Error('pc boom') }) as never })] })
    const pcThrow = await badEnv3.invoke(h3, 'emerald.project.open', { name: 'x' }, 'mcp')
    expect(!pcThrow.ok && pcThrow.refusal.name).toBe('InternalError')
    // Fault seam only on invoke; throwing predicate fails closed.
    const faultEnv = makeEnv(true)
    const hf = faultEnv.addPrincipal('hf', principals.windowUser())
    faultEnv.fault.predicate = () => { throw new Error('fault predicate exploded') }
    const validateOut = faultEnv.validate(hf, 'emerald.project.list', {}, 'human')
    expect(validateOut.ok).toBe(true)
    const invokeOut = await faultEnv.invoke(hf, 'emerald.project.list', {}, 'human')
    expect(!invokeOut.ok)
    if (!invokeOut.ok) expect(invokeOut.refusal.name).toBe('NotAuthorized')
    const invokeActionOut = await faultEnv.catalog.invokeAction({ uiAction: 'list-projects', args: {}, invocation: hf, origin: 'human' })
    expect(invokeActionOut.ok).toBe(true)
  })

  it('covers D-22-like revoked/expired resolver handles, invokeAction forged handles, and review lifecycle helpers', async () => {
    const env = makeEnv(true)
    const revoked = env.addPrincipal('revoked', refuse('Unauthenticated', { correlationId: 'resolver' }, { field: 'authorization', detail: 'revoked capability' }))
    const expiredSession = env.addPrincipal('expired', refuse('SessionRequired', { correlationId: 'resolver' }, { field: 'sessionId', detail: 'expired session' }))
    const forgedHandle = makeHandle('forged-action')
    const before = env.calls.length
    expect((await env.invoke(revoked, 'emerald.project.list', {}, 'mcp')).ok).toBe(false)
    const expOut = await env.invoke(expiredSession, 'emerald.project.list', {}, 'human')
    expect(!expOut.ok && expOut.refusal.name).toBe('SessionRequired')
    const forged = await env.catalog.invokeAction({ uiAction: 'open-project', args: { name: 'x' }, invocation: forgedHandle, origin: 'human' })
    expect(!forged.ok && forged.refusal.name).toBe('NotAuthorized')
    const absentAction = await env.catalog.invokeAction({ uiAction: 'open-project', args: { name: 'x' }, invocation: undefined as never, origin: 'human' })
    expect(!absentAction.ok && absentAction.refusal.name).toBe('NotAuthorized')
    expect(env.calls.length).toBe(before)

    const pending = {
      reviewId, projectId: 'prj-abc', origin: 'mcp' as const,
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
      target: [{
        documentId: 'doc-1', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing' as const
      }],
      candidateChange: { path: 'src/a.ts' }, createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:10:00Z', status: 'pending' as const
    }
    expect(validatePendingReview(pending, { correlationId: CORR }).ok).toBe(true)
    const stale = expirePendingReview(pending, { correlationId: CORR })
    expect(stale.ok).toBe(true)
    if (stale.ok) {
      expect(stale.value.status).toBe('stale')
      expect(stale.value.candidateChange).toBeNull()
      const late = expirePendingReview(stale.value, { correlationId: CORR })
      expect(late.ok).toBe(false)
      if (!late.ok) expect(late.refusal.name).toBe('ConflictError')
    }
    const filter = validateReviewFilter({ status: 'pending' }, { correlationId: CORR })
    expect(filter.ok).toBe(true)
    const snapshot = validateReviewBulkSnapshot({ filter: { status: 'pending' }, reviewIdSnapshot: [reviewId, reviewId2], expectedCount: 2 }, { correlationId: CORR })
    expect(snapshot.ok).toBe(true)
    expect(validateReviewComment('', { correlationId: CORR })).toEqual({ ok: true, value: undefined })
    const stageReq = validateReviewStageRequest({
      projectId: 'prj-abc', origin: 'mcp', actingAgent: pending.actingAgent, target: pending.target, candidateChange: pending.candidateChange,
      createdAt: pending.createdAt, expiresAt: pending.expiresAt, correlationId: CORR
    }, { correlationId: CORR })
    expect(stageReq.ok).toBe(true)
    const highlights = [{ documentId: 'doc-1', ranges: [{ startLine: 1, endLine: 1 }] }]
    const stageResult = validateReviewStageResult({ status: 'review-required', reviewId, highlights, targets: pending.target }, { correlationId: CORR })
    expect(stageResult.ok).toBe(true)
    const stageReply = validateReviewStageReply({ ok: true, status: 'review-required', reviewId, highlights, targets: pending.target, expiresAt: '2026-01-01T00:10:00Z', correlationId: CORR }, { correlationId: CORR }, { correlationId: CORR, nowMs: Date.parse('2026-01-01T00:00:00Z') })
    expect(stageReply.ok).toBe(true)
    expect(buildReviewAgentFeedback({ review: stale.ok ? stale.value : pending, action: 'revise', at: '2026-01-01T00:00:00Z' }).ok).toBe(true)
    expect(schemaFor('emerald.review.approve')).toBeTruthy()
  })

  it('validates full reviewPolicy against an independent expected contract', () => {
    const ctx = { correlationId: CORR }
    expect(validateReviewPolicyCandidate(REVIEW_POLICY, ctx).ok).toBe(true)
    const normativeDrift = JSON.parse(JSON.stringify(REVIEW_POLICY))
    normativeDrift.gatedTools = normativeDrift.gatedTools.filter((t: string) => t !== 'emerald.file.save')
    const n = validateReviewPolicyCandidate(normativeDrift, ctx)
    expect(n.ok).toBe(false)
    if (!n.ok) expect(n.refusal.name).toBe('SchemaMismatch')
    const descriptiveDrift = JSON.parse(JSON.stringify(REVIEW_POLICY))
    descriptiveDrift.queuePane.lists = 'drifted text'
    const d = validateReviewPolicyCandidate(descriptiveDrift, ctx)
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.refusal.name).toBe('SchemaMismatch')
    const extraEvent = JSON.parse(JSON.stringify(REVIEW_POLICY))
    extraEvent.events.push('emerald.review.extra')
    expect(validateReviewPolicyCandidate(extraEvent, ctx).ok).toBe(false)
    const sharedDrift = validateReviewPolicy(descriptiveDrift, ctx)
    expect(sharedDrift.ok).toBe(false)
    if (!sharedDrift.ok) expect(sharedDrift.refusal.name).toBe('SchemaMismatch')
    // Optional runtimeEnabledField enabled boolean is accepted by both shared and independent validation.
    expect(validateReviewPolicyCandidate({ ...REVIEW_POLICY, enabled: true }, ctx).ok).toBe(true)
    expect(validateReviewPolicyCandidate({ ...REVIEW_POLICY, enabled: false }, ctx).ok).toBe(true)
    expect(validateReviewPolicyCandidate(REVIEW_POLICY, ctx).ok).toBe(true)
    const badEnabled = validateReviewPolicyCandidate({ ...REVIEW_POLICY, enabled: 'yes' }, ctx)
    expect(badEnabled.ok).toBe(false)
    if (!badEnabled.ok) expect(badEnabled.refusal.name).toBe('InvalidArgument')
  })

  it('redacts unsafe nested, review, envelope, and declaration keys including slash/control/space/quote keys', async () => {
    const env = makeEnv(true)
    const h = env.addPrincipal('h', principals.windowUser())
    const unsafeKeys = ['a/secret-leak', 'a\nsecret', 'a secret', 'a"secret', 'a\\secret', 'a=secret']
    for (const key of unsafeKeys) {
      const nested = await env.invoke(h, 'emerald.symbol.find', { name: 'x', options: { [key]: 1 } } as never, 'human')
      expect(nested.ok, key).toBe(false)
      if (!nested.ok) {
        expect(nested.refusal.name, key).toBe('UnknownField')
        expect(nested.refusal.field, key).toBe('/options/<redacted-key>')
        expect(JSON.stringify(nested.refusal), key).not.toContain('secret')
      }
      const envOut = env.catalog.validate({ tool: 'emerald.project.list', args: {}, invocation: h, origin: 'human', [key]: 1 } as never)
      expect(envOut.ok, key).toBe(false)
      if (!envOut.ok) expect(envOut.refusal.field, key).toBe('/<redacted-key>')
    }
    const wa = env.addPrincipal('wa', principals.windowAdmin())
    const filterOut = await env.invoke(wa, 'emerald.review.bulk', { bulkAction: 'approve-all', filter: { 'a/secret-leak': 'x' }, reviewIdSnapshot: [reviewId], expectedCount: 1 }, 'human')
    expect(!filterOut.ok && filterOut.refusal.name).toBe('UnknownField')
    if (!filterOut.ok) expect(filterOut.refusal.field).toBe('/filter/<redacted-key>')
    const reviewOut = await env.invoke(wa, 'emerald.review.approve', { reviewId, 'a/secret-leak': 1 } as never, 'human')
    expect(!reviewOut.ok && reviewOut.refusal.name).toBe('UnknownField')
    if (!reviewOut.ok) expect(reviewOut.refusal.field).toBe('/<redacted-key>')
    const declEnv = makeEnv()
    const declOut = declEnv.catalog.declare({
      module: 'emerald-editor',
      tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), 'a/secret-leak': 1 } as never]
    })
    expect(!declOut.ok && declOut.refusal.name).toBe('UnknownField')
    if (!declOut.ok) expect(declOut.refusal.field).toBe('/tools/0/<redacted-key>')
    expect(JSON.stringify(env.records)).not.toContain('secret-leak')
    // Malformed argSchema nested field-spec and union variant keys are redacted too.
    const specEnv = makeEnv()
    const badSpec = specEnv.catalog.declare({
      module: 'emerald-editor',
      tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), argSchema: { x: { type: 'string', 'a/secret-leak': 1 } } as never }]
    })
    expect(!badSpec.ok && badSpec.refusal.name).toBe('SchemaMismatch')
    if (!badSpec.ok) {
      expect(badSpec.refusal.field).toBe('/tools/0/argSchema/x/<redacted-key>')
      expect(JSON.stringify(badSpec.refusal)).not.toContain('secret-leak')
    }
    expect(JSON.stringify(specEnv.records)).not.toContain('secret-leak')
    const variantEnv = makeEnv()
    const badVariant = variantEnv.catalog.declare({
      module: 'emerald-editor',
      tools: [{ ...registrationFor('emerald.capabilities', 'emerald-editor'), argSchema: { x: { type: 'union', discriminator: 't', variants: { 'a/secret-leak': { t: { type: 'string' } } } } } as never }]
    })
    expect(!badVariant.ok && badVariant.refusal.name).toBe('SchemaMismatch')
    if (!badVariant.ok) {
      expect(badVariant.refusal.field).toBe('/tools/0/argSchema/x/variants/<redacted-key>')
      expect(JSON.stringify(badVariant.refusal)).not.toContain('secret-leak')
    }
    expect(JSON.stringify(variantEnv.records)).not.toContain('secret-leak')
  })

  it('normalizes listVisible/resolver refusals and classifies invokeAction mint failure as InternalError', async () => {
    const records: any[] = []
    const sink = { write: (r: any) => { records.push(r) } }
    const forged = makeHandle('list-forged')
    const listCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: sink,
      principalResolver: {
        resolve: () => refuse('NotAuthorized', { correlationId: 'resolver' }, { field: 'invocation', detail: 'unknown handle' })
      }
    })
    const listed = listCatalog.listVisible(forged)
    expect(listed.ok).toBe(false)
    if (!listed.ok) {
      expect(listed.refusal.name).toBe('NotAuthorized')
      expect(listed.refusal.subject).toBe('list-visible')
      expect(listed.refusal.correlationId).toBe('corr-list-visible')
    }
    expect(records.length).toBe(1)
    expect(records[0]).toMatchObject({ subsystem: 'mcp-contract', refusal: 'NotAuthorized', subject: 'list-visible', correlationId: 'corr-list-visible' })
    const malformedCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: sink,
      principalResolver: {
        resolve: () => ({ ok: false, refusal: { name: 'BogusRefusal', correlationId: 'x' } }) as never
      }
    })
    const malformed = malformedCatalog.validate({ tool: 'emerald.project.list', args: {}, invocation: forged, origin: 'mcp' })
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) {
      expect(malformed.refusal.name).toBe('InternalError')
      expect(malformed.refusal.subject).toBe('emerald.project.list')
      expect(malformed.refusal.correlationId).toMatch(corrRegex)
    }
    // Resolver refusal with empty subject falls back to tool.
    const emptySubjCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => 'corr-fixed-0001' },
      log: sink,
      principalResolver: {
        resolve: () => refuse('NotAuthorized', { correlationId: 'resolver' }, { subject: '', field: 'invocation' })
      }
    })
    const emptySubj = emptySubjCatalog.validate({ tool: 'emerald.project.list', args: {}, invocation: forged, origin: 'mcp' })
    expect(emptySubj.ok).toBe(false)
    if (!emptySubj.ok) {
      expect(emptySubj.refusal.subject).toBe('emerald.project.list')
      expect(emptySubj.refusal.correlationId).toBe('corr-fixed-0001')
    }
    // invokeAction mint failure -> InternalError.
    const mintFailCatalog = new ToolCatalog({
      clock: { now: () => '2026-01-01T00:00:00.000Z' },
      ids: { mint: () => { throw new Error('mint down') } },
      log: sink,
      principalResolver: { resolve: () => ok(principals.windowAdmin()) }
    })
    const mintFail = await mintFailCatalog.invokeAction({ uiAction: 'list-projects', args: {}, invocation: makeHandle('mf'), origin: 'human' })
    expect(mintFail.ok).toBe(false)
    if (!mintFail.ok) {
      expect(mintFail.refusal.name).toBe('InternalError')
      expect(mintFail.refusal.field).toBe('/correlationId')
      expect(mintFail.refusal.correlationId).toMatch(corrRegex)
    }
  })
})
