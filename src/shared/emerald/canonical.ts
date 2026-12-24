// Canonical single-source loaders for Emerald shared contracts.
// The canonical JSON files are imported statically so the library stays pure
// (no filesystem/network access at runtime) while the build bundles the data.
import contractsJson from '../../../strata/canonical/contracts.json' with { type: 'json' }
import refusalsJson from '../../../strata/canonical/refusals.json' with { type: 'json' }
import limitsJson from '../../../strata/canonical/limits.json' with { type: 'json' }
import tokensJson from '../../../strata/canonical/tokens.json' with { type: 'json' }
import layoutJson from '../../../strata/canonical/layout.json' with { type: 'json' }
import faultsJson from '../../../strata/canonical/faults.json' with { type: 'json' }
import attackVectorsJson from '../../../strata/canonical/attack-vectors.json' with { type: 'json' }

export interface RefusalMeta {
  readonly name: string
  readonly class: string
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error'
  readonly trigger: string
}

export interface LimitMeta {
  readonly key: string
  readonly value: number
  readonly unit: string
  readonly appliesTo: string
}

export interface AuthorshipMappingRow {
  readonly kind: 'human' | 'agent'
  readonly roles: readonly string[]
  readonly effectiveRole: string
  readonly transport: string
  readonly authorship: 'Agent' | 'Operator' | 'User'
  readonly mutationAllowed: boolean
  readonly guestReadOnly: boolean
}

export interface ToolCatalogRow {
  readonly name: string
  readonly group: string
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: string | null
  readonly reviewGated: boolean
}

export const CONTRACTS = contractsJson as typeof contractsJson & {
  authorshipMapping: readonly AuthorshipMappingRow[]
}
export const REFUSALS = refusalsJson
export const LIMITS = limitsJson
export const TOKENS = tokensJson
export const LAYOUT = layoutJson
export const FAULTS = faultsJson
export const ATTACK_VECTORS = attackVectorsJson

export type RefusalName = (typeof refusalsJson.refusals)[number]['name']
export type GraphNodeKind = 'File' | 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type OntologyNodeType = 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type GnosisBaseNodeKind = 'Content' | 'Fact' | 'Reference' | 'Community'
export type LimitKey = (typeof limitsJson.limits)[number]['key']
export type SubsystemName =
  | 'shared-contracts'
  | 'gnosis-store'
  | 'code-graph'
  | 'editor-ui'
  | 'git-management'
  | 'refactor-cascade'
  | 'ai-tooling'
  | 'test-instrumentation'
  | 'mcp-contract'
  | 'oracle-harness'
  | 'foundation'

export const REFUSAL_NAMES: readonly string[] = refusalsJson.refusals.map((r) => r.name)
export const REFUSAL_BY_NAME: ReadonlyMap<string, RefusalMeta> = new Map(
  refusalsJson.refusals.map((r) => [r.name, r as RefusalMeta])
)
export const LIMIT_BY_KEY: ReadonlyMap<string, LimitMeta> = new Map(
  limitsJson.limits.map((l) => [l.key, l as LimitMeta])
)
export const TOOL_CATALOG: readonly ToolCatalogRow[] = contractsJson.toolCatalog as ToolCatalogRow[]
export const TOOL_BY_NAME: ReadonlyMap<string, ToolCatalogRow> = new Map(
  TOOL_CATALOG.map((t) => [t.name, t])
)
export const REVIEW_POLICY = contractsJson.reviewPolicy
export const PENDING_STORE = contractsJson.reviewPolicy.pendingStore
export const COMMENT_POLICY = contractsJson.reviewPolicy.commentPolicy
export const REVIEW_ACTIONS = contractsJson.reviewPolicy.reviewActions
export const REVIEW_EVENTS: readonly string[] = contractsJson.reviewPolicy.events
export const GATED_TOOLS: readonly string[] = contractsJson.reviewPolicy.gatedTools
export const APPLIES_TO_ORIGINS: readonly string[] = contractsJson.reviewPolicy.appliesToOrigins
export const FORBIDDEN_LOG_KEYS: ReadonlySet<string> = new Set(tokensJson.forbiddenLogKeys)
export const LOG_SCHEMA = tokensJson.logSchema
export const ID_PATTERNS = contractsJson.ids
export const AI_TIER_ORDER_CANONICAL = contractsJson.aiTiers.order as readonly string[]
export const SHARED_TEST_VECTORS = contractsJson.capabilityValidation.sharedTestVectors
export const AUTHORSHIP_MAPPING: readonly AuthorshipMappingRow[] =
  contractsJson.authorshipMapping as readonly AuthorshipMappingRow[]

export class CanonicalLimitError extends Error {
  readonly key: string
  constructor(key: string) {
    super(`unknown canonical limit ${key}`)
    this.name = 'CanonicalLimitError'
    this.key = key
  }
}

export function limitValue(key: string): number {
  const meta = LIMIT_BY_KEY.get(key)
  if (!meta) throw new CanonicalLimitError(key)
  return meta.value
}

export function resolveLimit(key: string): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly name: 'SchemaMismatch'; readonly field: string; readonly subject: string } {
  const meta = LIMIT_BY_KEY.get(key)
  if (!meta) return { ok: false, name: 'SchemaMismatch', field: '/limit', subject: 'canonical.limits' }
  return { ok: true, value: meta.value }
}

export function refusalMeta(name: string): RefusalMeta | undefined {
  return REFUSAL_BY_NAME.get(name)
}

export function isRefusalName(value: unknown): value is RefusalName {
  return typeof value === 'string' && REFUSAL_BY_NAME.has(value)
}

export function isSubsystemName(value: unknown): value is SubsystemName {
  return (
    typeof value === 'string' &&
    ['shared-contracts', 'gnosis-store', 'code-graph', 'editor-ui', 'git-management', 'refactor-cascade',
      'ai-tooling', 'test-instrumentation', 'mcp-contract', 'oracle-harness', 'foundation']
      .includes(value)
  )
}

export function isKnownCanonicalEvent(name: unknown): boolean {
  return typeof name === 'string' && REVIEW_EVENTS.includes(name)
}
