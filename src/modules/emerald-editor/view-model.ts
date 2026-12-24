import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { SourceFileGraph } from '../../code-graph/schema.js'
import { tokenizeLine, type TokenSpan } from './tokens.js'

export interface EditorLine {
  readonly line: number
  readonly text: string
  readonly blockId: string | null
  readonly declarationIds: readonly string[]
  readonly invocationIds: readonly string[]
}

export interface EditorViewportLine extends EditorLine {
  readonly tokens: TokenSpan[]
}

export interface EditorViewport {
  readonly start: number
  readonly end: number
  readonly total: number
  readonly lines: EditorViewportLine[]
  readonly hasMore: boolean
}

export interface SourceView {
  readonly documentId: string
  readonly revision: number
  readonly path: string
  readonly lines: EditorLine[]
  readonly tokens: TokenSpan[][]
  readonly tokenRows: Array<{ readonly line: number; readonly tokens: TokenSpan[] }>
  readonly totalLines: number
  readonly hasMore: boolean
  readonly exportSha256: string
  readonly fenced?: boolean
  readonly visibleRanges?: ReadonlyArray<{ readonly startLine: number; readonly endLine: number }>
  readonly projectionHash?: string
  readonly policyDigest?: string
}

const DEFAULT_CTX: CorrelationContext = { correlationId: 'viewport' }

export function buildEditorLines(graph: SourceFileGraph): EditorLine[] {
  const sorted = [...graph.lines].sort((a, b) => a.line - b.line)
  const declByLine = new Map<number, string[]>()
  for (const d of graph.declarations) {
    const list = declByLine.get(d.line) ?? []
    list.push(d.id)
    declByLine.set(d.line, list)
  }
  const invByLine = new Map<number, string[]>()
  for (const inv of graph.invocations) {
    const list = invByLine.get(inv.line) ?? []
    list.push(inv.id)
    invByLine.set(inv.line, list)
  }
  return sorted.map((l) => ({
    line: l.line,
    text: l.text,
    blockId: l.parentBlockId ?? null,
    declarationIds: [...(declByLine.get(l.line) ?? [])],
    invocationIds: [...(invByLine.get(l.line) ?? [])]
  }))
}

export function tokenizeGraphLines(graph: SourceFileGraph, textLines: readonly string[]): Map<number, TokenSpan[]> {
  const declColsByLine = new Map<number, number[]>()
  for (const d of graph.declarations) {
    const list = declColsByLine.get(d.line) ?? []
    list.push(d.column)
    declColsByLine.set(d.line, list)
  }
  const invColsByLine = new Map<number, number[]>()
  for (const inv of graph.invocations) {
    const list = invColsByLine.get(inv.line) ?? []
    list.push(inv.column)
    invColsByLine.set(inv.line, list)
  }
  const map = new Map<number, TokenSpan[]>()
  for (let i = 0; i < textLines.length; i += 1) {
    const lineNumber = i + 1
    map.set(lineNumber, tokenizeLine(textLines[i]!, {
      declarations: declColsByLine.get(lineNumber) ?? [],
      invocations: invColsByLine.get(lineNumber) ?? []
    }))
  }
  return map
}

/**
 * Return a bounded, contiguous viewport slice. The caller cannot ask for more
 * than MAX_EDITOR_VIEWPORT_LINES rows in one authored response.
 */
export function buildViewport(
  lines: readonly EditorLine[],
  tokens: Map<number, TokenSpan[]> | Readonly<Record<number, readonly TokenSpan[]>> | undefined,
  start: number,
  end: number,
  ctx: CorrelationContext = DEFAULT_CTX
): Outcome<EditorViewport> {
  if (!Array.isArray(lines)) return refuse('InvalidArgument', ctx, { field: '/lines', detail: 'lines must be an array' })
  const total = lines.length
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    return refuse('InvalidArgument', ctx, { field: start === undefined ? '/start' : '/end', detail: 'viewport bounds must be integers' })
  }
  if (total === 0 && start === 1 && end === 0) {
    return ok({ start: 1, end: 0, total: 0, lines: [], hasMore: false })
  }
  if (start < 1) return refuse('ValueOutOfRange', ctx, { field: 'start', detail: 'startLine must be >= 1' })
  if (end < start) return refuse('ValueOutOfRange', ctx, { field: 'end', detail: 'endLine must be >= startLine' })
  if (end > total) return refuse('ValueOutOfRange', ctx, { field: 'end', detail: 'endLine exceeds totalLines' })
  const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
  const requested = end - start + 1
  if (requested > cap) {
    return refuse('OversizeInput', ctx, { field: 'end', detail: 'viewport exceeds MAX_EDITOR_VIEWPORT_LINES' })
  }
  const out: EditorViewportLine[] = []
  const sorted = [...lines].sort((a, b) => a.line - b.line)
  for (const line of sorted) {
    if (line.line < start || line.line > end) continue
    if (line.line !== out.length + start) {
      return refuse('InvalidArgument', ctx, { field: 'lines', detail: 'viewport lines must be contiguous' })
    }
    let lineTokens: TokenSpan[] = []
    if (tokens instanceof Map) {
      lineTokens = [...(tokens.get(line.line) ?? [])]
    } else if (tokens && typeof tokens === 'object') {
      lineTokens = [...(((tokens as Record<number, readonly TokenSpan[]>)[line.line]) ?? [])]
    }
    out.push({ ...line, tokens: lineTokens })
  }
  if (out.length !== requested) {
    return refuse('ValueOutOfRange', ctx, { field: 'end', detail: 'viewport range not present in lines' })
  }
  return ok({ start, end, total, lines: out, hasMore: end < total })
}

export function buildViewportForGraph(
  graph: SourceFileGraph,
  start: number,
  end: number,
  ctx: CorrelationContext = DEFAULT_CTX
): Outcome<EditorViewport> {
  const lines = buildEditorLines(graph)
  const tokens = tokenizeGraphLines(graph, lines.map((l) => l.text))
  return buildViewport(lines, tokens, start, end, ctx)
}

export function formatStatus(input: {
  readonly line: number
  readonly column: number
  readonly language: string
  readonly revision: number
  readonly dirty: boolean
}): string {
  return `Ln ${input.line}, Col ${input.column} · ${input.language} · rev ${input.revision}${input.dirty ? ' · unsaved' : ''}`
}

export function formatSaveReceipt(receipt: {
  readonly revision: number
  readonly exportSha256: string
  readonly committedAt: string
}): string {
  return `Saved rev ${receipt.revision} · ${receipt.exportSha256.slice(0, 12)} · ${receipt.committedAt}`
}

export function changedLineRanges(
  ops: readonly import('./draft.js').EditOperation[],
  baseLineCount: number
): Array<{ startLine: number; endLine: number }> {
  const maxLine = Math.max(1, baseLineCount)
  const ranges: Array<{ startLine: number; endLine: number }> = []
  for (const op of ops) {
    if (op.kind === 'replaceLine') ranges.push({ startLine: Math.min(op.line, maxLine), endLine: Math.min(op.line, maxLine) })
    else if (op.kind === 'deleteLine') ranges.push({ startLine: Math.min(op.line, maxLine), endLine: Math.min(op.line, maxLine) })
    else if (op.kind === 'insertLine') {
      const line = Math.min(Math.max(1, op.afterLine + 1), maxLine)
      ranges.push({ startLine: line, endLine: line })
    } else if (op.kind === 'replaceRange') {
      ranges.push({ startLine: Math.min(op.startLine, maxLine), endLine: Math.min(op.endLine, maxLine) })
    }
  }
  if (ranges.length === 0) return [{ startLine: 1, endLine: maxLine }]
  return ranges
}
