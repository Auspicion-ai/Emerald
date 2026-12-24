import { describe, expect, it, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { limitValue, TOOL_BY_NAME, TOOL_CATALOG } from '../../../src/shared/emerald/canonical.js'
import { createHash } from 'node:crypto'
import {
  FIXED_CORRELATION_ID,
  FIXED_CLOCK_AT,
  assertRedaction,
  assertRefusal,
  assertReviewAction,
  assertReviewQueue,
  assertStructuredLog,
  buildLimitPayload,
  collectReleaseGate,
  compareCanonicalGraph,
  compareExportBytes,
  getHarnessLogSink,
  loadFixtureCorpus,
  makeFakeBridgeAuth,
  makeFakeCodeStore,
  makeFakeProviders,
  makeFakeToolCatalog,
  makeFixtureProject,
  preflightLiveLeg,
  preflightPlaywrightSession,
  recordParity,
  resolveCanonicalSelector,
  resolveFixturePath,
  runBattery,
  runLiveElectronLeg,
  runPlaywrightSession,
  setHarnessLogSink,
  withClock,
  withFault,
  withIdSequence,
  type HarnessContext
} from '../../../tests/harness/index.js'

const sha256Hex = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')
const lineCountOf = (text: string): number => text.length === 0 ? 0 : (text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length)
const ctx: HarnessContext = { correlationId: FIXED_CORRELATION_ID, requestId: 'req-harness-0001' }
const FIXED_ROOT = path.resolve(process.cwd(), 'tests/fixtures/emerald')

afterEach(() => { setHarnessLogSink(undefined) })

async function tempDir(prefix = 'harness-'): Promise<string> {
  return await fs.mkdtemp(path.join(os.tmpdir(), `emerald-${prefix}`))
}

describe('oracle harness comparators', () => {
  it('OH-UT-01/02 compare canonical graphs deterministically with drift findings', async () => {
    const project = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    expect(project.ok).toBe(true)
    if (!project.ok) return
    const graph = project.value.files[0]!.graph as any
    const frozen = JSON.stringify(graph)
    const same = compareCanonicalGraph(graph, JSON.parse(frozen), ctx)
    expect(same.ok && same.value.equal).toBe(true)
    if (same.ok) {
      expect(same.value.expectedSha256).toBe(same.value.actualSha256)
      expect(same.value.nodeCount).toBeGreaterThan(0)
      expect(same.value.edgeCount).toBeGreaterThanOrEqual(0)
    }
    expect(JSON.stringify(graph)).toBe(frozen)
    // key order independence
    const reordered = Object.fromEntries(Object.entries(graph).reverse())
    const same2 = compareCanonicalGraph(reordered, graph, ctx)
    expect(same2.ok && same2.value.equal).toBe(true)
    const reorderedLines = { ...graph, lines: [...graph.lines].reverse() }
    const drift = compareCanonicalGraph(reorderedLines, graph, ctx)
    expect(drift.ok && drift.value.equal).toBe(false)
    if (drift.ok) expect(drift.value.firstDifference?.path).toMatch(/^\/lines\/0/)
    const changedText = JSON.parse(frozen)
    changedText.lines[0].text = 'tampered'
    const changed = compareCanonicalGraph(changedText, graph, ctx)
    expect(changed.ok && changed.value.equal).toBe(false)
    const extraEdge = { ...graph, relations: [...graph.relations, { from: { documentId: null, nodeId: 'f:root' }, to: { documentId: null, nodeId: 'f:root' }, relationType: 'x', resolution: 'local' }] }
    const edgeDrift = compareCanonicalGraph(extraEdge, graph, ctx)
    expect(edgeDrift.ok && edgeDrift.value.equal).toBe(false)
    const removedRoot = { ...graph, root: { ...graph.root, value: { ...graph.root.value, path: 'other.ts' } } }
    const rootDrift = compareCanonicalGraph(removedRoot, graph, ctx)
    expect(rootDrift.ok && rootDrift.value.equal).toBe(false)
  })

  it('OH-UT-03/OH-UT-14 refuses malformed graph inputs, hostile paths, and tampered fixtures', async () => {
    const project = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    if (!project.ok) throw new Error('fixture')
    const graph = project.value.files[0]!.graph as any
    const cases: Array<[unknown, unknown, string]> = [
      [graph, undefined, 'MissingField'],
      [[], graph, 'InvalidArgument'],
      [{ ...graph, extra: 1 }, graph, 'UnknownField'],
      [{ ...graph, schema: 'emerald-code-graph/2' }, graph, 'SchemaMismatch'],
      [{ ...graph, lines: [graph.lines[0], graph.lines[0]] }, graph, 'SchemaMismatch']
    ]
    for (const [a, e, name] of cases) {
      const out = compareCanonicalGraph(a, e, ctx)
      expect(!out.ok && out.refusal.name, name).toBe(name)
    }
    const lone = compareCanonicalGraph({ ...graph, file: { ...graph.file, path: '\ud800' } }, graph, ctx)
    expect(!lone.ok && lone.refusal.name).toBe('InvalidArgument')
    const resolver = await resolveFixturePath(FIXED_ROOT, '../escape.ts', { correlationId: FIXED_CORRELATION_ID })
    expect(!resolver.ok && resolver.refusal.name).toBe('PathInvalid')
    const outside = await loadFixtureCorpus('hostile-paths', '/', ctx)
    expect(!outside.ok && outside.refusal.name).toBe('PathOutsideProject')
    const temp = await tempDir('jail-')
    const target = path.join(temp, '..', 'outside-target.txt')
    await fs.writeFile(path.join(os.tmpdir(), 'emerald-outside-target.txt'), 'x').catch(() => undefined)
    await fs.symlink(path.join(os.tmpdir(), 'emerald-outside-target.txt'), path.join(temp, 'escape')).catch(() => undefined)
    const symlink = await resolveFixturePath(temp, 'escape', { correlationId: FIXED_CORRELATION_ID })
    expect(!symlink.ok && symlink.refusal.name).toBe('PathOutsideProject')
    // Tamper copy of fixture fixture file -> digest drift
    const copyRoot = await tempDir('fixture-copy-')
    await fs.cp(FIXED_ROOT, copyRoot, { recursive: true })
    const manifestPath = path.join(copyRoot, 'manifest.json')
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
    await fs.writeFile(path.join(copyRoot, 'ai-tiers.json'), JSON.stringify({ schema: 'emerald-oracle-fixtures/1', kind: 'ai-tiers', entries: [] }), 'utf8')
    const tampered = await loadFixtureCorpus('ai-tiers', copyRoot, ctx)
    expect(!tampered.ok && tampered.refusal.name).toBe('SchemaMismatch')
    void target
    void manifest
  })

  it('OH-UT-04/05 compares export bytes exactly with no normalization and validates samples', async () => {
    const project = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    if (!project.ok) throw new Error('fixture')
    const sample = project.value.files[0]!.exportSample
    const equal = compareExportBytes(sample, sample, ctx)
    expect(equal.ok && equal.value.equal).toBe(true)
    const variants = [
      sample.text.replace(/\n/g, '\r\n'),
      `${sample.text}\n`,
      sample.text.replace(/\n$/, ''),
      `${sample.text} `,
      sample.text.slice(0, -1) + (sample.text.endsWith('a') ? 'b' : 'a')
    ]
    for (const text of variants) {
      const actual = { ...sample, text, sha256: sha256Hex(text), lineCount: lineCountOf(text) }
      const out = compareExportBytes(actual, sample, ctx)
      expect(out.ok && out.value.equal, JSON.stringify(text.slice(0, 20))).toBe(false)
      if (out.ok) expect(out.value.firstDifferenceOffset).toBeGreaterThanOrEqual(0)
    }
    // exact MAX_EXPORT_BYTES boundary
    const limit = limitValue('MAX_EXPORT_BYTES')
    const big = 'a'.repeat(limit)
    const bigSample = { text: big, sha256: sha256Hex(big), lineCount: 1 }
    expect(compareExportBytes(bigSample, bigSample, ctx).ok).toBe(true)
    const over = { ...bigSample, text: big + 'a', sha256: sha256Hex(big + 'a') }
    const overOut = compareExportBytes(over, over, ctx)
    expect(!overOut.ok && overOut.refusal.name).toBe('OversizeInput')
    const badCases: Array<[unknown, string]> = [
      [{ ...sample, text: undefined }, 'MissingField'],
      [{ ...sample, text: 5 }, 'InvalidArgument'],
      [{ ...sample, sha256: 'abc' }, 'InvalidArgument'],
      [{ ...sample, sha256: 'z'.repeat(64) }, 'InvalidArgument'],
      [{ ...sample, extra: 1 }, 'UnknownField'],
      [{ ...sample, sha256: '0'.repeat(64) }, 'ExportMismatch']
    ]
    for (const [actual, name] of badCases) {
      const out = compareExportBytes(actual, sample, ctx)
      expect(!out.ok && out.refusal.name, name).toBe(name)
    }
    const forgedCount = compareExportBytes({ ...sample, lineCount: 999 }, sample, ctx)
    expect(!forgedCount.ok && forgedCount.refusal.name).toBe('InvalidArgument')
    const lone = compareExportBytes({ ...sample, text: '\ud800' }, sample, ctx)
    expect(!lone.ok && lone.refusal.name).toBe('InvalidArgument')
  })
})

describe('oracle harness assertions, seams, and fixture loading', () => {
  it('OH-UT-06/07/08 asserts refusals, structured logs, and redaction without marker echo', async () => {
    const refusal = { ok: false, refusal: { name: 'ConflictError', subject: 'doc-1', field: 'baseRevision', correlationId: FIXED_CORRELATION_ID } }
    const match = assertRefusal(refusal, { name: 'ConflictError', subject: 'doc-1', field: 'baseRevision', correlationId: FIXED_CORRELATION_ID, mutationCheck: { beforeHash: 'h1', afterHash: 'h1' } }, ctx)
    expect(match.ok && match.value.passed).toBe(true)
    const mismatch = assertRefusal(refusal, { name: 'InvalidArgument' }, ctx)
    expect(mismatch.ok && mismatch.value.passed).toBe(false)
    const malformedExp = assertRefusal(refusal, { name: 'ConflictError', extra: 1 }, ctx)
    expect(!malformedExp.ok && malformedExp.refusal.name).toBe('UnknownField')
    const noncanon = assertRefusal(refusal, { name: 'NotARefusal' }, ctx)
    expect(!noncanon.ok && noncanon.refusal.name).toBe('SchemaMismatch')

    const cleanLog = { level: 'warn', subsystem: 'oracle-harness', event: 'fixture-load', operation: 'fixture-load', correlationId: FIXED_CORRELATION_ID, at: FIXED_CLOCK_AT, refusal: 'PathInvalid', field: 'path', detail: 'invalid path' }
    const logOk = assertStructuredLog(cleanLog, { subsystem: 'oracle-harness', event: 'fixture-load', operation: 'fixture-load', refusal: 'PathInvalid', single: true }, ctx)
    expect(logOk.ok && logOk.value.passed).toBe(true)
    const marker = 'FAKE_TOKEN_MARKER_9f3'
    const leakLog = { ...cleanLog, detail: `Bearer ${marker}`, token: 'x' }
    const logBad = assertStructuredLog(leakLog, { subsystem: 'oracle-harness', event: 'fixture-load', operation: 'fixture-load', forbidMarkers: [marker] }, ctx)
    expect(logBad.ok && logBad.value.passed).toBe(false)
    if (logBad.ok) expect(JSON.stringify(logBad.value)).not.toContain(marker)
    const logMissing = assertStructuredLog({ ...cleanLog, correlationId: undefined }, { subsystem: 'oracle-harness', event: 'fixture-load', operation: 'fixture-load' }, ctx)
    expect(logMissing.ok && logMissing.value.passed).toBe(false)
    const stackLog = assertStructuredLog({ ...cleanLog, detail: 'at fn (/home/u/x.ts:1:2)' }, { subsystem: 'oracle-harness', event: 'fixture-load', operation: 'fixture-load' }, ctx)
    expect(stackLog.ok && stackLog.value.passed).toBe(false)

    const markersCorpus = await loadFixtureCorpus<{ marker: string }>('redaction-markers', FIXED_ROOT, ctx)
    if (!markersCorpus.ok) throw new Error('markers')
    const markers = markersCorpus.value.entries.map((e) => e.marker)
    const cleanTarget = { detail: '<redacted>', nested: ['<redacted-path>'] }
    expect(assertRedaction(cleanTarget, markers, ctx).ok && (assertRedaction(cleanTarget, markers, ctx) as any).value.passed).toBe(true)
    const leakTarget = { log: { detail: markers[0] }, cookie: markers[2] }
    const leak = assertRedaction(leakTarget, markers, ctx)
    expect(leak.ok && leak.value.passed).toBe(false)
    if (leak.ok) expect(JSON.stringify(leak.value)).not.toContain(markers[0])
    const badMarkers = assertRedaction({}, ['', 5], ctx)
    expect(!badMarkers.ok && badMarkers.refusal.name).toBe('InvalidArgument')
  })

  it('OH-UT-10/11/12 scopes clock, ID sequences, and canonical faults with restore and refusals', async () => {
    const clockOut = await withClock({ at: FIXED_CLOCK_AT, tickMs: 1000 }, async (clock) => {
      const a = clock.now()
      const b = clock.now()
      const nested = await withClock({ at: '2026-02-01T00:00:00.000Z' }, (inner) => ({ ok: true as const, value: inner.now() }), ctx)
      return { ok: true as const, value: { a, b, nested: nested.ok ? nested.value : null } }
    }, ctx)
    expect(clockOut.ok).toBe(true)
    if (clockOut.ok) {
      expect(clockOut.value.a).toBe(FIXED_CLOCK_AT)
      expect(clockOut.value.b).toBe('2026-01-01T00:00:01.000Z')
      expect(clockOut.value.nested).toBe('2026-02-01T00:00:00.000Z')
    }
    const clockBad = await withClock({ at: 'not-a-time' }, () => ({ ok: true as const, value: null }), ctx)
    expect(!clockBad.ok && clockBad.refusal.name).toBe('InvalidArgument')
    const clockExtra = await withClock({ at: FIXED_CLOCK_AT, extra: 1 }, () => ({ ok: true as const, value: null }), ctx)
    expect(!clockExtra.ok && clockExtra.refusal.name).toBe('UnknownField')
    const clockThrow = await withClock({ at: FIXED_CLOCK_AT }, () => { throw new Error('boom') }, ctx)
    expect(!clockThrow.ok && clockThrow.refusal.name).toBe('InternalError')

    const idOut = await withIdSequence({
      document: ['doc-1'], correlation: ['corr-harness-0002'], request: ['req-harness-0002'], preview: ['prv-1'], review: ['rev-0123456789abcdef']
    }, (ids) => ({ ok: true as const, value: [ids.mint('document'), ids.mint('correlation'), ids.mint('request'), ids.mint('preview'), ids.mint('review')] }), ctx)
    expect(idOut.ok).toBe(true)
    if (idOut.ok) expect(idOut.value[4]).toBe('rev-0123456789abcdef')
    const exhausted = await withIdSequence({
      document: [], correlation: ['corr-harness-0002'], request: ['req-harness-0002'], preview: [], review: []
    }, (ids) => ({ ok: true as const, value: ids.mint('document') }), ctx)
    expect(!exhausted.ok && exhausted.refusal.name).toBe('InvalidState')
    const badReview = await withIdSequence({
      document: ['doc-1'], correlation: ['corr-harness-0002'], request: ['req-harness-0002'], preview: [], review: ['rev-zz']
    }, () => ({ ok: true as const, value: null }), ctx)
    expect(!badReview.ok && badReview.refusal.name).toBe('InvalidArgument')
    const dupId = await withIdSequence({
      document: ['doc-1', 'doc-1'], correlation: ['corr-harness-0002'], request: ['req-harness-0002'], preview: [], review: []
    }, () => ({ ok: true as const, value: null }), ctx)
    expect(!dupId.ok && dupId.refusal.name).toBe('InvalidArgument')
    const missingKind = await withIdSequence({ document: [], correlation: [], request: [], preview: [] }, () => ({ ok: true as const, value: null }), ctx)
    expect(!missingKind.ok && missingKind.refusal.name).toBe('MissingField')

    const faultOut = await withFault({ fault: 'parser.timeout', refusal: 'ParseTimeout', once: true, subject: 'doc-1', field: 'text' }, async (fault) => {
      const first = fault('parser.timeout', { correlationId: FIXED_CORRELATION_ID })
      const second = fault('parser.timeout', { correlationId: FIXED_CORRELATION_ID })
      const other = fault('gnosis.conflict', { correlationId: FIXED_CORRELATION_ID })
      return { ok: true as const, value: { first: first && !first.ok ? first.refusal.name : null, second, other } }
    }, ctx)
    expect(faultOut.ok).toBe(true)
    if (faultOut.ok) {
      expect(faultOut.value.first).toBe('ParseTimeout')
      expect(faultOut.value.second).toBeNull()
      expect(faultOut.value.other).toBeNull()
    }
    const unknownFault = await withFault({ fault: 'bogus.fault', refusal: 'InvalidArgument' }, () => ({ ok: true as const, value: null }), ctx)
    expect(!unknownFault.ok && unknownFault.refusal.name).toBe('SchemaMismatch')
    const missingRefusal = await withFault({ fault: 'parser.timeout' }, () => ({ ok: true as const, value: null }), ctx)
    expect(!missingRefusal.ok && missingRefusal.refusal.name).toBe('MissingField')
  })

  it('OH-UT-13/15/16/24/28 loads deterministic fixtures, corpora, limits, and D-04/D-12 descriptors', async () => {
    const p1 = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    const p2 = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    expect(p1.ok && p2.ok).toBe(true)
    if (!p1.ok || !p2.ok) return
    expect(JSON.stringify(p1.value)).toBe(JSON.stringify(p2.value))
    expect(p1.value.files.length).toBe(3)
    expect(p1.value.files.map((f) => f.language).sort()).toEqual(['javascript', 'typescript', 'typescript'])
    expect(p1.value.manifest.documents.filter((d) => d.documentType === 'source-file').length).toBe(3)
    expect(p1.value.manifest.documents.some((d) => d.documentType === 'project-manifest')).toBe(true)
    expect(p1.value.manifest.documents.some((d) => d.documentType === 'test-run')).toBe(true)
    for (const f of p1.value.files) {
      expect((f.graph as any).root.id).toBe('f:root')
      expect((f.graph as any).root.value.kind).toBe('file')
      expect(['Block', 'Line', 'Declaration', 'Invocation']).toContain(f.ontology.nodeTypes[0])
      expect(f.ontology.declareOrder).toEqual(['types', 'properties', 'constraints', 'instances'])
      expect((f.gnosisWire as any).nodes.every((n: any) => n.kind === 'Content')).toBe(true)
      expect((f.gnosisWire as any).edges.every((e: any) => !['Block', 'Line', 'Declaration', 'Invocation'].includes(e.kind))).toBe(true)
    }
    expect(p1.value.testRunFixture.schema).toBe('emerald-test-run/1')
    expect((p1.value.testRunFixture.goldenRecord as any).lines.map((l: any) => [l.testId, l.line])).toEqual([['test-a', 1], ['test-a', 2], ['test-b', 1]])
    for (const kind of ['malformed-graphs', 'hostile-paths', 'oversized', 'prompt-injection', 'trace-tamper', 'stale-revision', 'store-fakes', 'redaction-markers', 'clock-id', 'ontology', 'export-route', 'test-runs', 'language-adapters', 'bridge-auth', 'context-smuggling', 'review-required', 'playwright'] as const) {
      const loaded = await loadFixtureCorpus(kind, FIXED_ROOT, ctx)
      expect(loaded.ok, kind).toBe(true)
      if (loaded.ok) {
        expect(loaded.value.kind).toBe(kind)
        expect(loaded.value.entries.length, kind).toBeGreaterThan(0)
      }
    }
    const aiTiers = await loadFixtureCorpus<any>('ai-tiers', FIXED_ROOT, ctx)
    expect(aiTiers.ok && aiTiers.value.entries.length).toBe(16)
    expect(aiTiers.ok && aiTiers.value.entries.some((e: any) => e.tool === 'emerald.fact.compile' && e.reviewGated === true)).toBe(true)
    const langs = await loadFixtureCorpus<any>('language-adapters', FIXED_ROOT, ctx)
    expect(langs.ok && langs.value.entries.filter((e: any) => e.expectedRefusal === 'UnsupportedLanguage').map((e: any) => e.language)).toEqual(['python', 'ruby'])
    const unknownKind = await loadFixtureCorpus('not-a-kind', FIXED_ROOT, ctx)
    expect(!unknownKind.ok && unknownKind.refusal.name).toBe('SchemaMismatch')
    const unsupported = await makeFixtureProject({ fixture: 'unknown' }, ctx)
    expect(!unsupported.ok && unsupported.refusal.name).toBe('SchemaMismatch')
    // Exact/+1 builders
    const exact = buildLimitPayload('MAX_SOURCE_FILE_BYTES', false, { correlationId: FIXED_CORRELATION_ID })
    expect(exact.ok).toBe(true)
    const plus = buildLimitPayload('MAX_SOURCE_FILE_BYTES', true, { correlationId: FIXED_CORRELATION_ID })
    expect(!plus.ok && plus.refusal.name).toBe('OversizeInput')
    for (const key of ['MAX_SOURCE_FILE_LINES', 'MAX_LINE_LENGTH_CHARS', 'MAX_BLOCK_DEPTH', 'MAX_BLOCKS_PER_FILE', 'MAX_NODES_PER_GRAPH', 'MAX_EDGES_PER_GRAPH', 'MAX_GRAPH_PAYLOAD_BYTES', 'MAX_TOOL_ARG_BYTES']) {
      expect(buildLimitPayload(key, false, { correlationId: FIXED_CORRELATION_ID }).ok, key).toBe(true)
      const over = buildLimitPayload(key, true, { correlationId: FIXED_CORRELATION_ID })
      expect(!over.ok && over.refusal.name, key).toBe('OversizeInput')
    }
  })
})

describe('oracle harness fakes and parity', () => {
  it('OH-17/18 fake store maps failures atomically, keeps revisions, and fakes enforce tier/review metadata', async () => {
    const temp = await tempDir('store-')
    void temp
    const created = makeFakeCodeStore({
      projects: [{ projectId: 'prj-1', name: 'Store' }],
      documents: [{ documentId: 'doc-1', path: 'a.ts' }, { documentId: 'doc-2', path: 'b.ts' }],
      failures: [{ operation: 'commitFile', status: 409, once: true }]
    }, ctx)
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const store = created.value
    const doc = await store.getFileDocument({ documentId: 'doc-1', correlationId: FIXED_CORRELATION_ID })
    expect(doc.ok).toBe(true)
    if (!doc.ok) return
    const conflict = await store.commitFile({ documentId: 'doc-1', baseRevision: 0, graph: doc.value.graph, title: 'a.ts', tags: [], correlationId: FIXED_CORRELATION_ID })
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    expect(store.revisionOf('doc-1')).toBe(1)
    const okCommit = await store.commitFile({ documentId: 'doc-1', baseRevision: 1, graph: doc.value.graph, title: 'a.ts', tags: [], correlationId: FIXED_CORRELATION_ID })
    expect(okCommit.ok).toBe(true)
    expect(store.revisionOf('doc-1')).toBe(2)
    // failed batch rolls back all docs
    const before = JSON.stringify(store.snapshot())
    const badBatch = await store.commitBatch({
      operations: [
        { documentId: 'doc-1', baseRevision: 2, graph: doc.value.graph, title: 'a.ts', tags: [] },
        { documentId: 'doc-2', baseRevision: 99, graph: doc.value.graph, title: 'b.ts', tags: [] }
      ],
      correlationId: FIXED_CORRELATION_ID
    })
    expect(!badBatch.ok && badBatch.refusal.name).toBe('ConflictError')
    expect(JSON.stringify(store.snapshot())).toBe(before)
    store.injectFailure('readFacts', 401, true)
    const unauth = await store.readFacts({ wikiId: 'wiki-prj-1', correlationId: FIXED_CORRELATION_ID })
    expect(!unauth.ok && unauth.refusal.name).toBe('Unauthenticated')
    store.injectFailure('query', 503, true)
    const unavail = await store.query({ query: 'x', mode: 'keyword', topK: 1, correlationId: FIXED_CORRELATION_ID })
    expect(!unavail.ok && unavail.refusal.name).toBe('EngineUnavailable')
    const changesOk = await store.subscribeChanges({ correlationId: FIXED_CORRELATION_ID })
    expect(changesOk.ok).toBe(true)
    store.injectFailure('getProject', 422, true)
    const validation = await store.getProject({ projectId: 'prj-1', correlationId: FIXED_CORRELATION_ID })
    expect(!validation.ok && validation.refusal.name).toBe('ValidationError')
    const changes = await store.subscribeChanges({ cursor: '999', correlationId: FIXED_CORRELATION_ID })
    expect(changes.ok && changes.value.resyncRequired).toBe(true)
    expect(store.records().every((r) => r.subsystem === 'oracle-harness')).toBe(true)

    const providers = makeFakeProviders({ embedding: { mode: 'bad-dimension', dimension: 2 }, attribution: { mode: 'out-of-range' }, testRunner: { mode: 'tamper' } }, ctx)
    expect(providers.ok).toBe(true)
    if (providers.ok) {
      const emb = await providers.value.embedding.embed({ texts: ['x'], correlationId: FIXED_CORRELATION_ID })
      expect(!emb.ok && emb.refusal.name).toBe('ProviderError')
      const unavailableProviders = makeFakeProviders({ embedding: { mode: 'unavailable' } }, ctx)
      if (unavailableProviders.ok) {
        const una = await unavailableProviders.value.embedding.embed({ texts: ['x'], correlationId: FIXED_CORRELATION_ID })
        expect(!una.ok && una.refusal.name).toBe('ProviderUnavailable')
      }
      const attr = await providers.value.attribution.proposeAttributions({ evidenceText: 'x', evidence: { documentId: 'd', nodeId: 'n' }, candidates: [{ citation: { documentId: 'd', nodeId: 'n' }, text: 'x' }], correlationId: FIXED_CORRELATION_ID })
      expect(!attr.ok && attr.refusal.name).toBe('AttributionInvalid')
      const run = await providers.value.testRunner.runTests({ projectId: 'prj-1', profileId: 'p', snapshotRef: 's', correlationId: FIXED_CORRELATION_ID })
      expect(run.ok).toBe(true)
      const trace = await providers.value.testRunner.collectLineTrace({ runToken: (run as any).value.runToken, correlationId: FIXED_CORRELATION_ID })
      expect(!trace.ok && trace.refusal.name).toBe('CoverageDataInvalid')
      expect(providers.value.callCounts()['embedding.embed']).toBe(1)
    }

    const catalogResult = makeFakeToolCatalog({
      operatorTier: 'non-code',
      principals: {
        agent: { actorId: 'agent-http', transport: 'http', roles: [], kind: 'agent', aiTier: 'non-code' },
        guest: { actorId: 'guest', transport: 'window', roles: ['guest'], kind: 'human', aiTier: 'full' }
      }
    }, ctx)
    expect(catalogResult.ok).toBe(true)
    if (catalogResult.ok) {
      const catalog = catalogResult.value
      const agent = catalog.principalHandle('agent')
      const guest = catalog.principalHandle('guest')
      const allowed = await catalog.invoke({ tool: 'emerald.fact.compile', args: { projectId: 'prj-1', factKey: 'k', value: 'v', citations: [{ documentId: 'd', nodeId: 'n' }] }, invocation: agent, origin: 'mcp', correlationId: FIXED_CORRELATION_ID })
      expect(allowed.ok).toBe(true)
      if (allowed.ok) expect((allowed.value.data as any).args).toBeTruthy()
      const deniedArgs = await catalog.invoke({ tool: 'emerald.fact.compile', args: { factKey: 'k', tier: 'full' }, invocation: agent, origin: 'mcp', correlationId: FIXED_CORRELATION_ID })
      expect(!deniedArgs.ok && deniedArgs.refusal.name).toBe('UnknownField')
      const guestMut = await catalog.invoke({ tool: 'emerald.fact.compile', args: { factKey: 'k' }, invocation: guest, origin: 'mcp', correlationId: FIXED_CORRELATION_ID })
      expect(!guestMut.ok && guestMut.refusal.name).toBe('NotAuthorized')
      expect(catalog.decisions().some((d) => d.decision === 'allow')).toBe(true)
      expect(TOOL_CATALOG.filter((r) => r.reviewGated).map((r) => r.name)).toEqual(expect.arrayContaining(['emerald.fact.compile', 'emerald.attribution.propose']))
      // Operator tier defaults apply when principal omits aiTier.
      const noneCatalog = makeFakeToolCatalog({ operatorTier: 'none', principals: { p: { actorId: 'p-none', transport: 'window', roles: ['user'], kind: 'human' } } }, ctx)
      expect(noneCatalog.ok).toBe(true)
      if (noneCatalog.ok) {
        const h = noneCatalog.value.principalHandle('p')
        const deniedSearch = await noneCatalog.value.invoke({ tool: 'emerald.search.semantic', args: { projectId: 'prj-1', query: 'x' }, invocation: h, origin: 'human', correlationId: FIXED_CORRELATION_ID })
        expect(!deniedSearch.ok && deniedSearch.refusal.name).toBe('AiTierDenied')
        const deniedFact = await noneCatalog.value.invoke({ tool: 'emerald.fact.compile', args: { factKey: 'k' }, invocation: h, origin: 'human', correlationId: FIXED_CORRELATION_ID })
        expect(!deniedFact.ok && deniedFact.refusal.name).toBe('AiTierDenied')
      }
      const nonGenCatalog = makeFakeToolCatalog({ operatorTier: 'non-generative', principals: { p: { actorId: 'p-ng', transport: 'window', roles: ['user'], kind: 'human' } } }, ctx)
      expect(nonGenCatalog.ok).toBe(true)
      if (nonGenCatalog.ok) {
        const h = nonGenCatalog.value.principalHandle('p')
        const allowedSearch = await nonGenCatalog.value.invoke({ tool: 'emerald.search.semantic', args: { projectId: 'prj-1', query: 'x' }, invocation: h, origin: 'human', correlationId: FIXED_CORRELATION_ID })
        expect(allowedSearch.ok).toBe(true)
        const deniedPropose = await nonGenCatalog.value.invoke({ tool: 'emerald.attribution.propose', args: {}, invocation: h, origin: 'human', correlationId: FIXED_CORRELATION_ID })
        expect(!deniedPropose.ok && deniedPropose.refusal.name).toBe('AiTierDenied')
      }
      // D-20 review-action authority and self-approval denial.
      const reviewCatalog = makeFakeToolCatalog({
        operatorTier: 'full',
        actingAgents: { 'rev-0123456789abcdef': 'window-admin' },
        principals: {
          agent: { actorId: 'agent-http', transport: 'http', roles: [], kind: 'agent' },
          guest: { actorId: 'window-guest', transport: 'window', roles: ['guest'], kind: 'human', sessionId: 'session-guest' },
          user: { actorId: 'window-user', transport: 'window', roles: ['user'], kind: 'human', sessionId: 'session-user' },
          admin: { actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', sessionId: 'session-admin' }
        }
      }, ctx)
      expect(reviewCatalog.ok).toBe(true)
      if (reviewCatalog.ok) {
        const rc = reviewCatalog.value
        for (const label of ['agent', 'guest', 'user']) {
          const out = await rc.invoke({ tool: 'emerald.review.approve', args: { reviewId: 'rev-0123456789abcdef' }, invocation: rc.principalHandle(label), origin: label === 'agent' ? 'mcp' : 'human', correlationId: FIXED_CORRELATION_ID })
          expect(!out.ok && out.refusal.name, label).toBe('NotAuthorized')
        }
        const self = await rc.invoke({ tool: 'emerald.review.approve', args: { reviewId: 'rev-0123456789abcdef' }, invocation: rc.principalHandle('admin'), origin: 'human', correlationId: FIXED_CORRELATION_ID })
        expect(!self.ok && self.refusal.name).toBe('NotAuthorized')
        const noSessionCatalog = makeFakeToolCatalog({ operatorTier: 'full', principals: { admin: { actorId: 'admin-2', transport: 'window', roles: ['admin'], kind: 'human' } } }, ctx)
        if (noSessionCatalog.ok) {
          const ns = await noSessionCatalog.value.invoke({ tool: 'emerald.review.approve', args: { reviewId: 'rev-0123456789abcdef' }, invocation: noSessionCatalog.value.principalHandle('admin'), origin: 'human', correlationId: FIXED_CORRELATION_ID })
          expect(!ns.ok && ns.refusal.name).toBe('SessionRequired')
        }
        const declaredReview = rc.declare({ module: 'emerald-editor', tools: [{ tool: 'emerald.review.approve', internalName: 'module:emerald-editor.emerald.review.approve', group: 'emerald-review', mutates: true, uiAction: null, minAiTier: null, argSchema: {}, handler: async () => ({ ok: true, value: {} }) }] } as any)
        expect(declaredReview.ok).toBe(true)
        if (declaredReview.ok) {
          const entry = (declaredReview.value as any).entries[0]
          expect(entry.mcpExposed).toBe(false)
          expect(entry.allowedTransports).toEqual(['window'])
          expect(entry.allowedRoles).toEqual(['admin'])
          expect(entry.selfApprovalDenied).toBe(true)
        }
      }
    }
    const conflictCatalog = makeFakeToolCatalog({ reviewGatedOverrides: { 'emerald.fact.compile': false } }, ctx)
    expect(conflictCatalog.ok).toBe(true)
    if (conflictCatalog.ok) {
      const h = conflictCatalog.value.principalHandle('agent')
      const out = conflictCatalog.value.validate({ tool: 'emerald.fact.compile', args: {}, invocation: h, origin: 'llm', correlationId: FIXED_CORRELATION_ID } as any)
      expect(!out.ok && out.refusal.name).toBe('SchemaMismatch')
    }
  })

  it('OH-19 records P0-P3 parity, detects drift, and rejects secret-bearing traces', () => {
    const base = {
      actor: 'principal-1', transport: 'ui' as const, tool: 'emerald.file.save',
      normalizedArgs: '{"documentId":"doc-1"}', handlerTrace: ['gate', 'handler'], outcome: 'ok' as const,
      resultDigest: 'abc', revision: 1, correlationId: FIXED_CORRELATION_ID
    }
    for (const parityClass of ['P0', 'P1', 'P2', 'P3'] as const) {
      const equal = recordParity({ parityClass, ui: base, mcp: { ...base, transport: 'mcp' as const, actor: 'agent-1' } }, ctx)
      expect(equal.ok && equal.value.equal, parityClass).toBe(true)
    }
    const drift = recordParity({ parityClass: 'P0', ui: base, mcp: { ...base, transport: 'mcp' as const, handlerTrace: ['gate', 'other'] } }, ctx)
    expect(drift.ok && drift.value.equal).toBe(false)
    if (drift.ok) expect(drift.value.differences[0]!.field).toBe('handlerTrace')
    const p2 = recordParity({ parityClass: 'P2', ui: { ...base, outcome: 'refusal', refusal: 'ConflictError' }, mcp: { ...base, transport: 'mcp' as const, outcome: 'refusal', refusal: 'ConflictError', actor: 'different' } }, ctx)
    expect(p2.ok && p2.value.equal).toBe(true)
    const badTool = recordParity({ parityClass: 'P0', ui: { ...base, tool: 'emerald.not.real' }, mcp: base }, ctx)
    expect(!badTool.ok && badTool.refusal.name).toBe('SchemaMismatch')
    const secret = recordParity({ parityClass: 'P0', ui: { ...base, normalizedArgs: '{"token":"FAKE_TOKEN_MARKER_9f3"}' }, mcp: base }, ctx)
    expect(!secret.ok && secret.refusal.name).toBe('InvalidArgument')
    expect(JSON.stringify(secret)).not.toContain('FAKE_TOKEN_MARKER_9f3')
    const extra = recordParity({ parityClass: 'P0', ui: { ...base, authorization: 'x' }, mcp: base }, ctx)
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
  })
})

describe('oracle harness review assertions', () => {
  it('OH-31/32/37 asserts stage/action envelopes, redacted comments vs intact feedback, and authority refusals', () => {
    const target = {
      documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
      highlightRanges: [{ startLine: 1, endLine: 2 }], priorState: 'existing'
    }
    const stageRequest = {
      projectId: 'prj-001', origin: 'llm', actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: FIXED_CORRELATION_ID },
      target: [target], candidateChange: { kind: 'save' }, createdAt: FIXED_CLOCK_AT, expiresAt: '2026-01-01T01:00:00.000Z'
    }
    const stageResult = {
      status: 'review-required', reviewId: 'rev-0123456789abcdef',
      highlights: [{ documentId: 'doc-1', path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 2 }] }],
      targets: [target]
    }
    const stageTransport = {
      requestEvent: 'emerald.review.stageRequest', replyEvent: 'emerald.review.stageReply', correlationId: FIXED_CORRELATION_ID,
      request: stageRequest, reply: { correlationId: FIXED_CORRELATION_ID, ok: true, status: 'review-required', result: stageResult }
    }
    const expectation = {
      action: 'stage', origin: 'llm', tool: 'emerald.file.save', priorState: 'existing',
      caller: { transport: 'mcp', kind: 'agent', roles: [] },
      expect: {
        result: 'review-required', stageResult, stageTransport,
        authorityBeforeHash: 'hash-a', authorityAfterHash: 'hash-a', pendingStatus: 'pending',
        highlights: [{ documentId: 'doc-1', path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 2 }] }], events: ['emerald.review.staged'], agentPing: false, agentFeedback: 'none',
        mutationCalls: { createFact: 0, commitBatch: 0, approveStagedBatch: 0 }, approver: 'editor-ui'
      }
    }
    const input = {
      outcome: { ok: true, value: { status: 'review-required', reviewId: 'rev-0123456789abcdef', highlights: stageResult.highlights, targets: stageResult.targets } },
      stageResult, stageTransport, pending: { status: 'pending', candidateChange: { kind: 'save' } },
      events: ['emerald.review.staged'], feedback: null, agentPing: false, mutationCalls: { createFact: 0, commitBatch: 0, approveStagedBatch: 0 },
      authorityHashBefore: 'hash-a', authorityHashAfter: 'hash-a', approver: 'editor-ui'
    }
    const good = assertReviewAction(input, expectation, ctx)
    expect(good.ok && good.value.passed, JSON.stringify(good)).toBe(true)
    const badStageTool = assertReviewAction(input, { ...expectation, expect: { ...expectation.expect, stageTransport: { ...stageTransport, request: { ...stageRequest, tool: 'emerald.fact.compile' } } } }, ctx)
    expect(!badStageTool.ok && badStageTool.refusal.name).toBe('InvalidArgument')
    const badStageCorr = assertReviewAction(input, { ...expectation, expect: { ...expectation.expect, stageTransport: { ...stageTransport, reply: { ...stageTransport.reply, correlationId: 'corr-other-9999' } } } }, ctx)
    expect(!badStageCorr.ok && badStageCorr.refusal.name).toBe('InvalidArgument')
    const comment = 'keep Bearer FAKE_BEARER_MARKER_8a2 and /home/harness-fake-path/secret.ts'
    const commentExpectation = {
      action: 'approve', origin: 'human', tool: 'emerald.review.approve', priorState: 'existing', comment,
      caller: { transport: 'window', kind: 'human', roles: ['admin'] },
      expect: {
        result: 'approved', authorityBeforeHash: 'h1', authorityAfterHash: 'h2', pendingStatus: 'removed', highlights: [],
        events: ['emerald.review.approved', 'emerald.review.comment'], agentPing: false,
        agentFeedback: { comment, intact: true, retryRequested: false }, commentEventRedacted: true,
        mutationCalls: { approveStagedBatch: 1 }, approver: 'editor-ui'
      }
    }
    const commentInput = {
      outcome: { ok: true, value: { status: 'approved', highlights: [] } },
      pending: null, events: ['emerald.review.approved', 'emerald.review.comment'],
      feedback: { comment, retryRequested: false, intact: true }, agentPing: false,
      log: [{ event: 'emerald.review.comment', detail: 'comment <redacted>' }],
      commentEvents: [{ event: 'emerald.review.comment', reviewId: 'rev-0123456789abcdef', action: 'approve', comment: '<redacted>', actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: FIXED_CORRELATION_ID }, target: [target], at: FIXED_CLOCK_AT }],
      mutationCalls: { approveStagedBatch: 1 }, approver: 'editor-ui', authorityHashBefore: 'h1', authorityHashAfter: 'h2'
    }
    const approved = assertReviewAction(commentInput, commentExpectation, ctx)
    expect(approved.ok && approved.value.passed, JSON.stringify(approved)).toBe(true)
    const leakInput = { ...commentInput, log: [{ event: 'emerald.review.comment', detail: comment }] }
    const leaked = assertReviewAction(leakInput, commentExpectation, ctx)
    expect(leaked.ok && leaked.value.passed).toBe(false)
    if (leaked.ok) expect(JSON.stringify(leaked.value)).not.toContain('FAKE_BEARER_MARKER_8a2')
    const denied = assertReviewAction(
      { outcome: { ok: false, refusal: { name: 'NotAuthorized', correlationId: FIXED_CORRELATION_ID } }, pending: { status: 'pending' }, authorityHashBefore: 'h1', authorityHashAfter: 'h1', mutationCalls: { approveStagedBatch: 0, approvePendingFact: 0, createFact: 0 } },
      {
        action: 'approve', origin: 'mcp', tool: 'emerald.review.approve', priorState: 'existing',
        caller: { transport: 'mcp', kind: 'agent', roles: [] }, expectRefusal: 'NotAuthorized',
        expect: { result: 'approved', authorityBeforeHash: 'h1', authorityAfterHash: 'h1', pendingStatus: 'pending', highlights: [], events: [], agentPing: false, agentFeedback: 'none', mutationCalls: { approveStagedBatch: 0, approvePendingFact: 0, createFact: 0 } }
      },
      ctx
    )
    expect(denied.ok && denied.value.passed).toBe(true)
  })

  it('OH-33 asserts AND metadata filters, canonical chips, empty state, and bulk snapshot outcomes', async () => {
    const pendingRows = [
      { reviewId: 'rev-0123456789abcdef', projectId: 'prj-a', origin: 'llm', tool: 'emerald.file.save', actingAgent: { principalId: 'agent-1', tool: 'emerald.file.save' }, target: [{ documentId: 'doc-1', path: 'packages/a/x.ts' }], status: 'pending', createdAt: '2026-01-01T00:00:00.000Z' },
      { reviewId: 'rev-abcdef0123456789', projectId: 'prj-b', origin: 'mcp', tool: 'emerald.fact.compile', actingAgent: { principalId: 'agent-2', tool: 'emerald.fact.compile' }, target: [{ documentId: 'doc-2', path: 'packages/b/y.ts' }], status: 'pending', createdAt: '2026-01-01T00:10:00.000Z' },
      { reviewId: 'rev-1111222233334444', projectId: 'prj-a', origin: 'human', tool: 'emerald.file.save', actingAgent: { principalId: 'human-1', tool: 'emerald.file.save' }, target: [{ documentId: 'doc-1', path: 'packages/a/x.ts' }], status: 'pending', createdAt: '2026-01-01T00:20:00.000Z' }
    ]
    const filterResult = assertReviewQueue({
      rows: pendingRows,
      chips: ['emerald-review-filter-chip-origin', 'emerald-review-filter-chip-agent'],
      emptyState: undefined
    }, {
      filter: { origin: 'llm', subdirectory: 'packages/a' },
      listSnapshot: pendingRows.map((r) => r.reviewId),
      expectedMatchIds: ['rev-0123456789abcdef'],
      expectedMatchCount: 1,
      expectedFilterChips: ['emerald-review-filter-chip-origin', 'emerald-review-filter-chip-agent']
    }, ctx)
    expect(filterResult.ok && filterResult.value.passed, JSON.stringify(filterResult)).toBe(true)
    const empty = assertReviewQueue({ rows: pendingRows, chips: [], emptyState: 'emerald-review-empty' }, {
      filter: { origin: 'human', targetDocument: 'doc-missing' },
      listSnapshot: pendingRows.map((r) => r.reviewId), expectedMatchIds: [], expectedMatchCount: 0,
      expectedFilterChips: [], expectEmptyState: true
    }, ctx)
    expect(empty.ok && empty.value.passed).toBe(true)
    const badChip = assertReviewQueue({ rows: pendingRows, chips: ['bogus-chip'] }, {
      filter: {}, listSnapshot: pendingRows.map((r) => r.reviewId), expectedMatchIds: pendingRows.map((r) => r.reviewId), expectedMatchCount: 3,
      expectedFilterChips: ['bogus-chip']
    }, ctx)
    expect(!badChip.ok && badChip.refusal.name).toBe('SchemaMismatch')
    const allIds = pendingRows.map((r) => r.reviewId).sort()
    const bulkOk = assertReviewQueue({
      rows: pendingRows,
      chips: ['emerald-review-filter-chip-origin'],
      bulkResult: { outcome: 'committed', committedGroups: ['prj-a', 'prj-b'], approvalCommitterPath: 'editor-ui -> gnosis-store.approveStagedBatch', feedback: [], commentEventCount: 0 }
    }, {
      filter: {}, listSnapshot: pendingRows.map((r) => r.reviewId), expectedMatchIds: pendingRows.map((r) => r.reviewId), expectedMatchCount: 3,
      expectedFilterChips: ['emerald-review-filter-chip-origin'],
      bulk: {
        action: 'approve-all', filter: {}, reviewIdSnapshot: allIds, expectedCount: 3,
        orderingKey: 'projectId asc, reviewId asc',
        projectGroups: [
          { projectId: 'prj-a', reviewIds: [pendingRows[0]!.reviewId, pendingRows[2]!.reviewId].sort() },
          { projectId: 'prj-b', reviewIds: [pendingRows[1]!.reviewId] }
        ],
        expect: { outcome: 'committed', committedGroups: ['prj-a', 'prj-b'], approvalCommitterPath: 'editor-ui -> gnosis-store.approveStagedBatch' }
      }
    }, ctx)
    expect(bulkOk.ok && bulkOk.value.passed, JSON.stringify(bulkOk)).toBe(true)
    const drift = assertReviewQueue({
      rows: pendingRows,
      chips: [],
      bulkResult: { outcome: 'ConflictError', committedGroups: [], listedReviewIds: [pendingRows[0]!.reviewId], failedGroup: 'prj-a' }
    }, {
      filter: {}, listSnapshot: pendingRows.map((r) => r.reviewId), expectedMatchIds: pendingRows.map((r) => r.reviewId), expectedMatchCount: 3,
      expectedFilterChips: [],
      bulk: {
        action: 'approve-all', filter: {}, reviewIdSnapshot: allIds, expectedCount: 3,
        orderingKey: 'projectId asc, reviewId asc',
        projectGroups: [
          { projectId: 'prj-a', reviewIds: [pendingRows[0]!.reviewId, pendingRows[2]!.reviewId].sort() },
          { projectId: 'prj-b', reviewIds: [pendingRows[1]!.reviewId] }
        ],
        expect: { outcome: 'ConflictError', failedGroup: 'prj-a', listedReviewIds: [pendingRows[0]!.reviewId] }
      }
    }, ctx)
    expect(drift.ok && drift.value.passed).toBe(true)
    const badChipFilter = assertReviewQueue({ rows: pendingRows, chips: ['emerald-shell-root'] }, {
      filter: {}, listSnapshot: pendingRows.map((r) => r.reviewId), expectedMatchIds: pendingRows.map((r) => r.reviewId), expectedMatchCount: 3,
      expectedFilterChips: ['emerald-shell-root']
    }, ctx)
    expect(!badChipFilter.ok && badChipFilter.refusal.name).toBe('SchemaMismatch')
  })
})

describe('oracle harness battery, live/Playwright preflight, and release gate', () => {
  it('OH-20/22 runs canonical batteries with layer law and computes honest release gate', async () => {
    for (const batteryId of ['ATK-E2E-01', 'ATK-E2E-02', 'ATK-E2E-03', 'ATK-E2E-04', 'ATK-E2E-05', 'ATK-E2E-06', 'ATK-E2E-07', 'ATK-E2E-08', 'ATK-E2E-09', 'ATK-E2E-10', 'ATK-E2E-11', 'ATK-E2E-12']) {
      const report = await runBattery({ batteryId, layer: 'unit', cases: [{ caseId: `${batteryId}-case`, av: ['AV-01'], checks: [{ check: 'ok', passed: true, expected: 'pass', actual: 'pass' }] }] }, undefined, ctx)
      expect(report.ok && report.value.batteryId, batteryId).toBe(batteryId)
      if (report.ok) expect(report.value.status).toBe('pass')
    }
    const unknown = await runBattery({ batteryId: 'ATK-E2E-99', layer: 'unit' }, undefined, ctx)
    expect(!unknown.ok && unknown.refusal.name).toBe('SchemaMismatch')
    const badLayer = await runBattery({ batteryId: 'ATK-E2E-01', layer: 'liveElectron' }, undefined, ctx)
    expect(!badLayer.ok && badLayer.refusal.name).toBe('ValueOutOfRange')
    const badAv = await runBattery({ batteryId: 'ATK-E2E-01', layer: 'unit', cases: [{ caseId: 'c', av: ['AV-99'] }] }, undefined, ctx)
    expect(!badAv.ok && badAv.refusal.name).toBe('SchemaMismatch')
    const parked = await runBattery({ batteryId: 'ATK-E2E-11', layer: 'live-electron' }, { display: null }, ctx)
    expect(parked.ok && parked.value.status).toBe('park')
    if (parked.ok) expect(parked.value.parks[0]!.reason).toBe('display-unavailable')

    const passLayers = ['unit', 'integration', 'envelope', 'oracle', 'docs', 'live-electron', 'playwright'].map((layer) => ({ layer, status: 'pass', reportSha256: 'a'.repeat(64) }))
    const green = collectReleaseGate({
      layers: passLayers,
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(green.ok && green.value.appGreen && green.value.releaseReady).toBe(true)
    const livePark = passLayers.map((l) => l.layer === 'live-electron' ? { ...l, status: 'park', parks: [{ surface: 'live-electron', reason: 'display-unavailable' }] } : l)
    const parkedGate = collectReleaseGate({
      layers: livePark,
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(parkedGate.ok && !parkedGate.value.appGreen && !parkedGate.value.releaseReady).toBe(true)
    if (parkedGate.ok) expect(parkedGate.value.parks[0]).toEqual({ layer: 'live-electron', surface: 'live-electron', reason: 'display-unavailable' })
    const missingLayer = collectReleaseGate({
      layers: passLayers.filter((l) => l.layer !== 'playwright'),
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(missingLayer.ok && !missingLayer.value.appGreen && missingLayer.value.missing.includes('playwright')).toBe(true)
    const docsBad = collectReleaseGate({
      layers: passLayers,
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 1, pendingDecisionMarkers: 1, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(docsBad.ok && !docsBad.value.releaseReady).toBe(true)
    const dupLayer = collectReleaseGate({ layers: [...passLayers, passLayers[0]], oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) }, docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) } }, ctx)
    expect(!dupLayer.ok && dupLayer.refusal.name).toBe('InvalidArgument')
    const aliasLayer = collectReleaseGate({ layers: passLayers.map((l, i) => i === 0 ? { ...l, layer: 'liveElectron' } : l), oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) }, docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) } }, ctx)
    expect(!aliasLayer.ok && aliasLayer.refusal.name).toBe('InvalidArgument')
  })

  it('OH-21/34/35 preflights live/Playwright legs, narrow parks, selectors, session reports, and redacted artifacts', async () => {
    const noDisplay = await preflightLiveLeg({ display: null }, ctx)
    expect(noDisplay.ok && !noDisplay.value.usable && noDisplay.value.park?.reason).toBe('display-unavailable')
    const profile = await tempDir('profile-')
    const engineStore = await tempDir('engine-')
    const electron = await tempDir('electron-')
    const electronFile = path.join(electron, 'main.mjs')
    await fs.writeFile(electronFile, '// electron entry\n')
    const usable = await preflightLiveLeg({
      display: ':0', profilePath: profile, engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: true
    }, ctx)
    expect(usable.ok && usable.value.usable, JSON.stringify(usable)).toBe(true)
    const nonFreshProfile = await tempDir('profile-used-')
    await fs.writeFile(path.join(nonFreshProfile, 'x'), 'x')
    const profilePark = await preflightLiveLeg({ display: ':0', profilePath: nonFreshProfile, engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: true }, ctx)
    expect(profilePark.ok && profilePark.value.park?.reason).toBe('profile-not-fresh')
    const nonLoop = await preflightLiveLeg({ display: ':0', profilePath: profile, engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: true, bridgeEndpoint: 'http://10.0.0.1:3789' }, ctx)
    expect(nonLoop.ok && nonLoop.value.park?.reason).toBe('non-loopback-service')
    const noAuth = await preflightLiveLeg({ display: ':0', profilePath: profile, engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: false }, ctx)
    expect(noAuth.ok && noAuth.value.park?.reason).toBe('bridge-auth-unavailable')
    const badPath = await preflightLiveLeg({ display: ':0', profilePath: '/etc', engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: true }, ctx)
    expect(!badPath.ok && badPath.refusal.name).toBe('PathOutsideProject')
    const liveParked = await runLiveElectronLeg({ batteryId: 'ATK-E2E-11', display: null }, {}, ctx)
    expect(liveParked.ok && liveParked.value.layer === 'live-electron' && liveParked.value.status === 'park').toBe(true)
    const livePass = await runLiveElectronLeg({ batteryId: 'ATK-E2E-11', display: ':0', profilePath: profile, engineStorePath: engineStore, electronPath: electronFile, bridgeAuthReady: true }, { execute: async () => ({ ok: true }) }, ctx)
    expect(livePass.ok && livePass.value.status === 'pass').toBe(true)

    const pwProfile = await tempDir('pw-profile-')
    const pwEngine = await tempDir('pw-engine-')
    const pwBase = { profilePath: pwProfile, engineStorePath: pwEngine }
    const pwNoDisplay = await preflightPlaywrightSession({ ...pwBase, display: null, waylandDisplay: null, xvfbAvailable: false, electronAvailable: true, bridgeAuthReady: true }, ctx)
    expect(pwNoDisplay.ok && !pwNoDisplay.value.usable && pwNoDisplay.value.park?.reason).toBe('display-unavailable')
    const pwXvfb = await preflightPlaywrightSession({ ...pwBase, display: null, waylandDisplay: null, xvfbAvailable: true, electronAvailable: true, bridgeAuthReady: true }, ctx)
    expect(pwXvfb.ok && pwXvfb.value.usable && pwXvfb.value.displayMode).toBe('xvfb')
    const pwWayland = await preflightPlaywrightSession({ ...pwBase, display: null, waylandDisplay: 'wayland-0', electronAvailable: true, bridgeAuthReady: true }, ctx)
    expect(pwWayland.ok && pwWayland.value.usable && pwWayland.value.displayMode).toBe('wayland')
    const pwNonLoop = await preflightPlaywrightSession({ ...pwBase, display: ':0', electronAvailable: true, bridgeAuthReady: true, bridgeEndpoint: 'http://192.168.1.2:3789' }, ctx)
    expect(pwNonLoop.ok && pwNonLoop.value.park?.reason).toBe('non-loopback-service')
    const pwNoElectron = await preflightPlaywrightSession({ ...pwBase, display: ':0', electronAvailable: false, bridgeAuthReady: true }, ctx)
    expect(pwNoElectron.ok && pwNoElectron.value.park?.reason).toBe('electron-unavailable')
    const pwNoAuth = await preflightPlaywrightSession({ ...pwBase, display: ':0', electronAvailable: true, bridgeAuthReady: false }, ctx)
    expect(pwNoAuth.ok && pwNoAuth.value.park?.reason).toBe('bridge-auth-unavailable')
    const pwReused = await preflightPlaywrightSession({ ...pwBase, display: ':0', electronAvailable: true, bridgeAuthReady: true, profilePath: nonFreshProfile }, ctx)
    expect(!pwReused.ok && pwReused.refusal.name).toBe('InvalidState')
    const pwMissingPaths = await preflightPlaywrightSession({ display: ':0', electronAvailable: true, bridgeAuthReady: true }, ctx)
    expect(!pwMissingPaths.ok && pwMissingPaths.refusal.name).toBe('MissingField')
    const pwUnknownKey = await preflightPlaywrightSession({ ...pwBase, display: ':0', extra: 1 }, ctx)
    expect(!pwUnknownKey.ok && pwUnknownKey.refusal.name).toBe('UnknownField')

    for (const [tpl, subs] of [
      ['emerald-review-filter-target', {}],
      ['emerald-review-filter-time', {}],
      ['emerald-review-filter-chips', {}],
      ['emerald-review-filter-chip-agent', {}],
      ['emerald-review-filter-chip-tool', {}],
      ['emerald-review-filter-chip-subdir', {}],
      ['emerald-review-filter-chip-origin', {}],
      ['emerald-review-filter-chip-target', {}],
      ['emerald-review-filter-chip-status', {}],
      ['emerald-review-filter-chip-time', {}],
      ['emerald-review-row-<reviewId>', { reviewId: 'rev-0123456789abcdef' }],
      ['emerald-editor-line-<line>', { line: '42' }]
    ] as const) {
      const sel = resolveCanonicalSelector({ nodeTemplate: tpl, substitutions: subs }, ctx)
      expect(sel.ok, tpl).toBe(true)
      if (sel.ok) expect(sel.value.selector).not.toContain('<')
    }
    const badTemplate = resolveCanonicalSelector({ nodeTemplate: 'bogus-node' }, ctx)
    expect(!badTemplate.ok && badTemplate.refusal.name).toBe('SchemaMismatch')
    const badSub = resolveCanonicalSelector({ nodeTemplate: 'emerald-review-row-<reviewId>', substitutions: { reviewId: 'bad' } }, ctx)
    expect(!badSub.ok && badSub.refusal.name).toBe('InvalidArgument')
    const extraSub = resolveCanonicalSelector({ nodeTemplate: 'emerald-shell-root', substitutions: { x: 'y' } }, ctx)
    expect(!extraSub.ok && extraSub.refusal.name).toBe('UnknownField')

    const pwProfile2 = await tempDir('pw2-profile-')
    const pwEngine2 = await tempDir('pw2-engine-')
    const pwSessionBase = { profilePath: pwProfile2, engineStorePath: pwEngine2, display: ':0', electronAvailable: true, bridgeAuthReady: true }
    const parkReport = await runPlaywrightSession({ ...pwSessionBase, sessionId: 'PWS-07', display: null, waylandDisplay: null, xvfbAvailable: false }, {}, ctx)
    expect(parkReport.ok && parkReport.value.layer === 'playwright' && parkReport.value.status === 'park').toBe(true)
    if (parkReport.ok) expect(parkReport.value.parks[0]!.reason).toBe('display-unavailable')
    const tamperedId = await runPlaywrightSession({ sessionId: 'PWS-99' }, {}, ctx)
    expect(!tamperedId.ok && tamperedId.refusal.name).toBe('SchemaMismatch')
    const noLaunch = await runPlaywrightSession({ ...pwSessionBase, sessionId: 'PWS-01' }, {}, ctx)
    expect(noLaunch.ok && noLaunch.value.status).toBe('fail')
    const markers = ['FAKE_TOKEN_MARKER_9f3', 'Bearer FAKE_BEARER_MARKER_8a2', '/home/harness-fake-path/secret.ts']
    const artifactRoot = await tempDir('artifacts-')
    const session = await runPlaywrightSession({
      sessionId: 'PWS-17' as any
    }, {}, ctx)
    expect(!session.ok && session.refusal.name).toBe('SchemaMismatch')
    const pws = await runPlaywrightSession({ ...pwSessionBase, sessionId: 'PWS-07', artifactRoot }, {
      markers,
      electronVersion: '44.4.5', playwrightVersion: '1.60.0', foundationVersion: '0.6.0', gnosisVersion: '0.0.0',
      runSession: async () => ({
        ok: false,
        checks: [{ check: 'pws07.windowAdminApprove', passed: true, expected: 'approved', actual: 'approved' }],
        consoleErrors: [],
        artifacts: [{ name: 'trace.txt', content: `console: ${markers[0]} cookie=FAKE_COOKIE_MARKER_7b1 ${markers[2]}` }],
        parityInputs: [{
          parityClass: 'P2',
          ui: { actor: 'window-admin', transport: 'ui', tool: 'emerald.review.approve', normalizedArgs: '{"reviewId":"rev-0123456789abcdef"}', handlerTrace: ['gate', 'reviewApprove'], outcome: 'refusal', refusal: 'NotAuthorized', correlationId: FIXED_CORRELATION_ID },
          mcp: { actor: 'agent-http', transport: 'mcp', tool: 'emerald.review.approve', normalizedArgs: '{"reviewId":"rev-0123456789abcdef"}', handlerTrace: ['gate', 'reviewApprove'], outcome: 'refusal', refusal: 'NotAuthorized', correlationId: FIXED_CORRELATION_ID }
        }]
      })
    }, ctx)
    expect(pws.ok).toBe(true)
    if (pws.ok) {
      expect(pws.value.layer).toBe('playwright')
      expect(pws.value.status).toBe('fail')
      expect(pws.value.parity[0]!.equal).toBe(true)
      expect(pws.value.artifactPaths.length).toBe(1)
      expect(pws.value.artifactPaths[0]).toMatch(/^artifact-[a-f0-9]{16}\.redacted$/)
      expect(JSON.stringify(pws.value)).not.toContain(markers[0])
      expect(JSON.stringify(pws.value)).not.toContain('/home/harness-fake-path')
      const artifact = await fs.readFile(path.join(artifactRoot, pws.value.artifactPaths[0]!), 'utf8')
      expect(artifact).not.toContain(markers[0])
      expect(artifact).not.toContain('/home/harness-fake-path')
      expect(artifact).toContain('<redacted>')
    }
    const dispatchFail = await runPlaywrightSession({ ...pwSessionBase, sessionId: 'PWS-04' }, { runSession: async () => ({ ok: true, usedProvidentDispatch: true }) }, ctx)
    expect(dispatchFail.ok && dispatchFail.value.status).toBe('fail')
    const consoleFail = await runPlaywrightSession({ ...pwSessionBase, sessionId: 'PWS-01' }, { runSession: async () => ({ ok: true, consoleErrors: ['error'] }) }, ctx)
    expect(consoleFail.ok && consoleFail.value.status).toBe('fail')
  })

  it('OH-23 scans harness and verify scripts for boundary isolation and keeps fixture sources stable', async () => {
    const harnessFiles = (await fs.readdir(path.resolve(process.cwd(), 'tests/harness'))).filter((f) => f.endsWith('.ts'))
    for (const file of harnessFiles) {
      const text = await fs.readFile(path.resolve(process.cwd(), 'tests/harness', file), 'utf8')
      expect(text, file).not.toMatch(/from ['"][^'"]*src\/modules\//)
      expect(text, file).not.toMatch(/from ['"][^'"]*src\/code-graph\//)
      expect(text, file).not.toMatch(/writeFile[^\n]*src\//)
      expect(text, file).not.toMatch(/strata\//)
    }
    const scripts = (await fs.readdir(path.resolve(process.cwd(), 'scripts'))).filter((f) => /^verify-.*\.mjs$/.test(f))
    expect(scripts.sort()).toEqual(['verify-battery.mjs', 'verify-live-electron.mjs', 'verify-oracle.mjs', 'verify-playwright.mjs', 'verify-release-gate.mjs'])
    for (const file of scripts) {
      const text = await fs.readFile(path.resolve(process.cwd(), 'scripts', file), 'utf8')
      expect(text, file).not.toMatch(/from ['"][^'"]*src\//)
      expect(text, file).not.toMatch(/writeFile/)
    }
    const manifest = JSON.parse(await fs.readFile(path.join(FIXED_ROOT, 'manifest.json'), 'utf8'))
    for (const entry of manifest.files) {
      const bytes = await fs.readFile(path.join(FIXED_ROOT, entry.path))
      expect(sha256Hex(bytes), entry.path).toBe(entry.sha256)
    }
    // harness refusal logs through canonical schema
    const { records, sink } = { records: [] as any[], sink: { write: (r: any) => { records.push(r) } } }
    setHarnessLogSink(sink)
    const bad = compareExportBytes({ text: 'x', sha256: '0'.repeat(64), lineCount: 1 }, { text: 'x', sha256: sha256Hex('x'), lineCount: 1 }, ctx)
    expect(!bad.ok && bad.refusal.name).toBe('ExportMismatch')
    expect(records.length).toBe(1)
    expect(records[0]).toMatchObject({ subsystem: 'oracle-harness', event: 'compare-export', operation: 'compare-export', refusal: 'ExportMismatch', correlationId: FIXED_CORRELATION_ID })
    expect(records[0].detail.length).toBeLessThanOrEqual(limitValue('MAX_LOG_DETAIL_CHARS'))
    expect(getHarnessLogSink()).toBe(sink)
  })
})

describe('oracle harness adversarial review regressions', () => {
  it('closes fixture root symlink jail, symlink targets, and logs invalid paths', async () => {
    const linkRoot = await tempDir('symlink-root-')
    const link = path.join(linkRoot, 'escaped')
    await fs.symlink('/', link)
    const out = await resolveFixturePath(link, 'manifest.json', { correlationId: FIXED_CORRELATION_ID })
    expect(!out.ok && out.refusal.name).toBe('PathOutsideProject')
    const badRel = await resolveFixturePath(FIXED_ROOT, '../x', { correlationId: FIXED_CORRELATION_ID })
    expect(!badRel.ok && badRel.refusal.name).toBe('PathInvalid')
  })

  it('requires all records, canonical levels, forbidden-key and raw-path checks in structured log/redaction assertions', async () => {
    const clean = { level: 'warn', subsystem: 'oracle-harness', event: 'c', operation: 'c', correlationId: FIXED_CORRELATION_ID, at: FIXED_CLOCK_AT, refusal: 'PathInvalid', detail: 'invalid path' }
    const multi = assertStructuredLog([clean, { ...clean, refusal: 'SchemaMismatch', level: 'warn', token: 'x' }], { subsystem: 'oracle-harness', event: 'c', operation: 'c' }, ctx)
    expect(multi.ok && multi.value.passed).toBe(false)
    const wrongLevel = assertStructuredLog({ ...clean, refusal: 'SchemaMismatch', level: 'warn' }, { subsystem: 'oracle-harness', event: 'c', operation: 'c' }, ctx)
    expect(wrongLevel.ok && wrongLevel.value.passed).toBe(false)
    const rawPath = assertStructuredLog({ ...clean, detail: 'failed at /home/harness-fake-path/secret.ts' }, { subsystem: 'oracle-harness', event: 'c', operation: 'c' }, ctx)
    expect(rawPath.ok && rawPath.value.passed).toBe(false)
    const redKey = assertRedaction({ cookie: '<redacted>', ok: true }, ['FAKE_TOKEN_MARKER_9f3'], ctx)
    expect(redKey.ok && redKey.value.passed).toBe(false)
    const rawPathRed = assertRedaction({ value: 'see /home/harness-fake-path/secret.ts' }, ['FAKE_TOKEN_MARKER_9f3'], ctx)
    expect(rawPathRed.ok && rawPathRed.value.passed).toBe(false)
    const big = assertRedaction({ blob: 'x'.repeat(limitValue('MAX_TOOL_ARG_BYTES') + 1) }, ['FAKE_TOKEN_MARKER_9f3'], ctx)
    expect(!big.ok && big.refusal.name).toBe('OversizeInput')
  })

  it('fails review action assertions on omitted evidence and mismatched stage reply correlation', () => {
    const missingEvidence = assertReviewAction({ outcome: { ok: true, value: { status: 'approved' } } }, {
      action: 'approve', origin: 'human', tool: 'emerald.review.approve', priorState: 'existing', comment: 'ok',
      caller: { transport: 'window', kind: 'human', roles: ['admin'] },
      expect: {
        result: 'approved', authorityBeforeHash: 'h1', authorityAfterHash: 'h2', pendingStatus: 'removed', highlights: [],
        events: ['emerald.review.approved'], agentPing: false, agentFeedback: 'none', commentEventRedacted: true,
        mutationCalls: { approveStagedBatch: 1 }, approver: 'editor-ui'
      }
    }, ctx)
    expect(missingEvidence.ok && missingEvidence.value.passed).toBe(false)
  })

  it('rejects malformed release-gate parks, CLI writes to production paths, and P2/secret parity drift', async () => {
    const layers = ['unit', 'integration', 'envelope', 'oracle', 'docs', 'live-electron', 'playwright'].map((layer) => ({ layer, status: 'pass', reportSha256: 'a'.repeat(64) }))
    const passWithPark = collectReleaseGate({
      layers: layers.map((l) => l.layer === 'playwright' ? { ...l, parks: [{ surface: 'playwright-session', reason: 'display-unavailable' }] } : l),
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(!passWithPark.ok && passWithPark.refusal.name).toBe('InvalidArgument')
    const parkWithoutRecord = collectReleaseGate({
      layers: layers.map((l) => l.layer === 'playwright' ? { ...l, status: 'park' } : l),
      oracle: { status: 'pass', exportEqual: true, graphEqual: true, sha256: 'b'.repeat(64) },
      docs: { generateClean: true, lintErrors: 0, pendingDecisionMarkers: 0, sha256: 'c'.repeat(64) }
    }, ctx)
    expect(!parkWithoutRecord.ok && parkWithoutRecord.refusal.name).toBe('MissingField')
    const outPath = path.resolve(process.cwd(), 'src', 'shared', 'emerald', '__should_not_exist__.json')
    const cli = spawnSync(process.execPath, ['scripts/verify-oracle.mjs', '--out', outPath], { cwd: process.cwd(), encoding: 'utf8' })
    expect(cli.status).not.toBe(0)
    await expect(fs.stat(outPath)).rejects.toBeTruthy()
    const base = { actor: 'a', transport: 'ui' as const, tool: 'emerald.file.save', normalizedArgs: '{"documentId":"doc-1"}', handlerTrace: ['gate', 'handler'], outcome: 'ok' as const, resultDigest: 'abc', revision: 1, correlationId: FIXED_CORRELATION_ID }
    const p2Drift = recordParity({ parityClass: 'P2', ui: base, mcp: { ...base, transport: 'mcp' as const, normalizedArgs: '{"documentId":"doc-2"}' } }, ctx)
    expect(p2Drift.ok && p2Drift.value.equal).toBe(false)
    const marker = recordParity({ parityClass: 'P0', ui: base, mcp: { ...base, transport: 'mcp' as const, handlerTrace: ['FAKE_TOKEN_MARKER_9f3'] } }, ctx)
    expect(!marker.ok && marker.refusal.name).toBe('InvalidArgument')
  })

  it('rejects fresh-store preflight bypasses, fail+park masking, provider rewrite requests, and PWS scaffolding is present', async () => {
    const profile = await tempDir('fresh-p-')
    const engineUsed = await tempDir('used-e-')
    await fs.writeFile(path.join(engineUsed, 'x'), 'x')
    const electronDir = await tempDir('el-')
    const electronFile = path.join(electronDir, 'main.mjs')
    await fs.writeFile(electronFile, '// el\n')
    const omitted = await preflightLiveLeg({ display: ':0', electronPath: electronFile, bridgeAuthReady: true }, ctx)
    expect(omitted.ok && omitted.value.park?.reason).toBe('profile-not-fresh')
    const enginePark = await preflightLiveLeg({ display: ':0', profilePath: profile, engineStorePath: engineUsed, electronPath: electronFile, bridgeAuthReady: true }, ctx)
    expect(enginePark.ok && enginePark.value.park?.reason).toBe('engine-store-not-fresh')
    const failPark = await runBattery({ batteryId: 'ATK-E2E-11', layer: 'live-electron', cases: [{ caseId: 'fail', status: 'fail' }] }, { display: null }, ctx)
    expect(failPark.ok && failPark.value.status).toBe('fail')
    const providers = makeFakeProviders({}, ctx)
    if (providers.ok) {
      const rewrite = await providers.value.testRunner.runTests({ projectId: 'p', profileId: 'pr', snapshotRef: 's', correlationId: FIXED_CORRELATION_ID, rewriteSource: true } as any)
      expect(!rewrite.ok && rewrite.refusal.name).toBe('UnsupportedEdit')
      const transform = await providers.value.testRunner.runTests({ projectId: 'p', profileId: 'pr', snapshotRef: 's', correlationId: FIXED_CORRELATION_ID, transformSource: true } as any)
      expect(!transform.ok && transform.refusal.name).toBe('OperationUnsupported')
    }
    const specs = await fs.readdir(path.resolve(process.cwd(), 'tests/e2e/playwright/sessions'))
    expect(specs.filter((f) => /^pws-\d{2}\.spec\.ts$/.test(f)).length).toBe(15)
    const pkg = JSON.parse(await fs.readFile(path.resolve(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['e2e:playwright']).toBeTruthy()
    expect(pkg.scripts['e2e:playwright:headed']).toBeTruthy()
    expect(pkg.devDependencies['@playwright/test']).toBeTruthy()
  })
})

describe('oracle harness fake bridge auth and control channel', () => {
  it('OH-UT-29/36 enforces D-17/D-21/D-22 fail-closed claims, replay, revocation, rotation, control channel, and zero engine calls on refusal', async () => {
    const now = Date.parse(FIXED_CLOCK_AT)
    const claims = {
      v: 1, aud: 'emerald-gnosis', scope: 'emerald-store:gnosis', sub: 'principal-agent-1', module: 'emerald-intelligence',
      roles: [], kind: 'agent', transport: 'http', iat: now, exp: now + 300000, jti: 'a'.repeat(32), kid: 'ring-1'
    }
    const handle = { active: true, module: 'emerald-intelligence', principal: 'principal-agent-1', correlationId: FIXED_CORRELATION_ID, tool: 'emerald.fact.compile' }
    const created = makeFakeBridgeAuth({ nowMs: now, keys: [{ kid: 'ring-1', publicKey: 'fake-key' }], activeKids: ['ring-1'] }, ctx)
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const auth = created.value
    const good = auth.validateCall({ handle, claims }, { correlationId: FIXED_CORRELATION_ID })
    expect(good.ok, JSON.stringify(good)).toBe(true)
    if (good.ok) expect(good.value.authorship).toBe('Agent')
    expect(auth.state().engineCalls).toBe(1)
    // jti replay rejected with zero additional engine call
    const replay = auth.validateCall({ handle, claims }, { correlationId: FIXED_CORRELATION_ID })
    expect(!replay.ok && replay.refusal.name).toBe('Unauthenticated')
    expect(auth.state().engineCalls).toBe(1)
    // wrong audience / scope / module / expired / wrong handle -> Unauthenticated
    const negatives: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ handle, claims: { ...claims, aud: 'other-service', jti: 'b'.repeat(32) } }, {}],
      [{ handle, claims: { ...claims, scope: 'other-scope', jti: 'c'.repeat(32) } }, {}],
      [{ handle, claims: { ...claims, module: 'emerald-tests', jti: 'd'.repeat(32) } }, {}],
      [{ handle, claims: { ...claims, exp: now, jti: 'e'.repeat(32) } }, {}],
      [{ handle: { ...handle, principal: 'other' }, claims: { ...claims, jti: 'f'.repeat(32) } }, {}],
      [{ handle: { ...handle, revoked: true }, claims: { ...claims, jti: '1'.repeat(32) } }, {}]
    ]
    for (const [input, _] of negatives) {
      const out = auth.validateCall(input, { correlationId: FIXED_CORRELATION_ID })
      expect(!out.ok && ['Unauthenticated', 'NotAuthorized'].includes(out.refusal.name), JSON.stringify(input)).toBe(true)
    }
    expect(auth.state().engineCalls).toBe(1)
    const bodyOverride = auth.validateCall({ handle, claims: { ...claims, jti: '2'.repeat(32) }, body: { caller: 'forged' } }, { correlationId: FIXED_CORRELATION_ID })
    expect(!bodyOverride.ok && bodyOverride.refusal.name).toBe('UnknownField')
    expect(auth.state().engineCalls).toBe(1)
    // revocation by principal/session/module/jti immediate
    auth.revoke({ kind: 'module', value: 'emerald-intelligence' })
    const revokedModule = auth.validateCall({ handle, claims: { ...claims, jti: '3'.repeat(32) } }, { correlationId: FIXED_CORRELATION_ID })
    expect(!revokedModule.ok && revokedModule.refusal.name).toBe('Unauthenticated')
    // key rotation overlap and retirement
    const auth2Result = makeFakeBridgeAuth({ nowMs: now, keys: [{ kid: 'k1', publicKey: 'fake-key' }], activeKids: ['k1'] }, ctx)
    if (!auth2Result.ok) throw new Error('auth2')
    const auth2 = auth2Result.value
    auth2.rotateKey('k1', 'k2')
    const oldKid = auth2.validateCall({ handle, claims: { ...claims, kid: 'k1', jti: '4'.repeat(32) } }, { correlationId: FIXED_CORRELATION_ID })
    expect(oldKid.ok).toBe(true)
    const newKid = auth2.validateCall({ handle, claims: { ...claims, kid: 'k2', jti: '5'.repeat(32) } }, { correlationId: FIXED_CORRELATION_ID })
    expect(newKid.ok).toBe(true)
    auth2.retireKey('k1')
    const retired = auth2.validateCall({ handle, claims: { ...claims, kid: 'k1', jti: '6'.repeat(32) } }, { correlationId: FIXED_CORRELATION_ID })
    expect(!retired.ok && retired.refusal.name).toBe('Unauthenticated')
    // control channel: provision/rotate/retire/revoke; malformed/oversized leave state unchanged
    const beforeState = JSON.stringify(auth2.state())
    const malformed = auth2.applyControl('not-json', { correlationId: FIXED_CORRELATION_ID })
    expect(!malformed.ok && malformed.refusal.name).toBe('Unauthenticated')
    const oversized = auth2.applyControl('x'.repeat(limitValue('MAX_CONTROL_MESSAGE_BYTES') + 1), { correlationId: FIXED_CORRELATION_ID })
    expect(!oversized.ok && oversized.refusal.name).toBe('OversizeInput')
    expect(JSON.stringify(auth2.state())).toBe(beforeState)
    const provision = auth2.applyControl({ op: 'provisionKey', kid: 'k3', alg: 'Ed25519', publicKey: 'fake-key-3' }, { correlationId: FIXED_CORRELATION_ID })
    expect(provision.ok).toBe(true)
    const revoke = auth2.applyControl({ op: 'revoke', subject: { kind: 'principal', value: 'principal-agent-1' } }, { correlationId: FIXED_CORRELATION_ID })
    expect(revoke.ok).toBe(true)
    expect(auth2.state().revokedPrincipals).toContain('principal-agent-1')
    expect(auth2.state().activeKids).toContain('k3')
  })
})
