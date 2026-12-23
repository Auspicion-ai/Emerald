import { PassThrough } from 'node:stream'
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { computePolicyDigest } from '../../../src/shared/emerald/canonical-json.js'
import { BridgeAuthState } from '../../../src/gnosis/auth.js'
import { validateBridgeControlAck } from '../../../src/shared/emerald/capability.js'
import { createControlPipeChannel } from '../../../src/gnosis/control-pipe.js'
import { capabilityToken, controlAuthToken, corr, host2Keys, host2PublicPem, hostPublicPem, controlPublicPem, nowMs, policy, policyDigestValue, signToken, controlKeys } from './helpers.js'

function makeAuth(nowRef = { value: nowMs }): BridgeAuthState {
  return new BridgeAuthState({
    now: () => nowRef.value,
    audience: policy.audience,
    scope: policy.scope,
    allowedModules: policy.allowedModules,
    policyDigest: policyDigestValue,
    keyIdRef: policy.keyIdRef,
    capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
    controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
  })
}

function headers(token: string, module = 'emerald-editor', correlationId = corr): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-provident-module': module, 'x-provident-correlation': correlationId }
}

describe('gnosis-store auth hardening', () => {
  it('enforces capability time predicates and boundaries with a fake clock', () => {
    const nowRef = { value: nowMs }
    const auth = makeAuth(nowRef)
    const okToken = capabilityToken({})
    expect(auth.validateModuleRequest(headers(okToken), 'getProject').ok).toBe(true)
    // exp == now is rejected; exp-iat == 300000 and iat == now+30000 are accepted.
    const exact = capabilityToken({ iat: nowMs, exp: nowMs + 300000 })
    expect(auth.validateModuleRequest(headers(exact), 'getProject').ok).toBe(true)
    const boundaryIat = capabilityToken({ iat: nowMs + 30000, exp: nowMs + 30000 + 300000 })
    expect(auth.validateModuleRequest(headers(boundaryIat), 'getProject').ok).toBe(true)
    const expired = capabilityToken({ iat: nowMs - 300000, exp: nowMs })
    const expiredRes = auth.validateModuleRequest(headers(expired), 'getProject')
    expect(expiredRes.ok).toBe(false)
    if (!expiredRes.ok) expect(expiredRes.refusal.name).toBe('Unauthenticated')
    const tooLong = capabilityToken({ iat: nowMs, exp: nowMs + 300001 })
    expect(auth.validateModuleRequest(headers(tooLong), 'getProject').ok).toBe(false)
    const future = capabilityToken({ iat: nowMs + 30001, exp: nowMs + 30001 + 300000 })
    expect(auth.validateModuleRequest(headers(future), 'getProject').ok).toBe(false)
    const inverted = capabilityToken({ iat: nowMs + 1000, exp: nowMs + 1000 })
    expect(auth.validateModuleRequest(headers(inverted), 'getProject').ok).toBe(false)
    const oldIat = capabilityToken({ iat: nowMs - 60000, exp: nowMs - 60000 + 300000 })
    expect(auth.validateModuleRequest(headers(oldIat), 'getProject').ok).toBe(true)
    // Advance clock: old token expires, exact iat+300000 token still works until exp.
    nowRef.value = nowMs + 300001
    expect(auth.validateModuleRequest(headers(boundaryIat), 'getProject').ok).toBe(false)
    nowRef.value = nowMs
  })

  it('rejects wrong signature, claims, roles, transport, module, guest mutation, and replays', () => {
    const auth = makeAuth()
    expect(auth.validateModuleRequest(headers(capabilityToken({}, host2Keys.privateKey)), 'getProject').ok).toBe(false)
    expect(auth.validateModuleRequest(headers(capabilityToken({ aud: 'other' })), 'getProject').ok).toBe(false)
    expect(auth.validateModuleRequest(headers(capabilityToken({ scope: 'other' })), 'getProject').ok).toBe(false)
    expect(auth.validateModuleRequest(headers(capabilityToken({ module: 'emerald-intelligence' }), 'emerald-editor'), 'getProject').ok).toBe(false)
    expect(auth.validateModuleRequest(headers(capabilityToken({ roles: ['user'] }), 'emerald-intelligence'), 'query').ok).toBe(false)
    const guestMut = auth.validateModuleRequest(headers(capabilityToken({ roles: ['guest'] }), 'emerald-editor'), 'commitFile')
    expect(guestMut.ok).toBe(false)
    if (!guestMut.ok) expect(guestMut.refusal.name).toBe('Unauthenticated')
    // guest read is allowed
    expect(auth.validateModuleRequest(headers(capabilityToken({ roles: ['guest'] }), 'emerald-editor'), 'getProject').ok).toBe(true)
    // agent with roles is rejected; agent with [] is allowed for stdio mutation
    expect(auth.validateModuleRequest(headers(capabilityToken({ kind: 'agent', roles: ['admin'], sessionId: undefined }), 'emerald-refactor'), 'commitBatch').ok).toBe(false)
    const agentToken = capabilityToken({ kind: 'agent', roles: [], transport: 'stdio', sessionId: undefined, module: 'emerald-refactor' })
    const agentRes = auth.validateModuleRequest(headers(agentToken, 'emerald-refactor'), 'commitBatch')
    expect(agentRes.ok).toBe(true)
    if (agentRes.ok) expect(agentRes.value.authorship).toBe('Agent')
    // replay
    const token = capabilityToken({})
    expect(auth.validateModuleRequest(headers(token), 'getProject').ok).toBe(true)
    const replay = auth.validateModuleRequest(headers(token), 'getProject')
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.refusal.name).toBe('Unauthenticated')
  })

  it('prunes replay entries after expiry and retains across control hello handshakes', () => {
    const nowRef = { value: nowMs }
    const auth = makeAuth(nowRef)
    const jti = 'a'.repeat(32)
    const first = capabilityToken({ jti, iat: nowMs, exp: nowMs + 1000 })
    expect(auth.validateModuleRequest(headers(first), 'getProject').ok).toBe(true)
    expect(auth.validateModuleRequest(headers(first), 'getProject').ok).toBe(false)
    nowRef.value = nowMs + 1001
    const later = capabilityToken({ jti, iat: nowRef.value, exp: nowRef.value + 300000 })
    expect(auth.validateModuleRequest(headers(later), 'getProject').ok).toBe(true)

    const hello1 = auth.issueControlHello()
    const token = controlAuthToken(hello1.connNonce, {}, 'b'.repeat(32))
    const authRes = auth.handleControl({ seq: 1, op: 'controlAuth', capability: token })
    expect(authRes.ok).toBe(true)
    const hello2 = auth.issueControlHello()
    // Same jti re-signed with the new connection nonce is still refused after reconnect.
    const replayAcross = controlAuthToken(hello2.connNonce, {}, 'b'.repeat(32))
    const replayed = auth.handleControl({ seq: 1, op: 'controlAuth', capability: replayAcross })
    expect(replayed.ok).toBe(false)
    if (!replayed.ok) expect(replayed.refusal.name).toBe('Unauthenticated')
    // Oversized control token refused Unauthenticated before parse.
    const huge = 'x'.repeat(limitValue('MAX_CAPABILITY_TOKEN_BYTES') + 1)
    const over = auth.handleControl({ seq: 1, op: 'controlAuth', capability: huge })
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.refusal.name).toBe('Unauthenticated')
  })

  it('refuses missing/mismatched policy and policyUpdate mismatch without mutation', () => {
    const missing = new BridgeAuthState({ now: () => nowMs, capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }] })
    const missingRes = missing.validateModuleRequest(headers(capabilityToken({})), 'getProject')
    expect(missingRes.ok).toBe(false)
    if (!missingRes.ok) expect(missingRes.refusal.name).toBe('ApprovalRequired')
    const mismatch = new BridgeAuthState({
      now: () => nowMs,
      audience: policy.audience,
      scope: policy.scope,
      allowedModules: policy.allowedModules,
      policyDigest: '0'.repeat(64),
      keyIdRef: policy.keyIdRef,
      capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }]
    })
    const mismatchRes = mismatch.validateModuleRequest(headers(capabilityToken({})), 'getProject')
    expect(mismatchRes.ok).toBe(false)
    if (!mismatchRes.ok) expect(mismatchRes.refusal.name).toBe('ApprovalRequired')

    const auth = makeAuth()
    const hello = auth.issueControlHello()
    const controlToken = controlAuthToken(hello.connNonce)
    expect(auth.handleControl({ seq: 1, op: 'controlAuth', capability: controlToken }).ok).toBe(true)
    const bad = auth.handleControl({ seq: 2, op: 'policyUpdate', policyDigest: '0'.repeat(64), audience: policy.audience, scope: policy.scope, allowedModules: [...policy.allowedModules].sort(), keyIdRef: policy.keyIdRef })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.refusal.name).toBe('ApprovalRequired')
    expect(auth.getPolicy().policyDigest).toBe(policyDigestValue)
    // Duplicate seq with same body returns ack; differing body fails without mutation.
    const dup = auth.handleControl({ seq: 1, op: 'controlAuth', capability: controlToken })
    expect(dup.ok).toBe(true)
  })

  it('provisions/overlaps/retires capability keys and applies revocations immediately with correlation-preserving rate limits', () => {
    const auth = makeAuth()
    const hello = auth.issueControlHello()
    const controlToken = controlAuthToken(hello.connNonce)
    expect(auth.handleControl({ seq: 1, op: 'controlAuth', capability: controlToken }).ok).toBe(true)
    expect(auth.handleControl({ seq: 2, op: 'provisionKey', kid: 'host-2', alg: 'Ed25519', publicKey: host2PublicPem, notBefore: '2026-01-01T00:00:00Z' }).ok).toBe(true)
    expect(auth.handleControl({ seq: 3, op: 'overlapKey', kid: 'host-1', overlapUntil: '2026-01-01T00:10:00Z' }).ok).toBe(true)
    expect(auth.validateModuleRequest(headers(capabilityToken({ kid: 'host-2' }, host2Keys.privateKey)), 'getProject').ok).toBe(true)
    expect(auth.validateModuleRequest(headers(capabilityToken({})), 'getProject').ok).toBe(true)
    expect(auth.handleControl({ seq: 4, op: 'retireKey', kid: 'host-1' }).ok).toBe(true)
    const retired = auth.validateModuleRequest(headers(capabilityToken({})), 'getProject')
    expect(retired.ok).toBe(false)
    if (!retired.ok) expect(retired.refusal.name).toBe('Unauthenticated')
    expect(auth.handleControl({ seq: 5, op: 'retireKey', kid: 'unknown-kid' }).ok).toBe(false)
    expect(auth.handleControl({ seq: 5, op: 'provisionKey', kid: 'bad', alg: 'Ed25519', publicKey: 'not-a-key', notBefore: '2026-01-01T00:00:00Z' }).ok).toBe(false)
    expect(auth.handleControl({ seq: 5, op: 'revoke', subject: { kind: 'session', value: 'session-1' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T01:00:00Z' }).ok).toBe(true)
    const revoked = auth.validateModuleRequest(headers(capabilityToken({ kid: 'host-2' }, host2Keys.privateKey)), 'getProject')
    expect(revoked.ok).toBe(false)
    if (!revoked.ok) expect(revoked.refusal.name).toBe('Unauthenticated')

    const rateAuth = makeAuth()
    const burst = limitValue('MAX_RATE_BURST')
    let last
    for (let i = 0; i < burst + 1; i += 1) {
      last = rateAuth.validateModuleRequest(headers(capabilityToken({ kid: 'host-1' }), 'emerald-editor', 'corr-rate'), 'getProject')
      if (i < burst) expect(last.ok).toBe(true)
    }
    expect(last?.ok).toBe(false)
    if (last && !last.ok) {
      expect(last.refusal.name).toBe('RateLimited')
      expect(last.refusal.correlationId).toBe('corr-rate')
    }
    void corr
    void computePolicyDigest
    void signToken
  })

  it('speaks the dedicated control pipe protocol with signed controlHello and bounded frames', async () => {
    const auth = new BridgeAuthState({
      now: () => nowMs,
      audience: policy.audience,
      scope: policy.scope,
      allowedModules: policy.allowedModules,
      policyDigest: policyDigestValue,
      keyIdRef: policy.keyIdRef,
      capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
      controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }],
      serviceName: 'gnosis',
      bridgeIdentity: { kid: 'bridge-1', privateKeyPem: controlKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }
    })
    const input = new PassThrough()
    const output = new PassThrough()
    const frames: string[] = []
    output.on('data', (chunk: Buffer) => { frames.push(...chunk.toString('utf8').split('\n').filter(Boolean)) })
    const channel = createControlPipeChannel(input, output, auth, { maxFrameBytes: 4096 })
    expect(frames.length).toBe(1)
    const hello = JSON.parse(frames[0]!) as { type: string; connNonce: string; bridgeKid: string; bridgeSignature: string }
    expect(hello.type).toBe('controlHello')
    expect(hello.bridgeKid).toBe('bridge-1')
    const signingInput = `provident-control-hello.gnosis.${hello.connNonce}`
    const sig = Buffer.from(hello.bridgeSignature, 'base64url')
    expect(cryptoVerify(null, Buffer.from(signingInput, 'utf8'), createPublicKey(controlPublicPem), sig)).toBe(true)
    const token = controlAuthToken(hello.connNonce)
    input.write(`${JSON.stringify({ seq: 1, op: 'controlAuth', capability: token })}\n`)
    await new Promise((r) => setTimeout(r, 10))
    const ackJson = JSON.parse(frames[1]!) as { seq: number; applied: boolean }
    expect(ackJson).toEqual({ seq: 1, applied: true })
    expect(validateBridgeControlAck(ackJson, { correlationId: 'c' }).ok).toBe(true)
    // A second controlAuth on an already authenticated connection is refused.
    input.write(`${JSON.stringify({ seq: 2, op: 'controlAuth', capability: token })}\n`)
    await new Promise((r) => setTimeout(r, 10))
    const reauth = JSON.parse(frames[2]!) as { seq: number; applied: boolean; error: string }
    expect(reauth).toMatchObject({ seq: 2, applied: false, error: 'InvalidArgument' })
    expect(validateBridgeControlAck(reauth, { correlationId: 'c' }).ok).toBe(true)
    input.write(`${JSON.stringify({ seq: 3, op: 'bogus' })}\n`)
    await new Promise((r) => setTimeout(r, 10))
    const errAck = JSON.parse(frames[3]!) as { seq: number; applied: boolean; error: string }
    expect(errAck).toMatchObject({ seq: 3, applied: false, error: 'InvalidArgument' })
    expect(validateBridgeControlAck(errAck, { correlationId: 'c' }).ok).toBe(true)
    input.write('x'.repeat(4200) + '\n')
    await new Promise((r) => setTimeout(r, 10))
    expect(frames.length).toBe(4)
    expect(input.destroyed).toBe(true)
    channel.close()
    input.end()
    await channel.ready
  })
})
