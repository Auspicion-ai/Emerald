import { describe, expect, it } from 'vitest'
import { CONTACTS_FIXTURE } from './fixtures.js'
import {
  buildReviewAgentFeedback,
  buildReviewHighlights,
  requireReviewActionAuthority,
  redactReviewCommentForLog,
  shouldStageForReview,
  validateChangeOrigin,
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewFilter,
  validateReviewId,
  validateReviewStageReply,
  validateReviewStageRequest,
  validateReviewStageResult,
  validateReviewTarget
} from '../../../src/shared/emerald/review.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001', requestId: 'req-00000001' }

describe('review validators', () => {
  it('validates ChangeOrigin and staging policy', () => {
    expect(validateChangeOrigin('human', ctx)).toEqual({ ok: true, value: 'human' })
    expect(validateChangeOrigin(1, ctx).ok).toBe(false)
    expect(validateChangeOrigin('other', ctx).ok).toBe(false)
    const base = CONTACTS_FIXTURE.reviewPolicy as unknown as Record<string, unknown>
    const policy = { ...base, enabled: true } as never
    expect(shouldStageForReview(policy, 'llm', 'emerald.file.save')).toEqual({ ok: true, value: true })
    expect(shouldStageForReview(policy, 'human', 'emerald.file.save')).toEqual({ ok: true, value: false })
    expect(shouldStageForReview(policy, 'mcp', 'emerald.file.read')).toEqual({ ok: true, value: false })
    expect(shouldStageForReview({ ...base, enabled: false } as never, 'llm', 'emerald.file.save')).toEqual({ ok: true, value: false })
  })

  it('validates reviewId and target/highlight shapes', () => {
    expect(validateReviewId('rev-0123456789abcdef', ctx).ok).toBe(true)
    expect(validateReviewId('rev-XYZ', ctx).ok).toBe(false)
    const target = validateReviewTarget(CONTACTS_FIXTURE.target, ctx)
    expect(target.ok).toBe(true)
    if (target.ok) {
      const highlights = buildReviewHighlights([target.value])
      expect(highlights.ok).toBe(true)
      if (highlights.ok) expect(highlights.value[0]).toMatchObject({ documentId: 'doc-1' })
    }
    expect(refusalName(validateReviewTarget({ ...CONTACTS_FIXTURE.target, extra: 1 }, ctx))).toBe('UnknownField')
  })

  it('validates filter, bulk snapshot, comment bounds', () => {
    const filter = validateReviewFilter({
      status: 'pending',
      origin: 'human',
      subdirectory: 'src/app',
      timeRange: { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' },
      metadataSearch: 'reviewId'
    }, ctx)
    expect(filter.ok).toBe(true)
    expect(validateReviewFilter({ timeRange: { from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z' } }, ctx).ok).toBe(false)
    expect(refusalName(validateReviewFilter({ subdirectory: '../escape' }, ctx))).toBe('PathInvalid')
    const snap = validateReviewBulkSnapshot({
      filter: {},
      reviewIdSnapshot: ['rev-0123456789abcdef', 'rev-0123456789abcdee'],
      expectedCount: 2
    }, ctx)
    expect(snap.ok).toBe(true)
    expect(validateReviewBulkSnapshot({ filter: {}, reviewIdSnapshot: [], expectedCount: 0 }, ctx).ok).toBe(false)
    expect(validateReviewBulkSnapshot({ filter: {}, reviewIdSnapshot: ['rev-0123456789abcdef'], expectedCount: 2 }, ctx).ok).toBe(false)
    expect(validateReviewComment(undefined, ctx)).toEqual({ ok: true, value: undefined })
    expect(validateReviewComment('', ctx)).toEqual({ ok: true, value: undefined })
    expect(validateReviewComment('looks good', ctx)).toEqual({ ok: true, value: 'looks good' })
    expect(refusalName(validateReviewComment('x'.repeat(2001), ctx))).toBe('OversizeInput')
  })

  it('validates stage request/reply and uncorrelated reply refusal', () => {
    const req = validateReviewStageRequest(CONTACTS_FIXTURE.stageRequest, ctx)
    expect(req.ok).toBe(true)
    expect(refusalName(validateReviewStageRequest({ ...CONTACTS_FIXTURE.stageRequest, reviewId: 'rev-0123456789abcdef' }, ctx))).toBe('UnknownField')
    const success = {
      ok: true,
      status: 'review-required',
      reviewId: 'rev-0123456789abcdef',
      highlights: CONTACTS_FIXTURE.highlights,
      targets: [CONTACTS_FIXTURE.target],
      expiresAt: '2026-01-01T01:00:00Z',
      correlationId: 'corr-00000001',
      requestId: 'req-00000001'
    }
    expect(validateReviewStageReply(success, ctx, { correlationId: 'corr-00000001', requestId: 'req-00000001', nowMs: Date.parse('2026-01-01T00:00:00Z') }).ok).toBe(true)
    expect(validateReviewStageReply({ ...success, correlationId: 'corr-00000002' }, ctx, { correlationId: 'corr-00000001' }).ok).toBe(false)
    const refusal = {
      ok: false,
      status: 'refused',
      refusal: { name: 'OversizeInput', field: '/', detail: 'queue full' },
      correlationId: 'corr-00000001'
    }
    expect(validateReviewStageReply(refusal, ctx, { correlationId: 'corr-00000001' }).ok).toBe(true)
    expect(validateReviewStageResult({ status: 'review-required', reviewId: success.reviewId, highlights: success.highlights, targets: success.targets }, ctx).ok).toBe(true)
  })

  it('enforces window admin human authority and self-approval denial', () => {
    const caller = { transport: 'window', roles: ['admin'], kind: 'human' as const, origin: 'human' as const, principal: 'prin-1', sessionId: 'sess-1', correlationId: 'corr-00000001' }
    expect(requireReviewActionAuthority(caller, 'approve')).toEqual({ ok: true, value: true })
    expect(refusalName(requireReviewActionAuthority({ ...caller, roles: ['operator'] }, 'approve'))).toBe('NotAuthorized')
    expect(refusalName(requireReviewActionAuthority({ ...caller, transport: 'http' }, 'approve'))).toBe('NotAuthorized')
    expect(refusalName(requireReviewActionAuthority({ ...caller, sessionId: undefined }, 'approve'))).toBe('SessionRequired')
    expect(refusalName(requireReviewActionAuthority(caller, 'approve', 'prin-1'))).toBe('NotAuthorized')
  })

  it('redacts comment log copy while keeping intact agent feedback', () => {
    const secretComment = 'please check Bearer abc.def.ghi at /home/user/secret/file.ts'
    const redacted = redactReviewCommentForLog(secretComment)
    expect(redacted).not.toContain('Bearer abc.def.ghi')
    expect(redacted).not.toContain('/home/user')
    const review = {
      reviewId: 'rev-0123456789abcdef',
      projectId: 'prj-emerald',
      origin: 'llm' as const,
      actingAgent: CONTACTS_FIXTURE.actingAgent,
      target: [CONTACTS_FIXTURE.target],
      candidateChange: {},
      createdAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-01-01T01:00:00Z',
      status: 'pending' as const
    }
    expect(buildReviewAgentFeedback({ review, action: 'approve', at: '2026-01-01T00:10:00Z' })).toEqual({ ok: true, value: null })
    const revise = buildReviewAgentFeedback({ review, action: 'revise', at: '2026-01-01T00:10:00Z' })
    expect(revise.ok && revise.value?.retryRequested).toBe(true)
    const approveWithComment = buildReviewAgentFeedback({ review, action: 'approve', comment: 'ok', at: '2026-01-01T00:10:00Z' })
    expect(approveWithComment.ok && approveWithComment.value?.comment).toBe('ok')
  })
})
