import { limitValue } from '../../shared/emerald/canonical.js'
import type { Refusal } from '../../shared/emerald/result.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import type { SearchHit, SemanticSearchResult } from './search.js'

export interface SearchStageInput {
  readonly query: string
  readonly result?: SemanticSearchResult | null
  readonly refusal?: Refusal | null
}

export function authorSearchStage(input: SearchStageInput): ProvidentForest {
  const maxItems = Math.min(limitValue('MAX_UI_PALETTE_ITEMS'), limitValue('MAX_SEARCH_TOP_K'))
  const query = Array.from(input.query ?? '').slice(0, limitValue('MAX_SEARCH_QUERY_CHARS')).join('')
  const hits: readonly SearchHit[] = input.result ? input.result.hits.slice(0, maxItems) : []
  const rows: ProvidentNode[] = []
  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i]!
    const location = hit.path ? `${hit.path}:${hit.line ?? 1}` : hit.documentId
    rows.push(node('div', `emerald-search-hit-${i}`, `${location} · ${hit.score} · ${hit.snippet}`, {
      props: {
        documentId: hit.documentId,
        nodeId: hit.nodeId,
        path: hit.path ?? '',
        line: hit.line ?? 1,
        score: hit.score,
        citation: { documentId: hit.citation.documentId, nodeId: hit.citation.nodeId }
      },
      children: [
        node('span', `emerald-search-hit-snippet-${i}`, hit.snippet, {
          props: { documentId: hit.documentId, nodeId: hit.nodeId }
        }),
        node('button', `emerald-search-open-${i}`, 'Open file', {
          props: { documentId: hit.documentId, line: hit.line ?? 1, action: 'open-search-hit' },
          handlers: [{ name: 'open-search-hit', event: 'click', action: 'open-search-hit' }]
        })
      ]
    }))
  }
  const degraded = input.result?.degraded === 'vector-unavailable' ? ' · vector-unavailable' : ''
  const refusalText = input.refusal ? `Refused: ${input.refusal.name}` : ''
  const summary = refusalText || (input.result ? `${hits.length} result(s)${degraded}` : 'No search')
  return [
    node('section', 'stage-emerald-search', summary, {
      props: {
        template: 'search',
        stage: 'author-search',
        query,
        ...(input.result?.degraded ? { degraded: input.result.degraded } : {}),
        ...(input.result?.engine ? { engine: input.result.engine } : {}),
        ...(input.refusal ? { refusal: input.refusal.name } : {})
      },
      children: [
        node('div', 'emerald-search-query', query, { props: { action: 'semantic-search', tool: 'emerald.search.semantic' } }),
        node('div', 'emerald-search-results', undefined, {
          props: {
            count: hits.length,
            ...(input.result?.degraded ? { degraded: input.result.degraded } : {}),
            ...(input.refusal ? { refusal: input.refusal.name } : {})
          },
          children: rows
        })
      ]
    })
  ]
}
