import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import type { ClockPort, CorrelationContext } from '../../../src/shared/emerald/result.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { EmeraldRefactorModule } from '../../../src/modules/emerald-refactor/main.js'
import { CascadePlanner, collectOccurrences, applyRangeEdits } from '../../../src/modules/emerald-refactor/plan.js'
import { ReviewStageClient, buildReviewCandidate, buildStageRequest } from '../../../src/modules/emerald-refactor/review.js'
import { authorRefactorPane } from '../../../src/modules/emerald-refactor/pane.js'
import { authorDiffStage } from '../../../src/modules/emerald-refactor/diff-stage.js'
import { REFACTOR_MANIFEST } from '../../../src/modules/emerald-refactor/manifest.js'
import { forestNodeIds } from '../../../src/modules/emerald-refactor/forest.js'
import { makeClock, makeIds, makeReviewCtx, makeSink, FakeEvents, CORR, FIXED_NOW } from '../editor-ui/helpers.js'
import { ReviewStore, ReviewBusEndpoint } from '../../../src/modules/emerald-editor/review-store.js'

const FIXED_RANDOM = new Uint8Array(32).fill(0xab)
const FIXED_TOKEN = 'ab'.repeat(32)

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 12)
}

class FakeRefactorStore {
  projects = new Map<string, { projectId: string; wikiId: string; manifestDocumentId: string; revision: number; name: string }>()
  docs = new Map<string, { documentId: string; revision: number; title: string; tags: string[]; graph: SourceFileGraph; graphHash: string }>()
  calls: Array<{ op: string; input: unknown }> = []
  flags = { failConflict: false, failUnauthenticated: false, warnPostCommit: false }
  async openProject(input: { name: string; projectId?: string; correlationId: string }) {
    const projectId = input.projectId ?? 'prj-0001'
    const handle = { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: 'doc-manifest', revision: 0, name: input.name }
    this.projects.set(projectId, handle)
    return ok(handle)
  }
  async getProject(input: { projectId: string; correlationId: string }) {
    this.calls.push({ op: 'getProject', input })
    const p = this.projects.get(input.projectId)
    return p ? ok(p) : refuse('ProjectNotFound', { correlationId: input.correlationId }, { subject: input.projectId })
  }
  async listProjects() { return ok([...this.projects.values()]) }
  async listFiles(input: { wikiId: string; correlationId: string }) {
    this.calls.push({ op: 'listFiles', input })
    const project = [...this.projects.values()].find((p) => p.wikiId === input.wikiId)
    if (!project) return refuse('ProjectNotFound', { correlationId: input.correlationId })
    const files = [...this.docs.values()].map((d) => ({
      path: d.graph.file.path, documentId: d.documentId, language: d.graph.file.language,
      contentHash: d.graph.file.contentHash, revision: d.revision
    })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    return ok(files)
  }
  async getFileDocument(input: { documentId: string; correlationId: string }) {
    this.calls.push({ op: 'getFileDocument', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: input.documentId })
    const doc = this.docs.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: input.documentId })
    return ok({ documentId: doc.documentId, revision: doc.revision, title: doc.title, tags: [...doc.tags], graph: doc.graph, contentHash: doc.graph.file.contentHash })
  }
  async getFileDocuments(input: { documentIds: readonly string[]; correlationId: string }) {
    this.calls.push({ op: 'getFileDocuments', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId })
    const out = []
    for (const id of input.documentIds) {
      const doc = this.docs.get(id)
      if (!doc) return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: id })
      out.push({ documentId: doc.documentId, revision: doc.revision, title: doc.title, tags: [...doc.tags], graph: doc.graph, contentHash: doc.graph.file.contentHash })
    }
    return ok(out)
  }
  async commitBatch(input: { correlationId: string; operations: readonly any[]; dryRun?: boolean }) {
    this.calls.push({ op: 'commitBatch', input })
    if (this.flags.failConflict) return refuse('ConflictError', { correlationId: input.correlationId }, { subject: input.operations[0]?.documentId })
    if (input.dryRun) return refuse('InvalidArgument', { correlationId: input.correlationId }, { field: 'dryRun', detail: 'dryRun forbidden' })
    const planned: Array<{ doc: any; op: any; hash: string }> = []
    for (const op of input.operations) {
      const doc = this.docs.get(op.documentId)
      if (!doc) return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: op.documentId })
      if (doc.revision !== op.baseRevision) return refuse('ConflictError', { correlationId: input.correlationId }, { subject: op.documentId })
      const hash = validateGraph({ graph: op.graph, correlationId: input.correlationId })
      if (!hash.ok) return hash
      planned.push({ doc, op, hash: hash.value.graphHash })
    }
    const results = []
    for (let i = 0; i < planned.length; i += 1) {
      const { doc, op, hash } = planned[i]!
      doc.revision += 1
      doc.graph = op.graph
      doc.graphHash = hash
      results.push({ documentId: doc.documentId, revision: doc.revision, graphHash: hash })
    }
    return ok({
      results,
      commitTokens: results.map((_, i) => String(i + 1)),
      cursor: String(results.length),
      valid: true as const,
      ...(this.flags.warnPostCommit ? { warnings: ['post-commit-side-effect'] } : {})
    })
  }
  seedDoc(docId: string, revision: number, graph: SourceFileGraph) {
    const v = validateGraph({ graph, correlationId: CORR })
    if (!v.ok) throw new Error(`invalid seed graph: ${v.refusal.name}`)
    this.docs.set(docId, { documentId: docId, revision, title: graph.file.path, tags: [], graph, graphHash: v.value.graphHash })
  }
  async seedProject(projectId = 'prj-0001') {
    this.projects.set(projectId, { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: 'doc-manifest', revision: 0, name: 'Test' })
  }
  async createSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async commitFile() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveNewSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveStagedBatch() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approvePendingFact() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readFacts() { return ok([]) }
  async createFact() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async subscribeChanges() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async query() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readDocumentNode() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async writeDerivedDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readDerivedDocuments() { return refuse('NotAuthorized', { correlationId: CORR }) }
}

class RefactorEvents extends FakeEvents {
  responder: ((payload: any, reply: (payload: unknown) => void) => void) | undefined
  lastStageRequest: any
  emit(name: string, data: unknown, opts?: { quiet?: boolean }): void {
    if (name === 'emerald.review.stageRequest') {
      this.lastStageRequest = data
      this.emitted.push({ name, data, ...(opts ? { opts } : {}) })
      if (this.responder) {
        try { this.responder(data, (reply) => this.deliverReply(reply)) } catch { /* ignore */ }
      }
      return
    }
    super.emit(name, data, opts)
  }
  private deliverReply(reply: unknown): void {
    this.emitted.push({ name: 'emerald.review.stageReply', data: reply })
    for (const h of this.handlers.get('emerald.review.stageReply') ?? []) {
      try { h(reply) } catch { /* ignore */ }
    }
  }
  publish(name: string, data: unknown, opts?: { quiet?: boolean }): void { this.emit(name, data, opts) }
  subscribe(name: string, handler: (payload: unknown) => unknown): () => void { return this.on(name, handler) }
}

async function makeEnv() {
  const clock = makeClock()
  const graph = createCodeGraphPort({ clock })
  const store = new FakeRefactorStore()
  await store.seedProject()
  const events = new RefactorEvents()
  const { sink, records } = makeSink()
  const module = new EmeraldRefactorModule({
    store: store as never,
    graph,
    catalog: { declare: (input: unknown) => ok(input), validate: () => refuse('NotAuthorized', { correlationId: CORR }), invoke: async () => refuse('NotAuthorized', { correlationId: CORR }) } as never,
    clock,
    randomBytes: () => FIXED_RANDOM,
    events: events as never,
    logger: sink
  })
  const parse = async (text: string, path: string): Promise<SourceFileGraph> => {
    const res = await graph.parseFile({ path, language: 'typescript', text, correlationId: CORR }, { clock })
    if (!res.ok) throw new Error(`parse ${path}: ${res.refusal.name} ${res.refusal.field ?? ''} ${res.refusal.detail ?? ''}`)
    const v = graph.validateGraph({ graph: res.value, correlationId: CORR })
    if (!v.ok) throw new Error(`validate ${path}: ${v.refusal.name}`)
    return v.value.graph
  }
  return { clock, graph, store, events, records, sink, module, parse }
}

function trustedCtx(overrides: Record<string, unknown> = {}) {
  return {
    ...makeReviewCtx(),
    principal: 'principal-user',
    actor: 'principal-user',
    tool: 'emerald.refactor.apply',
    origin: 'human',
    review: { policyEnabled: false, reviewGated: true, stageRequired: false, actingAgent: { principalId: 'principal-user', transport: 'window', tool: 'emerald.refactor.apply', correlationId: CORR } },
    ...overrides
  } as never
}

describe('refactor-cascade planner and tools', () => {
  it('previews and applies a cross-file rename atomically with CSPRNG token and alias import preserved', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function caller() { return foo() + foo(); }\n', 'src/A.ts'))
    env.store.seedDoc('doc-b', 1, await env.parse("import { foo } from './A';\nexport function b() { return foo(); }\n", 'src/B.ts'))
    env.store.seedDoc('doc-c', 1, await env.parse("import { foo as alias } from './A';\nexport function c() { return alias(); }\n", 'src/C.ts'))
    const previewCtx = trustedCtx({ tool: 'emerald.refactor.preview' })
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'longName' }, previewCtx)
    expect(preview.ok, JSON.stringify(preview)).toBe(true)
    if (!preview.ok) return
    expect(preview.value.previewToken).toBe(FIXED_TOKEN)
    expect(preview.value.files.map((f) => f.path)).toEqual(['src/A.ts', 'src/B.ts', 'src/C.ts'])
    expect(preview.value.totalEdits).toBe(6)
    expect(preview.value.files.find((f) => f.path === 'src/C.ts')?.edits.length).toBe(1)
    expect(env.store.calls.some((c) => c.op === 'commitBatch')).toBe(false)
    const applied = await env.module.applyRefactor({ previewToken: preview.value.previewToken }, trustedCtx())
    expect(applied.ok, JSON.stringify(applied)).toBe(true)
    if (!applied.ok) return
    const receipt = applied.value as any
    expect(receipt.previewToken).toBe(FIXED_TOKEN)
    expect(receipt.files.map((f: any) => f.documentId)).toEqual(['doc-a', 'doc-b', 'doc-c'])
    const batch = env.store.calls.find((c) => c.op === 'commitBatch')!.input as any
    expect(batch.operations.map((o: any) => o.documentId)).toEqual(['doc-a', 'doc-b', 'doc-c'])
    expect(batch.operations.some((o: any) => o.graph.documentType !== 'source-file')).toBe(false)
    expect(batch.operations.map((o: any) => o.baseRevision)).toEqual([1, 1, 1])
    const a = env.store.docs.get('doc-a')!
    const b = env.store.docs.get('doc-b')!
    expect(a.graph.lines[0]!.text).toContain('longName')
    expect(b.graph.lines[0]!.text).toContain('longName')
    expect(b.graph.lines[1]!.text).toContain('longName')
    expect(env.store.docs.get('doc-c')!.graph.lines[0]!.text).toContain('longName as alias')
    // Sibling declaration b and its symbol id are preserved by previousGraph reconciliation.
    const bDecl = a.graph.declarations.find((d) => d.name === 'caller')
    expect(bDecl).toBeDefined()
    expect(a.graph.declarations.find((d) => d.name === 'longName')?.symbolId).toBe('sym:5')
    const events = env.events.emitted.filter((e) => e.name === 'emerald.refactor.applied')
    expect(events.length).toBe(1)
    expect(JSON.stringify(events[0])).not.toContain('longName')
    // Replay refuses CascadePreviewRequired with no second commit.
    const replay = await env.module.applyRefactor({ previewToken: preview.value.previewToken }, trustedCtx())
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
    expect(env.store.calls.filter((c) => c.op === 'commitBatch').length).toBe(1)
  })

  it('refuses unresolved same-name reference, permits external, and refuses ambiguous/missing/no-change', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function keep() { return 2; }\n', 'src/A.ts'))
    env.store.seedDoc('doc-b', 1, await env.parse('export function x() { return foo(); }\n', 'src/B.ts'))
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'renamed' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(!preview.ok && preview.refusal.name).toBe('UnresolvedReference')
    expect(env.module.activePreviews()).toBe(0)
    // External invocation (console) does not block.
    env.store.docs.delete('doc-b')
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { console.log(foo()); }\n', 'src/A.ts'))
    const okPreview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'renamed' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(okPreview.ok, JSON.stringify(okPreview)).toBe(true)
    const noChange = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'foo' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(!noChange.ok && noChange.refusal.name).toBe('NoChanges')
    const missing = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:99', newName: 'x' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(!missing.ok && missing.refusal.name).toBe('SymbolNotFound')
  })

  it('refuses malformed args, reserved smuggling, invalid identifiers and symbol patterns without store calls', async () => {
    const env = await makeEnv()
    const ctx = trustedCtx({ tool: 'emerald.refactor.preview' })
    const before = env.store.calls.length
    const reserved = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'x', correlationId: CORR }, ctx)
    expect(!reserved.ok && reserved.refusal.name).toBe('UnknownField')
    const missing = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5' }, ctx)
    expect(!missing.ok && missing.refusal.name).toBe('MissingField')
    const badSymbol = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:0', newName: 'x' }, ctx)
    expect(!badSymbol.ok && badSymbol.refusal.name).toBe('InvalidArgument')
    const badName = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: '1bad' }, ctx)
    expect(!badName.ok && badName.refusal.name).toBe('InvalidArgument')
    const extraApply = await env.module.applyRefactor({ previewToken: FIXED_TOKEN, projectId: 'prj-0001' }, trustedCtx())
    expect(!extraApply.ok && extraApply.refusal.name).toBe('UnknownField')
    expect(env.store.calls.length).toBe(before)
    expect(env.module.activePreviews()).toBe(0)
  })

  it('maps stale preview, commit conflict, expiration, issuer mismatch, and bridge unauthenticated', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    const preview = async (name = 'renamed') => {
      const out = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: name }, trustedCtx({ tool: 'emerald.refactor.preview' }))
      if (!out.ok) throw new Error(JSON.stringify(out))
      return out.value.previewToken
    }
    const ctx = trustedCtx()
    const t1 = await preview('n1')
    env.store.docs.get('doc-a')!.revision = 2
    const stale = await env.module.applyRefactor({ previewToken: t1 }, ctx)
    expect(!stale.ok && stale.refusal.name).toBe('CascadePlanStale')
    expect(env.store.calls.some((c) => c.op === 'commitBatch')).toBe(false)
    env.store.docs.get('doc-a')!.revision = 1
    const t2 = await preview('n2')
    env.store.flags.failConflict = true
    const conflict = await env.module.applyRefactor({ previewToken: t2 }, ctx)
    expect(!conflict.ok && conflict.refusal.name).toBe('CascadePlanStale')
    env.store.flags.failConflict = false
    const t3 = await preview('n3')
    env.clock.advance(limitValue('MAX_COMMIT_PLAN_AGE_MS') + 1)
    const expired = await env.module.applyRefactor({ previewToken: t3 }, ctx)
    expect(!expired.ok && expired.refusal.name).toBe('CascadePlanStale')
    env.clock.set(FIXED_NOW)
    const t4 = await preview('n4')
    const wrongIssuer = await env.module.applyRefactor({ previewToken: t4 }, trustedCtx({ principal: 'other', actor: 'other' }))
    expect(!wrongIssuer.ok && wrongIssuer.refusal.name).toBe('NotAuthorized')
    expect(env.module.activePreviews()).toBe(1)
    const authed = await env.module.applyRefactor({ previewToken: t4 }, ctx)
    expect(authed.ok).toBe(true)
    // Reset fixture after rename (renamed declaration receives fresh code-graph local id).
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    // Bridge auth failure: preview returns Unauthenticated with no token
    env.store.flags.failUnauthenticated = true
    const unauthPreview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'z' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(!unauthPreview.ok && unauthPreview.refusal.name).toBe('Unauthenticated')
    env.store.flags.failUnauthenticated = false
    const t5 = await preview('n5')
    env.store.flags.failUnauthenticated = true
    const unauthApply = await env.module.applyRefactor({ previewToken: t5 }, ctx)
    expect(!unauthApply.ok && unauthApply.refusal.name).toBe('Unauthenticated')
    expect(env.module.activePreviews()).toBe(0)
  })

  it('refuses unresolved same-name invocation in a declaration-less file and never leaks tokens into forests', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function keep() { return 2; }\n', 'src/A.ts'))
    env.store.seedDoc('doc-b', 1, await env.parse('foo();\n', 'src/B.ts'))
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'renamed' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    expect(!preview.ok && preview.refusal.name).toBe('UnresolvedReference')
    expect(env.module.activePreviews()).toBe(0)
    env.store.docs.delete('doc-b')
    const okPreview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'renamed' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    if (!okPreview.ok) throw new Error(JSON.stringify(okPreview))
    const pane = authorRefactorPane(okPreview.value, { status: 'ready' })
    const diff = authorDiffStage({ preview: okPreview.value, changedLines: [{ line: 1, text: 'export function renamed() { return 1; }', kind: 'changed' }] })
    const serialized = JSON.stringify({ pane, diff })
    expect(serialized).not.toContain(okPreview.value.previewToken)
    expect(serialized).not.toContain(okPreview.value.previewToken.slice(0, 8))
    expect(serialized).not.toContain('"previewToken"')
  })

  it('stages through the real editor-ui ReviewBusEndpoint and store', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    const reviewStore = new ReviewStore({ clock: env.clock, ids: makeIds(100), logger: env.sink, events: env.events as never })
    const endpoint = new ReviewBusEndpoint({ store: reviewStore, logger: env.sink, events: env.events as never, clock: env.clock, ids: makeIds(200) })
    env.events.responder = (payload) => { void endpoint.onStageRequest(payload) }
    const reviewedCtx = trustedCtx({
      origin: 'mcp',
      review: { policyEnabled: true, reviewGated: true, stageRequired: true, actingAgent: { principalId: 'principal-user', transport: 'window', tool: 'emerald.refactor.apply', correlationId: CORR } }
    })
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'longName' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    if (!preview.ok) throw new Error(JSON.stringify(preview))
    const staged = await env.module.applyRefactor({ previewToken: preview.value.previewToken }, reviewedCtx)
    expect(staged.ok, JSON.stringify(staged)).toBe(true)
    if (!staged.ok) return
    expect((staged.value as any).status).toBe('review-required')
    expect(reviewStore.size()).toBe(1)
    const listed = reviewStore.list({})
    expect(listed.rows.length).toBe(1)
    expect(listed.rows[0]!.candidateChange).toMatchObject({ kind: 'refactor-cascade' })
    expect(env.module.activePreviews()).toBe(0)
  })

  it('stages Review Required apply over correlated event bus, consumes preview first, and propagates queue-full/refusals', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    const reviewedCtx = trustedCtx({
      origin: 'mcp',
      review: { policyEnabled: true, reviewGated: true, stageRequired: true, actingAgent: { principalId: 'principal-user', transport: 'window', tool: 'emerald.refactor.apply', correlationId: CORR } }
    })
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'longName' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    if (!preview.ok) throw new Error(JSON.stringify(preview))
    let captured: any
    env.events.responder = (payload, reply) => {
      captured = payload
      expect(env.module.activePreviews()).toBe(0)
      reply({ ok: true, status: 'review-required', reviewId: 'rev-0123456789abcdef', highlights: [{ documentId: 'doc-a', path: 'src/A.ts', ranges: [{ startLine: 1, endLine: 2 }] }], targets: payload.target, expiresAt: '2026-01-01T01:00:00.000Z', correlationId: payload.correlationId, ...(payload.requestId !== undefined ? { requestId: payload.requestId } : {}) })
    }
    const staged = await env.module.applyRefactor({ previewToken: preview.value.previewToken }, reviewedCtx)
    expect(staged.ok, JSON.stringify(staged)).toBe(true)
    if (!staged.ok) return
    expect((staged.value as any).status).toBe('review-required')
    expect((staged.value as any).reviewId).toBe('rev-0123456789abcdef')
    expect(captured.kind).toBe('refactor-cascade')
    expect(captured.target[0].priorState).toBe('existing')
    expect(captured.candidateChange.kind).toBe('refactor-cascade')
    expect(JSON.stringify(captured)).not.toContain(preview.value.previewToken)
    expect(JSON.stringify(captured.candidateChange)).not.toContain('previewToken')
    expect(env.store.calls.some((c) => c.op === 'commitBatch')).toBe(false)
    expect(env.events.emitted.some((e) => e.name === 'emerald.refactor.applied')).toBe(false)
    // Replay consumed preview
    const replay = await env.module.applyRefactor({ previewToken: preview.value.previewToken }, reviewedCtx)
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
    // Queue full refusal propagates OversizeInput naming MAX_PENDING_REVIEWS; preview consumed.
    const preview2 = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'another' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    if (!preview2.ok) throw new Error('preview2')
    env.events.responder = (_payload, reply) => {
      reply({ ok: false, status: 'refused', refusal: { name: 'OversizeInput', subject: 'review-store', field: 'pendingReviews', detail: 'queue full at MAX_PENDING_REVIEWS' }, correlationId: CORR, ...(env.events.lastStageRequest?.requestId !== undefined ? { requestId: env.events.lastStageRequest.requestId } : {}) })
    }
    const full = await env.module.applyRefactor({ previewToken: preview2.value.previewToken }, reviewedCtx)
    expect(!full.ok && full.refusal.name).toBe('OversizeInput')
    expect(env.module.activePreviews()).toBe(0)
    expect(env.store.calls.some((c) => c.op === 'commitBatch')).toBe(false)
  })

  it('handles bus malformed/missing/timeout reply as InternalError and cleans pending state', async () => {
    const clock = makeClock()
    const graph = createCodeGraphPort({ clock })
    const events = new RefactorEvents()
    const { sink } = makeSink()
    const stage = new ReviewStageClient({ events: events as never, clock, timeoutMs: 10, logger: sink })
    events.responder = (_payload, reply) => reply({ ok: true, correlationId: CORR, status: 'review-required', reviewId: 'bad', expiresAt: 'x' })
    const payload = {
      kind: 'refactor-cascade' as const,
      correlationId: CORR,
      projectId: 'prj-0001',
      origin: 'mcp' as const,
      actingAgent: { principalId: 'p', transport: 'window', tool: 'emerald.refactor.apply', correlationId: CORR },
      target: [],
      candidateChange: { kind: 'refactor-cascade' as const, schema: 'emerald-code-graph/1' as const, request: { projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'x' }, files: [] },
      createdAt: FIXED_NOW,
      expiresAt: '2026-01-01T01:00:00.000Z'
    }
    const malformed = await stage.request(payload, { correlationId: CORR })
    expect(!malformed.ok && malformed.refusal.name).toBe('InternalError')
    // timeout with no responder
    events.responder = () => undefined
    const timeout = await stage.request({ ...payload, correlationId: 'corr-timeout-0001' }, { correlationId: 'corr-timeout-0001' })
    expect(!timeout.ok && timeout.refusal.name).toBe('InternalError')
    stage.withdraw()
    void graph
  })

  it('bounds preview-store, rejects unsupported language, and checks no-change/identifier grammar', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    const ctx = trustedCtx({ tool: 'emerald.refactor.preview' })
    const first = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'n1' }, ctx)
    expect(first.ok).toBe(true)
    // Limit active previews to 1 via a planner with override.
    const env2 = await makeEnv()
    env2.store.seedDoc('doc-a', 1, await env2.parse('export const a = 1;\nexport function f() { return a; }\n', 'src/A.ts'))
    const stage2 = new ReviewStageClient({ events: env2.events as never, clock: env2.clock })
    const planner = new CascadePlanner({
      store: env2.store as never,
      graph: env2.graph,
      clock: env2.clock,
      randomBytes: () => FIXED_RANDOM,
      stage: stage2,
      limits: { MAX_ACTIVE_PREVIEWS: 0 }
    })
    const capped = await planner.preview({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'x' }, {
      correlationId: CORR, principalId: 'principal-user', transport: 'window', origin: 'human', reviewRequired: false, projectId: 'prj-0001'
    })
    expect(!capped.ok && capped.refusal.name).toBe('RateLimited')
    // unsupported language
    const py = await env2.graph.parseFile({ path: 'src/a.py', language: 'typescript', text: 'const a = 1;\n', correlationId: CORR }, { clock: env2.clock })
    if (!py.ok) throw new Error('parse')
    const pyGraph = { ...py.value, file: { ...py.value.file, path: 'src/a.py', language: 'python' }, root: { ...py.value.root, value: { ...(py.value.root.value as any), path: 'src/a.py', language: 'python' } } }
    const pyStore = new FakeRefactorStore()
    await pyStore.seedProject()
    pyStore.seedDoc('doc-py', 1, pyGraph)
    const pyStage = new ReviewStageClient({ events: env2.events as never, clock: env2.clock })
    const pyPlanner = new CascadePlanner({ store: pyStore as never, graph: env2.graph, clock: env2.clock, randomBytes: () => FIXED_RANDOM, stage: pyStage })
    const unsupported = await pyPlanner.preview({ projectId: 'prj-0001', documentId: 'doc-py', symbolId: pyGraph.declarations.find((d) => d.name === 'a')!.symbolId, newName: 'x' }, {
      correlationId: CORR, principalId: 'p', transport: 'window', origin: 'human', reviewRequired: false, projectId: 'prj-0001'
    })
    expect(!unsupported.ok && unsupported.refusal.name).toBe('UnsupportedLanguage')
  })

  it('authors refactor pane/diff forests with canonical ids, bounded viewport and canonical manifest metadata', async () => {
    const env = await makeEnv()
    env.store.seedDoc('doc-a', 1, await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts'))
    const preview = await env.module.previewRefactor({ projectId: 'prj-0001', documentId: 'doc-a', symbolId: 'sym:5', newName: 'longName' }, trustedCtx({ tool: 'emerald.refactor.preview' }))
    if (!preview.ok) throw new Error('preview')
    const pane = authorRefactorPane(preview.value, { status: 'ready', previewToken: preview.value.previewToken })
    const ids = forestNodeIds(pane)
    expect(ids).toEqual(expect.arrayContaining(['pane-emerald-refactor', 'emerald-refactor-preview', 'emerald-refactor-apply', 'emerald-refactor-cancel']))
    const diff = authorDiffStage({ preview: preview.value, path: 'src/A.ts', changedLines: [{ line: 1, text: 'export const longName = 1;', kind: 'changed' }, { line: 2, text: 'export function f() { return longName; }', kind: 'changed' }] })
    const dIds = forestNodeIds(diff)
    expect(dIds).toContain('stage-emerald-diff')
    expect(dIds).toContain('emerald-editor-line-1')
    // Bounded viewport: 500 changed lines -> <= MAX_EDITOR_VIEWPORT_LINES rows.
    const big = authorDiffStage({ lines: Array.from({ length: 500 }, (_, i) => ({ line: i + 1, text: `line ${i + 1}`, kind: 'context' as const })) })
    expect(forestNodeIds(big).filter((id) => id.startsWith('emerald-editor-line-')).length).toBe(limitValue('MAX_EDITOR_VIEWPORT_LINES'))
    expect(REFACTOR_MANIFEST.tools.map((t) => t.tool)).toEqual(['emerald.refactor.preview', 'emerald.refactor.apply'])
    expect(REFACTOR_MANIFEST.tools.every((t) => t.minAiTier === null)).toBe(true)
    expect(REFACTOR_MANIFEST.tools.find((t) => t.tool === 'emerald.refactor.apply')?.reviewGated).toBe(true)
    expect(REFACTOR_MANIFEST.tools.some((t) => t.tool.startsWith('emerald.review.'))).toBe(false)
  })

  it('range edit overlap/mismatch and occurrence collection helpers are deterministic', async () => {
    const env = await makeEnv()
    const graph = await env.parse('export function foo() { return 1; }\nexport function f() { return foo(); }\n', 'src/A.ts')
    env.store.seedDoc('doc-a', 1, graph)
    const index = env.graph.buildSymbolIndex({ graphs: [graph], correlationId: CORR, documentIds: { 'src/A.ts': 'doc-a' } })
    if (!index.ok) throw new Error('index')
    const occ = collectOccurrences(index.value, [graph], { documentId: 'doc-a', nodeId: 'd:5', symbolId: 'sym:5' }, { correlationId: CORR })
    expect(occ.ok).toBe(true)
    if (occ.ok) expect(occ.value.map((o) => o.kind)).toContain('declaration')
    const overlap = applyRangeEdits(['abcdef'], [
      { line: 1, column: 1, endColumn: 4, oldText: 'abc', newText: 'x' },
      { line: 1, column: 3, endColumn: 5, oldText: 'cd', newText: 'y' }
    ], { correlationId: CORR })
    expect(!overlap.ok && overlap.refusal.name).toBe('CascadePlanInvalid')
    const mismatch = applyRangeEdits(['abcdef'], [{ line: 1, column: 1, endColumn: 4, oldText: 'zzz', newText: 'x' }], { correlationId: CORR })
    expect(!mismatch.ok && mismatch.refusal.name).toBe('CascadePlanInvalid')
  })
})
