import { describe, expect, it } from 'vitest'
import { SHARED_TEST_VECTORS, limitValue } from '../../../src/shared/emerald/canonical.js'
import {
  computePolicyDigest,
  validateCapabilityPolicyRequest,
  verifySharedTestVector
} from '../../../src/shared/emerald/canonical-json.js'
import {
  validateBridgeControlAck,
  validateBridgeControlMessage,
  validateCapabilityClaims,
  validateCapabilityPolicySnapshot,
  validateCapabilityToken,
  validateControlCapabilityClaims
} from '../../../src/shared/emerald/capability.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001' }
const vector = SHARED_TEST_VECTORS
const now = vector.payload.iat
const validPolicy = {
  audience: vector.policy.audience,
  scope: vector.policy.scope,
  allowedModules: [...vector.policy.allowedModules].sort(),
  keyIdRef: vector.policy.keyIdRef
}

describe('capability policy', () => {
  it('validates the closed manifest policy request', () => {
    expect(validateCapabilityPolicyRequest({ audience: 'a', scope: 's', keyIdRef: 'k' }, ctx).ok).toBe(true)
    expect(refusalName(validateCapabilityPolicyRequest({ audience: 'a', scope: 's' }, ctx))).toBe('MissingField')
    expect(refusalName(validateCapabilityPolicyRequest({ audience: 'a', scope: 's', keyIdRef: 'k', allowedModules: [] }, ctx))).toBe('UnknownField')
    expect(refusalName(validateCapabilityPolicyRequest({ audience: 'a', scope: 's', keyIdRef: 'k', policyDigest: 'x' }, ctx))).toBe('UnknownField')
    expect(refusalName(validateCapabilityPolicyRequest({ audience: 1, scope: 's', keyIdRef: 'k' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateCapabilityPolicyRequest({ audience: 'a'.repeat(129), scope: 's', keyIdRef: 'k' }, ctx))).toBe('OversizeInput')
  })

  it('validates the service policy snapshot and digest', () => {
    const digest = computePolicyDigest(validPolicy, ctx)
    expect(digest.ok).toBe(true)
    if (!digest.ok) return
    const snapshot = {
      ...validPolicy,
      policyDigest: digest.value,
      approvedAt: '2026-01-01T00:00:00Z',
      approvedBy: 'admin-1'
    }
    expect(validateCapabilityPolicySnapshot(snapshot, ctx).ok).toBe(true)
    expect(refusalName(validateCapabilityPolicySnapshot({ ...snapshot, policyDigest: '0'.repeat(64) }, ctx))).toBe('ApprovalRequired')
    expect(refusalName(validateCapabilityPolicySnapshot({ ...snapshot, allowedModules: [...validPolicy.allowedModules].reverse() }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateCapabilityPolicySnapshot({ ...snapshot, allowedModules: Array.from({ length: limitValue('MAX_POLICY_MODULES') + 1 }, (_, i) => `m-${i}`) }, ctx))).toBe('OversizeInput')
    expect(refusalName(computePolicyDigest({ audience: 'a', scope: 's', keyIdRef: 'k' }, ctx))).toBe('InvalidArgument')
  })

  it('exposes policy limits and verifies the shared vector including Ed25519 signature', () => {
    expect(limitValue('MAX_POLICY_MODULES')).toBe(64)
    expect(verifySharedTestVector({ header: vector.header, payload: vector.payload, policy: vector.policy, vector })).toEqual({ ok: true, value: true })
    const forgedSig = Buffer.alloc(64, 1).toString('base64url')
    const tampered = { ...vector, signatureBase64url: forgedSig, token: `${vector.signingInput}.${forgedSig}` }
    const result = verifySharedTestVector({ header: vector.header, payload: vector.payload, policy: vector.policy, vector: tampered })
    expect(refusalName(result)).toBe('SchemaMismatch')
    expect(!result.ok && result.refusal.field).toBe('/signature')
  })
})

describe('capability token and claims', () => {
  it('accepts the canonical claim set and enforces time predicates', () => {
    expect(validateCapabilityClaims(vector.payload, ctx, { now }).ok).toBe(true)
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, exp: now }, ctx, { now }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, exp: vector.payload.iat - 1 }, ctx, { now }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, exp: vector.payload.iat + limitValue('MAX_CAPABILITY_TTL_MS') + 1 }, ctx, { now }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, iat: now + limitValue('MAX_CLOCK_SKEW_MS') + 1, exp: now + limitValue('MAX_CLOCK_SKEW_MS') + limitValue('MAX_CAPABILITY_TTL_MS') }, ctx, { now }))).toBe('Unauthenticated')
    expect(validateCapabilityClaims({ ...vector.payload, iat: now - 60000, exp: now + 1000 }, ctx, { now }).ok).toBe(true)
  })

  it('enforces closed claims, roles and module grammar', () => {
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, extra: 1 }, ctx, { now }))).toBe('UnknownField')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, roles: ['operator'] }, ctx, { now }))).toBe('ValueOutOfRange')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, kind: 'agent', roles: ['admin'] }, ctx, { now }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, module: 'Bad.Name' }, ctx, { now }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityClaims({ ...vector.payload, aud: 'wrong' }, ctx, { now, allowedModules: ['emerald-editor'] }))).toBeUndefined()
    expect(validateCapabilityClaims(vector.payload, ctx, { now, allowedModules: ['emerald-editor'] }).ok).toBe(true)
    expect(refusalName(validateCapabilityClaims(vector.payload, ctx, { now, allowedModules: ['emerald-refactor'] }))).toBe('Unauthenticated')
  })

  it('checks token size before decode/parse and validates the canonical token', () => {
    expect(validateCapabilityToken(vector.token, ctx, {
      now,
      expectedAudience: vector.payload.aud,
      expectedScope: vector.payload.scope,
      keys: [{ kid: vector.header.kid, publicKey: vector.verificationPublicKeyPem }]
    }).ok).toBe(true)
    const oversize = 'a'.repeat(limitValue('MAX_CAPABILITY_TOKEN_BYTES') + 1)
    const overResult = validateCapabilityToken(oversize, ctx, { now })
    expect(refusalName(overResult)).toBe('Unauthenticated')
    expect(!overResult.ok && overResult.refusal.detail).toContain('MAX_CAPABILITY_TOKEN_BYTES')
    const exactInvalid = 'a'.repeat(limitValue('MAX_CAPABILITY_TOKEN_BYTES'))
    const exactResult = validateCapabilityToken(exactInvalid, ctx, { now })
    expect(refusalName(exactResult)).toBe('Unauthenticated')
    expect(!exactResult.ok && exactResult.refusal.detail).not.toContain('MAX_CAPABILITY_TOKEN_BYTES')
  })

  it('rejects forged signatures, wrong audience/scope, replay and revocation', () => {
    const baseOpts = {
      now,
      expectedAudience: vector.payload.aud,
      expectedScope: vector.payload.scope,
      keys: [{ kid: vector.header.kid, publicKey: vector.verificationPublicKeyPem }]
    }
    expect(validateCapabilityToken(vector.token, ctx, baseOpts).ok).toBe(true)
    const parts = vector.token.split('.')
    const forgedSig = Buffer.alloc(64, 1).toString('base64url')
    const forgedToken = `${parts[0]}.${parts[1]}.${forgedSig}`
    expect(refusalName(validateCapabilityToken(forgedToken, ctx, baseOpts))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, expectedAudience: 'wrong' }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, expectedScope: 'wrong' }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, keys: [] }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, keys: [{ ...baseOpts.keys[0]!, retired: true }] }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, keys: [{ ...baseOpts.keys[0]!, notAfter: '2026-01-01T00:00:00Z' }] }))).toBe('Unauthenticated')
    const replay = new Set<string>()
    expect(validateCapabilityToken(vector.token, ctx, { ...baseOpts, replay }).ok).toBe(true)
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, replay }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, revoked: { jtis: [vector.payload.jti] } }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, revoked: { principals: [vector.payload.sub] } }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, revoked: { modules: [vector.payload.module] } }))).toBe('Unauthenticated')
    expect(refusalName(validateCapabilityToken(vector.token, ctx, { ...baseOpts, revoked: { sessions: [vector.payload.sessionId] } }))).toBe('Unauthenticated')
    // non-canonical base64url padding is refused before claims
    expect(refusalName(validateCapabilityToken(`${parts[0]}=.${parts[1]}.${parts[2]}`, ctx, baseOpts))).toBe('Unauthenticated')
  })

  it('validates the separate control capability claims and control messages', () => {
    const control = {
      v: 1,
      typ: 'control',
      aud: 'provident-control',
      scope: 'service-control',
      sub: 'host',
      connNonce: '0123456789abcdef0123456789abcdef',
      iat: now,
      exp: now + 300000,
      jti: 'fedcba9876543210fedcba9876543210',
      kid: 'control-1'
    }
    expect(validateControlCapabilityClaims(control, ctx, { now }).ok).toBe(true)
    expect(refusalName(validateControlCapabilityClaims({ ...control, connNonce: 'f'.repeat(32) }, ctx, { now, connNonce: control.connNonce }))).toBe('Unauthenticated')
    expect(refusalName(validateControlCapabilityClaims({ ...control, exp: now }, ctx, { now }))).toBe('Unauthenticated')
    expect(validateBridgeControlMessage({ seq: 1, op: 'provisionKey', kid: 'k1', alg: 'Ed25519', publicKey: 'PEM', notBefore: '2026-01-01T00:00:00Z' }, ctx).ok).toBe(true)
    expect(validateBridgeControlMessage({ seq: 2, op: 'overlapKey', kid: 'k1', overlapUntil: '2026-01-01T01:00:00Z' }, ctx).ok).toBe(true)
    expect(validateBridgeControlMessage({ seq: 3, op: 'retireKey', kid: 'k1' }, ctx).ok).toBe(true)
    expect(validateBridgeControlMessage({ seq: 4, op: 'revoke', subject: { kind: 'principal', value: 'p1' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T01:00:00Z' }, ctx).ok).toBe(true)
    expect(validateBridgeControlMessage({ seq: 5, op: 'controlAuth', capability: 'cap' }, ctx).ok).toBe(true)
    const digest = computePolicyDigest(validPolicy, ctx)
    expect(digest.ok).toBe(true)
    if (digest.ok) {
      expect(validateBridgeControlMessage({ seq: 6, op: 'policyUpdate', policyDigest: digest.value, ...validPolicy }, ctx).ok).toBe(true)
      expect(refusalName(validateBridgeControlMessage({ seq: 6, op: 'policyUpdate', policyDigest: '0'.repeat(64), ...validPolicy }, ctx))).toBe('ApprovalRequired')
    }
    const huge = 'x'.repeat(limitValue('MAX_CONTROL_MESSAGE_BYTES') + 1)
    expect(refusalName(validateBridgeControlMessage(huge, ctx))).toBe('OversizeInput')
    expect(refusalName(validateBridgeControlMessage({ seq: 0, op: 'retireKey', kid: 'k' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateBridgeControlMessage({ seq: 1, op: 'retireKey', kid: 'k', extra: 1 }, ctx))).toBe('UnknownField')
    expect(validateBridgeControlAck({ seq: 1, applied: true }, ctx).ok).toBe(true)
    expect(refusalName(validateBridgeControlAck({ seq: 1, applied: true, error: 'NotReal' }, ctx))).toBe('ValueOutOfRange')
  })
})
