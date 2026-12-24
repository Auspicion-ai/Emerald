import path from 'node:path'
import { limitValue } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId } from '../shared/emerald/validate.js'
import type { BuildIndexInput, CodeRelation, IndexDiagnostic, SymbolEntry, SymbolIndex, SourceFileGraph } from './schema.js'
import { validateGraph } from './validate.js'

function cmp(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0 }
function compareEntries(a: SymbolEntry, b: SymbolEntry): number {
  return cmp(a.documentId, b.documentId) || cmp(a.symbolId, b.symbolId)
}

export function buildSymbolIndex(input: unknown): Outcome<SymbolIndex> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected BuildIndexInput object' })
    const allowed = new Set(['graphs', 'correlationId', 'documentIds'])
    for (const k of Object.keys(input)) {
      if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
    }
    for (const k of ['graphs', 'correlationId']) {
      if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) {
        return refuse('MissingField', ctx, { field: `/${k}` })
      }
    }
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId', detail: corr.refusal.detail ?? 'invalid correlationId' })
    const gctx: CorrelationContext = { correlationId: corr.value }
    if (!Array.isArray(input.graphs)) return refuse('InvalidArgument', gctx, { field: '/graphs' })
    if (input.graphs.length > limitValue('MAX_PROJECT_FILES')) {
      return refuse('OversizeInput', gctx, { field: '/graphs', detail: 'graphs exceeds MAX_PROJECT_FILES' })
    }
    if (!Object.prototype.hasOwnProperty.call(input, 'documentIds') || input.documentIds === undefined) {
      return refuse('MissingField', gctx, { field: '/documentIds', detail: 'documentIds mapping (Gnosis document identity) is required' })
    }
    if (!isPlainObject(input.documentIds)) return refuse('InvalidArgument', gctx, { field: '/documentIds' })
    const docIdMap: Record<string, string> = {}
    for (const [k, v] of Object.entries(input.documentIds)) {
      if (typeof v !== 'string' || v.length === 0 || v.length > 128) {
        return refuse('InvalidArgument', gctx, { field: `/documentIds/${k}` })
      }
      docIdMap[k] = v
    }
    const byDocument = new Map<string, Map<string, SymbolEntry>>()
    const allEntries: SymbolEntry[] = []
    const diagnostics: IndexDiagnostic[] = []
    const seenPaths = new Set<string>()
    const graphDocs: { graph: SourceFileGraph; docId: string; path: string }[] = []
    for (let i = 0; i < input.graphs.length; i += 1) {
      const validated = validateGraph({ graph: input.graphs[i], correlationId: corr.value })
      if (!validated.ok) {
        return refuse(validated.refusal.name, gctx, {
          field: `/graphs/${i}${validated.refusal.field ?? ''}`,
          detail: validated.refusal.detail ?? 'invalid graph in symbol index'
        })
      }
      const graph = validated.value.graph
      const graphPath = graph.file.path
      const docId = docIdMap[graphPath]
      if (typeof docId !== 'string' || docId.length === 0 || docId.length > 128) {
        return refuse('InvalidArgument', gctx, { field: `/documentIds/${graphPath}`, detail: 'documentId mapping required for graph path' })
      }
      if (seenPaths.has(docId)) return refuse('InvalidArgument', gctx, { field: `/graphs/${i}/file/path`, detail: 'duplicate graph/document identity' })
      seenPaths.add(docId)
      graphDocs.push({ graph, docId, path: graphPath })
      const docSymbols = new Map<string, SymbolEntry>()
      const scopeNames = new Map<string, Set<string>>()
      for (const decl of graph.declarations) {
        const scopeKey = `${decl.scopeBlockId}`
        const names = scopeNames.get(scopeKey) ?? new Set<string>()
        if (names.has(decl.name)) {
          return refuse('AmbiguousSymbol', gctx, { subject: decl.name, field: `/graphs/${i}/declarations/${decl.id}`, detail: 'duplicate visible symbol in scope' })
        }
        names.add(decl.name)
        scopeNames.set(scopeKey, names)
        if (docSymbols.has(decl.symbolId)) {
          return refuse('GraphInvalid', gctx, { field: `/graphs/${i}/declarations/${decl.id}/symbolId`, detail: 'duplicate local symbol id' })
        }
        const entry: SymbolEntry = {
          documentId: docId,
          symbolId: decl.symbolId,
          nodeId: decl.id,
          path: graph.file.path,
          language: graph.file.language,
          name: decl.name,
          declarationKind: decl.declarationKind,
          scopeBlockId: decl.scopeBlockId,
          exported: decl.exported,
          line: decl.line,
          column: decl.column
        }
        docSymbols.set(decl.symbolId, entry)
        allEntries.push(entry)
      }
      byDocument.set(docId, docSymbols)
    }
    allEntries.sort(compareEntries)
    const byName = new Map<string, SymbolEntry[]>()
    for (const entry of allEntries) {
      const list = byName.get(entry.name) ?? []
      list.push(entry)
      byName.set(entry.name, list)
    }
    const sortedByName = new Map<string, SymbolEntry[]>()
    for (const name of [...byName.keys()].sort(cmp)) sortedByName.set(name, byName.get(name)!)
    const targets = new Map<string, import('./schema.js').SymbolRef>()
    const relations: CodeRelation[] = []
    const importedNamesByDoc = new Map<string, Map<string, Set<string>>>()
    const moduleCandidates = (fromPath: string, specifier: string): string[] => {
      if (!specifier.startsWith('.')) return []
      const baseDir = path.posix.dirname(fromPath)
      const joined = path.posix.normalize(path.posix.join(baseDir === '.' ? '' : baseDir, specifier))
      if (joined.startsWith('..')) return []
      const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
      const out = [joined]
      for (const e of exts) out.push(`${joined}${e}`)
      for (const e of exts) out.push(`${joined}/index${e}`)
      return out
    }
    for (const { graph, docId } of graphDocs) {
      const imports = new Map<string, Set<string>>()
      const importNodeIds = new Set<string>()
      for (const d of graph.declarations) {
        if (d.declarationKind === 'import') {
          importNodeIds.add(d.id)
          const set = imports.get(d.name) ?? new Set<string>()
          if (d.moduleSpecifier) set.add(d.moduleSpecifier)
          imports.set(d.name, set)
        }
      }
      importedNamesByDoc.set(docId, imports)
      for (const rel of graph.relations) {
        if ((rel.relationType === 'calls' || rel.relationType === 'constructs') && importNodeIds.has(rel.to.nodeId)) continue
        const fromDoc = rel.from.documentId ?? docId
        const toDoc = rel.to.documentId ?? docId
        relations.push({
          from: { documentId: fromDoc, nodeId: rel.from.nodeId },
          to: { documentId: toDoc, nodeId: rel.to.nodeId },
          relationType: rel.relationType,
          resolution: rel.resolution === 'cross-file' || fromDoc !== toDoc ? 'cross-file' : 'local'
        })
      }
      for (const inv of graph.invocations) {
        const key = `${docId}#${inv.id}`
        if (inv.resolution === 'external') {
          diagnostics.push({ documentId: docId, nodeId: inv.id, name: inv.name, resolution: 'external', message: 'external invocation preserved with target null' })
          continue
        }
        if (inv.resolution === 'resolved' && inv.target && !importNodeIds.has(inv.target.nodeId)) {
          const targetRef = inv.target.documentId === null
            ? { documentId: docId, nodeId: inv.target.nodeId, symbolId: inv.target.symbolId }
            : inv.target
          targets.set(key, targetRef)
          continue
        }
        // unresolved/import-target: deterministic module-specifier resolution only
        const specifiers = importedNamesByDoc.get(docId)?.get(inv.name)
        const targetDocs: { docId: string; path: string }[] = []
        if (specifiers) {
          for (const spec of specifiers) {
            const candidates = new Set(moduleCandidates(graph.file.path, spec))
            for (const gd of graphDocs) {
              if (gd.docId !== docId && candidates.has(gd.path) && !targetDocs.some((x) => x.docId === gd.docId)) {
                targetDocs.push({ docId: gd.docId, path: gd.path })
              }
            }
          }
        }
        let resolvedTarget: import('./schema.js').SymbolRef | null = null
        if (targetDocs.length === 1) {
          const targetDoc = targetDocs[0]!
          const entries = (sortedByName.get(inv.name) ?? []).filter((e) => e.documentId === targetDoc.docId && e.exported)
          if (entries.length === 1) {
            const target = entries[0]!
            resolvedTarget = { documentId: target.documentId, nodeId: target.nodeId, symbolId: target.symbolId }
          } else if (entries.length > 1) {
            diagnostics.push({ documentId: docId, nodeId: inv.id, name: inv.name, resolution: 'ambiguous', message: 'ambiguous imported symbol candidates in module' })
            continue
          }
        } else if (targetDocs.length > 1) {
          diagnostics.push({ documentId: docId, nodeId: inv.id, name: inv.name, resolution: 'ambiguous', message: 'ambiguous import module resolution' })
          continue
        }
        if (resolvedTarget) {
          targets.set(key, resolvedTarget)
          relations.push({
            from: { documentId: docId, nodeId: inv.id },
            to: { documentId: resolvedTarget.documentId!, nodeId: resolvedTarget.nodeId },
            relationType: inv.invocationKind === 'construction' ? 'constructs' : 'calls',
            resolution: 'cross-file'
          })
        } else {
          diagnostics.push({ documentId: docId, nodeId: inv.id, name: inv.name, resolution: 'unresolved', message: 'unresolved invocation preserved with target null' })
        }
      }
    }
    relations.sort((a, b) => cmp(a.relationType, b.relationType) ||
      cmp(a.from.documentId ?? '', b.from.documentId ?? '') || cmp(a.from.nodeId, b.from.nodeId) ||
      cmp(a.to.documentId ?? '', b.to.documentId ?? '') || cmp(a.to.nodeId, b.to.nodeId))
    diagnostics.sort((a, b) => cmp(a.documentId, b.documentId) || cmp(a.nodeId, b.nodeId))
    const sortedDocs = new Map<string, Map<string, SymbolEntry>>()
    for (const doc of [...byDocument.keys()].sort(cmp)) {
      const map = byDocument.get(doc)!
      const sortedMap = new Map<string, SymbolEntry>()
      for (const key of [...map.keys()].sort((a, b) => cmp(map.get(a)!.nodeId, map.get(b)!.nodeId) || cmp(a, b))) {
        sortedMap.set(key, map.get(key)!)
      }
      sortedDocs.set(doc, sortedMap)
    }
    const sortedTargets = new Map<string, import('./schema.js').SymbolRef>()
    for (const key of [...targets.keys()].sort(cmp)) sortedTargets.set(key, targets.get(key)!)
    return ok({ byDocument: sortedDocs, byName: sortedByName, diagnostics, documentIdsByPath: { ...docIdMap }, targets: sortedTargets, relations })
  } catch {
    return refuse('GraphInvalid', ctx, { field: '/graphs', detail: 'symbol index failed' })
  }
}
