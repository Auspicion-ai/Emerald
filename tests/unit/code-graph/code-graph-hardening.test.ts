import { mkdtemp, writeFile, symlink, rm, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import type { LogRecord } from '../../../src/shared/emerald/log.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'
import { createCodeGraphPort, createProjectFsPort } from '../../../src/code-graph/ports.js'
import { decodeGnosisGraph, encodeGnosisGraph } from '../../../src/code-graph/gnosis-codec.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { buildSymbolIndex } from '../../../src/code-graph/symbols.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { readImportFile, scanImportRoot } from '../../../src/code-graph/import-fs.js'
import { compileExport } from '../../../src/code-graph/export.js'
import type { FileRootPayload, ParserPort, SourceFileGraph } from '../../../src/code-graph/schema.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
function rootOf(g: SourceFileGraph): FileRootPayload {
  const v = g.root.value
  if (v.kind !== 'file') throw new Error('expected source-file graph root')
  return v
}
const clock = { now: () => '2026-01-01T00:00:00.000Z' }
const corr = 'corr-00000001'

async function parseAt(text: string, filePath = 'src/app/index.ts', language = 'typescript'): Promise<SourceFileGraph> {
  const res = await parseFile({ path: filePath, language, text, correlationId: corr }, { clock })
  if (!res.ok) throw new Error(`parse failed: ${res.refusal.name} ${res.refusal.field ?? ''} ${res.refusal.detail ?? ''}`)
  return res.value
}

describe('tokenizer and Unicode columns', () => {
  it('handles non-BMP columns consistently', async () => {
    const line = 'const x = "😀", b = 2; f();'
    const graph = await parseAt(`${line}\n`)
    expect(graph.declarations.map((d) => d.name)).toEqual(expect.arrayContaining(['x', 'b']))
    const fUtf16 = line.indexOf('f()')
    const expectedCol = Array.from(line.slice(0, fUtf16)).length + 1
    expect(graph.invocations.find((i) => i.name === 'f')?.column).toBe(expectedCol)
  })

  it('handles regex literals, quotes, block comments and multi-line templates', async () => {
    const text = [
      'const re = /}/;',
      'const q = /"/;',
      'const s = \'"\';',
      '/*',
      'function fakeComment() {',
      '}',
      '*/',
      'const tpl = `',
      'function fakeTemplate() {',
      '}`;',
      'function real() {}'
    ].join('\n') + '\n'
    const graph = await parseAt(text)
    const names = graph.declarations.map((d) => d.name)
    expect(names).toEqual(expect.arrayContaining(['re', 'q', 's', 'tpl', 'real']))
    expect(names).not.toContain('fakeComment')
    expect(names).not.toContain('fakeTemplate')
  })
})

describe('validation hardening', () => {
  it('validates malformed metadata, root extras, zero-line blocks, symbol watermarks and enums', async () => {
    const graph = await parseAt('const a = 1;\n')
    expect(refusalName(validateGraph({ graph: { ...graph, file: { ...graph.file, lineCount: 999 } }, correlationId: corr }))).toBe('GraphInvalid')
    expect(refusalName(validateGraph({ graph: { ...graph, root: { ...graph.root, extra: 1 } } as never, correlationId: corr }))).toBe('UnknownField')
    const empty = await parseAt('')
    const blockOnEmpty = {
      ...empty,
      blocks: [{ id: 'b:1', parentId: 'f:root', blockKind: 'function', startLine: 1, endLine: 5, ordinalInParent: 0 }],
      root: { ...empty.root, value: { ...empty.root.value, blockCount: 1, nextLocalId: 2 } }
    }
    expect(refusalName(validateGraph({ graph: blockOnEmpty as never, correlationId: corr }))).toBe('GraphInvalid')
    const badSymbol = {
      ...graph,
      root: { ...graph.root, value: { ...graph.root.value, nextLocalId: 3 } },
      declarations: graph.declarations.map((d, i) => i === 0 ? { ...d, symbolId: 'sym:999' } : d)
    }
    expect(refusalName(validateGraph({ graph: badSymbol, correlationId: corr }))).toBe('GraphInvalid')
    const badKind = {
      ...graph,
      blocks: [{ id: 'b:1', parentId: 'f:root', blockKind: 'not-a-kind', startLine: 1, endLine: 1, ordinalInParent: 0 }],
      root: { ...graph.root, value: { ...graph.root.value, blockCount: 1, nextLocalId: 10 } }
    }
    expect(refusalName(validateGraph({ graph: badKind, correlationId: corr }))).toBe('GraphInvalid')
    expect(refusalName(validateGraph({ graph: { ...graph, file: { ...graph.file, finalNewline: true, lineCount: 0 }, lines: [], root: { ...graph.root, value: { ...graph.root.value, lineCount: 0 } }, declarations: [], invocations: [], relations: [] }, correlationId: corr }))).toBe('GraphInvalid')
    const faulted = validateGraph({ graph, correlationId: corr, fault: (p: string) => p === 'graph.validate' })
    expect(refusalName(faulted)).toBe('GraphInvalid')
  })

  it('rejects invalid previousGraph before source limits and validates bad adapter results', async () => {
    const graph = await parseAt('const a = 1;\n')
    const huge = await parseFile({
      path: 'src/app/index.ts',
      language: 'typescript',
      text: 'x'.repeat(limitValue('MAX_SOURCE_FILE_BYTES') + 1),
      previousGraph: { ...graph, schema: 'emerald-code-graph/2' as never },
      correlationId: corr
    }, { clock })
    expect(refusalName(huge)).toBe('SchemaMismatch')
    const badAdapter: ParserPort = {
      language: 'bad-lang',
      adapterVersion: '0.0.1',
      async parse() {
        return { ok: true, value: { ...graph, schema: 'emerald-code-graph/2' } as never }
      }
    }
    const badReg = { resolve: (l: string) => (l === 'bad-lang' ? badAdapter : undefined) }
    const res = await parseFile({ path: 'src/app/index.ts', language: 'bad-lang', text: 'x', correlationId: corr }, { clock, parsers: badReg })
    expect(refusalName(res)).toBe('SchemaMismatch')
    const badDeps = await parseFile({ path: 'src/app/index.ts', language: 'typescript', text: 'x', correlationId: corr }, { clock, parsers: {} as never })
    expect(refusalName(badDeps)).toBe('InvalidArgument')
  })

  it('enforces parse timeout from advancing clock during tokenization', async () => {
    let n = 0
    const advancing = { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, n++ * 1000)).toISOString() }
    const lines = Array.from({ length: 500 }, () => 'const a = 1;').join('\n')
    const res = await parseFile({ path: 'src/app/index.ts', language: 'typescript', text: lines, correlationId: corr }, { clock: advancing })
    expect(refusalName(res)).toBe('ParseTimeout')
  })
})

describe('codec and project manifest', () => {
  it('round-trips project-manifest graphs and refuses cross-file relation targeting current doc', async () => {
    const projectGraph = {
      schema: 'emerald-code-graph/1',
      documentType: 'project-manifest',
      file: { path: 'project-manifest', language: 'project-manifest', contentHash: '0'.repeat(64), finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'project-manifest' },
      root: { id: 'f:root', value: { kind: 'project', schema: 'emerald-code-graph/1', projectId: 'prj-emerald', name: 'Emerald', files: [{ path: 'a.ts', documentId: 'doc-a', language: 'typescript', contentHash: 'a'.repeat(64), revision: 1 }] } },
      blocks: [], lines: [], declarations: [], invocations: [], relations: []
    }
    const validated = validateGraph({ graph: projectGraph as never, correlationId: corr })
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    const encoded = encodeGnosisGraph({ graph: validated.value.graph, documentId: 'doc-p', correlationId: corr })
    expect(encoded.ok).toBe(true)
    if (encoded.ok) {
      expect(encoded.value.nodes.length).toBe(1)
      expect(encoded.value.edges.map((e) => e.kind).sort()).toEqual(['DocEnd', 'DocHead'])
      const decoded = decodeGnosisGraph({ documentId: 'doc-p', graph: encoded.value, correlationId: corr })
      expect(decoded.ok).toBe(true)
      if (decoded.ok) expect(decoded.value.documentType).toBe('project-manifest')
      const badProject = { ...encoded.value, edges: encoded.value.edges.map((e) => e.kind === 'DocHead' ? { ...e, to: { document_id: 'doc-p', node_id: 'b:99' } } : e) }
      expect(refusalName(decodeGnosisGraph({ documentId: 'doc-p', graph: badProject, correlationId: corr }))).toBe('GraphInvalid')
    }
    const graph = await parseAt('const a = 1;\n')
    const cross = { ...graph, relations: [{ from: { documentId: null, nodeId: graph.declarations[0]!.id }, to: { documentId: 'doc-1', nodeId: 'd:1' }, relationType: 'calls', resolution: 'cross-file' as const }] }
    expect(refusalName(encodeGnosisGraph({ graph: cross, documentId: 'doc-1', correlationId: corr }))).toBe('GraphInvalid')
  })

  it('rejects malformed codec sentinels, edge extras and non-closed targets', async () => {
    const graph = await parseAt('const a = 1;\n')
    const enc = encodeGnosisGraph({ graph, documentId: 'doc-1', correlationId: corr })
    if (!enc.ok) throw new Error('encode failed')
    const wire = enc.value
    const badHead = { ...wire, edges: wire.edges.map((e) => e.kind === 'DocHead' ? { ...e, from: { document_id: 'doc-1', node_id: 'f:root' } } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: badHead, correlationId: corr }))).toBe('GraphInvalid')
    const badEnd = { ...wire, edges: wire.edges.map((e) => e.kind === 'DocEnd' ? { ...e, to: { document_id: 'doc-1', node_id: 'f:root' } } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: badEnd, correlationId: corr }))).toBe('GraphInvalid')
    const extraChild = { ...wire, edges: [...wire.edges, { document_id: 'doc-1', kind: 'DocChild', from: { document_id: 'doc-1', node_id: 'f:root' }, to: { document_id: 'doc-1', node_id: 'f:root' } }] }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: extraChild, correlationId: corr }))).toBe('GraphInvalid')
    const extraEdgeField = { ...wire, edges: wire.edges.map((e) => e.kind === 'NextSection' ? { ...e, relation_type: 'calls' } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: extraEdgeField, correlationId: corr }))).toBe('GraphInvalid')
    const badRelType = { ...wire, edges: wire.edges.map((e) => e.kind === 'Relation' ? { ...e, relation_type: 'not-real' } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: badRelType, correlationId: corr }))).toBe('GraphInvalid')
    const invNode = wire.nodes.find((n) => n.node_id.startsWith('i:'))
    if (invNode) {
      const value = JSON.parse(invNode.value)
      value.target = { documentId: null, nodeId: 'd:1', symbolId: 'sym:1', extra: true }
      const badTargetWire = { ...wire, nodes: wire.nodes.map((n) => n === invNode ? { ...n, value: JSON.stringify(value) } : n) }
      expect(decodeGnosisGraph({ documentId: 'doc-1', graph: badTargetWire, correlationId: corr }).ok).toBe(false)
    }
  })

  it('emits imports/exports relations in parser output', async () => {
    const graph = await parseAt("import { helper } from './b';\nexport function add() { return helper(); }\n")
    expect(graph.declarations.find((d) => d.name === 'helper')?.moduleSpecifier).toBe('./b')
    expect(graph.relations.some((r) => r.relationType === 'imports')).toBe(true)
    expect(graph.relations.some((r) => r.relationType === 'exports')).toBe(true)
  })
})

describe('symbol index document identity and cross-file resolution', () => {
  it('uses documentIds mapping and resolves unique cross-file imports', async () => {
    const b = await parseAt('export function foo() { return 1; }\n', 'src/b.ts')
    const a = await parseAt("import { foo } from './b';\nfoo();\n", 'src/a.ts')
    const idx = buildSymbolIndex({
      graphs: [a, b],
      correlationId: corr,
      documentIds: { 'src/a.ts': 'doc-a', 'src/b.ts': 'doc-b' }
    })
    expect(idx.ok).toBe(true)
    if (!idx.ok) return
    expect([...idx.value.byDocument.keys()]).toEqual(['doc-a', 'doc-b'])
    const inv = a.invocations.find((i) => i.name === 'foo')!
    expect(idx.value.targets?.get(`doc-a#${inv.id}`)).toMatchObject({ documentId: 'doc-b' })
    expect(idx.value.relations?.some((r) => r.relationType === 'calls' && r.resolution === 'cross-file' && r.from.documentId === 'doc-a' && r.to.documentId === 'doc-b')).toBe(true)
    const wrongModule = await parseAt("import { foo } from './missing';\nfoo();\n", 'src/w.ts')
    const c = await parseAt('export function foo() { return 2; }\n', 'src/c.ts')
    const wrong = buildSymbolIndex({
      graphs: [wrongModule, b, c],
      correlationId: corr,
      documentIds: { 'src/w.ts': 'doc-w', 'src/b.ts': 'doc-b', 'src/c.ts': 'doc-c' }
    })
    expect(wrong.ok).toBe(true)
    if (wrong.ok) {
      const winv = wrongModule.invocations.find((i) => i.name === 'foo')!
      expect(wrong.value.targets?.get(`doc-w#${winv.id}`)).toBeUndefined()
      expect(wrong.value.diagnostics.some((d) => d.resolution === 'unresolved')).toBe(true)
    }
    const bjs = await parseAt('export function foo() { return 3; }\n', 'src/b.js', 'javascript')
    const amb = buildSymbolIndex({
      graphs: [a, b, bjs],
      correlationId: corr,
      documentIds: { 'src/a.ts': 'doc-a', 'src/b.ts': 'doc-b', 'src/b.js': 'doc-bjs' }
    })
    expect(amb.ok).toBe(true)
    if (amb.ok) expect(amb.value.diagnostics.some((d) => d.resolution === 'ambiguous')).toBe(true)
  })
})

describe('logging boundary and import-fs tightening', () => {
  it('emits redacted structured refusal records through the port boundary', async () => {
    const records: LogRecord[] = []
    const sink = { write: (r: LogRecord) => { records.push(r) } }
    const port = createCodeGraphPort({ clock, sink })
    const res = await port.parseFile({ path: 'src/a.ts', language: 'python', text: 'x', correlationId: 'corr-00000001' }, { clock })
    expect(refusalName(res)).toBe('UnsupportedLanguage')
    expect(records.length).toBe(1)
    expect(records[0]).toMatchObject({
      subsystem: 'code-graph',
      event: 'parseFile',
      operation: 'parseFile',
      refusal: 'UnsupportedLanguage',
      correlationId: 'corr-00000001',
      level: 'warn'
    })
    expect(JSON.stringify(records[0])).not.toContain('token=')
    const fsPort = createProjectFsPort({ clock, sink })
    const bad = await fsPort.readImportFile({ rootRef: relativeRoot(), path: '../x', correlationId: 'corr-00000001' })
    expect(refusalName(bad)).toBe('PathInvalid')
    expect(records.length).toBe(2)
    expect(records[1]?.field).toBe('/path')
  })

  it('validates import-fs option types and rejects TOCTOU directory swap', async () => {
    expect(refusalName(await scanImportRoot({ rootRef: 1, correlationId: corr } as never))).toBe('InvalidArgument')
    expect(refusalName(await scanImportRoot({ rootRef: 'relative', correlationId: corr }))).toBe('PathInvalid')
    expect(refusalName(await scanImportRoot({ rootRef: '/tmp', correlationId: corr, maxFiles: 0 }))).toBe('InvalidArgument')
    expect(refusalName(await scanImportRoot({ rootRef: '/tmp', correlationId: corr, include: [''] }))).toBe('InvalidArgument')
    expect(refusalName(await readImportFile({ rootRef: '/tmp', path: 'a.ts', correlationId: corr, maxBytes: -1 }))).toBe('InvalidArgument')
    const root = await mkdtemp(path.join(tmpdir(), 'emerald-cg-swap-'))
    const outside = await mkdtemp(path.join(tmpdir(), 'emerald-cg-out-'))
    try {
      await mkdir(path.join(root, 'sub'))
      await writeFile(path.join(root, 'sub', 'a.ts'), 'export const a = 1;')
      await writeFile(path.join(outside, 'a.ts'), 'export const secret = 1;')
      const scanned = await scanImportRoot({ rootRef: root, correlationId: corr })
      expect(scanned.ok).toBe(true)
      await rename(path.join(root, 'sub'), path.join(root, 'sub-old'))
      await symlink(outside, path.join(root, 'sub'))
      const res = await readImportFile({ rootRef: root, path: 'sub/a.ts', correlationId: corr })
      expect(refusalName(res)).toBe('PathOutsideProject')
      expect(JSON.stringify(res)).not.toContain('secret')
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('supports escaped-newline strings and rejects malformed parser/project/graph boundaries', async () => {
    const escaped = await parseAt("const s = 'a\\\nb';\n")
    expect(escaped.lines.length).toBe(2)
    expect(escaped.declarations.map((d) => d.name)).toContain('s')
    expect(refusalName(await parseFile({ path: 'src/a.ts', language: 'typescript', text: 'x', correlationId: corr }, { clock, parsers: null as never }))).toBe('InvalidArgument')
    const noDocIds = buildSymbolIndex({ graphs: [escaped], correlationId: corr } as never)
    expect(refusalName(noDocIds)).toBe('MissingField')
    const projectGraph = {
      schema: 'emerald-code-graph/1',
      documentType: 'project-manifest',
      file: { path: 'project-manifest', language: 'project-manifest', contentHash: '0'.repeat(64), finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'project-manifest' },
      root: { id: 'f:root', value: { kind: 'project', schema: 'emerald-code-graph/1', projectId: 'prj-emerald', name: 'Emerald', files: [{ path: 'a.ts', documentId: 'doc-a', language: 'typescript', contentHash: 'a'.repeat(64), revision: 1 }] } },
      blocks: [], lines: [], declarations: [], invocations: [], relations: []
    }
    const dup = {
      ...projectGraph,
      root: { ...projectGraph.root, value: { ...projectGraph.root.value, files: [projectGraph.root.value.files[0], projectGraph.root.value.files[0]] } }
    }
    expect(refusalName(validateGraph({ graph: dup as never, correlationId: corr }))).toBe('GraphInvalid')
    const tooMany = {
      ...projectGraph,
      root: { ...projectGraph.root, value: { ...projectGraph.root.value, files: Array.from({ length: limitValue('MAX_PROJECT_FILES') + 1 }, (_, i) => ({ path: `f${i}.ts`, documentId: `doc-${i}`, language: 'typescript', contentHash: 'a'.repeat(64), revision: 1 })) } }
    }
    expect(refusalName(validateGraph({ graph: tooMany as never, correlationId: corr }))).toBe('OversizeInput')
    expect(refusalName(validateGraph({ graph: { ...projectGraph, file: null } as never, correlationId: corr }))).toBe('InvalidArgument')
    const graph = await parseAt('function f() {}\nf();\n')
    const enc = encodeGnosisGraph({ graph, documentId: 'doc-1', correlationId: corr })
    if (!enc.ok) throw new Error('encode failed')
    const wrongHeadTarget = { ...enc.value, edges: enc.value.edges.map((e) => e.kind === 'DocHead' ? { ...e, to: { document_id: 'doc-1', node_id: 'l:2' } } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: wrongHeadTarget, correlationId: corr }))).toBe('GraphInvalid')
    const wrongEndSource = { ...enc.value, edges: enc.value.edges.map((e) => e.kind === 'DocEnd' ? { ...e, from: { document_id: 'doc-1', node_id: 'f:root' } } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: wrongEndSource, correlationId: corr }))).toBe('GraphInvalid')
    const crossFrom = { ...graph, relations: [{ from: { documentId: 'other', nodeId: graph.invocations[0]!.id }, to: { documentId: 'target', nodeId: 'd:1' }, relationType: 'calls', resolution: 'cross-file' as const }] }
    expect(refusalName(validateGraph({ graph: crossFrom, correlationId: corr }))).toBe('GraphInvalid')
  })
})

function relativeRoot(): string {
  return 'relative-root'
}
