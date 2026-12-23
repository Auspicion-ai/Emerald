import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import { validateReviewStageResult, validateReviewStageRequest, validateReviewStageReply, buildReviewHighlights, buildReviewAgentFeedback } from '../../../src/shared/emerald/review.js'
import { makeEnv, principals, makePrincipal, CORR, REQ, makePrincipal as _mp } from './helpers.js'

const reviewId = 'rev-0123456789abcdef'
const reviewId2 = 'rev-fedcba9876543210'

function reviewArgs(action: string, extra: Record<string, unknown> = {}) {
  if (action === 'bulk') {
    return { bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: [reviewId], expectedCount: 1, ...extra }
  }
  return { reviewId, ...extra }
}

describe('mcp-contract review actions and policy', () => {
  it('enforces the review action authority matrix, MCP exclusion, and arg boundaries', async () => {
    const env = makeEnv(true)
    const wa = env.addPrincipal('wa', principals.windowAdmin())
    const wu = env.addPrincipal('wu', principals.windowUser())
    const wg = env.addPrincipal('wg', principals.windowGuest())
    const ha = env.addPrincipal('ha', principals.httpAdmin())
    const sa = env.addPrincipal('sa', principals.stdioAdmin())
    const ag = env.addPrincipal('ag', principals.httpAgent())
    const noSession = env.addPrincipal('ns', (() => { const p: any = { ...principals.windowAdmin() }; delete p.sessionId; return p })())
    const noReviewGrant = env.addPrincipal('nrg', { ...principals.windowAdmin(), grantedGroups: ['read', 'emerald-edit'] })

    for (const tool of ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk']) {
      const action = tool.split('.').pop()!
      const args = reviewArgs(action)
      const good = await env.invoke(wa, tool, args, 'human', { correlationId: CORR })
      expect(good.ok, tool).toBe(true)
      if (good.ok) expect(good.value.mutates).toBe(true)
      const user = await env.invoke(wu, tool, args, 'human')
      expect(!user.ok && user.refusal.name, tool).toBe('NotAuthorized')
      const guest = await env.invoke(wg, tool, args, 'human')
      expect(!guest.ok && guest.refusal.name, tool).toBe('NotAuthorized')
      const http = await env.invoke(ha, tool, args, 'mcp')
      expect(!http.ok && http.refusal.name, tool).toBe('NotAuthorized')
      const stdio = await env.invoke(sa, tool, args, 'mcp')
      expect(!stdio.ok && stdio.refusal.name, tool).toBe('NotAuthorized')
      const agent = await env.invoke(ag, tool, args, 'mcp')
      expect(!agent.ok && agent.refusal.name, tool).toBe('NotAuthorized')
      const missingSession = await env.invoke(noSession, tool, args, 'human')
      expect(!missingSession.ok && missingSession.refusal.name, tool).toBe('SessionRequired')
      const noGrant = await env.invoke(noReviewGrant, tool, args, 'human')
      expect(!noGrant.ok && noGrant.refusal.name, tool).toBe('ToolGroupDisabled')
      const wrongOrigin = await env.invoke(wa, tool, args, 'mcp')
      expect(!wrongOrigin.ok && wrongOrigin.refusal.name, tool).toBe('NotAuthorized')
    }
    // Review tools are never on the MCP surface or visible to MCP principals; visible to window admin.
    expect(env.catalog.listMcp().some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
    const haVisible = env.catalog.listVisible(ha)
    expect(haVisible.ok && haVisible.value.some((e) => e.tool.startsWith('emerald.review.'))).toBe(false)
    const waVisible = env.catalog.listVisible(wa)
    expect(waVisible.ok && waVisible.value.some((e) => e.tool === 'emerald.review.approve')).toBe(true)

    // Reserved keys and malformed review args.
    const before = env.calls.length
    const approve = 'emerald.review.approve'
    for (const key of ['origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired', 'authority', 'roles', 'role', 'action', 'bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount']) {
      const out = await env.invoke(wa, approve, { reviewId, [key]: 'x' }, 'human')
      expect(out.ok, key).toBe(false)
      if (!out.ok) {
        expect(out.refusal.name, key).toBe('UnknownField')
        expect(out.refusal.field, key).toBe(`/${key}`)
      }
    }
    const missingId = await env.invoke(wa, approve, {}, 'human')
    expect(!missingId.ok && missingId.refusal.name).toBe('MissingField')
    const badId = await env.invoke(wa, approve, { reviewId: 'rev-bad-Bearer-secret-token' }, 'human')
    expect(!badId.ok && badId.refusal.name).toBe('InvalidArgument')
    if (!badId.ok) {
      expect(badId.refusal.field).toBe('/reviewId')
      expect(badId.refusal.subject).toBe(approve)
      expect(JSON.stringify(badId.refusal)).not.toContain('secret-token')
      expect(badId.refusal.detail ?? '').not.toContain('rev-bad')
    }
    const extra = await env.invoke(wa, approve, { reviewId, extra: 'x' }, 'human')
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
    // Comment boundary and no comment leakage.
    const commentSecret = 'Bearer secret-comment-marker ' + 'c'.repeat(20)
    const maxComment = 'y'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS'))
    const exactComment = await env.invoke(wa, approve, { reviewId, comment: maxComment }, 'human')
    expect(exactComment.ok).toBe(true)
    const overComment = await env.invoke(wa, approve, { reviewId, comment: 'z'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS') + 1) }, 'human')
    expect(!overComment.ok && overComment.refusal.name).toBe('OversizeInput')
    if (!overComment.ok) {
      expect(overComment.refusal.field).toBe('/comment')
      expect(overComment.refusal.detail).toContain('MAX_REVIEW_COMMENT_CHARS')
      expect(overComment.refusal.detail).not.toContain('zzzz')
    }
    const emptyComment = await env.invoke(wa, approve, { reviewId, comment: '' }, 'human')
    expect(emptyComment.ok).toBe(true)
    const commentPass = await env.invoke(wa, approve, { reviewId, comment: commentSecret }, 'human')
    expect(commentPass.ok).toBe(true)
    expect(env.calls[env.calls.length - 1]!.args.comment).toBe(commentSecret)
    expect(JSON.stringify(env.records)).not.toContain('secret-comment-marker')
    expect(JSON.stringify(env.records)).not.toContain('zzzz')

    // Bulk validation and snapshot bound.
    const bulk = 'emerald.review.bulk'
    const validBulk = await env.invoke(wa, bulk, reviewArgs('bulk'), 'human')
    expect(validBulk.ok).toBe(true)
    const badAction = await env.invoke(wa, bulk, reviewArgs('bulk', { bulkAction: 'nope' }), 'human')
    expect(!badAction.ok && badAction.refusal.name).toBe('ValueOutOfRange')
    if (!badAction.ok) expect(badAction.refusal.field).toBe('/bulkAction')
    const missingAction = await env.invoke(wa, bulk, { filter: {}, reviewIdSnapshot: [reviewId], expectedCount: 1 }, 'human')
    expect(!missingAction.ok && missingAction.refusal.name).toBe('MissingField')
    const actionOnBulk = await env.invoke(wa, bulk, { ...reviewArgs('bulk'), action: 'approve' }, 'human')
    expect(!actionOnBulk.ok && actionOnBulk.refusal.name).toBe('UnknownField')
    const filterExtra = await env.invoke(wa, bulk, reviewArgs('bulk', { filter: { evil: 'x' } }), 'human')
    expect(!filterExtra.ok && filterExtra.refusal.name).toBe('UnknownField')
    const sourceSearch = await env.invoke(wa, bulk, reviewArgs('bulk', { filter: { metadataSearch: 'source: secret' } }), 'human')
    expect(!sourceSearch.ok && sourceSearch.refusal.name).toBe('InvalidArgument')
    const many = Array.from({ length: limitValue('MAX_PENDING_REVIEWS') + 1 }, (_, i) => `rev-${i.toString(16).padStart(16, '0')}`)
    const overSnapshot = await env.invoke(wa, bulk, { bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: many, expectedCount: many.length }, 'human')
    expect(!overSnapshot.ok && overSnapshot.refusal.name).toBe('OversizeInput')
    if (!overSnapshot.ok) expect(overSnapshot.refusal.field).toBe('/reviewIdSnapshot')
    const boundary = Array.from({ length: limitValue('MAX_PENDING_REVIEWS') }, (_, i) => `rev-${i.toString(16).padStart(16, '0')}`)
    const atBoundary = await env.invoke(wa, bulk, { bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: boundary, expectedCount: boundary.length }, 'human')
    expect(atBoundary.ok).toBe(true)
    const badCount = await env.invoke(wa, bulk, { ...reviewArgs('bulk'), expectedCount: 2 }, 'human')
    expect(!badCount.ok && badCount.refusal.name).toBe('InvalidArgument')
    const dupSnapshot = await env.invoke(wa, bulk, { bulkAction: 'approve-all', filter: {}, reviewIdSnapshot: [reviewId, reviewId], expectedCount: 2 }, 'human')
    expect(!dupSnapshot.ok && dupSnapshot.refusal.name).toBe('InvalidArgument')
    expect(env.calls.length).toBeGreaterThan(before)
    // All refusals above never invoked handler except valid ones.
    const handlerCalls = env.calls.filter((c) => c.tool === approve).length
    expect(handlerCalls).toBe(4) // exact comment, empty comment, commentPass, plus none? (over/malformed refused)
  })

  it('passes through handler refusals and review staging results without duplicate logs or gate review events', async () => {
    const env = makeEnv()
    let handlerLogs = 0
    const approvalHandler = async (args: any, ctx: any) => {
      handlerLogs += 1
      env.records.push({
        level: 'warn', subsystem: 'editor-ui', event: 'emerald.review.approved', operation: 'emerald.review.approve',
        refusal: 'ConflictError', correlationId: ctx.correlationId, at: '2026-01-01T00:00:00.000Z', detail: 'stale review handler log'
      } as any)
      return refuse('ConflictError', { correlationId: ctx.correlationId }, { subject: String(args.reviewId), field: 'status', detail: 'late action on stale tombstone' })
    }
    const queueHandler = async (args: any, ctx: any) => {
      env.records.push({
        level: 'warn', subsystem: 'editor-ui', event: 'emerald.review.stageReply', operation: 'emerald.review.staged',
        refusal: 'OversizeInput', correlationId: ctx.correlationId, at: '2026-01-01T00:00:00.000Z', detail: 'queue full'
      } as any)
      return refuse('OversizeInput', { correlationId: ctx.correlationId }, { subject: String(args.reviewId), field: 'pendingReviews', detail: 'queue full at MAX_PENDING_REVIEWS' })
    }
    const selfHandler = async (args: any, ctx: any) => {
      env.records.push({
        level: 'warn', subsystem: 'editor-ui', event: 'emerald.review.approve', operation: 'emerald.review.approve',
        refusal: 'NotAuthorized', correlationId: ctx.correlationId, at: '2026-01-01T00:00:00.000Z', detail: 'self approval'
      } as any)
      return refuse('NotAuthorized', { correlationId: ctx.correlationId }, { subject: String(args.reviewId), field: 'actingAgent', detail: 'self-approval denied' })
    }
    const stageHandler = async (_args: any, ctx: any) => {
      const targets = [{
        documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 2 }], priorState: 'existing' as const
      }]
      const highlights = buildReviewHighlights(targets, { correlationId: ctx.correlationId })
      if (!highlights.ok) return highlights
      const request = validateReviewStageRequest({
        projectId: 'prj-abc', origin: ctx.origin, actingAgent: ctx.review.actingAgent, target: targets, candidateChange: { path: 'src/a.ts' },
        createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:10:00Z', correlationId: ctx.correlationId,
        ...(ctx.requestId ? { requestId: ctx.requestId } : {})
      }, { correlationId: ctx.correlationId })
      if (!request.ok) return request
      const reply = validateReviewStageReply({
        ok: true, status: 'review-required', reviewId, highlights: highlights.value, targets, expiresAt: '2026-01-01T00:10:00Z', correlationId: ctx.correlationId
      }, { correlationId: ctx.correlationId }, { correlationId: ctx.correlationId, nowMs: Date.parse('2026-01-01T00:00:00Z') })
      if (!reply.ok || !reply.value.ok) return reply
      const result = { status: 'review-required' as const, reviewId: reply.value.reviewId, highlights: reply.value.highlights, targets: reply.value.targets }
      return ok(result)
    }
    const declared = env.declareAll({
      handlers: {
        'emerald.review.approve': approvalHandler as any,
        'emerald.review.revise': queueHandler as any,
        'emerald.review.reject': selfHandler as any,
        'emerald.file.save': stageHandler as any
      }
    })
    expect(declared.every((d: any) => d.ok)).toBe(true)
    const wa = env.addPrincipal('wa', principals.windowAdmin())
    const conflict = await env.invoke(wa, 'emerald.review.approve', { reviewId }, 'human', { correlationId: CORR })
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    if (!conflict.ok) expect(conflict.refusal.correlationId).toBe(CORR)
    expect(handlerLogs).toBe(1)
    expect(env.records.filter((r) => r.subsystem === 'mcp-contract').length).toBe(0)
    expect(env.records.filter((r) => r.subsystem === 'editor-ui').length).toBe(1)

    const queue = await env.invoke(wa, 'emerald.review.revise', { reviewId }, 'human')
    expect(!queue.ok && queue.refusal.name).toBe('OversizeInput')
    const self = await env.invoke(wa, 'emerald.review.reject', { reviewId }, 'human')
    expect(!self.ok && self.refusal.name).toBe('NotAuthorized')
    expect(env.records.filter((r) => r.subsystem === 'mcp-contract').length).toBe(0)

    // Staging handler receives trusted stageRequired metadata and returns shared ReviewStageResult; gate passes through.
    const agent = env.addPrincipal('stage-agent', { ...principals.httpAgent(), reviewRequired: true })
    const staged = await env.invoke(agent, 'emerald.file.save', { documentId: 'doc-1', baseRevision: 1, title: 'a.ts' }, 'mcp', { correlationId: CORR, requestId: REQ })
    expect(staged.ok).toBe(true)
    if (staged.ok) {
      const validated = validateReviewStageResult(staged.value.data, { correlationId: CORR })
      expect(validated.ok).toBe(true)
      if (validated.ok) {
        expect(validated.value.status).toBe('review-required')
        expect(validated.value.reviewId).toBe(reviewId)
        expect(validated.value.highlights[0]).toMatchObject({ documentId: 'doc-1', path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 2 }] })
      }
    }
    expect(env.records.filter((r) => r.event === 'emerald.review.stageRequest' && r.subsystem === 'mcp-contract').length).toBe(0)
    // Gate did not add any mcp-contract failure log on success.
    expect(env.records.filter((r) => r.subsystem === 'mcp-contract').length).toBe(0)

    // Comment/feedback helper semantics: silent approve/reject, revise ping, comment returns.
    const review = {
      reviewId, projectId: 'prj-abc', origin: 'mcp' as const,
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR },
      target: [{
        documentId: 'doc-1', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing' as const
      }],
      candidateChange: { path: 'src/a.ts' }, createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T00:10:00Z', status: 'pending' as const
    }
    const silentApprove = buildReviewAgentFeedback({ review, action: 'approve', at: '2026-01-01T00:00:00Z' })
    expect(silentApprove.ok).toBe(true)
    if (silentApprove.ok) expect(silentApprove.value).toBeNull()
    const silentReject = buildReviewAgentFeedback({ review, action: 'reject', at: '2026-01-01T00:00:00Z' })
    expect(silentReject.ok && silentReject.value).toBeNull()
    const revisePing = buildReviewAgentFeedback({ review, action: 'revise', at: '2026-01-01T00:00:00Z' })
    expect(revisePing.ok).toBe(true)
    if (revisePing.ok) expect(revisePing.value).toMatchObject({ action: 'revise', retryRequested: true })
    const commentFeedback = buildReviewAgentFeedback({ review, action: 'approve', comment: 'please adjust', at: '2026-01-01T00:00:00Z' })
    expect(commentFeedback.ok).toBe(true)
    if (commentFeedback.ok) expect(commentFeedback.value).toMatchObject({ comment: 'please adjust', retryRequested: false })
    void _mp
    void reviewId2
  })
})
