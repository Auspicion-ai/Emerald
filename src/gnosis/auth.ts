import { createPrivateKey, createPublicKey, randomBytes, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { CONTRACTS, limitValue } from '../shared/emerald/canonical.js'
import { canonicalJsonString, computePolicyDigest, parseJsonStrict } from '../shared/emerald/canonical-json.js'
import {
  validateBridgeControlMessage,
  validateCapabilityToken,
  validateControlCapabilityClaims,
  type CapabilityKeyRecord,
  type CapabilityRevocationSet
} from '../shared/emerald/capability.js'
import { mapAuthorship, ok, refuse, type Authorship, type BridgeControlAck, type BridgeControlMessage, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'

export interface ModuleAuthContext {
  readonly correlationId: string
  readonly requestId?: string
  readonly actor: string
  readonly principal: string
  readonly authorship: Authorship
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: 'stdio' | 'http' | 'window'
  readonly sessionId?: string
  readonly module: string
  readonly operation: string
  readonly jti: string
  readonly signal?: AbortSignal
}

export interface ControlConnection {
  readonly connNonce: string
  authenticated: boolean
  lastSeq: number
  lastMessageHash: string
}

export interface BridgeAuthOptions {
  readonly now?: () => number
  readonly audience?: string
  readonly scope?: string
  readonly allowedModules?: readonly string[]
  readonly policyDigest?: string
  readonly keyIdRef?: string
  readonly capabilityKeys?: readonly CapabilityKeyRecord[]
  readonly controlKeys?: readonly { readonly kid: string; readonly publicKey: string; readonly notBefore?: string; readonly notAfter?: string; readonly retired?: boolean }[]
  readonly serviceName?: string
  readonly bridgeIdentity?: { readonly kid: string; readonly privateKeyPem: string }
}

interface RevocationEntry {
  readonly kind: 'principal' | 'session' | 'module' | 'jti'
  readonly value: string
  readonly retainUntil: number
}

const MODULE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

export class BridgeAuthState {
  private readonly now: () => number
  private audience: string
  private scope: string
  private allowedModules: Set<string>
  private policyDigest?: string
  private keyIdRef?: string
  private readonly capabilityKeys = new Map<string, CapabilityKeyRecord>()
  private readonly controlKeys = new Map<string, { publicKey: string; notBefore?: number; notAfter?: number; retired: boolean }>()
  private readonly capabilityReplay = new Map<string, number>()
  private readonly controlReplay = new Map<string, number>()
  private readonly revocations = new Map<string, RevocationEntry>()
  private readonly rateBuckets = new Map<string, { tokens: number; lastRefill: number; perMinute: number }>()
  private readonly revocationListeners = new Set<(subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }) => void>()
  private lastConnection: ControlConnection
  private readonly serviceName: string
  private readonly bridgeIdentity?: { readonly kid: string; readonly privateKeyPem: string }

  constructor(opts: BridgeAuthOptions = {}) {
    this.now = opts.now ?? (() => Date.now())
    this.audience = opts.audience ?? 'emerald-gnosis'
    this.scope = opts.scope ?? 'emerald-store:gnosis'
    const allowed = opts.allowedModules ?? (CONTRACTS.serviceAuthorization.allowedModules as readonly string[])
    this.allowedModules = new Set(allowed)
    this.policyDigest = opts.policyDigest
    this.keyIdRef = opts.keyIdRef
    for (const k of opts.capabilityKeys ?? []) this.capabilityKeys.set(k.kid, { ...k })
    for (const k of opts.controlKeys ?? []) {
      this.controlKeys.set(k.kid, {
        publicKey: k.publicKey,
        ...(k.notBefore !== undefined ? { notBefore: Date.parse(k.notBefore) } : {}),
        ...(k.notAfter !== undefined ? { notAfter: Date.parse(k.notAfter) } : {}),
        retired: k.retired ?? false
      })
    }
    this.serviceName = opts.serviceName ?? 'gnosis'
    this.bridgeIdentity = opts.bridgeIdentity
    this.lastConnection = this.freshConnection()
  }

  private freshConnection(): ControlConnection {
    return { connNonce: randomBytes(16).toString('hex'), authenticated: false, lastSeq: 0, lastMessageHash: '' }
  }

  createControlConnection(): ControlConnection {
    const conn = this.freshConnection()
    this.lastConnection = conn
    this.pruneControlReplay()
    return conn
  }

  issueControlHello(): { readonly connNonce: string } {
    return { connNonce: this.createControlConnection().connNonce }
  }

  signControlHello(connNonce: string): { readonly connNonce: string; readonly bridgeKid: string; readonly bridgeSignature: string } | { readonly connNonce: string } {
    if (!this.bridgeIdentity) return { connNonce }
    try {
      const key = createPrivateKey(this.bridgeIdentity.privateKeyPem)
      const input = `provident-control-hello.${this.serviceName}.${connNonce}`
      const sig = cryptoSign(null, Buffer.from(input, 'utf8'), key).toString('base64url')
      return { connNonce, bridgeKid: this.bridgeIdentity.kid, bridgeSignature: sig }
    } catch {
      return { connNonce }
    }
  }

  onRevoke(listener: (subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }) => void): () => void {
    this.revocationListeners.add(listener)
    return () => this.revocationListeners.delete(listener)
  }

  private pruneCapabilityReplay(): void {
    const now = this.now()
    for (const [jti, exp] of this.capabilityReplay) {
      if (exp <= now) this.capabilityReplay.delete(jti)
    }
  }

  private pruneControlReplay(): void {
    const now = this.now()
    for (const [jti, exp] of this.controlReplay) {
      if (exp <= now) this.controlReplay.delete(jti)
    }
  }

  private policyStatus(): { ok: true } | { ok: false; reason: string } {
    if (!this.policyDigest) return { ok: false, reason: 'capability policy not approved' }
    if (!this.keyIdRef) return { ok: false, reason: 'capability policy keyIdRef missing' }
    const digest = computePolicyDigest({
      audience: this.audience,
      scope: this.scope,
      allowedModules: [...this.allowedModules].sort(),
      keyIdRef: this.keyIdRef
    }, { correlationId: 'policy' })
    if (!digest.ok) return { ok: false, reason: 'capability policy malformed' }
    if (digest.value !== this.policyDigest) return { ok: false, reason: 'capability policy digest mismatch' }
    return { ok: true }
  }

  private activeRevocations(): CapabilityRevocationSet {
    const now = this.now()
    const principals: string[] = []
    const sessions: string[] = []
    const modules: string[] = []
    const jtis: string[] = []
    for (const [key, entry] of this.revocations) {
      if (entry.retainUntil < now) { this.revocations.delete(key); continue }
      if (entry.kind === 'principal') principals.push(entry.value)
      else if (entry.kind === 'session') sessions.push(entry.value)
      else if (entry.kind === 'module') modules.push(entry.value)
      else jtis.push(entry.value)
    }
    return { principals, sessions, modules, jtis }
  }

  private keysForValidation(): CapabilityKeyRecord[] {
    return [...this.capabilityKeys.values()]
  }

  private checkRate(principal: string, ctx: CorrelationContext): Outcome<true> {
    const now = this.now()
    const burst = limitValue('MAX_RATE_BURST')
    const perMinute = limitValue('MAX_RATE_PER_MINUTE')
    let bucket = this.rateBuckets.get(principal)
    if (!bucket) {
      bucket = { tokens: burst, lastRefill: now, perMinute }
      this.rateBuckets.set(principal, bucket)
    }
    const elapsed = Math.max(0, now - bucket.lastRefill)
    const refill = Math.floor((elapsed / 60000) * perMinute)
    if (refill > 0) {
      bucket.tokens = Math.min(burst, bucket.tokens + refill)
      bucket.lastRefill = now
    }
    if (bucket.tokens <= 0) {
      return refuse('RateLimited', ctx, { subject: principal, detail: 'per-principal rate budget exhausted' })
    }
    bucket.tokens -= 1
    return ok(true)
  }

  validateModuleRequest(
    headers: Record<string, string | string[] | undefined>,
    operation: string
  ): Outcome<ModuleAuthContext> {
    const h = (name: string): string | undefined => {
      const v = headers[name.toLowerCase()] ?? headers[name]
      return Array.isArray(v) ? v[0] : v
    }
    const auth = h('authorization')
    const correlationId = h('x-provident-correlation') ?? 'missing-correlation'
    const moduleHeader = h('x-provident-module')
    const ctx: CorrelationContext = { correlationId }
    if (!auth || !auth.startsWith('Bearer ')) {
      return refuse('Unauthenticated', ctx, { field: 'authorization', detail: 'missing host capability' })
    }
    if (!moduleHeader) return refuse('Unauthenticated', ctx, { field: 'x-provident-module' })
    const policy = this.policyStatus()
    if (!policy.ok) {
      return refuse('ApprovalRequired', ctx, { field: 'policy', detail: policy.reason })
    }
    const token = auth.slice('Bearer '.length)
    this.pruneCapabilityReplay()
    const replayAdapter = {
      has: (jti: string): boolean => {
        const exp = this.capabilityReplay.get(jti)
        if (exp === undefined) return false
        if (exp <= this.now()) { this.capabilityReplay.delete(jti); return false }
        return true
      },
      add: (jti: string): void => { void jti }
    } as unknown as Set<string>
    const validated = validateCapabilityToken(token, ctx, {
      now: this.now(),
      expectedAudience: this.audience,
      expectedScope: this.scope,
      policy: { audience: this.audience, scope: this.scope, allowedModules: [...this.allowedModules], keyIdRef: this.keyIdRef! },
      keys: this.keysForValidation(),
      revoked: this.activeRevocations(),
      replay: replayAdapter
    })
    if (!validated.ok) return refuse('Unauthenticated', ctx, { field: validated.refusal.field, detail: 'host capability refused' })
    const claims = validated.value.payload
    if (claims.module !== moduleHeader) {
      return refuse('Unauthenticated', ctx, { field: 'x-provident-module', detail: 'module header mismatch' })
    }
    const matrix = CONTRACTS.serviceAuthorization as {
      allowedModules: readonly string[]
      moduleOperations: Record<string, readonly string[]>
      routeRestrictions: { reviewApprovalOperations: { operations: readonly string[]; modules: readonly string[]; roles: readonly string[]; origin?: string; transports?: readonly string[]; mcpExposed?: boolean } }
      mutatingOperations: readonly string[]
    }
    if (!matrix.allowedModules.includes(claims.module) || !this.allowedModules.has(claims.module)) {
      return refuse('Unauthenticated', ctx, { field: 'module', detail: 'module not allowed' })
    }
    const moduleOps = matrix.moduleOperations[claims.module] ?? []
    const reviewRestriction = matrix.routeRestrictions.reviewApprovalOperations
    if (reviewRestriction.operations.includes(operation)) {
      const transports = reviewRestriction.transports ?? [reviewRestriction.origin ?? 'window']
      if (!reviewRestriction.modules.includes(claims.module) ||
          !reviewRestriction.roles.some((r) => claims.roles.includes(r)) ||
          !transports.includes(claims.transport) || claims.kind !== 'human' || !claims.sessionId) {
        return refuse('Unauthenticated', ctx, { field: 'roles', detail: 'route authority matrix refused' })
      }
    } else if (!moduleOps.includes(operation)) {
      return refuse('Unauthenticated', ctx, { field: 'module', detail: 'operation not allowed for module' })
    }
    const mapped = mapAuthorship({ kind: claims.kind, roles: claims.roles, transport: claims.transport })
    if (!mapped.ok) return refuse('Unauthenticated', ctx, { field: 'roles', detail: 'authorship mapping failed' })
    const effectiveRole = claims.kind === 'agent'
      ? 'agent'
      : ['admin', 'user', 'guest'].find((r) => claims.roles.includes(r)) ?? ''
    if (effectiveRole === 'guest' && matrix.mutatingOperations.includes(operation)) {
      return refuse('Unauthenticated', ctx, { field: 'roles', detail: 'guest mutation refused' })
    }
    if (this.capabilityReplay.size >= limitValue('MAX_JTI_CACHE_ENTRIES') && !this.capabilityReplay.has(claims.jti)) {
      return refuse('Unauthenticated', ctx, { field: 'authorization', detail: 'jti cache full' })
    }
    const rate = this.checkRate(claims.sub, ctx)
    if (!rate.ok) return rate
    this.capabilityReplay.set(claims.jti, claims.exp)
    return ok({
      correlationId,
      actor: claims.sub,
      principal: claims.sub,
      authorship: mapped.value,
      roles: claims.roles,
      kind: claims.kind,
      transport: claims.transport,
      ...(claims.sessionId ? { sessionId: claims.sessionId } : {}),
      module: claims.module,
      operation,
      jti: claims.jti
    })
  }

  handleControlMessage(conn: ControlConnection, raw: string | unknown): Outcome<BridgeControlAck> {
    const ctx: CorrelationContext = { correlationId: 'control' }
    let msg: unknown = raw
    if (typeof raw === 'string') {
      if (Buffer.byteLength(raw, 'utf8') > limitValue('MAX_CONTROL_MESSAGE_BYTES')) {
        return refuse('OversizeInput', ctx, { field: '/control', detail: 'control message exceeds MAX_CONTROL_MESSAGE_BYTES' })
      }
      try {
        msg = parseJsonStrict(raw, { maxDepth: 16, pointer: '/control' })
      } catch {
        return refuse('InvalidArgument', ctx, { field: '/control', detail: 'malformed control message' })
      }
    }
    if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
      const pre = msg as Record<string, unknown>
      if (pre.op === 'controlAuth' && typeof pre.capability === 'string' && Buffer.byteLength(pre.capability, 'utf8') > limitValue('MAX_CAPABILITY_TOKEN_BYTES')) {
        return refuse('Unauthenticated', ctx, { field: 'capability', detail: 'control capability token oversize' })
      }
    }
    const validated = validateBridgeControlMessage(msg, ctx)
    if (!validated.ok) {
      const name = validated.refusal.name === 'ValueOutOfRange' ? 'InvalidArgument' : validated.refusal.name
      return refuse(name, ctx, { field: validated.refusal.field, detail: validated.refusal.detail })
    }
    const m: BridgeControlMessage = validated.value
    const hash = canonicalJsonString(m)
    if (!conn.authenticated) {
      if (m.op !== 'controlAuth') return refuse('Unauthenticated', ctx, { field: '/op', detail: 'control channel not authenticated' })
      if (m.seq !== 1) return refuse('Unauthenticated', ctx, { field: '/seq', detail: 'controlAuth must be seq 1' })
      const authResult = this.verifyControlCapability(m.capability, conn.connNonce)
      if (!authResult.ok) return authResult
      conn.authenticated = true
      conn.lastSeq = m.seq
      conn.lastMessageHash = hash
      return ok({ seq: m.seq, applied: true })
    }
    if (m.seq === conn.lastSeq) {
      if (hash === conn.lastMessageHash) return ok({ seq: m.seq, applied: true })
      return refuse('InvalidArgument', ctx, { field: '/seq', detail: 'duplicate seq differs from original message' })
    }
    if (m.seq !== conn.lastSeq + 1) {
      return refuse('InvalidArgument', ctx, { field: '/seq', detail: 'control seq gap; resync required' })
    }
    if (m.op === 'controlAuth') {
      return refuse('InvalidArgument', ctx, { field: '/op', detail: 'connection already authenticated' })
    }
    if (m.op === 'provisionKey') {
      try {
        const key = createPublicKey(m.publicKey)
        if (key.asymmetricKeyType !== 'ed25519') return refuse('InvalidArgument', ctx, { field: '/publicKey', detail: 'publicKey must be Ed25519' })
      } catch {
        return refuse('InvalidArgument', ctx, { field: '/publicKey', detail: 'publicKey is not a valid PEM key' })
      }
      this.capabilityKeys.set(m.kid, {
        kid: m.kid,
        publicKey: m.publicKey,
        ...(m.notBefore !== undefined ? { notBefore: m.notBefore } : {}),
        ...(m.notAfter !== undefined ? { notAfter: m.notAfter } : {}),
        retired: false
      })
    } else if (m.op === 'overlapKey') {
      const existing = this.capabilityKeys.get(m.kid)
      if (!existing) return refuse('InvalidArgument', ctx, { field: '/kid', detail: 'unknown capability key' })
      if (existing.retired) return refuse('InvalidArgument', ctx, { field: '/kid', detail: 'cannot overlap a retired key' })
      const overlapUntil = Date.parse(m.overlapUntil)
      if (Number.isNaN(overlapUntil)) return refuse('InvalidArgument', ctx, { field: '/overlapUntil' })
      const notBefore = existing.notBefore ? Date.parse(existing.notBefore) : 0
      if (overlapUntil <= notBefore) return refuse('InvalidArgument', ctx, { field: '/overlapUntil', detail: 'overlap window is empty' })
      this.capabilityKeys.set(m.kid, { ...existing, notAfter: m.overlapUntil })
    } else if (m.op === 'retireKey') {
      const existing = this.capabilityKeys.get(m.kid)
      if (!existing) return refuse('InvalidArgument', ctx, { field: '/kid', detail: 'unknown capability key' })
      this.capabilityKeys.set(m.kid, { ...existing, retired: true })
    } else if (m.op === 'revoke') {
      const parsedRetain = Date.parse(m.retainUntil)
      if (Number.isNaN(parsedRetain)) return refuse('InvalidArgument', ctx, { field: '/retainUntil' })
      if (this.revocations.size >= limitValue('MAX_REVOCATION_ENTRIES')) {
        const active = [...this.revocations.values()].filter((e) => e.retainUntil >= this.now())
        if (active.length >= limitValue('MAX_REVOCATION_ENTRIES')) {
          return refuse('OversizeInput', ctx, { field: '/revoke', detail: 'revocation cache full' })
        }
        for (const [key, entry] of this.revocations) {
          if (entry.retainUntil < this.now()) this.revocations.delete(key)
        }
      }
      const minRetain = this.now() + limitValue('MAX_CAPABILITY_TTL_MS') + limitValue('MAX_CLOCK_SKEW_MS')
      const key = `${m.subject.kind}:${m.subject.value}`
      const existing = this.revocations.get(key)
      const retainUntil = Math.max(parsedRetain, minRetain, existing?.retainUntil ?? 0)
      this.revocations.set(key, { kind: m.subject.kind, value: m.subject.value, retainUntil })
      for (const listener of this.revocationListeners) {
        try { listener({ kind: m.subject.kind, value: m.subject.value }) } catch { /* revocation listener must not break control ack */ }
      }
    } else if (m.op === 'policyUpdate') {
      const allowed = [...m.allowedModules]
      const unique = new Set(allowed)
      if (allowed.length === 0 || allowed.length > limitValue('MAX_POLICY_MODULES') || unique.size !== allowed.length || !allowed.every((name) => MODULE_NAME_RE.test(name))) {
        return refuse('InvalidArgument', ctx, { field: '/allowedModules', detail: 'allowedModules must be sorted unique conforming module names' })
      }
      const sorted = [...allowed].sort()
      if (allowed.some((name, i) => name !== sorted[i])) {
        return refuse('InvalidArgument', ctx, { field: '/allowedModules', detail: 'allowedModules must be sorted' })
      }
      const digest = computePolicyDigest({ audience: m.audience, scope: m.scope, allowedModules: sorted, keyIdRef: m.keyIdRef }, ctx)
      if (!digest.ok || digest.value !== m.policyDigest) {
        return refuse('ApprovalRequired', ctx, { field: '/policyDigest', detail: 'policy digest does not match canonical policy' })
      }
      this.allowedModules = new Set(sorted)
      this.policyDigest = m.policyDigest
      this.keyIdRef = m.keyIdRef
      this.audience = m.audience
      this.scope = m.scope
    }
    conn.lastSeq = m.seq
    conn.lastMessageHash = hash
    return ok({ seq: m.seq, applied: true })
  }

  handleControl(raw: string | unknown, expectedNonce?: string): Outcome<BridgeControlAck> {
    if (expectedNonce !== undefined && expectedNonce !== this.lastConnection.connNonce) {
      return refuse('Unauthenticated', { correlationId: 'control' }, { field: '/controlAuth/connNonce', detail: 'connection nonce mismatch' })
    }
    return this.handleControlMessage(this.lastConnection, raw)
  }

  private verifyControlCapability(token: string, connNonce: string): Outcome<true> {
    const ctx: CorrelationContext = { correlationId: 'control-auth' }
    if (typeof token !== 'string' || Buffer.byteLength(token, 'utf8') > limitValue('MAX_CAPABILITY_TOKEN_BYTES')) {
      return refuse('Unauthenticated', ctx, { field: 'capability', detail: 'control capability token oversize' })
    }
    const parts = token.split('.')
    if (parts.length !== 3) return refuse('Unauthenticated', ctx, { field: 'capability' })
    try {
      const headerBytes = Buffer.from(parts[0]!, 'base64url')
      const payloadBytes = Buffer.from(parts[1]!, 'base64url')
      if (headerBytes.toString('base64url') !== parts[0] || payloadBytes.toString('base64url') !== parts[1]) {
        return refuse('Unauthenticated', ctx, { field: 'capability' })
      }
      const headerJson = headerBytes.toString('utf8')
      const payloadJson = payloadBytes.toString('utf8')
      const header = parseJsonStrict(headerJson, { maxDepth: 4 }) as Record<string, unknown>
      const payload = parseJsonStrict(payloadJson, { maxDepth: 4 })
      if (typeof header.alg !== 'string' || header.alg !== 'Ed25519' || typeof header.kid !== 'string') {
        return refuse('Unauthenticated', ctx, { field: 'header' })
      }
      if (Object.keys(header).some((k) => k !== 'alg' && k !== 'kid')) return refuse('Unauthenticated', ctx, { field: 'header' })
      if (canonicalJsonString(header) !== headerJson || canonicalJsonString(payload) !== payloadJson) {
        return refuse('Unauthenticated', ctx, { field: 'capability' })
      }
      const claims = validateControlCapabilityClaims(payload, ctx, { now: this.now(), connNonce })
      if (!claims.ok) return refuse('Unauthenticated', ctx, { field: claims.refusal.field })
      if (header.kid !== claims.value.kid) return refuse('Unauthenticated', ctx, { field: 'kid' })
      const key = this.controlKeys.get(claims.value.kid)
      if (!key || key.retired) return refuse('Unauthenticated', ctx, { field: 'kid' })
      if (key.notBefore !== undefined && this.now() < key.notBefore) return refuse('Unauthenticated', ctx, { field: 'kid' })
      if (key.notAfter !== undefined && this.now() >= key.notAfter) return refuse('Unauthenticated', ctx, { field: 'kid' })
      this.pruneControlReplay()
      if (this.controlReplay.has(claims.value.jti)) return refuse('Unauthenticated', ctx, { field: 'jti' })
      const sig = Buffer.from(parts[2]!, 'base64url')
      if (sig.length !== 64 || sig.toString('base64url') !== parts[2]) return refuse('Unauthenticated', ctx, { field: 'signature' })
      const signingInput = `${parts[0]}.${parts[1]}`
      const verified = cryptoVerify(null, Buffer.from(signingInput, 'utf8'), createPublicKey(key.publicKey), sig)
      if (!verified) return refuse('Unauthenticated', ctx, { field: 'signature' })
      if (this.controlReplay.size >= limitValue('MAX_JTI_CACHE_ENTRIES')) return refuse('Unauthenticated', ctx, { field: 'jti' })
      this.controlReplay.set(claims.value.jti, claims.value.exp)
      return ok(true)
    } catch {
      return refuse('Unauthenticated', ctx, { field: 'capability' })
    }
  }

  getPolicy(): { readonly audience: string; readonly scope: string; readonly allowedModules: readonly string[]; readonly policyDigest?: string; readonly keyIdRef?: string } {
    return { audience: this.audience, scope: this.scope, allowedModules: [...this.allowedModules], policyDigest: this.policyDigest, keyIdRef: this.keyIdRef }
  }

  getCapabilityKeys(): readonly CapabilityKeyRecord[] { return this.keysForValidation() }
  getNonce(): string { return this.lastConnection.connNonce }
  getRevocationCount(): number {
    const r = this.activeRevocations()
    return (r.principals?.length ?? 0) + (r.sessions?.length ?? 0) + (r.modules?.length ?? 0) + (r.jtis?.length ?? 0)
  }
}
