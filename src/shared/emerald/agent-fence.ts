import { createHash } from 'node:crypto'
import { CONTRACTS, limitValue } from './canonical.js'
import { canonicalJsonString } from './canonical-json.js'
import { ok, refuse, type ChangeOrigin, type CorrelationContext, type Outcome } from './result.js'
import { isPlainObject, validateProjectPath } from './validate.js'

export type AgentFenceSchema = 'emerald-agent-fence/1'
export type AgentFenceReadMode = 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
export type AgentFenceWriteMode = 'whole' | 'section-between-line-anchors' | 'deny'
export type AgentFenceDerivedKind = 'fact' | 'derived-document'

export interface AgentFenceLineRange { startLine: number; endLine: number }
export interface AgentFenceLineAnchor { nodeId: string; textSha256: string }
export interface AgentFenceSection { start: AgentFenceLineAnchor; end: AgentFenceLineAnchor }
export interface AgentFenceDeclarationSelector { nodeId?: string; symbolId?: string; name?: string }
export type AgentFenceReadRule =
  | { kind: 'whole' }
  | { kind: 'line-ranges'; ranges: readonly AgentFenceLineRange[] }
  | { kind: 'declaration-signature'; declarations: readonly AgentFenceDeclarationSelector[] }
  | { kind: 'deny' }
export type AgentFenceWriteRule =
  | { kind: 'whole' }
  | { kind: 'section-between-line-anchors'; sections: readonly AgentFenceSection[] }
  | { kind: 'deny' }
export interface AgentFenceDerivedRule {
  kind: AgentFenceDerivedKind
  read: 'allow' | 'deny'
  write: 'allow' | 'deny'
  factKeyPrefix?: string
  documentType?: 'test-run'
  profileIds?: readonly string[]
}
export interface AgentFenceFileRule {
  projectId: string
  paths?: readonly string[]
  pathPrefixes?: readonly string[]
  excludePaths?: readonly string[]
  read: AgentFenceReadRule
  write: AgentFenceWriteRule
}
export interface AgentFenceIdentityMatch {
  principalIds?: readonly string[]
  modules?: readonly string[]
  transports?: readonly string[]
}
export interface AgentFencePolicy {
  policyId: string
  policyVersion: number
  scopeKind: 'blanket' | 'principal'
  match: AgentFenceIdentityMatch
  defaultAction: 'deny'
  files: readonly AgentFenceFileRule[]
  derived?: readonly AgentFenceDerivedRule[]
  requestsAllowed?: boolean
}
export interface AgentFencePolicySnapshot {
  schema: AgentFenceSchema
  requireFenceForAgents: boolean
  policies: readonly AgentFencePolicy[]
  policyDigest: string
  approvedBy: string
  approvedAt: string
}
export interface AgentFenceRequestEnvelope {
  schema: AgentFenceSchema
  files: readonly AgentFenceFileRule[]
  derived?: readonly AgentFenceDerivedRule[]
  requestId?: string
}
export interface AgentFenceIdentity {
  principalId?: string
  kind: 'human' | 'agent'
  roles?: readonly string[]
  module?: string
  tool?: string
  origin?: ChangeOrigin
  transport?: string
}
export interface AgentFenceScopeSnapshot {
  files: readonly AgentFenceFileRule[]
  derived: readonly AgentFenceDerivedRule[]
}
export interface AgentFenceContext {
  readonly active: boolean
  readonly strict: boolean
  readonly policyId?: string
  readonly policyVersion?: number
  readonly policyDigest?: string
  readonly requestDigest?: string
  readonly fenceDigest?: string
  readonly principalId?: string
  readonly requestScoped: boolean
  readonly policies: readonly AgentFencePolicy[]
  readonly envelope?: AgentFenceRequestEnvelope
  readonly derived: readonly AgentFenceDerivedRule[]
}
export interface AgentFenceReviewBinding {
  active: boolean
  policyId?: string
  policyVersion?: number
  policyDigest?: string
  fenceDigest?: string
  principalId?: string
  requestScoped: boolean
  requestDigest?: string
  scope?: AgentFenceScopeSnapshot
}
export interface AgentFenceAnchorResolution {
  status: 'resolved' | 'missing' | 'ambiguous' | 'mismatch' | 'stale'
  order?: number
}
export interface AgentFenceAnchorResolver {
  resolveAnchor(anchor: AgentFenceLineAnchor): AgentFenceAnchorResolution
}
export interface AgentFenceFileScopeDecision {
  readonly active: boolean
  readonly read?: AgentFenceReadRule
  readonly write?: AgentFenceWriteRule
}

export const AGENT_FENCE_RESERVED_ARG_KEYS: readonly string[] = ((CONTRACTS as any).agentFence?.reservedArgKeys ?? []) as readonly string[]

const SNAPSHOT_KEYS = new Set(['schema', 'requireFenceForAgents', 'policies', 'policyDigest', 'approvedBy', 'approvedAt'])
const POLICY_KEYS = new Set(['policyId', 'policyVersion', 'scopeKind', 'match', 'defaultAction', 'files', 'derived', 'requestsAllowed'])
const MATCH_KEYS = new Set(['principalIds', 'modules', 'transports'])
const FILE_RULE_KEYS = new Set(['projectId', 'paths', 'pathPrefixes', 'excludePaths', 'read', 'write'])
const DERIVED_KEYS = new Set(['kind', 'read', 'write', 'factKeyPrefix', 'documentType', 'profileIds'])
const READ_KEYS: Record<string, readonly string[]> = {
  whole: ['kind'], deny: ['kind'], 'line-ranges': ['kind', 'ranges'], 'declaration-signature': ['kind', 'declarations']
}
const WRITE_KEYS: Record<string, readonly string[]> = {
  whole: ['kind'], deny: ['kind'], 'section-between-line-anchors': ['kind', 'sections']
}
const ENVELOPE_KEYS = new Set(['schema', 'files', 'derived', 'requestId'])
const CONTEXT_KEYS = new Set(['active', 'strict', 'policyId', 'policyVersion', 'policyDigest', 'requestDigest', 'fenceDigest', 'principalId', 'requestScoped', 'policies', 'envelope', 'derived'])
const BINDING_KEYS = new Set(['active', 'policyId', 'policyVersion', 'policyDigest', 'fenceDigest', 'principalId', 'requestScoped', 'requestDigest', 'scope'])
const SCOPE_KEYS = new Set(['files', 'derived'])
const HEX64 = /^[a-f0-9]{64}$/
const NODE_ID = /^l:[1-9][0-9]{0,8}$/
const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v)
  }
  return value
}

export function inactiveAgentFenceContext(): AgentFenceContext {
  return deepFreeze({ active: false, strict: false, requestScoped: false, policies: [], derived: [] })
}

function closed(value: unknown, keys: Set<string>, ctx: CorrelationContext, field: string): Outcome<Record<string, unknown>> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field, detail: 'expected object' })
  for (const key of Object.keys(value)) {
    if (!keys.has(key)) return refuse('UnknownField', ctx, { field: `${field}/${key}`, detail: 'unrecognized field' })
  }
  return ok(value)
}

function nonEmptyString(value: unknown, ctx: CorrelationContext, field: string, max = 128): Outcome<string> {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return refuse('InvalidArgument', ctx, { field })
  return ok(value)
}

function stringArray(value: unknown, ctx: CorrelationContext, field: string, maxItems: number, nonEmpty = false): Outcome<readonly string[]> {
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field })
  if (value.length > maxItems) return refuse('OversizeInput', ctx, { field, detail: `exceeds limit MAX_FENCE_RULES` })
  if (nonEmpty && value.length === 0) return refuse('InvalidArgument', ctx, { field, detail: 'non-empty array required' })
  const out: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i]
    if (typeof item !== 'string' || item.length === 0 || item.length > 256) return refuse('InvalidArgument', ctx, { field: `${field}/${i}` })
    if (seen.has(item)) return refuse('InvalidArgument', ctx, { field: `${field}/${i}`, detail: 'duplicate value' })
    seen.add(item); out.push(item)
  }
  return ok(out)
}

function pathList(value: unknown, ctx: CorrelationContext, field: string): Outcome<readonly string[]> {
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field })
  if (value.length > limitValue('MAX_FENCE_RULES')) return refuse('OversizeInput', ctx, { field, detail: 'limit MAX_FENCE_RULES exceeded' })
  const out: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const p = validateProjectPath(value[i], ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: `${field}/${i}`, detail: p.refusal.detail })
    out.push(p.value)
  }
  return ok(out)
}

function validateReadRule(value: unknown, ctx: CorrelationContext, field: string): Outcome<AgentFenceReadRule> {
  if (!isPlainObject(value) || typeof value.kind !== 'string' || !(value.kind in READ_KEYS)) return refuse('ValueOutOfRange', ctx, { field: `${field}/kind` })
  const keys = new Set(READ_KEYS[value.kind])
  const c = closed(value, keys, ctx, field)
  if (!c.ok) return c as Outcome<never>
  const max = limitValue('MAX_FENCE_RANGES')
  if (value.kind === 'whole' || value.kind === 'deny') return ok({ kind: value.kind })
  if (value.kind === 'line-ranges') {
    if (!Array.isArray(value.ranges) || value.ranges.length === 0) return refuse('InvalidArgument', ctx, { field: `${field}/ranges` })
    if (value.ranges.length > max) return refuse('OversizeInput', ctx, { field: `${field}/ranges`, detail: 'limit MAX_FENCE_RANGES exceeded' })
    const ranges: AgentFenceLineRange[] = []
    for (let i = 0; i < value.ranges.length; i += 1) {
      const r = value.ranges[i]
      if (!isPlainObject(r)) return refuse('InvalidArgument', ctx, { field: `${field}/ranges/${i}` })
      for (const k of Object.keys(r)) if (k !== 'startLine' && k !== 'endLine') return refuse('UnknownField', ctx, { field: `${field}/ranges/${i}/${k}` })
      if (typeof r.startLine !== 'number' || typeof r.endLine !== 'number' || !Number.isInteger(r.startLine) || !Number.isInteger(r.endLine) || r.startLine < 1 || r.endLine < r.startLine || r.endLine > limitValue('MAX_SOURCE_FILE_LINES')) {
        return refuse('ValueOutOfRange', ctx, { field: `${field}/ranges/${i}` })
      }
      ranges.push({ startLine: r.startLine, endLine: r.endLine })
    }
    return ok({ kind: 'line-ranges', ranges })
  }
  const decls = value.declarations
  if (!Array.isArray(decls) || decls.length === 0) return refuse('InvalidArgument', ctx, { field: `${field}/declarations` })
  if (decls.length > max) return refuse('OversizeInput', ctx, { field: `${field}/declarations`, detail: 'limit MAX_FENCE_RANGES exceeded' })
  const out: AgentFenceDeclarationSelector[] = []
  for (let i = 0; i < decls.length; i += 1) {
    const d = decls[i]
    if (!isPlainObject(d)) return refuse('InvalidArgument', ctx, { field: `${field}/declarations/${i}` })
    const c2 = closed(d, new Set(['nodeId', 'symbolId', 'name']), ctx, `${field}/declarations/${i}`)
    if (!c2.ok) return c2 as Outcome<never>
    const keysUsed = ['nodeId', 'symbolId', 'name'].filter((k) => d[k] !== undefined)
    if (keysUsed.length === 0) return refuse('InvalidArgument', ctx, { field: `${field}/declarations/${i}` })
    const sel: AgentFenceDeclarationSelector = {}
    for (const k of keysUsed) {
      const v = d[k]
      if (typeof v !== 'string' || v.length === 0 || v.length > 256) return refuse('InvalidArgument', ctx, { field: `${field}/declarations/${i}/${k}` })
      ;(sel as any)[k] = v
    }
    out.push(sel)
  }
  return ok({ kind: 'declaration-signature', declarations: out })
}

function validateAnchor(value: unknown, ctx: CorrelationContext, field: string): Outcome<AgentFenceLineAnchor> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  const c = closed(value, new Set(['nodeId', 'textSha256']), ctx, field)
  if (!c.ok) return c as Outcome<never>
  if (typeof value.nodeId !== 'string' || !NODE_ID.test(value.nodeId)) return refuse('InvalidArgument', ctx, { field: `${field}/nodeId` })
  if (typeof value.textSha256 !== 'string' || !HEX64.test(value.textSha256)) return refuse('InvalidArgument', ctx, { field: `${field}/textSha256` })
  return ok({ nodeId: value.nodeId, textSha256: value.textSha256 })
}

function validateWriteRule(value: unknown, ctx: CorrelationContext, field: string): Outcome<AgentFenceWriteRule> {
  if (!isPlainObject(value) || typeof value.kind !== 'string' || !(value.kind in WRITE_KEYS)) return refuse('ValueOutOfRange', ctx, { field: `${field}/kind` })
  const c = closed(value, new Set(WRITE_KEYS[value.kind]), ctx, field)
  if (!c.ok) return c as Outcome<never>
  if (value.kind !== 'section-between-line-anchors') return ok({ kind: value.kind as 'whole' | 'deny' })
  const max = limitValue('MAX_FENCE_RANGES')
  if (!Array.isArray(value.sections) || value.sections.length === 0) return refuse('InvalidArgument', ctx, { field: `${field}/sections` })
  if (value.sections.length > max) return refuse('OversizeInput', ctx, { field: `${field}/sections`, detail: 'limit MAX_FENCE_RANGES exceeded' })
  const sections: AgentFenceSection[] = []
  for (let i = 0; i < value.sections.length; i += 1) {
    const s = value.sections[i]
    if (!isPlainObject(s)) return refuse('InvalidArgument', ctx, { field: `${field}/sections/${i}` })
    const c2 = closed(s, new Set(['start', 'end']), ctx, `${field}/sections/${i}`)
    if (!c2.ok) return c2 as Outcome<never>
    const start = validateAnchor(s.start, ctx, `${field}/sections/${i}/start`)
    if (!start.ok) return start
    const end = validateAnchor(s.end, ctx, `${field}/sections/${i}/end`)
    if (!end.ok) return end
    if (start.value.nodeId === end.value.nodeId) return refuse('InvalidArgument', ctx, { field: `${field}/sections/${i}`, detail: 'start and end anchors must differ' })
    sections.push({ start: start.value, end: end.value })
  }
  return ok({ kind: 'section-between-line-anchors', sections })
}

function validateDerivedRule(value: unknown, ctx: CorrelationContext, field: string): Outcome<AgentFenceDerivedRule> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  const c = closed(value, DERIVED_KEYS, ctx, field)
  if (!c.ok) return c as Outcome<never>
  if (value.kind !== 'fact' && value.kind !== 'derived-document') return refuse('ValueOutOfRange', ctx, { field: `${field}/kind` })
  if (value.read !== 'allow' && value.read !== 'deny') return refuse('ValueOutOfRange', ctx, { field: `${field}/read` })
  if (value.write !== 'allow' && value.write !== 'deny') return refuse('ValueOutOfRange', ctx, { field: `${field}/write` })
  const out: AgentFenceDerivedRule = { kind: value.kind, read: value.read, write: value.write }
  if (value.kind === 'fact') {
    if (value.documentType !== undefined) return refuse('UnknownField', ctx, { field: `${field}/documentType` })
    if (value.factKeyPrefix !== undefined) {
      if (typeof value.factKeyPrefix !== 'string' || value.factKeyPrefix.length === 0 || value.factKeyPrefix.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('InvalidArgument', ctx, { field: `${field}/factKeyPrefix` })
      out.factKeyPrefix = value.factKeyPrefix
    }
  } else {
    if (value.factKeyPrefix !== undefined) return refuse('UnknownField', ctx, { field: `${field}/factKeyPrefix` })
    if (value.documentType !== undefined && value.documentType !== 'test-run') return refuse('ValueOutOfRange', ctx, { field: `${field}/documentType` })
    if (value.documentType !== undefined) out.documentType = value.documentType
    if (value.profileIds !== undefined) {
      const ids = stringArray(value.profileIds, ctx, `${field}/profileIds`, limitValue('MAX_FENCE_RULES'), true)
      if (!ids.ok) return ids
      out.profileIds = ids.value
    }
  }
  return ok(out)
}

function validateFileRule(value: unknown, ctx: CorrelationContext, field: string): Outcome<AgentFenceFileRule> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  const c = closed(value, FILE_RULE_KEYS, ctx, field)
  if (!c.ok) return c as Outcome<never>
  const projectId = nonEmptyString(value.projectId, ctx, `${field}/projectId`, 128)
  if (!projectId.ok) return projectId
  const out: { projectId: string; paths?: readonly string[]; pathPrefixes?: readonly string[]; excludePaths?: readonly string[]; read?: AgentFenceReadRule; write?: AgentFenceWriteRule } = { projectId: projectId.value }
  if (value.paths !== undefined) {
    const p = pathList(value.paths, ctx, `${field}/paths`)
    if (!p.ok) return p
    out.paths = p.value
  }
  if (value.pathPrefixes !== undefined) {
    const p = pathList(value.pathPrefixes, ctx, `${field}/pathPrefixes`)
    if (!p.ok) return p
    out.pathPrefixes = p.value
  }
  if (value.excludePaths !== undefined) {
    const p = pathList(value.excludePaths, ctx, `${field}/excludePaths`)
    if (!p.ok) return p
    out.excludePaths = p.value
  }
  const read = validateReadRule(value.read, ctx, `${field}/read`)
  if (!read.ok) return read
  const write = validateWriteRule(value.write, ctx, `${field}/write`)
  if (!write.ok) return write
  out.read = read.value
  out.write = write.value
  return ok(out as AgentFenceFileRule)
}

function validatePolicy(value: unknown, ctx: CorrelationContext, field = '/policy'): Outcome<AgentFencePolicy> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field })
  const c = closed(value, POLICY_KEYS, ctx, field)
  if (!c.ok) return c as Outcome<never>
  const policyId = nonEmptyString(value.policyId, ctx, `${field}/policyId`)
  if (!policyId.ok) return policyId
  if (!OPAQUE_ID.test(policyId.value)) return refuse('InvalidArgument', ctx, { field: `${field}/policyId` })
  if (typeof value.policyVersion !== 'number' || !Number.isInteger(value.policyVersion) || value.policyVersion < 1) return refuse('ValueOutOfRange', ctx, { field: `${field}/policyVersion` })
  if (value.scopeKind !== 'blanket' && value.scopeKind !== 'principal') return refuse('ValueOutOfRange', ctx, { field: `${field}/scopeKind` })
  if (!isPlainObject(value.match)) return refuse('InvalidArgument', ctx, { field: `${field}/match` })
  const cm = closed(value.match, MATCH_KEYS, ctx, `${field}/match`)
  if (!cm.ok) return cm as Outcome<never>
  const match: AgentFenceIdentityMatch = {}
  for (const key of ['principalIds', 'modules', 'transports'] as const) {
    if (value.match[key] !== undefined) {
      const arr = stringArray(value.match[key], ctx, `${field}/match/${key}`, limitValue('MAX_FENCE_RULES'), key === 'principalIds' && value.scopeKind === 'principal')
      if (!arr.ok) return arr
      match[key] = arr.value
    }
  }
  if (value.scopeKind === 'blanket') {
    if ((match.principalIds?.length ?? 0) + (match.modules?.length ?? 0) + (match.transports?.length ?? 0) > 0) return refuse('InvalidArgument', ctx, { field: `${field}/match`, detail: 'blanket policy match must be empty' })
  } else if (!match.principalIds || match.principalIds.length === 0) {
    return refuse('MissingField', ctx, { field: `${field}/match/principalIds`, detail: 'principal policy requires principalIds' })
  }
  if (value.defaultAction !== 'deny') return refuse('ValueOutOfRange', ctx, { field: `${field}/defaultAction` })
  if (!Array.isArray(value.files) || value.files.length === 0) return refuse('InvalidArgument', ctx, { field: `${field}/files` })
  if (value.files.length > limitValue('MAX_FENCE_RULES')) return refuse('OversizeInput', ctx, { field: `${field}/files`, detail: 'limit MAX_FENCE_RULES exceeded' })
  const files: AgentFenceFileRule[] = []
  for (let i = 0; i < value.files.length; i += 1) {
    const f = validateFileRule(value.files[i], ctx, `${field}/files/${i}`)
    if (!f.ok) return f
    files.push(f.value)
  }
  let derived: AgentFenceDerivedRule[] | undefined
  if (value.derived !== undefined) {
    if (!Array.isArray(value.derived) || value.derived.length > limitValue('MAX_FENCE_RULES')) return refuse('OversizeInput', ctx, { field: `${field}/derived` })
    derived = []
    for (let i = 0; i < value.derived.length; i += 1) {
      const d = validateDerivedRule(value.derived[i], ctx, `${field}/derived/${i}`)
      if (!d.ok) return d
      derived.push(d.value)
    }
  }
  if (value.requestsAllowed !== undefined && typeof value.requestsAllowed !== 'boolean') return refuse('InvalidArgument', ctx, { field: `${field}/requestsAllowed` })
  const out: AgentFencePolicy = {
    policyId: policyId.value,
    policyVersion: value.policyVersion,
    scopeKind: value.scopeKind,
    match,
    defaultAction: 'deny',
    files,
    ...(derived !== undefined ? { derived } : {}),
    ...(value.requestsAllowed !== undefined ? { requestsAllowed: value.requestsAllowed } : {})
  }
  return ok(deepFreeze(out))
}

function sortedPolicies(policies: readonly AgentFencePolicy[]): readonly AgentFencePolicy[] {
  return [...policies].sort((a, b) => (a.scopeKind < b.scopeKind ? -1 : a.scopeKind > b.scopeKind ? 1 : a.policyId < b.policyId ? -1 : a.policyId > b.policyId ? 1 : 0))
}

export function computeAgentFenceSnapshotDigest(snapshot: Pick<AgentFencePolicySnapshot, 'schema' | 'requireFenceForAgents' | 'policies'>, ctx: CorrelationContext): Outcome<string> {
  try {
    const canonical = canonicalJsonString({
      schema: snapshot.schema,
      requireFenceForAgents: snapshot.requireFenceForAgents,
      policies: sortedPolicies(snapshot.policies)
    })
    return ok(createHash('sha256').update(canonical, 'utf8').digest('hex'))
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/snapshot', detail: 'snapshot is not canonical JSON' })
  }
}

export function validateAgentFencePolicy(value: unknown, ctx: CorrelationContext, field = '/policy'): Outcome<AgentFencePolicy> {
  return validatePolicy(value, ctx, field)
}

export function validateAgentFencePolicySnapshot(value: unknown, ctx: CorrelationContext): Outcome<AgentFencePolicySnapshot> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/snapshot' })
  const c = closed(value, SNAPSHOT_KEYS, ctx, '/snapshot')
  if (!c.ok) return c as Outcome<never>
  if (value.schema !== 'emerald-agent-fence/1') return refuse('SchemaMismatch', ctx, { field: '/snapshot/schema' })
  if (typeof value.requireFenceForAgents !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/snapshot/requireFenceForAgents' })
  if (!Array.isArray(value.policies)) return refuse('InvalidArgument', ctx, { field: '/snapshot/policies' })
  if (value.policies.length === 0 || value.policies.length > limitValue('MAX_FENCE_POLICIES')) return refuse('OversizeInput', ctx, { field: '/snapshot/policies', detail: 'limit MAX_FENCE_POLICIES exceeded' })
  const policies: AgentFencePolicy[] = []
  const ids = new Set<string>()
  for (let i = 0; i < value.policies.length; i += 1) {
    const p = validatePolicy(value.policies[i], ctx, `/snapshot/policies/${i}`)
    if (!p.ok) return p
    if (ids.has(p.value.policyId)) return refuse('InvalidArgument', ctx, { field: `/snapshot/policies/${i}/policyId`, detail: 'duplicate policyId' })
    ids.add(p.value.policyId)
    policies.push(p.value)
  }
  if (typeof value.approvedBy !== 'string' || value.approvedBy.length === 0 || value.approvedBy.length > 128) return refuse('ApprovalRequired', ctx, { field: '/snapshot/approvedBy', detail: 'operator approval metadata required' })
  if (typeof value.approvedAt !== 'string' || !Number.isFinite(Date.parse(value.approvedAt))) return refuse('ApprovalRequired', ctx, { field: '/snapshot/approvedAt', detail: 'operator approval metadata required' })
  if (typeof value.policyDigest !== 'string' || !HEX64.test(value.policyDigest)) return refuse('ApprovalRequired', ctx, { field: '/snapshot/policyDigest' })
  const digest = computeAgentFenceSnapshotDigest({ schema: 'emerald-agent-fence/1', requireFenceForAgents: value.requireFenceForAgents, policies }, ctx)
  if (!digest.ok) return digest as Outcome<never>
  if (digest.value !== value.policyDigest) return refuse('ApprovalRequired', ctx, { field: '/snapshot/policyDigest', detail: 'policy digest mismatch' })
  const out: AgentFencePolicySnapshot = {
    schema: 'emerald-agent-fence/1',
    requireFenceForAgents: value.requireFenceForAgents,
    policies: sortedPolicies(policies),
    policyDigest: digest.value,
    approvedBy: value.approvedBy,
    approvedAt: value.approvedAt
  }
  return ok(deepFreeze(out))
}

export function validateAgentFenceRequestEnvelope(value: unknown, ctx: CorrelationContext, opts?: { rawByteLength?: number }): Outcome<AgentFenceRequestEnvelope> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/requestFence' })
  const c = closed(value, ENVELOPE_KEYS, ctx, '/requestFence')
  if (!c.ok) return c as Outcome<never>
  if (value.schema !== 'emerald-agent-fence/1') return refuse('SchemaMismatch', ctx, { field: '/requestFence/schema' })
  if (opts?.rawByteLength !== undefined && (!Number.isInteger(opts.rawByteLength) || opts.rawByteLength > limitValue('MAX_FENCE_REQUEST_BYTES'))) return refuse('OversizeInput', ctx, { field: '/requestFence' })
  if (!Array.isArray(value.files) || value.files.length === 0) return refuse('InvalidArgument', ctx, { field: '/requestFence/files' })
  if (value.files.length > limitValue('MAX_FENCE_RULES')) return refuse('OversizeInput', ctx, { field: '/requestFence/files' })
  const files: AgentFenceFileRule[] = []
  for (let i = 0; i < value.files.length; i += 1) {
    const f = validateFileRule(value.files[i], ctx, `/requestFence/files/${i}`)
    if (!f.ok) return f
    files.push(f.value)
  }
  let derived: AgentFenceDerivedRule[] | undefined
  if (value.derived !== undefined) {
    if (!Array.isArray(value.derived) || value.derived.length > limitValue('MAX_FENCE_RULES')) return refuse('OversizeInput', ctx, { field: '/requestFence/derived' })
    derived = []
    for (let i = 0; i < value.derived.length; i += 1) {
      const d = validateDerivedRule(value.derived[i], ctx, `/requestFence/derived/${i}`)
      if (!d.ok) return d
      derived.push(d.value)
    }
  }
  if (value.requestId !== undefined && (typeof value.requestId !== 'string' || value.requestId.length === 0 || value.requestId.length > limitValue('MAX_CORRELATION_ID_CHARS'))) return refuse('InvalidArgument', ctx, { field: '/requestFence/requestId' })
  const out: AgentFenceRequestEnvelope = { schema: 'emerald-agent-fence/1', files, ...(derived !== undefined ? { derived } : {}), ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}) }
  let bytes: number
  try { bytes = Buffer.byteLength(canonicalJsonString(out), 'utf8') } catch { return refuse('InvalidArgument', ctx, { field: '/requestFence' }) }
  if (bytes > limitValue('MAX_FENCE_REQUEST_BYTES')) return refuse('OversizeInput', ctx, { field: '/requestFence' })
  return ok(deepFreeze(out))
}

export function computeAgentFenceRequestDigest(envelope: Pick<AgentFenceRequestEnvelope, 'schema' | 'files' | 'derived'>, ctx: CorrelationContext): Outcome<string> {
  try {
    return ok(createHash('sha256').update(canonicalJsonString({ schema: envelope.schema, files: envelope.files, derived: envelope.derived ?? [] }), 'utf8').digest('hex'))
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/requestFence', detail: 'request fence is not canonical JSON' })
  }
}

export function computeAgentFenceEffectiveDigest(input: { policyDigest?: string; requestDigest?: string }, ctx: CorrelationContext): Outcome<string> {
  try {
    return ok(createHash('sha256').update(canonicalJsonString({ policyDigest: input.policyDigest ?? null, requestDigest: input.requestDigest ?? null }), 'utf8').digest('hex'))
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/fenceDigest' })
  }
}

export function validateAgentFenceIdentity(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceIdentity> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/identity' })
  const c = closed(value, new Set(['principalId', 'kind', 'roles', 'module', 'tool', 'origin', 'transport']), ctx, '/identity')
  if (!c.ok) return c as Outcome<never>
  if (value.kind !== 'agent' && value.kind !== 'human') return refuse('ValueOutOfRange', ctx, { field: '/identity/kind' })
  const out: AgentFenceIdentity = { kind: value.kind }
  if (value.principalId !== undefined) { if (typeof value.principalId !== 'string' || value.principalId.length === 0 || value.principalId.length > 128) return refuse('InvalidArgument', ctx, { field: '/identity/principalId' }); out.principalId = value.principalId }
  if (value.roles !== undefined) { if (!Array.isArray(value.roles) || value.roles.some((r) => typeof r !== 'string')) return refuse('InvalidArgument', ctx, { field: '/identity/roles' }); out.roles = value.roles as string[] }
  for (const k of ['module', 'tool', 'origin', 'transport'] as const) {
    if (value[k] !== undefined) { if (typeof value[k] !== 'string' || (value[k] as string).length === 0 || (value[k] as string).length > 128) return refuse('InvalidArgument', ctx, { field: `/identity/${k}` }); (out as any)[k] = value[k] }
  }
  return ok(deepFreeze(out))
}

export function matchesAgentFencePolicy(policy: AgentFencePolicy, identity: AgentFenceIdentity, ctx: CorrelationContext): Outcome<boolean> {
  if (identity.kind === 'human') return ok(false)
  if (policy.scopeKind === 'blanket') return ok(true)
  if (!identity.principalId || !policy.match.principalIds?.includes(identity.principalId)) return ok(false)
  if (policy.match.modules && (!identity.module || !policy.match.modules.includes(identity.module))) return ok(false)
  if (policy.match.transports && (!identity.transport || !policy.match.transports.includes(identity.transport))) return ok(false)
  void ctx
  return ok(true)
}

export function isAgentFenceProjectPathWithin(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + '/')
}

function pathWithinRule(rule: AgentFenceFileRule, path: string): boolean {
  const include = (rule.paths ?? []).includes(path) || (rule.pathPrefixes ?? []).some((p) => isAgentFenceProjectPathWithin(path, p))
  const anyInclude = (rule.paths?.length ?? 0) > 0 || (rule.pathPrefixes?.length ?? 0) > 0
  const included = anyInclude ? include : true
  if (!included) return false
  for (const ex of rule.excludePaths ?? []) if (isAgentFenceProjectPathWithin(path, ex)) return false
  return true
}

export function agentFenceFileRuleMatches(rule: AgentFenceFileRule, target: { projectId: string; path: string }, ctx: CorrelationContext): Outcome<boolean> {
  const p = validateProjectPath(target.path, ctx)
  if (!p.ok) return p as Outcome<never>
  return ok(rule.projectId === target.projectId && pathWithinRule(rule, p.value))
}

export function intersectAgentFenceReadRules(rules: readonly AgentFenceReadRule[]): AgentFenceReadRule {
  if (rules.length === 0) return { kind: 'deny' }
  if (rules.some((r) => r.kind === 'deny')) return { kind: 'deny' }
  if (rules.every((r) => r.kind === 'whole')) return { kind: 'whole' }
  if (rules.every((r) => r.kind === 'line-ranges')) {
    let current: AgentFenceLineRange[] = [...(rules[0] as { kind: 'line-ranges'; ranges: readonly AgentFenceLineRange[] }).ranges]
    for (const r of rules.slice(1) as readonly { kind: 'line-ranges'; ranges: readonly AgentFenceLineRange[] }[]) {
      const next: AgentFenceLineRange[] = []
      for (const a of current) for (const b of r.ranges) {
        const start = Math.max(a.startLine, b.startLine), end = Math.min(a.endLine, b.endLine)
        if (start <= end) next.push({ startLine: start, endLine: end })
      }
      current = next
    }
    return current.length > 0 ? { kind: 'line-ranges', ranges: current } : { kind: 'deny' }
  }
  if (rules.every((r) => r.kind === 'declaration-signature')) {
    const first = canonicalJsonString((rules[0] as { declarations: unknown }).declarations)
    if (rules.every((r) => canonicalJsonString((r as { declarations: unknown }).declarations) === first)) return rules[0]!
    return { kind: 'deny' }
  }
  return { kind: 'deny' }
}

export function isAgentFenceLineAllowed(read: AgentFenceReadRule, line: number): boolean {
  if (read.kind === 'whole') return true
  if (read.kind === 'line-ranges') return read.ranges.some((r) => line >= r.startLine && line <= r.endLine)
  return false
}

export function isAgentFenceLineRangeCovered(range: AgentFenceLineRange, granted: AgentFenceReadRule): boolean {
  if (granted.kind === 'whole') return true
  if (granted.kind === 'line-ranges') return granted.ranges.some((r) => r.startLine <= range.startLine && r.endLine >= range.endLine)
  return false
}

export function agentFenceDeclarationMatches(selector: AgentFenceDeclarationSelector, target: { nodeId?: string; symbolId?: string; name?: string }): boolean {
  if (selector.nodeId !== undefined && selector.nodeId !== target.nodeId) return false
  if (selector.symbolId !== undefined && selector.symbolId !== target.symbolId) return false
  if (selector.name !== undefined && selector.name !== target.name) return false
  return true
}

function isReadSubset(requested: AgentFenceReadRule, granted: AgentFenceReadRule): boolean {
  if (granted.kind === 'deny') return requested.kind === 'deny'
  if (requested.kind === 'deny') return true
  if (granted.kind === 'whole') return true
  if (requested.kind === 'whole') return false
  if (granted.kind === 'line-ranges') {
    if (requested.kind !== 'line-ranges') return false
    return requested.ranges.every((r) => isAgentFenceLineRangeCovered(r, granted))
  }
  if (requested.kind === 'declaration-signature' && granted.kind === 'declaration-signature') {
    return canonicalJsonString(requested.declarations) === canonicalJsonString(granted.declarations)
  }
  return false
}

export function isAgentFenceReadScopeSubset(requested: AgentFenceReadRule, granted: AgentFenceReadRule): boolean {
  return isReadSubset(requested, granted)
}

export function isAgentFenceSectionEqual(a: AgentFenceSection, b: AgentFenceSection): boolean {
  return a.start.nodeId === b.start.nodeId && a.start.textSha256 === b.start.textSha256 && a.end.nodeId === b.end.nodeId && a.end.textSha256 === b.end.textSha256
}

export function isAgentFenceSectionWithin(inner: AgentFenceSection, outer: AgentFenceSection, anchorResolver?: AgentFenceAnchorResolver): boolean {
  if (isAgentFenceSectionEqual(inner, outer)) return true
  if (!anchorResolver) return false
  const i1 = anchorResolver.resolveAnchor(inner.start), o1 = anchorResolver.resolveAnchor(outer.start)
  const i2 = anchorResolver.resolveAnchor(inner.end), o2 = anchorResolver.resolveAnchor(outer.end)
  if (i1.status !== 'resolved' || o1.status !== 'resolved' || i2.status !== 'resolved' || o2.status !== 'resolved') return false
  if (typeof i1.order !== 'number' || typeof o1.order !== 'number' || typeof i2.order !== 'number' || typeof o2.order !== 'number') return false
  return o1.order < i1.order && i1.order < i2.order && i2.order < o2.order
}

export function intersectAgentFenceWriteRules(rules: readonly AgentFenceWriteRule[], anchorResolver?: AgentFenceAnchorResolver): AgentFenceWriteRule {
  if (rules.length === 0) return { kind: 'deny' }
  if (rules.some((r) => r.kind === 'deny')) return { kind: 'deny' }
  if (rules.every((r) => r.kind === 'whole')) return { kind: 'whole' }
  const sectionRules = rules.filter((r): r is { kind: 'section-between-line-anchors'; sections: readonly AgentFenceSection[] } => r.kind === 'section-between-line-anchors')
  if (sectionRules.length === 0) return rules[0]!
  let current = [...sectionRules[0]!.sections]
  for (const r of sectionRules.slice(1)) {
    current = current.filter((s) => r.sections.some((t) => isAgentFenceSectionEqual(s, t) || isAgentFenceSectionWithin(s, t, anchorResolver)))
  }
  return current.length > 0 ? { kind: 'section-between-line-anchors', sections: current } : { kind: 'deny' }
}

export function isAgentFenceWriteScopeSubset(requested: AgentFenceWriteRule, granted: AgentFenceWriteRule, anchorResolver?: AgentFenceAnchorResolver): boolean {
  if (granted.kind === 'deny') return requested.kind === 'deny'
  if (requested.kind === 'deny') return true
  if (granted.kind === 'whole') return true
  if (requested.kind === 'whole') return false
  return requested.sections.every((s) => granted.sections.some((t) => isAgentFenceSectionEqual(s, t) || isAgentFenceSectionWithin(s, t, anchorResolver)))
}

function policyPathContained(envelopeRule: AgentFenceFileRule, policyRule: AgentFenceFileRule): boolean {
  if (envelopeRule.projectId !== policyRule.projectId) return false
  const ePaths = envelopeRule.paths ?? []
  const ePrefixes = envelopeRule.pathPrefixes ?? []
  const pPaths = policyRule.paths ?? []
  const pPrefixes = policyRule.pathPrefixes ?? []
  const eWhole = ePaths.length === 0 && ePrefixes.length === 0
  const pWhole = pPaths.length === 0 && pPrefixes.length === 0
  if (eWhole) {
    if (!pWhole) return false
    if ((policyRule.excludePaths?.length ?? 0) > 0 && (envelopeRule.excludePaths?.length ?? 0) === 0) return false
  } else {
    for (const p of ePaths) {
      if (!(pWhole || pPaths.includes(p) || pPrefixes.some((pre) => isAgentFenceProjectPathWithin(p, pre)))) return false
      if ((policyRule.excludePaths ?? []).some((ex) => isAgentFenceProjectPathWithin(p, ex))) return false
    }
    for (const pre of ePrefixes) {
      if (!(pWhole || pPrefixes.some((pp) => isAgentFenceProjectPathWithin(pre, pp)))) return false
      if ((policyRule.excludePaths?.length ?? 0) > 0) return false
    }
  }
  return isAgentFenceReadScopeSubset(envelopeRule.read, policyRule.read) &&
    isAgentFenceWriteScopeSubset(envelopeRule.write, policyRule.write)
}

export function validateAgentFenceEnvelopeNarrowing(envelope: AgentFenceRequestEnvelope, policies: readonly AgentFencePolicy[], ctx: CorrelationContext): Outcome<true> {
  for (let i = 0; i < envelope.files.length; i += 1) {
    const e = envelope.files[i]!
    for (const policy of policies) {
      if ((policy.requestsAllowed ?? false) !== true) return refuse('AgentFenceDenied', ctx, { field: `/requestFence/files/${i}`, detail: 'request-scoped fences not allowed' })
      const matching = policy.files.filter((r) => r.projectId === e.projectId && pathWithinRule(r, (e.paths?.[0] ?? e.pathPrefixes?.[0] ?? 'x')))
      if (matching.length === 0) return refuse('AgentFenceDenied', ctx, { field: `/requestFence/files/${i}`, detail: 'request fence widens operator policy' })
      // Conservative: envelope must be contained in at least one policy file rule per layer.
      if (!matching.some((m) => policyPathContained(e, m))) return refuse('AgentFenceDenied', ctx, { field: `/requestFence/files/${i}`, detail: 'request fence widens operator policy' })
    }
  }
  if (envelope.derived && envelope.derived.length > 0) {
    for (const d of envelope.derived) {
      for (const policy of policies) {
        if ((policy.requestsAllowed ?? false) !== true) return refuse('AgentFenceDenied', ctx, { field: '/requestFence/derived', detail: 'request-scoped fences not allowed' })
        const okRule = (policy.derived ?? []).some((p) => {
          if (p.kind !== d.kind) return false
          if ((d.read === 'allow' && p.read !== 'allow') || (d.write === 'allow' && p.write !== 'allow')) return false
          if (p.factKeyPrefix && d.factKeyPrefix && !d.factKeyPrefix.startsWith(p.factKeyPrefix)) return false
          if (p.documentType && d.documentType && p.documentType !== d.documentType) return false
          return true
        })
        if (!okRule) return refuse('AgentFenceDenied', ctx, { field: '/requestFence/derived', detail: 'request fence widens operator policy' })
      }
    }
  }
  return ok(true)
}

export function resolveAgentFenceContext(input: {
  snapshot: AgentFencePolicySnapshot | null
  identity: AgentFenceIdentity
  tool: string
  origin: ChangeOrigin
  requestEnvelope?: unknown
  rawRequestBytes?: number
}, ctx: CorrelationContext): Outcome<AgentFenceContext> {
  const id = validateAgentFenceIdentity(input.identity, ctx)
  if (!id.ok) return id
  const identity = id.value
  if (identity.kind === 'human') return ok(inactiveAgentFenceContext())
  if (!identity.principalId) return refuse('AgentFenceDenied', ctx, { field: '/identity/principalId', detail: 'fenced agent requires trusted principal' })
  if ((identity.roles?.length ?? 0) > 0) return refuse('InvalidArgument', ctx, { field: '/identity/roles', detail: 'agent roles must be empty' })
  let snapshot: AgentFencePolicySnapshot | null = null
  if (input.snapshot !== null) {
    const s = validateAgentFencePolicySnapshot(input.snapshot, ctx)
    if (!s.ok) return s
    snapshot = s.value
  }
  let envelope: AgentFenceRequestEnvelope | undefined
  let requestDigest: string | undefined
  if (input.requestEnvelope !== undefined) {
    const e = validateAgentFenceRequestEnvelope(input.requestEnvelope, ctx, input.rawRequestBytes !== undefined ? { rawByteLength: input.rawRequestBytes } : undefined)
    if (!e.ok) return e
    envelope = e.value
    const d = computeAgentFenceRequestDigest(envelope, ctx)
    if (!d.ok) return d as Outcome<never>
    requestDigest = d.value
  }
  const strict = snapshot?.requireFenceForAgents === true
  const applicable: AgentFencePolicy[] = []
  if (snapshot) {
    for (const p of snapshot.policies) {
      const m = matchesAgentFencePolicy(p, identity, ctx)
      if (!m.ok) return m as Outcome<never>
      if (m.value) applicable.push(p)
    }
  }
  if (applicable.length > 0) {
    if (envelope) {
      const narrow = validateAgentFenceEnvelopeNarrowing(envelope, applicable, ctx)
      if (!narrow.ok) return narrow as Outcome<never>
    }
  } else if (strict) {
    return refuse('AgentFenceDenied', ctx, { field: '/identity/principalId', detail: 'strict agent fence requires matching policy' })
  } else if (envelope) {
    // request-only fence: caller-requested narrowing without an operator policy is allowed only when no strict mode.
    if (!envelope) return refuse('AgentFenceDenied', ctx, { detail: 'request fence malformed' })
  }
  if (applicable.length === 0 && !envelope) return ok(inactiveAgentFenceContext())
  if (applicable.length === 0 && envelope) {
    const derived = envelope.derived ?? []
    const digest = requestDigest!
    const fenceDigest = computeAgentFenceEffectiveDigest({ requestDigest: digest }, ctx)
    if (!fenceDigest.ok) return fenceDigest as Outcome<never>
    return ok(deepFreeze({ active: true, strict: false, requestDigest: digest, fenceDigest: fenceDigest.value, principalId: identity.principalId, requestScoped: true, policies: [], envelope, derived } as AgentFenceContext))
  }
  const primary = applicable.find((p) => p.scopeKind === 'principal') ?? applicable[0]!
  const policyDigest = snapshot!.policyDigest
  const fenceDigest = computeAgentFenceEffectiveDigest({ policyDigest, requestDigest }, ctx)
  if (!fenceDigest.ok) return fenceDigest as Outcome<never>
  const derived = envelope?.derived ?? applicable.flatMap((p) => p.derived ?? [])
  const context: AgentFenceContext = {
    active: true,
    strict,
    policyId: primary.policyId,
    policyVersion: primary.policyVersion,
    policyDigest,
    ...(requestDigest !== undefined ? { requestDigest } : {}),
    fenceDigest: fenceDigest.value,
    principalId: identity.principalId,
    requestScoped: envelope !== undefined,
    policies: applicable,
    ...(envelope !== undefined ? { envelope } : {}),
    derived
  }
  return ok(deepFreeze(context))
}

export function validateAgentFenceContext(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceContext> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/fence' })
  const c = closed(value, CONTEXT_KEYS, ctx, '/fence')
  if (!c.ok) return c as Outcome<never>
  if (typeof value.active !== 'boolean' || typeof value.strict !== 'boolean' || typeof value.requestScoped !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/fence' })
  if (!Array.isArray(value.policies) || !Array.isArray(value.derived)) return refuse('InvalidArgument', ctx, { field: '/fence' })
  if (value.active) {
    if (typeof value.fenceDigest !== 'string' || !HEX64.test(value.fenceDigest)) return refuse('SchemaMismatch', ctx, { field: '/fence/fenceDigest' })
    if (value.requestScoped && (typeof value.requestDigest !== 'string' || !HEX64.test(value.requestDigest))) return refuse('SchemaMismatch', ctx, { field: '/fence/requestDigest' })
  }
  return ok(deepFreeze(value as unknown as AgentFenceContext))
}

export function evaluateAgentFenceFileScope(context: AgentFenceContext, target: { projectId: string; path: string }, ctx: CorrelationContext): Outcome<AgentFenceFileScopeDecision> {
  const p = validateProjectPath(target.path, ctx)
  if (!p.ok) return p as Outcome<never>
  if (!context.active) return ok({ active: false })
  const readRules: AgentFenceReadRule[] = []
  const writeRules: AgentFenceWriteRule[] = []
  for (const policy of context.policies) {
    const matching = policy.files.filter((r) => r.projectId === target.projectId && pathWithinRule(r, p.value))
    if (matching.length === 0) return ok({ active: true, read: { kind: 'deny' }, write: { kind: 'deny' } })
    readRules.push(...matching.map((r) => r.read))
    writeRules.push(...matching.map((r) => r.write))
  }
  if (context.envelope) {
    const matching = context.envelope.files.filter((r) => r.projectId === target.projectId && pathWithinRule(r, p.value))
    if (matching.length === 0) return ok({ active: true, read: { kind: 'deny' }, write: { kind: 'deny' } })
    readRules.push(...matching.map((r) => r.read))
    writeRules.push(...matching.map((r) => r.write))
  }
  return ok({ active: true, read: intersectAgentFenceReadRules(readRules), write: intersectAgentFenceWriteRules(writeRules) })
}

export interface AgentFenceDerivedQuery {
  kind: AgentFenceDerivedKind
  access: 'read' | 'write'
  factKey?: string
  documentType?: string
  profileId?: string
}

export function evaluateAgentFenceDerivedScope(context: AgentFenceContext, query: AgentFenceDerivedQuery, ctx: CorrelationContext): Outcome<{ active: boolean; allowed: boolean }> {
  if (!context.active) return ok({ active: false, allowed: true })
  const layers = [...context.policies.map((p) => p.derived ?? []), ...(context.envelope ? [context.envelope.derived ?? []] : [])]
  if (layers.length === 0) return ok({ active: true, allowed: false })
  for (const rules of layers) {
    const match = rules.some((r) => {
      if (r.kind !== query.kind) return false
      if (r[query.access] !== 'allow') return false
      if (r.kind === 'fact' && r.factKeyPrefix && query.factKey && !query.factKey.startsWith(r.factKeyPrefix)) return false
      if (r.kind === 'derived-document' && r.documentType && query.documentType && r.documentType !== query.documentType) return false
      if (r.profileIds && (!query.profileId || !r.profileIds.includes(query.profileId))) return false
      return true
    })
    if (!match) return ok({ active: true, allowed: false })
  }
  void ctx
  return ok({ active: true, allowed: true })
}

export function evaluateAgentFenceWholeProjectRead(context: AgentFenceContext, projectId: string, ctx: CorrelationContext): Outcome<{ active: boolean; allowed: boolean }> {
  if (!context.active) return ok({ active: false, allowed: true })
  const layers = [...context.policies.map((p) => p.files), ...(context.envelope ? [context.envelope.files] : [])]
  if (layers.length === 0) return ok({ active: true, allowed: false })
  const allowed = layers.every((rules) => rules.some((r) => r.projectId === projectId && r.read.kind === 'whole' && (r.paths?.length ?? 0) === 0 && (r.pathPrefixes?.length ?? 0) === 0 && (r.excludePaths?.length ?? 0) === 0))
  void ctx
  return ok({ active: true, allowed })
}

export function toAgentFenceReviewBinding(context: AgentFenceContext): AgentFenceReviewBinding {
  if (!context.active) return { active: false, requestScoped: false }
  const files: AgentFenceFileRule[] = [
    ...context.policies.flatMap((p) => p.files),
    ...(context.envelope?.files ?? [])
  ]
  const derived: readonly AgentFenceDerivedRule[] = context.derived
  return deepFreeze({
    active: true,
    ...(context.policyId !== undefined ? { policyId: context.policyId } : {}),
    ...(context.policyVersion !== undefined ? { policyVersion: context.policyVersion } : {}),
    ...(context.policyDigest !== undefined ? { policyDigest: context.policyDigest } : {}),
    ...(context.fenceDigest !== undefined ? { fenceDigest: context.fenceDigest } : {}),
    ...(context.principalId !== undefined ? { principalId: context.principalId } : {}),
    requestScoped: context.requestScoped,
    ...(context.requestDigest !== undefined ? { requestDigest: context.requestDigest } : {}),
    scope: { files, derived: [...derived] }
  } as AgentFenceReviewBinding)
}

export function validateAgentFenceReviewBinding(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceReviewBinding> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/fence' })
  const c = closed(value, BINDING_KEYS, ctx, '/fence')
  if (!c.ok) return c as Outcome<never>
  if (typeof value.active !== 'boolean' || typeof value.requestScoped !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/fence' })
  for (const k of ['policyDigest', 'fenceDigest', 'requestDigest'] as const) {
    if (value[k] !== undefined && (typeof value[k] !== 'string' || !HEX64.test(value[k] as string))) return refuse('InvalidArgument', ctx, { field: `/fence/${k}` })
  }
  if (value.policyVersion !== undefined && (typeof value.policyVersion !== 'number' || !Number.isInteger(value.policyVersion) || value.policyVersion < 1)) return refuse('InvalidArgument', ctx, { field: '/fence/policyVersion' })
  if (value.active) {
    if (value.principalId === undefined || typeof value.principalId !== 'string' || value.principalId.length === 0) return refuse('InvalidArgument', ctx, { field: '/fence/principalId' })
    if (value.fenceDigest === undefined) return refuse('MissingField', ctx, { field: '/fence/fenceDigest' })
    if (value.requestScoped && value.requestDigest === undefined) return refuse('MissingField', ctx, { field: '/fence/requestDigest' })
    if (!isPlainObject(value.scope)) return refuse('MissingField', ctx, { field: '/fence/scope' })
    const sc = closed(value.scope, SCOPE_KEYS, ctx, '/fence/scope')
    if (!sc.ok) return sc as Outcome<never>
    if (!Array.isArray(value.scope.files) || !Array.isArray(value.scope.derived)) return refuse('InvalidArgument', ctx, { field: '/fence/scope' })
  }
  return ok(deepFreeze(value as unknown as AgentFenceReviewBinding))
}

export function agentFenceReviewBindingsEqual(a: AgentFenceReviewBinding, b: AgentFenceReviewBinding): boolean {
  try { return canonicalJsonString(a) === canonicalJsonString(b) } catch { return false }
}

export function isAgentFenceReviewBindingCurrent(binding: AgentFenceReviewBinding, current: AgentFenceContext): boolean {
  if (!binding.active) return !current.active
  if (!current.active) return false
  if (binding.policyId !== current.policyId || binding.policyVersion !== current.policyVersion || binding.policyDigest !== current.policyDigest) return false
  if (binding.principalId !== current.principalId || binding.requestScoped !== current.requestScoped || binding.requestDigest !== current.requestDigest) return false
  return binding.fenceDigest === current.fenceDigest
}

export function requireAgentFenceReviewCurrent(binding: AgentFenceReviewBinding, current: AgentFenceContext, ctx: CorrelationContext): Outcome<true> {
  if (!isAgentFenceReviewBindingCurrent(binding, current)) return refuse('ConflictError', ctx, { field: '/fence', detail: 'agent fence changed or was revoked' })
  return ok(true)
}
