import { limitValue } from '../../shared/emerald/canonical.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import type { CascadePreview } from './plan.js'
import { tokenHashPrefix } from './plan.js'

export interface DiffToken {
  readonly start: number
  readonly end: number
  readonly className: string
  readonly text: string
}

export interface DiffStageLine {
  readonly line: number
  readonly text: string
  readonly kind?: 'added' | 'removed' | 'changed' | 'context'
}

export interface DiffStageInput {
  readonly preview?: CascadePreview | null
  readonly path?: string
  readonly lines?: readonly DiffStageLine[]
  readonly changedLines?: readonly DiffStageLine[]
  readonly viewportStart?: number
  readonly viewportEnd?: number
}

function tokenizeDiffLine(line: string): DiffToken[] {
  const out: DiffToken[] = []
  const re = /(\s+)|([A-Za-z_$][A-Za-z0-9_$]*)|([0-9]+)|([^\sA-Za-z0-9_$]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    const text = m[0]
    const cls = m[1] ? 'identifier' : m[2] ? 'identifier' : m[3] ? 'number' : 'punctuation'
    out.push({ start: m.index, end: m.index + text.length, className: cls, text })
  }
  return out
}

export function authorDiffStage(input: DiffStageInput): ProvidentForest {
  const source = input.lines ?? input.changedLines ?? []
  const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
  const start = Math.max(1, Math.min(input.viewportStart ?? 1, source.length > 0 ? source[source.length - 1]!.line : 1))
  const maxEnd = input.viewportEnd ?? start + cap - 1
  const selected = [...source]
    .filter((l) => l.line >= start && l.line <= Math.min(maxEnd, start + cap - 1))
    .sort((a, b) => a.line - b.line)
    .slice(0, cap)
  const seen = new Set<number>()
  const rows: ProvidentNode[] = []
  for (const line of selected) {
    if (seen.has(line.line)) continue
    seen.add(line.line)
    const tokens = tokenizeDiffLine(line.text)
    rows.push(node('div', `emerald-editor-line-${line.line}`, undefined, {
      props: { line: line.line, kind: line.kind ?? 'changed', diff: true },
      children: [
        node('span', `emerald-editor-gutter-${line.line}`, String(line.line), { props: { line: line.line } }),
        ...tokens.map((t, i) => node('span', `emerald-editor-token-${line.line}-${i}`, t.text, {
          className: `token-${t.className}`,
          props: { 'data-token-class': t.className, start: t.start, end: t.end, line: line.line }
        }))
      ]
    }))
  }
  return [
    node('section', 'stage-emerald-diff', undefined, {
      props: {
        template: 'diff',
        path: input.path ?? '',
        changed: source.length,
        rendered: rows.length,
        ...(input.preview ? { previewTokenHash: tokenHashPrefix(input.preview.previewToken) } : {})
      },
      children: rows
    })
  ]
}
