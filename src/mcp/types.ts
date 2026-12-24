import type { ChangeOrigin, ClockPort, IdPort, InvocationHandle, Outcome } from '../shared/emerald/result.js'
import type { LogSink } from '../shared/emerald/log.js'
import type { AiTier } from '../shared/emerald/ai-tier.js'
import type { ClosedSchema } from '../shared/emerald/validate.js'
import type { ReviewActingAgent } from '../shared/emerald/review.js'
import type { ReviewGateMetadata } from '../shared/emerald/ports.js'
export type { ReviewGateMetadata } from '../shared/emerald/ports.js'
import type { AgentFenceContext, AgentFencePolicySnapshot, AgentFenceRequestEnvelope } from '../shared/emerald/agent-fence.js'
export type { AgentFenceContext, AgentFencePolicySnapshot, AgentFenceRequestEnvelope } from '../shared/emerald/agent-fence.js'

export type { ChangeOrigin, InvocationHandle, ServiceRequestOptions } from '../shared/emerald/result.js'
export type {
  ReviewActingAgent,
  ReviewHighlightRange,
  ReviewHighlight,
  ReviewTarget,
  PendingReview,
  PendingReviewStatus,
  ReviewStageResult,
  ReviewStageRequest,
  ReviewStageReply,
  ReviewStageSuccessReply,
  ReviewStageRefusalReply,
  ReviewFilter,
  ReviewBulkSnapshot,
  ReviewAction,
  ReviewBulkAction,
  ReviewComment,
  ReviewAgentFeedback,
  ReviewPolicy,
  ReviewEventName,
  ReviewStageEventName
} from '../shared/emerald/review.js'
export type { AiTier } from '../shared/emerald/ai-tier.js'

export const FOUNDATION_ROLES: readonly FoundationRole[] = ['guest', 'user', 'admin']
export const TRANSPORT_KINDS: readonly TransportKind[] = ['stdio', 'http', 'window']
export const MODULE_NAMES: readonly ModuleName[] = ['emerald-editor', 'emerald-refactor', 'emerald-intelligence', 'emerald-tests', 'emerald-git']
export const TOOL_GROUPS: readonly ToolGroup[] = [
  'read', 'dispatch', 'graph', 'code', 'module', 'data',
  'emerald-edit', 'emerald-refactor', 'emerald-intelligence', 'emerald-tests', 'emerald-review', 'emerald-git'
]

export type FoundationRole = 'guest' | 'user' | 'admin'
export type TransportKind = 'stdio' | 'http' | 'window'
export type Authorship = 'Agent' | 'Operator' | 'User'
export type ModuleName = 'emerald-editor' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests' | 'emerald-git'
export type ToolGroup =
  | 'read' | 'dispatch' | 'graph' | 'code' | 'module' | 'data'
  | 'emerald-edit' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests'
  | 'emerald-review' | 'emerald-git'

export interface Principal {
  readonly actorId: string
  readonly transport: TransportKind
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly authorship: Authorship
  readonly grantedGroups: readonly ToolGroup[]
  readonly aiTier: AiTier
  readonly reviewRequired: boolean
  readonly sessionId?: string
}

export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<Principal>
  resolveFence?(input: { handle: InvocationHandle; tool: string; origin: ChangeOrigin; snapshot: AgentFencePolicySnapshot | null; requestEnvelope?: unknown; rawRequestBytes?: number }): Outcome<AgentFenceContext>
  /** Optional trusted proposal-lineage seam for LLM-origin invocations. */
  trustedLlmLineage?(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): boolean | Outcome<boolean>
}

export type ToolHandler = (args: Readonly<Record<string, unknown>>, ctx: ToolContext) => Promise<Outcome<unknown>> | Outcome<unknown>
export type ToolPostCondition = (args: Readonly<Record<string, unknown>>, result: unknown, ctx: ToolContext) => Outcome<void> | Promise<Outcome<void>>

export interface CatalogEntry {
  readonly tool: string
  readonly internalName: string
  readonly module: ModuleName
  readonly group: ToolGroup
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: AiTier | null
  readonly reviewGated: boolean
  readonly explicitHumanStaging: boolean
  readonly mcpExposed: boolean
  readonly allowedTransports: readonly TransportKind[]
  readonly allowedRoles: readonly FoundationRole[]
  readonly selfApprovalDenied: boolean
  readonly argSchema: ClosedSchema
  readonly handler: ToolHandler
  readonly postCondition?: ToolPostCondition
}

export type CatalogEntrySummary = Omit<CatalogEntry, 'handler' | 'postCondition' | 'argSchema'>

export interface ToolRegistration {
  readonly tool: string
  readonly internalName: string
  readonly group: ToolGroup
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: AiTier | null
  readonly reviewGated?: boolean
  readonly explicitHumanStaging?: boolean
  readonly argSchema: ClosedSchema
  readonly handler: ToolHandler
  readonly postCondition?: ToolPostCondition
}

export interface ModuleToolDeclaration {
  readonly module: ModuleName
  readonly tools: readonly ToolRegistration[]
}

export interface DeclaredModule {
  readonly module: ModuleName
  readonly entries: readonly CatalogEntry[]
  readonly mcpEntries: readonly CatalogEntry[]
}

export interface ToolInvocation {
  readonly tool: string
  readonly uiAction?: string
  readonly args: unknown
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly correlationId?: string
  readonly requestId?: string
  readonly requestFence?: AgentFenceRequestEnvelope
}

export interface ToolGate {
  readonly tool: string
  readonly entry: CatalogEntry
  readonly principal: Principal
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly transport: TransportKind
  readonly sessionId?: string
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly review: ReviewGateMetadata
  readonly fence?: AgentFenceContext
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}

export interface ToolContext {
  readonly principal: string
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly transport: TransportKind
  readonly sessionId?: string
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly review: ReviewGateMetadata
  readonly fence?: AgentFenceContext
  readonly correlationId: string
  readonly requestId?: string
  readonly tool: string
  readonly uiAction?: string
  readonly at: string
}

export interface ToolOutcome<T = unknown> {
  readonly tool: string
  readonly data: T
  readonly mutates: boolean
  readonly correlationId: string
  readonly requestId?: string
  readonly at: string
}

export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}

export type FaultPredicate = (point: string, ctx: { correlationId: string; tool?: string; operation?: 'validate' | 'invoke' | 'declare' | 'listVisible' | 'invokeAction' }) => boolean

export interface ToolCatalogDeps {
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly log: LogSink
  readonly principalResolver: PrincipalResolver
  readonly catalog?: readonly CatalogEntry[]
  readonly fault?: FaultPredicate
  readonly fencePolicy?: AgentFencePolicySnapshot | null
  readonly fencePolicyProvider?: (ctx: { readonly correlationId: string; readonly requestId?: string }) => Outcome<AgentFencePolicySnapshot | null>
}
