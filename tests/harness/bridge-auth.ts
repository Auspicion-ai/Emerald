import { CONTRACTS, limitValue } from '../../src/shared/emerald/canonical.js'
import { parseJsonStrict } from '../../src/shared/emerald/canonical-json.js'
import { mapAuthorship, ok, refuse, type Authorship, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { validateCapabilityClaims, type CapabilityKeyRecord, type ValidatedCapabilityClaims } from '../../src/shared/emerald/capability.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import { closedObject, fail, FIXED_CLOCK_AT, validateHarnessContext, type HarnessContext } from './common.js'

export interface FakeBridgeAuthState {
  readonly activeKids: readonly string[]
  readonly retiredKids: readonly string[]
  readonly revokedPrincipals: readonly string[]
  readonly revokedSessions: readonly string[]
  readonly revokedModules: readonly string[]
  readonly revokedJtis: readonly string[]
  readonly replayJtis: number
  readonly controlSeq: number
  readonly engineCalls: number
  readonly deniedCalls: number
}

export interface FakeBridgeCallInput {
  readonly handle?: unknown
  readonly claims?: unknown
  readonly headers?: unknown
  readonly body?: unknown
  readonly module?: unknown
  readonly tool?: unknown
}

export interface FakeBridgeAuth {
  validateCall(input: unknown, ctx: CorrelationContext): Outcome<{ readonly authorship: Authorship; readonly principal: string; readonly claims: ValidatedCapabilityClaims }>
  applyControl(message: unknown, ctx: CorrelationContext): Outcome<{ readonly seq: number; readonly applied: boolean }>
  provisionKey(kid: string, opts?: { readonly publicKey?: string; readonly notBefore?: string; readonly notAfter?: string }): void
  rotateKey(oldKid: string, newKid: string): void
  retireKey(kid: string): void
  revoke(subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }): void
  state(): FakeBridgeAuthState
  setNow(ms: number): void
  nowMs(): number
}

const BODY_FORBIDDEN = new Set(['caller', 'actor', 'authorship', 'principal', 'roles', 'authority', 'correlationId', 'requestId', 'origin', 'actingAgent'])

export function makeFakeBridgeAuth(input: Record<string, unknown> = {}, context?: HarnessContext): Outcome<FakeBridgeAuth> {
  const ctxCheck = context ? validateHarnessContext('fake-bridge-auth', context) : ok({ correlationId: 'corr-harness-0001' } as any)
  if (!ctxCheck.ok) return ctxCheck as Outcome<never>
  const ctx = ctxCheck.value as CorrelationContext
  const allowed = new Set(['nowMs', 'keys', 'activeKids', 'retiredKids', 'revokedPrincipals', 'revokedSessions', 'revokedModules', 'revokedJtis'])
  for (const key of Object.keys(input)) if (!allowed.has(key)) return fail('fake-bridge-auth', 'UnknownField', ctx, { field: `/${key}` })
  if (input.nowMs !== undefined && (typeof input.nowMs !== 'number' || !Number.isFinite(input.nowMs))) return fail('fake-bridge-auth', 'InvalidArgument', ctx, { field: '/nowMs' })
  let nowMs = typeof input.nowMs === 'number' ? input.nowMs : Date.parse(FIXED_CLOCK_AT)
  const keys = new Map<string, CapabilityKeyRecord>()
  const activeKids = new Set<string>()
  const retiredKids = new Set<string>()
  const revoked = {
    principal: new Set<string>(Array.isArray(input.revokedPrincipals) ? input.revokedPrincipals as string[] : []),
    session: new Set<string>(Array.isArray(input.revokedSessions) ? input.revokedSessions as string[] : []),
    module: new Set<string>(Array.isArray(input.revokedModules) ? input.revokedModules as string[] : []),
    jti: new Set<string>(Array.isArray(input.revokedJtis) ? input.revokedJtis as string[] : [])
  }
  const replay = new Set<string>()
  let controlSeq = 0
  let engineCalls = 0
  let deniedCalls = 0
  for (const raw of Array.isArray(input.keys) ? input.keys as any[] : []) {
    if (!isPlainObject(raw) || typeof raw.kid !== 'string' || typeof raw.publicKey !== 'string') return fail('fake-bridge-auth', 'InvalidArgument', ctx, { field: '/keys' })
    keys.set(raw.kid, { kid: raw.kid, publicKey: raw.publicKey, ...(typeof raw.notBefore === 'string' ? { notBefore: raw.notBefore } : {}), ...(typeof raw.notAfter === 'string' ? { notAfter: raw.notAfter } : {}), retired: raw.retired === true })
    if (raw.retired === true) retiredKids.add(raw.kid)
    else activeKids.add(raw.kid)
  }
  for (const kid of Array.isArray(input.activeKids) ? input.activeKids as string[] : []) {
    activeKids.add(kid)
    if (!keys.has(kid)) keys.set(kid, { kid, publicKey: 'fake-public-key' })
  }
  for (const kid of Array.isArray(input.retiredKids) ? input.retiredKids as string[] : []) {
    retiredKids.add(kid)
    activeKids.delete(kid)
  }

  const auth: FakeBridgeAuth = {
    validateCall(rawInput: unknown, callCtx: CorrelationContext) {
      const deny = (name: Parameters<typeof refuse>[0], spec: { subject?: string; field?: string; detail?: string } = {}): Outcome<never> => {
        deniedCalls += 1
        return refuse(name, callCtx, { ...spec, detail: spec.detail ?? 'bridge call refused' })
      }
      const closed = closedObject('fake-bridge-auth', rawInput, ['handle', 'claims', 'headers', 'body', 'module', 'tool'], [], callCtx)
      if (!closed.ok) return deny(closed.refusal.name, { field: closed.refusal.field, detail: closed.refusal.detail })
      const call = closed.value
      if (isPlainObject(call.body)) {
        for (const key of Object.keys(call.body)) {
          if (BODY_FORBIDDEN.has(key)) return deny('UnknownField', { field: `body/${key}`, detail: 'body identity/context override refused' })
        }
      }
      const handle = call.handle
      if (!isPlainObject(handle) || handle.active !== true || typeof handle.module !== 'string' || typeof handle.principal !== 'string' || typeof handle.correlationId !== 'string') {
        return deny('NotAuthorized', { field: 'handle', detail: 'trusted invocation handle required' })
      }
      if (handle.revoked === true) return deny('Unauthenticated', { field: 'handle', detail: 'handle revoked' })
      if (isPlainObject(call.headers) && typeof call.headers.authorization !== 'string' && call.headers.authorization !== undefined) {
        return deny('Unauthenticated', { field: 'headers/authorization', detail: 'malformed authorization header' })
      }
      const allowedModules = (CONTRACTS.serviceAuthorization as any).allowedModules as string[]
      const claimsResult = validateCapabilityClaims(call.claims, callCtx, {
        now: nowMs,
        allowedModules,
        expectedAudience: 'emerald-gnosis',
        expectedScope: 'emerald-store:gnosis',
        revoked: {
          principals: [...revoked.principal],
          sessions: [...revoked.session],
          modules: [...revoked.module],
          jtis: [...revoked.jti]
        },
        replay
      })
      if (!claimsResult.ok) {
        const n = claimsResult.refusal.name === 'UnknownField' ? 'UnknownField' : claimsResult.refusal.name === 'InvalidArgument' || claimsResult.refusal.name === 'ValueOutOfRange' || claimsResult.refusal.name === 'OversizeInput' ? 'Unauthenticated' : claimsResult.refusal.name
        return deny(n as any, { field: claimsResult.refusal.field, detail: 'capability validation failed' })
      }
      const claims = claimsResult.value
      if (claims.module !== handle.module) return deny('Unauthenticated', { field: 'claims/module', detail: 'module/handle mismatch' })
      if (claims.sub !== handle.principal) return deny('Unauthenticated', { field: 'claims/sub', detail: 'principal/handle mismatch' })
      if (typeof handle.tool === 'string' && typeof call.tool === 'string' && handle.tool !== call.tool) return deny('Unauthenticated', { field: 'tool', detail: 'tool/handle mismatch' })
      if (typeof handle.correlationId === 'string' && typeof call.headers === 'object' && isPlainObject(call.headers) && typeof (call.headers as any)['x-provident-correlation'] === 'string' && (call.headers as any)['x-provident-correlation'] !== handle.correlationId) {
        return deny('Unauthenticated', { field: 'headers/x-provident-correlation', detail: 'correlation/handle mismatch' })
      }
      const key = keys.get(claims.kid)
      if (!key || key.retired === true || retiredKids.has(claims.kid) || !activeKids.has(claims.kid)) {
        return deny('Unauthenticated', { field: 'claims/kid', detail: 'unknown, retired, or inactive kid' })
      }
      if (key.notBefore !== undefined && nowMs < Date.parse(key.notBefore)) return deny('Unauthenticated', { field: 'claims/kid', detail: 'kid not yet active' })
      if (key.notAfter !== undefined && nowMs >= Date.parse(key.notAfter)) return deny('Unauthenticated', { field: 'claims/kid', detail: 'kid expired' })
      const authorshipResult = mapAuthorship({ kind: claims.kind, roles: claims.roles, transport: claims.transport })
      if (!authorshipResult.ok) return deny('NotAuthorized', { field: 'claims', detail: 'authorship mapping refused' })
      replay.add(claims.jti)
      engineCalls += 1
      return ok({ authorship: authorshipResult.value, principal: claims.sub, claims })
    },
    applyControl(message: unknown, controlCtx: CorrelationContext) {
      let parsed: unknown = message
      if (typeof message === 'string') {
        if (Buffer.byteLength(message, 'utf8') > limitValue('MAX_CONTROL_MESSAGE_BYTES')) {
          return refuse('OversizeInput', controlCtx, { subject: 'MAX_CONTROL_MESSAGE_BYTES', field: 'message', detail: 'control message exceeds bound' })
        }
        try {
          parsed = parseJsonStrict(message, { maxDepth: 8, pointer: '' })
        } catch {
          return refuse('Unauthenticated', controlCtx, { field: 'message', detail: 'invalid control message JSON' })
        }
      }
      if (!isPlainObject(parsed)) return refuse('Unauthenticated', controlCtx, { field: 'message', detail: 'malformed control message' })
      const msg = parsed
      if (msg.op === 'controlAuth') return refuse('Unauthenticated', controlCtx, { field: 'op', detail: 'control authentication required' })
      if (msg.op === 'provisionKey') {
        if (typeof msg.kid !== 'string' || typeof msg.publicKey !== 'string' || msg.alg !== 'Ed25519') return refuse('Unauthenticated', controlCtx, { field: 'provisionKey' })
        keys.set(msg.kid, { kid: msg.kid, publicKey: msg.publicKey, ...(typeof msg.notBefore === 'string' ? { notBefore: msg.notBefore } : {}), ...(typeof msg.notAfter === 'string' ? { notAfter: msg.notAfter } : {}) })
        activeKids.add(msg.kid); retiredKids.delete(msg.kid)
      } else if (msg.op === 'overlapKey') {
        if (typeof msg.kid !== 'string' || !activeKids.has(msg.kid)) return refuse('Unauthenticated', controlCtx, { field: 'overlapKey' })
      } else if (msg.op === 'retireKey') {
        if (typeof msg.kid !== 'string') return refuse('Unauthenticated', controlCtx, { field: 'retireKey' })
        retiredKids.add(msg.kid); activeKids.delete(msg.kid)
        const k = keys.get(msg.kid)
        if (k) keys.set(msg.kid, { ...k, retired: true })
      } else if (msg.op === 'revoke') {
        if (!isPlainObject(msg.subject) || typeof msg.subject.kind !== 'string' || typeof msg.subject.value !== 'string') return refuse('Unauthenticated', controlCtx, { field: 'revoke' })
        const kind = msg.subject.kind
        if (!['principal', 'session', 'module', 'jti'].includes(kind)) return refuse('Unauthenticated', controlCtx, { field: 'revoke/subject/kind' })
        revoked[kind as 'principal' | 'session' | 'module' | 'jti'].add(msg.subject.value)
      } else if (msg.op === 'policyUpdate') {
        if (msg.audience !== 'emerald-gnosis' || msg.scope !== 'emerald-store:gnosis') return refuse('Unauthenticated', controlCtx, { field: 'policyUpdate' })
      } else {
        return refuse('Unauthenticated', controlCtx, { field: 'op', detail: 'unknown control op' })
      }
      controlSeq += 1
      return ok({ seq: typeof msg.seq === 'number' ? msg.seq : controlSeq, applied: true })
    },
    provisionKey(kid, opts = {}) {
      keys.set(kid, { kid, publicKey: opts.publicKey ?? 'fake-public-key', ...(opts.notBefore ? { notBefore: opts.notBefore } : {}), ...(opts.notAfter ? { notAfter: opts.notAfter } : {}) })
      activeKids.add(kid); retiredKids.delete(kid)
    },
    rotateKey(oldKid, newKid) {
      if (!activeKids.has(newKid)) keys.set(newKid, { kid: newKid, publicKey: 'fake-public-key' })
      activeKids.add(newKid)
      void oldKid
    },
    retireKey(kid) {
      retiredKids.add(kid); activeKids.delete(kid)
      const k = keys.get(kid)
      if (k) keys.set(kid, { ...k, retired: true })
    },
    revoke(subject) {
      revoked[subject.kind].add(subject.value)
    },
    state() {
      return {
        activeKids: [...activeKids].sort(),
        retiredKids: [...retiredKids].sort(),
        revokedPrincipals: [...revoked.principal].sort(),
        revokedSessions: [...revoked.session].sort(),
        revokedModules: [...revoked.module].sort(),
        revokedJtis: [...revoked.jti].sort(),
        replayJtis: replay.size,
        controlSeq,
        engineCalls,
        deniedCalls
      }
    },
    setNow(ms: number) { nowMs = ms },
    nowMs() { return nowMs }
  }
  return ok(auth)
}
