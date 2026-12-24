import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import type { CodeStorePort, FileDocumentView, FileSummary, ProjectHandle, SourceFileGraph } from '../../../src/shared/emerald/ports.js'
import { GIT_ABSENT_GRAPH_HASH, gitPendingDocumentId, type GitProfileRecord } from '../../../src/shared/emerald/git.js'
import { validateGitReviewStageRequest, validateReviewTargetsForGitCandidate } from '../../../src/shared/emerald/review.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { FakeGitPort } from '../../../tests/harness/git-fakes.js'
import {
  createStaticProfileCatalog,
  GitProfileResolver,
  withComputedProfileVersion
} from '../../../src/modules/emerald-git/profiles.js'
import { ProfileLockManagerImpl } from '../../../src/modules/emerald-git/locks.js'
import { InMemoryGitPreviewStore } from '../../../src/modules/emerald-git/preview-store.js'
import { EmeraldGitModule } from '../../../src/modules/emerald-git/main.js'
import { GitReviewStageClient } from '../../../src/modules/emerald-git/review-stage-client.js'

const CORR = 'corr-00000001'
const REQ = 'req-00000001'
const FIXED_NOW = '2026-01-01T00:00:00.000Z'
const clock = { now: () => FIXED_NOW }
const ctx = { correlationId: CORR }
const fixedRandom = (n: number): Uint8Array => new Uint8Array(n).fill(0xcd)
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

function temp(prefix: string): string { return mkdtempSync(path.join(os.tmpdir(), `emerald-${prefix}-`)) }
function makeRoot(): string {
  const root = temp('sync-root')
  mkdirSync(path.join(root, '.git'), { recursive: true })
  writeFileSync(path.join(root, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  return root
}
function makeProfile(overrides: Partial<GitProfileRecord> = {}): GitProfileRecord {
  return withComputedProfileVersion({
    profileId: 'gitp-alpha', label: 'Alpha', projectId: 'prj-emerald', readOnly: false,
    worktreeRootRef: 'root-ref-1', allowedPathPrefixes: ['src'], allowedExtensions: ['.ts', '.js'], excludePaths: [],
    approvedBy: 'operator', approvedAt: FIXED_NOW, ...overrides
  } as any) as GitProfileRecord
}

interface DocSeed { path: string; documentId: string; text: string; revision: number; title?: string; tags?: string[] }

async function makeStore(seeds: DocSeed[], manifestRevision = 5) {
  const ports = createCodeGraphPort({ clock })
  const docs = new Map<string, FileDocumentView>()
  const summaries: FileSummary[] = []
  const counts: Record<string, number> = {}
  for (const s of seeds) {
    const parsed = await parseFile({ path: s.path, language: s.path.endsWith('.js') ? 'javascript' : 'typescript', text: s.text, correlationId: CORR }, { clock })
    if (!parsed.ok) throw new Error('fixture parse failed: ' + JSON.stringify(parsed.refusal))
    const validated = ports.validateGraph({ graph: parsed.value, correlationId: CORR })
    if (!validated.ok) throw new Error('fixture validate failed')
    const graph = validated.value.graph
    const contentHash = graph.file.contentHash
    docs.set(s.documentId, {
      documentId: s.documentId, revision: s.revision, title: s.title ?? s.path, tags: s.tags ?? ['project:emerald'],
      graph, contentHash
    })
    summaries.push({ path: s.path, documentId: s.documentId, language: graph.file.language, contentHash, revision: s.revision })
  }
  const project: ProjectHandle = { projectId: 'prj-emerald', wikiId: 'wiki-1', manifestDocumentId: 'doc-manifest', revision: manifestRevision, name: 'Emerald' }
  const store: any = {
    counts,
    getProject: async (input: any) => { counts.getProject = (counts.getProject ?? 0) + 1; return input.projectId === project.projectId ? ok(project) : refuse('ProjectNotFound', input) },
    listFiles: async (input: any) => { counts.listFiles = (counts.listFiles ?? 0) + 1; return input.wikiId === 'wiki-1' ? ok(summaries) : refuse('ProjectNotFound', input) },
    getFileDocuments: async (input: any) => { counts.getFileDocuments = (counts.getFileDocuments ?? 0) + 1; return ok(input.documentIds.map((id: string) => docs.get(id)).filter(Boolean)) },
    getFileDocument: async (input: any) => { counts.getFileDocument = (counts.getFileDocument ?? 0) + 1; const d = docs.get(input.documentId); return d ? ok(d) : refuse('DocumentNotFound', input) },
    getFencedFileDocument: async () => refuse('DocumentNotFound', ctx),
    readDocumentNode: async () => refuse('DocumentNotFound', ctx),
    subscribeChanges: async () => ok({ cursor: '0', events: [] })
  }
  return { store, ports, docs, summaries, project }
}

function compileText(ports: ReturnType<typeof createCodeGraphPort>, graph: SourceFileGraph): { text: string; sha: string } {
  const v = ports.validateGraph({ graph, correlationId: CORR })
  if (!v.ok) throw new Error('validate')
  const c = ports.compileExport({ graph: v.value.graph, revision: 1, correlationId: CORR })
  if (!c.ok) throw new Error('compile')
  return { text: c.value.text, sha: sha(c.value.text) }
}

class FakeReviewBus {
  readonly requests: any[] = []
  readonly replies: any[] = []
  private readonly listeners = new Map<string, Array<(...args: any[]) => any>>()
  private seq = 0
  refusalFor?: (index: number, payload: any) => any
  dropFirst?: boolean
  on(name: string, handler: (...args: any[]) => any): () => void {
    const arr = this.listeners.get(name) ?? []
    arr.push(handler); this.listeners.set(name, arr)
    return () => { const i = arr.indexOf(handler); if (i >= 0) arr.splice(i, 1) }
  }
  emit(name: string, data: any, opts?: any): void {
    if (name === 'emerald.git.changed') {
      this.replies.push({ changed: data, opts })
      return
    }
    if (name === 'emerald.review.stageRequest') {
      const idx = this.requests.length
      this.requests.push(data)
      if (this.dropFirst === true && idx === 0) return
      const refusal = this.refusalFor?.(idx, data)
      setTimeout(() => {
        let reply: any
        if (refusal) {
          reply = { ok: false, status: 'refused', refusal: { name: refusal.name, field: refusal.field ?? '/stage', subject: refusal.subject ?? 'stage', detail: refusal.detail ?? 'refused', correlationId: data.correlationId }, correlationId: data.correlationId, requestId: data.requestId }
        } else {
          const reviewId = 'rev-' + sha(data.requestId ?? String(idx)).slice(0, 16)
          reply = {
            ok: true, status: 'review-required', reviewId,
            highlights: data.target.map((t: any) => ({ documentId: t.documentId, ...(t.path !== undefined ? { path: t.path } : {}), ranges: t.highlightRanges })),
            targets: data.target,
            expiresAt: data.expiresAt,
            correlationId: data.correlationId,
            requestId: data.requestId
          }
        }
        for (const h of [...(this.listeners.get('emerald.review.stageReply') ?? [])]) h(reply)
      }, 0)
    }
  }
  subscribe(name: string, handler: (...args: any[]) => any): () => void { return this.on(name, handler) }
}

function makeToolCtx(overrides: Record<string, unknown> = {}): any {
  return {
    principal: 'window-admin', actor: 'window-admin', authorship: 'Operator', roles: ['admin'], kind: 'human',
    transport: 'window', origin: 'human', correlationId: CORR, requestId: REQ, tool: 'emerald.git.export_preview', at: FIXED_NOW,
    invocation: {}, review: { policyEnabled: false, reviewGated: false, stageRequired: false, explicitHumanStaging: false, allowSameHumanApproval: false, appliesToActions: ['approve', 'approve-all'], actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.git.export_preview', correlationId: CORR } },
    ...overrides
  }
}

async function makeSyncEnv(opts: { docs: DocSeed[]; readOnly?: boolean; port?: FakeGitPort; bus?: FakeReviewBus; stage?: any; profileOverrides?: Partial<GitProfileRecord>; limits?: Record<string, number> } = { docs: [] }) {
  const root = makeRoot()
  const profile = makeProfile({ readOnly: opts.readOnly === true, ...(opts.profileOverrides ?? {}) })
  const profiles = createStaticProfileCatalog([profile])
  const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: (ref, c) => ref === 'root-ref-1' ? ok(root) : refuse('GitProfileNotFound', c) })
  const port = opts.port ?? new FakeGitPort()
  const bus = opts.bus ?? new FakeReviewBus()
  const logs: any[] = []
  const previews = new InMemoryGitPreviewStore()
  const locks = new ProfileLockManagerImpl()
  const { store, ports } = await makeStore(opts.docs)
  const catalog = { declare: () => ok({ module: 'emerald-git', entries: [], mcpEntries: [] }) }
  const mod = new EmeraldGitModule({
    port, store, graph: ports, catalog: catalog as any, profiles, rootResolver: resolver, locks, previews,
    events: bus as any, clock, logger: { write: (r: any) => logs.push(r) } as any, randomBytes: fixedRandom,
    ...(opts.stage ? { stage: opts.stage } : {}),
    ...(opts.limits ? { limits: opts.limits } : {})
  })
  return { root, profile, profiles, resolver, port, bus, logs, previews, locks, store, ports, mod }
}

describe('git export sync', () => {
  it('previews deterministic plan/hash/token, applies guarded per-file writes, verifies post-write, emits narrowed event, and consumes token', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 3 }] })
    const parsed = await parseFile({ path: 'src/a.ts', language: 'typescript', text: 'export const a = 1;\n', correlationId: CORR }, { clock })
    if (!parsed.ok) throw new Error('parse')
    const expected = compileText(env.ports, parsed.value)
    const preview = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(preview.ok, JSON.stringify(preview)).toBe(true)
    if (!preview.ok) return
    expect(preview.value.profileVersion).toBe(env.profile.profileVersion)
    expect(preview.value.planHash).toMatch(/^[0-9a-f]{64}$/)
    expect(preview.value.previewToken).toBe('cd'.repeat(32))
    expect(preview.value.items).toHaveLength(1)
    expect(preview.value.items[0]).toMatchObject({ path: 'src/a.ts', documentId: 'doc-a', baseRevision: 3, exportSha256: expected.sha, action: 'create' })
    expect(preview.value.expiresAt).toBe(new Date(Date.parse(FIXED_NOW) + limitValue('MAX_GIT_PREVIEW_AGE_MS')).toISOString())
    expect(env.previews.size()).toBe(1)
    const apply = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(apply.ok, JSON.stringify(apply)).toBe(true)
    if (!apply.ok) return
    expect(apply.value).toMatchObject({ profileId: 'gitp-alpha', projectId: 'prj-emerald', writtenPaths: ['src/a.ts'], unchangedPaths: [], gnosisAuthorityMutated: false, correlationId: CORR })
    expect(JSON.stringify(apply.value)).not.toContain(preview.value.previewToken)
    expect(env.port.writes).toEqual([{ path: 'src/a.ts', text: expected.text, guard: { kind: 'absent' } }])
    const changed = env.bus.replies.filter((r) => r.changed)
    expect(changed).toHaveLength(1)
    expect(changed[0].changed).toMatchObject({ event: 'emerald.git.changed', operation: 'export-apply', changedCount: 1, profileId: 'gitp-alpha', projectId: 'prj-emerald' })
    expect(changed[0].opts?.quiet).toBe(true)
    expect(Object.keys(changed[0].changed).sort()).toEqual(['at', 'changedCount', 'correlationId', 'event', 'operation', 'profileId', 'projectId', 'requestId'])
    // replay token refused
    const replay = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
    // no mutating store ops beyond read-only
    expect(env.store.counts.getProject).toBeGreaterThanOrEqual(2)
    expect(Object.keys(env.store.counts).sort()).toEqual(['getFileDocuments', 'getProject', 'listFiles'])
  })

  it('returns NoChanges when worktree already matches, refuses dirty targets, and handles drift/failure with token consume and no writes', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 3 }] })
    const parsed = await parseFile({ path: 'src/a.ts', language: 'typescript', text: 'export const a = 1;\n', correlationId: CORR }, { clock })
    if (!parsed.ok) throw new Error('parse')
    const expected = compileText(env.ports, parsed.value)
    env.port.setFile('src/a.ts', expected.text)
    const noChanges = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(!noChanges.ok && noChanges.refusal.name).toBe('NoChanges')
    expect(env.previews.size()).toBe(0)
    // dirty target
    env.port.files.clear()
    env.port.statusEntries = [{ path: 'src/a.ts', indexStatus: 'unmodified', worktreeStatus: 'modified', conflict: false }]
    const dirty = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(!dirty.ok && dirty.refusal.name).toBe('GitWorktreeDirty')
    // drift after preview: mutate store doc revision before apply
    env.port.statusEntries = []
    const preview = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    env.store.listFiles = async () => ok((await Promise.resolve({ summaries: [] as any[] })).summaries as any)
    // instead mutate fake docs by changing port state to create unexpected content drift
    env.port.setFile('src/a.ts', 'changed externally')
    const drift = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!drift.ok && drift.refusal.name).toBe('ConflictError')
    expect(env.port.writes).toHaveLength(0)
    // token consumed after drift
    const replay = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
  })

  it('emits bounded partial changed event and logs writtenCount after a later write failure', async () => {
    const env = await makeSyncEnv({ docs: [
      { path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 },
      { path: 'src/b.ts', documentId: 'doc-b', text: 'export const b = 2;\n', revision: 1 }
    ] })
    const preview = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    let writes = 0
    const originalWrite = env.port.writeFile.bind(env.port)
    env.port.writeFile = async (input: any) => {
      writes += 1
      if (writes === 2) return refuse('ProviderError', input, { subject: input.profileId, field: '/write', detail: 'injected write failure' })
      return originalWrite(input)
    }
    const apply = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!apply.ok && apply.refusal.name).toBe('ProviderError')
    expect((apply as any).writtenCount).toBe(1)
    const changed = env.bus.replies.filter((r) => r.changed)
    expect(changed).toHaveLength(1)
    expect(changed[0].changed).toMatchObject({ operation: 'export-apply', changedCount: 1 })
    // handler logs partial failure with bounded writtenCount
    expect(env.logs.some((l) => l.refusal === 'ProviderError' && String(l.detail).includes('writtenCount=1') && l.subsystem === 'git-management')).toBe(true)
    expect(env.port.writes).toHaveLength(1)
  })

  it('refuses readOnly mutating apply after token consume', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }], readOnly: true })
    const preview = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const apply = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!apply.ok && apply.refusal.name).toBe('ReadOnlyProject')
    expect(env.port.writes).toHaveLength(0)
  })
})

describe('git import sync and review staging', () => {
  it('classifies add/modify/delete with public code-graph helpers, stages homogeneous exact shared items, and never mutates Git/Gnosis', async () => {
    const env = await makeSyncEnv({ docs: [
      { path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 2 },
      { path: 'src/c.ts', documentId: 'doc-c', text: 'export const c = 3;\n', revision: 4 },
      { path: 'src/u.ts', documentId: 'doc-u', text: 'export const u = 0;\n', revision: 1 }
    ] })
    const parsedA = await parseFile({ path: 'src/a.ts', language: 'typescript', text: 'export const a = 1;\n', correlationId: CORR }, { clock })
    if (!parsedA.ok) throw new Error('parse')
    const compiledA = compileText(env.ports, parsedA.value)
    const parsedU = await parseFile({ path: 'src/u.ts', language: 'typescript', text: 'export const u = 0;\n', correlationId: CORR }, { clock })
    if (!parsedU.ok) throw new Error('parse')
    const compiledU = compileText(env.ports, parsedU.value)
    env.port.setFile('src/a.ts', 'export const a = 42;\n')
    env.port.setFile('src/u.ts', compiledU.text)
    env.port.setFile('src/new.ts', 'export const n = 7;\n')
    const preview = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(preview.ok, JSON.stringify(preview)).toBe(true)
    if (!preview.ok) return
    expect(preview.value.previewToken).toBe('cd'.repeat(32))
    expect(preview.value.items.map((i) => [i.classification, i.path])).toEqual([
      ['modify', 'src/a.ts'], ['delete', 'src/c.ts'], ['add', 'src/new.ts']
    ])
    expect(preview.value.conflicts).toEqual([])
    const apply = await env.mod.importApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(apply.ok, JSON.stringify(apply)).toBe(true)
    if (!apply.ok) return
    expect(apply.value).toMatchObject({ status: 'review-required', profileId: 'gitp-alpha', projectId: 'prj-emerald', stagedCount: 3, zeroAuthorityMutation: true, correlationId: CORR })
    expect(env.port.writes).toHaveLength(0)
    expect(Object.keys(env.store.counts).sort()).toEqual(['getFileDocuments', 'getProject', 'listFiles'])
    expect(env.bus.requests).toHaveLength(3)
    const [modReq, addReq, delReq] = env.bus.requests
    for (const req of env.bus.requests) {
      expect(req).not.toHaveProperty('kind')
      expect(req).not.toHaveProperty('tool')
      expect(req).not.toHaveProperty('delivery')
      expect(req).not.toHaveProperty('invocation')
      expect(req.actingAgent.tool).toBe('emerald.git.import_apply')
      expect(req.origin).toBe('human')
      expect(req.requestId).toMatch(/^git-stage\.[0-9a-f]{16}\.\d+\.[0-9a-f]{16}$/)
      const validated = validateGitReviewStageRequest(req, ctx)
      expect(validated.ok, JSON.stringify(validated)).toBe(true)
    }
    expect(modReq.requestId).toBe('git-stage.' + preview.value.planHash.slice(0, 16) + '.0.' + sha('src/a.ts').slice(0, 16))
    expect(addReq.requestId).toBe('git-stage.' + preview.value.planHash.slice(0, 16) + '.1.' + sha('src/new.ts').slice(0, 16))
    expect(delReq.requestId).toBe('git-stage.' + preview.value.planHash.slice(0, 16) + '.2.' + sha('src/c.ts').slice(0, 16))
    // modify candidate exact shape
    expect(modReq.candidateChange.candidateKind).toBe('git-import-modify')
    expect(Object.keys(modReq.candidateChange).sort()).toEqual(['candidateKind', 'files', 'profileId', 'projectId'])
    expect(Object.keys(modReq.candidateChange.files[0]).sort()).toEqual(['baseRevision', 'candidateGraph', 'candidateGraphHash', 'documentId', 'graphHash', 'path'])
    expect(modReq.target[0]).toMatchObject({ changeKind: 'modify', priorState: 'existing', path: 'src/a.ts', documentId: 'doc-a', baseRevision: 2 })
    expect(modReq.target[0]).not.toHaveProperty('manifestBaseRevision')
    // add candidate/target sentinels
    expect(addReq.candidateChange).toMatchObject({ candidateKind: 'git-import-add', path: 'src/new.ts', language: 'typescript', tags: [], manifestBaseRevision: 5 })
    expect(addReq.target[0]).toMatchObject({ documentId: gitPendingDocumentId('prj-emerald', 'src/new.ts'), path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, priorState: 'absent', changeKind: 'add' })
    expect(addReq.target[0]).not.toHaveProperty('manifestBaseRevision')
    // delete candidate/target sentinels
    expect(delReq.candidateChange).toMatchObject({ candidateKind: 'git-import-delete', path: 'src/c.ts', documentId: 'doc-c', baseRevision: 4, candidateGraphHash: GIT_ABSENT_GRAPH_HASH, manifestBaseRevision: 5 })
    expect(delReq.candidateChange).not.toHaveProperty('candidateGraph')
    expect(delReq.target[0]).toMatchObject({ changeKind: 'delete', priorState: 'existing', candidateGraphHash: GIT_ABSENT_GRAPH_HASH, manifestBaseRevision: 5, highlightRanges: [] })
    expect(apply.value.items.map((i) => i.candidateKind)).toEqual(['git-import-modify', 'git-import-add', 'git-import-delete'])
    // replay token
    const replay = await env.mod.importApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
  })

  it('refuses truncated enumeration, conflicts, drift, and editor refusal with honest partial state and no GM duplicate log', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }], profileOverrides: { allowedExtensions: ['.ts', '.js', '.py'] } })
    env.port.setFile('src/bad.py', 'print(1)\n')
    env.port.setFile('src/a.ts', 'export const a = 2;\n')
    const conflictPreview = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(conflictPreview.ok).toBe(true)
    if (!conflictPreview.ok) return
    expect(conflictPreview.value.conflicts).toContainEqual({ path: 'src/bad.py', kind: 'unsupported' })
    const conflictApply = await env.mod.importApply({ previewToken: conflictPreview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(!conflictApply.ok && conflictApply.refusal.name).toBe('ConflictError')
    expect(env.bus.requests).toHaveLength(0)
    // truncated -> OversizeInput before any token/classification
    env.port.files.delete('src/bad.py')
    env.port.listTruncated = true
    const trunc = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(!trunc.ok && trunc.refusal.name).toBe('OversizeInput')
    env.port.listTruncated = false
    // editor refusal on second item -> stop, prior item remains pending, no GM duplicate log
    env.port.setFile('src/new.ts', 'export const n = 1;\n')
    env.bus.refusalFor = (idx) => idx === 1 ? { name: 'OversizeInput', subject: 'MAX_PENDING_REVIEWS', field: 'pendingReviews', detail: 'queue full' } : undefined
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const logsBefore = env.logs.length
    const out = await env.mod.importApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(!out.ok && out.refusal.name).toBe('OversizeInput')
    expect(env.bus.requests).toHaveLength(2)
    expect(env.logs.length).toBe(logsBefore)
    // drift before apply
    env.bus.refusalFor = undefined
    const p2 = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(p2.ok).toBe(true)
    if (!p2.ok) return
    env.port.setFile('src/a.ts', 'export const a = 3;\n')
    const drift = await env.mod.importApply({ previewToken: p2.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(!drift.ok && drift.refusal.name).toBe('ConflictError')
  })

  it('retries the same deterministic requestId/correlation/payload after a lost reply and fails with InternalError after bounded retries', async () => {
    const bus = new FakeReviewBus()
    const stage = new GitReviewStageClient({ events: bus as any, clock, timeoutMs: 10, retries: 1 })
    const env = await makeSyncEnv({
      docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }],
      bus,
      stage
    })
    env.port.setFile('src/a.ts', 'export const a = 9;\n')
    bus.dropFirst = true
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const out = await env.mod.importApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(out.ok, JSON.stringify(out)).toBe(true)
    expect(bus.requests).toHaveLength(2)
    expect(bus.requests[1].requestId).toBe(bus.requests[0].requestId)
    expect(bus.requests[1].correlationId).toBe(bus.requests[0].correlationId)
    expect(canonicalJsonString(bus.requests[1])).toBe(canonicalJsonString(bus.requests[0]))
    // now all replies dropped -> bounded retries then GM local InternalError logged once
    bus.dropFirst = false
    const alwaysDrop = new FakeReviewBus()
    const origEmit = alwaysDrop.emit.bind(alwaysDrop)
    alwaysDrop.emit = ((name: string, data: any, opts?: any) => {
      if (name === 'emerald.review.stageRequest') { alwaysDrop.requests.push(data); return }
      origEmit(name, data, opts)
    }) as any
    const stage2 = new GitReviewStageClient({ events: alwaysDrop as any, clock, timeoutMs: 5, retries: 1 })
    const env2 = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }], bus: alwaysDrop, stage: stage2 })
    env2.port.setFile('src/a.ts', 'export const a = 8;\n')
    const p2 = await env2.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(p2.ok).toBe(true)
    if (!p2.ok) return
    const out2 = await env2.mod.importApply({ previewToken: p2.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
    expect(!out2.ok && out2.refusal.name).toBe('InternalError')
    expect(alwaysDrop.requests).toHaveLength(2)
    expect(canonicalJsonString(alwaysDrop.requests[1])).toBe(canonicalJsonString(alwaysDrop.requests[0]))
    expect(env2.logs.filter((l) => l.refusal === 'InternalError' && l.subsystem === 'git-management')).toHaveLength(1)
  })
})

describe('git sync additional hardening cases', () => {
  it('stops on post-write digest mismatch with ExportMismatch, partial event, and later target untouched', async () => {
    const env = await makeSyncEnv({ docs: [
      { path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 },
      { path: 'src/b.ts', documentId: 'doc-b', text: 'export const b = 2;\n', revision: 1 }
    ] })
    const preview = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    const origRead = env.port.readFile.bind(env.port)
    env.port.readFile = async (input: any) => {
      const out = await origRead(input)
      if (out.ok && input.path === 'src/a.ts') return ok({ ...out.value, sha256: 'f'.repeat(64) })
      return out
    }
    const apply = await env.mod.exportApply({ previewToken: preview.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!apply.ok && apply.refusal.name).toBe('ExportMismatch')
    expect((apply as any).writtenCount).toBe(1)
    expect(env.port.writes.map((w) => w.path)).toEqual(['src/a.ts'])
    expect(env.port.files.has('src/b.ts')).toBe(false)
    expect(env.bus.replies.filter((r) => r.changed)).toHaveLength(1)
  })

  it('treats CRLF worktree text as unchanged, final-newline-only as modified, and returns NoChanges with no token', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/u.ts', documentId: 'doc-u', text: 'export const u = 0;\n', revision: 1 }] })
    const parsed = await parseFile({ path: 'src/u.ts', language: 'typescript', text: 'export const u = 0;\n', correlationId: CORR }, { clock })
    if (!parsed.ok) throw new Error('parse')
    const compiled = compileText(env.ports, parsed.value)
    env.port.setFile('src/u.ts', compiled.text.replace(/\n/g, '\r\n'))
    const noChanges = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(!noChanges.ok && noChanges.refusal.name).toBe('NoChanges')
    expect(env.previews.size()).toBe(0)
    env.port.setFile('src/u.ts', compiled.text.endsWith('\n') ? compiled.text.slice(0, -1) : compiled.text + '\n')
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(p.ok).toBe(true)
    if (p.ok) expect(p.value.items[0]).toMatchObject({ path: 'src/u.ts', classification: 'modify', candidateKind: 'git-import-modify' })
  })

  it('refuses apply after profileVersion changes and keeps token consumed with zero writes', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }] })
    // swap in a mutable catalog/resolver-backed module by editing env profiles snapshot is static; emulate changed catalog via new module on same token store
    const p = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const changedProfile = makeProfile({ label: 'Alpha renamed' })
    const catalog2 = createStaticProfileCatalog([changedProfile])
    const mod2 = new EmeraldGitModule({
      port: env.port, store: env.store, graph: env.ports, catalog: { declare: () => ok({ module: 'emerald-git', entries: [], mcpEntries: [] }) } as any,
      profiles: catalog2, rootResolver: env.resolver, locks: env.locks, previews: env.previews, events: env.bus as any, clock,
      logger: { write: (r: any) => env.logs.push(r) } as any, randomBytes: fixedRandom
    })
    const out = await mod2.exportApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!out.ok && out.refusal.name).toBe('ConflictError')
    expect(env.port.writes).toHaveLength(0)
    const replay = await env.mod.exportApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
  })
})

describe('import staging prevalidation and plan bounds', () => {
  it('bounds mixed add/delete plan items by MAX_GIT_SYNC_FILES before token or bus', async () => {
    const env = await makeSyncEnv({
      docs: [{ path: 'src/c.ts', documentId: 'doc-c', text: 'export const c = 1;\n', revision: 1 }],
      limits: { MAX_GIT_SYNC_FILES: 1 },
      profileOverrides: { allowedExtensions: ['.ts'] }
    })
    env.port.setFile('src/new.ts', 'export const n = 1;\n')
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(!p.ok && p.refusal.name).toBe('OversizeInput')
    expect((p as any).refusal?.detail).toContain('MAX_GIT_SYNC_FILES')
    expect(env.previews.size()).toBe(0)
    expect(env.bus.requests).toHaveLength(0)
  })

  it('prevalidates every stage payload byte bound before issuing first stageRequest', async () => {
    const env = await makeSyncEnv({
      docs: [{ path: 'src/c.ts', documentId: 'doc-c', text: 'export const c = 1;\n', revision: 1 }],
      limits: { MAX_GRAPH_PAYLOAD_BYTES: 64 },
      profileOverrides: { allowedExtensions: ['.ts'] }
    })
    env.port.files.delete('src/c.ts')
    env.port.setFile('src/new.ts', 'export const n = 1;\n')
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    // preview may succeed with tiny payload override only if candidate payload not checked; either way apply must not stage
    if (p.ok) {
      const out = await env.mod.importApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.import_apply' }))
      expect(!out.ok && out.refusal.name).toBe('OversizeInput')
    } else {
      expect(['OversizeInput']).toContain((p as any).refusal.name)
    }
    expect(env.bus.requests).toHaveLength(0)
  })
})

describe('git sync delta hardening', () => {
  it('counts current path when adapter writeFile returns post-write ExportMismatch marker', async () => {
    const env = await makeSyncEnv({ docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }] })
    const p = await env.mod.exportPreview({ profileId: 'gitp-alpha' }, makeToolCtx())
    expect(p.ok).toBe(true)
    if (!p.ok) return
    const orig = env.port.writeFile.bind(env.port)
    env.port.writeFile = async (input: any) => {
      const w = await orig(input)
      if (!w.ok) return w
      const out: any = refuse('ExportMismatch', input, { subject: input.profileId, field: '/path', detail: 'post-write drift' })
      out.__written = true
      return out
    }
    const apply = await env.mod.exportApply({ previewToken: p.value.previewToken }, makeToolCtx({ tool: 'emerald.git.export_apply' }))
    expect(!apply.ok && apply.refusal.name).toBe('ExportMismatch')
    expect((apply as any).writtenCount).toBe(1)
    expect(env.bus.replies.filter((r) => r.changed)).toHaveLength(1)
  })

  it('bounds combined manifest+worktree conflicts by MAX_GIT_SYNC_FILES before token creation', async () => {
    const env = await makeSyncEnv({
      docs: [{ path: 'src/a.ts', documentId: 'doc-a', text: 'export const a = 1;\n', revision: 1 }],
      limits: { MAX_GIT_SYNC_FILES: 1 },
      profileOverrides: { allowedExtensions: ['.ts', '.py'] }
    })
    // force manifest conflict by making store return summary without matching document
    const originalList = env.store.listFiles
    env.store.listFiles = async (input: any) => {
      const res = await originalList(input)
      if (!res.ok) return res
      return ok([...res.value, { path: 'src/missing.ts', documentId: 'doc-missing', language: 'typescript', contentHash: 'a'.repeat(64), revision: 1 }])
    }
    env.port.setFile('src/bad.py', 'print(1)\n')
    const p = await env.mod.importPreview({ profileId: 'gitp-alpha' }, makeToolCtx({ tool: 'emerald.git.import_preview' }))
    expect(!p.ok && p.refusal.name).toBe('OversizeInput')
    expect(env.previews.size()).toBe(0)
  })
})
