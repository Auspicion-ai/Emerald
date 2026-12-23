import { COMMENT_POLICY, limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import {
  validateReviewFilter,
  type PendingReview,
  type ReviewFilter
} from '../../shared/emerald/review.js'
import { isPlainObject } from '../../shared/emerald/validate.js'

export interface ReviewListSnapshot {
  readonly rows: PendingReview[]
  readonly matchCount: number
  readonly chips: Array<{ readonly dimension: string; readonly value: string }>
  readonly zeroMatches: boolean
}

export interface ReviewFilterChip {
  readonly dimension: string
  readonly value: string
  readonly nodeId: string
}

const FILTER_NODE_IDS: Readonly<Record<string, string>> = {
  agent: 'emerald-review-filter-chip-agent',
  tool: 'emerald-review-filter-chip-tool',
  subdirectory: 'emerald-review-filter-chip-subdir',
  origin: 'emerald-review-filter-chip-origin',
  targetDocument: 'emerald-review-filter-chip-target',
  status: 'emerald-review-filter-chip-status',
  timeRange: 'emerald-review-filter-chip-time'
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function pathUnderSubdirectory(path: string, subdirectory: string): boolean {
  const sub = subdirectory.endsWith('/') ? subdirectory.slice(0, -1) : subdirectory
  if (sub.length === 0) return true
  return path === sub || path.startsWith(sub + '/')
}

function metadataValues(review: PendingReview): string[] {
  // Canonical allow-list only (commentPolicy.metadataSearchAllowList):
  // reviewId, origin, agent, tool, documentId, path, status, createdAt.
  const allowed = new Set<string>(COMMENT_POLICY.metadataSearchAllowList as readonly string[])
  const values: string[] = []
  if (allowed.has('reviewId')) values.push(review.reviewId)
  if (allowed.has('origin')) values.push(review.origin)
  if (allowed.has('agent')) values.push(review.actingAgent.principalId)
  if (allowed.has('tool')) values.push(review.actingAgent.tool)
  if (allowed.has('status')) values.push(review.status)
  if (allowed.has('createdAt')) values.push(review.createdAt)
  for (const target of review.target) {
    if (allowed.has('documentId')) values.push(target.documentId)
    if (allowed.has('path') && target.path !== undefined) values.push(target.path)
  }
  return values
}

function matchesMetadataSearch(review: PendingReview, search: string): boolean {
  const needle = search.trim().toLowerCase()
  if (needle.length === 0) return true
  const values = metadataValues(review).map((v) => v.toLowerCase())
  // Space-separated terms combine with AND across allow-listed metadata only.
  const terms = needle.split(/\s+/).filter((t) => t.length > 0)
  return terms.every((term) => values.some((value) => value.includes(term)))
}

export function matchesReviewFilter(review: PendingReview, filter: ReviewFilter): boolean {
  // Pending filter excludes stale tombstones; status:'stale' lists tombstones.
  if (filter.status === 'stale') {
    if (review.status !== 'stale') return false
  } else if (filter.status === 'pending' || filter.status === undefined) {
    if (review.status !== 'pending') return false
  } else {
    return false
  }
  if (filter.agent !== undefined && review.actingAgent.principalId !== filter.agent) return false
  if (filter.tool !== undefined && review.actingAgent.tool !== filter.tool) return false
  if (filter.origin !== undefined && review.origin !== filter.origin) return false
  if (filter.targetDocument !== undefined && !review.target.some((t) => t.documentId === filter.targetDocument)) return false
  if (filter.subdirectory !== undefined) {
    if (!review.target.some((t) => t.path !== undefined && pathUnderSubdirectory(t.path, filter.subdirectory!))) return false
  }
  if (filter.timeRange !== undefined) {
    const created = Date.parse(review.createdAt)
    if (filter.timeRange.from !== undefined && created < Date.parse(filter.timeRange.from)) return false
    if (filter.timeRange.to !== undefined && created > Date.parse(filter.timeRange.to)) return false
  }
  if (filter.metadataSearch !== undefined && !matchesMetadataSearch(review, filter.metadataSearch)) return false
  return true
}

export function activeFilterChips(filter: ReviewFilter): ReviewFilterChip[] {
  const chips: ReviewFilterChip[] = []
  const simple: Array<[keyof ReviewFilter, string]> = [
    ['agent', 'agent'],
    ['tool', 'tool'],
    ['subdirectory', 'subdirectory'],
    ['origin', 'origin'],
    ['targetDocument', 'targetDocument'],
    ['status', 'status']
  ]
  for (const [key, dimension] of simple) {
    const value = filter[key]
    if (typeof value === 'string' && value.length > 0) {
      chips.push({ dimension, value, nodeId: FILTER_NODE_IDS[key as string]! })
    }
  }
  if (filter.timeRange && (filter.timeRange.from !== undefined || filter.timeRange.to !== undefined)) {
    const value = `${filter.timeRange.from ?? ''}..${filter.timeRange.to ?? ''}`
    chips.push({ dimension: 'timeRange', value, nodeId: FILTER_NODE_IDS.timeRange! })
  }
  if (filter.metadataSearch !== undefined && filter.metadataSearch.length > 0) {
    chips.push({ dimension: 'metadataSearch', value: filter.metadataSearch, nodeId: 'emerald-review-filter-search' })
  }
  return chips
}

export function buildReviewListSnapshot(
  reviews: readonly PendingReview[],
  filter: ReviewFilter
): ReviewListSnapshot {
  const rows = reviews
    .filter((r) => matchesReviewFilter(r, filter))
    .sort((a, b) => cmp(a.reviewId, b.reviewId))
  return {
    rows,
    matchCount: rows.length,
    chips: activeFilterChips(filter).map(({ dimension, value }) => ({ dimension, value })),
    zeroMatches: rows.length === 0
  }
}

export function normalizeReviewFilter(
  value: unknown,
  ctx: CorrelationContext
): Outcome<ReviewFilter> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/filter', detail: 'expected filter object' })
  const validated = validateReviewFilter(value, ctx)
  if (!validated.ok) return validated
  if (validated.value.metadataSearch !== undefined &&
      Array.from(validated.value.metadataSearch).length > limitValue('MAX_SEARCH_QUERY_CHARS')) {
    return refuse('OversizeInput', ctx, { field: '/filter/metadataSearch', detail: 'metadataSearch exceeds MAX_SEARCH_QUERY_CHARS' })
  }
  return ok(validated.value)
}
