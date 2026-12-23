import { node, type ProvidentForest, type ProvidentNode } from './forest.js'
import { activeFilterChips, buildReviewListSnapshot, type ReviewListSnapshot } from './review-filter.js'
import type { PendingReview, ReviewFilter } from '../../shared/emerald/review.js'

export interface ReviewPaneInput {
  readonly snapshot?: ReviewListSnapshot
  readonly rows?: readonly PendingReview[]
  readonly filter?: ReviewFilter
  readonly bulkComment?: string
  readonly disabledBulk?: boolean
}

function filterValue(filter: ReviewFilter, key: keyof ReviewFilter): string {
  const value = filter[key]
  if (value === undefined) return ''
  if (key === 'timeRange' && value && typeof value === 'object') {
    const tr = value as { from?: string; to?: string }
    return `${tr.from ?? ''}..${tr.to ?? ''}`
  }
  return String(value)
}

function originLabel(origin: string): string {
  if (origin === 'llm') return 'LLM'
  if (origin === 'mcp') return 'MCP'
  if (origin === 'human') return 'HUMAN'
  return origin.toUpperCase()
}

function targetSummary(review: PendingReview): string {
  return review.target.map((t) => {
    const path = t.path !== undefined ? `${t.path} (${t.documentId})` : t.documentId
    const ranges = t.highlightRanges.map((r) => r.startLine === r.endLine ? `L${r.startLine}` : `L${r.startLine}-${r.endLine}`).join(',')
    return `${path}${ranges.length > 0 ? ` · ${ranges}` : ''} · ${t.priorState}`
  }).join(' | ')
}

export function authorReviewPane(input: ReviewPaneInput): ProvidentForest {
  const filter = input.filter ?? {}
  const snapshot = input.snapshot ?? buildReviewListSnapshot(input.rows ?? [], filter)
  const zero = snapshot.matchCount === 0 || snapshot.rows.length === 0
  const chips = input.filter !== undefined ? activeFilterChips(input.filter) : snapshot.chips
  const filterControls: ProvidentNode[] = [
    node('input', 'emerald-review-filter-agent', filterValue(filter, 'agent'), { props: { value: filter.agent ?? '' } }),
    node('input', 'emerald-review-filter-tool', filterValue(filter, 'tool'), { props: { value: filter.tool ?? '' } }),
    node('input', 'emerald-review-filter-subdir', filterValue(filter, 'subdirectory'), { props: { value: filter.subdirectory ?? '' } }),
    node('input', 'emerald-review-filter-origin', filterValue(filter, 'origin'), { props: { value: filter.origin ?? '' } }),
    node('input', 'emerald-review-filter-target', filterValue(filter, 'targetDocument'), { props: { value: filter.targetDocument ?? '' } }),
    node('input', 'emerald-review-filter-status', filterValue(filter, 'status'), { props: { value: filter.status ?? '' } }),
    node('input', 'emerald-review-filter-time', filterValue(filter, 'timeRange'), { props: { value: filter.timeRange ?? null } }),
    node('input', 'emerald-review-filter-search', filterValue(filter, 'metadataSearch'), { props: { value: filter.metadataSearch ?? '' } })
  ]
  const chipNodeId = (dimension: string): string => {
    if (dimension === 'agent') return 'emerald-review-filter-chip-agent'
    if (dimension === 'tool') return 'emerald-review-filter-chip-tool'
    if (dimension === 'subdirectory') return 'emerald-review-filter-chip-subdir'
    if (dimension === 'origin') return 'emerald-review-filter-chip-origin'
    if (dimension === 'targetDocument') return 'emerald-review-filter-chip-target'
    if (dimension === 'status') return 'emerald-review-filter-chip-status'
    if (dimension === 'timeRange') return 'emerald-review-filter-chip-time'
    return ''
  }
  const chipNodes: ProvidentNode[] = chips
    .filter((chip) => chipNodeId(chip.dimension).length > 0)
    .map((chip) => node('span', chipNodeId(chip.dimension), `${chip.dimension}: ${chip.value}`, {
      props: { dimension: chip.dimension, value: chip.value }
    }))
  const bulkComment = node('input', 'emerald-review-bulk-comment', input.bulkComment ?? '', {
    props: { value: input.bulkComment ?? '' }
  })
  const disabled = zero || input.disabledBulk === true
  const bulkControls: ProvidentNode[] = [
    node('button', 'emerald-review-bulk-approve', 'Approve all', {
      props: { disabled, bulkAction: 'approve-all' },
      ...(disabled ? {} : { handlers: [{ name: 'review-bulk', event: 'click', action: 'review-bulk' }] })
    }),
    node('button', 'emerald-review-bulk-reject', 'Reject all', {
      props: { disabled, bulkAction: 'reject-all' },
      ...(disabled ? {} : { handlers: [{ name: 'review-bulk', event: 'click', action: 'review-bulk' }] })
    }),
    node('button', 'emerald-review-bulk-revise', 'Revise all', {
      props: { disabled, bulkAction: 'revise-all' },
      ...(disabled ? {} : { handlers: [{ name: 'review-bulk', event: 'click', action: 'review-bulk' }] })
    })
  ]
  const rows = [...snapshot.rows]
    .sort((a, b) => (a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0))
    .map((review) => {
      const children: ProvidentNode[] = [
        node('span', `emerald-review-origin-${review.reviewId}`, originLabel(review.origin), {
          props: { origin: review.origin }
        }),
        node('div', `emerald-review-target-${review.reviewId}`, targetSummary(review), {
          props: {
            reviewId: review.reviewId,
            documentIds: review.target.map((t) => t.documentId),
            paths: review.target.map((t) => t.path ?? null),
            createdAt: review.createdAt,
            status: review.status,
            agent: review.actingAgent.principalId,
            tool: review.actingAgent.tool
          }
        }),
        node('input', `emerald-review-comment-${review.reviewId}`, '', {
          props: { reviewId: review.reviewId, placeholder: 'Optional comment' }
        }),
        node('button', `emerald-review-approve-${review.reviewId}`, 'Approve', {
          props: { reviewId: review.reviewId, action: 'approve' },
          handlers: [{ name: 'review-approve', event: 'click', action: 'review-approve' }]
        }),
        node('button', `emerald-review-reject-${review.reviewId}`, 'Reject', {
          props: { reviewId: review.reviewId, action: 'reject' },
          handlers: [{ name: 'review-reject', event: 'click', action: 'review-reject' }]
        }),
        node('button', `emerald-review-revise-${review.reviewId}`, 'Revise', {
          props: { reviewId: review.reviewId, action: 'revise' },
          handlers: [{ name: 'review-revise', event: 'click', action: 'review-revise' }]
        })
      ]
      return node('div', `emerald-review-row-${review.reviewId}`, undefined, {
        props: {
          reviewId: review.reviewId,
          status: review.status,
          origin: review.origin,
          // Metadata only: candidate payloads/source text are never rendered.
          actor: review.actingAgent.principalId,
          tool: review.actingAgent.tool,
          createdAt: review.createdAt
        },
        children
      })
    })
  const emptyNode = zero
    ? node('div', 'emerald-review-empty', chips.length > 0 || Object.keys(filter).length > 0 ? 'No matching reviews' : 'No pending reviews', {
        props: { reason: chips.length > 0 || Object.keys(filter).length > 0 ? 'no-matches' : 'no-pending' }
      })
    : undefined
  const root = node('section', 'emerald-review-list', undefined, {
    props: {
      matchCount: snapshot.matchCount,
      zeroMatches: zero,
      filter: filter as unknown as Record<string, unknown>
    },
    children: [
      node('div', 'emerald-review-filter-count', String(snapshot.matchCount), { props: { count: snapshot.matchCount } }),
      ...filterControls,
      node('div', 'emerald-review-filter-chips', undefined, {
        props: { chips: chips.map((c) => ({ dimension: c.dimension, value: c.value })) },
        children: chipNodes
      }),
      ...bulkControls,
      bulkComment,
      ...(emptyNode ? [emptyNode] : []),
      ...rows
    ]
  })
  return [root]
}
