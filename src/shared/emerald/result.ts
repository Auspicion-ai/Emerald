import { AUTHORSHIP_MAPPING, limitValue, refusalMeta, isRefusalName, type RefusalName, type SubsystemName } from './canonical.js'
import { redactDetail } from './log.js'

export type { RefusalName, SubsystemName }

export interface Refusal {
  readonly name: RefusalName
  readonly subject?: string
  readonly field?: string
  readonly detail?: string
  readonly correlationId: string
}

export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal }

export function ok<T>(value: T): Outcome<T> {
  return { ok: true, value }
}

function safeCorrelationId(ctx: unknown): string {
  const raw = ctx && typeof ctx === 'object' ? (ctx as { correlationId?: unknown }).correlationId : undefined
  if (typeof raw === 'string' && raw.length > 0 && raw.length <= limitValue('MAX_CORRELATION_ID_CHARS')) {
    return raw
  }
  return 'unknown'
}

function safeBoundedId(value: unknown, preservePointer = false): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  const max = 256
  const points = Array.from(value)
  const bounded = points.length > max ? points.slice(0, max).join('') : value
  const redacted = preservePointer
    ? bounded.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
    : redactDetail(bounded, max)
  return redacted.length > 0 ? redacted : undefined
}

export function refuse(
  name: RefusalName,
  ctx: CorrelationContext,
  extra?: { subject?: string; field?: string; detail?: string }
): { readonly ok: false; readonly refusal: Refusal } {
  const correlationId = safeCorrelationId(ctx)
  if (typeof name !== 'string' || !isRefusalName(name)) {
    return {
      ok: false,
      refusal: {
        name: 'SchemaMismatch',
        subject: 'canonical.refusals',
        field: '/name',
        detail: 'unknown canonical refusal name',
        correlationId
      }
    }
  }
  const refusal: { name: RefusalName; correlationId: string; subject?: string; field?: string; detail?: string } = {
    name,
    correlationId
  }
  const subject = safeBoundedId(extra?.subject)
  if (subject !== undefined) refusal.subject = subject
  const field = safeBoundedId(extra?.field, true)
  if (field !== undefined) refusal.field = field
  if (extra?.detail !== undefined) {
    const max = limitValue('MAX_LOG_DETAIL_CHARS')
    const redacted = redactDetail(extra.detail, max)
    if (redacted.length > 0) refusal.detail = redacted
  }
  return { ok: false, refusal }
}

export interface CorrelationContext {
  readonly correlationId: string
  readonly requestId?: string
  readonly actor?: string
  readonly signal?: AbortSignal
}

export type Authorship = 'Agent' | 'Operator' | 'User'

export interface ClockPort {
  now(): string
}

export type IdKind = 'document' | 'project' | 'correlation' | 'request' | 'preview' | 'review'
export const ID_KINDS: readonly IdKind[] = ['document', 'project', 'correlation', 'request', 'preview', 'review']

export interface IdPort {
  mint(kind: IdKind): string
}

export interface IdSequence {
  readonly document: readonly string[]
  readonly project: readonly string[]
  readonly correlation: readonly string[]
  readonly request: readonly string[]
  readonly preview: readonly string[]
  readonly review: readonly string[]
}

export type ChangeOrigin = 'llm' | 'mcp' | 'human'

export interface TransportContext {
  readonly principal: string
  readonly authorship: Authorship
  readonly origin: ChangeOrigin
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: string
  readonly sessionId?: string
  readonly correlationId: string
  readonly requestId?: string
  readonly actor?: string
}

export interface InvocationHandle {
  readonly opaque: unique symbol
}

export interface ServiceRequestOptions {
  readonly invocation: InvocationHandle
}

export interface CapabilityClaims {
  readonly v: 1
  readonly aud: string
  readonly scope: string
  readonly sub: string
  readonly module: string
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: string
  readonly sessionId?: string
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

export type BridgeControlMessage =
  | { readonly seq: number; readonly op: 'provisionKey'; readonly kid: string; readonly alg: 'Ed25519'; readonly publicKey: string; readonly notBefore: string; readonly notAfter?: string }
  | { readonly seq: number; readonly op: 'overlapKey'; readonly kid: string; readonly overlapUntil: string }
  | { readonly seq: number; readonly op: 'retireKey'; readonly kid: string }
  | { readonly seq: number; readonly op: 'revoke'; readonly subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }; readonly at: string; readonly retainUntil: string; readonly reason?: string }
  | { readonly seq: number; readonly op: 'policyUpdate'; readonly policyDigest: string; readonly audience: string; readonly scope: string; readonly allowedModules: readonly string[]; readonly keyIdRef: string }
  | { readonly seq: number; readonly op: 'controlAuth'; readonly capability: string }

export interface BridgeControlAck {
  readonly seq: number
  readonly applied: boolean
  readonly error?: string
}

export interface ControlCapabilityClaims {
  readonly v: 1
  readonly typ: 'control'
  readonly aud: 'provident-control'
  readonly scope: 'service-control'
  readonly sub: 'host'
  readonly connNonce: string
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

const FOUNDATION_ROLES = new Set(['admin', 'user', 'guest'])

/**
 * Canonical mapAuthorship (single source: canonical contracts.authorshipMapping).
 * roles is the foundation role set subset of admin|user|guest; precedence
 * admin > user > guest. `operator` is not a signed foundation role. Agent rows
 * require roles: []. Omitted combinations fail closed (NotAuthorized).
 */
export function mapAuthorship(principal: {
  readonly kind: 'human' | 'agent'
  readonly roles: readonly string[]
  readonly transport: string
}): Outcome<Authorship> {
  const deny = (field: string): Outcome<never> => ({
    ok: false,
    refusal: { name: 'NotAuthorized', field, correlationId: 'unknown' }
  })
  if (!principal || (principal.kind !== 'human' && principal.kind !== 'agent')) return deny('kind')
  if (!Array.isArray(principal.roles)) return deny('roles')
  const transport = principal.transport
  if (typeof transport !== 'string' || transport.length === 0) return deny('transport')
  if (principal.kind === 'agent') {
    if (principal.roles.length !== 0) return deny('roles')
    const row = AUTHORSHIP_MAPPING.find(
      (r) => r.kind === 'agent' && r.transport.split('|').includes(transport)
    )
    if (!row) return deny('transport')
    return ok(row.authorship)
  }
  if (principal.roles.length === 0) return deny('roles')
  const unique = new Set(principal.roles)
  if (unique.size !== principal.roles.length) return deny('roles')
  for (const role of principal.roles) {
    if (typeof role !== 'string' || !FOUNDATION_ROLES.has(role)) return deny('roles')
  }
  const effective = ['admin', 'user', 'guest'].find((role) => unique.has(role))
  if (!effective) return deny('roles')
  const row = AUTHORSHIP_MAPPING.find(
    (r) =>
      r.kind === 'human' &&
      r.effectiveRole === effective &&
      r.transport.split('|').includes(transport)
  )
  if (!row) return deny('transport')
  return ok(row.authorship)
}
