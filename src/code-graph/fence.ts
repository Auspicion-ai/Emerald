import { createHash } from 'node:crypto'
import { canonicalJsonString } from '../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import type {
  FencedProjectionDeclarationHeader,
  FencedProjectionFragment,
  FencedProjectionLine,
  FencedProjectionToken,
  FencedProjectionView
} from '../shared/emerald/ports.js'
import type { SourceFileGraph } from './schema.js'
import { validateGraph } from './validate.js'

export interface FenceLineRange { startLine: number; endLine: number }
export interface FenceDeclarationSelector { nodeId?: string; symbolId?: string; name?: string; declarationId?: string; scopeBlockId?: string }
export interface FenceReadScope {
  kind: 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
  ranges?: readonly FenceLineRange[]
  declarations?: readonly FenceDeclarationSelector[]
}
export interface FencedSignatureFragment { lineId: string; line: number; startColumn: number; endColumn: number; text: string }
export interface ResolvedSignatureSpan {
  declarationId: string
  symbolId: string
  scopeBlockId: string
  name: string
  declarationKind: string
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  shape: 'one-line-prefix' | 'one-line-full' | 'multirow'
  fragments: readonly FencedSignatureFragment[]
}
export interface ResolveSignaturesInput { graph: SourceFileGraph; selectors: readonly FenceDeclarationSelector[]; correlationId: string }
export interface ProjectFencedReadInput {
  graph: SourceFileGraph
  scope: FenceReadScope
  policyDigest: string
  fenceDigest?: string
  documentId?: string
  revision?: number
  correlationId: string
}
export interface FenceSectionAnchor { nodeId: string; textSha256: string }
export interface FenceSection { start: FenceSectionAnchor; end: FenceSectionAnchor }
export interface SectionEditTraceEntry {
  operationId: string
  sequence: number
  sectionIndex: number
  baseGraphHash: string
  resultGraphHash: string
  beforeAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }
  afterAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }
  lineDelta: number
}
export interface ValidateFencedSectionEditInput {
  baseGraph: SourceFileGraph
  baseRevision?: number
  expectedBaseGraphHash?: string
  expectedBaseRevision?: number
  candidateGraph: SourceFileGraph
  sections: readonly FenceSection[]
  editTrace?: readonly SectionEditTraceEntry[]
  allowEolChange?: boolean
  allowFinalNewlineChange?: boolean
  correlationId: string
}
export interface ValidatedFencedSectionEdit {
  baseGraphHash: string
  candidateGraphHash: string
  sections: readonly { index: number; startNodeId: string; endNodeId: string; startLine: number; endLine: number }[]
  changedLines: { removed: readonly string[]; inserted: readonly string[]; replaced: readonly string[] }
  editTraceDigest: string
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function graphHashOf(graph: SourceFileGraph): string {
  return sha256(canonicalJsonString(graph))
}

function signatureFragments(graph: SourceFileGraph, declLine: number, declName: string, declarationKind: string): ResolvedSignatureSpan['fragments'] | undefined {
  if (declLine < 1 || declLine > graph.lines.length) return undefined
  const first = graph.lines[declLine - 1]!
  const text = first.text
  // Find body opener on the declaration line or subsequent lines.
  const openerIdx = (line: string): number => {
    const arrow = line.indexOf('=>')
    const brace = line.indexOf('{')
    const semi = line.indexOf(';')
    const candidates = [arrow, brace, semi].filter((n) => n >= 0)
    return candidates.length > 0 ? Math.min(...candidates) : -1
  }
  let openIdx = openerIdx(text)
  if (openIdx >= 0) {
    const endCol = Math.max(1, openIdx + 1)
    const prefix = text.slice(0, endCol)
    return [{ lineId: first.id, line: first.line, startColumn: 1, endColumn: endCol, text: prefix }]
  }
  // Multiline signature: include lines until one with opener or semicolon.
  const fragments: FencedSignatureFragment[] = []
  for (let lineNo = declLine; lineNo <= Math.min(graph.lines.length, declLine + 8); lineNo += 1) {
    const line = graph.lines[lineNo - 1]!
    const idx = openerIdx(line.text)
    if (idx >= 0) {
      const endCol = Math.max(1, idx + 1)
      fragments.push({ lineId: line.id, line: line.line, startColumn: 1, endColumn: endCol, text: line.text.slice(0, endCol) })
      return fragments
    }
    fragments.push({ lineId: line.id, line: line.line, startColumn: 1, endColumn: line.text.length, text: line.text })
  }
  void declName; void declarationKind
  return undefined
}

export function resolveDeclarationSignatures(input: ResolveSignaturesInput): Outcome<readonly ResolvedSignatureSpan[]> {
  const ctx: CorrelationContext = { correlationId: input.correlationId }
  if (!input || !Array.isArray(input.selectors) || input.selectors.length === 0) return refuse('InvalidArgument', ctx, { field: '/selectors' })
  const gv = validateGraph({ graph: input.graph, correlationId: input.correlationId })
  if (!gv.ok) return gv as Outcome<never>
  const graph = gv.value.graph
  const out: ResolvedSignatureSpan[] = []
  for (let i = 0; i < input.selectors.length; i += 1) {
    const sel = input.selectors[i]!
    const matches = graph.declarations.filter((d) => {
      if (sel.nodeId !== undefined && d.id !== sel.nodeId) return false
      if (sel.declarationId !== undefined && d.id !== sel.declarationId) return false
      if (sel.symbolId !== undefined && d.symbolId !== sel.symbolId) return false
      if (sel.name !== undefined && d.name !== sel.name) return false
      if (sel.scopeBlockId !== undefined && d.scopeBlockId !== sel.scopeBlockId) return false
      return sel.nodeId !== undefined || sel.declarationId !== undefined || sel.symbolId !== undefined || sel.name !== undefined
    })
    if (matches.length === 0) return refuse('SymbolNotFound', ctx, { field: `/selectors/${i}` })
    if (matches.length > 1) return refuse('AmbiguousSymbol', ctx, { field: `/selectors/${i}` })
    const d = matches[0]!
    const fragments = signatureFragments(graph, d.line, d.name, d.declarationKind)
    if (!fragments || fragments.length === 0) return refuse('OperationUnsupported', ctx, { field: `/selectors/${i}` })
    const last = fragments[fragments.length - 1]!
    out.push({
      declarationId: d.id,
      symbolId: d.symbolId,
      scopeBlockId: d.scopeBlockId,
      name: d.name,
      declarationKind: d.declarationKind,
      startLine: d.line,
      startColumn: 1,
      endLine: last.line,
      endColumn: last.endColumn,
      shape: fragments.length === 1 && last.endColumn < graph.lines[last.line - 1]!.text.length ? 'one-line-prefix' : fragments.length === 1 ? 'one-line-full' : 'multirow',
      fragments: fragments.map((f) => ({ ...f }))
    })
  }
  return ok(out)
}

export function projectFencedRead(input: ProjectFencedReadInput): Outcome<FencedProjectionView> {
  const ctx: CorrelationContext = { correlationId: input.correlationId }
  if (!input || typeof input !== 'object') return refuse('InvalidArgument', ctx, { field: '/' })
  if (typeof input.policyDigest !== 'string' || !/^[a-f0-9]{64}$/.test(input.policyDigest)) return refuse('InvalidArgument', ctx, { field: '/policyDigest' })
  const scope = input.scope
  if (!scope || !['whole', 'line-ranges', 'declaration-signature', 'deny'].includes(scope.kind)) return refuse('InvalidArgument', ctx, { field: '/scope/kind' })
  const gv = validateGraph({ graph: input.graph, correlationId: input.correlationId })
  if (!gv.ok) return gv as Outcome<never>
  const graph = gv.value.graph
  if (scope.kind === 'deny') return refuse('AgentFenceDenied', ctx, { field: '/scope', detail: 'fenced read denied' })
  const fragments: FencedProjectionFragment[] = []
  const lines: FencedProjectionLine[] = []
  const declarations: FencedProjectionDeclarationHeader[] = []
  if (scope.kind === 'whole') {
    for (const line of graph.lines) {
      fragments.push({ fragmentId: `f:${line.id}`, lineId: line.id, line: line.line, startColumn: 1, endColumn: line.text.length, text: line.text, kind: 'line' })
      lines.push({ lineId: line.id, line: line.line, text: line.text })
    }
    for (const d of graph.declarations) declarations.push({ declarationId: d.id, symbolId: d.symbolId, name: d.name, declarationKind: d.declarationKind, startLine: d.line, startColumn: d.column, endLine: d.line, endColumn: d.endColumn, shape: 'one-line-full' })
  } else if (scope.kind === 'line-ranges') {
    if (!Array.isArray(scope.ranges) || scope.ranges.length === 0) return refuse('InvalidArgument', ctx, { field: '/scope/ranges' })
    const allowed = (line: number): boolean => scope.ranges!.some((r) => line >= r.startLine && line <= r.endLine)
    for (const line of graph.lines) {
      if (!allowed(line.line)) continue
      fragments.push({ fragmentId: `f:${line.id}`, lineId: line.id, line: line.line, startColumn: 1, endColumn: line.text.length, text: line.text, kind: 'line' })
      lines.push({ lineId: line.id, line: line.line, text: line.text })
    }
    for (const d of graph.declarations) if (allowed(d.line)) declarations.push({ declarationId: d.id, symbolId: d.symbolId, name: d.name, declarationKind: d.declarationKind, startLine: d.line, startColumn: d.column, endLine: d.line, endColumn: d.endColumn, shape: 'one-line-full' })
  } else {
    if (!Array.isArray(scope.declarations) || scope.declarations.length === 0) return refuse('InvalidArgument', ctx, { field: '/scope/declarations' })
    const sigs = resolveDeclarationSignatures({ graph, selectors: scope.declarations, correlationId: input.correlationId })
    if (!sigs.ok) return sigs as Outcome<never>
    const coveredLines = new Set<number>()
    for (const span of sigs.value) {
      declarations.push({ declarationId: span.declarationId, symbolId: span.symbolId, name: span.name, declarationKind: span.declarationKind, startLine: span.startLine, startColumn: span.startColumn, endLine: span.endLine, endColumn: span.endColumn, shape: span.shape })
      for (const f of span.fragments) {
        fragments.push({ fragmentId: `sig:${span.declarationId}:${f.line}`, lineId: f.lineId, line: f.line, startColumn: f.startColumn, endColumn: f.endColumn, text: f.text, kind: f.endColumn < graph.lines[f.line - 1]!.text.length ? 'signature-prefix' : 'signature' })
        if (f.startColumn === 1 && f.endColumn === graph.lines[f.line - 1]!.text.length) coveredLines.add(f.line)
      }
    }
    for (const line of graph.lines) if (coveredLines.has(line.line)) lines.push({ lineId: line.id, line: line.line, text: line.text })
  }
  const tokens: FencedProjectionToken[] = []
  const unsigned = {
    projection: 'fenced-graph-projection' as const,
    nonAuthoritative: true as const,
    sourceSchema: 'emerald-code-graph/1' as const,
    ...(input.documentId !== undefined ? { documentId: input.documentId } : {}),
    ...(input.revision !== undefined ? { revision: input.revision } : {}),
    file: { path: graph.file.path, language: graph.file.language },
    mode: scope.kind,
    lines,
    fragments,
    tokens,
    declarations,
    policyDigest: input.policyDigest,
    ...(input.fenceDigest !== undefined ? { fenceDigest: input.fenceDigest } : {})
  }
  const projectionHash = sha256(canonicalJsonString(unsigned))
  return ok({ ...unsigned, projectionHash })
}

export function validateFencedSectionEdit(input: ValidateFencedSectionEditInput): Outcome<ValidatedFencedSectionEdit> {
  const ctx: CorrelationContext = { correlationId: input.correlationId }
  if (!input || !input.baseGraph || !input.candidateGraph) return refuse('InvalidArgument', ctx, { field: '/' })
  const bv = validateGraph({ graph: input.baseGraph, correlationId: input.correlationId })
  if (!bv.ok) return bv as Outcome<never>
  const cv = validateGraph({ graph: input.candidateGraph, correlationId: input.correlationId })
  if (!cv.ok) return cv as Outcome<never>
  const base = bv.value.graph, candidate = cv.value.graph
  const baseHash = bv.value.graphHash, candidateHash = cv.value.graphHash
  if (input.expectedBaseGraphHash !== undefined && input.expectedBaseGraphHash !== baseHash) return refuse('ConflictError', ctx, { field: '/expectedBaseGraphHash', detail: 'base graph hash mismatch' })
  if (input.expectedBaseRevision !== undefined && input.baseRevision !== input.expectedBaseRevision) return refuse('ConflictError', ctx, { field: '/expectedBaseRevision', detail: 'base revision mismatch' })
  if (base.file.path !== candidate.file.path || base.file.language !== candidate.file.language) return refuse('AgentFenceDenied', ctx, { field: '/candidateGraph/file', detail: 'section fence cannot change file identity' })
  if (base.file.finalNewline !== candidate.file.finalNewline && input.allowFinalNewlineChange !== true) return refuse('AgentFenceDenied', ctx, { field: '/candidateGraph/file/finalNewline', detail: 'final newline change requires whole-file grant' })
  if (base.file.originalEol !== candidate.file.originalEol && input.allowEolChange !== true) return refuse('AgentFenceDenied', ctx, { field: '/candidateGraph/file/originalEol', detail: 'EOL change requires whole-file grant' })
  if (!Array.isArray(input.sections) || input.sections.length === 0) return refuse('InvalidArgument', ctx, { field: '/sections' })
  const baseLineById = new Map(base.lines.map((l) => [l.id, l]))
  const candidateLineById = new Map(candidate.lines.map((l) => [l.id, l]))
  const sorted: Array<{ index: number; startLine: number; endLine: number; startNodeId: string; endNodeId: string; candStart: number; candEnd: number }> = []
  for (let i = 0; i < input.sections.length; i += 1) {
    const s = input.sections[i]!
    const bs = baseLineById.get(s.start.nodeId), be = baseLineById.get(s.end.nodeId)
    if (!bs || !be) return refuse('AgentFenceDenied', ctx, { field: `/sections/${i}`, detail: 'anchor missing' })
    if (sha256(bs.text) !== s.start.textSha256 || sha256(be.text) !== s.end.textSha256) return refuse('ConflictError', ctx, { field: `/sections/${i}`, detail: 'anchor content changed' })
    if (bs.line >= be.line) return refuse('AgentFenceDenied', ctx, { field: `/sections/${i}`, detail: 'anchors out of order' })
    const cs = candidateLineById.get(s.start.nodeId), ce = candidateLineById.get(s.end.nodeId)
    if (!cs || !ce) return refuse('AgentFenceDenied', ctx, { field: `/sections/${i}`, detail: 'anchor node missing or replaced' })
    if (cs.text !== bs.text || ce.text !== be.text) return refuse('ConflictError', ctx, { field: `/sections/${i}`, detail: 'anchor text changed' })
    if (cs.line >= ce.line) return refuse('AgentFenceDenied', ctx, { field: `/sections/${i}`, detail: 'anchor order changed' })
    sorted.push({ index: i, startNodeId: s.start.nodeId, endNodeId: s.end.nodeId, startLine: bs.line, endLine: be.line, candStart: cs.line, candEnd: ce.line })
  }
  sorted.sort((a, b) => a.startLine - b.startLine)
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i - 1]!.endLine >= sorted[i]!.startLine) return refuse('AgentFenceDenied', ctx, { field: '/sections', detail: 'sections overlap' })
  }
  // Exterior prefix/suffix and anchor lines must be text-identical.
  const first = sorted[0]!
  const last = sorted[sorted.length - 1]!
  const basePrefix = base.lines.slice(0, first.startLine - 1).map((l) => l.text)
  const candPrefix = candidate.lines.slice(0, first.candStart - 1).map((l) => l.text)
  if (basePrefix.length !== candPrefix.length || basePrefix.some((t, i) => t !== candPrefix[i])) return refuse('AgentFenceDenied', ctx, { field: '/candidateGraph', detail: 'lines outside section changed' })
  const baseSuffix = base.lines.slice(last.endLine).map((l) => l.text)
  const candSuffix = candidate.lines.slice(last.candEnd).map((l) => l.text)
  if (baseSuffix.length !== candSuffix.length || baseSuffix.some((t, i) => t !== candSuffix[i])) return refuse('AgentFenceDenied', ctx, { field: '/candidateGraph', detail: 'lines outside section changed' })
  const removed: string[] = [], inserted: string[] = [], replaced: string[] = []
  for (const sec of sorted) {
    const baseInner = base.lines.slice(sec.startLine, sec.endLine - 1).map((l) => l.text)
    const candInner = candidate.lines.slice(sec.candStart, sec.candEnd - 1).map((l) => l.text)
    if (baseInner.length === 0 && candInner.length === 0) continue
    const bSet = new Map<string, number>()
    for (const t of baseInner) bSet.set(t, (bSet.get(t) ?? 0) + 1)
    for (const t of candInner) {
      const n = bSet.get(t) ?? 0
      if (n > 0) bSet.set(t, n - 1)
      else inserted.push(t)
    }
    for (const t of baseInner) {
      const n = bSet.get(t) ?? 0
      if (n > 0) { removed.push(t); bSet.set(t, n - 1) } else replaced.push(t)
    }
  }
  // Optional edit trace hash-chain validation.
  let traceDigest = sha256('no-edit-trace')
  if (input.editTrace !== undefined) {
    if (!Array.isArray(input.editTrace) || input.editTrace.length === 0) return refuse('InvalidArgument', ctx, { field: '/editTrace' })
    let prevHash = baseHash
    let prevSeq = 0
    for (let i = 0; i < input.editTrace.length; i += 1) {
      const e = input.editTrace[i]!
      if (e.sequence !== prevSeq + 1 || e.baseGraphHash !== prevHash) return refuse('ConflictError', ctx, { field: `/editTrace/${i}`, detail: 'edit trace discontinuity' })
      if (e.beforeAnchors.start.nodeId !== e.afterAnchors.start.nodeId || e.beforeAnchors.end.nodeId !== e.afterAnchors.end.nodeId) return refuse('AgentFenceDenied', ctx, { field: `/editTrace/${i}`, detail: 'anchor retargeted' })
      prevHash = e.resultGraphHash; prevSeq = e.sequence
    }
    if (prevHash !== candidateHash) return refuse('ConflictError', ctx, { field: '/editTrace', detail: 'edit trace hash mismatch' })
    traceDigest = sha256(canonicalJsonString(input.editTrace))
  }
  return ok({
    baseGraphHash: baseHash,
    candidateGraphHash: candidateHash,
    sections: sorted.map((s) => ({ index: s.index, startNodeId: s.startNodeId, endNodeId: s.endNodeId, startLine: s.startLine, endLine: s.endLine })),
    changedLines: { removed, inserted, replaced },
    editTraceDigest: traceDigest
  })
}

export function lineNodeTexts(graph: SourceFileGraph): readonly { id: string; text: string; line: number }[] {
  return graph.lines.map((l) => ({ id: l.id, text: l.text, line: l.line }))
}

export function graphHash(graph: SourceFileGraph): string { return graphHashOf(graph) }
