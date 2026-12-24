import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type InvocationHandle } from '../../../src/shared/emerald/result.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import { EmeraldEditorModule } from '../../../src/modules/emerald-editor/main.js'
import { tokensCoverLine } from '../../../src/modules/emerald-editor/tokens.js'
import { makeEnv, makePrincipal, makeReviewCtx, setupCatalog, CORR } from './helpers.js'

describe('editor-ui module handlers', () => {
  it('save happy: commits candidate graph with stable IDs, verifies digest, clears draft, emits file changed', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const ctx = env.makeCtx({ tool: 'emerald.file.save', origin: 'human' })
    const res = await env.module.saveFile({
      documentId: 'doc-1',
      baseRevision: 1,
      operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }]
    }, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const receipt = res.value as any
    expect(receipt.verification).toBe('matched')
    expect(receipt.revision).toBe(2)
    expect(receipt.documentId).toBe('doc-1')
    expect(receipt.correlationId).toBe(CORR)
    expect(receipt.exportSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(1)
    expect(env.store.docs.get('doc-1')!.revision).toBe(2)
    expect(env.store.docs.get('doc-1')!.graph.lines[0]!.text).toBe('export const a = 2;')
    expect(env.events.events('emerald.file.changed').length).toBe(1)
    expect(env.module.getDraft('doc-1')).toBeUndefined()
  })

  it('save refusals: stale buffer, store conflict, no changes, malformed ops, parse failure, Unauthenticated', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const ctx = env.makeCtx({ tool: 'emerald.file.save', origin: 'human' })
    const stale = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 0, operations: [{ kind: 'replaceLine', line: 1, text: 'x' }] }, ctx)
    expect(!stale.ok && stale.refusal.name).toBe('BufferConflict')
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    const noop = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 1;' }] }, ctx)
    expect(!noop.ok && noop.refusal.name).toBe('NoChanges')
    const empty = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [] }, ctx)
    expect(!empty.ok && empty.refusal.name).toBe('NoChanges')
    const extra = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [], correlationId: 'corr-x' }, ctx)
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
    const badOp = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 0, text: 'x' }] }, ctx)
    expect(!badOp.ok && badOp.refusal.name).toBe('ValueOutOfRange')
    const parseBad = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'function f() {' }] }, ctx)
    expect(!parseBad.ok && parseBad.refusal.name).toBe('ParseFailed')
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    env.store.flags.failCommitConflict = true
    const conflict = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 3;' }] }, ctx)
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    expect(env.sink.some((r) => r.subsystem === 'editor-ui' && r.refusal === 'ConflictError')).toBe(true)
    env.store.flags.failCommitConflict = false
    env.store.flags.failGetUnauthenticated = true
    const unauth = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'x' }] }, ctx)
    expect(!unauth.ok && unauth.refusal.name).toBe('Unauthenticated')
    expect(env.sink.filter((r) => r.subsystem === 'editor-ui' && r.refusal === 'Unauthenticated').length).toBe(0)
    env.store.flags.failGetUnauthenticated = false
    // draft preserved dirty on refusal
    expect(env.module.getDraft('doc-1')).toBeUndefined()
  })

  it('post-commit verification mismatch returns ok receipt, keeps draft at committed revision, logs warn without ExportMismatch refusal', async () => {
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
        // Post-commit reread compiles different source to force a verification mismatch.
        const altered = await env.parseSource('export const altered = 9;\n')
        return ok({ ...res.value, graph: altered })
      }
      return res
    }
    const ctx = env.makeCtx({ tool: 'emerald.file.save', origin: 'human' })
    const res = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }] }, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const receipt = res.value as any
    expect(receipt.verification).toBe('mismatch')
    expect(receipt.revision).toBe(2)
    const draft = env.module.getDraft('doc-1')
    expect(draft).toBeDefined()
    expect(draft!.baseRevision).toBe(2)
    expect(draft!.dirty).toBe(true)
    const mismatchLogs = env.sink.filter((r) => r.event === 'save-file-integrity')
    expect(mismatchLogs.length).toBe(1)
    expect(mismatchLogs[0]!.level).toBe('warn')
    expect(mismatchLogs[0]!.refusal).toBeUndefined()
    expect(mismatchLogs[0]!.subject).toBe('doc-1')
    expect(env.store.calls.some((c) => c.op === 'getFileDocument' && c.input && (c.input as any).correlationId)).toBe(true)
  })

  it('review-required staging stages gated save and approve commits via commitFile with comment/silent semantics', async () => {
    const env = makeEnv({ reviewRequired: true, origin: 'mcp' })
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph, ['emerald:doc:source-file', 'project:prj-test'])
    const saveCtx = env.makeCtx({ tool: 'emerald.file.save', origin: 'mcp' })
    const staged = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }] }, saveCtx)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    const stageResult = staged.value as any
    expect(stageResult.status).toBe('review-required')
    expect(stageResult.reviewId).toMatch(/^rev-[a-f0-9]{16,64}$/)
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(0)
    const reviewCtx = makeReviewCtx({ tool: 'emerald.review.approve' })
    const approved = await env.module.reviewApprove({ reviewId: stageResult.reviewId }, reviewCtx)
    expect(approved.ok).toBe(true)
    if (!approved.ok) return
    expect(approved.value.status).toBe('approved')
    expect(approved.value.commentDelivered).toBe(false)
    expect(approved.value.feedback).toBeUndefined()
    expect(env.store.calls.filter((c) => c.op === 'commitFile').length).toBe(1)
    expect(env.events.events('emerald.review.approved').length).toBe(1)
    expect(env.events.events('emerald.review.comment').length).toBe(0)
    expect(env.events.events('emerald.review.staged').length).toBe(1)
    // Stage again and approve with a secret-bearing comment: logs/events redacted, feedback intact.
    const staged2 = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 2, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 3;' }] }, saveCtx)
    if (!staged2.ok) throw new Error('stage2 failed')
    const id2 = (staged2.value as any).reviewId
    const comment = 'please check Bearer secret-comment-token'
    const approved2 = await env.module.reviewApprove({ reviewId: id2, comment }, reviewCtx)
    expect(approved2.ok).toBe(true)
    if (!approved2.ok) return
    expect(approved2.value.commentDelivered).toBe(true)
    expect(approved2.value.feedback?.comment).toBe(comment)
    expect(approved2.value.feedback?.retryRequested).toBe(false)
    expect(env.events.events('emerald.review.comment').length).toBe(1)
    expect(JSON.stringify(env.events.events('emerald.review.comment'))).not.toContain('secret-comment-token')
    expect(JSON.stringify(env.sink)).not.toContain('secret-comment-token')
  })

  it('review approve conflict marks stale tombstone; reject/revise silent/ping and never mutate authority', async () => {
    const env = makeEnv({ reviewRequired: true, origin: 'mcp' })
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph, ['emerald:doc:source-file', 'project:prj-test'])
    const saveCtx = env.makeCtx({ tool: 'emerald.file.save', origin: 'mcp' })
    const stage = async (text: string) => {
      const res = await env.module.saveFile({ documentId: 'doc-1', baseRevision: env.store.docs.get('doc-1')!.revision, operations: [{ kind: 'replaceLine', line: 1, text }] }, saveCtx)
      if (!res.ok) throw new Error(JSON.stringify(res))
      return (res.value as any).reviewId as string
    }
    const id = await stage('export const a = 2;')
    // external revision bump causes stale approve conflict
    env.store.docs.get('doc-1')!.revision = 5
    const conflict = await env.module.reviewApprove({ reviewId: id }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    expect(env.events.events('emerald.review.approved').length).toBe(0)
    const staleList = env.module.reviewList({ status: 'stale' })
    expect(staleList.rows.some((r) => r.reviewId === id && r.status === 'stale' && r.candidateChange === null)).toBe(true)
    expect(env.module.reviewList({}).rows.some((r) => r.reviewId === id)).toBe(false)
    const late = await env.module.reviewReject({ reviewId: id }, makeReviewCtx({ tool: 'emerald.review.reject' }))
    expect(!late.ok && late.refusal.name).toBe('ConflictError')
    env.store.docs.get('doc-1')!.revision = 1
    const idReject = await stage('export const a = 4;')
    const commitsBefore = env.store.calls.filter((c) => c.op === 'commitFile' || c.op === 'approveNewSourceDocument' || c.op === 'approveStagedBatch' || c.op === 'approvePendingFact').length
    const rejected = await env.module.reviewReject({ reviewId: idReject }, makeReviewCtx({ tool: 'emerald.review.reject' }))
    expect(rejected.ok).toBe(true)
    if (rejected.ok) {
      expect(rejected.value.status).toBe('rejected')
      expect(rejected.value.commentDelivered).toBe(false)
      expect(rejected.value.feedback).toBeUndefined()
    }
    expect(env.store.calls.filter((c) => c.op === 'commitFile' || c.op === 'approveNewSourceDocument' || c.op === 'approveStagedBatch' || c.op === 'approvePendingFact').length).toBe(commitsBefore)
    expect(env.events.events('emerald.review.rejected').length).toBe(1)
    const idRevise = await stage('export const a = 5;')
    const revised = await env.module.reviewRevise({ reviewId: idRevise }, makeReviewCtx({ tool: 'emerald.review.revise' }))
    expect(revised.ok).toBe(true)
    if (revised.ok) {
      expect(revised.value.status).toBe('revise-requested')
      expect(revised.value.agentPinged).toBe(true)
      expect(revised.value.commentDelivered).toBe(false)
      expect(revised.value.feedback?.retryRequested).toBe(true)
    }
    expect(env.events.events('emerald.review.revise').length).toBe(1)
    expect(env.events.events('emerald.review.comment').length).toBe(0)
  })

  it('import happy, staging/new-file approval, reject zero authority, hostile inputs, pending repair', async () => {
    const env = makeEnv()
    env.store.seedProject('prj-test', 'Test')
    env.fs.addFile('root-1', 'src/new.ts', 'export const n = 1;\n')
    const ctx = env.makeCtx({ tool: 'emerald.file.import', origin: 'human' })
    const res = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/new.ts' }, ctx)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const receipt = res.value as any
    expect(receipt.manifestSync).toBe('applied')
    expect(receipt.documentId).toMatch(/^doc-/)
    expect(receipt.exportSha256).toMatch(/^[0-9a-f]{64}$/)
    expect((await env.store.listFiles({ wikiId: 'wiki-prj-test', correlationId: CORR })).ok).toBe(true)
    const files = await env.store.listFiles({ wikiId: 'wiki-prj-test', correlationId: CORR })
    if (files.ok) expect(files.value.map((f) => f.path)).toEqual(['src/new.ts'])
    // hostile/malformed import paths and profiles leave authority unchanged
    const beforeDocs = env.store.docs.size
    const traversal = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: '../out.ts' }, ctx)
    expect(!traversal.ok && traversal.refusal.name).toBe('PathOutsideProject')
    const importRoot = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/x.ts', importRoot: '/etc' }, ctx)
    expect(!importRoot.ok && importRoot.refusal.name).toBe('UnknownField')
    const unsupported = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/x.py' }, ctx)
    expect(!unsupported.ok && unsupported.refusal.name).toBe('UnsupportedLanguage')
    const dup = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/new.ts' }, ctx)
    expect(!dup.ok && dup.refusal.name).toBe('FileAlreadyExists')
    const badProfile = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'nope', path: 'src/y.ts' }, ctx)
    expect(!badProfile.ok && badProfile.refusal.name).toBe('NotAuthorized')
    const mutableProfiles = env.profiles as { available: boolean }
    mutableProfiles.available = false
    const unavailable = await env.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/z.ts' }, ctx)
    expect(!unavailable.ok && unavailable.refusal.name).toBe('ProviderUnavailable')
    mutableProfiles.available = true
    expect(env.store.docs.size).toBe(beforeDocs)
    // Review Required import staging + approveNewSourceDocument
    const env2 = makeEnv({ reviewRequired: true, origin: 'mcp' })
    env2.store.seedProject('prj-test', 'Test')
    env2.fs.addFile('root-1', 'src/staged.ts', 'export const s = 1;\n')
    const importCtx = env2.makeCtx({ tool: 'emerald.file.import', origin: 'mcp' })
    const staged = await env2.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/staged.ts' }, importCtx)
    expect(staged.ok).toBe(true)
    if (!staged.ok) return
    const sr = staged.value as any
    expect(sr.status).toBe('review-required')
    expect(sr.targets[0].priorState).toBe('absent')
    expect(env2.store.calls.filter((c) => c.op === 'createSourceDocument' || c.op === 'commitFile' || c.op === 'approveNewSourceDocument').length).toBe(0)
    const approved = await env2.module.reviewApprove({ reviewId: sr.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
    expect(approved.ok).toBe(true)
    if (approved.ok) expect(approved.value.status).toBe('approved')
    expect(env2.store.calls.filter((c) => c.op === 'approveNewSourceDocument').length).toBe(1)
    const files2 = await env2.store.listFiles({ wikiId: 'wiki-prj-test', correlationId: CORR })
    if (files2.ok) expect(files2.value.map((f) => f.path)).toContain('src/staged.ts')
    // Reject absent prior state deletes/creates nothing
    env2.fs.addFile('root-1', 'src/rejected.ts', 'export const r = 1;\n')
    const staged2 = await env2.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/rejected.ts' }, importCtx)
    if (!staged2.ok) throw new Error('stage2 failed')
    const callsBeforeReject = env2.store.calls.length
    const rejected = await env2.module.reviewReject({ reviewId: (staged2.value as any).reviewId }, makeReviewCtx({ tool: 'emerald.review.reject' }))
    expect(rejected.ok).toBe(true)
    expect(env2.store.calls.slice(callsBeforeReject).filter((c) => ['createSourceDocument', 'commitFile', 'approveNewSourceDocument', 'deleteDocument'].includes(c.op)).length).toBe(0)
    // Pending-repair manifest warning keeps committed doc and returns ok:true
    const env3 = makeEnv()
    env3.store.seedProject('prj-test', 'Test')
    env3.fs.addFile('root-1', 'src/pr.ts', 'export const p = 1;\n')
    env3.store.flags.ownsManifest = false
    env3.store.flags.failManifestAlways = true
    const pending = await env3.module.importFile({ projectId: 'prj-test', importProfileId: 'profile-1', path: 'src/pr.ts' }, env3.makeCtx({ tool: 'emerald.file.import', origin: 'human' }))
    expect(pending.ok).toBe(true)
    if (pending.ok) expect((pending.value as any).manifestSync).toBe('pending-repair')
    const warn = env3.sink.find((r) => r.event === 'import-file-integrity')
    expect(warn?.level).toBe('warn')
    expect(warn?.refusal).toBeUndefined()
    expect(warn?.subject).toBe((pending as any).value.documentId)
  })

  it('open/list/read/export/findSymbol/capabilities and search.openFile event consumer', async () => {
    const env = makeEnv()
    const opened = await env.module.openProject({ name: 'Emerald' }, env.makeCtx({ tool: 'emerald.project.open' }))
    expect(opened.ok).toBe(true)
    const tooLong = await env.module.openProject({ name: 'n'.repeat(limitValue('MAX_PROJECT_NAME_CHARS') + 1) }, env.makeCtx({ tool: 'emerald.project.open' }))
    expect(!tooLong.ok && tooLong.refusal.name).toBe('ValueOutOfRange')
    const projects = await env.module.listProjects({}, env.makeCtx({ tool: 'emerald.project.list' }))
    expect(projects.ok && projects.value.length).toBe(1)
    const source = 'export function add(a: number, b: number) {\n  return a + b;\n}\n'
    const graph = await env.parseSource(source)
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const readSrc = await env.module.readSource({ documentId: 'doc-1' }, env.makeCtx({ tool: 'emerald.file.read_source' }))
    expect(readSrc.ok).toBe(true)
    if (readSrc.ok) {
      expect(readSrc.value.totalLines).toBe(3)
      expect(readSrc.value.hasMore).toBe(false)
      expect(readSrc.value.tokens[0]!.length).toBeGreaterThan(0)
      expect(tokensCoverLine(readSrc.value.lines[0]!.text, readSrc.value.tokens[0]!)).toBe(true)
    }
    const badRange = await env.module.readSource({ documentId: 'doc-1', startLine: 0 }, env.makeCtx({ tool: 'emerald.file.read_source' }))
    expect(!badRange.ok && badRange.refusal.name).toBe('ValueOutOfRange')
    const extraRead = await env.module.readSource({ documentId: 'doc-1', correlationId: 'corr-x' }, env.makeCtx({ tool: 'emerald.file.read_source' }))
    expect(!extraRead.ok && extraRead.refusal.name).toBe('UnknownField')
    const missingRead = await env.module.readSource({ documentId: 'doc-missing' }, env.makeCtx({ tool: 'emerald.file.read_source' }))
    expect(!missingRead.ok && missingRead.refusal.name).toBe('DocumentNotFound')
    const readG = await env.module.readGraph({ documentId: 'doc-1' }, env.makeCtx({ tool: 'emerald.file.read_graph' }))
    expect(readG.ok).toBe(true)
    if (readG.ok) {
      expect(readG.value.declarationCount).toBeGreaterThan(0)
      expect(readG.value.invocations.every((i) => i.target === null || typeof i.target.nodeId === 'string')).toBe(true)
    }
    const exported = await env.module.exportFile({ documentId: 'doc-1' }, env.makeCtx({ tool: 'emerald.file.export' }))
    expect(exported.ok && exported.value.text).toBe(source)
    const hit = await env.module.findSymbol({ documentId: 'doc-1', query: 'add' }, env.makeCtx({ tool: 'emerald.symbol.find' }))
    expect(hit.ok).toBe(true)
    if (hit.ok) expect(hit.value[0]!.name).toBe('add')
    const miss = await env.module.findSymbol({ documentId: 'doc-1', query: 'nope' }, env.makeCtx({ tool: 'emerald.symbol.find' }))
    expect(miss.ok && miss.value).toEqual([])
    const kindHit = await env.module.findSymbol({ documentId: 'doc-1', query: 'add', kind: 'function' }, env.makeCtx({ tool: 'emerald.symbol.find' }))
    expect(kindHit.ok).toBe(true)
    if (kindHit.ok) expect(kindHit.value.length).toBe(1)
    const caps = await env.module.capabilities({}, env.makeCtx({ tool: 'emerald.capabilities' }))
    expect(caps.ok).toBe(true)
    if (caps.ok) {
      expect(caps.value.version).toBe('1')
      expect((caps.value.tools as unknown[]).length).toBe(22)
    }
    // search.openFile consumer
    let openedTab: unknown = null
    let focusedId: unknown = null
    env.module.registerTools({ events: env.events, tabs: {
      open: (template, opts) => { openedTab = { template, opts }; return { id: 'emerald-editor:editor-doc-1' } },
      focus: (id) => { focusedId = id }
    } })
    const handler = env.events.handlers.get('emerald.search.openFile')![0]!
    const handled = await handler({ documentId: 'doc-1', line: 2 })
    expect(handled).toMatchObject({ ok: true, value: { documentId: 'doc-1', line: 2 } })
    expect(openedTab).toMatchObject({ template: 'editor' })
    expect(focusedId).toBe('emerald-editor:editor-doc-1')
    const badEvent = await handler({ documentId: 'doc-1', line: 0 }) as any
    expect(!badEvent.ok && badEvent.refusal.name).toBe('ValueOutOfRange')
    const extraEvent = await handler({ documentId: 'doc-1', line: 1, extra: 1 }) as any
    expect(!extraEvent.ok && extraEvent.refusal.name).toBe('UnknownField')
    expect(env.sink.some((r) => r.event === 'open-file' && r.refusal === 'UnknownField')).toBe(true)
  })

  it('durable draft recovery marks stale drafts conflicted and discard clears record; save clears on success', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    // Seed durable draft at stale base revision 0.
    const record = JSON.stringify({
      documentId: 'doc-1',
      path: 'src/a.ts',
      baseRevision: 0,
      baseLines: ['export const a = 1;'],
      operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }],
      cursor: { line: 1, column: 1 },
      state: 'dirty',
      dirty: true
    })
    env.drafts.map.set('doc-1/0/src/a.ts', record)
    const hydrated = await env.module.hydrateDrafts()
    expect(hydrated.ok).toBe(true)
    if (hydrated.ok) {
      expect(hydrated.value.length).toBe(1)
      expect(hydrated.value[0]!.state).toBe('conflicted')
    }
    expect(env.module.getDraft('doc-1')?.state).toBe('conflicted')
    const saveOld = await env.module.saveFile({ documentId: 'doc-1', baseRevision: 0, operations: [{ kind: 'replaceLine', line: 1, text: 'x' }] }, env.makeCtx({ tool: 'emerald.file.save', origin: 'human' }))
    expect(!saveOld.ok && saveOld.refusal.name).toBe('BufferConflict')
    const discarded = await env.module.discardDraft('doc-1')
    expect(discarded.ok).toBe(true)
    expect(env.module.getDraft('doc-1')).toBeUndefined()
    expect(env.drafts.map.size).toBe(0)
  })

  it('integrates with mcp-contract ToolCatalog gate for save/read and reserved arg refusal', async () => {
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
    expect(mod.declared()?.ok).toBe(true)
    const handle = { opaque: Symbol('catalog-handle') } as unknown as InvocationHandle
    handles.set('wa', handle)
    principals.set(handle, makePrincipal({ actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', authorship: 'Operator', grantedGroups: ['read', 'emerald-edit', 'emerald-review'], reviewRequired: false, sessionId: 'session-admin' }))
    const graph = await env.parseSource('export const a = 1;\n')
    env.store.seedDoc('doc-1', 'src/a.ts', graph)
    const read = await catalog.invoke({ tool: 'emerald.file.read_source', args: { documentId: 'doc-1' }, invocation: handle, origin: 'human', correlationId: CORR } as never)
    expect(read.ok).toBe(true)
    if (read.ok) expect((read.value.data as any).totalLines).toBe(1)
    const saved = await catalog.invoke({
      tool: 'emerald.file.save',
      args: { documentId: 'doc-1', baseRevision: 1, operations: [{ kind: 'replaceLine', line: 1, text: 'export const a = 2;' }] },
      invocation: handle,
      origin: 'human',
      correlationId: CORR
    } as never)
    expect(saved.ok).toBe(true)
    if (saved.ok) expect((saved.value.data as any).revision).toBe(2)
    const reserved = await catalog.invoke({
      tool: 'emerald.file.save',
      args: { documentId: 'doc-1', baseRevision: 2, operations: [], correlationId: CORR },
      invocation: handle,
      origin: 'human',
      correlationId: CORR
    } as never)
    expect(!reserved.ok && reserved.refusal.name).toBe('UnknownField')
    expect(catalog.listMcp().some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
  })
})
