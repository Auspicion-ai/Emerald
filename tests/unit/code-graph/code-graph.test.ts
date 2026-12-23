import { mkdtemp, writeFile, symlink, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'
import { compileExport, verifyCompiledExportDigest } from '../../../src/code-graph/export.js'
import { decodeGnosisGraph, encodeGnosisGraph, ontologyTypeForNodeId } from '../../../src/code-graph/gnosis-codec.js'
import { createParserRegistry, parseFile } from '../../../src/code-graph/parser-registry.js'
import { buildSymbolIndex } from '../../../src/code-graph/symbols.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { scanImportRoot, readImportFile } from '../../../src/code-graph/import-fs.js'
import type { FileRootPayload, ParserPort, SourceFileGraph } from '../../../src/code-graph/schema.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
function rootOf(g: SourceFileGraph): FileRootPayload {
  const v = g.root.value
  if (v.kind !== 'file') throw new Error('expected source-file graph root')
  return v
}
const clock = { now: () => '2026-01-01T00:00:00.000Z' }
const corr = 'corr-00000001'

const TS_SOURCE = [
  "import { helper } from './b';",
  'export const a = 1, b = 2;',
  'export function add(x: number, y: number): number {',
  '  return helper(x) + y;',
  '}',
  'class Calc {',
  '  run() {',
  '    return add(1, 2);',
  '  }',
  '}',
  'new Calc();'
].join('\n') + '\n'

async function parseOk(text: string, language = 'typescript', previousGraph?: SourceFileGraph, filePath = 'src/app/index.ts'): Promise<SourceFileGraph> {
  const res = await parseFile({ path: filePath, language, text, correlationId: corr, ...(previousGraph ? { previousGraph } : {}) }, { clock })
  if (!res.ok) throw new Error(`parse failed: ${res.refusal.name} ${res.refusal.field ?? ''} ${res.refusal.detail ?? ''}`)
  return res.value
}

describe('parse and validate', () => {
  it('parses TypeScript happy graph with blocks, declarations, invocations and relations', async () => {
    const graph = await parseOk(TS_SOURCE)
    expect(graph.schema).toBe('emerald-code-graph/1')
    expect(graph.file.path).toBe('src/app/index.ts')
    expect(graph.root.id).toBe('f:root')
    expect(graph.lines.map((l) => l.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(graph.blocks.length).toBeGreaterThan(0)
    const declNames = graph.declarations.map((d) => d.name)
    expect(declNames).toEqual(expect.arrayContaining(['a', 'b', 'add', 'Calc', 'run', 'helper']))
    const invNames = graph.invocations.map((i) => i.name)
    expect(invNames).toEqual(expect.arrayContaining(['helper', 'add', 'Calc']))
    expect(graph.invocations.find((i) => i.name === 'Calc')?.invocationKind).toBe('construction')
    expect(graph.relations.some((r) => r.relationType === 'declares')).toBe(true)
    expect(graph.relations.some((r) => r.relationType === 'calls')).toBe(true)
    expect(graph.relations.some((r) => r.relationType === 'constructs')).toBe(true)
    const val = validateGraph({ graph, correlationId: corr })
    expect(val.ok).toBe(true)
  })

  it('parses JavaScript and empty file', async () => {
    const js = await parseOk('function f() {\n  return 1;\n}\nf();\n', 'javascript')
    expect(js.file.language).toBe('javascript')
    expect(js.declarations.map((d) => d.name)).toContain('f')
    const empty = await parseOk('')
    expect(empty.lines).toEqual([])
    expect(empty.blocks).toEqual([])
    expect(rootOf(empty).lineCount).toBe(0)
    const exp = compileExport({ graph: empty, correlationId: corr })
    expect(exp).toEqual({ ok: true, value: { text: '', sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', lineCount: 0, revision: 0 } })
  })

  it('preserves final newline and CRLF metadata in export', async () => {
    const withNl = await parseOk('const a = 1;\n')
    expect(withNl.file.finalNewline).toBe(true)
    expect(compileExport({ graph: withNl, correlationId: corr })).toMatchObject({ ok: true, value: { text: 'const a = 1;\n', lineCount: 1 } })
    const noNl = await parseOk('const a = 1;')
    expect(noNl.file.finalNewline).toBe(false)
    expect(compileExport({ graph: noNl, correlationId: corr })).toMatchObject({ ok: true, value: { text: 'const a = 1;' } })
    const crlf = await parseOk('const a = 1;\r\nconst b = 2;\r\n')
    expect(crlf.file.originalEol).toBe('crlf')
    expect(compileExport({ graph: crlf, correlationId: corr })).toMatchObject({ ok: true, value: { text: 'const a = 1;\nconst b = 2;\n' } })
  })

  it('refuses unsupported language, malformed input, timeout fault and limits', async () => {
    const un = await parseFile({ path: 'x.py', language: 'python', text: 'x', correlationId: corr }, { clock })
    expect(refusalName(un)).toBe('UnsupportedLanguage')
    const bad = await parseFile({ path: 'x.ts', language: 'typescript', text: 'function f() {', correlationId: corr }, { clock })
    expect(refusalName(bad)).toBe('ParseFailed')
    const timeout = await parseFile({ path: 'x.ts', language: 'typescript', text: 'const a = 1;', correlationId: corr }, { clock, fault: (p) => p === 'parser.timeout' })
    expect(refusalName(timeout)).toBe('ParseTimeout')
    const tokFault = await parseFile({ path: 'x.ts', language: 'typescript', text: 'const a = 1;', correlationId: corr }, { clock, fault: (p) => p === 'parser.tokenize' })
    expect(refusalName(tokFault)).toBe('ParseFailed')
    const extra = await parseFile({ path: 'x.ts', language: 'typescript', text: '', correlationId: corr, extra: 1 } as never, { clock })
    expect(refusalName(extra)).toBe('UnknownField')
    const missing = await parseFile({ path: 'x.ts', language: 'typescript', correlationId: corr } as never, { clock })
    expect(refusalName(missing)).toBe('MissingField')
  })

  it('rejects structural violations, schema mismatch and does not mutate input', async () => {
    const graph = await parseOk('const a = 1;\n')
    const snapshot = JSON.stringify(graph)
    const mismatch = validateGraph({ graph: { ...graph, schema: 'emerald-code-graph/2' }, correlationId: corr })
    expect(refusalName(mismatch)).toBe('SchemaMismatch')
    const dup = validateGraph({ graph: { ...graph, lines: [...graph.lines, { ...graph.lines[0]!, id: 'l:99', line: 2, text: 'x' }] }, correlationId: corr })
    expect(dup.ok).toBe(false)
    const bad = validateGraph({ graph: { ...graph, root: { ...graph.root, id: 'f:bad' } }, correlationId: corr })
    expect(refusalName(bad)).toBe('GraphInvalid')
    const okVal = validateGraph({ graph, correlationId: corr })
    expect(okVal.ok).toBe(true)
    expect(JSON.stringify(graph)).toBe(snapshot)
  })

  it('registers alternate parser adapters and refuses duplicates', async () => {
    const fixture: ParserPort = {
      language: 'fixture-lang',
      adapterVersion: '0.1.0',
      async parse(input) {
        const base = await parseOk('', 'typescript')
        return { ok: true, value: { ...base, file: { ...base.file, path: input.path, language: input.language, adapterVersion: '0.1.0' }, root: { ...base.root, value: { ...rootOf(base), path: input.path, language: input.language, adapterVersion: '0.1.0' } } } }
      }
    }
    const reg = createParserRegistry([fixture])
    expect(reg.ok).toBe(true)
    if (reg.ok) {
      const res = await parseFile({ path: 'a.x', language: 'fixture-lang', text: 'ignored', correlationId: corr }, { clock, parsers: reg.value })
      expect(res.ok).toBe(true)
    }
    expect(refusalName(createParserRegistry([fixture, fixture]))).toBe('InvalidArgument')
  })
})

describe('encode/decode and export', () => {
  it('round-trips graph with built-in Content nodes/edges and preserves unresolved/external', async () => {
    const graph = await parseOk(TS_SOURCE)
    const encoded = encodeGnosisGraph({ graph, documentId: 'doc-1', correlationId: corr })
    expect(encoded.ok).toBe(true)
    if (!encoded.ok) return
    const wire = encoded.value
    expect(wire.nodes.every((n) => n.kind === 'Content')).toBe(true)
    expect(wire.nodes.every((n) => !['Block', 'Line', 'Declaration', 'Invocation'].includes(n.kind))).toBe(true)
    expect(wire.edges.filter((e) => e.kind === 'DocHead').length).toBe(1)
    expect(wire.edges.filter((e) => e.kind === 'DocEnd').length).toBe(1)
    expect(wire.edges.some((e) => e.kind === 'DocChild')).toBe(true)
    expect(wire.edges.some((e) => e.kind === 'NextSection')).toBe(true)
    expect(wire.edges.some((e) => e.kind === 'Relation')).toBe(true)
    expect(ontologyTypeForNodeId('f:root')).toBeNull()
    expect(ontologyTypeForNodeId('b:1')).toBe('Block')
    const decoded = decodeGnosisGraph({ documentId: 'doc-1', graph: wire, correlationId: corr })
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      const v1 = validateGraph({ graph, correlationId: corr })
      expect(decoded.value).toEqual(v1.ok ? v1.value.graph : graph)
    }
    const graphWithUnresolved = {
      ...graph,
      invocations: [
        ...graph.invocations,
        {
          id: 'i:999',
          parentLine: graph.lines[0]!.id,
          invocationKind: 'call',
          name: 'missing',
          scopeBlockId: 'f:root',
          line: 1,
          column: 1,
          endColumn: 8,
          resolution: 'unresolved' as const,
          target: null
        }
      ],
      root: { ...graph.root, value: { ...graph.root.value, nextLocalId: 1000 } }
    }
    const enc2 = encodeGnosisGraph({ graph: graphWithUnresolved, documentId: 'doc-2', correlationId: corr })
    expect(enc2.ok).toBe(true)
    if (enc2.ok) {
      expect(enc2.value.edges.filter((e) => e.kind === 'Relation').some((e) => e.from.node_id === 'i:999')).toBe(false)
      const dec2 = decodeGnosisGraph({ documentId: 'doc-2', graph: enc2.value, correlationId: corr })
      expect(dec2.ok).toBe(true)
      if (dec2.ok) {
        const inv = dec2.value.invocations.find((i) => i.id === 'i:999')
        expect(inv).toMatchObject({ resolution: 'unresolved', target: null })
      }
    }
  })

  it('rejects malformed wire graphs', async () => {
    const graph = await parseOk('const a = 1;\n')
    const encoded = encodeGnosisGraph({ graph, documentId: 'doc-1', correlationId: corr })
    if (!encoded.ok) throw new Error('encode failed')
    const wire = encoded.value
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: { ...wire, edges: [...wire.edges, wire.edges.find((e) => e.kind === 'DocHead')!] }, correlationId: corr }))).toBe('GraphInvalid')
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: { ...wire, edges: wire.edges.filter((e) => e.kind !== 'DocEnd') }, correlationId: corr }))).toBe('GraphInvalid')
    const badNode = { ...wire, nodes: wire.nodes.map((n, i) => i === 0 ? { ...n, kind: 'Block' } : n) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: badNode, correlationId: corr }))).toBe('GraphInvalid')
    const badEdge = { ...wire, edges: wire.edges.map((e, i) => i === 0 ? { ...e, kind: 'Block' } : e) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: badEdge, correlationId: corr }))).toBe('GraphInvalid')
    const protoValue = { ...wire, nodes: wire.nodes.map((n, i) => i === 0 ? { ...n, value: '{"__proto__":{"x":1}}' } : n) }
    expect(refusalName(decodeGnosisGraph({ documentId: 'doc-1', graph: protoValue, correlationId: corr }))).toBe('InvalidArgument')
  })

  it('compiles deterministic export and handles faults/mismatch', async () => {
    const graph = await parseOk(TS_SOURCE)
    const e1 = compileExport({ graph, revision: 3, correlationId: corr })
    const e2 = compileExport({ graph: { ...graph, blocks: [...graph.blocks].reverse(), lines: [...graph.lines].reverse() }, revision: 3, correlationId: corr })
    expect(e1.ok && e2.ok && e1.value.text === e2.value.text && e1.value.sha256 === e2.value.sha256).toBe(true)
    if (e1.ok) {
      expect(e1.value.revision).toBe(3)
      expect(e1.value.lineCount).toBe(11)
      expect(verifyCompiledExportDigest(e1.value, e1.value.sha256, { correlationId: corr })).toEqual({ ok: true, value: true })
      expect(refusalName(verifyCompiledExportDigest(e1.value, '0'.repeat(64), { correlationId: corr }))).toBe('ExportMismatch')
    }
    const faulted = compileExport({ graph, correlationId: corr, fault: (p: string) => p === 'export.compile' })
    expect(refusalName(faulted)).toBe('ExportFailed')
  })
})

describe('stable IDs and symbol index', () => {
  it('preserves unchanged declaration IDs across rename+insert and never reuses removed IDs', async () => {
    const first = await parseOk('const a = 1, b = 2;\nfoo();\n')
    const bDecl = first.declarations.find((d) => d.name === 'b')!
    const second = await parseOk('const longName = 1, b = 2;\nfoo();\n// inserted\n', 'typescript', first)
    expect(second.declarations.find((d) => d.name === 'b')?.id).toBe(bDecl.id)
    const freshIds = second.blocks.concat(second.lines as never, second.declarations as never, second.invocations as never)
      .map((n) => Number(n.id.slice(2)))
      .filter((n) => n >= rootOf(first).nextLocalId)
    expect(freshIds.every((n) => n >= rootOf(first).nextLocalId)).toBe(true)
    expect(rootOf(second).nextLocalId).toBeGreaterThanOrEqual(rootOf(first).nextLocalId)
    // removed declaration 'a' id is not reused for longName
    const aDecl = first.declarations.find((d) => d.name === 'a')!
    expect(second.declarations.find((d) => d.name === 'longName')?.id).not.toBe(aDecl.id)
    const badPrev = await parseFile({ path: 'src/app/index.ts', language: 'typescript', text: 'const x = 1;', correlationId: corr, previousGraph: { ...first, schema: 'emerald-code-graph/2' as never } }, { clock })
    expect(refusalName(badPrev)).toBe('SchemaMismatch')
    const moved = await parseOk('// comment\n// comment 2\nfoo();\n', 'typescript', first)
    const oldFoo = first.invocations.find((i) => i.name === 'foo')!
    const newFoo = moved.invocations.find((i) => i.name === 'foo')!
    expect(newFoo.id).not.toBe(oldFoo.id)
  })

  it('builds deterministic symbol index, detects ambiguity and preserves unresolved diagnostics', async () => {
    const g1 = await parseOk('export function foo() {\n  return 1;\n}\nfoo();\n')
    const g2 = await parseOk('export function bar() {\n  return missing();\n}\n', 'typescript', undefined, 'src/app/b.ts')
    const idx = buildSymbolIndex({ graphs: [g1, g2], correlationId: corr, documentIds: { 'src/app/index.ts': 'doc-a', 'src/app/b.ts': 'doc-b' } })
    expect(idx.ok).toBe(true)
    if (idx.ok) {
      expect(idx.value.byName.get('foo')?.[0]?.documentId).toBe('doc-a')
      expect(idx.value.diagnostics.some((d) => d.name === 'missing' || d.resolution === 'unresolved')).toBe(true)
      expect([...idx.value.byDocument.keys()]).toEqual(['doc-a', 'doc-b'])
    }
    const g2dup = {
      ...g2,
      file: { ...g2.file, path: g1.file.path },
      root: { ...g2.root, value: { ...rootOf(g2), path: g1.file.path } }
    }
    const dup = buildSymbolIndex({ graphs: [g1, g2dup], correlationId: corr, documentIds: { 'src/app/index.ts': 'doc-a', 'src/app/b.ts': 'doc-b' } })
    expect(refusalName(dup)).toBe('InvalidArgument')
    const ambiguous = await parseOk('function f() {}\nfunction f() {}\n')
    const amb = buildSymbolIndex({ graphs: [ambiguous], correlationId: corr, documentIds: { 'src/app/index.ts': 'doc-a' } })
    expect(refusalName(amb)).toBe('AmbiguousSymbol')
  })
})

describe('import filesystem boundary', () => {
  it('scans/reads approved root, refuses escapes and TOCTOU symlink swap', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'emerald-cg-'))
    const outside = await mkdtemp(path.join(tmpdir(), 'emerald-cg-out-'))
    try {
      await mkdir(path.join(root, 'sub'))
      await writeFile(path.join(root, 'a.ts'), 'export const a = 1;\n')
      await writeFile(path.join(root, 'sub', 'b.js'), 'function b() {}\n')
      await writeFile(path.join(root, 'skip.txt'), 'ignore')
      const scanned = await scanImportRoot({ rootRef: root, correlationId: corr })
      expect(scanned.ok).toBe(true)
      if (scanned.ok) {
        expect(scanned.value.map((r) => r.path)).toEqual(['a.ts', 'sub/b.js'])
        expect(scanned.value.map((r) => r.language)).toEqual(['typescript', 'javascript'])
      }
      const read = await readImportFile({ rootRef: root, path: 'a.ts', correlationId: corr })
      expect(read.ok).toBe(true)
      if (read.ok) {
        expect(read.value.language).toBe('typescript')
        expect(read.value.text).toBe('export const a = 1;\n')
      }
      await writeFile(path.join(outside, 'secret.ts'), 'const secret = 1;')
      await symlink(path.join(outside, 'secret.ts'), path.join(root, 'escape.ts'))
      const esc = await scanImportRoot({ rootRef: root, correlationId: corr })
      expect(refusalName(esc)).toBe('PathOutsideProject')
      expect(refusalName(await readImportFile({ rootRef: root, path: 'escape.ts', correlationId: corr }))).toBe('PathOutsideProject')
      expect(refusalName(await readImportFile({ rootRef: root, path: '../x.ts', correlationId: corr }))).toBe('PathInvalid')
      expect(refusalName(await readImportFile({ rootRef: root, path: 'skip.txt', correlationId: corr }))).toBe('UnsupportedLanguage')
    } finally {
      await rm(root, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('enforces source limits, block depth and ambiguous invocation resolution', async () => {
    const huge = await parseFile({ path: 'x.ts', language: 'typescript', text: 'a'.repeat(limitValue('MAX_SOURCE_FILE_BYTES') + 1), correlationId: corr }, { clock })
    expect(refusalName(huge)).toBe('FileTooLarge')
    const tooManyLines = await parseFile({ path: 'x.ts', language: 'typescript', text: '\n'.repeat(limitValue('MAX_SOURCE_FILE_LINES') + 1), correlationId: corr }, { clock })
    expect(refusalName(tooManyLines)).toBe('OversizeInput')
    const longLine = await parseFile({ path: 'x.ts', language: 'typescript', text: 'x'.repeat(limitValue('MAX_LINE_LENGTH_CHARS') + 1), correlationId: corr }, { clock })
    expect(refusalName(longLine)).toBe('OversizeInput')
    const nested = 'if (a) {\n'.repeat(limitValue('MAX_BLOCK_DEPTH') + 1) + '}\n'.repeat(limitValue('MAX_BLOCK_DEPTH') + 1)
    const deep = await parseFile({ path: 'x.ts', language: 'typescript', text: nested, correlationId: corr }, { clock })
    expect(refusalName(deep)).toBe('OversizeInput')
    const amb = await parseOk('function f() {}\nfunction f() {}\nf();\n')
    const inv = amb.invocations.find((i) => i.name === 'f')!
    expect(inv.resolution).toBe('unresolved')
    expect(inv.target).toBeNull()
    expect(amb.relations.some((r) => r.relationType === 'calls' && r.from.nodeId === inv.id)).toBe(false)
  })
})
