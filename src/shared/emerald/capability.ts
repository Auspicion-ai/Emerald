import {
  LIMIT_BY_KEY,
  SHARED_TEST_VECTORS,
  isRefusalName,
  limitValue
} from './canonical.js'
import {
  canonicalJsonString,
  computePolicyDigest,
  parseJsonStrict,
  validateCapabilityPolicyRequest,
  type CapabilityPolicyRequestShape
} from './canonical-json.js'
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { mapAuthorship } from './result.js'
import type { BridgeControlAck, BridgeControlMessage, CapabilityClaims, ControlCapabilityClaims, CorrelationContext, Outcome } from './result.js'
import { refuse, ok } from './result.js'
import {
  isPlainObject,
  validateClosedObject,
  validateIsoUtc,
  type ClosedSchema
} from './validate.js'

export interface CapabilityPolicySnapshot extends CapabilityPolicyRequestShape {
  readonly allowedModules: readonly string[]
  readonly policyDigest: string
  readonly approvedAt: string
  readonly approvedBy: string
}

const MODULE_RE = /^[a-z][a-z0-9-]{0,63}$/
const JTI_RE = /^[0-9a-f]{32}$/
const NONCE_RE = /^[0-9a-f]{32}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const SESSION_RE = /^[A-Za-z0-9._:-]{1,128}$/
const FOUNDATION_ROLES = new Set(['admin', 'user', 'guest'])
const TRANSPORTS = new Set(['stdio', 'http', 'window'])

function missingCheck(
  value: Record<string, unknown>,
  keys: readonly string[],
  ctx: CorrelationContext,
  prefix: string
): Outcome<true> {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
      return refuse('MissingField', ctx, { field: `${prefix}/${key}`, detail: 'required field missing' })
    }
  }
  return ok(true)
}

function boundedString(
  value: unknown,
  ctx: CorrelationContext,
  field: string,
  min = 1,
  max = 128
): Outcome<string> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field, detail: 'expected string' })
  const len = Array.from(value).length
  if (len < min) return refuse('ValueOutOfRange', ctx, { field, detail: 'string too short' })
  if (len > max) return refuse('OversizeInput', ctx, { field, detail: 'string exceeds bound' })
  return ok(value)
}

function parseIso(value: unknown, ctx: CorrelationContext, field: string): Outcome<string> {
  return validateIsoUtc(value, ctx, field)
}

export function validateCapabilityPolicySnapshot(
  value: unknown,
  ctx: CorrelationContext
): Outcome<CapabilityPolicySnapshot> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/policy', detail: 'expected policy snapshot' })
  const keys = ['audience', 'scope', 'allowedModules', 'keyIdRef', 'policyDigest', 'approvedAt', 'approvedBy']
  const allowed = new Set(keys)
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/policy/${k}`, detail: 'unrecognized policy snapshot key' })
  }
  const miss = missingCheck(value, keys, ctx, '/policy')
  if (!miss.ok) return miss
  const base = validateCapabilityPolicyRequest({ audience: value.audience, scope: value.scope, allowedModules: value.allowedModules, keyIdRef: value.keyIdRef }, ctx, { includeAllowedModules: true })
  if (!base.ok) return base
  if (!Array.isArray(value.allowedModules)) return refuse('InvalidArgument', ctx, { field: '/policy/allowedModules' })
  const rawModules = value.allowedModules as readonly string[]
  for (let i = 1; i < rawModules.length; i += 1) {
    if (rawModules[i - 1]! >= rawModules[i]!) {
      return refuse('InvalidArgument', ctx, { field: `/policy/allowedModules/${i}`, detail: 'allowedModules must be sorted unique' })
    }
  }
  const policyDigest = boundedString(value.policyDigest, ctx, '/policy/policyDigest', 1, 256)
  if (!policyDigest.ok) return policyDigest
  if (!SHA256_RE.test(policyDigest.value)) {
    return refuse('InvalidArgument', ctx, { field: '/policy/policyDigest', detail: 'policyDigest must be 64 lowercase hex' })
  }
  const canonicalDigest = computePolicyDigest(base.value, ctx)
  if (!canonicalDigest.ok) return canonicalDigest
  if (canonicalDigest.value !== policyDigest.value) {
    return refuse('ApprovalRequired', ctx, { field: '/policy/policyDigest', detail: 'policyDigest mismatch' })
  }
  const approvedAt = parseIso(value.approvedAt, ctx, '/policy/approvedAt')
  if (!approvedAt.ok) return approvedAt
  const approvedBy = boundedString(value.approvedBy, ctx, '/policy/approvedBy', 1, 128)
  if (!approvedBy.ok) return approvedBy
  return ok({
    audience: base.value.audience,
    scope: base.value.scope,
    allowedModules: base.value.allowedModules,
    keyIdRef: base.value.keyIdRef,
    policyDigest: policyDigest.value,
    approvedAt: approvedAt.value,
    approvedBy: approvedBy.value
  })
}


export interface ValidatedCapabilityClaims {
  readonly v: 1
  readonly aud: string
  readonly scope: string
  readonly sub: string
  readonly module: string
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: 'stdio' | 'http' | 'window'
  readonly sessionId?: string
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

export interface CapabilityPolicyExpectation {
  readonly audience: string
  readonly scope: string
  readonly allowedModules?: readonly string[]
  readonly keyIdRef?: string
}

export interface CapabilityRevocationSet {
  readonly principals?: readonly string[]
  readonly sessions?: readonly string[]
  readonly modules?: readonly string[]
  readonly jtis?: readonly string[]
}

export interface CapabilityKeyRecord {
  readonly kid: string
  readonly publicKey: string
  readonly notBefore?: string
  readonly notAfter?: string
  readonly retired?: boolean
}

export interface CapabilityClaimValidationOptions {
  readonly now?: number
  readonly allowedModules?: readonly string[]
  readonly expectedAudience?: string
  readonly expectedScope?: string
  readonly policy?: CapabilityPolicyExpectation
  readonly revoked?: CapabilityRevocationSet
  readonly replay?: Set<string>
}

export function validateCapabilityClaims(
  value: unknown,
  ctx: CorrelationContext,
  opts: CapabilityClaimValidationOptions = {}
): Outcome<ValidatedCapabilityClaims> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/claims', detail: 'expected claims object' })
  const allowed = new Set([
    'v', 'aud', 'scope', 'sub', 'module', 'roles', 'kind', 'transport', 'sessionId', 'iat', 'exp', 'jti', 'kid'
  ])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/claims/${k}`, detail: 'unknown claim' })
  }
  const required = ['v', 'aud', 'scope', 'sub', 'module', 'roles', 'kind', 'transport', 'iat', 'exp', 'jti', 'kid']
  const miss = missingCheck(value, required, ctx, '/claims')
  if (!miss.ok) return miss
  if (value.v !== 1) return refuse('ValueOutOfRange', ctx, { field: '/claims/v', detail: 'unsupported capability version' })
  for (const key of ['aud', 'scope', 'sub'] as const) {
    const r = boundedString(value[key], ctx, `/claims/${key}`, 1, 128)
    if (!r.ok) return r
  }
  const moduleName = boundedString(value.module, ctx, '/claims/module', 1, 64)
  if (!moduleName.ok) return moduleName
  if (!MODULE_RE.test(moduleName.value)) {
    return refuse('Unauthenticated', ctx, { field: '/claims/module', detail: 'module name does not conform to capability grammar' })
  }
  const allowedModules = opts.allowedModules ?? opts.policy?.allowedModules
  if (allowedModules && !allowedModules.includes(moduleName.value)) {
    return refuse('Unauthenticated', ctx, { field: '/claims/module', detail: 'module not in allowedModules' })
  }
  if (!Array.isArray(value.roles)) return refuse('InvalidArgument', ctx, { field: '/claims/roles' })
  if (value.roles.length > 3) return refuse('OversizeInput', ctx, { field: '/claims/roles' })
  const seenRoles = new Set<string>()
  for (let i = 0; i < value.roles.length; i += 1) {
    const role = value.roles[i]
    if (typeof role !== 'string') return refuse('InvalidArgument', ctx, { field: `/claims/roles/${i}` })
    if (!FOUNDATION_ROLES.has(role)) return refuse('ValueOutOfRange', ctx, { field: `/claims/roles/${i}` })
    if (seenRoles.has(role)) return refuse('InvalidArgument', ctx, { field: `/claims/roles/${i}`, detail: 'duplicate role' })
    seenRoles.add(role)
  }
  if (value.kind !== 'human' && value.kind !== 'agent') {
    return refuse('ValueOutOfRange', ctx, { field: '/claims/kind' })
  }
  if (typeof value.transport !== 'string' || !TRANSPORTS.has(value.transport)) {
    return refuse('ValueOutOfRange', ctx, { field: '/claims/transport' })
  }
  if (value.sessionId !== undefined) {
    if (typeof value.sessionId !== 'string' || !SESSION_RE.test(value.sessionId)) {
      return refuse('InvalidArgument', ctx, { field: '/claims/sessionId' })
    }
  }
  if (typeof value.iat !== 'number' || !Number.isInteger(value.iat)) {
    return refuse('InvalidArgument', ctx, { field: '/claims/iat' })
  }
  if (typeof value.exp !== 'number' || !Number.isInteger(value.exp)) {
    return refuse('InvalidArgument', ctx, { field: '/claims/exp' })
  }
  const now = opts.now ?? Date.now()
  if (value.exp <= now) return refuse('Unauthenticated', ctx, { field: '/claims/exp', detail: 'capability expired' })
  if (value.exp - value.iat <= 0 || value.exp - value.iat > limitValue('MAX_CAPABILITY_TTL_MS')) {
    return refuse('Unauthenticated', ctx, { field: '/claims/exp', detail: 'capability lifetime out of bounds' })
  }
  if (value.iat > now + limitValue('MAX_CLOCK_SKEW_MS')) {
    return refuse('Unauthenticated', ctx, { field: '/claims/iat', detail: 'capability issued in future beyond skew' })
  }
  if (typeof value.jti !== 'string' || !JTI_RE.test(value.jti)) {
    return refuse('InvalidArgument', ctx, { field: '/claims/jti' })
  }
  const kid = boundedString(value.kid, ctx, '/claims/kid', 1, 128)
  if (!kid.ok) return kid
  const expectedAud = opts.expectedAudience ?? opts.policy?.audience
  const expectedScope = opts.expectedScope ?? opts.policy?.scope
  if (expectedAud !== undefined && value.aud !== expectedAud) {
    return refuse('Unauthenticated', ctx, { field: '/claims/aud', detail: 'audience mismatch' })
  }
  if (expectedScope !== undefined && value.scope !== expectedScope) {
    return refuse('Unauthenticated', ctx, { field: '/claims/scope', detail: 'scope mismatch' })
  }
  if (opts.revoked) {
    if (opts.revoked.jtis?.includes(value.jti) ||
        opts.revoked.principals?.includes(value.sub as string) ||
        opts.revoked.modules?.includes(moduleName.value) ||
        (typeof value.sessionId === 'string' && opts.revoked.sessions?.includes(value.sessionId))) {
      return refuse('Unauthenticated', ctx, { field: '/claims', detail: 'capability revoked' })
    }
  }
  if (opts.replay?.has(value.jti)) {
    return refuse('Unauthenticated', ctx, { field: '/claims/jti', detail: 'replayed capability jti' })
  }
  const mapped = mapAuthorship({ kind: value.kind, roles: value.roles as readonly string[], transport: value.transport })
  if (!mapped.ok) return refuse('Unauthenticated', ctx, { field: '/claims/roles', detail: 'authorship mapping failed' })
  if (value.kind === 'agent' && value.roles.length !== 0) {
    return refuse('Unauthenticated', ctx, { field: '/claims/roles' })
  }
  if (value.kind === 'human' && value.roles.length === 0) {
    return refuse('Unauthenticated', ctx, { field: '/claims/roles' })
  }
  const out: ValidatedCapabilityClaims = {
    v: 1,
    aud: value.aud as string,
    scope: value.scope as string,
    sub: value.sub as string,
    module: moduleName.value,
    roles: [...(value.roles as string[])],
    kind: value.kind as 'human' | 'agent',
    transport: value.transport as 'stdio' | 'http' | 'window',
    iat: value.iat,
    exp: value.exp,
    jti: value.jti,
    kid: kid.value
  }
  if (typeof value.sessionId === 'string') (out as { sessionId?: string }).sessionId = value.sessionId
  if (opts.replay) opts.replay.add(out.jti)
  return ok(out)
}

export interface ValidatedCapabilityToken {
  readonly header: { readonly alg: 'Ed25519'; readonly kid: string }
  readonly payload: ValidatedCapabilityClaims
  readonly signingInput: string
  readonly rawByteLength: number
}

export function validateCapabilityToken(
  token: unknown,
  ctx: CorrelationContext,
  opts: CapabilityClaimValidationOptions & {
    readonly keys?: readonly CapabilityKeyRecord[]
    readonly verificationKeyPem?: string
  } = {}
): Outcome<ValidatedCapabilityToken> {
  if (typeof token !== 'string') {
    return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'capability token missing' })
  }
  const rawByteLength = Buffer.byteLength(token, 'utf8')
  if (rawByteLength > limitValue('MAX_CAPABILITY_TOKEN_BYTES')) {
    return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'capability token exceeds MAX_CAPABILITY_TOKEN_BYTES' })
  }
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'malformed capability token' })
  }
  const expectedAud = opts.expectedAudience ?? opts.policy?.audience
  const expectedScope = opts.expectedScope ?? opts.policy?.scope
  if (expectedAud === undefined || expectedScope === undefined) {
    return refuse('Unauthenticated', ctx, { field: '/claims/aud', detail: 'expected audience/scope or policy required' })
  }
  try {
    const headerBytes = Buffer.from(parts[0]!, 'base64url')
    const payloadBytes = Buffer.from(parts[1]!, 'base64url')
    if (headerBytes.toString('base64url') !== parts[0] || payloadBytes.toString('base64url') !== parts[1]) {
      return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'non-canonical base64url segment' })
    }
    const headerJson = headerBytes.toString('utf8')
    const payloadJson = payloadBytes.toString('utf8')
    const rawHeader = parseJsonStrict(headerJson, { maxDepth: 4, pointer: '/header' })
    const rawPayload = parseJsonStrict(payloadJson, { maxDepth: 4, pointer: '/payload' })
    if (!isPlainObject(rawHeader) || !isPlainObject(rawPayload)) {
      return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'capability header/payload must be JSON objects' })
    }
    if (canonicalJsonString(rawHeader) !== headerJson || canonicalJsonString(rawPayload) !== payloadJson) {
      return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'capability JSON is not canonical' })
    }
    const hAllowed = new Set(['alg', 'kid'])
    for (const k of Object.keys(rawHeader)) {
      if (!hAllowed.has(k)) return refuse('Unauthenticated', ctx, { field: `/header/${k}`, detail: 'unknown header claim' })
    }
    if (rawHeader.alg !== 'Ed25519') return refuse('Unauthenticated', ctx, { field: '/header/alg' })
    if (typeof rawHeader.kid !== 'string' || rawHeader.kid.length === 0) {
      return refuse('Unauthenticated', ctx, { field: '/header/kid' })
    }
    const signingInput = `${parts[0]}.${parts[1]}`
    const now = opts.now ?? Date.now()
    let publicKeyPem: string | undefined
    if (opts.keys) {
      const record = opts.keys.find((k) => k.kid === rawHeader.kid)
      if (!record) return refuse('Unauthenticated', ctx, { field: '/header/kid', detail: 'unknown capability key' })
      if (record.retired) return refuse('Unauthenticated', ctx, { field: '/header/kid', detail: 'retired capability key' })
      if (record.notBefore !== undefined && now < Date.parse(record.notBefore)) {
        return refuse('Unauthenticated', ctx, { field: '/header/kid', detail: 'capability key not yet valid' })
      }
      if (record.notAfter !== undefined && now >= Date.parse(record.notAfter)) {
        return refuse('Unauthenticated', ctx, { field: '/header/kid', detail: 'capability key overlap ended' })
      }
      publicKeyPem = record.publicKey
    } else if (opts.verificationKeyPem) {
      publicKeyPem = opts.verificationKeyPem
    }
    if (!publicKeyPem) {
      return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'capability verification key unavailable' })
    }
    const signature = Buffer.from(parts[2]!, 'base64url')
    if (signature.toString('base64url') !== parts[2] || signature.length !== 64) {
      return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'malformed signature segment' })
    }
    const key = createPublicKey(publicKeyPem)
    const verified = cryptoVerify(null, Buffer.from(signingInput, 'utf8'), key, signature)
    if (!verified) return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'invalid capability signature' })
    const claims = validateCapabilityClaims(rawPayload, ctx, { ...opts, now, expectedAudience: expectedAud, expectedScope: expectedScope })
    if (!claims.ok) return claims
    if (rawHeader.kid !== claims.value.kid) {
      return refuse('Unauthenticated', ctx, { field: '/payload/kid', detail: 'header/payload kid mismatch' })
    }
    return ok({
      header: { alg: 'Ed25519', kid: rawHeader.kid },
      payload: claims.value,
      signingInput,
      rawByteLength
    })
  } catch {
    return refuse('Unauthenticated', ctx, { field: '/authorization', detail: 'malformed capability token' })
  }
}

export function validateControlCapabilityClaims(
  value: unknown,
  ctx: CorrelationContext,
  opts: { readonly now?: number; readonly connNonce?: string } = {}
): Outcome<ControlCapabilityClaims> {
  if (!isPlainObject(value)) return refuse('Unauthenticated', ctx, { field: '/controlAuth', detail: 'expected control claims' })
  const keys = ['v', 'typ', 'aud', 'scope', 'sub', 'connNonce', 'iat', 'exp', 'jti', 'kid']
  const allowed = new Set(keys)
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/controlAuth/${k}` })
  }
  const miss = missingCheck(value, keys, ctx, '/controlAuth')
  if (!miss.ok) return miss
  if (value.v !== 1) return refuse('ValueOutOfRange', ctx, { field: '/controlAuth/v' })
  if (value.typ !== 'control') return refuse('ValueOutOfRange', ctx, { field: '/controlAuth/typ' })
  if (value.aud !== 'provident-control') return refuse('Unauthenticated', ctx, { field: '/controlAuth/aud' })
  if (value.scope !== 'service-control') return refuse('Unauthenticated', ctx, { field: '/controlAuth/scope' })
  if (value.sub !== 'host') return refuse('Unauthenticated', ctx, { field: '/controlAuth/sub' })
  if (typeof value.connNonce !== 'string' || !NONCE_RE.test(value.connNonce)) {
    return refuse('InvalidArgument', ctx, { field: '/controlAuth/connNonce' })
  }
  if (opts.connNonce !== undefined && value.connNonce !== opts.connNonce) {
    return refuse('Unauthenticated', ctx, { field: '/controlAuth/connNonce', detail: 'connection nonce mismatch' })
  }
  if (typeof value.iat !== 'number' || !Number.isInteger(value.iat)) return refuse('InvalidArgument', ctx, { field: '/controlAuth/iat' })
  if (typeof value.exp !== 'number' || !Number.isInteger(value.exp)) return refuse('InvalidArgument', ctx, { field: '/controlAuth/exp' })
  const now = opts.now ?? Date.now()
  if (value.exp <= now) return refuse('Unauthenticated', ctx, { field: '/controlAuth/exp' })
  if (value.exp - value.iat <= 0 || value.exp - value.iat > limitValue('MAX_CAPABILITY_TTL_MS')) {
    return refuse('Unauthenticated', ctx, { field: '/controlAuth/exp' })
  }
  if (value.iat > now + limitValue('MAX_CLOCK_SKEW_MS')) return refuse('Unauthenticated', ctx, { field: '/controlAuth/iat' })
  if (typeof value.jti !== 'string' || !JTI_RE.test(value.jti)) return refuse('InvalidArgument', ctx, { field: '/controlAuth/jti' })
  const kid = boundedString(value.kid, ctx, '/controlAuth/kid', 1, 128)
  if (!kid.ok) return kid
  return ok({
    v: 1,
    typ: 'control',
    aud: 'provident-control',
    scope: 'service-control',
    sub: 'host',
    connNonce: value.connNonce,
    iat: value.iat,
    exp: value.exp,
    jti: value.jti,
    kid: kid.value
  })
}


export function validateBridgeControlMessage(
  value: unknown,
  ctx: CorrelationContext
): Outcome<BridgeControlMessage> {
  let msg: unknown = value
  if (typeof value === 'string') {
    const bytes = Buffer.byteLength(value, 'utf8')
    if (bytes > limitValue('MAX_CONTROL_MESSAGE_BYTES')) {
      return refuse('OversizeInput', ctx, { field: '/control', detail: 'control message exceeds MAX_CONTROL_MESSAGE_BYTES' })
    }
    try {
      msg = parseJsonStrict(value, { maxDepth: 16, pointer: '/control' })
    } catch {
      return refuse('InvalidArgument', ctx, { field: '/control', detail: 'malformed control message' })
    }
  }
  if (!isPlainObject(msg)) return refuse('InvalidArgument', ctx, { field: '/control', detail: 'expected control message object' })
  if (typeof msg.seq !== 'number' || !Number.isInteger(msg.seq) || msg.seq < 1) {
    return refuse('InvalidArgument', ctx, { field: '/seq', detail: 'seq must be a positive integer' })
  }
  if (typeof msg.op !== 'string') return refuse('InvalidArgument', ctx, { field: '/op' })
  const seq = msg.seq
  const checkKeys = (keys: readonly string[], required: readonly string[]): Outcome<true> => {
    const set = new Set(keys)
    for (const k of Object.keys(msg as Record<string, unknown>)) {
      if (!set.has(k)) return refuse('UnknownField', ctx, { field: `/${k}`, detail: 'unrecognized control field' })
    }
    return missingCheck(msg as Record<string, unknown>, required, ctx, '')
  }
  if (msg.op === 'provisionKey') {
    const keys = ['seq', 'op', 'kid', 'alg', 'publicKey', 'notBefore', 'notAfter']
    const check = checkKeys(keys, ['seq', 'op', 'kid', 'alg', 'publicKey', 'notBefore'])
    if (!check.ok) return check
    if (msg.alg !== 'Ed25519') return refuse('ValueOutOfRange', ctx, { field: '/alg' })
    const kid = boundedString(msg.kid, ctx, '/kid', 1, 128)
    if (!kid.ok) return kid
    const pub = boundedString(msg.publicKey, ctx, '/publicKey', 1, 16384)
    if (!pub.ok) return pub
    const nb = parseIso(msg.notBefore, ctx, '/notBefore')
    if (!nb.ok) return nb
    if (msg.notAfter !== undefined) {
      const na = parseIso(msg.notAfter, ctx, '/notAfter')
      if (!na.ok) return na
    }
    return ok({ seq, op: 'provisionKey', kid: kid.value, alg: 'Ed25519', publicKey: pub.value, notBefore: nb.value, ...(typeof msg.notAfter === 'string' ? { notAfter: msg.notAfter } : {}) })
  }
  if (msg.op === 'overlapKey') {
    const check = checkKeys(['seq', 'op', 'kid', 'overlapUntil'], ['seq', 'op', 'kid', 'overlapUntil'])
    if (!check.ok) return check
    const kid = boundedString(msg.kid, ctx, '/kid', 1, 128)
    if (!kid.ok) return kid
    const until = parseIso(msg.overlapUntil, ctx, '/overlapUntil')
    if (!until.ok) return until
    return ok({ seq, op: 'overlapKey', kid: kid.value, overlapUntil: until.value })
  }
  if (msg.op === 'retireKey') {
    const check = checkKeys(['seq', 'op', 'kid'], ['seq', 'op', 'kid'])
    if (!check.ok) return check
    const kid = boundedString(msg.kid, ctx, '/kid', 1, 128)
    if (!kid.ok) return kid
    return ok({ seq, op: 'retireKey', kid: kid.value })
  }
  if (msg.op === 'revoke') {
    const check = checkKeys(['seq', 'op', 'subject', 'at', 'retainUntil', 'reason'], ['seq', 'op', 'subject', 'at', 'retainUntil'])
    if (!check.ok) return check
    if (!isPlainObject(msg.subject)) return refuse('InvalidArgument', ctx, { field: '/subject' })
    const sKeys = new Set(['kind', 'value'])
    for (const k of Object.keys(msg.subject)) {
      if (!sKeys.has(k)) return refuse('UnknownField', ctx, { field: `/subject/${k}` })
    }
    const sm = missingCheck(msg.subject, ['kind', 'value'], ctx, '/subject')
    if (!sm.ok) return sm
    const kinds = new Set(['principal', 'session', 'module', 'jti'])
    if (typeof msg.subject.kind !== 'string' || !kinds.has(msg.subject.kind)) {
      return refuse('ValueOutOfRange', ctx, { field: '/subject/kind' })
    }
    const val = boundedString(msg.subject.value, ctx, '/subject/value', 1, 128)
    if (!val.ok) return val
    const at = parseIso(msg.at, ctx, '/at')
    if (!at.ok) return at
    const retain = parseIso(msg.retainUntil, ctx, '/retainUntil')
    if (!retain.ok) return retain
    if (msg.reason !== undefined) {
      const reason = boundedString(msg.reason, ctx, '/reason', 0, 256)
      if (!reason.ok) return reason
    }
    return ok({
      seq,
      op: 'revoke',
      subject: { kind: msg.subject.kind as 'principal' | 'session' | 'module' | 'jti', value: val.value },
      at: at.value,
      retainUntil: retain.value,
      ...(typeof msg.reason === 'string' ? { reason: msg.reason } : {})
    })
  }
  if (msg.op === 'policyUpdate') {
    const keys = ['seq', 'op', 'policyDigest', 'audience', 'scope', 'allowedModules', 'keyIdRef']
    const check = checkKeys(keys, keys)
    if (!check.ok) return check
    const base = validateCapabilityPolicyRequest({ audience: msg.audience, scope: msg.scope, allowedModules: msg.allowedModules, keyIdRef: msg.keyIdRef }, ctx, { includeAllowedModules: true })
    if (!base.ok) return base
    const digest = boundedString(msg.policyDigest, ctx, '/policyDigest', 1, 256)
    if (!digest.ok) return digest
    if (!SHA256_RE.test(digest.value)) return refuse('InvalidArgument', ctx, { field: '/policyDigest' })
    const recomputed = computePolicyDigest(base.value, ctx)
    if (!recomputed.ok) return recomputed
    if (recomputed.value !== digest.value) {
      return refuse('ApprovalRequired', ctx, { field: '/policyDigest', detail: 'policyUpdate digest mismatch' })
    }
    return ok({
      seq,
      op: 'policyUpdate',
      policyDigest: digest.value,
      audience: base.value.audience,
      scope: base.value.scope,
      allowedModules: base.value.allowedModules,
      keyIdRef: base.value.keyIdRef
    })
  }
  if (msg.op === 'controlAuth') {
    const check = checkKeys(['seq', 'op', 'capability'], ['seq', 'op', 'capability'])
    if (!check.ok) return check
    const cap = boundedString(msg.capability, ctx, '/capability', 1, limitValue('MAX_CAPABILITY_TOKEN_BYTES'))
    if (!cap.ok) return cap
    return ok({ seq, op: 'controlAuth', capability: cap.value })
  }
  return refuse('ValueOutOfRange', ctx, { field: '/op', detail: 'unknown control message op' })
}

export function validateBridgeControlAck(value: unknown, ctx: CorrelationContext): Outcome<BridgeControlAck> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/ack' })
  const allowed = new Set(['seq', 'applied', 'error'])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/ack/${k}` })
  }
  const miss = missingCheck(value, ['seq', 'applied'], ctx, '/ack')
  if (!miss.ok) return miss
  if (typeof value.seq !== 'number' || !Number.isInteger(value.seq) || value.seq < 1) {
    return refuse('InvalidArgument', ctx, { field: '/ack/seq' })
  }
  if (typeof value.applied !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/ack/applied' })
  if (value.error !== undefined) {
    if (typeof value.error !== 'string' || !isRefusalName(value.error)) {
      return refuse('ValueOutOfRange', ctx, { field: '/ack/error' })
    }
  }
  return ok({ seq: value.seq, applied: value.applied, ...(typeof value.error === 'string' ? { error: value.error } : {}) })
}

export { validateCapabilityPolicyRequest, SHARED_TEST_VECTORS, LIMIT_BY_KEY }
