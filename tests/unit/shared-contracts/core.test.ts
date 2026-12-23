import { describe, expect, it } from 'vitest'
import { requireAiTier, validateAiTier } from '../../../src/shared/emerald/ai-tier.js'
import { emitInfo, emitRefusal, redactDetail } from '../../../src/shared/emerald/log.js'
import { compareBulkReviewOrder, comparePath, sortBulkReviewItems } from '../../../src/shared/emerald/ordering.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import {
  isPlainObject,
  parseStructuredValue,
  rejectTransportKeys,
  validateClosedObject,
  validateId,
  validateProjectPath
} from '../../../src/shared/emerald/validate.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001' }
const clock = { now: () => '2026-01-01T00:00:00.000Z' }

describe('result and AI tiers', () => {
  it('constructs canonical outcomes and refuses unknown names', () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 })
    const r = refuse('InvalidArgument', ctx, { field: '/x' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.refusal.name).toBe('InvalidArgument')
    const unknown = refuse('NotARealRefusal' as never, ctx)
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.refusal.name).toBe('SchemaMismatch')
  })

  it('validates AI tiers and enforces minAiTier', () => {
    expect(validateAiTier('full', ctx)).toEqual({ ok: true, value: 'full' })
    expect(refusalName(validateAiTier(1, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateAiTier('turbo', ctx))).toBe('ValueOutOfRange')
    expect(requireAiTier('none', null, ctx)).toEqual({ ok: true, value: true })
    expect(requireAiTier('non-code', 'non-generative', ctx)).toEqual({ ok: true, value: true })
    expect(refusalName(requireAiTier('none', 'non-generative', ctx))).toBe('AiTierDenied')
  })
})

describe('validation primitives', () => {
  it('validates closed objects with canonical refusals', () => {
    const schema = {
      name: { type: 'string', required: true, min: 1, max: 4 },
      count: { type: 'number', required: false, min: 0, max: 10 }
    } as const
    expect(validateClosedObject(schema, { name: 'abc', count: 2 }, ctx)).toEqual({ ok: true, value: { name: 'abc', count: 2 } })
    expect(refusalName(validateClosedObject(schema, { name: 'abc', extra: 1 }, ctx))).toBe('UnknownField')
    expect(refusalName(validateClosedObject(schema, {}, ctx))).toBe('MissingField')
    expect(refusalName(validateClosedObject(schema, { name: 'a'.repeat(5) }, ctx))).toBe('OversizeInput')
    expect(refusalName(validateClosedObject(schema, { name: 'abc', count: 1.5 }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateClosedObject(schema, { name: 'abc', count: 20 }, ctx))).toBe('ValueOutOfRange')
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject(new Date())).toBe(false)
  })

  it('validates ids, paths, structured values and rejects transport keys in args', () => {
    expect(validateId('review', 'rev-0123456789abcdef', ctx).ok).toBe(true)
    expect(validateId('project', 'prj-emerald', ctx).ok).toBe(true)
    expect(validateId('review', 'bad', ctx).ok).toBe(false)
    expect(validateProjectPath('src/app/index.ts', ctx)).toEqual({ ok: true, value: 'src/app/index.ts' })
    expect(refusalName(validateProjectPath('../x', ctx))).toBe('PathInvalid')
    expect(refusalName(validateProjectPath('/abs', ctx))).toBe('PathInvalid')
    expect(refusalName(validateProjectPath('a/b\\c', ctx))).toBe('PathInvalid')
    expect(parseStructuredValue('{"a":1}', ctx)).toEqual({ ok: true, value: { a: 1 } })
    expect(refusalName(rejectTransportKeys({ caller: 'x' }, ctx))).toBe('UnknownField')
    expect(rejectTransportKeys({ title: 'ok' }, ctx)).toEqual({ ok: true, value: true })
  })
})

describe('logging redaction and ordering', () => {
  it('redacts secrets/paths and truncates detail', () => {
    const out = redactDetail('Bearer abc.def.ghi /home/user/private/file.ts token=abcd', 200)
    expect(out).not.toContain('abc.def.ghi')
    expect(out).not.toContain('/home/user')
    expect(out).not.toContain('token=abcd')
    expect(out).toContain('<redacted>')
    expect(out).toContain('<redacted-path>')
    expect(redactDetail('x'.repeat(2000), 50).length).toBeLessThanOrEqual(50)
  })

  it('emitRefusal/emitInfo write structured redacted records and contain sink failures', () => {
    const records: unknown[] = []
    const sink = { write: (r: unknown) => records.push(r) }
    const refused = refuse('InvalidArgument', ctx, { field: '/x', detail: 'Bearer secret' })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      emitRefusal(sink, 'shared-contracts', 'validation.refused', 'test', refused.refusal, clock)
    }
    emitInfo(sink, 'shared-contracts', 'test.info', 'test', ctx, clock, { subject: 'ok' })
    expect(records.length).toBe(2)
    const first = records[0] as Record<string, unknown>
    expect(first.level).toBe('warn')
    expect(first.refusal).toBe('InvalidArgument')
    expect(String(first.detail)).toContain('<redacted>')
    expect(records[1]).toMatchObject({ level: 'info', subsystem: 'shared-contracts' })
    expect(() => emitInfo({ write: () => { throw new Error('sink') } }, 'shared-contracts', 'x', 'op', ctx, clock)).not.toThrow()
  })

  it('orders paths and bulk review items deterministically', () => {
    expect(comparePath('a/b', 'a/c')).toBeLessThan(0)
    const ordered = sortBulkReviewItems([
      { projectId: 'prj-b', reviewId: 'rev-2' },
      { projectId: 'prj-a', reviewId: 'rev-z' },
      { projectId: 'prj-a', reviewId: 'rev-a' }
    ])
    expect(ordered.map((x) => `${x.projectId}/${x.reviewId}`)).toEqual(['prj-a/rev-a', 'prj-a/rev-z', 'prj-b/rev-2'])
    expect(compareBulkReviewOrder({ projectId: 'a', reviewId: 'b' }, { projectId: 'a', reviewId: 'c' })).toBeLessThan(0)
  })
})
