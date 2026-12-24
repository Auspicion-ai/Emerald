import { APPLIES_TO_ORIGINS, GATED_TOOLS, REVIEW_POLICY } from '../shared/emerald/canonical.js'
import { ok, refuse, type ChangeOrigin, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import {
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewFilter,
  validateReviewId
} from '../shared/emerald/review.js'
import { deepFreeze, findUnsafeFieldPath, sanitizeFieldKey } from './errors.js'
import { isReviewActionTool, reviewActionForTool, type DerivedEntryMeta } from './parity.js'
import type { CatalogEntry, Principal, ReviewGateMetadata } from './types.js'

export function validateReviewActionAuthority(
  principal: Principal,
  origin: ChangeOrigin,
  tool: string,
  ctx: CorrelationContext
): Outcome<true> {
  if (!isReviewActionTool(tool)) return ok(true)
  if (principal.kind !== 'human' || principal.transport !== 'window') {
    return refuse('NotAuthorized', ctx, { field: 'roles', detail: 'review action requires window admin session' })
  }
  if (principal.sessionId === undefined || principal.sessionId.length === 0) {
    return refuse('SessionRequired', ctx, { field: 'sessionId', detail: 'live window session required' })
  }
  if (!principal.roles.includes('admin')) {
    return refuse('NotAuthorized', ctx, { field: 'roles', detail: 'review action requires window admin session' })
  }
  if (origin !== 'human') {
    return refuse('NotAuthorized', ctx, { field: 'origin', detail: 'review action requires human origin' })
  }
  return ok(true)
}

function commentField(comment: unknown, ctx: CorrelationContext): Outcome<string | undefined> {
  const validated = validateReviewComment(comment, ctx)
  if (!validated.ok) {
    return refuse(validated.refusal.name, ctx, { field: validated.refusal.field ?? '/comment', detail: validated.refusal.detail })
  }
  return ok(validated.value)
}

export function validateReviewActionArgs(
  tool: string,
  args: Record<string, unknown>,
  ctx: CorrelationContext
): Outcome<Record<string, unknown>> {
  const action = reviewActionForTool(tool)
  if (!action) return ok(args)
  const unsafe = findUnsafeFieldPath(args, '')
  if (unsafe !== null) return refuse('UnknownField', ctx, { subject: tool, field: unsafe, detail: 'unrecognized key' })
  if (action !== 'bulk') {
    const allowed = new Set(['reviewId', 'comment'])
    for (const key of Object.keys(args)) {
      if (!allowed.has(key)) return refuse('UnknownField', ctx, { subject: tool, field: `/${sanitizeFieldKey(key)}`, detail: 'unrecognized key' })
    }
    if (!Object.prototype.hasOwnProperty.call(args, 'reviewId') || args.reviewId === undefined) {
      return refuse('MissingField', ctx, { subject: tool, field: '/reviewId', detail: 'required field missing' })
    }
    const reviewId = validateReviewId(args.reviewId, ctx)
    if (!reviewId.ok) {
      return refuse(reviewId.refusal.name, ctx, { subject: tool, field: '/reviewId', detail: reviewId.refusal.detail ?? 'invalid reviewId' })
    }
    const comment = commentField(args.comment, ctx)
    if (!comment.ok) return refuse(comment.refusal.name, ctx, { subject: tool, field: comment.refusal.field ?? '/comment', detail: comment.refusal.detail })
    const out: Record<string, unknown> = { reviewId: reviewId.value }
    if (comment.value !== undefined) out.comment = comment.value
    return ok(out)
  }
  const allowed = new Set(['bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount', 'comment'])
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return refuse('UnknownField', ctx, { subject: tool, field: `/${key}`, detail: 'unrecognized key' })
  }
  for (const key of ['bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount'] as const) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
      return refuse('MissingField', ctx, { subject: tool, field: `/${key}`, detail: 'required field missing' })
    }
  }
  if (typeof args.bulkAction !== 'string') {
    return refuse('InvalidArgument', ctx, { subject: tool, field: '/bulkAction', detail: 'expected string' })
  }
  const allowedBulk = REVIEW_POLICY.queuePane.bulkActions as readonly string[]
  if (!allowedBulk.includes(args.bulkAction)) {
    return refuse('ValueOutOfRange', ctx, { subject: tool, field: '/bulkAction', detail: 'unknown bulk action' })
  }
  const filter = validateReviewFilter(args.filter, ctx)
  if (!filter.ok) return refuse(filter.refusal.name, ctx, { subject: tool, field: filter.refusal.field ?? '/filter', detail: filter.refusal.detail })
  const snapshot = validateReviewBulkSnapshot({ filter: args.filter, reviewIdSnapshot: args.reviewIdSnapshot, expectedCount: args.expectedCount }, ctx)
  if (!snapshot.ok) return refuse(snapshot.refusal.name, ctx, { subject: tool, field: snapshot.refusal.field ?? '/reviewIdSnapshot', detail: snapshot.refusal.detail })
  const comment = commentField(args.comment, ctx)
  if (!comment.ok) return refuse(comment.refusal.name, ctx, { subject: tool, field: comment.refusal.field ?? '/comment', detail: comment.refusal.detail })
  const out: Record<string, unknown> = {
    bulkAction: args.bulkAction,
    filter: snapshot.value.filter,
    reviewIdSnapshot: snapshot.value.reviewIdSnapshot,
    expectedCount: snapshot.value.expectedCount
  }
  if (comment.value !== undefined) out.comment = comment.value
  return ok(out)
}

export function computeReviewGateMetadata(
  principal: Principal,
  entry: CatalogEntry,
  meta: DerivedEntryMeta,
  origin: ChangeOrigin,
  ctx: CorrelationContext
): Outcome<ReviewGateMetadata> {
  if (entry.reviewGated !== GATED_TOOLS.includes(entry.tool) || entry.reviewGated !== meta.reviewGated) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/reviewGated', detail: 'review metadata conflicts with canonical reviewPolicy' })
  }
  if (isReviewActionTool(entry.tool) && entry.reviewGated) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/reviewGated', detail: 'review action tools are never review-gated' })
  }
  const explicit = (REVIEW_POLICY as any).explicitHumanStaging as { tools: readonly string[]; allowSameHumanApproval: boolean; appliesToActions: readonly ['approve', 'approve-all'] }
  const explicitHumanStaging = Array.isArray(explicit?.tools) && explicit.tools.includes(entry.tool)
  const stageRequired = !isReviewActionTool(entry.tool) && (
    explicitHumanStaging ||
    (principal.reviewRequired === true &&
      entry.reviewGated === true &&
      (origin === 'llm' || origin === 'mcp') &&
      (APPLIES_TO_ORIGINS as readonly string[]).includes(origin))
  )
  const actingAgent = deepFreeze({
    principalId: principal.actorId,
    transport: principal.transport,
    tool: entry.tool,
    correlationId: ctx.correlationId
  })
  const review: ReviewGateMetadata = deepFreeze({
    policyEnabled: principal.reviewRequired === true,
    reviewGated: entry.reviewGated === true,
    stageRequired,
    actingAgent,
    explicitHumanStaging,
    allowSameHumanApproval: explicitHumanStaging ? explicit.allowSameHumanApproval === true : false,
    appliesToActions: ['approve', 'approve-all'] as const
  })
  return ok(review)
}
