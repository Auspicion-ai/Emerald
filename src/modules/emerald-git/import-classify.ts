import { createHash } from 'node:crypto'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import type { ReviewHighlightRange } from '../../shared/emerald/review.js'
import type { SourceFileGraph } from '../../shared/emerald/ports.js'

export function sha256Hex(value: string): string { return createHash('sha256').update(value, 'utf8').digest('hex') }
export function graphHashOf(graph: SourceFileGraph): string { return sha256Hex(canonicalJsonString(graph)) }

export function addTitleForPath(path: string, maxTitleChars: number): string {
  const points = Array.from(path)
  if (points.length <= maxTitleChars) return path
  return points.slice(0, maxTitleChars).join('')
}

export function deriveHighlightRanges(committedText: string | undefined, worktreeText: string): ReviewHighlightRange[] {
  const normalized = worktreeText.replace(/\r\n?/g, '\n')
  const wtLines = normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n')
  if (committedText === undefined) {
    if (wtLines.length === 0) return []
    return [{ startLine: 1, endLine: wtLines.length }]
  }
  const ctNorm = committedText.replace(/\r\n?/g, '\n')
  const ctLines = ctNorm.endsWith('\n') ? ctNorm.slice(0, -1).split('\n') : ctNorm.split('\n')
  const max = Math.max(ctLines.length, wtLines.length)
  const changed: number[] = []
  for (let i = 0; i < max; i += 1) {
    if (ctLines[i] !== wtLines[i]) changed.push(Math.min(i + 1, wtLines.length || 1))
  }
  if (changed.length === 0) return []
  const sorted = [...new Set(changed)].sort((a, b) => a - b)
  const ranges: ReviewHighlightRange[] = []
  for (const line of sorted) {
    const last = ranges[ranges.length - 1]
    if (last && line <= last.endLine + 1) ranges[ranges.length - 1] = { startLine: last.startLine, endLine: line }
    else ranges.push({ startLine: line, endLine: line })
    if (ranges.length >= 200) break
  }
  return ranges
}

export function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }

export function classifyWorktreeFailure(refusalName: string): 'unsupported' | 'parse-failed' | 'graph-invalid' | 'oversize' | 'binary' | 'path-conflict' | undefined {
  if (refusalName === 'UnsupportedLanguage') return 'unsupported'
  if (refusalName === 'ParseFailed' || refusalName === 'ParseTimeout') return 'parse-failed'
  if (refusalName === 'GraphInvalid' || refusalName === 'SchemaMismatch') return 'graph-invalid'
  if (refusalName === 'FileTooLarge') return 'oversize'
  return undefined
}
