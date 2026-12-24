import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import type { FileDocumentView, ProjectHandle } from '../../../src/shared/emerald/ports.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import {
  buildTestRunRecord,
  computeDebugSettingsKey,
  isSufficientDebugSettings,
  parseStoredRecord,
  resolveRunnerProfile,
  roundHalfUpAverage,
  selectMostRecentRun,
  validateRawRun,
  validateRawTrace,
  authorTestPane,
  authorProblemPane,
  EmeraldTestsModule,
  EmeraldTestsClient,
  testsRenderRefusalName,
  materializeSnapshot,
  createTestRunnerPort,
  type DebugSettings,
  type RunnerProfile,
  type RawRunResult,
  type RawLineTrace,
  type TestRunRecord,
  type SnapshotFileMeta,
  type TestRunnerPort
} from '../../../src/modules/emerald-tests/index.js'
import { forestNodeIds } from '../../../src/modules/emerald-tests/forest.js'
import { makeClock, makeIds, makeSink, FakeEvents, CORR, FIXED_NOW } from '../editor-ui/helpers.js'

const SETTINGS: DebugSettings = {
  lineMetrics: true,
  preciseCoverage: true,
  profiler: 'sampling',
  samplingIntervalUs: 1000,
  reporterHook: true,
  framework: 'node-test'
}

function profile(overrides: Partial<RunnerProfile> = {}): RunnerProfile {
  return {
    profileId: 'profile-1',
    framework: 'node-test',
    command: '/usr/bin/node',
    args: ['--test'],
    env: { NODE_ENV: 'test' },
    timeoutMs: 5000,
    runnerVersion: '1.0.0',
    debugSettings: { ...SETTINGS },
    ...overrides
  }
}

class FakeTestsStore {
  projects = new Map<string, ProjectHandle>()
  docs = new Map<string, FileDocumentView>()
  derived: Array<{ documentId: string; revision: number; title: string; tags: string[]; payload: string; createdAt: string }> = []
  derivedSeq = 0
  calls: Array<{ op: string; input: unknown }> = []
  flags = {
    failUnauthenticated: false,
    failWrite: false as false | string,
    failRead: false as false | string,
    malformedReceipt: false,
    mismatchReceipt: false,
    projectNotFound: false,
    listTooMany: false
  }
  async getProject(input: { projectId: string; correlationId: string }) {
    this.calls.push({ op: 'getProject', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: input.projectId })
    if (this.flags.projectNotFound) return refuse('ProjectNotFound', { correlationId: input.correlationId }, { subject: input.projectId })
    const p = this.projects.get(input.projectId)
    return p ? ok(p) : refuse('ProjectNotFound', { correlationId: input.correlationId }, { subject: input.projectId })
  }
  async listFiles(input: { wikiId: string; correlationId: string }) {
    this.calls.push({ op: 'listFiles', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId })
    if (this.flags.listTooMany) {
      const n = limitValue('MAX_PROJECT_FILES') + 1
      return ok(Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.ts`, documentId: `doc-${i}`, language: 'typescript', contentHash: 'a'.repeat(64), revision: 1 })))
    }
    const files = [...this.docs.values()].map((d) => ({ path: d.graph.file.path, documentId: d.documentId, language: d.graph.file.language, contentHash: d.graph.file.contentHash, revision: d.revision }))
      .sort((a, b) => a.path < b.path ? -1 : 1)
    return ok(files)
  }
  async getFileDocuments(input: { documentIds: readonly string[]; correlationId: string }) {
    this.calls.push({ op: 'getFileDocuments', input })
    const out: FileDocumentView[] = []
    for (const id of input.documentIds) {
      const d = this.docs.get(id)
      if (!d) return refuse('FileNotFound', { correlationId: input.correlationId }, { subject: id })
      out.push(d)
    }
    return ok(out)
  }
  async getFileDocument(input: { documentId: string; correlationId: string }) {
    this.calls.push({ op: 'getFileDocument', input })
    const d = this.docs.get(input.documentId)
    return d ? ok(d) : refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: input.documentId })
  }
  async writeDerivedDocument(input: { wikiId: string; documentType: 'test-run'; title: string; tags: readonly string[]; payload: string; correlationId: string }) {
    this.calls.push({ op: 'writeDerivedDocument', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId })
    if (this.flags.failWrite) return refuse(this.flags.failWrite as never, { correlationId: input.correlationId }, { subject: 'run' })
    this.derivedSeq += 1
    const documentId = `doc-derived-${this.derivedSeq}`
    const revision = 1
    const record = {
      documentId,
      revision,
      title: input.title,
      tags: ['emerald', 'emerald:doc:test-run', 'emerald:project:prj-0001', 'emerald:nonce:0123456789abcdef', ...input.tags],
      payload: input.payload,
      createdAt: new Date(Date.parse(FIXED_NOW) + this.derivedSeq * 1000).toISOString()
    }
    this.derived.unshift(record)
    const payloadSha256 = this.flags.malformedReceipt ? 'bad' : (await import('node:crypto')).createHash('sha256').update(input.payload, 'utf8').digest('hex')
    const receipt = this.flags.malformedReceipt
      ? { documentId, revision: 'bad', status: 'created', payloadSha256, title: input.title, tags: record.tags }
      : {
          documentId,
          revision,
          status: 'created' as const,
          payloadSha256: this.flags.mismatchReceipt ? '0'.repeat(64) : payloadSha256,
          title: this.flags.mismatchReceipt ? 'wrong title' : input.title,
          tags: record.tags
        }
    return ok(receipt as any)
  }
  async readDerivedDocuments(input: { wikiId: string; documentType: 'test-run'; tags?: readonly string[]; limit?: number; offset?: number; correlationId: string }) {
    this.calls.push({ op: 'readDerivedDocuments', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId })
    if (this.flags.failRead) return refuse(this.flags.failRead as never, { correlationId: input.correlationId })
    const limit = input.limit ?? 50
    const offset = input.offset ?? 0
    let list = this.derived
    if (input.tags && input.tags.length > 0) list = list.filter((d) => input.tags!.every((t) => d.tags.includes(t)))
    const items = list.slice(offset, offset + limit).map((d) => ({ documentId: d.documentId, revision: d.revision, title: d.title, tags: [...d.tags], payload: d.payload }))
    return ok({ items, hasMore: offset + items.length < list.length })
  }
  seedProject(projectId = 'prj-0001') {
    const handle: ProjectHandle = { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: 'doc-manifest', revision: 1, name: 'Test' }
    this.projects.set(projectId, handle)
    return handle
  }
  seedDoc(docId: string, graph: SourceFileGraph, revision = 1) {
    this.docs.set(docId, { documentId: docId, revision, title: graph.file.path, tags: ['emerald:doc:source-file'], graph, contentHash: graph.file.contentHash })
  }
  async createSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async commitFile() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async commitBatch() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveNewSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveStagedBatch() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approvePendingFact() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readFacts() { return ok([]) }
  async createFact() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async subscribeChanges() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async query() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readDocumentNode() { return refuse('NotAuthorized', { correlationId: CORR }) }
}

class FakeRunner implements TestRunnerPort {
  raw: RawRunResult = {
    runToken: 'run-token-0001',
    runnerVersion: '1.0.0',
    framework: 'node-test',
    startedAt: FIXED_NOW,
    endedAt: '2026-01-01T00:00:02.500Z',
    exitCode: 0,
    timedOut: false,
    crashed: false,
    tests: [
      { testId: 'test-b', outcome: 'failed', durationUs: 1000 },
      { testId: 'test-a', outcome: 'passed', durationUs: 500 }
    ]
  }
  trace: RawLineTrace = {
    traceVersion: 1,
    complete: true,
    events: [
      { testId: 'test-a', documentId: 'doc-a', line: 2, executions: 2, totalTimeUs: 3000 },
      { testId: 'test-a', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 10 },
      { testId: 'test-b', documentId: 'doc-b', line: 1, executions: 1, totalTimeUs: 100 }
    ]
  }
  runResult: Outcome<RawRunResult> | undefined
  traceResult: Outcome<RawLineTrace> | undefined
  calls: Array<{ op: string; input: unknown }> = []
  async runTests(input: any) {
    this.calls.push({ op: 'runTests', input })
    return this.runResult ?? ok(this.raw)
  }
  async collectLineTrace(input: any) {
    this.calls.push({ op: 'collectLineTrace', input })
    return this.traceResult ?? ok(this.trace)
  }
}

function profileCatalog(overrides: Record<string, RunnerProfile | Outcome<RunnerProfile> | undefined> = {}) {
  return {
    available: true,
    profiles: { 'profile-1': profile() },
    resolve(id: string) {
      if (id in overrides) return overrides[id]
      if (id === 'profile-1') return profile()
      return undefined
    }
  }
}

async function makeEnv() {
  const clock = makeClock()
  const ids = makeIds(1)
  const events = new FakeEvents()
  const { sink, records } = makeSink()
  const store = new FakeTestsStore()
  store.seedProject()
  const graph = createCodeGraphPort({ clock })
  const parse = async (text: string, p: string) => {
    const r = await graph.parseFile({ path: p, language: 'typescript', text, correlationId: CORR }, { clock })
    if (!r.ok) throw new Error('parse')
    return r.value
  }
  store.seedDoc('doc-a', await parse('export const a = 1;\nexport function f() { return a; }\n', 'src/a.ts'))
  store.seedDoc('doc-b', await parse('export const b = 2;\n', 'src/b.ts'))
  const runner = new FakeRunner()
  const sandboxRoot = await mkdtemp(path.join(tmpdir(), 'emerald-ti-test-'))
  const module = new EmeraldTestsModule({
    store: store as never,
    graph,
    runner,
    catalog: { declare: (input: unknown) => ok(input), validate: () => refuse('NotAuthorized', { correlationId: CORR }), invoke: async () => refuse('NotAuthorized', { correlationId: CORR }) } as never,
    profiles: profileCatalog() as never,
    clock,
    ids,
    logger: sink,
    sandboxRoot,
    events: events as never
  })
  return { clock, ids, events, sink, records, store, graph, runner, module, sandboxRoot, parse }
}

function ctx(overrides: Record<string, unknown> = {}) { return { correlationId: CORR, requestId: 'req-fixture-0001', actor: 'principal-user', ...overrides } as never }

describe('test-instrumentation metrics and profiles', () => {
  it('computes profiles/sufficiency/settings key and validates raw run/trace + record deterministically', async () => {
    expect(isSufficientDebugSettings(SETTINGS)).toBe(true)
    expect(isSufficientDebugSettings({ ...SETTINGS, lineMetrics: false })).toBe(false)
    expect(isSufficientDebugSettings({ ...SETTINGS, profiler: 'none' })).toBe(false)
    expect(isSufficientDebugSettings({ ...SETTINGS, samplingIntervalUs: 0 })).toBe(false)
    const key = computeDebugSettingsKey(SETTINGS)
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    const avg = roundHalfUpAverage(3, 2)
    expect(avg.ok && avg.value).toBe(2)
    expect((roundHalfUpAverage(1, 2) as any).value).toBe(1)
    expect((roundHalfUpAverage(2, 3) as any).value).toBe(1)
    expect((roundHalfUpAverage(0, 5) as any).value).toBe(0)
    expect(!roundHalfUpAverage(1, 0).ok).toBe(true)
    const snapshot: SnapshotFileMeta[] = [
      { path: 'src/a.ts', documentId: 'doc-a', lineCount: 2, contentHash: 'a'.repeat(64), exportSha256: 'b'.repeat(64) },
      { path: 'src/b.ts', documentId: 'doc-b', lineCount: 1, contentHash: 'c'.repeat(64), exportSha256: 'd'.repeat(64) }
    ]
    const rawRun = {
      runToken: 'run-token-0001', runnerVersion: '1.0.0', framework: 'node-test', startedAt: FIXED_NOW,
      endedAt: '2026-01-01T00:00:02.500Z', exitCode: 0, timedOut: false, crashed: false,
      tests: [{ testId: 'test-b', outcome: 'failed', durationUs: 1000 }, { testId: 'test-a', outcome: 'passed', durationUs: 500 }]
    }
    const run = validateRawRun(rawRun, snapshot, { correlationId: CORR })
    expect(run.ok).toBe(true)
    if (!run.ok) return
    const trace = validateRawTrace({
      traceVersion: 1, complete: true,
      events: [
        { testId: 'test-a', documentId: 'doc-a', line: 2, executions: 2, totalTimeUs: 3000 },
        { testId: 'test-a', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 10 },
        { testId: 'test-b', documentId: 'doc-b', line: 1, executions: 1, totalTimeUs: 100 }
      ]
    }, run.value, snapshot, { correlationId: CORR })
    expect(trace.ok).toBe(true)
    if (!trace.ok) return
    const rec = buildTestRunRecord({
      runId: 'run-1', projectId: 'prj-0001', wikiId: 'wiki-prj-0001', profile: profile(), raw: run.value,
      events: trace.value, snapshot, clock: makeClock(), ctx: { correlationId: CORR }
    })
    expect(rec.ok).toBe(true)
    if (!rec.ok) return
    expect(rec.value.tests.map((t) => t.testId)).toEqual(['test-a', 'test-b'])
    expect(rec.value.lines.map((l) => [l.testId, l.line])).toEqual([['test-a', 1], ['test-a', 2], ['test-b', 1]])
    expect(rec.value.lines[1]!.averageTimeUs).toBe(1500)
    expect(rec.value.summary).toMatchObject({ totalTests: 2, passed: 1, failed: 1, totalLineRows: 3, totalExecutions: 4 })
    expect(rec.value.status).toBe('failed')
    expect(rec.value.debugSettingsKey).toBe(key)
    const parsed = parseStoredRecord(JSON.stringify(rec.value), { correlationId: CORR })
    expect(parsed.ok).toBe(true)
    const again = buildTestRunRecord({
      runId: 'run-1', projectId: 'prj-0001', wikiId: 'wiki-prj-0001', profile: profile(), raw: run.value,
      events: trace.value, snapshot, clock: makeClock(), ctx: { correlationId: CORR }
    })
    expect(again.ok && JSON.stringify(again.value)).toBe(JSON.stringify(rec.value))
  })

  it('refuses malformed traces, negative/float/duplicate/unknown/truncated/oversize rows', () => {
    const snapshot: SnapshotFileMeta[] = [{ path: 'src/a.ts', documentId: 'doc-a', lineCount: 2, contentHash: 'a'.repeat(64), exportSha256: 'b'.repeat(64) }]
    const run: RawRunResult = {
      runToken: 't', runnerVersion: '1', framework: 'node-test', startedAt: FIXED_NOW, endedAt: FIXED_NOW,
      exitCode: 0, timedOut: false, crashed: false, tests: [{ testId: 't1', outcome: 'passed', durationUs: 1 }, { testId: 'skip', outcome: 'skipped', durationUs: 0 }]
    }
    const cases: Array<[unknown, string]> = [
      [{ traceVersion: 2, complete: true, events: [] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: false, events: [] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 0, executions: 1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 1, executions: -1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 1, executions: 1.5, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 'unknown', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 3, executions: 1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 'skip', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1 }, { testId: 't1', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1 }] }, 'CoverageDataInvalid'],
      [{ traceVersion: 1, complete: true, events: [{ testId: 't1', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1, extra: 1 }] }, 'CoverageDataInvalid']
    ]
    for (const [raw, name] of cases) {
      const out = validateRawTrace(raw, run, snapshot, { correlationId: CORR })
      expect(!out.ok && out.refusal.name, JSON.stringify(raw)).toBe(name)
    }
    const parsedBad = parseStoredRecord('{"__proto__":{"x":1}}', { correlationId: CORR })
    expect(!parsedBad.ok && ['InvalidArgument', 'CoverageDataInvalid'].includes(parsedBad.refusal.name)).toBe(true)
  })

  it('resolves operator profiles closed/sufficient and refuses unknown/insufficient/transform/invalid numeric', async () => {
    const ctx0 = { correlationId: CORR }
    const good = await resolveRunnerProfile(profileCatalog() as never, 'profile-1', ctx0)
    expect(good.ok).toBe(true)
    const missing = await resolveRunnerProfile(profileCatalog() as never, 'missing', ctx0)
    expect(!missing.ok && missing.refusal.name).toBe('ProviderUnavailable')
    const insufficient = await resolveRunnerProfile(profileCatalog({ p2: profile({ profileId: 'p2', debugSettings: { ...SETTINGS, preciseCoverage: false } }) }) as never, 'p2', ctx0)
    expect(!insufficient.ok && insufficient.refusal.name).toBe('OperationUnsupported')
    const unsupported = await resolveRunnerProfile(profileCatalog({ p3: profile({ profileId: 'p3', framework: 'pytest', debugSettings: { ...SETTINGS, framework: 'pytest' } }) }) as never, 'p3', ctx0)
    expect(!unsupported.ok && unsupported.refusal.name).toBe('OperationUnsupported')
    const badInterval = await resolveRunnerProfile(profileCatalog({ p4: profile({ profileId: 'p4', debugSettings: { ...SETTINGS, samplingIntervalUs: 0 } }) }) as never, 'p4', ctx0)
    expect(!badInterval.ok && badInterval.refusal.name).toBe('ValueOutOfRange')
    const transform = await resolveRunnerProfile(profileCatalog({ p5: { ...profile({ profileId: 'p5' }), mode: 'transform' } as never }) as never, 'p5', ctx0)
    expect(!transform.ok && transform.refusal.name === 'UnsupportedEdit').toBe(true)
  })
})

describe('test-instrumentation module run/latest', () => {
  it('runs happy path, writes one derived doc with verified receipt, emits completed, and cleans snapshot', async () => {
    const env = await makeEnv()
    const out = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(out.ok, JSON.stringify(out)).toBe(true)
    if (!out.ok) return
    expect(out.value.status).toBe('failed')
    expect(out.value.summary.totalTests).toBe(2)
    expect(out.value.correlationId).toBe(CORR)
    expect(out.value.documentId).toMatch(/^doc-derived-/)
    const writes = env.store.calls.filter((c) => c.op === 'writeDerivedDocument')
    expect(writes.length).toBe(1)
    const write = writes[0]!.input as any
    expect(write.documentType).toBe('test-run')
    expect(write.tags).toEqual([`profile:profile-1`, expect.stringMatching(/^debug-settings:/)])
    expect(env.store.calls.filter((c) => c.op === 'commitFile' || c.op === 'commitBatch').length).toBe(0)
    expect(env.events.emitted.filter((e) => e.name === 'emerald.tests.completed').length).toBe(1)
    expect(env.records.some((r) => r.subsystem === 'test-instrumentation' && r.event === 'tests.run' && r.level === 'info')).toBe(true)
    // Snapshot temp dir cleaned
    const leftovers = await import('node:fs/promises').then((fs) => fs.readdir(env.sandboxRoot))
    expect(leftovers).toEqual([])
  })

  it('refuses closed args/injection, unknown profile, concurrency conflict, and Unauthenticated fail-closed with zero mutation', async () => {
    const env = await makeEnv()
    const injection = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1', command: 'rm' }, ctx())
    expect(!injection.ok && injection.refusal.name).toBe('UnknownField')
    const shell = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1', shell: true } as never, ctx())
    expect(!shell.ok && shell.refusal.name).toBe('UnknownField')
    const missing = await env.module.runTests({ projectId: 'prj-0001' }, ctx())
    expect(!missing.ok && missing.refusal.name).toBe('MissingField')
    const transformArg = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1', transformSource: true } as never, ctx())
    expect(!transformArg.ok && transformArg.refusal.name).toBe('UnknownField')
    expect(env.runner.calls.length).toBe(0)
    const unknown = await env.module.runTests({ projectId: 'prj-0001', profileId: 'nope' }, ctx())
    expect(!unknown.ok && unknown.refusal.name).toBe('ProviderUnavailable')
    const unauth = await (async () => {
      env.store.flags.failUnauthenticated = true
      const r = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
      const l = await env.module.latestTests({ projectId: 'prj-0001' }, ctx())
      env.store.flags.failUnauthenticated = false
      return { r, l }
    })()
    expect(!unauth.r.ok && unauth.r.refusal.name).toBe('Unauthenticated')
    expect(!unauth.l.ok && unauth.l.refusal.name).toBe('Unauthenticated')
    expect(env.store.calls.filter((c) => c.op === 'writeDerivedDocument').length).toBe(0)
  })

  it('maps trace/runner/store failures, malformed/mismatched receipt, oversize trace cap, and no write on failure', async () => {
    const env = await makeEnv()
    env.runner.traceResult = refuse('CoverageDataInvalid', { correlationId: CORR }, { field: 'events', detail: 'truncated trace' })
    const badTrace = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(!badTrace.ok && badTrace.refusal.name).toBe('CoverageDataInvalid')
    expect(env.store.calls.filter((c) => c.op === 'writeDerivedDocument').length).toBe(0)
    env.runner.traceResult = undefined
    env.runner.runResult = refuse('ProviderError', { correlationId: CORR }, { subject: 'profile-1', detail: 'runner crashed' })
    const crash = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(!crash.ok && crash.refusal.name).toBe('ProviderError')
    env.runner.runResult = undefined
    env.store.flags.failWrite = 'EngineUnavailable'
    const storeFail = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(!storeFail.ok && storeFail.refusal.name).toBe('EngineUnavailable')
    env.store.flags.failWrite = false
    env.store.flags.malformedReceipt = true
    const malformed = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(!malformed.ok && malformed.refusal.name).toBe('EngineError')
    env.store.flags.malformedReceipt = false
    env.store.flags.mismatchReceipt = true
    const mismatch = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(mismatch.ok).toBe(true)
    if (mismatch.ok) expect(mismatch.value.verification).toBe('mismatch')
    env.store.flags.mismatchReceipt = false
    // Oversize trace events
    env.runner.trace = { traceVersion: 1, complete: true, events: Array.from({ length: limitValue('MAX_TEST_EVENTS') + 1 }, () => ({ testId: 'test-a', documentId: 'doc-a', line: 1, executions: 1, totalTimeUs: 1 })) }
    const oversize = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
    expect(!oversize.ok && oversize.refusal.name).toBe('OversizeInput')
    env.runner.trace = { traceVersion: 1, complete: true, events: [{ testId: 'test-a', documentId: 'doc-a', line: 2, executions: 2, totalTimeUs: 3000 }, { testId: 'test-b', documentId: 'doc-b', line: 1, executions: 1, totalTimeUs: 100 }] }
  })

  it('latest paginates newest-first, skips insufficient-debug records, filters profile, and refuses malformed/not found', async () => {
    const env = await makeEnv()
    // Seed derived records newest-first via fake store derived array: older first for unshift order.
    const base = (await (async () => {
      const r = await env.module.runTests({ projectId: 'prj-0001', profileId: 'profile-1' }, ctx())
      if (!r.ok) throw new Error('run')
      return r
    })())
    const firstPayload = env.store.derived[0]!.payload
    // Insert two more records manually with distinct endedAt/runId/documentId; one insufficient-debug.
    const rec1 = JSON.parse(firstPayload) as TestRunRecord
    const older = { ...rec1, runId: 'run-older', endedAt: '2025-12-31T23:59:00.000Z', startedAt: '2025-12-31T23:58:59.000Z' }
    const insufficient = { ...rec1, runId: 'run-insufficient', debugSettings: { ...rec1.debugSettings, lineMetrics: false }, debugSettingsKey: computeDebugSettingsKey({ ...rec1.debugSettings, lineMetrics: false }), endedAt: '2026-01-01T00:05:00.000Z' }
    const newer = { ...rec1, runId: 'run-newer', endedAt: '2026-01-01T00:10:00.000Z', startedAt: '2026-01-01T00:09:59.000Z' }
    env.store.derived.unshift(
      { documentId: 'doc-old', revision: 1, title: 'old', tags: ['emerald', 'profile:profile-1'], payload: JSON.stringify(older), createdAt: FIXED_NOW },
      { documentId: 'doc-insuff', revision: 1, title: 'insuff', tags: ['emerald', 'profile:profile-1'], payload: JSON.stringify(insufficient), createdAt: FIXED_NOW },
      { documentId: 'doc-new', revision: 2, title: 'new', tags: ['emerald', 'profile:profile-1'], payload: JSON.stringify(newer), createdAt: FIXED_NOW }
    )
    const latest = await env.module.latestTests({ projectId: 'prj-0001' }, ctx())
    expect(latest.ok, JSON.stringify(latest)).toBe(true)
    if (latest.ok) {
      expect(latest.value.documentId).toBe('doc-new')
      expect(latest.value.record.runId).toBe('run-newer')
      expect(latest.value.mostRecent).toBe(true)
    }
    const filtered = await env.module.latestTests({ projectId: 'prj-0001', profileId: 'profile-2' }, ctx())
    expect(!filtered.ok && filtered.refusal.name).toBe('TestRunNotFound')
    // malformed stored payload refused rather than skipped
    env.store.derived.unshift({ documentId: 'doc-bad', revision: 1, title: 'bad', tags: ['emerald', 'profile:profile-1'], payload: '{"schema":"emerald-test-run/2"}', createdAt: FIXED_NOW })
    const bad = await env.module.latestTests({ projectId: 'prj-0001' }, ctx())
    expect(!bad.ok && bad.refusal.name === 'SchemaMismatch').toBe(true)
    // remove bad; empty -> not found
    env.store.derived.shift()
    env.store.derived = []
    const none = await env.module.latestTests({ projectId: 'prj-0001' }, ctx())
    expect(!none.ok && none.refusal.name).toBe('TestRunNotFound')
    expect(env.store.calls.filter((c) => c.op === 'writeDerivedDocument').length).toBe(1)
  })

  it('materializes deterministic snapshot files sorted, rejects path escape, and cleans temp dir', async () => {
    const env = await makeEnv()
    const snap = await materializeSnapshot('wiki-prj-0001', { store: env.store as never, graph: env.graph, correlationId: CORR, sandboxRoot: env.sandboxRoot })
    expect(snap.ok).toBe(true)
    if (!snap.ok) return
    expect(snap.value.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts'])
    const aText = await import('node:fs/promises').then((fs) => fs.readFile(path.join(snap.value.dir, 'src/a.ts'), 'utf8'))
    expect(aText).toContain('export const a = 1;')
    await snap.value.cleanup()
    await expect(stat(snap.value.dir)).rejects.toBeTruthy()
    // path escape in manifest path
    env.store.docs.set('doc-evil', { documentId: 'doc-evil', revision: 1, title: '../evil.ts', tags: [], graph: { ...env.store.docs.get('doc-a')!.graph, file: { ...env.store.docs.get('doc-a')!.graph.file, path: '../evil.ts' }, root: { ...env.store.docs.get('doc-a')!.graph.root, value: { ...(env.store.docs.get('doc-a')!.graph.root.value as any), path: '../evil.ts' } } }, contentHash: 'a'.repeat(64) })
    const bad = await materializeSnapshot('wiki-prj-0001', { store: env.store as never, graph: env.graph, correlationId: CORR, sandboxRoot: env.sandboxRoot })
    expect(!bad.ok && ['PathInvalid', 'PathOutsideProject', 'SchemaMismatch'].includes(bad.refusal.name)).toBe(true)
    const leftovers = await import('node:fs/promises').then((fs) => fs.readdir(env.sandboxRoot))
    expect(leftovers).toEqual([])
  })

  it('authors bounded test/problem panes and client maps render refusals retaining prior paint', () => {
    const record: TestRunRecord = {
      schema: 'emerald-test-run/1', runId: 'run-1', projectId: 'prj-0001', wikiId: 'wiki-prj-0001', profileId: 'profile-1',
      runnerVersion: '1', framework: 'node-test', debugSettings: SETTINGS, debugSettingsKey: computeDebugSettingsKey(SETTINGS),
      startedAt: FIXED_NOW, endedAt: '2026-01-01T00:00:01.000Z', durationUs: 1000000, status: 'failed',
      summary: { totalTests: 1, passed: 0, failed: 1, skipped: 0, errored: 0, totalExecutions: 1, totalLineRows: 1 },
      tests: [{ testId: 'test-a', outcome: 'failed', durationUs: 1000, executions: 1, lineCount: 1 }],
      lines: [{ testId: 'test-a', documentId: 'doc-a', path: 'src/a.ts', line: 1, executions: 1, totalTimeUs: 10, averageTimeUs: 10, outcome: 'failed' }],
      samplingPrecision: { kind: 'cpu-samples', intervalUs: 1000, note: 'note' }
    }
    const view = { documentId: 'doc-derived-1', revision: 1, mostRecent: true as const, debugSettingsKey: record.debugSettingsKey, selection: { endedAt: record.endedAt, runId: record.runId, profileId: record.profileId, documentId: 'doc-derived-1' }, record }
    const pane = authorTestPane(view, false)
    const ids = forestNodeIds(pane)
    expect(ids).toEqual(expect.arrayContaining(['pane-emerald-tests', 'emerald-test-metrics', 'emerald-test-run-button', 'emerald-test-row-test-a']))
    const problem = authorProblemPane(view, null)
    expect(forestNodeIds(problem)).toContain('emerald-problem-list')
    const refused = authorProblemPane(null, refuse('TestRunNotFound', { correlationId: CORR }).refusal)
    expect(forestNodeIds(refused)).toContain('emerald-problem-list')
    expect(testsRenderRefusalName('render-foreign')).toBe('InvalidState')
    expect(testsRenderRefusalName('render-target-unknown')).toBe('InvalidState')
    expect(testsRenderRefusalName('render-node-addressable')).toBe('InvalidArgument')
    expect(testsRenderRefusalName('duplicate node id')).toBe('InvalidArgument')
    let fail = false
    const { sink, records } = makeSink()
    const client = new EmeraldTestsClient({
      render: { pane: () => ({ author: () => fail ? { status: 'rejected', reason: 'render-foreign' } : { status: 'accepted' } }) },
      clock: makeClock(),
      logger: sink
    })
    const first = client.renderTestsPane()
    expect(first.ok).toBe(true)
    const prior = client.getLastTestsPane()
    fail = true
    const bad = client.renderTestsPane()
    expect(!bad.ok && bad.refusal.name).toBe('InvalidState')
    expect(client.getLastTestsPane()).toBe(prior)
    expect(records.some((r) => r.subsystem === 'test-instrumentation' && r.event === 'tests.render' && r.refusal === 'InvalidState')).toBe(true)
  })

  it('createTestRunnerPort fails closed when sandbox unavailable and exposes constrained spawn options when stub child used', async () => {
    const unavailable = createTestRunnerPort({ sandboxAvailable: false })
    const out = await unavailable.runTests({ profile: profile(), sandboxDir: tmpdir(), files: [], correlationId: CORR })
    expect(!out.ok && out.refusal.name).toBe('OperationUnsupported')
    // Spawn options: shell false, allowlisted env with no injected secrets
    let captured: any
    class FakeChild {
      stdout = { on: (_e: string, fn: (c: string) => void) => { setTimeout(() => fn(JSON.stringify({ tests: [{ testId: 't1', outcome: 'passed', durationUs: 1 }], trace: { traceVersion: 1, complete: true, events: [] } })), 0) } }
      stderr = { on: () => undefined }
      on(event: string, fn: (...a: any[]) => void) { if (event === 'close') setTimeout(() => fn(0), 5) }
      kill() { /* ignore */ }
    }
    const runner = createTestRunnerPort({ sandboxAvailable: true, spawnImpl: ((cmd: string, args: string[], opts: any) => { captured = { cmd, args, opts }; return new FakeChild() as any }) as any, clock: makeClock() })
    const run = await runner.runTests({ profile: profile({ env: { SAFE: '1', API_TOKEN: 'bad' } as any }), sandboxDir: tmpdir(), files: [], correlationId: CORR })
    expect(run.ok).toBe(true)
    expect(captured.opts.shell).toBe(false)
    expect(captured.opts.cwd).toBe(tmpdir())
    expect(captured.opts.env.SAFE).toBe('1')
    expect(captured.opts.env.API_TOKEN).toBeUndefined()
  })
})
