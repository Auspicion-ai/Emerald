import { createHash } from 'node:crypto'
import { ID_PATTERNS, limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { emitRefusal, emitInfo, type LogSink } from '../../shared/emerald/log.js'
import { ok, refuse, type ChangeOrigin, type ClockPort, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort } from '../../shared/emerald/ports.js'
import { isPlainObject, validateId } from '../../shared/emerald/validate.js'
import type { SourceFileGraph, SymbolIndex, SymbolRef } from '../../code-graph/schema.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import {
  buildReviewHighlights,
  validateReviewId,
  type ReviewHighlight,
  type ReviewStageResult,
  type ReviewTarget
} from '../../shared/emerald/review.js'
import { buildReviewCandidate, buildStageRequest, ReviewStageClient, type RefactorReviewCandidate } from './review.js'
import { emitEvent, isLogSink, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'

export interface RenameRequest {
  readonly projectId: string
  readonly documentId: string
  readonly symbolId: string
  readonly newName: string
}

export interface RangeEdit {
  readonly line: number
  readonly column: number
  readonly endColumn: number
  readonly oldText: string
  readonly newText: string
}

export interface FilePlan {
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly candidateGraphHash: string
  readonly edits: RangeEdit[]
}

export interface CascadePreview {
  readonly previewToken: string
  readonly expiresAt: string
  readonly request: RenameRequest
  readonly files: FilePlan[]
  readonly totalEdits: number
}

export interface CascadeReceipt {
  readonly previewToken: string
  readonly files: Array<{ readonly documentId: string; readonly revision: number; readonly graphHash: string }>
  readonly commitTokens: string[]
  readonly cursor: string
  readonly warnings?: Array<'post-commit-side-effect'>
}

export interface Occurrence {
  readonly documentId: string
  readonly nodeId: string
  readonly path: string
  readonly line: number
  readonly column: number
  readonly endColumn: number
  readonly oldText: string
  readonly kind: 'declaration' | 'invocation' | 'import'
}

export interface PreviewFileRecord {
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly candidateGraphHash: string
  readonly graph: SourceFileGraph
  readonly edits: RangeEdit[]
}

export interface PreviewRecord {
  readonly token: string
  readonly principalId: string
  readonly projectId: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly request: RenameRequest
  readonly files: PreviewFileRecord[]
  consumed: boolean
}

export interface RefactorContext extends CorrelationContext {
  readonly principalId: string
  readonly transport: string
  readonly origin: ChangeOrigin
  readonly reviewRequired: boolean
  readonly projectId?: string
}

export type RefactorApplyResult = CascadeReceipt | ReviewStageResult

export interface PlannerDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly clock: ClockPort
  readonly logger?: RefusalLogger
  readonly log?: RefusalLogger
  readonly randomBytes: (bytes: number) => Uint8Array
  readonly stage: ReviewStageClient
  readonly events?: EventBus
  readonly limits?: LimitOverrides
}

const SYMBOL_ID_RE = /^sym:[1-9][0-9]{0,8}$/
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/
const TOKEN_RE = /^[0-9a-f]{64}$/
const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier'
])

export function tokenHashPrefix(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12)
}

function logSink(logger: RefusalLogger | undefined): LogSink | undefined {
  if (!logger) return undefined
  if (isLogSink(logger)) return logger
  return undefined
}

function cmpGraphDoc(entries: Array<{ docId: string; path: string }>): number {
  return 0
}

function resolveModulePath(fromPath: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : ''
  const raw = `${base}/${specifier}`.split('/')
  const out: string[] = []
  for (const seg of raw) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length === 0) return undefined
      out.pop()
    } else out.push(seg)
  }
  return out.join('/')
}

export function collectOccurrences(
  index: SymbolIndex,
  graphs: readonly SourceFileGraph[],
  target: SymbolRef,
  ctx: CorrelationContext
): Outcome<Occurrence[]> {
  try {
    if (!target.documentId || typeof target.symbolId !== 'string' || !SYMBOL_ID_RE.test(target.symbolId)) {
      return refuse('InvalidArgument', ctx, { field: 'symbolId', detail: 'invalid symbol target' })
    }
    const targetDocMap = index.byDocument.get(target.documentId)
    const targetEntry = targetDocMap?.get(target.symbolId)
    if (!targetEntry) {
      return refuse('SymbolNotFound', ctx, { subject: target.symbolId, field: 'symbolId', detail: 'declaration not found' })
    }
    const oldName = targetEntry.name
    const graphDocIds = new Map<string, string>()
    if (index.documentIdsByPath) {
      for (const [p, docId] of Object.entries(index.documentIdsByPath)) graphDocIds.set(p, docId)
    }
    for (const [docId, map] of index.byDocument.entries()) {
      for (const entry of map.values()) {
        graphDocIds.set(entry.path, docId)
        break
      }
    }
    const targetGraph = graphs.find((g) => graphDocIds.get(g.file.path) === target.documentId || g.file.path === targetEntry.path)
    if (!targetGraph) return refuse('SymbolNotFound', ctx, { subject: target.symbolId, field: 'symbolId', detail: 'target graph not loaded' })
    const occurrences = new Map<string, Occurrence>()
    const unresolved: Array<{ documentId: string; line: number; column: number }> = []
    const targetDocIdByPath = new Map<string, string>(graphDocIds)
    for (const graph of graphs) {
      const docId = graphDocIds.get(graph.file.path)
      if (!docId) continue
      const decl = graph.declarations.find((d) => d.symbolId === target.symbolId && docId === target.documentId)
      if (decl) {
        const key = `${docId}:${decl.id}`
        occurrences.set(key, {
          documentId: docId,
          nodeId: decl.id,
          path: graph.file.path,
          line: decl.line,
          column: decl.column,
          endColumn: decl.endColumn,
          oldText: decl.name,
          kind: 'declaration'
        })
      }
      // Resolved / import-resolved invocations
      for (const inv of graph.invocations) {
        const key = `${docId}#${inv.id}`
        const indexTarget = index.targets?.get(key)
        const directTarget = inv.resolution === 'resolved' && inv.target
          ? { documentId: inv.target.documentId ?? docId, symbolId: inv.target.symbolId }
          : null
        const resolved = indexTarget ?? directTarget
        if (resolved && resolved.documentId === target.documentId && resolved.symbolId === target.symbolId) {
          const occKey = `${docId}:${inv.id}`
          occurrences.set(occKey, {
            documentId: docId,
            nodeId: inv.id,
            path: graph.file.path,
            line: inv.line,
            column: inv.column,
            endColumn: inv.endColumn,
            oldText: inv.name,
            kind: 'invocation'
          })
          continue
        }
        if (inv.resolution === 'external') continue
        if (inv.name === oldName && inv.resolution === 'unresolved' && !resolved) {
          unresolved.push({ documentId: docId, line: inv.line, column: inv.column })
        }
      }
      // Imported binding occurrences (module-specifier deterministic). A local alias keeps
      // its local declaration/symbol, while the imported binding name is updated.
      for (const d of graph.declarations) {
        if (d.declarationKind !== 'import' || d.moduleSpecifier === undefined) continue
        const isDirectImport = d.name === oldName
        if (!isDirectImport && !targetEntry.exported) continue
        const resolvedPath = resolveModulePath(graph.file.path, d.moduleSpecifier)
        if (!resolvedPath) continue
        const exts = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
        const candidates = new Set<string>()
        for (const ext of exts) candidates.add(resolvedPath + ext)
        for (const ext of exts) candidates.add(`${resolvedPath}/index${ext}`)
        const docForPath = [...targetDocIdByPath.entries()].find(([path]) => candidates.has(path))
        if (!docForPath || docForPath[1] !== target.documentId) continue
        if (isDirectImport && d.importedName === undefined) {
          const key = `${docId}:${d.id}`
          occurrences.set(key, {
            documentId: docId, nodeId: d.id, path: graph.file.path, line: d.line,
            column: d.column, endColumn: d.endColumn, oldText: d.name, kind: 'import'
          })
          continue
        }
        const importedName = d.importedName ?? d.name
        if (importedName !== oldName) continue
        const column = d.importedColumn ?? d.column
        const endColumn = d.importedEndColumn ?? d.endColumn
        const key = `${docId}:${d.id}:imported`
        occurrences.set(key, {
          documentId: docId, nodeId: d.id, path: graph.file.path, line: d.line,
          column, endColumn, oldText: importedName, kind: 'import'
        })
      }
    }
    if (unresolved.length > 0) {
      unresolved.sort((a, b) => compareStrings(a.documentId, b.documentId) || a.line - b.line || a.column - b.column)
      const u = unresolved[0]!
      return refuse('UnresolvedReference', ctx, {
        subject: u.documentId,
        field: 'line',
        detail: `unresolved reference at line ${u.line}`
      })
    }
    const out = [...occurrences.values()].sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line || a.column - b.column || compareStrings(a.nodeId, b.nodeId))
    void targetGraph
    void cmpGraphDoc
    return ok(out)
  } catch {
    return refuse('InternalError', ctx, { detail: 'occurrence collection failed' })
  }
}

export function applyRangeEdits(lines: readonly string[], edits: readonly RangeEdit[], ctx: CorrelationContext): Outcome<string[]> {
  if (!Array.isArray(lines)) return refuse('InvalidArgument', ctx, { field: '/lines' })
  if (!Array.isArray(edits)) return refuse('InvalidArgument', ctx, { field: '/edits' })
  if (edits.length > limitValue('MAX_CASCADE_EDITS')) {
    return refuse('CascadeLimitExceeded', ctx, { subject: 'MAX_CASCADE_EDITS', detail: 'edits exceed MAX_CASCADE_EDITS' })
  }
  const byLine = new Map<number, RangeEdit[]>()
  const out = [...lines]
  for (let i = 0; i < edits.length; i += 1) {
    const e = edits[i]!
    if (!Number.isInteger(e.line) || e.line < 1 || e.line > out.length) {
      return refuse('CascadePlanInvalid', ctx, { field: `/edits/${i}/line`, detail: 'edit line out of range' })
    }
    if (!Number.isInteger(e.column) || !Number.isInteger(e.endColumn) || e.column < 1 || e.endColumn < e.column) {
      return refuse('CascadePlanInvalid', ctx, { field: `/edits/${i}`, detail: 'invalid edit range' })
    }
    const list = byLine.get(e.line) ?? []
    list.push(e)
    byLine.set(e.line, list)
  }
  for (const [lineNumber, list] of byLine.entries()) {
    list.sort((a, b) => b.column - a.column)
    let lastStart = Number.MAX_SAFE_INTEGER
    for (const e of list) {
      if (e.endColumn > lastStart) {
        return refuse('CascadePlanInvalid', ctx, { field: `line ${lineNumber}`, detail: 'overlapping edits' })
      }
      lastStart = e.column
    }
    let text = out[lineNumber - 1]!
    for (const e of list) {
      const existing = text.slice(e.column - 1, e.endColumn - 1)
      if (existing !== e.oldText) {
        return refuse('CascadePlanInvalid', ctx, { field: `line ${lineNumber}`, detail: 'edit range does not match source text' })
      }
      text = text.slice(0, e.column - 1) + e.newText + text.slice(e.endColumn - 1)
    }
    out[lineNumber - 1] = text
  }
  return ok(out)
}

function mergeLineRanges(lines: readonly number[]): Array<{ startLine: number; endLine: number }> {
  const sorted = [...new Set(lines.filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
  const out: Array<{ startLine: number; endLine: number }> = []
  for (const line of sorted) {
    const last = out[out.length - 1]
    if (last && line <= last.endLine + 1) {
      out[out.length - 1] = { startLine: last.startLine, endLine: line }
    } else out.push({ startLine: line, endLine: line })
  }
  return out
}

export class CascadePlanner {
  private readonly deps: PlannerDeps
  private readonly sink: LogSink | undefined
  private readonly previews = new Map<string, PreviewRecord>()

  constructor(deps: PlannerDeps) {
    this.deps = deps
    this.sink = logSink(deps.logger ?? deps.log)
  }

  private limit(key: string): number {
    const override = this.deps.limits?.[key]
    if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
    return limitValue(key)
  }

  private logRefusal(operation: string, event: string, refusal: Refusal, ctx: RefactorContext | CorrelationContext, subject?: string): void {
    if (!this.sink) return
    emitRefusal(this.sink, 'refactor-cascade', event, operation, refusal, this.deps.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}),
      ...(subject !== undefined ? { subject } : {})
    })
  }

  private logInfo(operation: string, ctx: CorrelationContext, subject: string, detail: string): void {
    if (!this.sink) return
    emitInfo(this.sink, 'refactor-cascade', operation, operation, ctx, this.deps.clock, { subject, detail })
  }

  private fail<T>(operation: string, event: string, name: Parameters<typeof refuse>[0], ctx: RefactorContext | CorrelationContext, spec: { subject?: string; field?: string; detail?: string }, extraSubject?: string): Outcome<T> {
    const out = refuse(name, ctx, spec)
    this.logRefusal(operation, event, out.refusal, ctx, extraSubject ?? spec.subject)
    return out as Outcome<T>
  }

  private contextOfPreview(ctx: CorrelationContext): CorrelationContext {
    return { correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}), ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}) }
  }

  private async loadGraphs(ctx: RefactorContext): Promise<Outcome<{ graphs: SourceFileGraph[]; docIds: Record<string, string>; baseRevisions: Map<string, { revision: number; graphHash: string }> }>> {
    const project = await this.deps.store.getProject({ projectId: ctx.projectId ?? '', correlationId: ctx.correlationId })
    if (!project.ok) return project
    const files = await this.deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId })
    if (!files.ok) return files
    if (files.value.length > this.limit('MAX_PROJECT_FILES')) {
      return refuse('TooManyFiles', ctx, { subject: 'MAX_PROJECT_FILES', detail: 'project files exceed MAX_PROJECT_FILES' })
    }
    const sorted = [...files.value].sort((a, b) => compareStrings(a.path, b.path))
    const docs = await this.deps.store.getFileDocuments({ documentIds: sorted.map((f) => f.documentId), correlationId: ctx.correlationId })
    if (!docs.ok) return docs
    const graphs: SourceFileGraph[] = []
    const docIds: Record<string, string> = {}
    const baseRevisions = new Map<string, { revision: number; graphHash: string }>()
    for (let i = 0; i < docs.value.length; i += 1) {
      const doc = docs.value[i]!
      const graph = doc.graph
      if (graph.documentType !== 'source-file') return refuse('GraphInvalid', ctx, { subject: doc.documentId, field: 'documentType' })
      const validated = this.deps.graph.validateGraph({ graph, correlationId: ctx.correlationId })
      if (!validated.ok) return validated
      graphs.push(validated.value.graph)
      docIds[validated.value.graph.file.path] = doc.documentId
      baseRevisions.set(doc.documentId, { revision: doc.revision, graphHash: validated.value.graphHash })
    }
    return ok({ graphs, docIds, baseRevisions })
  }

  async preview(request: RenameRequest, ctx: RefactorContext): Promise<Outcome<CascadePreview>> {
    const op = 'refactor.preview'
    const ev = 'refactor.preview'
    try {
      if (typeof request.newName !== 'string' || !IDENT_RE.test(request.newName)) {
        return this.fail(op, ev, 'InvalidArgument', ctx, { subject: request.documentId, field: '/newName', detail: 'invalid identifier grammar' })
      }
      if (typeof request.symbolId !== 'string' || !SYMBOL_ID_RE.test(request.symbolId)) {
        return this.fail(op, ev, 'InvalidArgument', ctx, { subject: request.documentId, field: '/symbolId', detail: 'invalid symbolId' })
      }
      const loaded = await this.loadGraphs(ctx)
      if (!loaded.ok) {
        return this.fail(op, ev, loaded.refusal.name, ctx, { subject: loaded.refusal.subject, field: loaded.refusal.field, detail: loaded.refusal.detail })
      }
      const { graphs, docIds, baseRevisions } = loaded.value
      const index = this.deps.graph.buildSymbolIndex({ graphs, correlationId: ctx.correlationId, documentIds: docIds })
      if (!index.ok) return this.fail(op, ev, index.refusal.name, ctx, { subject: index.refusal.subject, field: index.refusal.field, detail: index.refusal.detail })
      const docMap = index.value.byDocument.get(request.documentId)
      if (!docMap) return this.fail(op, ev, 'DocumentNotFound', ctx, { subject: request.documentId, field: '/documentId', detail: 'document not in project' })
      const symbolEntry = docMap.get(request.symbolId)
      if (!symbolEntry) return this.fail(op, ev, 'SymbolNotFound', ctx, { subject: request.symbolId, field: '/symbolId', detail: 'symbol not found' })
      if (symbolEntry.language !== 'typescript' && symbolEntry.language !== 'javascript') {
        return this.fail(op, ev, 'UnsupportedLanguage', ctx, { subject: request.documentId, field: 'language', detail: 'no parser adapter for language' })
      }
      if (symbolEntry.name === request.newName) {
        const out = refuse('NoChanges', ctx, { subject: request.documentId, field: '/newName', detail: 'new name equals current name' })
        this.logRefusal(op, ev, out.refusal, ctx, request.documentId)
        return out
      }
      const targetRef: SymbolRef = { documentId: request.documentId, nodeId: symbolEntry.nodeId, symbolId: request.symbolId }
      const occurrences = collectOccurrences(index.value, graphs, targetRef, ctx)
      if (!occurrences.ok) return this.fail(op, ev, occurrences.refusal.name, ctx, { subject: occurrences.refusal.subject, field: occurrences.refusal.field, detail: occurrences.refusal.detail })
      const useful = occurrences.value.filter((o) => o.oldText !== request.newName)
      if (useful.length === 0) {
        const out = refuse('NoChanges', ctx, { subject: request.documentId, field: '/newName', detail: 'no occurrences change' })
        this.logRefusal(op, ev, out.refusal, ctx, request.documentId)
        return out
      }
      if (useful.length > this.limit('MAX_CASCADE_EDITS')) {
        return this.fail(op, ev, 'CascadeLimitExceeded', ctx, { subject: 'MAX_CASCADE_EDITS', detail: 'edits exceed MAX_CASCADE_EDITS' })
      }
      if (useful.length > this.limit('MAX_CASCADE_PREVIEW_ITEMS')) {
        return this.fail(op, ev, 'CascadeLimitExceeded', ctx, { subject: 'MAX_CASCADE_PREVIEW_ITEMS', detail: 'preview items exceed MAX_CASCADE_PREVIEW_ITEMS' })
      }
      const byFile = new Map<string, Occurrence[]>()
      for (const occ of useful) {
        const list = byFile.get(occ.documentId) ?? []
        list.push(occ)
        byFile.set(occ.documentId, list)
      }
      if (byFile.size > this.limit('MAX_CASCADE_FILES')) {
        return this.fail(op, ev, 'CascadeLimitExceeded', ctx, { subject: 'MAX_CASCADE_FILES', detail: 'touched files exceed MAX_CASCADE_FILES' })
      }
      const graphByDoc = new Map<string, { graph: SourceFileGraph; path: string }>()
      for (const g of graphs) {
        const dId = docIds[g.file.path]
        if (dId) graphByDoc.set(dId, { graph: g, path: g.file.path })
      }
      const files: PreviewFileRecord[] = []
      const candidateGraphs: SourceFileGraph[] = []
      for (const [documentId, occs] of [...byFile.entries()].sort((a, b) => {
        const ga = graphByDoc.get(a[0])!.path
        const gb = graphByDoc.get(b[0])!.path
        return compareStrings(ga, gb)
      })) {
        const entry = graphByDoc.get(documentId)
        if (!entry) return this.fail(op, ev, 'DocumentNotFound', ctx, { subject: documentId })
        const base = baseRevisions.get(documentId)!
        const lines = [...entry.graph.lines].sort((a, b) => a.line - b.line).map((l) => l.text)
        const edits: RangeEdit[] = occs.map((o) => ({
          line: o.line,
          column: o.column,
          endColumn: o.endColumn,
          oldText: o.oldText,
          newText: request.newName
        }))
        const applied = applyRangeEdits(lines, edits, ctx)
        if (!applied.ok) return this.fail(op, ev, applied.refusal.name, ctx, { subject: documentId, field: applied.refusal.field, detail: applied.refusal.detail })
        const candidateLines = applied.value
        if (candidateLines.length > this.limit('MAX_SOURCE_FILE_LINES')) {
          return this.fail(op, ev, 'OversizeInput', ctx, { subject: documentId, field: 'lines', detail: 'MAX_SOURCE_FILE_LINES exceeded' })
        }
        const eol = entry.graph.file.originalEol === 'crlf' ? '\r\n' : '\n'
        const text = candidateLines.join(eol) + (entry.graph.file.finalNewline ? eol : '')
        if (Buffer.byteLength(text, 'utf8') > this.limit('MAX_SOURCE_FILE_BYTES')) {
          return this.fail(op, ev, 'FileTooLarge', ctx, { subject: documentId, field: 'bytes', detail: 'MAX_SOURCE_FILE_BYTES exceeded' })
        }
        const parsed = await this.deps.graph.parseFile({
          path: entry.path,
          language: entry.graph.file.language,
          text,
          previousGraph: entry.graph,
          correlationId: ctx.correlationId
        }, { clock: this.deps.clock })
        if (!parsed.ok) return this.fail(op, ev, parsed.refusal.name, ctx, { subject: documentId, field: parsed.refusal.field, detail: parsed.refusal.detail })
        let candidateGraph = parsed.value
        if (documentId === request.documentId) {
          const renamedDecl = candidateGraph.declarations.find((d) => d.name === request.newName && !candidateGraph.declarations.some((x) => x !== d && x.symbolId === request.symbolId))
          if (renamedDecl && renamedDecl.symbolId !== request.symbolId) {
            const newSym = renamedDecl.symbolId
            const oldSym = request.symbolId
            candidateGraph = {
              ...candidateGraph,
              declarations: candidateGraph.declarations.map((d) => d.id === renamedDecl.id ? { ...d, symbolId: oldSym } : d),
              invocations: candidateGraph.invocations.map((inv) => inv.target && inv.target.nodeId === renamedDecl.id ? { ...inv, target: { ...inv.target, symbolId: oldSym } } : (inv.target && inv.target.symbolId === newSym ? { ...inv, target: { ...inv.target, symbolId: oldSym } } : inv))
            }
          }
        }
        const validated = this.deps.graph.validateGraph({ graph: candidateGraph, correlationId: ctx.correlationId })
        if (!validated.ok) return this.fail(op, ev, validated.refusal.name, ctx, { subject: documentId, field: validated.refusal.field, detail: validated.refusal.detail })
        const compiled = this.deps.graph.compileExport({ graph: validated.value.graph, correlationId: ctx.correlationId })
        if (!compiled.ok) return this.fail(op, ev, compiled.refusal.name, ctx, { subject: documentId, field: compiled.refusal.field, detail: compiled.refusal.detail })
        files.push({
          path: entry.path,
          documentId,
          baseRevision: base.revision,
          graphHash: base.graphHash,
          candidateGraphHash: validated.value.graphHash,
          graph: validated.value.graph,
          edits
        })
        candidateGraphs.push(validated.value.graph)
      }
      // Rebuild index over candidate + untouched graphs and check only newly introduced problems.
      const baselineDiagKeys = new Set((index.value.diagnostics ?? []).map((d) => `${d.documentId}#${d.nodeId}:${d.resolution}`))
      const allCandidateGraphs = graphs.map((g) => {
        const dId = docIds[g.file.path]
        const replacement = dId ? files.find((f) => f.documentId === dId) : undefined
        return replacement ? replacement.graph : g
      })
      const candidateIndex = this.deps.graph.buildSymbolIndex({ graphs: allCandidateGraphs, correlationId: ctx.correlationId, documentIds: docIds })
      if (!candidateIndex.ok) {
        return this.fail(op, ev, candidateIndex.refusal.name === 'AmbiguousSymbol' ? 'CascadePlanInvalid' : candidateIndex.refusal.name, ctx, {
          subject: candidateIndex.refusal.subject,
          field: candidateIndex.refusal.field,
          detail: candidateIndex.refusal.detail ?? 'candidate index invalid'
        })
      }
      for (const diag of candidateIndex.value.diagnostics ?? []) {
        if (diag.resolution === 'unresolved' || diag.resolution === 'ambiguous') {
          const key = `${diag.documentId}#${diag.nodeId}:${diag.resolution}`
          if (baselineDiagKeys.has(key)) continue
          return this.fail(op, ev, 'CascadePlanInvalid', ctx, { subject: diag.documentId, field: 'line', detail: 'candidate introduces unresolved or ambiguous reference' })
        }
      }
      for (const file of files) {
        const docSymbols = candidateIndex.value.byDocument.get(file.documentId)
        if (!docSymbols) return this.fail(op, ev, 'CascadePlanInvalid', ctx, { subject: file.documentId, detail: 'candidate index missing file' })
        const hasDeclaration = [...docSymbols.values()].some((entry) => entry.name === request.newName)
        if (file.documentId === request.documentId && !hasDeclaration) {
          return this.fail(op, ev, 'CascadePlanInvalid', ctx, { subject: file.documentId, detail: 'candidate renamed declaration not indexed' })
        }
        if (!hasDeclaration && !file.graph.lines.some((line) => line.text.includes(request.newName))) {
          return this.fail(op, ev, 'CascadePlanInvalid', ctx, { subject: file.documentId, detail: 'candidate rename not present in file' })
        }
      }
      try {
        const payload = canonicalJsonString({ request, files })
        if (Buffer.byteLength(payload, 'utf8') > this.limit('MAX_GRAPH_PAYLOAD_BYTES')) {
          return this.fail(op, ev, 'OversizeInput', ctx, { subject: 'MAX_GRAPH_PAYLOAD_BYTES', detail: 'plan payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
        }
      } catch {
        return this.fail(op, ev, 'InvalidArgument', ctx, { detail: 'plan not canonical JSON' })
      }
      const now = this.deps.clock.now()
      const issuedAtMs = Date.parse(now)
      if (!Number.isFinite(issuedAtMs)) return this.fail(op, ev, 'InternalError', ctx, { detail: 'clock unavailable' })
      const expiresAt = new Date(issuedAtMs + this.limit('MAX_COMMIT_PLAN_AGE_MS')).toISOString()
      // Evict expired, then oldest, to keep active previews bounded.
      const maxActive = this.limit('MAX_ACTIVE_PREVIEWS')
      const nowMs = Date.parse(now)
      for (const [token, rec] of this.previews) {
        if (Date.parse(rec.expiresAt) <= nowMs) this.previews.delete(token)
      }
      if (this.previews.size >= maxActive) {
        const oldest = [...this.previews.entries()].sort((a, b) => compareStrings(a[1].issuedAt, b[1].issuedAt) || compareStrings(a[0], b[0]))[0]
        if (oldest) this.previews.delete(oldest[0])
      }
      if (this.previews.size >= maxActive) {
        return this.fail(op, ev, 'RateLimited', ctx, { subject: 'preview-store', detail: 'preview store full' })
      }
      const raw = this.deps.randomBytes(32)
      if (!(raw instanceof Uint8Array) || raw.byteLength !== 32) {
        return this.fail(op, ev, 'InternalError', ctx, { detail: 'entropy seam failed' })
      }
      const token = Buffer.from(raw).toString('hex')
      if (!TOKEN_RE.test(token)) return this.fail(op, ev, 'InternalError', ctx, { detail: 'preview token malformed' })
      const record: PreviewRecord = {
        token,
        principalId: ctx.principalId,
        projectId: request.projectId,
        issuedAt: now,
        expiresAt,
        request: { ...request },
        files,
        consumed: false
      }
      this.previews.set(token, record)
      const planFiles: FilePlan[] = files.map((f) => ({
        path: f.path,
        documentId: f.documentId,
        baseRevision: f.baseRevision,
        graphHash: f.graphHash,
        candidateGraphHash: f.candidateGraphHash,
        edits: f.edits.map((e) => ({ ...e }))
      }))
      this.logInfo(op, ctx, request.documentId, `files=${planFiles.length} edits=${useful.length}`)
      return ok({ previewToken: token, expiresAt, request: { ...request }, files: planFiles, totalEdits: useful.length })
    } catch {
      return this.fail(op, ev, 'InternalError', ctx, { detail: 'preview failed' })
    }
  }

  activePreviews(): number { return this.previews.size }
  withdraw(): void { this.previews.clear(); this.deps.stage.withdraw() }

  async apply(previewToken: string, ctx: RefactorContext): Promise<Outcome<RefactorApplyResult>> {
    const op = 'refactor.apply'
    const stageEvent = ctx.reviewRequired ? 'refactor.apply.stage' : 'refactor.apply'
    const ctxBasic = this.contextOfPreview(ctx)
    try {
      if (typeof previewToken !== 'string' || !TOKEN_RE.test(previewToken)) {
        return this.fail(op, stageEvent, 'InvalidArgument', ctxBasic, { field: '/previewToken', detail: 'invalid preview token shape' })
      }
      const hashSubject = tokenHashPrefix(previewToken)
      const record = this.previews.get(previewToken)
      if (!record || record.consumed) {
        return this.fail(op, stageEvent, 'CascadePreviewRequired', ctxBasic, { subject: hashSubject, field: '/previewToken', detail: 'preview required or already consumed' })
      }
      const nowMs = Date.parse(this.deps.clock.now())
      if (!Number.isFinite(nowMs) || nowMs >= Date.parse(record.expiresAt)) {
        this.previews.delete(previewToken)
        return this.fail(op, stageEvent, 'CascadePlanStale', ctxBasic, { subject: record.files[0]?.documentId ?? hashSubject, field: '/previewToken', detail: 'preview expired' })
      }
      if (ctx.principalId !== record.principalId) {
        return this.fail(op, stageEvent, 'NotAuthorized', ctxBasic, { subject: hashSubject, field: '/previewToken', detail: 'preview issuer mismatch' })
      }
      // Consume immediately after issuer verification so concurrent replay and thrown failures cannot reuse it.
      const consume = (): void => {
        this.previews.delete(previewToken)
        record.consumed = true
      }
      consume()
      for (const file of record.files) {
        const current = await this.deps.store.getFileDocument({ documentId: file.documentId, correlationId: ctx.correlationId })
        if (!current.ok) {
          consume()
          if (current.refusal.name === 'DocumentNotFound') {
            return this.fail(op, stageEvent, 'FileNotFound', ctxBasic, { subject: file.documentId, detail: 'file not found' }, file.documentId)
          }
          if (current.refusal.name === 'Unauthenticated') return this.fail(op, stageEvent, 'Unauthenticated', ctxBasic, { subject: file.documentId, field: current.refusal.field, detail: current.refusal.detail }, file.documentId)
          return this.fail(op, stageEvent, current.refusal.name, ctxBasic, { subject: file.documentId, field: current.refusal.field, detail: current.refusal.detail }, file.documentId)
        }
        const validated = this.deps.graph.validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
        if (!validated.ok) {
          consume()
          return this.fail(op, stageEvent, validated.refusal.name, ctxBasic, { subject: file.documentId, detail: validated.refusal.detail }, file.documentId)
        }
        if (current.value.revision !== file.baseRevision || validated.value.graphHash !== file.graphHash) {
          consume()
          return this.fail(op, stageEvent, 'CascadePlanStale', ctxBasic, { subject: file.documentId, field: 'baseRevision', detail: 'preview base revision or graph hash changed' }, file.documentId)
        }
      }
      // Revalidate candidate graphs/hashes.
      for (const file of record.files) {
        const validated = this.deps.graph.validateGraph({ graph: file.graph, correlationId: ctx.correlationId })
        if (!validated.ok || validated.value.graphHash !== file.candidateGraphHash) {
          consume()
          return this.fail(op, stageEvent, 'CascadePlanInvalid', ctxBasic, { subject: file.documentId, detail: 'candidate graph hash invalid' }, file.documentId)
        }
      }
      if (ctx.reviewRequired) {
        const built = buildReviewCandidate(record.files, record.request, ctxBasic, this.deps.limits)
        if (!built.ok) {
          consume()
          return this.fail(op, stageEvent, built.refusal.name, ctxBasic, { subject: hashSubject, detail: built.refusal.detail }, hashSubject)
        }
        const candidatePayload = built.value.candidate
        try {
          if (Buffer.byteLength(canonicalJsonString(candidatePayload), 'utf8') > this.limit('MAX_GRAPH_PAYLOAD_BYTES')) {
            consume()
            return this.fail(op, stageEvent, 'OversizeInput', ctxBasic, { subject: 'MAX_GRAPH_PAYLOAD_BYTES', detail: 'candidate payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
          }
        } catch {
          consume()
          return this.fail(op, stageEvent, 'InvalidArgument', ctxBasic, { subject: hashSubject, detail: 'candidate not canonical JSON' })
        }
        const request = buildStageRequest(candidatePayload, built.value.targets, { ...ctx, correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) }, this.deps.clock, this.deps.limits)
        if (!request.ok) {
          consume()
          return this.fail(op, stageEvent, request.refusal.name, ctxBasic, { subject: hashSubject, detail: request.refusal.detail })
        }
        // Consume atomically before publishing so concurrent replay is refused.
        consume()
        const reply = await this.deps.stage.request(request.value, ctxBasic)
        if (!reply.ok) {
          return this.fail(op, stageEvent, reply.refusal.name, ctxBasic, { subject: reply.refusal.subject ?? hashSubject, field: reply.refusal.field, detail: reply.refusal.detail }, reply.refusal.subject ?? hashSubject)
        }
        const staged = reply.value
        const targets = built.value.targets
        const highlightsResult = buildReviewHighlights(targets, ctxBasic)
        const highlights: ReviewHighlight[] = highlightsResult.ok ? highlightsResult.value : targets.map((t) => ({ documentId: t.documentId, ...(t.path !== undefined ? { path: t.path } : {}), ranges: t.highlightRanges.map((r) => ({ ...r })) }))
        if (this.sink) emitInfo(this.sink, 'refactor-cascade', 'refactor.apply.stage', 'refactor.apply', ctxBasic, this.deps.clock, { subject: staged.reviewId, detail: `files=${record.files.length}` })
        return ok({
          status: 'review-required',
          reviewId: staged.reviewId,
          highlights,
          targets: targets.map((t) => ({ ...t }))
        })
      }
      // Direct atomic commit in deterministic path order.
      const sortedFiles = [...record.files].sort((a, b) => compareStrings(a.path, b.path))
      const batch = await this.deps.store.commitBatch({
        correlationId: ctx.correlationId,
        operations: sortedFiles.map((f) => ({
          documentId: f.documentId,
          baseRevision: f.baseRevision,
          graph: f.graph,
          title: f.path,
          tags: []
        }))
      })
      consume()
      if (!batch.ok) {
        if (batch.refusal.name === 'ConflictError') {
          return this.fail(op, stageEvent, 'CascadePlanStale', ctxBasic, { subject: batch.refusal.subject ?? sortedFiles[0]?.documentId ?? hashSubject, field: batch.refusal.field ?? '/batch', detail: 'direct commit conflict' })
        }
        if (batch.refusal.name === 'Unauthenticated') return this.fail(op, stageEvent, 'Unauthenticated', ctxBasic, { subject: batch.refusal.subject ?? sortedFiles[0]?.documentId, field: batch.refusal.field, detail: batch.refusal.detail })
        return this.fail(op, stageEvent, batch.refusal.name, ctxBasic, { subject: sortedFiles[0]?.documentId, field: batch.refusal.field, detail: batch.refusal.detail })
      }
      const results = batch.value.results.map((r) => ({ documentId: r.documentId, revision: r.revision, graphHash: r.graphHash }))
      const warnings = (batch.value.warnings ?? []).filter((w): w is 'post-commit-side-effect' => w === 'post-commit-side-effect')
      emitEvent(this.deps.events, 'emerald.refactor.applied', {
        files: results.map((r) => ({ documentId: r.documentId, revision: r.revision }))
      }, { quiet: true })
      this.logInfo(op, ctxBasic, sortedFiles[0]?.documentId ?? hashSubject, `files=${results.length} edits=${record.files.reduce((n, f) => n + f.edits.length, 0)}`)
      const receipt: CascadeReceipt = {
        previewToken,
        files: results,
        commitTokens: [...batch.value.commitTokens],
        cursor: batch.value.cursor,
        ...(warnings.length > 0 ? { warnings } : {})
      }
      return ok(receipt)
    } catch {
      return this.fail(op, stageEvent, 'InternalError', ctxBasic, { detail: 'apply failed' })
    }
  }
}

void ID_PATTERNS
void validateId
void isPlainObject
void validateReviewId
void RESERVED_ARG_KEYS
void mergeLineRanges
void canonicalJsonString
