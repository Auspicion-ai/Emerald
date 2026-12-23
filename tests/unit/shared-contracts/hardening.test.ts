import { describe, expect, it } from 'vitest'
import { CONTRACTS, limitValue, resolveLimit } from '../../../src/shared/emerald/canonical.js'
import { validateReviewPolicy } from '../../../src/shared/emerald/review.js'
import { validateReviewStageReply as validateReplyForExpiry } from '../../../src/shared/emerald/review.js'
import { AI_TIER_ORDER, requireAiTier } from '../../../src/shared/emerald/ai-tier.js'
import { redactDetail, redactRecord, emitRefusal, emitInfo } from '../../../src/shared/emerald/log.js'
import {
  assertPendingReviewCapacity,
  requireReviewActionAuthority,
  validateReviewStageResult,
  buildReviewAgentFeedback,
  buildReviewHighlights,
  expirePendingReview,
  redactReviewCommentForLog,
  REVIEW_EVENT_NAMES,
  REVIEW_STAGE_EVENT_NAMES,
  shouldStageForReview,
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewEventName,
  validateReviewFilter,
  validateReviewStageEventName,
  validateReviewStageReply,
  validateReviewStageRequest,
  validatePendingReview
} from '../../../src/shared/emerald/review.js'
import { refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import {
  validateClosedObject,
  validateId,
  validateSaveFileInput,
  validateProjectPath,
  validateIsoUtc
} from '../../../src/shared/emerald/validate.js'
import { CONTACTS_FIXTURE } from './fixtures.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001' }
const clock = { now: () => '2026-01-01T00:00:00.000Z' }

const pendingReview = {
  reviewId: 'rev-0123456789abcdef',
  projectId: 'prj-emerald',
  origin: 'llm' as const,
  actingAgent: CONTACTS_FIXTURE.actingAgent,
  target: [CONTACTS_FIXTURE.target],
  candidateChange: { kind: 'edit' },
  createdAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-01T01:00:00Z',
  status: 'pending' as const
}

describe('PendingReview and queue/tombstone contract', () => {
  it('validates pending, stale tombstone, missing, extra, enum and bounds', () => {
    expect(validatePendingReview(pendingReview, ctx).ok).toBe(true)
    const stale = expirePendingReview(pendingReview, ctx)
    expect(stale.ok).toBe(true)
    if (stale.ok) {
      expect(stale.value.status).toBe('stale')
      expect(stale.value.candidateChange).toBeNull()
      expect(validatePendingReview(stale.value, ctx).ok).toBe(true)
    }
    expect(refusalName(validatePendingReview({ ...pendingReview, status: 'stale', candidateChange: { x: 1 } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validatePendingReview({ ...pendingReview, status: 'bogus' }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validatePendingReview({ ...pendingReview, reviewId: undefined }, ctx))).toBe('MissingField')
    expect(refusalName(validatePendingReview({ ...pendingReview, extra: 1 }, ctx))).toBe('UnknownField')
    expect(refusalName(validatePendingReview({ ...pendingReview, expiresAt: '2026-01-01T01:00:00.001Z' }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validatePendingReview({ ...pendingReview, createdAt: '2026-01-01' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validatePendingReview({ ...pendingReview, candidateChange: { text: 'x'.repeat(limitValue('MAX_GRAPH_PAYLOAD_BYTES')) } }, ctx))).toBe('OversizeInput')
  })

  it('enforces queue capacity', () => {
    expect(assertPendingReviewCapacity(limitValue('MAX_PENDING_REVIEWS') - 1, ctx)).toEqual({ ok: true, value: true })
    expect(refusalName(assertPendingReviewCapacity(limitValue('MAX_PENDING_REVIEWS'), ctx))).toBe('OversizeInput')
    expect(refusalName(assertPendingReviewCapacity(-1, ctx))).toBe('InvalidArgument')
  })
})

describe('review hardening', () => {
  it('uses code-point comment bounds, rejects null/lone surrogate, and keeps no-throw on malformed input', () => {
    expect(validateReviewComment('😀'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS')), ctx).ok).toBe(true)
    expect(refusalName(validateReviewComment('😀'.repeat(limitValue('MAX_REVIEW_COMMENT_CHARS') + 1), ctx))).toBe('OversizeInput')
    expect(refusalName(validateReviewComment(null, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReviewComment('bad\uD800', ctx))).toBe('InvalidArgument')
    expect(() => buildReviewHighlights(null as never)).not.toThrow()
    expect(refusalName(buildReviewHighlights(null as never))).toBe('InvalidArgument')
    expect(() => buildReviewAgentFeedback(null as never)).not.toThrow()
    expect(refusalName(buildReviewAgentFeedback(null as never))).toBe('InvalidArgument')
    expect(refusalName(buildReviewAgentFeedback({ ...{ review: pendingReview, action: 'approve', at: 'x' }, comment: null as never }))).toBe('InvalidArgument')
    expect(() => shouldStageForReview(null as never, 'llm', 'emerald.file.save')).not.toThrow()
    expect(refusalName(shouldStageForReview(null as never, 'llm', 'emerald.file.save'))).toBe('InvalidArgument')
    expect(refusalName(shouldStageForReview({ ...CONTACTS_FIXTURE.reviewPolicy, gatedTools: undefined } as never, 'llm', 'emerald.file.save'))).toBe('SchemaMismatch')
  })

  it('maps event/action unknown names to SchemaMismatch and matches canonical event census', () => {
    expect(REVIEW_EVENT_NAMES).toEqual(CONTRACTS.reviewPolicy.events)
    expect(REVIEW_STAGE_EVENT_NAMES).toEqual([
      CONTRACTS.reviewPolicy.reviewEventTypes.stageRequest,
      CONTRACTS.reviewPolicy.reviewEventTypes.stageReply
    ])
    expect(refusalName(validateReviewEventName('emerald.review.unknown', ctx))).toBe('SchemaMismatch')
    expect(refusalName(validateReviewStageEventName('emerald.review.bogus', ctx))).toBe('SchemaMismatch')
  })

  it('fixes filter field pointers, refusal names and time ordering', () => {
    expect(refusalName(validateReviewFilter({ subdirectory: '../x' }, ctx))).toBe('PathInvalid')
    expect(refusalName(validateReviewFilter({ metadataSearch: 1 }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReviewFilter({ timeRange: { from: '2026-01-02T00:00:00Z', to: '2026-01-01T00:00:00Z' } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReviewFilter({ timeRange: { from: '2026-01-01' } }, ctx))).toBe('InvalidArgument')
  })

  it('validates stage request/reply missing fields, depth, bounded refusals and correlation', () => {
    expect(refusalName(validateReviewStageRequest({ ...CONTACTS_FIXTURE.stageRequest, projectId: undefined }, ctx))).toBe('MissingField')
    expect(refusalName(validateReviewStageRequest({ ...CONTACTS_FIXTURE.stageRequest, extra: 1 }, ctx))).toBe('UnknownField')
    const deep = '['.repeat(limitValue('MAX_BLOCK_DEPTH') + 2) + ']'.repeat(limitValue('MAX_BLOCK_DEPTH') + 2)
    expect(validateReviewStageRequest({ ...CONTACTS_FIXTURE.stageRequest, candidateChange: JSON.parse(deep) }, ctx).ok).toBe(false)
    const reply = {
      ok: false,
      status: 'refused',
      refusal: { name: 'InvalidArgument', field: '/x', detail: 'Bearer secret /home/user/My Documents/x.ts' },
      correlationId: 'corr-00000001'
    }
    const parsed = validateReviewStageReply(reply, ctx, { correlationId: 'corr-00000001' })
    expect(parsed.ok).toBe(true)
    if (parsed.ok && !parsed.value.ok) {
      expect(parsed.value.refusal.correlationId).toBe('corr-00000001')
      expect(parsed.value.refusal.detail).not.toContain('secret')
      expect(parsed.value.refusal.detail).not.toContain('/home/user')
    }
    expect(refusalName(validateReviewStageReply({ ...reply, refusal: { ...reply.refusal, name: 'NotReal' } }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validateReviewStageReply({ ...reply, correlationId: 'bad' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReviewBulkSnapshot({ filter: {} }, ctx))).toBe('MissingField')
  })
})

describe('logging and validation hardening', () => {
  it('redacts nested secrets/paths, restricts keys, redacts all fields and emits fallback records', () => {
    const nested = redactDetail({ token: 'abc', nested: { secret: 's', path: '/home/user/My Documents/a.ts' } }, 512)
    expect(nested).not.toContain('abc')
    expect(nested).not.toContain('/home/user')
    expect(nested).not.toContain('My Documents')
    const path = redactDetail('see file:///tmp/a b.ts and C:\\Users\\me\\a.ts and ~/x.ts', 512)
    expect(path).not.toContain('/tmp')
    expect(path).not.toContain('C:')
    expect(path).not.toContain('~/')
    const record = redactRecord({
      level: 'warn',
      subsystem: 'shared-contracts',
      event: 'Bearer evt-secret',
      operation: 'op',
      correlationId: 'corr-00000001',
      at: '2026-01-01T00:00:00Z',
      subject: 'token=abc',
      extra: 'escape',
      detail: { token: 'abc' } as never
    } as never)
    expect(record.event).not.toContain('evt-secret')
    expect(record.subject).not.toContain('abc')
    expect((record as unknown as Record<string, unknown>).extra).toBeUndefined()
    const fallback = redactRecord({ level: 'bogus' } as never)
    expect(fallback.refusal).toBe('InternalError')
    expect(fallback.level).toBe('warn')
    const sinkRecords: unknown[] = []
    expect(() => emitRefusal({ write: (r) => sinkRecords.push(r) }, 'shared-contracts', 'e', 'o', null as never, clock)).not.toThrow()
    expect(sinkRecords.length).toBe(1)
    expect(() => emitInfo({ write: () => {} }, 'shared-contracts', 'e', 'o', null as never, { now: () => { throw new Error('clock') } })).not.toThrow()
    expect(redactReviewCommentForLog(null as never)).toBe('')
  })

  it('rejects prototype-chain keys in closed objects and unions', () => {
    const input = JSON.parse('{"name":"x","__proto__":{"polluted":true}}')
    expect(refusalName(validateClosedObject({ name: { type: 'string', required: true } }, input, ctx))).toBe('UnknownField')
    const union = { payload: JSON.parse('{"kind":"toString","name":"x"}') }
    const schema = {
      payload: { type: 'union', discriminator: 'kind', required: true, variants: { a: { kind: { type: 'string' }, name: { type: 'string' } } } }
    } as never
    expect(refusalName(validateClosedObject(schema, union, ctx))).toBe('ValueOutOfRange')
    const ownConstructor = JSON.parse('{"name":"x","constructor":1}')
    expect(refusalName(validateClosedObject({ name: { type: 'string', required: true } }, ownConstructor, ctx))).toBe('UnknownField')
  })

  it('applies canonical ID/path refusals and Unicode checks', () => {
    expect(refusalName(validateId('correlation', 'x'.repeat(129), ctx))).toBe('InvalidArgument')
    expect(refusalName(validateId('correlation', 'bad id', ctx))).toBe('InvalidArgument')
    expect(refusalName(validateProjectPath('a'.repeat(limitValue('MAX_PATH_CHARS') + 1), ctx))).toBe('PathInvalid')
    expect(refusalName(validateProjectPath('bad\uD800path', ctx))).toBe('PathInvalid')
    expect(refusalName(validateIsoUtc('2026-02-30T00:00:00Z', ctx))).toBe('InvalidArgument')
    expect(validateIsoUtc('2026-01-01T00:00:00Z', ctx).ok).toBe(true)
    expect(refusalName(validateIsoUtc('2026-01-01T00:00:00+01:00', ctx))).toBe('InvalidArgument')
  })

  it('exports canonical AI tier order, resolves limits safely and refuses unknown names totally', () => {
    expect(AI_TIER_ORDER).toEqual(['none', 'non-generative', 'non-code', 'full'])
    expect(requireAiTier('none', 'non-generative', ctx, 'emerald.search.semantic')).toMatchObject({
      ok: false,
      refusal: { name: 'AiTierDenied' }
    })
    expect(resolveLimit('MAX_PENDING_REVIEWS')).toEqual({ ok: true, value: 100 })
    expect(resolveLimit('NOT_A_LIMIT')).toMatchObject({ ok: false, name: 'SchemaMismatch', field: '/limit' })
    const nullProto = Object.create(null)
    const out = refuse(nullProto as never, ctx)
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.refusal.name).toBe('SchemaMismatch')
      expect(out.refusal.correlationId).toBe('corr-00000001')
    }
  })

  it('validates SaveFileInput including exact MAX_TOOL_ARG_BYTES boundary', () => {
    const base = {
      correlationId: 'corr-00000001',
      projectId: 'prj-emerald',
      path: 'src/app/index.ts',
      baseRevision: 1,
      operations: [{ baseRevision: 1, path: 'src/app/index.ts' }]
    }
    expect(validateSaveFileInput(base, ctx).ok).toBe(true)
    expect(refusalName(validateSaveFileInput({ ...base, correlationId: undefined }, ctx))).toBe('MissingField')
    expect(refusalName(validateSaveFileInput({ ...base, authority: 'admin' }, ctx))).toBe('UnknownField')
    expect(refusalName(validateSaveFileInput({ ...base, baseRevision: '0' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateSaveFileInput({ ...base, operations: [] }, ctx))).toBe('InvalidArgument')
    const big = { ...base, operations: [{ baseRevision: 1, title: 'x'.repeat(limitValue('MAX_TOOL_ARG_BYTES')) }] }
    expect(refusalName(validateSaveFileInput(big, ctx))).toBe('OversizeInput')
  })

  it('redacts multi-word/Basic/cookie secrets', () => {
    const red = redactDetail('Authorization: Basic dXNlcjpwYXNz; password: correct horse battery; cookie: a=1; b=2', 512)
    expect(red).not.toContain('dXNlcjpwYXNz')
    expect(red).not.toContain('horse')
    expect(red).not.toContain('a=1')
    expect(red).not.toContain('b=2')
  })

  it('rejects malformed/oversize stage refusal detail and highlights bounds', () => {
    const baseReply = {
      ok: false,
      status: 'refused',
      refusal: { name: 'InvalidArgument', detail: 123 },
      correlationId: 'corr-00000001'
    }
    expect(refusalName(validateReplyForExpiry(baseReply, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReplyForExpiry({ ...baseReply, refusal: { name: 'InvalidArgument', detail: 'x'.repeat(limitValue('MAX_LOG_DETAIL_CHARS') + 1) } }, ctx))).toBe('OversizeInput')
    const stageResultBase = {
      status: 'review-required',
      reviewId: 'rev-0123456789abcdef',
      highlights: [],
      targets: [CONTACTS_FIXTURE.target]
    }
    expect(refusalName(validateReviewStageResult(stageResultBase, ctx))).toBe('InvalidArgument')
    const withEmptyRanges = { ...stageResultBase, highlights: [{ documentId: 'doc-1', ranges: [] }] }
    expect(refusalName(validateReviewStageResult(withEmptyRanges, ctx))).toBe('InvalidArgument')
  })

  it('validates review policy deep parity and metadata allow-list', () => {
    const policy = { ...CONTACTS_FIXTURE.reviewPolicy }
    expect(validateReviewPolicy(policy, ctx).ok).toBe(true)
    expect(refusalName(validateReviewPolicy({ ...policy, queuePane: { ...policy.queuePane, filters: ['agent'] } }, ctx))).toBe('SchemaMismatch')
    expect(refusalName(validateReviewPolicy({ ...policy, enabled: 'yes' }, ctx))).toBe('InvalidArgument')
    expect(validateReviewPolicy({ ...policy, enabled: false }, ctx).ok).toBe(true)
    expect(refusalName(validateReviewFilter({ metadataSearch: 'sourceText:secret' }, ctx))).toBe('InvalidArgument')
  })

  it('enforces authority role/session canonical formats and default reply expiry', () => {
    const caller = { transport: 'window', roles: ['admin'], kind: 'human' as const, origin: 'human' as const, principal: 'prin-1', sessionId: 'sess-1', correlationId: 'corr-00000001' }
    expect(refusalName(requireReviewActionAuthority({ ...caller, roles: ['admin', 'operator'] }, 'approve'))).toBe('NotAuthorized')
    expect(refusalName(requireReviewActionAuthority({ ...caller, roles: ['admin', 'admin'] }, 'approve'))).toBe('NotAuthorized')
    expect(refusalName(requireReviewActionAuthority({ ...caller, sessionId: 'bad session' }, 'approve'))).toBe('NotAuthorized')
    expect(refusalName(requireReviewActionAuthority({ ...caller, principal: 'p'.repeat(129) }, 'approve'))).toBe('NotAuthorized')
    const future = new Date(Date.now() + 60_000).toISOString()
    const success = {
      ok: true,
      status: 'review-required',
      reviewId: 'rev-0123456789abcdef',
      highlights: CONTACTS_FIXTURE.highlights,
      targets: [CONTACTS_FIXTURE.target],
      expiresAt: future,
      correlationId: 'corr-00000001'
    }
    expect(validateReplyForExpiry(success, ctx).ok).toBe(true)
    const farFuture = new Date(Date.now() + limitValue('MAX_PENDING_REVIEW_AGE_MS') + 60_000).toISOString()
    expect(refusalName(validateReplyForExpiry({ ...success, expiresAt: farFuture }, ctx))).toBe('ValueOutOfRange')
  })

  it('throws typed error for unknown limitValue key', () => {
    expect(() => limitValue('NOT_A_LIMIT')).toThrow(/unknown canonical limit/)
  })
})
