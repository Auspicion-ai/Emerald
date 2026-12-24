import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  canonicalJsonString,
  closedObject,
  FIXED_CLOCK_AT,
  FIXED_CORRELATION_ID,
  fail,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  sha256Hex,
  validateCanonicalPath,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export type CorpusKind =
  | 'malformed-graphs' | 'hostile-paths' | 'oversized' | 'prompt-injection' | 'trace-tamper'
  | 'auth-matrix' | 'stale-revision' | 'store-fakes' | 'redaction-markers' | 'clock-id'
  | 'ontology' | 'export-route' | 'ai-tiers' | 'test-runs' | 'language-adapters'
  | 'bridge-auth' | 'context-smuggling' | 'review-required' | 'playwright'

const CORPUS_KINDS: readonly CorpusKind[] = [
  'malformed-graphs', 'hostile-paths', 'oversized', 'prompt-injection', 'trace-tamper',
  'auth-matrix', 'stale-revision', 'store-fakes', 'redaction-markers', 'clock-id',
  'ontology', 'export-route', 'ai-tiers', 'test-runs', 'language-adapters',
  'bridge-auth', 'context-smuggling', 'review-required', 'playwright'
]

export interface FixtureCorpus<T> {
  readonly schema: 'emerald-oracle-fixtures/1'
  readonly kind: CorpusKind
  readonly sha256: string
  readonly entries: readonly T[]
}
export interface ExportSample { readonly text: string; readonly sha256: string; readonly lineCount: number; readonly revision: number }
export interface EngineExportSample { readonly documentId: string; readonly revision: number; readonly schema: 'emerald-code-graph/1'; readonly text: string; readonly sha256: string; readonly lineCount: number }
export interface OntologyFixture {
  readonly nodeTypes: readonly ['Block', 'Line', 'Declaration', 'Invocation']
  readonly fileRootBuiltInKind: 'Content'
  readonly declareOrder: readonly ['types', 'properties', 'constraints', 'instances']
  readonly refusalDescriptors: ReadonlyArray<{ readonly input: unknown; readonly expectedRefusal: string }>
  readonly unresolvedDescriptors?: readonly unknown[]
}
export interface TestRunFixture {
  readonly schema: 'emerald-test-run/1'
  readonly rawTrace: unknown
  readonly goldenRecord: unknown
  readonly transformRequests: ReadonlyArray<{ readonly input: unknown; readonly expectedRefusal: string }>
}
export interface ProjectFixtureManifest {
  readonly schema: 'emerald-oracle-fixtures/1'
  readonly projectId: string
  readonly wikiId: string
  readonly documents: ReadonlyArray<{ readonly documentId: string; readonly documentType: 'project-manifest' | 'source-file' | 'test-run'; readonly path?: string }>
  readonly files: ReadonlyArray<{ readonly path: string; readonly documentId: string; readonly language: string; readonly contentSha256: string }>
}
export interface FixtureProject {
  readonly projectId: string
  readonly wikiId: string
  readonly manifest: ProjectFixtureManifest
  readonly documents: {
    readonly manifestDocumentId: string
    readonly sourceDocumentIds: Readonly<Record<string, string>>
    readonly derivedDocumentIds: Readonly<Record<string, string>>
  }
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly documentId: string
    readonly language: 'typescript' | 'javascript'
    readonly sourceText: string
    readonly graph: unknown
    readonly gnosisWire: unknown
    readonly ontology: OntologyFixture
    readonly exportSample: ExportSample
  }>
  readonly goldenGraphSha256: Readonly<Record<string, string>>
  readonly testRunFixture: TestRunFixture
  readonly clock: { readonly at: string }
  readonly ids: { readonly document: readonly string[]; readonly correlation: readonly string[]; readonly request: readonly string[]; readonly preview: readonly string[]; readonly review: readonly string[] }
  readonly correlationId: string
}

const DEFAULT_ROOT = () => path.resolve(process.cwd(), 'tests/fixtures/emerald')

export function corpusRelativePath(kind: CorpusKind): string {
  if (kind === 'ai-tiers') return 'ai-tiers.json'
  if (kind === 'auth-matrix') return 'auth-matrix.json'
  return `corpus/${kind}.json`
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent + path.sep)
}

export async function resolveFixturePath(rootInput: unknown, relativeInput: unknown, ctx: CorrelationContext, operation = 'fixture-load'): Promise<Outcome<{ root: string; rootReal: string; relative: string; target: string; targetReal?: string }>> {
  if (typeof rootInput !== 'string' || rootInput.length === 0 || hasLoneSurrogate(rootInput) || rootInput.includes('\0')) {
    return fail(operation, 'InvalidArgument', ctx, { field: '/root', detail: 'fixture root must be a bounded path string' })
  }
  if (Array.from(rootInput).length > limitValue('MAX_PATH_CHARS')) return fail(operation, 'PathInvalid', ctx, { field: '/root', detail: 'root path exceeds MAX_PATH_CHARS' })
  const relativeCheck = validateCanonicalPath(relativeInput, ctx, 'path')
  if (!relativeCheck.ok) return fail(operation, relativeCheck.refusal.name, ctx, { field: 'path', detail: relativeCheck.refusal.detail })
  const root = path.resolve(rootInput)
  const allowedBases = [path.resolve(process.cwd()), path.resolve(os.tmpdir())]
  if (!allowedBases.some((base) => isInside(base, root))) {
    return fail(operation, 'PathOutsideProject', ctx, { field: '/root', detail: 'fixture root outside allowed test roots' })
  }
  const realBases: string[] = []
  for (const base of allowedBases) {
    try { realBases.push(await fs.realpath(base)) } catch { realBases.push(base) }
  }
  let rootReal: string
  try {
    rootReal = await fs.realpath(root)
  } catch {
    return fail(operation, 'DocumentNotFound', ctx, { field: '/root', detail: 'fixture root not found' })
  }
  if (!realBases.some((base) => isInside(base, rootReal))) {
    return fail(operation, 'PathOutsideProject', ctx, { field: '/root', detail: 'fixture root symlink escapes allowed test roots' })
  }
  const target = path.resolve(rootReal, ...relativeCheck.value.split('/'))
  if (!isInside(rootReal, target)) return fail(operation, 'PathOutsideProject', ctx, { field: 'path', detail: 'path escapes fixture root' })
  let targetReal: string | undefined
  try {
    const st = await fs.lstat(target)
    if (st.isSymbolicLink()) {
      const real = await fs.realpath(target)
      if (!isInside(rootReal, real)) return fail(operation, 'PathOutsideProject', ctx, { field: 'path', detail: 'symlink escapes fixture root' })
      targetReal = real
    } else {
      targetReal = await fs.realpath(target)
      if (!isInside(rootReal, targetReal)) return fail(operation, 'PathOutsideProject', ctx, { field: 'path', detail: 'target escapes fixture root' })
    }
  } catch (err: any) {
    if (err && err.code && err.code !== 'ENOENT') return fail(operation, 'PathInvalid', ctx, { field: 'path', detail: 'fixture path could not be inspected' })
  }
  return ok({ root, rootReal, relative: relativeCheck.value, target, ...(targetReal ? { targetReal } : {}) })
}

interface ManifestFile { readonly path: string; readonly sha256: string }
interface FixtureManifest { readonly schema: string; readonly files: readonly ManifestFile[] }

async function readManifest(root: string, rootReal: string, ctx: CorrelationContext): Promise<Outcome<FixtureManifest>> {
  let raw: string
  try {
    raw = await fs.readFile(path.join(rootReal, 'manifest.json'), 'utf8')
  } catch {
    return fail('fixture-load', 'MissingField', ctx, { field: 'manifest.json', detail: 'fixture manifest missing' })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fail('fixture-load', 'SchemaMismatch', ctx, { subject: 'manifest.json', field: '/', detail: 'fixture manifest is not valid JSON' })
  }
  if (!isPlainObject(parsed)) return fail('fixture-load', 'InvalidArgument', ctx, { field: '/', detail: 'fixture manifest must be an object' })
  for (const key of Object.keys(parsed)) {
    if (key !== 'schema' && key !== 'files' && key !== 'description') return fail('fixture-load', 'UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized manifest key' })
  }
  if (parsed.schema !== 'emerald-oracle-fixtures/1') {
    return fail('fixture-load', 'SchemaMismatch', ctx, { subject: 'manifest.json', field: '/schema', detail: 'unsupported fixture manifest schema' })
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, 'files') || parsed.files === undefined) return fail('fixture-load', 'MissingField', ctx, { field: '/files', detail: 'fixture manifest files missing' })
  if (!Array.isArray(parsed.files)) return fail('fixture-load', 'InvalidArgument', ctx, { field: '/files', detail: 'manifest files must be an array' })
  if (parsed.files.length > limitValue('MAX_PROJECT_FILES')) return fail('fixture-load', 'OversizeInput', ctx, { field: '/files', detail: 'too many fixture files' })
  const seen = new Set<string>()
  const files: ManifestFile[] = []
  for (let i = 0; i < parsed.files.length; i += 1) {
    const entry = parsed.files[i]
    if (!isPlainObject(entry)) return fail('fixture-load', 'InvalidArgument', ctx, { field: `/files/${i}`, detail: 'manifest file entry malformed' })
    for (const key of Object.keys(entry)) {
      if (key !== 'path' && key !== 'sha256') return fail('fixture-load', 'UnknownField', ctx, { field: `/files/${i}/${key}`, detail: 'unrecognized manifest file key' })
    }
    if (typeof entry.path !== 'string') return fail('fixture-load', 'MissingField', ctx, { field: `/files/${i}/path`, detail: 'manifest file path missing' })
    const pathCheck = validateCanonicalPath(entry.path, ctx, `/files/${i}/path`)
    if (!pathCheck.ok) return pathCheck as Outcome<never>
    if (typeof entry.sha256 !== 'string') return fail('fixture-load', 'MissingField', ctx, { field: `/files/${i}/sha256`, detail: 'manifest file sha256 missing' })
    if (!/^[0-9a-f]{64}$/.test(entry.sha256)) return fail('fixture-load', 'InvalidArgument', ctx, { field: `/files/${i}/sha256`, detail: 'sha256 must be 64 lowercase hex characters' })
    if (seen.has(pathCheck.value)) return fail('fixture-load', 'InvalidArgument', ctx, { field: `/files/${i}/path`, detail: 'duplicate manifest path' })
    seen.add(pathCheck.value)
    const resolved = await resolveFixturePath(root, pathCheck.value, ctx, 'fixture-load')
    if (!resolved.ok) return resolved as Outcome<never>
    let bytes: Buffer
    try {
      bytes = await fs.readFile(resolved.value.targetReal ?? resolved.value.target)
    } catch {
      return fail('fixture-load', 'DocumentNotFound', ctx, { subject: pathCheck.value, field: 'path', detail: 'manifest file missing on disk' })
    }
    const actual = sha256Hex(bytes)
    if (actual !== entry.sha256) {
      return fail('fixture-load', 'SchemaMismatch', ctx, { subject: pathCheck.value, field: `/files/${i}/sha256`, detail: 'fixture file digest drift' })
    }
    files.push({ path: pathCheck.value, sha256: entry.sha256 })
  }
  return ok({ schema: 'emerald-oracle-fixtures/1', files })
}

async function readJsonFile(root: string, relative: string, ctx: CorrelationContext, operation = 'fixture-load'): Promise<Outcome<{ value: unknown; sha256: string }>> {
  const resolved = await resolveFixturePath(root, relative, ctx, operation)
  if (!resolved.ok) return resolved as Outcome<never>
  let bytes: Buffer
  try {
    bytes = await fs.readFile(resolved.value.targetReal ?? resolved.value.target)
  } catch {
    return fail(operation, 'DocumentNotFound', ctx, { subject: relative, field: 'path', detail: 'fixture file missing' })
  }
  if (bytes.length > limitValue('MAX_TOOL_ARG_BYTES')) return fail(operation, 'OversizeInput', ctx, { subject: 'MAX_TOOL_ARG_BYTES', field: 'file', detail: 'fixture file exceeds MAX_TOOL_ARG_BYTES' })
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    return fail(operation, 'SchemaMismatch', ctx, { subject: relative, field: '/', detail: 'fixture file is not valid JSON' })
  }
  return ok({ value, sha256: sha256Hex(bytes) })
}

export async function loadFixtureCorpus<T = unknown>(kindInput: unknown, rootInput: unknown, context: HarnessContext): Promise<Outcome<FixtureCorpus<T>>> {
  const operation = 'fixture-load'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    if (typeof kindInput !== 'string' || !(CORPUS_KINDS as readonly string[]).includes(kindInput)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/kind', detail: 'unknown fixture corpus kind' })
    }
    const kind = kindInput as CorpusKind
    const root = rootInput === undefined ? DEFAULT_ROOT() : rootInput
    const pathInfo = await resolveFixturePath(root, 'manifest.json', ctx, operation)
    if (!pathInfo.ok) return pathInfo as Outcome<never>
    const manifest = await readManifest(pathInfo.value.root, pathInfo.value.rootReal, ctx)
    if (!manifest.ok) return manifest as Outcome<never>
    const relative = corpusRelativePath(kind)
    const file = await readJsonFile(pathInfo.value.root, relative, ctx, operation)
    if (!file.ok) return file as Outcome<never>
    if (!isPlainObject(file.value.value)) return fail(operation, 'InvalidArgument', ctx, { field: '/', detail: 'corpus file must be an object' })
    const obj = file.value.value
    for (const key of Object.keys(obj)) {
      if (key !== 'schema' && key !== 'kind' && key !== 'entries' && key !== 'description') return fail(operation, 'UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized corpus key' })
    }
    if (obj.schema !== 'emerald-oracle-fixtures/1') return fail(operation, 'SchemaMismatch', ctx, { subject: relative, field: '/schema', detail: 'unsupported corpus schema' })
    if (obj.kind !== kind) return fail(operation, 'SchemaMismatch', ctx, { subject: relative, field: '/kind', detail: 'corpus kind mismatch' })
    if (!Object.prototype.hasOwnProperty.call(obj, 'entries') || obj.entries === undefined) return fail(operation, 'MissingField', ctx, { field: '/entries', detail: 'corpus entries missing' })
    if (!Array.isArray(obj.entries)) return fail(operation, 'InvalidArgument', ctx, { field: '/entries', detail: 'corpus entries must be an array' })
    if (obj.entries.length > limitValue('MAX_PROJECT_FILES')) return fail(operation, 'OversizeInput', ctx, { field: '/entries', detail: 'corpus entries exceed bound' })
    const manifestEntry = manifest.value.files.find((f) => f.path === relative)
    if (!manifestEntry) return fail(operation, 'MissingField', ctx, { subject: relative, field: '/files', detail: 'corpus file not declared in manifest' })
    if (manifestEntry.sha256 !== file.value.sha256) {
      return fail(operation, 'SchemaMismatch', ctx, { subject: relative, field: '/sha256', detail: 'corpus digest drift' })
    }
    const corpus: FixtureCorpus<T> = {
      schema: 'emerald-oracle-fixtures/1',
      kind,
      sha256: file.value.sha256,
      entries: obj.entries as T[]
    }
    return ok(corpus)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'fixture corpus load failed' })
  }
}

export async function makeFixtureProject(specInput: unknown, context: HarnessContext): Promise<Outcome<FixtureProject>> {
  const operation = 'make-fixture-project'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, specInput, ['fixture'], ['fixture'], ctx)
    if (!closed.ok) return closed
    if (closed.value.fixture !== 'minimal-ts') return fail(operation, 'SchemaMismatch', ctx, { subject: sanitizeMismatchValue(closed.value.fixture, 64), field: '/fixture', detail: 'unsupported fixture project' })
    const root = DEFAULT_ROOT()
    const manifestInfo = await resolveFixturePath(root, 'manifest.json', ctx, operation)
    if (!manifestInfo.ok) return manifestInfo as Outcome<never>
    const manifest = await readManifest(manifestInfo.value.root, manifestInfo.value.rootReal, ctx)
    if (!manifest.ok) return manifest as Outcome<never>
    const docsSpec = await readJsonFile(manifestInfo.value.root, 'projects/minimal-ts/project.json', ctx, operation)
    if (!docsSpec.ok) return docsSpec as Outcome<never>
    const projectSpec = (docsSpec.value as any).value as any
    if (!isPlainObject(projectSpec) || projectSpec.schema !== 'emerald-fixtures/1' || !Array.isArray(projectSpec.files)) {
      return fail(operation, 'SchemaMismatch', ctx, { subject: 'projects/minimal-ts/project.json', field: '/', detail: 'fixture project descriptor malformed' })
    }
    const ontologyInfo = await readJsonFile(manifestInfo.value.root, 'golden/ontology/ontology.json', ctx, operation)
    if (!ontologyInfo.ok) return ontologyInfo as Outcome<never>
    const testRunInfo = await readJsonFile(manifestInfo.value.root, 'golden/test-runs/test-run.json', ctx, operation)
    if (!testRunInfo.ok) return testRunInfo as Outcome<never>
    const files: Array<FixtureProject['files'][number]> = []
    const sourceDocumentIds: Record<string, string> = {}
    const goldenGraphSha256: Record<string, string> = {}
    for (const f of projectSpec.files) {
      if (!isPlainObject(f) || typeof f.path !== 'string' || typeof f.documentId !== 'string' || (f.language !== 'typescript' && f.language !== 'javascript')) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/files', detail: 'fixture file entry malformed' })
      }
      const source = await readJsonFile(manifestInfo.value.root, `projects/minimal-ts/${f.path}.json`, ctx, operation)
      if (!source.ok) return source as Outcome<never>
      // Source files are JSON envelopes {text} to keep every fixture file manifest-hashed as JSON.
      const sourceValue = (source.value as any).value
      const text = isPlainObject(sourceValue) && typeof sourceValue.text === 'string' ? sourceValue.text : undefined
      if (text === undefined) return fail(operation, 'SchemaMismatch', ctx, { subject: `projects/minimal-ts/${f.path}`, field: '/text', detail: 'fixture source text missing' })
      const graphRel = `golden/graphs/${String(f.graphFile ?? `${f.documentId}.json`)}`
      const graph = await readJsonFile(manifestInfo.value.root, graphRel, ctx, operation)
      if (!graph.ok) return graph as Outcome<never>
      const exportRel = `golden/exports/${String(f.exportFile ?? `${f.documentId}.json`)}`
      const exp = await readJsonFile(manifestInfo.value.root, exportRel, ctx, operation)
      if (!exp.ok) return exp as Outcome<never>
      const wireRel = `golden/gnosis/${String(f.gnosisFile ?? `${f.documentId}.json`)}`
      const wire = await readJsonFile(manifestInfo.value.root, wireRel, ctx, operation)
      if (!wire.ok) return wire as Outcome<never>
      const expValue = (exp.value as any).value
      if (!isPlainObject(expValue) || typeof expValue.text !== 'string' || typeof expValue.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expValue.sha256) ||
          typeof expValue.lineCount !== 'number' || !Number.isInteger(expValue.lineCount) || expValue.lineCount < 0 ||
          (expValue.revision !== undefined && (typeof expValue.revision !== 'number' || !Number.isInteger(expValue.revision)))) {
        return fail(operation, 'SchemaMismatch', ctx, { subject: exportRel, field: '/', detail: 'export fixture malformed' })
      }
      if (sha256Hex(expValue.text) !== expValue.sha256) return fail(operation, 'SchemaMismatch', ctx, { subject: exportRel, field: '/sha256', detail: 'export fixture self-digest mismatch' })
      const ontologyBase = (ontologyInfo.value as any).value
      if (!isPlainObject(ontologyBase) || !Array.isArray(ontologyBase.nodeTypes) || !Array.isArray(ontologyBase.declareOrder) || !Array.isArray(ontologyBase.refusalDescriptors)) {
        return fail(operation, 'SchemaMismatch', ctx, { subject: 'golden/ontology/ontology.json', field: '/', detail: 'ontology fixture malformed' })
      }
      const exportSample: ExportSample = {
        text: expValue.text,
        sha256: expValue.sha256,
        lineCount: expValue.lineCount,
        revision: typeof expValue.revision === 'number' ? expValue.revision : 1
      }
      sourceDocumentIds[f.path] = f.documentId
      goldenGraphSha256[f.documentId] = sha256Hex(canonicalJsonString((graph.value as any).value))
      files.push({
        path: f.path,
        documentId: f.documentId,
        language: f.language,
        sourceText: text,
        graph: (graph.value as any).value,
        gnosisWire: (wire.value as any).value,
        ontology: JSON.parse(JSON.stringify(ontologyInfo.value.value)) as OntologyFixture,
        exportSample
      })
    }
    const projectId = typeof projectSpec.projectId === 'string' && /^prj-[a-z0-9][a-z0-9-]{2,63}$/.test(projectSpec.projectId) ? projectSpec.projectId : 'prj-fixture'
    const wikiId = typeof projectSpec.wikiId === 'string' && projectSpec.wikiId.length > 0 ? projectSpec.wikiId : 'wiki-prj-fixture'
    const manifestDocumentId = typeof projectSpec.manifestDocumentId === 'string' && projectSpec.manifestDocumentId.length > 0 ? projectSpec.manifestDocumentId : 'doc-manifest-fixture'
    const derivedDocumentIds = { 'test-run': typeof projectSpec.testRunDocumentId === 'string' && projectSpec.testRunDocumentId.length > 0 ? projectSpec.testRunDocumentId : 'doc-test-run-fixture' }
    const fixtureManifest: ProjectFixtureManifest = {
      schema: 'emerald-oracle-fixtures/1',
      projectId,
      wikiId,
      documents: [
        { documentId: manifestDocumentId, documentType: 'project-manifest' },
        ...files.map((f) => ({ documentId: f.documentId, documentType: 'source-file' as const, path: f.path })),
        { documentId: derivedDocumentIds['test-run']!, documentType: 'test-run' as const }
      ],
      files: files.map((f) => ({
        path: f.path,
        documentId: f.documentId,
        language: f.language,
        contentSha256: sha256Hex(f.sourceText)
      }))
    }
    const testRunFixture = (testRunInfo.value as any).value as TestRunFixture
    if (!isPlainObject(testRunFixture) || testRunFixture.schema !== 'emerald-test-run/1' || !Array.isArray(testRunFixture.transformRequests) || !isPlainObject(testRunFixture.goldenRecord)) {
      return fail(operation, 'SchemaMismatch', ctx, { subject: 'golden/test-runs/test-run.json', field: '/', detail: 'test-run fixture malformed' })
    }
    const project: FixtureProject = {
      projectId,
      wikiId,
      manifest: fixtureManifest,
      documents: { manifestDocumentId, sourceDocumentIds, derivedDocumentIds },
      files,
      goldenGraphSha256,
      testRunFixture,
      clock: { at: FIXED_CLOCK_AT },
      ids: {
        document: files.map((f) => f.documentId),
        correlation: [FIXED_CORRELATION_ID],
        request: ['req-harness-0001'],
        preview: ['prv-harness-0001'],
        review: ['rev-0123456789abcdef']
      },
      correlationId: FIXED_CORRELATION_ID
    }
    return ok(project)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'fixture project build failed' })
  }
}

export function buildLimitPayload(limitKey: string, plusOne: boolean, ctx: CorrelationContext): Outcome<{ readonly value: unknown; readonly size: number }> {
  const operation = 'fixture-load'
  const limit = limitValue(limitKey)
  if (plusOne) return fail(operation, 'OversizeInput', ctx, { subject: limitKey, field: 'limit', detail: `limit ${limitKey} exceeded` })
  if (limitKey === 'MAX_SOURCE_FILE_BYTES') return ok({ value: 'a'.repeat(limit), size: limit })
  if (limitKey === 'MAX_SOURCE_FILE_LINES') return ok({ value: Array.from({ length: limit }, () => 'x').join('\n'), size: limit })
  if (limitKey === 'MAX_LINE_LENGTH_CHARS') return ok({ value: 'x'.repeat(limit), size: limit })
  if (limitKey === 'MAX_BLOCK_DEPTH' || limitKey === 'MAX_BLOCKS_PER_FILE') {
    const blocks = limitKey === 'MAX_BLOCK_DEPTH'
      ? [{ id: 'b:1', parentId: 'f:root', blockKind: 'function', startLine: 1, endLine: 1, ordinalInParent: 0 }]
      : Array.from({ length: limit }, (_, i) => ({ id: `b:${i + 1}`, parentId: 'f:root', blockKind: 'block', startLine: 1, endLine: 1, ordinalInParent: i }))
    return ok({ value: blocks, size: blocks.length })
  }
  if (limitKey === 'MAX_NODES_PER_GRAPH') {
    const nodes = Array.from({ length: limit - 1 }, (_, i) => ({ id: `l:${i + 1}`, line: i + 1, text: 'x', parentBlockId: null }))
    return ok({ value: { root: { id: 'f:root' }, lines: nodes }, size: limit })
  }
  if (limitKey === 'MAX_EDGES_PER_GRAPH') {
    const edges = Array.from({ length: limit }, (_, i) => ({ from: { documentId: null, nodeId: 'f:root' }, to: { documentId: null, nodeId: `l:${i + 1}` }, relationType: 'test', resolution: 'local' }))
    return ok({ value: edges, size: limit })
  }
  if (limitKey === 'MAX_GRAPH_PAYLOAD_BYTES' || limitKey === 'MAX_TOOL_ARG_BYTES') {
    return ok({ value: { payload: 'x'.repeat(Math.max(0, limit - 16)) }, size: limit })
  }
  return fail(operation, 'SchemaMismatch', ctx, { field: 'limitKey', detail: 'unknown limit key for builder' })
}
