import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { ok, refuse, type InvocationHandle, type Outcome } from '../../../src/shared/emerald/result.js'
import {
  computeAgentFenceSnapshotDigest,
  evaluateAgentFenceFileScope,
  inactiveAgentFenceContext,
  isAgentFenceProjectPathWithin,
  resolveAgentFenceContext,
  toAgentFenceReviewBinding,
  validateAgentFencePolicySnapshot,
  type AgentFenceContext,
  type AgentFencePolicySnapshot,
  type AgentFencePolicy,
  type AgentFenceRequestEnvelope
} from '../../../src/shared/emerald/agent-fence.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { projectFencedRead, resolveDeclarationSignatures, validateFencedSectionEdit } from '../../../src/code-graph/fence.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import type { Principal, ToolContext, ToolOutcome } from '../../../src/mcp/types.js'
import { makeHandle, makePrincipal, registrationFor, schemaFor, clock, ALL_GROUPS } from '../mcp-contract/helpers.js'
import { makeEnv as makeEditorEnv } from '../editor-ui/helpers.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { capabilityToken } from '../gnosis-store/helpers.js'

const CORR = 'corr-agent-fence-0001'
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const clockApi = { now: () => '2026-01-01T00:00:00.000Z' }
const ctx = { correlationId: CORR }

async function parse(text: string, previousGraph?: SourceFileGraph, path = 'tests/unit.test.ts'): Promise<SourceFileGraph> {
  const res = await parseFile({ path, language: 'typescript', text, correlationId: CORR, ...(previousGraph ? { previousGraph } : {}) }, { clock: clockApi })
  if (!res.ok) throw new Error(`parse failed: ${res.refusal.name} ${res.refusal.detail ?? ''}`)
  return res.value
}

function makeSnapshot(policies: AgentFencePolicy[], requireFenceForAgents = false): AgentFencePolicySnapshot {
  const base = { schema: 'emerald-agent-fence/1' as const, requireFenceForAgents, policies }
  const digest = computeAgentFenceSnapshotDigest({ schema: base.schema, requireFenceForAgents, policies }, ctx)
  if (!digest.ok) throw new Error('digest failed')
  return { ...base, policyDigest: digest.value, approvedBy: 'operator-1', approvedAt: '2026-01-01T00:00:00.000Z' }
}

function fileRule(overrides: Partial<AgentFencePolicy['files'][number]> = {}): AgentFencePolicy['files'][number] {
  return {
    projectId: 'prj-test',
    paths: ['tests/unit.test.ts', 'src/a.ts'],
    read: { kind: 'whole' },
    write: { kind: 'whole' },
    ...overrides
  }
}

function agentPrincipal(id = 'agent-unitwriter'): Principal {
  return makePrincipal({ actorId: id, transport: 'http', roles: [], kind: 'agent', authorship: 'Agent', grantedGroups: [...ALL_GROUPS], aiTier: 'full', reviewRequired: false })
}

function makeGateEnv(snapshot: AgentFencePolicySnapshot | null) {
  const records: unknown[] = []
  const calls: ToolContext[] = []
  const catalog = new ToolCatalog({
    clock,
    ids: { mint: (kind: string) => kind === 'correlation' ? CORR : `req-${kind}-0001` } as never,
    log: { write: (r: unknown) => { records.push(r) } } as never,
    principalResolver: {
      resolve: (handle: InvocationHandle) => {
        if (handle === agentHandle) return ok(agentPrincipal())
        if (handle === humanHandle) return ok(makePrincipal({ actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', authorship: 'Operator', sessionId: 'session-admin' }))
        return refuse('NotAuthorized', ctx)
      },
      trustedLlmLineage: () => true
    },
    fencePolicy: snapshot
  })
  const agentHandle = makeHandle('agent')
  const humanHandle = makeHandle('human')
  const declare = (module: 'emerald-editor' | 'emerald-tests' | 'emerald-git', tools: string[]) => {
    const regs = tools.map((tool) => registrationFor(tool, module, async (args, c) => { calls.push(c); return ok({ tool, args }) }, { argSchema: schemaFor(tool) }))
    const out = catalog.declare({ module, tools: regs })
    if (!out.ok) throw new Error(JSON.stringify(out))
  }
  declare('emerald-editor', ['emerald.file.read_source', 'emerald.file.save'])
  declare('emerald-tests', ['emerald.tests.run'])
  declare('emerald-git', ['emerald.git.status'])
  return { catalog, agentHandle, humanHandle, records, calls }
}

describe('shared agent fence contract', () => {
  it('validates closed snapshots, digest, intersections, narrowing-only requests, and path/section predicates', () => {
    const policy: AgentFencePolicy = {
      policyId: 'fence-unitwriter-v1',
      policyVersion: 1,
      scopeKind: 'principal',
      match: { principalIds: ['agent-unitwriter'] },
      defaultAction: 'deny',
      files: [fileRule({ write: { kind: 'section-between-line-anchors', sections: [{ start: { nodeId: 'l:2', textSha256: sha('// start') }, end: { nodeId: 'l:5', textSha256: sha('// end') } }] } })],
      requestsAllowed: true
    }
    const snapshot = makeSnapshot([policy])
    const validated = validateAgentFencePolicySnapshot(snapshot, ctx)
    expect(validated.ok).toBe(true)

    const resolved = resolveAgentFenceContext({
      snapshot,
      identity: { principalId: 'agent-unitwriter', kind: 'agent', module: 'emerald-editor', transport: 'http' },
      tool: 'emerald.file.read_source',
      origin: 'mcp'
    }, ctx)
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.value.active).toBe(true)
    expect(resolved.value.fenceDigest).toMatch(/^[a-f0-9]{64}$/)
    const fileScope = evaluateAgentFenceFileScope(resolved.value, { projectId: 'prj-test', path: 'tests/unit.test.ts' }, ctx)
    expect(fileScope.ok && fileScope.value.active).toBe(true)
    if (fileScope.ok) expect(fileScope.value.write?.kind).toBe('section-between-line-anchors')
    const denied = evaluateAgentFenceFileScope(resolved.value, { projectId: 'prj-test', path: 'src/other.ts' }, ctx)
    expect(denied.ok && denied.value.read?.kind).toBe('deny')

    const narrowing: AgentFenceRequestEnvelope = {
      schema: 'emerald-agent-fence/1',
      files: [{ projectId: 'prj-test', paths: ['tests/unit.test.ts'], read: { kind: 'line-ranges', ranges: [{ startLine: 2, endLine: 5 }] }, write: { kind: 'deny' } }]
    }
    const withRequest = resolveAgentFenceContext({
      snapshot,
      identity: { principalId: 'agent-unitwriter', kind: 'agent' },
      tool: 'emerald.file.read_source',
      origin: 'mcp',
      requestEnvelope: narrowing
    }, ctx)
    expect(withRequest.ok && withRequest.value.requestScoped).toBe(true)

    const widening: AgentFenceRequestEnvelope = {
      schema: 'emerald-agent-fence/1',
      files: [{ projectId: 'prj-test', paths: ['tests/unit.test.ts', 'src/other.ts'], read: { kind: 'whole' }, write: { kind: 'whole' } }]
    }
    const widened = resolveAgentFenceContext({
      snapshot,
      identity: { principalId: 'agent-unitwriter', kind: 'agent' },
      tool: 'emerald.file.read_source',
      origin: 'mcp',
      requestEnvelope: widening
    }, ctx)
    expect(!widened.ok && widened.refusal.name).toBe('AgentFenceDenied')

    const human = resolveAgentFenceContext({
      snapshot,
      identity: { principalId: 'window-admin', kind: 'human', roles: ['admin'], transport: 'window' },
      tool: 'emerald.file.save',
      origin: 'human'
    }, ctx)
    expect(human.ok && human.value.active).toBe(false)
    expect(isAgentFenceProjectPathWithin('tests/a.ts', 'tests')).toBe(true)
    expect(isAgentFenceProjectPathWithin('tests-evil/a.ts', 'tests')).toBe(false)
    const binding = toAgentFenceReviewBinding(resolved.value)
    expect(binding.active).toBe(true)
    expect((binding as any).scope).toBeUndefined()
  })
})

describe('code-graph fenced anchors, signatures, projection, and section edits', () => {
  const baseText = [
    'export function target(x: number): number {',
    '  const hiddenBody = x + 1;',
    '  return hiddenBody;',
    '}',
    '// start',
    'const a = 1;',
    '// end',
    'export function other() { return 2; }',
    ''
  ].join('\n')

  it('preserves anchor line node ids across inserts and allows writes strictly between anchors', async () => {
    const base = await parse(baseText)
    const startAnchor = base.lines.find((l) => l.text === '// start')!
    const endAnchor = base.lines.find((l) => l.text === '// end')!
    const candidateText = [
      'export function target(x: number): number {',
      '  const hiddenBody = x + 1;',
      '  return hiddenBody;',
      '}',
      '// start',
      'const a = 1;',
      'const b = 2;',
      'const c = 3;',
      '// end',
      'export function other() { return 2; }',
      ''
    ].join('\n')
    const candidate = await parse(candidateText, base)
    expect(candidate.lines.find((l) => l.text === '// start')?.id).toBe(startAnchor.id)
    expect(candidate.lines.find((l) => l.text === '// end')?.id).toBe(endAnchor.id)
    const section = { start: { nodeId: startAnchor.id, textSha256: sha(startAnchor.text) }, end: { nodeId: endAnchor.id, textSha256: sha(endAnchor.text) } }
    const valid = validateFencedSectionEdit({ baseGraph: base, candidateGraph: candidate, sections: [section], correlationId: CORR })
    expect(valid.ok, JSON.stringify(valid)).toBe(true)

    const outsideText = baseText.replace('// end\n', '// end\nconst leaked = 9;\n')
    const outside = await parse(outsideText, base)
    const outsideValid = validateFencedSectionEdit({ baseGraph: base, candidateGraph: outside, sections: [section], correlationId: CORR })
    expect(!outsideValid.ok && outsideValid.refusal.name).toBe('AgentFenceDenied')

    const tamperedText = baseText.replace('// end\n', '// END\n')
    const tampered = await parse(tamperedText, base)
    const tamperedValid = validateFencedSectionEdit({ baseGraph: base, candidateGraph: tampered, sections: [section], correlationId: CORR })
    expect(!tamperedValid.ok).toBe(true)
  })

  it('resolves a signature span and projects signature-only reads without leaking hidden body text', async () => {
    const graph = await parse(baseText)
    const sig = resolveDeclarationSignatures({ graph, selectors: [{ name: 'target' }], correlationId: CORR })
    expect(sig.ok).toBe(true)
    if (!sig.ok) return
    expect(sig.value[0]!.fragments.map((f) => f.text).join('\n')).toContain('export function target(x: number): number')
    expect(sig.value[0]!.fragments.map((f) => f.text).join('\n')).not.toContain('hiddenBody')
    const projected = projectFencedRead({
      graph,
      scope: { kind: 'declaration-signature', declarations: [{ name: 'target' }] },
      policyDigest: 'a'.repeat(64),
      correlationId: CORR,
      documentId: 'doc-1',
      revision: 1
    })
    expect(projected.ok).toBe(true)
    if (!projected.ok) return
    const serialized = canonicalJsonString(projected.value)
    expect(serialized).toContain('export function target(x: number): number')
    expect(serialized).not.toContain('hiddenBody')
    expect(serialized).not.toContain('return hiddenBody')
    expect(serialized).not.toContain('other')
    expect(projected.value.projectionHash).toMatch(/^[a-f0-9]{64}$/)
  })
})

describe('mcp-contract fence gate and in-app behavior', () => {
  it('enforces per-principal fence, request narrowing, reserved args, tests default-deny, and leaves human UI unfenced', async () => {
    const policy: AgentFencePolicy = {
      policyId: 'fence-unitwriter-v1',
      policyVersion: 1,
      scopeKind: 'principal',
      match: { principalIds: ['agent-unitwriter'] },
      defaultAction: 'deny',
      files: [fileRule()],
      requestsAllowed: true
    }
    const snapshot = makeSnapshot([policy])
    const env = makeGateEnv(snapshot)

    const allowed = await env.catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: env.agentHandle, origin: 'mcp', correlationId: CORR })
    expect(allowed.ok).toBe(true)
    if (allowed.ok) {
      const out = allowed.value as ToolOutcome<unknown>
      expect((out as unknown as { data: { tool: string } }).data.tool).toBe('emerald.file.read_source')
    }
    const testsDenied = await env.catalog.invoke({ tool: 'emerald.tests.run', args: { documentId: 'doc-1' }, invocation: env.agentHandle, origin: 'mcp', correlationId: CORR })
    expect(!testsDenied.ok && testsDenied.refusal.name).toBe('AgentFenceDenied')
    const gitDenied = await env.catalog.invoke({ tool: 'emerald.git.status', args: {}, invocation: env.agentHandle, origin: 'mcp', correlationId: CORR })
    expect(!gitDenied.ok && gitDenied.refusal.name).toBe('AgentFenceDenied')
    expect(env.calls.length).toBe(1)

    const argsOverride = await env.catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1', fence: { files: [] } }, invocation: env.agentHandle, origin: 'mcp', correlationId: CORR } as never)
    expect(!argsOverride.ok && argsOverride.refusal.name).toBe('UnknownField')

    const human = await env.catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: env.humanHandle, origin: 'human', correlationId: CORR })
    expect(human.ok).toBe(true)
    const humanLlm = await env.catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: env.humanHandle, origin: 'llm', correlationId: CORR })
    expect(!humanLlm.ok && humanLlm.refusal.name === 'AgentFenceDenied').toBe(true)
  })
})

describe('editor-ui fenced reads/writes', () => {
  it('projects signature-only read_source and confines save to anchored section', async () => {
    const env = makeEditorEnv()
    env.store.seedProject('prj-test', 'Test')
    const source = await env.parseSource('export function target(x: number): number {\n  const hiddenBody = x + 1;\n  return hiddenBody;\n}\n// start\nconst a = 1;\n// end\n', 'src/a.ts')
    const doc = env.store.seedDoc('doc-1', 'a.ts', source, ['emerald:doc:source-file', 'project:prj-test'])
    const anchorStart = source.lines.find((l) => l.text === '// start')!
    const anchorEnd = source.lines.find((l) => l.text === '// end')!
    const fence = makeSnapshot([{
      policyId: 'fence-unitwriter-v1',
      policyVersion: 1,
      scopeKind: 'principal',
      match: { principalIds: ['agent-unitwriter'] },
      defaultAction: 'deny',
      files: [{
        projectId: 'prj-test',
        paths: ['src/a.ts'],
        read: { kind: 'declaration-signature', declarations: [{ name: 'target' }] },
        write: { kind: 'section-between-line-anchors', sections: [{ start: { nodeId: anchorStart.id, textSha256: sha(anchorStart.text) }, end: { nodeId: anchorEnd.id, textSha256: sha(anchorEnd.text) } }] }
      }]
    }])
    const resolved = resolveAgentFenceContext({ snapshot: fence, identity: { principalId: 'agent-unitwriter', kind: 'agent' }, tool: 'emerald.file.read_source', origin: 'mcp' }, ctx)
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    const agentCtx = env.makeCtx({ principal: 'agent-unitwriter', actor: 'agent-unitwriter', kind: 'agent', roles: [], authorship: 'Agent', transport: 'http', origin: 'mcp', fence: resolved.value })
    const read = await env.module.readSource({ documentId: 'doc-1' }, agentCtx)
    expect(read.ok, JSON.stringify(read)).toBe(true)
    if (read.ok) {
      const text = JSON.stringify(read.value.lines.map((l) => l.text))
      expect(text).toContain('export function target(x: number): number')
      expect(text).not.toContain('hiddenBody')
      expect(read.value.fenced).toBe(true)
    }
    const exportDenied = await env.module.exportFile({ documentId: 'doc-1' }, agentCtx)
    expect(!exportDenied.ok && exportDenied.refusal.name).toBe('AgentFenceDenied')

    const insertOps = [
      { kind: 'insertLine' as const, afterLine: 6, text: 'const b = 2;' },
      { kind: 'insertLine' as const, afterLine: 7, text: 'const c = 3;' }
    ]
    const saved = await env.module.saveFile({ documentId: 'doc-1', baseRevision: doc.revision, operations: insertOps }, agentCtx)
    expect(saved.ok, JSON.stringify(saved)).toBe(true)
    const after = env.store.docs.get('doc-1')!
    const afterLines = after.graph.lines.map((l) => l.text)
    expect(afterLines).toContain('const b = 2;')
    expect(afterLines).toContain('const c = 3;')
    expect(afterLines.find((t) => t === '// end')).toBe('// end')

    const outsideOps = [{ kind: 'insertLine' as const, afterLine: 9, text: 'const leaked = 9;' }]
    const deniedSave = await env.module.saveFile({ documentId: 'doc-1', baseRevision: after.revision, operations: outsideOps }, agentCtx)
    expect(!deniedSave.ok && deniedSave.refusal.name).toBe('AgentFenceDenied')
    expect(env.store.docs.get('doc-1')!.revision).toBe(after.revision)

    // Human window UI remains unfenced.
    const humanCtx = env.makeCtx({ origin: 'human', fence: inactiveAgentFenceContext() })
    const humanExport = await env.module.exportFile({ documentId: 'doc-1' }, humanCtx)
    expect(humanExport.ok).toBe(true)
  })
})

describe('gnosis-store bridge authoritative fence', () => {
  it('allows in-section fenced commit and refuses out-of-section commit with zero mutation', async () => {
    const { makeTestBridge } = await import('../gnosis-store/bridge-fixture.js')
    const { parseFile: parseGraphFile } = await import('../../../src/code-graph/parser-registry.js')
    const source = 'const a = 1;\n// start\nconst b = 2;\n// end\nconst c = 3;\n'
    const graphRes = await parseGraphFile({ path: 'src/a.ts', language: 'typescript', text: source, correlationId: CORR }, { clock: clockApi })
    expect(graphRes.ok).toBe(true)
    if (!graphRes.ok) return
    const first = graphRes.value
    const start = first.lines.find((l) => l.text === '// start')!
    const end = first.lines.find((l) => l.text === '// end')!
    const snapshot = makeSnapshot([{
      policyId: 'fence-agent-bridge-v1',
      policyVersion: 1,
      scopeKind: 'principal',
      match: { principalIds: ['agent-unitwriter'] },
      defaultAction: 'deny',
      files: [{
        projectId: 'prj-test',
        paths: ['src/a.ts'],
        read: { kind: 'whole' },
        write: { kind: 'section-between-line-anchors', sections: [{ start: { nodeId: start.id, textSha256: sha(start.text) }, end: { nodeId: end.id, textSha256: sha(end.text) } }] }
      }]
    }])
    const t = await makeTestBridge({ fencePolicy: snapshot })
    try {
      const opened = await t.call('/emerald-store/open-project', { name: 'Emerald', projectId: 'prj-test' })
      expect(opened.status).toBe(200)
      const h = opened.json.value
      const created = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })
      expect(created.status).toBe(200)
      const docId = created.json.value.documentId
      const committed = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: first, title: 'a.ts', tags: [] })
      expect(committed.status).toBe(200)
      // Agent with valid fence token can read projected/whole and commit inside section (fresh jti per call).
      const agentOpts = () => ({
        token: capabilityToken({ sub: 'agent-unitwriter', kind: 'agent', roles: [], transport: 'http', module: 'emerald-editor', sessionId: undefined }),
        module: 'emerald-editor', kind: 'agent', roles: [], transport: 'http'
      })
      const read = await t.call('/emerald-store/get-file', { documentId: docId }, agentOpts())
      expect(read.status).toBe(200)
      const inserted = await parseGraphFile({ path: 'src/a.ts', language: 'typescript', text: source.replace('const b = 2;\n', 'const b = 2;\nconst inside = 4;\n'), correlationId: CORR, previousGraph: first }, { clock: clockApi })
      expect(inserted.ok).toBe(true)
      if (!inserted.ok) return
      const okCommit = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: inserted.value, title: 'a.ts', tags: [] }, agentOpts())
      expect(okCommit.status).toBe(200)
      const revAfter = t.engine.docs.get(docId)!.revision
      const outside = await parseGraphFile({ path: 'src/a.ts', language: 'typescript', text: source.replace('// end\n', '// end\nconst leaked = 9;\n'), correlationId: CORR, previousGraph: first }, { clock: clockApi })
      expect(outside.ok).toBe(true)
      if (!outside.ok) return
      const denied = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: revAfter, graph: outside.value, title: 'a.ts', tags: [] }, agentOpts())
      expect(denied.status).toBe(400)
      expect(denied.json.refusal.name).toBe('AgentFenceDenied')
      expect(t.engine.docs.get(docId)!.revision).toBe(revAfter)
    } finally {
      await t.close()
    }
  })
})

describe('D-30 follow-ups: operator policy file, provider reload, and scoped adapter', () => {
  it('loads a bounded operator fence policy file, rejects symlinks, and refreshes gate policy via provider', async () => {
    const { mkdtemp, writeFile, symlink, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const { readAgentFencePolicyFile } = await import('../../../src/shared/emerald/agent-fence-file.js')
    const { invokeAgentScopedTool } = await import('../../../src/mcp/fence-adapter.js')
    const dir = await mkdtemp(pathMod.join(tmpdir(), 'emerald-fence-'))
    try {
      const snapshot = makeSnapshot([{
        policyId: 'fence-unitwriter-v1',
        policyVersion: 1,
        scopeKind: 'principal',
        match: { principalIds: ['agent-unitwriter'] },
        defaultAction: 'deny',
        files: [fileRule()],
        requestsAllowed: true
      }])
      const file = pathMod.join(dir, 'fence.json')
      await writeFile(file, JSON.stringify(snapshot), { mode: 0o600 })
      const loaded = await readAgentFencePolicyFile(file, ctx)
      expect(loaded.ok && loaded.value?.policyDigest).toBe(snapshot.policyDigest)
      const missing = await readAgentFencePolicyFile(pathMod.join(dir, 'missing.json'), ctx)
      expect(missing.ok && missing.value).toBe(null)
      const requiredMissing = await readAgentFencePolicyFile(pathMod.join(dir, 'missing.json'), ctx, { requireFile: true })
      expect(!requiredMissing.ok && requiredMissing.refusal.name).toBe('ApprovalRequired')
      const link = pathMod.join(dir, 'link.json')
      await symlink(file, link)
      const linked = await readAgentFencePolicyFile(link, ctx)
      expect(!linked.ok && linked.refusal.name).toBe('PathOutsideProject')

      // Provider reload: policy active first call, then removed -> next call unfenced.
      let active: AgentFencePolicySnapshot | null = snapshot
      const records: unknown[] = []
      const calls: ToolContext[] = []
      const agentHandle = makeHandle('agent-provider')
      const humanHandle = makeHandle('human-provider')
      const catalog = new ToolCatalog({
        clock,
        ids: { mint: (kind: string) => kind === 'correlation' ? CORR : `req-${kind}-0001` } as never,
        log: { write: (r: unknown) => { records.push(r) } } as never,
        principalResolver: {
          resolve: (handle: InvocationHandle) => handle === agentHandle ? ok(agentPrincipal()) : ok(makePrincipal({ actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', authorship: 'Operator', sessionId: 'session-admin' }))
        },
        fencePolicyProvider: () => ok(active)
      })
      for (const [mod, tools] of [['emerald-editor', ['emerald.file.read_source']], ['emerald-tests', ['emerald.tests.run']]] as const) {
        const out = catalog.declare({ module: mod, tools: tools.map((tool) => registrationFor(tool, mod, async (args, c) => { calls.push(c); return ok({ tool, args }) }, { argSchema: schemaFor(tool) })) })
        if (!out.ok) throw new Error(JSON.stringify(out))
      }
      const first = await catalog.invoke({ tool: 'emerald.tests.run', args: { documentId: 'doc-1' }, invocation: agentHandle, origin: 'mcp', correlationId: CORR })
      expect(!first.ok && first.refusal.name).toBe('AgentFenceDenied')
      active = null
      const second = await catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: agentHandle, origin: 'mcp', correlationId: CORR })
      expect(second.ok).toBe(true)

      // Scoped adapter validates the closed wrapper and forwards requestFence (narrowing only).
      const scoped = await invokeAgentScopedTool(catalog, { tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: humanHandle, origin: 'human', requestFence: { schema: 'emerald-agent-fence/1', files: [{ projectId: 'prj-test', paths: ['src/a.ts'], read: { kind: 'deny' }, write: { kind: 'deny' } }] } }, ctx)
      expect(scoped.ok).toBe(true)
      const badScoped = await invokeAgentScopedTool(catalog, { tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: humanHandle, origin: 'human', requestFence: { schema: 'emerald-agent-fence/1', files: [] } }, ctx)
      expect(!badScoped.ok && badScoped.refusal.name).toBe('InvalidArgument')
      const extraScoped = await invokeAgentScopedTool(catalog, { tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: humanHandle, origin: 'human', fence: {} }, ctx)
      expect(!extraScoped.ok && extraScoped.refusal.name).toBe('UnknownField')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('D-30 follow-up: fenced test-run scope marker', () => {
  it('binds a bridge scope tag on derived write and filters derived reads by fence scope/profile', async () => {
    const { makeTestBridge } = await import('../gnosis-store/bridge-fixture.js')
    const { canonicalJsonString: cj } = await import('../../../src/shared/emerald/canonical-json.js')
    const policy: AgentFencePolicy = {
      policyId: 'fence-testrunner-v1',
      policyVersion: 1,
      scopeKind: 'principal',
      match: { principalIds: ['agent-tester'] },
      defaultAction: 'deny',
      files: [{ projectId: 'prj-test', read: { kind: 'whole' }, write: { kind: 'deny' } }],
      derived: [{ kind: 'derived-document', read: 'allow', write: 'allow', documentType: 'test-run', profileIds: ['profile-node'] }]
    }
    const snapshot = makeSnapshot([policy])
    const t = await makeTestBridge({ fencePolicy: snapshot })
    try {
      const opened = await t.call('/emerald-store/open-project', { name: 'Emerald', projectId: 'prj-test' })
      expect(opened.status).toBe(200)
      const wikiId = opened.json.value.wikiId
      const agentOpts = () => ({
        token: capabilityToken({ sub: 'agent-tester', kind: 'agent', roles: [], transport: 'http', module: 'emerald-tests', sessionId: undefined }),
        module: 'emerald-tests', kind: 'agent', roles: [], transport: 'http'
      })
      const payload = cj({ profileId: 'profile-node', runId: 'run-1' })
      const badProfile = await t.call('/emerald-store/derived-documents/write', { wikiId, documentType: 'test-run', title: 'bad', tags: [], payload: cj({ profileId: 'other-profile', runId: 'run-2' }) }, agentOpts())
      expect(badProfile.status).toBe(400)
      expect(badProfile.json.refusal.name).toBe('AgentFenceDenied')
      const written = await t.call('/emerald-store/derived-documents/write', { wikiId, documentType: 'test-run', title: 'good', tags: ['profile:profile-node'], payload }, agentOpts())
      expect(written.status, JSON.stringify(written.json)).toBe(200)
      expect(written.json.value.documentId).toBeTruthy()
      const read = await t.call('/emerald-store/derived-documents/read', { wikiId, documentType: 'test-run', tags: ['profile:profile-node'] }, agentOpts())
      expect(read.status, JSON.stringify(read.json)).toBe(200)
      expect(read.json.value.items.length).toBe(1)
      expect(read.json.value.items[0].tags.some((tag: string) => tag.startsWith('emerald:scope:'))).toBe(true)
      const otherProfileRead = await t.call('/emerald-store/derived-documents/read', { wikiId, documentType: 'test-run', tags: ['profile:other-profile'] }, agentOpts())
      expect(otherProfileRead.status).toBe(400)
      expect(otherProfileRead.json.refusal.name).toBe('AgentFenceDenied')
    } finally {
      await t.close()
    }
  })
})

describe('D-30 follow-ups: operator settings surface and scoped MCP wrapper tool', () => {
  it('authors the agent-fence settings section and reloads operator policy through the registered action', async () => {
    const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const pathMod = await import('node:path')
    const { authorAgentFenceSettings } = await import('../../../src/modules/emerald-editor/settings.js')
    const dir = await mkdtemp(pathMod.join(tmpdir(), 'emerald-fence-settings-'))
    try {
      const snapshot = makeSnapshot([{ policyId: 'fence-settings-v1', policyVersion: 1, scopeKind: 'blanket', match: {}, defaultAction: 'deny', files: [fileRule()] }])
      const file = pathMod.join(dir, 'fence.json')
      await writeFile(file, JSON.stringify(snapshot), { mode: 0o600 })
      const forest = authorAgentFenceSettings({ path: file, status: 'Loaded', active: true, policyId: 'fence-settings-v1', policyVersion: 1, policyDigest: snapshot.policyDigest })
      expect(forest.map((n) => n.css?.id)).toEqual(['emerald-agent-fence-settings-policy', 'emerald-agent-fence-settings-status', 'emerald-agent-fence-settings-reload'])
      const env = makeEditorEnv({ fencePolicyPath: file })
      const actions = new Map<string, (ctx?: unknown) => unknown>()
      const graphs: unknown[] = []
      env.module.registerTools({
        events: env.events,
        action: (name: string, fn: (ctx?: unknown) => unknown) => { actions.set(name, fn); return () => undefined },
        graph: (input: unknown) => { graphs.push(input); return true }
      } as never)
      await new Promise((r) => setTimeout(r, 20))
      expect(actions.has('emerald-agent-fence-reload')).toBe(true)
      expect(graphs.length).toBeGreaterThan(0)
      const result = await actions.get('emerald-agent-fence-reload')!()
      expect(String(result)).toContain('reloaded')
      const latest = graphs[graphs.length - 1] as { parent?: string; nodes?: Array<{ css?: { id?: string } }> }
      expect(latest.parent).toBe('settings-emerald-editor-agent-fence')
      expect(latest.nodes?.map((n) => n.css?.id)).toContain('emerald-agent-fence-settings-reload')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('wrapper tool validates closed args, rejects recursion/review targets, and forwards narrowing requestFence', async () => {
    const invocations: Array<Record<string, unknown>> = []
    const fakeCatalog = {
      declare: (input: unknown) => ok(input),
      validate: () => refuse('NotAuthorized', { correlationId: CORR }),
      invoke: async (inv: Record<string, unknown>) => {
        invocations.push(inv)
        return ok({ tool: inv.tool, data: { ok: true, target: inv.tool }, mutates: false, correlationId: inv.correlationId, at: '2026-01-01T00:00:00.000Z' })
      }
    }
    const env = makeEditorEnv({ catalog: fakeCatalog as never })
    const agentCtx = env.makeCtx({ principal: 'agent-unitwriter', actor: 'agent-unitwriter', kind: 'agent', roles: [], authorship: 'Agent', transport: 'http', origin: 'mcp' })
    const envelope = { schema: 'emerald-agent-fence/1', files: [{ projectId: 'prj-test', paths: ['src/a.ts'], read: { kind: 'deny' }, write: { kind: 'deny' } }] }
    const out = await env.module.agentScoped({
      tool: 'emerald.file.read_source',
      argsJson: JSON.stringify({ documentId: 'doc-1' }),
      requestFenceJson: JSON.stringify(envelope)
    }, agentCtx)
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(invocations.length).toBe(1)
    expect(invocations[0]!.tool).toBe('emerald.file.read_source')
    expect(invocations[0]!.origin).toBe('mcp')
    expect(invocations[0]!.requestFence).toEqual(envelope)
    expect(invocations[0]!.invocation).toBe(agentCtx.invocation)

    const recursive = await env.module.agentScoped({ tool: 'emerald.agent.scoped', argsJson: '{}' }, agentCtx)
    expect(!recursive.ok && recursive.refusal.name).toBe('NotAuthorized')
    const review = await env.module.agentScoped({ tool: 'emerald.review.approve', argsJson: '{"reviewId":"rev-0123456789abcdef"}' }, agentCtx)
    expect(!review.ok && review.refusal.name).toBe('NotAuthorized')
    const badArgs = await env.module.agentScoped({ tool: 'emerald.file.read_source', argsJson: '[]' }, agentCtx)
    expect(!badArgs.ok && badArgs.refusal.name).toBe('InvalidArgument')
    const extra = await env.module.agentScoped({ tool: 'emerald.file.read_source', argsJson: '{}', fence: {} }, agentCtx)
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
  })
})
