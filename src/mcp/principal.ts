import { AI_TIER_ORDER } from '../shared/emerald/ai-tier.js'
import { mapAuthorship, ok, refuse, type CorrelationContext, type InvocationHandle, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import { deepFreeze } from './errors.js'
import { TOOL_GROUPS, type FoundationRole, type Principal, type PrincipalResolver, type ToolGroup, type TransportKind } from './types.js'

const PRINCIPAL_KEYS = new Set([
  'actorId', 'transport', 'roles', 'kind', 'authorship', 'grantedGroups', 'aiTier', 'reviewRequired', 'sessionId'
])
const ROLE_VALUES: readonly FoundationRole[] = ['admin', 'user', 'guest']
const SESSION_RE = /^[A-Za-z0-9._:-]{1,128}$/

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (c >= 0xdc00 && c <= 0xdfff) return true
  }
  return false
}

export function effectiveRole(principal: Pick<Principal, 'kind' | 'roles'>): FoundationRole | 'agent' {
  if (principal.kind === 'agent') return 'agent'
  return ROLE_VALUES.find((r) => principal.roles.includes(r)) ?? 'guest'
}

export function validatePrincipalValue(value: unknown, ctx: CorrelationContext): Outcome<Principal> {
  if (!isPlainObject(value)) return refuse('NotAuthorized', ctx, { field: 'principal', detail: 'malformed principal' })
  for (const key of Object.keys(value)) {
    if (!PRINCIPAL_KEYS.has(key)) return refuse('NotAuthorized', ctx, { field: `principal/${key}`, detail: 'malformed principal' })
  }
  const actorId = value.actorId
  if (typeof actorId !== 'string' || actorId.length === 0 || actorId.length > 128 || hasLoneSurrogate(actorId) || /[\u0000-\u001f\u007f]/.test(actorId)) {
    return refuse('NotAuthorized', ctx, { field: 'principal/actorId', detail: 'malformed principal actor id' })
  }
  const transport = value.transport
  if (transport !== 'stdio' && transport !== 'http' && transport !== 'window') {
    return refuse('NotAuthorized', ctx, { field: 'principal/transport', detail: 'malformed principal transport' })
  }
  const kind = value.kind
  if (kind !== 'human' && kind !== 'agent') {
    return refuse('NotAuthorized', ctx, { field: 'principal/kind', detail: 'malformed principal kind' })
  }
  const rolesRaw = value.roles
  if (!Array.isArray(rolesRaw) || rolesRaw.length > 3) {
    return refuse('NotAuthorized', ctx, { field: 'principal/roles', detail: 'malformed principal roles' })
  }
  const roles: FoundationRole[] = []
  const seenRoles = new Set<string>()
  for (const role of rolesRaw) {
    if (role !== 'admin' && role !== 'user' && role !== 'guest') {
      return refuse('NotAuthorized', ctx, { field: 'principal/roles', detail: 'malformed principal roles' })
    }
    if (seenRoles.has(role)) return refuse('NotAuthorized', ctx, { field: 'principal/roles', detail: 'duplicate principal role' })
    seenRoles.add(role)
    roles.push(role)
  }
  const mapped = mapAuthorship({ kind, roles, transport })
  if (!mapped.ok) return refuse('NotAuthorized', ctx, { field: 'principal/roles', detail: 'authorship mapping failed' })
  if (value.authorship !== mapped.value) {
    return refuse('NotAuthorized', ctx, { field: 'principal/authorship', detail: 'principal authorship disagrees with canonical mapping' })
  }
  if (!Array.isArray(value.grantedGroups) || value.grantedGroups.length > TOOL_GROUPS.length) {
    return refuse('NotAuthorized', ctx, { field: 'principal/grantedGroups', detail: 'malformed principal groups' })
  }
  const granted: ToolGroup[] = []
  const seenGroups = new Set<string>()
  for (const g of value.grantedGroups) {
    if (typeof g !== 'string' || !(TOOL_GROUPS as readonly string[]).includes(g) || seenGroups.has(g)) {
      return refuse('NotAuthorized', ctx, { field: 'principal/grantedGroups', detail: 'malformed or unknown principal group' })
    }
    seenGroups.add(g)
    granted.push(g as ToolGroup)
  }
  if (typeof value.aiTier !== 'string' || !(AI_TIER_ORDER as readonly string[]).includes(value.aiTier)) {
    return refuse('NotAuthorized', ctx, { field: 'principal/aiTier', detail: 'malformed principal AI tier' })
  }
  if (typeof value.reviewRequired !== 'boolean') {
    return refuse('NotAuthorized', ctx, { field: 'principal/reviewRequired', detail: 'malformed principal reviewRequired setting' })
  }
  let sessionId: string | undefined
  if (value.sessionId !== undefined) {
    if (typeof value.sessionId !== 'string' || !SESSION_RE.test(value.sessionId) || hasLoneSurrogate(value.sessionId)) {
      return refuse('NotAuthorized', ctx, { field: 'principal/sessionId', detail: 'malformed session id' })
    }
    sessionId = value.sessionId
  }
  if (transport === 'window' && sessionId === undefined) {
    return refuse('SessionRequired', ctx, { field: 'sessionId', detail: 'live window session required' })
  }
  const clean: Principal = {
    actorId,
    transport: transport as TransportKind,
    roles: deepFreeze([...roles]),
    kind,
    authorship: mapped.value,
    grantedGroups: deepFreeze([...granted]),
    aiTier: value.aiTier as Principal['aiTier'],
    reviewRequired: value.reviewRequired,
    ...(sessionId !== undefined ? { sessionId } : {})
  }
  return ok(deepFreeze(clean))
}

export function resolvePrincipal(
  resolver: PrincipalResolver,
  invocation: InvocationHandle,
  toolCtx: { tool: string; uiAction?: string },
  ctx: CorrelationContext
): Outcome<Principal> {
  if (invocation === null || invocation === undefined || (typeof invocation !== 'object' && typeof invocation !== 'function')) {
    return refuse('NotAuthorized', ctx, { field: 'invocation', detail: 'opaque invocation handle required' })
  }
  let resolved: Outcome<Principal>
  try {
    resolved = resolver.resolve(invocation, toolCtx)
  } catch {
    return refuse('InternalError', ctx, { field: 'invocation', detail: 'principal resolution failed' })
  }
  if (!isPlainObject(resolved) || typeof resolved.ok !== 'boolean') {
    return refuse('InternalError', ctx, { field: 'invocation', detail: 'principal resolution failed' })
  }
  if (!resolved.ok) return resolved
  return validatePrincipalValue(resolved.value, ctx)
}
