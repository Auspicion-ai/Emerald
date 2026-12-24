import { limitValue } from '../../shared/emerald/canonical.js'
import type { Refusal } from '../../shared/emerald/result.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import type { AttributionRecord } from './attribution.js'

export interface AttributionPaneState {
  readonly busy?: boolean
  readonly refusal?: Refusal | null
}

export function authorAttributionPane(records: readonly AttributionRecord[] | null, state: AttributionPaneState = {}): ProvidentForest {
  const maxItems = Math.min(limitValue('MAX_UI_PALETTE_ITEMS'), limitValue('MAX_SEARCH_TOP_K'))
  const rows: ProvidentNode[] = []
  const list = Array.isArray(records) ? records.slice(0, maxItems) : []
  for (let i = 0; i < list.length; i += 1) {
    const record = list[i]!
    const rationale = Array.from(record.rationale).slice(0, 200).join('')
    rows.push(node('div', `emerald-attribution-row-${i}`, `${record.evidenceKind} · ${record.score} · ${record.segment.documentId}:${record.segment.nodeId} · ${rationale}`, {
      props: {
        evidenceKind: record.evidenceKind,
        score: record.score,
        segmentDocumentId: record.segment.documentId,
        segmentNodeId: record.segment.nodeId,
        citationCount: record.citations.length,
        id: record.id
      }
    }))
  }
  const refusalText = state.refusal ? `Refused: ${state.refusal.name}` : ''
  const text = refusalText || (rows.length > 0 ? `${rows.length} attribution record(s)` : 'No attributions')
  return [
    node('section', 'pane-emerald-attribution', text, {
      props: {
        status: state.refusal ? 'refused' : state.busy ? 'busy' : 'ready',
        count: list.length
      },
      children: [
        node('div', 'emerald-attribution-list', undefined, {
          props: {
            count: list.length,
            ...(state.refusal ? { refusal: state.refusal.name } : {})
          },
          children: rows
        }),
        node('button', 'emerald-attribution-propose', 'Propose attribution', {
          props: {
            disabled: state.busy === true,
            tool: 'emerald.attribution.propose',
            group: 'emerald-intelligence',
            action: 'propose-attribution'
          },
          ...(state.busy === true ? {} : { handlers: [{ name: 'propose-attribution', event: 'click', action: 'propose-attribution' }] })
        })
      ]
    })
  ]
}
