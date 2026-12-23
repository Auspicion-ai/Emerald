import { describe, expect, it } from 'vitest'
import {
  AUTHORSHIP_MAPPING,
  CONTRACTS,
  REFUSAL_NAMES,
  SHARED_TEST_VECTORS,
  limitValue,
  refusalMeta
} from '../../../src/shared/emerald/canonical.js'
import {
  base64urlNoPad,
  canonicalJsonString,
  canonicalJsonStringify,
  capabilitySigningInput,
  computePolicyDigest,
  parseStructuredValue,
  verifySharedTestVector
} from '../../../src/shared/emerald/canonical-json.js'
import { mapAuthorship } from '../../../src/shared/emerald/result.js'

const ctx = { correlationId: 'corr-00000001' }

describe('canonical loaders', () => {
  it('loads canonical single sources and pins foundation 0.5.0', () => {
    expect(CONTRACTS.foundation.hostRange).toBe('^0.5.0')
    expect(CONTRACTS.foundation.hostCapabilityMinVersion).toContain('0.5.0')
    expect(REFUSAL_NAMES).toContain('Unauthenticated')
    expect(refusalMeta('Unauthenticated')?.logLevel).toBe('warn')
    expect(limitValue('MAX_POLICY_MODULES')).toBe(64)
    expect(limitValue('MAX_CAPABILITY_TOKEN_BYTES')).toBe(8192)
  })

  it('keeps every authorshipMapping row a valid role array with agent empty', () => {
    expect(AUTHORSHIP_MAPPING.length).toBeGreaterThan(0)
    for (const row of AUTHORSHIP_MAPPING) {
      expect(Array.isArray(row.roles)).toBe(true)
      if (row.kind === 'agent') expect(row.roles).toEqual([])
      else expect(row.roles.length).toBeGreaterThan(0)
      for (const r of row.roles) expect(['admin', 'user', 'guest']).toContain(r)
    }
  })
})

describe('mapAuthorship canonical parity', () => {
  it('maps agent with empty roles over stdio/http to Agent', () => {
    expect(mapAuthorship({ kind: 'agent', roles: [], transport: 'stdio' }).ok).toBe(true)
    expect(mapAuthorship({ kind: 'agent', roles: [], transport: 'http' }).ok).toBe(true)
    if (mapAuthorship({ kind: 'agent', roles: [], transport: 'stdio' }).ok) {
      expect(mapAuthorship({ kind: 'agent', roles: [], transport: 'stdio' })).toEqual({ ok: true, value: 'Agent' })
    }
  })

  it('refuses non-empty agent roles and signed operator role', () => {
    expect(mapAuthorship({ kind: 'agent', roles: ['admin'], transport: 'http' }).ok).toBe(false)
    expect(mapAuthorship({ kind: 'human', roles: ['operator'], transport: 'window' }).ok).toBe(false)
  })

  it('applies admin > user > guest precedence and transport rows', () => {
    const admin = mapAuthorship({ kind: 'human', roles: ['user', 'admin'], transport: 'window' })
    expect(admin).toEqual({ ok: true, value: 'Operator' })
    expect(mapAuthorship({ kind: 'human', roles: ['admin'], transport: 'http' })).toEqual({ ok: true, value: 'Operator' })
    expect(mapAuthorship({ kind: 'human', roles: ['admin'], transport: 'stdio' })).toEqual({ ok: true, value: 'Operator' })
    expect(mapAuthorship({ kind: 'human', roles: ['user'], transport: 'window' })).toEqual({ ok: true, value: 'User' })
    expect(mapAuthorship({ kind: 'human', roles: ['guest'], transport: 'http' })).toEqual({ ok: true, value: 'User' })
    expect(mapAuthorship({ kind: 'human', roles: ['guest'], transport: 'stdio' }).ok).toBe(false)
    expect(mapAuthorship({ kind: 'human', roles: ['admin'], transport: 'mcp' }).ok).toBe(false)
  })
})

describe('canonical JSON, Base64url, policy digest and shared vector', () => {
  it('serializes sorted compact JSON and refuses invalid values', () => {
    expect(canonicalJsonString({ b: 1, a: { d: [2, 1], c: true } })).toBe('{"a":{"c":true,"d":[2,1]},"b":1}')
    expect(canonicalJsonStringify({ b: 1, a: 2 }, ctx)).toEqual({ ok: true, value: '{"a":2,"b":1}' })
    expect(canonicalJsonStringify({ a: Number.NaN }, ctx).ok).toBe(false)
    expect(canonicalJsonStringify({ a: undefined }, ctx).ok).toBe(false)
    expect(canonicalJsonStringify({ ['__proto__']: {} }, ctx).ok).toBe(false)
  })

  it('parses structured JSON rejecting duplicates, forbidden keys and depth', () => {
    expect(parseStructuredValue('{"a":1}', ctx)).toEqual({ ok: true, value: { a: 1 } })
    expect(parseStructuredValue('{"a":1,"a":2}', ctx).ok).toBe(false)
    expect(parseStructuredValue('{"__proto__":{"x":1}}', ctx).ok).toBe(false)
    expect(parseStructuredValue('{"constructor":1}', ctx).ok).toBe(false)
    const deep = '['.repeat(limitValue('MAX_BLOCK_DEPTH') + 2) + ']'.repeat(limitValue('MAX_BLOCK_DEPTH') + 2)
    expect(parseStructuredValue(deep, ctx).ok).toBe(false)
  })

  it('computes the published shared test vector byte-for-byte', () => {
    const v = SHARED_TEST_VECTORS
    const result = verifySharedTestVector({
      header: v.header,
      payload: v.payload,
      policy: v.policy,
      vector: v
    })
    expect(result).toEqual({ ok: true, value: true })
    expect(capabilitySigningInput(canonicalJsonString(v.header), canonicalJsonString(v.payload))).toBe(v.signingInput)
    expect(base64urlNoPad(v.headerCanonicalJson)).toBe(v.headerBase64url)
    expect(computePolicyDigest(v.policy, ctx)).toEqual({ ok: true, value: v.policyDigest })
  })

  it('has unique canonical refusal and limit censuses', () => {
    const refusals = REFUSAL_NAMES
    expect(new Set(refusals).size).toBe(refusals.length)
    expect(limitValue('MAX_PENDING_REVIEWS')).toBe(100)
    expect(limitValue('MAX_REVIEW_COMMENT_CHARS')).toBe(1000)
    expect(limitValue('MAX_GRAPH_PAYLOAD_BYTES')).toBe(1048576)
    expect(limitValue('MAX_TOOL_ARG_BYTES')).toBe(1048576)
  })
})
