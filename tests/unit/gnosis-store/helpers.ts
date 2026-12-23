import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString, computePolicyDigest } from '../../../src/shared/emerald/canonical-json.js'

export const clock = { now: () => '2026-01-01T00:00:00.000Z' }
export const nowMs = Date.parse(clock.now())
export const corr = 'corr-00000001'

export const hostKeys = generateKeyPairSync('ed25519')
export const hostPrivate = hostKeys.privateKey
export const hostPublicPem = hostKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
export const host2Keys = generateKeyPairSync('ed25519')
export const host2PublicPem = host2Keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
export const controlKeys = generateKeyPairSync('ed25519')
export const controlPublicPem = controlKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

export const vector = CONTRACTS.capabilityValidation.sharedTestVectors
export const policy = { ...vector.policy, allowedModules: [...vector.policy.allowedModules] }
const pd = computePolicyDigest(policy, { correlationId: corr })
if (!pd.ok) throw new Error('policy digest failed')
export const policyDigestValue = pd.value

export function signToken(header: Record<string, unknown>, payload: Record<string, unknown>, privateKey: typeof hostPrivate): string {
  const h = Buffer.from(canonicalJsonString(header), 'utf8').toString('base64url')
  const p = Buffer.from(canonicalJsonString(payload), 'utf8').toString('base64url')
  const sig = sign(null, Buffer.from(`${h}.${p}`, 'utf8'), privateKey).toString('base64url')
  return `${h}.${p}.${sig}`
}

export function capabilityPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    aud: 'emerald-gnosis',
    scope: 'emerald-store:gnosis',
    sub: 'principal-admin',
    module: 'emerald-editor',
    roles: ['admin'],
    kind: 'human',
    transport: 'window',
    sessionId: 'session-1',
    iat: nowMs,
    exp: nowMs + 300000,
    jti: randomBytes(16).toString('hex'),
    kid: 'host-1',
    ...overrides
  }
}

export function capabilityToken(overrides: Record<string, unknown> = {}, key: typeof hostPrivate = hostPrivate): string {
  const payload = capabilityPayload(overrides)
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k]
  return signToken({ alg: 'Ed25519', kid: payload.kid }, payload, key)
}

export function controlAuthToken(connNonce: string, overrides: Record<string, unknown> = {}, jti = randomBytes(16).toString('hex')): string {
  return signToken(
    { alg: 'Ed25519', kid: 'control-1' },
    { v: 1, typ: 'control', aud: 'provident-control', scope: 'service-control', sub: 'host', connNonce, iat: nowMs, exp: nowMs + 300000, jti, kid: 'control-1', ...overrides },
    controlKeys.privateKey
  )
}
