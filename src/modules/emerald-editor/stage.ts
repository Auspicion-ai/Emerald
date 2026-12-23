import { limitValue } from '../../shared/emerald/canonical.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import { tokenizeLine, type TokenSpan } from './tokens.js'
import type { EditorLine, EditorViewportLine } from './view-model.js'
import { formatSaveReceipt, formatStatus } from './view-model.js'
import type { ReviewHighlightRange, ReviewTarget } from '../../shared/emerald/review.js'

export interface EditorStageLine {
  readonly line: number
  readonly text: string
  readonly blockId?: string | null
  readonly declarationIds?: readonly string[]
  readonly invocationIds?: readonly string[]
  readonly tokens?: readonly TokenSpan[]
}

export interface EditorStageInput {
  readonly pageId?: string
  readonly path: string
  readonly language?: string
  readonly lines: readonly EditorStageLine[]
  readonly dirty: boolean
  readonly revision: number
  readonly cursor?: { readonly line: number; readonly column: number }
  readonly receipt?: string
  readonly saveReceipt?: { readonly revision: number; readonly exportSha256: string; readonly committedAt: string }
  readonly refusal?: string
  readonly highlightRanges?: readonly ReviewHighlightRange[]
  readonly targets?: readonly ReviewTarget[]
  readonly openDocumentId?: string
}

export interface ReviewHighlightInput {
  readonly openDocumentId?: string
  readonly documentId?: string
  readonly viewportStart?: number
  readonly viewportEnd?: number
  readonly viewportLines?: readonly number[]
  readonly lines?: readonly number[]
  readonly targets?: readonly ReviewTarget[]
  readonly reviews?: ReadonlyArray<{ readonly status: string; readonly target: readonly ReviewTarget[] }>
  readonly pendingReviews?: ReadonlyArray<{ readonly status: string; readonly target: readonly ReviewTarget[] }>
}

function highlightRangesFor(input: EditorStageInput): Map<number, { ranges: ReviewHighlightRange[] }> {
  const map = new Map<number, { ranges: ReviewHighlightRange[] }>()
  const add = (range: ReviewHighlightRange): void => {
    const maxLine = limitValue('MAX_SOURCE_FILE_LINES')
    const start = Math.max(1, Math.min(range.startLine, maxLine))
    const end = Math.max(start, Math.min(range.endLine, maxLine))
    for (let line = start; line <= end; line += 1) {
      const entry = map.get(line) ?? { ranges: [] }
      entry.ranges.push({ startLine: start, endLine: end })
      map.set(line, entry)
    }
  }
  for (const r of input.highlightRanges ?? []) {
    if (r && Number.isInteger(r.startLine) && Number.isInteger(r.endLine) && r.startLine >= 1 && r.endLine >= r.startLine) add(r)
  }
  for (const target of input.targets ?? []) {
    if (input.openDocumentId !== undefined && target.documentId !== input.openDocumentId) continue
    for (const r of target.highlightRanges) add(r)
  }
  return map
}

/**
 * Author the single editor stage forest. At most MAX_EDITOR_VIEWPORT_LINES line
 * rows are ever authored; the caller's line array is clamped, never rendered
 * whole. Text is graph node content (never HTML).
 */
export function authorEditorStage(input: EditorStageInput): ProvidentForest {
  const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
  const visible = [...(input.lines ?? [])].sort((a, b) => a.line - b.line).slice(0, cap)
  const highlights = highlightRangesFor(input)
  const rows: ProvidentNode[] = []
  for (const line of visible) {
    const tokens: readonly TokenSpan[] = line.tokens && line.tokens.length > 0
      ? line.tokens
      : tokenizeLine(line.text ?? '')
    const children: ProvidentNode[] = []
    const hl = highlights.get(line.line)
    if (hl) {
      children.push(node('div', `emerald-review-highlight-${line.line}`, undefined, {
        props: {
          line: line.line,
          ranges: hl.ranges.map((r) => ({ startLine: r.startLine, endLine: r.endLine }))
        }
      }))
    }
    children.push(node('span', `emerald-editor-gutter-${line.line}`, String(line.line), {
      props: { line: line.line }
    }))
    tokens.forEach((token, index) => {
      children.push(node('span', `emerald-editor-token-${line.line}-${index}`, token.text, {
        className: `token-${token.className}`,
        props: {
          'data-token-class': token.className,
          start: token.start,
          end: token.end,
          line: line.line
        }
      }))
    })
    rows.push(node('div', `emerald-editor-line-${line.line}`, undefined, {
      props: {
        line: line.line,
        blockId: line.blockId ?? null,
        declarationIds: [...(line.declarationIds ?? [])],
        invocationIds: [...(line.invocationIds ?? [])]
      },
      handlers: [{ name: 'edit-line', event: 'input', action: 'edit-line' }],
      children
    }))
  }
  const firstLine = visible[0]?.line ?? 1
  const status = formatStatus({
    line: input.cursor?.line ?? firstLine,
    column: input.cursor?.column ?? 1,
    language: input.language ?? 'typescript',
    revision: input.revision,
    dirty: input.dirty
  })
  let receiptText = input.receipt ?? ''
  if (receiptText.length === 0 && input.saveReceipt) receiptText = formatSaveReceipt(input.saveReceipt)
  if (receiptText.length === 0 && input.refusal !== undefined) receiptText = `Refused: ${input.refusal}`

  const pageId = input.pageId ?? 'stage-emerald-editor'
  const root = node('section', pageId, undefined, {
    props: { template: 'editor', path: input.path, revision: input.revision },
    children: [
      node('div', 'emerald-editor-breadcrumbs', input.path, { props: { path: input.path } }),
      node('div', 'emerald-editor-tabs', input.path, { props: { path: input.path, active: true } }),
      node('div', 'emerald-editor-lines', undefined, {
        props: { start: visible[0]?.line ?? 1, end: visible[visible.length - 1]?.line ?? 0, count: visible.length },
        children: rows
      }),
      node('div', 'emerald-editor-status', status, { props: { revision: input.revision, dirty: input.dirty } }),
      node('div', 'emerald-save-receipt', receiptText, { props: { receipt: receiptText } }),
      node('div', 'emerald-editor-unsaved-badge', input.dirty ? 'unsaved' : '', { props: { hidden: !input.dirty } })
    ]
  })
  return [root]
}

export function authorReviewHighlights(input: ReviewHighlightInput): ProvidentForest {
  const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
  const openDoc = input.openDocumentId ?? input.documentId
  const targets: ReviewTarget[] = []
  if (Array.isArray(input.targets)) targets.push(...input.targets)
  const reviews = input.reviews ?? input.pendingReviews ?? []
  for (const review of reviews) {
    if (review.status !== 'pending') continue
    for (const target of review.target) targets.push(target)
  }
  const matching = targets.filter((t) => openDoc === undefined || t.documentId === openDoc)
  if (matching.length === 0) return []
  let lineNumbers: number[]
  if (Array.isArray(input.viewportLines) && input.viewportLines.length > 0) {
    lineNumbers = [...input.viewportLines]
  } else if (Array.isArray(input.lines) && input.lines.length > 0) {
    lineNumbers = [...input.lines]
  } else {
    const start = input.viewportStart ?? 1
    const end = input.viewportEnd ?? start + cap - 1
    lineNumbers = []
    const span = Math.min(Math.max(0, end - start + 1), cap)
    for (let i = 0; i < span; i += 1) lineNumbers.push(start + i)
  }
  lineNumbers = [...new Set(lineNumbers.filter((n) => Number.isInteger(n) && n >= 1))]
    .sort((a, b) => a - b)
    .slice(0, cap)
  const out: ProvidentNode[] = []
  for (const line of lineNumbers) {
    const hit = matching.filter((t) => t.highlightRanges.some((r) => r.startLine <= line && line <= r.endLine))
    if (hit.length === 0) continue
    out.push(node('div', `emerald-review-highlight-${line}`, undefined, {
      props: {
        line,
        ranges: hit.flatMap((t) => t.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })))
      }
    }))
  }
  return out
}
