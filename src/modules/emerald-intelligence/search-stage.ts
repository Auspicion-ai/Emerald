import { limitValue } from '../../shared/emerald/canonical.js'
import type { Refusal } from '../../shared/emerald/result.js'
import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import type { SearchHit, SemanticSearchResult } from './search.js'

export interface SearchStageInput {
  readonly query: string
  readonly result?: SemanticSearchResult | null
  readonly refusal?: Refusal | null
}

function isRenderableHit(value: unknown): value is SearchHit {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const h = value as any
  return typeof h.documentId === 'string' && h.documentId.length > 0 && h.documentId.length <= 128 &&
    typeof h.nodeId === 'string' && h.nodeId.length > 0 && h.nodeId.length <= 128 &&
    typeof h.score === 'number' && Number.isFinite(h.score) && h.score >= 0 && h.score <= 1 &&
    (h.snippet === undefined || typeof h.snippet === 'string') &&
    h.citation && typeof h.citation === 'object' &&
    typeof h.citation.documentId === 'string' && typeof h.citation.nodeId === 'string'
}

function boundedSnippet(hit: SearchHit): string {
  const bound = typeof hit.line === 'number' ? limitValue('MAX_LINE_LENGTH_CHARS') : limitValue('MAX_EMBEDDING_INPUT_CHARS')
  return Array.from(typeof hit.snippet === 'string' ? hit.snippet : '').slice(0, bound).join('')
}

export function authorSearchStage(input: SearchStageInput): ProvidentForest {
  const maxItems = Math.min(limitValue('MAX_UI_PALETTE_ITEMS'), limitValue('MAX_SEARCH_TOP_K'))
  const query = Array.from(typeof input?.query === 'string' ? input.query : '').slice(0, limitValue('MAX_SEARCH_QUERY_CHARS')).join('')
  const rawHits: unknown[] = input?.result && Array.isArray((input.result as any).hits) ? (input.result as any).hits as unknown[] : []
  const hits: SearchHit[] = rawHits.filter(isRenderableHit).slice(0, maxItems)
  const rows: ProvidentNode[] = []
  for (let i = 0; i < hits.length; i += 1) {
    const hit = hits[i]!
    const snippet = boundedSnippet(hit)
    const location = hit.path ? `${hit.path}:${hit.line ?? 1}` : hit.documentId
    rows.push(node('div', `emerald-search-hit-${i}`, `${location} · ${hit.score} · ${snippet}`, {
      props: {
        documentId: hit.documentId,
        nodeId: hit.nodeId,
        path: hit.path ?? '',
        line: hit.line ?? 1,
        score: hit.score,
        citation: { documentId: hit.citation.documentId, nodeId: hit.citation.nodeId }
      },
      children: [
        node('span', `emerald-search-hit-snippet-${i}`, snippet, {
          props: { documentId: hit.documentId, nodeId: hit.nodeId }
        }),
        node('button', `emerald-search-open-${i}`, 'Open file', {
          props: { documentId: hit.documentId, line: hit.line ?? 1, action: 'open-search-hit' },
          handlers: [{ name: 'open-search-hit', event: 'click', action: 'open-search-hit' }]
        })
      ]
    }))
  }
  const degraded = input?.result?.degraded === 'vector-unavailable' ? ' · vector-unavailable' : ''
  const refusalText = input?.refusal ? `Refused: ${input.refusal.name}` : ''
  const summary = refusalText || (input?.result ? `${hits.length} result(s)${degraded}` : 'No search')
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
