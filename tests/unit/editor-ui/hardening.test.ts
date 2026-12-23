import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { createEditorClient } from '../../../src/modules/emerald-editor/client.js'
import { EDITOR_MANIFEST } from '../../../src/modules/emerald-editor/manifest.js'
import { ReviewStore } from '../../../src/modules/emerald-editor/review-store.js'
import { makeClock, makeEnv, makeIds, makeReviewCtx, makeSink, makeStageRequest, FakeEvents, CORR, FIXED_NOW } from './helpers.js'

describe('editor-ui hardening regressions', () => {
  it('rejects missing or drifted trusted reviewGated metadata on gated save/import', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const ctx = env.makeCtx({ tool: 'emerald.file.save', origin: 'human' })
    const missing = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }] }, { ...ctx, review: undefined } as never)
    expect(!missing.ok && missing.refusal.name).toBe('SchemaMismatch')
    const drifted = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }] }, { ...ctx, review: { ...ctx.review, reviewGated: false } } as never)
    expect(!drifted.ok && drifted.refusal.name).toBe('SchemaMismatch')
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    const importDrift = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/a.ts' }, { ...env.makeCtx({ tool: 'emerald.file.import', origin: 'human' }), review: { ...ctx.review, reviewGated: false } } as never)
    expect(!importDrift.ok && importDrift.refusal.name).toBe('SchemaMismatch')
  })

  it('mints store clock timestamps and ignores future caller createdAt/expiresAt', async () => {
    const clock = makeClock()
    const ids = makeIds(1)
    const events = new FakeEvents()
    const { sink } = makeSink()
    const store = new ReviewStore({ clock, ids, logger: sink, events })
    const future = makeStageRequest({
      createdAt: '9999-01-01T00:00:00.000Z',
      expiresAt: '9999-01-01T01:00:00.000Z',
      requestId: 'req-future-0001'
    })
    const staged = store.stage(future)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    expect(staged.value.createdAt).toBe(FIXED_NOW)
    expect(Date.parse(staged.value.expiresAt) - Date.parse(staged.value.createdAt)).toBe(limitValue('MAX_PENDING_REVIEW_AGE_MS'))
    expect(staged.value.createdAt).not.toContain('9999')
  })

  it('bounds total pending+tombstone records under repeated expire/stage cycles', async () => {
    const clock = makeClock()
    const ids = makeIds(100)
    const events = new FakeEvents()
    const { sink } = makeSink()
    const store = new ReviewStore({ clock, ids, logger: sink, events, limits: { MAX_PENDING_REVIEWS: 3 } })
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const staged = store.stage(makeStageRequest())
      expect(staged.ok, `cycle ${cycle}`).toBe(true)
      clock.advance(limitValue('MAX_PENDING_REVIEW_AGE_MS') + 1)
      const expired = store.expireDue()
      expect(expired.ok).toBe(true)
      expect(store.size()).toBeLessThanOrEqual(3)
      clock.set(FIXED_NOW)
    }
    expect(store.size()).toBeLessThanOrEqual(3)
  })

  it('rejects scalar candidates and mismatched candidate kinds at staging', () => {
    const clock = makeClock()
    const ids = makeIds(1)
    const events = new FakeEvents()
    const { sink } = makeSink()
    const store = new ReviewStore({ clock, ids, logger: sink, events })
    const scalar = store.stage(makeStageRequest({ candidateChange: 'not-an-object' }))
    expect(!scalar.ok && scalar.refusal.name).toBe('InvalidArgument')
    const mismatch = store.stage(makeStageRequest({
      tool: 'emerald.file.save',
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
      candidateChange: { kind: 'staged-batch', operations: [] }
    }))
    expect(!mismatch.ok && mismatch.refusal.name).toBe('InvalidArgument')
    const refactorNoOps = store.stage(makeStageRequest({
      tool: 'emerald.refactor.apply',
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.refactor.apply', correlationId: CORR },
      candidateChange: { kind: 'staged-batch' }
    }))
    expect(!refactorNoOps.ok && refactorNoOps.refusal.name).toBe('InvalidArgument')
    expect(store.size()).toBe(0)
  })

  it('bulk approve prevalidates a same-project group before committing any member', async () => {
    const env = makeEnv()
    for (const [doc, p, text] of [['doc-a', 'src/a.ts', 'export const a = 1;\n'], ['doc-b', 'src/b.ts', 'export const b = 1;\n']] as const) {
      const g = await env.parseSource(text, p)
      env.store.seedDoc(doc, p, g)
    }
    const stage = async (doc: string, p: string, text: string) => {
      const current = env.store.docs.get(doc)!
      const candidate = await env.parseSource(text, p)
      const currentHash = env.graph.validateGraph({ graph: current.graph, correlationId: CORR })
      const candidateHash = env.graph.validateGraph({ graph: candidate, correlationId: CORR })
      if (!currentHash.ok || !candidateHash.ok) throw new Error('hash')
      const req = makeStageRequest({
        projectId: 'prj-aaa', origin: 'mcp', tool: 'emerald.file.save',
        actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
        target: [{ documentId: doc, path: p, baseRevision: 1, graphHash: currentHash.value.graphHash, candidateGraphHash: candidateHash.value.graphHash, highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing' }],
        candidateChange: { kind: 'save', documentId: doc, path: p, language: 'typescript', graph: candidate, title: p, tags: [], baseRevision: 1 }
      })
      const staged = await (env.module as any).reviewStore.stage(req)
      if (!staged.ok) throw new Error(JSON.stringify(staged))
      return staged.value.reviewId as string
    }
    const idA = await stage('doc-a', 'src/a.ts', 'export const a = 2;\n')
    const idB = await stage('doc-b', 'src/b.ts', 'export const b = 2;\n')
    // Stale member B must prevent any commit in the same project group.
    env.store.docs.get('doc-b')!.revision = 7
    const result = await env.module.reviewBulk({
      bulkAction: 'approve-all', filter: {},
      reviewIdSnapshot: [idA, idB], expectedCount: 2
    }, makeReviewCtx({ tool: 'emerald.review.bulk' }))
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.committed).toEqual([])
      expect(result.value.stopGroup).toBe('prj-aaa')
      expect(result.value.processedGroups).toEqual([])
    }
    expect(env.store.docs.get('doc-a')!.revision).toBe(1)
    expect(env.store.calls.filter((c) => c.op === 'commitFile' || c.op === 'approveStagedBatch').length).toBe(0)
    expect(env.module.reviewList({}).rows.some((r) => r.reviewId === idA)).toBe(true)
    expect(env.module.reviewList({ status: 'stale' }).rows.some((r) => r.reviewId === idB)).toBe(true)
  })

  it('verification mismatch draft does not retain producing operations (no double-apply)', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const originalGet = env.store.getFileDocument.bind(env.store)
    let getCalls = 0
    env.store.getFileDocument = async (input) => {
      getCalls += 1
      const res = await originalGet(input)
      if (!res.ok) return res
      if (getCalls === 2) {
        const altered = await env.parseSource('export const altered = 9;\n')
        return { ok: true as const, value: { ...res.value, graph: altered } }
      }
      return res
    }
    const saved = await env.module.saveFile({
      documentId: 'doc-1', baseRevision: 1,
      operations: [
        { kind: 'insertLine', afterLine: 1, text: 'export const inserted = true;' },
        { kind: 'replaceLine', line: 1, text: 'export const a = 2;' }
      ]
    }, env.makeCtx({ tool: 'emerald.file.save', origin: 'human' }))
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect((saved.value as any).verification).toBe('mismatch')
    const draft = env.module.getDraft('doc-1')
    expect(draft).toBeDefined()
    expect(draft!.baseRevision).toBe(2)
    expect(draft!.operations).toEqual([])
    expect(draft!.baseLines).toEqual(['export const a = 2;', 'export const inserted = true;'])
  })

  it('compensates an uncommitted orphan source document on commit failure', async () => {
    const env = makeEnv()
    env.store.seedProject('prj-test', 'Test')
    env.fs.addFile('root-1', 'src/orphan.ts', 'export const o = 1;\n')
    env.store.flags.failCommitAfterCreateOnce = true
    const out = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/orphan.ts' }, env.makeCtx({ tool: 'emerald.file.import', origin: 'human' }))
    expect(!out.ok && out.refusal.name).toBe('EngineUnavailable')
    expect(env.store.docs.size).toBe(0)
    const files = await env.store.listFiles({ wikiId: 'wiki-prj-test', correlationId: CORR })
    if (files.ok) expect(files.value).toEqual([])
    expect(env.store.calls.some((c) => c.op === 'deleteDocument')).toBe(true)
  })

  it('hydration retains actual stored keys so discard deletes the durable record', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const record = JSON.stringify({
      documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, baseLines: ['export const a = 1;'],
      operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }],
      cursor: { line: 1, column: 1 }, state: 'dirty', dirty: true
    })
    env.drafts.map.set('custom-store-key', record)
    const hydrated = await env.module.hydrateDrafts()
    expect(hydrated.ok).toBe(true)
    const discarded = await env.module.discardDraft('doc-1')
    expect(discarded.ok).toBe(true)
    expect(env.drafts.map.has('custom-store-key')).toBe(false)
  })

  it('malformed review filter/snapshot/comment calls refuse with zero mutation', async () => {
    const env = makeEnv()
    const ctx = makeReviewCtx({ tool: 'emerald.review.bulk' })
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ bulkAction: 'approve-all', filter: { status: 'bogus' }, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 1 }, 'ValueOutOfRange'],
      [{ bulkAction: 'approve-all', filter: { evil: 1 }, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 1 }, 'UnknownField'],
      [{ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: -1 }, 'InvalidArgument'],
      [{ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef', 'rev-0123456789abcdef'], expectedCount: 2 }, 'InvalidArgument'],
      [{ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: [], expectedCount: 0 }, 'InvalidArgument'],
      [{ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 1, comment: 42 }, 'InvalidArgument'],
      [{ bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 1, comment: 'x'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS') + 1) }, 'OversizeInput'],
      [{ bulkAction: 'nope', filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 1 }, 'ValueOutOfRange']
    ]
    for (const [args, refusal] of cases) {
      const out = await env.module.reviewBulk(args, ctx)
      expect(!out.ok && out.refusal.name, JSON.stringify(args)).toBe(refusal)
    }
    const single = await env.module.reviewApprove({ reviewId: 'rev-bad', comment: 'x' }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!single.ok && single.refusal.name).toBe('InvalidArgument')
    expect(env.sink.some((r) => r.refusal !== undefined)).toBe(true)
  })

  it('manifest.json stays aligned with manifest.ts canonical tool metadata', () => {
    const json = JSON.parse(readFileSync(resolve(process.cwd(), 'src/modules/emerald-editor/manifest.json'), 'utf8'))
    expect(json.name).toBe('emerald-editor')
    expect(json.tools.length).toBe(EDITOR_MANIFEST.tools.length)
    expect(json.publicTools.length).toBe(EDITOR_MANIFEST.publicTools.length)
    expect(json.services[0]).toMatchObject({ name: 'gnosis', auth: 'host-capability', methods: ['POST'] })
    expect(json.families.map((f: any) => f.root)).toEqual(['emerald-drafts'])
    expect(json.toolCatalog.length).toBe(EDITOR_MANIFEST.toolCatalog.length)
    expect(json.toolCatalog.find((t: any) => t.name === 'emerald.file.save').reviewGated).toBe(true)
    expect(json.toolCatalog.find((t: any) => t.name === 'emerald.review.approve').reviewGated).toBe(false)
  })

  it('client edit persistence seam receives updated drafts', () => {
    const persisted: unknown[] = []
    const client = createEditorClient({
      render: { stage: () => ({ author: () => ({ status: 'accepted' }) }), pane: () => ({ author: () => ({ status: 'accepted' }) }) },
      clock: makeClock(),
      ids: makeIds(),
      persistDraft: (draft) => { persisted.push(draft) }
    })
    client.openDocument({ documentId: 'doc-1', path: 'src/a.ts', revision: 1, language: 'typescript', baseLines: ['const a = 1;'] })
    const out = client.onEditLine({ action: 'edit-line', line: 1, text: 'const a = 2;' })
    expect(out.ok).toBe(true)
    expect(persisted.length).toBe(1)
  })
})
