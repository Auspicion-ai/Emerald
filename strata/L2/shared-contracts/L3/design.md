# Shared Contracts — L3 Design

- **Subdivision:** `shared-contracts` · **Status:** DRAFT.
- **Boundaries:** pure TypeScript library only. No filesystem, network, storage, UI, or provider implementation.
- **Rulings applied:** `Ruled decision D-04`, `Ruled decision D-07`, `Ruled decision D-09`, `Ruled decision D-10`, `Ruled decision D-12`, `Ruled decision D-17`, `Ruled decision D-18`, `Ruled decision D-19`, `Ruled decision D-20`, `Ruled decision D-21`, `Ruled decision D-22`, `Ruled decision D-23`, `Ruled decision D-24`, `Ruled decision D-30`, `Ruled decision D-31`.

## 1. Planned signatures

```ts
export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }
export const ok: <T>(value: T) => Outcome<T>
export const refuse: (name: RefusalName, ctx: CorrelationContext, extra?: { subject?: string; field?: string; detail?: string }) => Outcome<never>

export type IdKind = 'document' | 'project' | 'correlation' | 'request' | 'preview' | 'review'
export const ID_KINDS: readonly IdKind[]
export interface ClockPort { now(): string }
export interface IdPort { mint(kind: IdKind): string }
export interface IdSequence {
  readonly document: readonly string[]
  readonly project: readonly string[]
  readonly correlation: readonly string[]
  readonly request: readonly string[]
  readonly preview: readonly string[]
  readonly review: readonly string[]
}

export type Authorship = 'Agent' | 'Operator' | 'User'
// Canonical single table (source: canonical contracts.authorshipMapping; no duplicated prose):
// roles is foundation role set {admin,user,guest}; precedence admin>user>guest; operator is NOT a signed foundation role
// agent/[]/stdio|http->Agent (kind=agent; roles empty; non-empty roles refused; mutation allowed)
// human/admin/stdio|window|http->Operator (mutation allowed)
// human/user/http|window->User (mutation allowed)
// human/guest/http|window->User (read-only; guest mutation refused)
// omitted combination -> tool gate NotAuthorized / bridge Unauthenticated
export function mapAuthorship(principal: { kind: 'human' | 'agent'; roles: readonly string[]; transport: string }): Outcome<Authorship>

export interface TransportContext {
  principal: string                 // from foundation/mcp-contract gate, never business args
  authorship: Authorship            // derived from signed principal claims via mapAuthorship
  origin: ChangeOrigin              // trusted transport/proposal lineage; never business args
  roles: readonly string[]          // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  kind: 'human' | 'agent'
  transport: string
  sessionId?: string                // live session id; required for window review authority
  correlationId: string
  requestId?: string
  actor?: string
}
export interface CorrelationContext {
  correlationId: string
  requestId?: string
  actor?: string
}
export interface InvocationHandle { readonly opaque: unique symbol } // D-21 Option A: foundation-minted per call; never renderer-constructed/serialized/logged
export interface ServiceRequestOptions { readonly invocation: InvocationHandle } // host mints signed capability + injects auth headers
export interface CapabilityClaims { // D-21 Option A host-signed per-call capability payload
  readonly v: 1
  readonly aud: string
  readonly scope: string
  readonly sub: string
  readonly module: string
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string       // live foundation session id (1..128), distinct from sub, revoked with session; required for window review authority; omitted for non-session http/agent
  readonly iat: number              // integer Unix epoch ms; bridge requires iat <= now + 30000 (old iat accepted until exp)
  readonly exp: number              // integer Unix epoch ms; 0 < exp-iat <= 300000; exp > now strict
  readonly jti: string
  readonly kid: string
}
export type BridgeControlMessage = // D-22 Option A / FR-FOUNDATION-01 closed control channel (canonical contracts.controlChannel)
  | { readonly seq: number; readonly op: 'provisionKey'; readonly kid: string; readonly alg: 'Ed25519'; readonly publicKey: string; readonly notBefore: string; readonly notAfter?: string }
  | { readonly seq: number; readonly op: 'overlapKey'; readonly kid: string; readonly overlapUntil: string }
  | { readonly seq: number; readonly op: 'retireKey'; readonly kid: string }
  | { readonly seq: number; readonly op: 'revoke'; readonly subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }; readonly at: string; readonly retainUntil: string; readonly reason?: string }
  | { readonly seq: number; readonly op: 'policyUpdate'; readonly policyDigest: string; readonly audience: string; readonly scope: string; readonly allowedModules: readonly string[]; readonly keyIdRef: string }
  | { readonly seq: number; readonly op: 'controlAuth'; readonly capability: string }
export interface BridgeControlAck { readonly seq: number; readonly applied: boolean; readonly error?: string }
export interface ControlCapabilityClaims { // separate closed control schema; not a module capability
  readonly v: 1
  readonly typ: 'control'
  readonly aud: 'provident-control'
  readonly scope: 'service-control'
  readonly sub: 'host'
  readonly connNonce: string        // 32 lowercase hex, bridge-issued one-time per connection
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
export const AI_TIER_ORDER: readonly AiTier[] // canonical order: none < non-generative < non-code < full
export function validateAiTier(value: unknown, ctx: CorrelationContext): Outcome<AiTier>
export function requireAiTier(configured: unknown, required: AiTier | null | undefined, ctx: CorrelationContext): Outcome<true>

export type ChangeOrigin = 'llm' | 'mcp' | 'human'
export function validateChangeOrigin(value: unknown, ctx: CorrelationContext): Outcome<ChangeOrigin>
export function shouldStageForReview(policy: ReviewPolicy, origin: ChangeOrigin, tool: string): Outcome<boolean>
  // D-31: canonical explicitHumanStaging tools (emerald.git.import_apply) always true regardless of reviewRequired/origin; existing llm/mcp gating and human-direct false preserved otherwise

export type PendingReviewStatus = 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
export type ReviewAction = 'approve' | 'revise' | 'reject'
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export type ReviewFilterField = 'agent' | 'tool' | 'subdirectory' | 'origin' | 'targetDocument' | 'status' | 'timeRange' | 'metadataSearch'
export type ReviewMetadataField = 'reviewId' | 'origin' | 'agent' | 'tool' | 'documentId' | 'path' | 'status' | 'createdAt'
export type ReviewEventName = 'emerald.review.staged' | 'emerald.review.approved' | 'emerald.review.rejected' | 'emerald.review.revise' | 'emerald.review.comment'
export type ReviewStageEventName = 'emerald.review.stageRequest' | 'emerald.review.stageReply'
export const REVIEW_EVENT_NAMES: readonly ReviewEventName[]
export const REVIEW_STAGE_EVENT_NAMES: readonly ReviewStageEventName[]
export interface ReviewHighlightRange { startLine: number; endLine: number }
export interface ReviewHighlight { documentId: string; path?: string; ranges: ReviewHighlightRange[] }
export type ReviewTargetChangeKind = 'modify' | 'add' | 'delete'
export interface ReviewTarget {
  documentId: string
  path?: string
  baseRevision: number
  graphHash: string
  candidateGraphHash: string
  highlightRanges: ReviewHighlightRange[]
  priorState: 'existing' | 'absent'
  changeKind?: ReviewTargetChangeKind    // D-31 optional closed item kind; absent preserves legacy D-19 validation/behavior
  manifestBaseRevision?: number          // D-31 delete-only extension: required iff changeKind === 'delete'; forbidden otherwise
}
export interface ReviewActingAgent { principalId: string; transport: string; tool: string; correlationId: string }
export interface PendingReview {
  reviewId: string                   // ^rev-[a-f0-9]{16,64}$ from IdPort.mint('review')/IdSequence.review; never authority
  projectId: string                  // validated project context; bulk ordering key with reviewId
  origin: ChangeOrigin               // llm/mcp gated; human only when explicitly routed
  actingAgent: ReviewActingAgent     // trusted transport/gate context, never args
  target: ReviewTarget[]
  candidateChange: unknown | null    // non-authoritative; bounded by MAX_GRAPH_PAYLOAD_BYTES; null on stale tombstone; D-31 Git import uses closed GitReviewCandidate kinds (git-import-modify/git-import-add/git-import-delete)
  createdAt: string
  expiresAt: string                  // required; <= createdAt + MAX_PENDING_REVIEW_AGE_MS
  status: PendingReviewStatus
  fence?: AgentFenceReviewBinding    // D-30 non-secret binding; required when staged under active fence; absent unfenced/human
}
export interface ReviewStageResult { status: 'review-required'; reviewId: string; highlights: ReviewHighlight[]; targets: ReviewTarget[] }
export interface ReviewStageRequest { // payload of emerald.review.stageRequest (D-23)
  projectId: string
  origin: ChangeOrigin
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  candidateChange: unknown           // bounded by MAX_GRAPH_PAYLOAD_BYTES; no authority mutation; D-31 Git import must validate as closed GitReviewCandidate kind
  createdAt: string
  expiresAt: string
  correlationId: string
  requestId?: string
  fence?: AgentFenceReviewBinding    // D-30 non-secret binding; required for fenced agent staging; absent unfenced/human
}
export interface ReviewStageSuccessReply { // payload of emerald.review.stageReply success
  ok: true
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlight[]
  targets: ReviewTarget[]
  expiresAt: string
  correlationId: string
  requestId?: string
}
export interface ReviewStageRefusalReply { // payload of emerald.review.stageReply refusal
  ok: false
  status: 'refused'
  refusal: Refusal
  correlationId: string
  requestId?: string
}
export type ReviewStageReply = ReviewStageSuccessReply | ReviewStageRefusalReply
export interface ReviewFilter {
  agent?: string
  tool?: string
  subdirectory?: string
  origin?: ChangeOrigin             // includes 'human' for explicit routing/filtering
  targetDocument?: string
  status?: 'pending' | 'stale'
  timeRange?: { from?: string; to?: string }
  metadataSearch?: string
}
export interface ReviewBulkSnapshot { filter: ReviewFilter; reviewIdSnapshot: string[]; expectedCount: number }
export interface ReviewComment {
  reviewId: string
  action: ReviewAction
  comment: string                   // redacted event/log copy, <= MAX_LOG_DETAIL_CHARS
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  at: string
}
export interface ReviewAgentFeedback {
  reviewId: string
  action: ReviewAction
  comment?: string                  // bounded intact feedback <= MAX_REVIEW_COMMENT_CHARS
  retryRequested: boolean
  target: ReviewTarget[]
  at: string
}
export interface TrustedCallerContext {
  transport: string                  // D-20: 'window' only for review actions
  roles: readonly string[]           // D-20: foundation role set includes 'admin' (Emerald Operator authority; operator is not a signed foundation role)
  kind: 'human' | 'agent'            // D-20: review actions require 'human'
  origin: ChangeOrigin               // D-20: 'human' only for review actions
  principal: string
  sessionId?: string                 // live window session; missing -> SessionRequired
  correlationId: string
  requestId?: string
}
export interface ReviewToolAuthority {
  tools: readonly ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk']
  group: 'emerald-review'
  allowedTransports: readonly ['window']
  allowedRoles: readonly ['admin']
  mcpExposed: false
  selfApprovalDenied: true
  refusal: 'NotAuthorized' | 'SessionRequired'
}
export interface ReviewPolicy {
  setting: 'reviewRequired'
  configuredBy: string
  appliesToOrigins: readonly ['llm', 'mcp']
  gatedTools: readonly string[]
  actions: readonly ReviewAction[]
  silentWithoutComment: readonly ReviewAction[]
  alwaysNotifyAgent: readonly ReviewAction[]
  commentLoggedAsEvent: true
  commentReturnedToAgent: true
  noAuthorityMutationBeforeApprove: true
  queuePane: {
    id: 'pane-emerald-review'
    lists: string
    filters: readonly ReviewFilterField[]
    filterNodes: Readonly<Record<ReviewFilterField | 'chips', string>>
    bulkActions: readonly ReviewBulkAction[]
    bulkComment: string
    bulkApproveAtomicity: string
    emptyState: string
    filterSemantics: { combine: 'AND'; chips: true; matchCount: true; searchScope: string }
    bulkScope: {
      appliesTo: string
      requestCarries: readonly ['filter', 'reviewIdSnapshot', 'expectedCount']
      hiddenItemsIncluded: false
      changedSetRefusal: 'ConflictError'
      zeroMatches: string
      snapshotRevalidation: string
      approvalAtomicity: string
      staleFilterRule: string
      orderingKey: 'projectId asc, reviewId asc'
    }
  }
  reviewActions: ReviewToolAuthority
  commentPolicy: {
    maxCharsKey: 'MAX_REVIEW_COMMENT_CHARS'
    logEvent: 'emerald.review.comment'
    loggedRedacted: true
    agentFeedbackIntactWithinBound: true
    metadataSearchAllowList: readonly ReviewMetadataField[]
  }
  pendingStore: {
    owner: 'editor-ui'
    kind: string
    limits: readonly ['MAX_PENDING_REVIEWS', 'MAX_PENDING_REVIEW_AGE_MS', 'MAX_REVIEW_COMMENT_CHARS']
    reviewIdPattern: string
    expiryRequired: true
    queueFullRefusal: 'OversizeInput'
    expiryLifecycle: {
      transition: 'pending -> stale'
      candidateCleared: true
      tombstoneRetainedUntil: 'pruning/withdraw'
      pendingFilterExcludesStale: true
      lateActionRefusal: 'ConflictError'
    }
  }
  changeOrigin: { type: ChangeOrigin; source: string; neverFromArgs: true }
  noPriorState: { supported: true; stagingCreatesAuthority: false; approveUsesAtomicImport: string }
  stagedRefactor: { holdsCandidateGraphsInPendingReview: true; previewConsumedAtStage: true; approvalRevalidatesBaseRevisionAndHashes: true; expiryBoundToReview: true }
  stagingTransport: 'event-bus (correlated request/reply)'
  approvalCommitter: 'editor-ui review action handler -> gnosis-store approveStagedBatch (sole staged approval path; RC registers no committer)'
  reviewEventTypes: { stageRequest: 'emerald.review.stageRequest'; stageReply: 'emerald.review.stageReply' }
  explicitHumanStaging: {              // canonical reviewPolicy.explicitHumanStaging (D-31)
    tools: readonly ['emerald.git.import_apply']
    allowSameHumanApproval: true
    note: string
  }
  events: readonly ReviewEventName[]
  designStatus: string
  enabled?: boolean                 // runtime operator snapshot; absent = enabled
}
export function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateReviewTarget(value: unknown, ctx: CorrelationContext): Outcome<ReviewTarget>
export function validateReviewStageResult(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageResult>
export function validatePendingReview(value: unknown, ctx: CorrelationContext, opts?: { expectedFence?: AgentFenceReviewBinding; requireFence?: boolean }): Outcome<PendingReview>
export function validateReviewStageRequest(value: unknown, ctx: CorrelationContext, opts?: { expectedFence?: AgentFenceReviewBinding; requireFence?: boolean }): Outcome<ReviewStageRequest>
export function validateReviewStageReply(value: unknown, ctx: CorrelationContext, expected?: { correlationId: string; requestId?: string }): Outcome<ReviewStageReply>
export function validateReviewComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined>
export function validateReviewFilter(value: unknown, ctx: CorrelationContext): Outcome<ReviewFilter>
export function validateReviewBulkSnapshot(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkSnapshot>
export function requireReviewActionAuthority(caller: TrustedCallerContext, action: ReviewAction | ReviewBulkAction, actingAgentPrincipalId?: string, selfApproval?: ReviewSelfApprovalInput): Outcome<true>
  // D-31: same-human self-approval only when evaluateHumanSelfApproval returns true; agent/LLM/MCP and non-Git self-approval remain NotAuthorized
export function redactReviewCommentForLog(comment: string): string
export function buildReviewAgentFeedback(input: { review: PendingReview; action: ReviewAction; comment?: string; at: string }): Outcome<ReviewAgentFeedback | null>
export function buildReviewHighlights(targets: ReviewTarget[]): Outcome<ReviewHighlight[]>

// ---- D-31 review extensions: explicit human staging/self-approval, Git candidates, multi-item stage result, deletion target ----
export type GitReviewCandidateKind = 'git-import-modify' | 'git-import-add' | 'git-import-delete'
export const GIT_REVIEW_CANDIDATE_KINDS: readonly ['git-import-modify', 'git-import-add', 'git-import-delete']
export const EXPLICIT_HUMAN_STAGING_TOOLS: readonly string[] // canonical reviewPolicy.explicitHumanStaging.tools (['emerald.git.import_apply'])
export const ALLOW_SAME_HUMAN_APPROVAL: boolean            // canonical reviewPolicy.explicitHumanStaging.allowSameHumanApproval (true)
export const REVIEW_SELF_APPROVAL_DENIED = true
export interface ReviewSelfApprovalInput { readonly reviewOrigin: ChangeOrigin; readonly action: ReviewAction | ReviewBulkAction; readonly tool: string; readonly candidateKind?: GitReviewCandidateKind; readonly actingAgentKind?: 'human' | 'agent' }
export function isExplicitHumanStagingTool(value: unknown, ctx: CorrelationContext): Outcome<boolean>
export function evaluateHumanSelfApproval(input: ReviewSelfApprovalInput, ctx: CorrelationContext): Outcome<boolean>
export function validateReviewTargetDeletionExtension(value: unknown, ctx: CorrelationContext): Outcome<{ changeKind: 'delete'; path: string; manifestBaseRevision: number }>
export function validateReviewTargetsForGitCandidate(targets: readonly ReviewTarget[], candidate: GitReviewCandidate, ctx: CorrelationContext): Outcome<true>
export function validateGitReviewStageRequest(value: unknown, ctx: CorrelationContext, opts?: { expectedFence?: AgentFenceReviewBinding; requireFence?: boolean }): Outcome<{ request: ReviewStageRequest; candidate: GitReviewCandidate }>
export function validateGitImportStageResult(value: unknown, ctx: CorrelationContext): Outcome<GitImportStageResult>

// ---- D-30 optional agent work fence (closed emerald-agent-fence/1 contract; canonical contracts.agentFence) ----
export type AgentFenceSchema = 'emerald-agent-fence/1'
export type AgentFenceReadMode = 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
export type AgentFenceWriteMode = 'whole' | 'section-between-line-anchors' | 'deny'
export type AgentFenceDerivedKind = 'fact' | 'derived-document' | 'test-run'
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
  documentType?: string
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
  tools?: readonly string[]
  origins?: readonly ChangeOrigin[]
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
  requestsAllowed?: boolean          // explicit opt-in for request envelope while policy applies; absent=false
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
  readonly principalId: string
  readonly kind: 'human' | 'agent'
  readonly roles: readonly string[]
  readonly module?: string
  readonly tool: string
  readonly origin: ChangeOrigin
  readonly transport: string
}
export interface AgentFenceContext {
  readonly active: boolean
  readonly strict: boolean
  readonly policyId?: string
  readonly policyVersion?: number
  readonly policyDigest?: string
  readonly principalId?: string
  readonly requestScoped: boolean
  readonly requestDigest?: string
  readonly policies: readonly AgentFencePolicy[]
  readonly envelope?: AgentFenceRequestEnvelope
}
export interface AgentFenceResolveInput {
  readonly handle: InvocationHandle
  readonly tool: string
  readonly uiAction?: string
  readonly origin: ChangeOrigin
  readonly snapshot: AgentFencePolicySnapshot | null
  readonly requestEnvelope?: unknown
  readonly rawRequestBytes?: number
  readonly correlationId: string
  readonly requestId?: string
}
export interface AgentFenceAnchorResolution { readonly status: 'resolved' | 'missing' | 'ambiguous' | 'mismatch' | 'stale'; readonly order?: number }
export interface AgentFenceAnchorResolver { resolveAnchor(anchor: AgentFenceLineAnchor): AgentFenceAnchorResolution }
export interface AgentFenceDeclarationTarget { nodeId?: string; symbolId?: string; name?: string }
export interface AgentFenceDerivedQuery { kind: AgentFenceDerivedKind; access: 'read' | 'write'; factKey?: string; documentType?: string; profileId?: string }
export type AgentFenceFileScopeDecision =
  | { readonly active: false }
  | { readonly active: true; readonly read: AgentFenceReadRule; readonly write: AgentFenceWriteRule }
export interface AgentFenceDerivedDecision { readonly active: boolean; readonly allowed: boolean }
export interface AgentFenceReviewBinding {
  active: boolean
  policyId?: string
  policyVersion?: number
  policyDigest?: string
  principalId?: string
  requestScoped: boolean
  requestDigest?: string
}
export const AGENT_FENCE_RESERVED_ARG_KEYS: readonly string[]
export function validateAgentFencePolicySnapshot(value: unknown, ctx: CorrelationContext): Outcome<AgentFencePolicySnapshot>
export function validateAgentFencePolicy(value: unknown, ctx: CorrelationContext): Outcome<AgentFencePolicy>
export function validateAgentFenceRequestEnvelope(value: unknown, ctx: CorrelationContext, opts?: { rawByteLength?: number }): Outcome<AgentFenceRequestEnvelope>
export function validateAgentFenceContext(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceContext>
export function validateAgentFenceIdentity(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceIdentity>
export function validateAgentFenceReviewBinding(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceReviewBinding>
export function computeAgentFenceSnapshotDigest(snapshot: Pick<AgentFencePolicySnapshot, 'schema' | 'requireFenceForAgents' | 'policies'>, ctx: CorrelationContext): Outcome<string>
export function computeAgentFenceRequestDigest(envelope: Pick<AgentFenceRequestEnvelope, 'schema' | 'files' | 'derived'>, ctx: CorrelationContext): Outcome<string>
export function matchesAgentFencePolicy(policy: AgentFencePolicy, identity: AgentFenceIdentity, ctx: CorrelationContext): Outcome<boolean>
export function resolveAgentFenceContext(input: { snapshot: AgentFencePolicySnapshot | null; identity: AgentFenceIdentity; tool: string; origin: ChangeOrigin; requestEnvelope?: unknown; rawRequestBytes?: number }, ctx: CorrelationContext): Outcome<AgentFenceContext>
export function validateAgentFenceEnvelopeNarrowing(envelope: AgentFenceRequestEnvelope, policies: readonly AgentFencePolicy[], ctx: CorrelationContext, anchorResolver?: AgentFenceAnchorResolver): Outcome<true>
export function agentFenceFileRuleMatches(rule: AgentFenceFileRule, target: { projectId: string; path: string }, ctx: CorrelationContext): Outcome<boolean>
export function isAgentFenceProjectPathWithin(path: string, prefix: string): boolean
export function evaluateAgentFenceFileScope(context: AgentFenceContext, target: { projectId: string; path: string }, ctx: CorrelationContext): Outcome<AgentFenceFileScopeDecision>
export function intersectAgentFenceReadRules(a: AgentFenceReadRule, b: AgentFenceReadRule): AgentFenceReadRule
export function isAgentFenceReadScopeSubset(requested: AgentFenceReadRule, granted: AgentFenceReadRule, opts?: { declarationSpan?: (selector: AgentFenceDeclarationSelector) => readonly AgentFenceLineRange[] | null }): boolean
export function isAgentFenceLineAllowed(read: AgentFenceReadRule, line: number): boolean
export function isAgentFenceLineRangeCovered(range: AgentFenceLineRange, granted: AgentFenceReadRule): boolean
export function agentFenceDeclarationMatches(selector: AgentFenceDeclarationSelector, target: AgentFenceDeclarationTarget): boolean
export function intersectAgentFenceWriteRules(a: AgentFenceWriteRule, b: AgentFenceWriteRule, anchorResolver?: AgentFenceAnchorResolver): AgentFenceWriteRule
export function isAgentFenceWriteScopeSubset(requested: AgentFenceWriteRule, granted: AgentFenceWriteRule, anchorResolver?: AgentFenceAnchorResolver): boolean
export function isAgentFenceSectionEqual(a: AgentFenceSection, b: AgentFenceSection): boolean
export function isAgentFenceSectionWithin(inner: AgentFenceSection, outer: AgentFenceSection, anchorResolver?: AgentFenceAnchorResolver): boolean
export function evaluateAgentFenceDerivedScope(context: AgentFenceContext, query: AgentFenceDerivedQuery, ctx: CorrelationContext): Outcome<AgentFenceDerivedDecision>
export function evaluateAgentFenceDerivedScope(context: AgentFenceContext, input: { profileId: string; closureFiles: readonly { projectId: string; path: string }[] }, ctx: CorrelationContext): Outcome<AgentFenceDerivedDecision>
export function toAgentFenceReviewBinding(context: AgentFenceContext): AgentFenceReviewBinding
export function agentFenceReviewBindingsEqual(a: AgentFenceReviewBinding, b: AgentFenceReviewBinding): boolean
export function isAgentFenceReviewBindingCurrent(binding: AgentFenceReviewBinding, current: AgentFenceContext): boolean
export function requireAgentFenceReviewCurrent(binding: AgentFenceReviewBinding, current: AgentFenceContext, ctx: CorrelationContext): Outcome<true> // ConflictError on change/revocation

export type FieldSpec =
  | { type: 'string'|'boolean'|'number'; required?: boolean; min?: number; max?: number; pattern?: RegExp; enum?: readonly string[] }
  | { type: 'object'; required?: boolean; fields: ClosedSchema }
  | { type: 'array'; required?: boolean; items: FieldSpec; minItems?: number; maxItems?: number }
  | { type: 'union'; required?: boolean; discriminator: string; variants: Record<string, ClosedSchema> }
export type ClosedSchema = Record<string, FieldSpec>
export function validateClosedObject<T>(schema: ClosedSchema, input: unknown, ctx: CorrelationContext): Outcome<T>
export function validateId(kind: IdKind | 'symbol' | 'node', value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateProjectPath(value: unknown, ctx: CorrelationContext): Outcome<string>
export function parseStructuredValue(value: string, ctx: CorrelationContext): Outcome<unknown>
export function canonicalJsonStringify(value: unknown, ctx: CorrelationContext): Outcome<string>

export interface LogSink { write(record: LogRecord): void }
export function redactDetail(value: unknown, maxChars: number): string
export function emitRefusal(sink: LogSink, subsystem: SubsystemName, event: string, operation: string, refusal: Refusal, clock: ClockPort, extra?: { requestId?: string; actor?: string }): void
export function emitInfo(sink: LogSink, subsystem: SubsystemName, event: string, operation: string, ctx: CorrelationContext, clock: ClockPort, extra?: { subject?: string; detail?: string }): void

export type GraphNodeKind = 'File' | 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type OntologyNodeType = 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type GnosisBaseNodeKind = 'Content' | 'Fact' | 'Reference' | 'Community'
export interface OntologyAssignment {
  documentId: string
  nodeId: string
  type: OntologyNodeType            // annotation only; never node.kind / edge.kind
}
export interface CompiledExport {
  text: string
  sha256: string
  lineCount: number
  revision: number
}

export interface SaveFileInput {
  correlationId: string             // internal port request; explicit correlation parameter (D-18)
  projectId: string
  path: string
  baseRevision: number
  operations: EditOperation[]
}
export interface ToolInvocation {
  tool: string
  uiAction?: string
  args: unknown                              // closed business object; never authority/transport fields
  invocation: InvocationHandle              // D-21 trusted foundation handle; never renderer-constructed
  origin: ChangeOrigin                      // supplied by transport/gate lineage, never inside args
  correlationId?: string                    // supplied by transport/gate, never inside args
  requestId?: string
  requestFence?: AgentFenceRequestEnvelope  // D-30 optional trusted wrapper/internal-adapter envelope; never business args; validated by resolveFence
}
export interface CodeStorePort {
  openProject(input: OpenProjectInput): Promise<Outcome<ProjectHandle>>
  getProject(input: { projectId: string; correlationId: string }): Promise<Outcome<ProjectHandle>>
  listProjects(input: { correlationId: string }): Promise<Outcome<ProjectSummary[]>>
  listFiles(input: ListFilesInput): Promise<Outcome<FileSummary[]>>
  getFileDocument(input: GetFileInput): Promise<Outcome<FileDocumentView>>
  getFencedFileDocument?(input: GetFileInput): Promise<Outcome<FencedProjectionView>> // D-30 fenced projection read (optional implementation; fail closed if absent)
  getFileDocuments(input: { documentIds: string[]; correlationId: string }): Promise<Outcome<FileDocumentView[]>>
  readDocumentNode(input: { documentId: string; nodeId?: string; correlationId: string }): Promise<Outcome<DocumentNodeView>>
  createSourceDocument(input: CreateSourceDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled' }>>
  deleteSourceDocument(input: { documentId: string; correlationId: string }): Promise<Outcome<true>> // optional compensation for an uncommitted failed-import orphan
  approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>> // D-31 extended for Git import add items (one review item per new file)
  approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>> // D-31 extended for homogeneous Git import modify batch item
  approveStagedDeletion(input: ApproveStagedDeletionInput): Promise<Outcome<StagedDeletionReceipt>> // D-31 reviewed committed-source deletion; editor-ui sole caller; atomic manifest removal + document deletion; ConflictError zero mutation; lost-reply reconciliation
  approvePendingFact(input: ApprovePendingFactInput): Promise<Outcome<FactView>>
  commitFile(input: CommitFileInput): Promise<Outcome<CommitReceipt>>
  commitBatch(input: CommitBatchInput): Promise<Outcome<BatchReceipt>>
  subscribeChanges(input: SubscribeInput): Promise<Outcome<ChangeBatch>>
  query(input: StoreQueryInput): Promise<Outcome<StoreQueryResult>>
  readFacts(input: { wikiId: string; factKey?: string; prefix?: string; limit?: number; correlationId: string }): Promise<Outcome<FactView[]>>
  createFact(input: CreateFactInput): Promise<Outcome<FactView>>
  writeDerivedDocument(input: WriteDerivedDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled'; payloadSha256: string; title: string; tags: string[] }>>
  readDerivedDocuments(input: ReadDerivedDocumentsInput): Promise<Outcome<{ items: DerivedDocumentView[]; hasMore: boolean }>>
}
export interface CodeGraphPort {
  parseFile(input: ParseFileInput, deps: ParseDeps): Promise<Outcome<SourceFileGraph>>
  validateGraph(input: ValidateGraphInput): Outcome<ValidatedGraph>
  compileExport(input: CompileExportInput): Outcome<CompiledExport>
  buildSymbolIndex(input: BuildIndexInput): Outcome<SymbolIndex>
  encodeGnosisGraph(input: EncodeGraphInput): Outcome<GnosisGraphWire>
  decodeGnosisGraph(input: DecodeGraphInput): Outcome<SourceFileGraph>
}
export interface ProjectFsPort {
  scanImportRoot(input: ScanInput, deps?: FsDeps): Promise<Outcome<ImportFileRef[]>>
  readImportFile(input: ReadImportInput, deps?: FsDeps): Promise<Outcome<ImportFileBytes>>
}
export interface CodeExportPort {
  compileExport(input: { documentId: string; schema: 'emerald-code-graph/1'; baseRevision?: number; correlationId: string }): Promise<Outcome<CompiledExport>>
}
export interface EmbeddingPort { embed(input: { texts: string[]; correlationId: string }): Promise<Outcome<{ vectors: number[][]; dimension: number; providerId: string }>> }
export interface AttributionPort {
  proposeAttributions(input: AttributionProposeInput): Promise<Outcome<AttributionCandidate[]>>
  search(input: AttributionSearchInput): Promise<Outcome<AttributionCandidate[]>>
}
export interface TestRunnerPort {
  runTests(input: TestRunInput): Promise<Outcome<RawRunResult>>
  collectLineTrace(input: { runToken: string; correlationId: string }): Promise<Outcome<RawLineTrace>>
}
export interface ReviewGateMetadata {
  readonly policyEnabled: boolean
  readonly reviewGated: boolean
  readonly stageRequired: boolean
  readonly actingAgent: ReviewActingAgent
}
export interface ToolContext {
  readonly principal: string
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string
  readonly origin: ChangeOrigin     // trusted transport/lineage; never from business args
  readonly review: ReviewGateMetadata
  readonly fence: AgentFenceContext // D-30 required frozen resolved fence context; inactive default when no policy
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
export interface ToolGate {
  readonly tool: string
  readonly entry: unknown
  readonly principal: unknown
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string
  readonly origin: ChangeOrigin     // trusted transport/lineage; never from business args
  readonly review: ReviewGateMetadata
  readonly fence: AgentFenceContext // D-30 required frozen resolved fence context; inactive default when no policy
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}
export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<unknown>
  resolveFence?(input: AgentFenceResolveInput): Outcome<AgentFenceContext> // D-30 optional seam; mcp-contract owns concrete resolver; no new provider port
}
export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}

// ---- D-31 Git management shared contracts (canonical contracts.gitManagement; GitPort provider) ----
export type GitProfileId = string        // opaque bounded id; no host path separators
export type GitOpaqueRef = string        // opaque bounded root/git-dir ref; never a host path; absolute root never returned/logged/rendered
export type GitBranchName = string       // bounded safe local branch ref grammar
export type GitCommitSha = string        // bounded lowercase hex commit id grammar
export interface GitCommitAuthor { readonly name: string; readonly email: string }
export interface GitProfileSummary { readonly profileId: GitProfileId; readonly label: string; readonly projectId: string; readonly readOnly: boolean }
export interface GitProfileRecord extends GitProfileSummary {
  readonly worktreeRootRef: GitOpaqueRef
  readonly gitDirRef?: GitOpaqueRef
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedExtensions: readonly string[]
  readonly excludePaths: readonly string[]
  readonly commitAuthor?: GitCommitAuthor
  readonly approvedBy: string
  readonly approvedAt: string
}
export interface GitProfileCatalog { // injected trusted operator profile seam; NOT a canonical provider port
  list(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]>
  get(profileId: GitProfileId, ctx: CorrelationContext): Outcome<GitProfileRecord> // absent/unknown/unapproved -> GitProfileNotFound
}
export interface GitOpInput extends CorrelationContext { readonly profileId: GitProfileId }
export interface GitStatusInput extends GitOpInput { readonly includeUntracked?: boolean }
export type GitStatusCode = 'unmodified' | 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted' | 'ignored' | 'type-changed'
export interface GitStatusEntry { readonly path: string; readonly indexStatus: GitStatusCode; readonly worktreeStatus: GitStatusCode; readonly conflict: boolean }
export interface GitStatusResult { readonly profileId: GitProfileId; readonly branch: string | null; readonly detached: boolean; readonly clean: boolean; readonly headCommit?: GitCommitSha; readonly entries: readonly GitStatusEntry[]; readonly truncated: boolean } // entries <= MAX_GIT_FILES
export type GitDiffMode = 'worktree' | 'staged' | 'commit'
export interface GitDiffInput extends GitOpInput { readonly mode: GitDiffMode; readonly commit?: GitCommitSha; readonly paths?: readonly string[] } // paths <= MAX_GIT_PATHS_PER_OP
export interface GitDiffLine { readonly kind: 'context' | 'add' | 'remove'; readonly text: string; readonly oldLine?: number; readonly newLine?: number }
export interface GitDiffHunk { readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number; readonly lines: readonly GitDiffLine[] }
export interface GitDiffFile { readonly path: string; readonly previousPath?: string; readonly status: GitStatusCode; readonly binary: boolean; readonly hunks: readonly GitDiffHunk[] }
export interface GitDiffResult { readonly profileId: GitProfileId; readonly mode: GitDiffMode; readonly files: readonly GitDiffFile[]; readonly totalFiles: number; readonly totalLines: number; readonly truncated: boolean } // files <= MAX_GIT_DIFF_FILES; lines <= MAX_GIT_DIFF_LINES
export interface GitLogInput extends GitOpInput { readonly limit?: number; readonly ref?: GitBranchName | GitCommitSha } // limit <= MAX_GIT_LOG_ENTRIES
export interface GitLogEntry { readonly commit: GitCommitSha; readonly subject: string; readonly authorName: string; readonly authoredAt: string; readonly parents: readonly GitCommitSha[] }
export interface GitLogResult { readonly profileId: GitProfileId; readonly entries: readonly GitLogEntry[]; readonly truncated: boolean } // entries <= MAX_GIT_LOG_ENTRIES
export interface GitBranchesInput extends GitOpInput {}
export interface GitBranchEntry { readonly name: GitBranchName; readonly current: boolean; readonly commit: GitCommitSha }
export interface GitBranchesResult { readonly profileId: GitProfileId; readonly branches: readonly GitBranchEntry[]; readonly current: string | null; readonly detached: boolean; readonly truncated: boolean } // branches <= MAX_GIT_BRANCHES
export interface GitStageInput extends GitOpInput { readonly paths: readonly string[] } // 1..MAX_GIT_PATHS_PER_OP validated .git-free worktree paths
export interface GitStageResult { readonly profileId: GitProfileId; readonly stagedPaths: readonly string[]; readonly clean: boolean }
export interface GitUnstageInput extends GitOpInput { readonly paths: readonly string[] }
export interface GitUnstageResult { readonly profileId: GitProfileId; readonly unstagedPaths: readonly string[]; readonly clean: boolean }
export interface GitCommitInput extends GitOpInput { readonly message: string } // 1..MAX_GIT_COMMIT_MESSAGE_CHARS; operator profile identity; never logged
export interface GitCommitResult { readonly profileId: GitProfileId; readonly commit: GitCommitSha; readonly branch: string | null; readonly filesCommitted: number }
export type GitCheckoutTarget = { readonly kind: 'branch'; readonly branch: GitBranchName; readonly create: boolean } | { readonly kind: 'commit'; readonly commit: GitCommitSha }
export interface GitCheckoutInput extends GitOpInput { readonly target: GitCheckoutTarget }
export interface GitCheckoutResult { readonly profileId: GitProfileId; readonly branch: string | null; readonly detached: boolean; readonly headCommit: GitCommitSha }
export interface GitListFilesInput extends GitOpInput { readonly includeIgnored?: boolean }
export interface GitWorktreeFile { readonly path: string; readonly size: number; readonly sha256?: string }
export interface GitListFilesResult { readonly profileId: GitProfileId; readonly files: readonly GitWorktreeFile[]; readonly truncated: boolean } // files <= MAX_GIT_FILES
export interface GitReadFileInput extends GitOpInput { readonly path: string }
export interface GitReadFileResult { readonly profileId: GitProfileId; readonly path: string; readonly bytes: Uint8Array; readonly text?: string; readonly binary: boolean; readonly sha256: string; readonly size: number } // <= MAX_SOURCE_FILE_BYTES; source bytes never logged
export interface GitWriteFileInput extends GitOpInput { readonly path: string; readonly text: string; readonly expectedSha256?: string; readonly expectedAbsent?: boolean } // <= MAX_EXPORT_BYTES; atomic temp+fsync+rename
export interface GitWriteFileResult { readonly profileId: GitProfileId; readonly path: string; readonly sha256: string; readonly size: number; readonly written: boolean }
export interface GitPort { // canonical provider port; all 11 canonical operations; local approved worktrees only; no network/remotes/credentials
  status(input: GitStatusInput): Promise<Outcome<GitStatusResult>>
  diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>>
  log(input: GitLogInput): Promise<Outcome<GitLogResult>>
  branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>>
  stage(input: GitStageInput): Promise<Outcome<GitStageResult>>
  unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>>
  commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>>
  checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>>
  listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>>
  readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>>
  writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>>
}
export interface GitSyncConflict { readonly path: string; readonly kind: 'worktree-drift' | 'gnosis-drift' | 'dirty-worktree' | 'unsupported' | 'existing-path' | 'parse-failed'; readonly detail?: string } // detail redacted/bounded; no host path/source
export interface GitExportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId; readonly projectId: string; readonly paths?: readonly string[] }
export interface GitExportPlanItem { readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly exportSha256: string; readonly lineCount: number; readonly expectedWorktreeSha256?: string; readonly action: 'create' | 'overwrite' | 'unchanged' }
export interface GitExportPreviewResult { readonly profileId: GitProfileId; readonly projectId: string; readonly items: readonly GitExportPlanItem[]; readonly conflicts: readonly GitSyncConflict[]; readonly previewToken: string; readonly expiresAt: string; readonly correlationId: string } // items <= MAX_GIT_SYNC_FILES; expiry <= MAX_GIT_PREVIEW_AGE_MS
export interface GitImportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId; readonly projectId: string }
export type GitImportClassification = 'add' | 'modify' | 'delete' | 'unchanged' | 'unsupported' | 'binary' | 'oversize' | 'parse-failed' | 'conflict'
export interface GitImportPlanItem { readonly path: string; readonly classification: GitImportClassification; readonly candidateKind?: GitReviewCandidateKind; readonly documentId?: string; readonly baseRevision?: number; readonly graphHash?: string; readonly candidateGraphHash?: string; readonly manifestBaseRevision?: number }
export interface GitImportPreviewResult { readonly profileId: GitProfileId; readonly projectId: string; readonly items: readonly GitImportPlanItem[]; readonly conflicts: readonly GitSyncConflict[]; readonly previewToken: string; readonly expiresAt: string; readonly correlationId: string } // items <= MAX_GIT_SYNC_FILES
export interface GitExportApplyInput extends CorrelationContext { readonly profileId: GitProfileId; readonly projectId: string; readonly previewToken: string; readonly expectedPlanHash: string }
export interface GitExportApplyResult { readonly profileId: GitProfileId; readonly projectId: string; readonly writtenPaths: readonly string[]; readonly unchangedPaths: readonly string[]; readonly gnosisAuthorityMutated: false; readonly correlationId: string }
export interface GitImportApplyInput extends CorrelationContext { readonly profileId: GitProfileId; readonly projectId: string; readonly previewToken: string; readonly expectedPlanHash: string }
export interface GitImportStageItemResult { readonly candidateKind: GitReviewCandidateKind; readonly paths: readonly string[]; readonly status: 'review-required'; readonly reviewId: string; readonly highlights: ReviewHighlight[]; readonly targets: ReviewTarget[]; readonly expiresAt: string }
export interface GitImportStageResult { readonly status: 'review-required'; readonly profileId: GitProfileId; readonly projectId: string; readonly items: readonly GitImportStageItemResult[]; readonly stagedCount: number; readonly zeroAuthorityMutation: true; readonly correlationId: string; readonly requestId?: string } // items 1..MAX_GIT_SYNC_FILES
export interface GitImportApplyResult { readonly profileId: GitProfileId; readonly projectId: string; readonly previewToken: string; readonly stage: GitImportStageResult; readonly authorityMutated: false; readonly correlationId: string }
export interface GitImportModifyFileCandidate { readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph }
export interface GitImportModifyCandidate { readonly candidateKind: 'git-import-modify'; readonly profileId: GitProfileId; readonly projectId: string; readonly files: readonly GitImportModifyFileCandidate[] }
export interface GitImportAddCandidate { readonly candidateKind: 'git-import-add'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly language: string; readonly title: string; readonly tags: readonly string[]; readonly manifestBaseRevision: number; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph }
export interface GitImportDeleteCandidate { readonly candidateKind: 'git-import-delete'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly manifestBaseRevision: number }
export type GitReviewCandidate = GitImportModifyCandidate | GitImportAddCandidate | GitImportDeleteCandidate
export interface ApproveStagedDeletionInput { readonly reviewId: string; readonly correlationId: string; readonly projectId: string; readonly documentId: string; readonly path: string; readonly manifestBaseRevision: number; readonly expectedRevision: number; readonly expectedGraphHash: string }
export interface StagedDeletionReceipt { readonly projectId: string; readonly documentId: string; readonly path: string; readonly manifestDocumentId: string; readonly manifestRevision: number; readonly status: 'deleted' | 'reconciled'; readonly deleted: true }
export interface GitChangedEvent { readonly event: 'emerald.git.changed'; readonly profileId: GitProfileId; readonly projectId: string; readonly operation: 'status' | 'diff' | 'log' | 'branches' | 'stage' | 'unstage' | 'commit' | 'checkout' | 'export-preview' | 'export-apply' | 'import-preview' | 'import-apply'; readonly headCommit?: GitCommitSha; readonly correlationId: string; readonly requestId?: string; readonly at: string }
export const GIT_RESERVED_ARG_KEYS: readonly string[]
// ['root','worktree','worktreeRoot','worktreeRootRef','repo','repoPath','repoRoot','gitDir','gitDirRef','remote','remotes','url','remoteUrl','credential','credentials','credentialHelper','sshKey','hooks','hooksPath','config','configOverrides','command','executable','env','shell','cwd']
export function validateGitProfileId(value: unknown, ctx: CorrelationContext): Outcome<GitProfileId>
export function validateGitOpaqueRef(value: unknown, ctx: CorrelationContext): Outcome<GitOpaqueRef>
export function validateGitWorktreePath(value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateGitBranchName(value: unknown, ctx: CorrelationContext): Outcome<GitBranchName>
export function validateGitCommitSha(value: unknown, ctx: CorrelationContext): Outcome<GitCommitSha>
export function validateGitProfileSummary(value: unknown, ctx: CorrelationContext): Outcome<GitProfileSummary>
export function validateGitProfileRecord(value: unknown, ctx: CorrelationContext): Outcome<GitProfileRecord>
export function validateGitStatusResult(value: unknown, ctx: CorrelationContext): Outcome<GitStatusResult>
export function validateGitDiffResult(value: unknown, ctx: CorrelationContext): Outcome<GitDiffResult>
export function validateGitLogResult(value: unknown, ctx: CorrelationContext): Outcome<GitLogResult>
export function validateGitBranchesResult(value: unknown, ctx: CorrelationContext): Outcome<GitBranchesResult>
export function validateGitExportPreviewResult(value: unknown, ctx: CorrelationContext): Outcome<GitExportPreviewResult>
export function validateGitImportPreviewResult(value: unknown, ctx: CorrelationContext): Outcome<GitImportPreviewResult>
export function validateGitExportApplyInput(value: unknown, ctx: CorrelationContext): Outcome<GitExportApplyInput>
export function validateGitImportApplyInput(value: unknown, ctx: CorrelationContext): Outcome<GitImportApplyInput>
export function validateApproveStagedDeletionInput(value: unknown, ctx: CorrelationContext): Outcome<ApproveStagedDeletionInput>
export function validateStagedDeletionReceipt(value: unknown, ctx: CorrelationContext): Outcome<StagedDeletionReceipt>
export function validateGitReviewCandidate(value: unknown, ctx: CorrelationContext): Outcome<GitReviewCandidate>
export function validateGitReviewCandidateKind(value: unknown, ctx: CorrelationContext): Outcome<GitReviewCandidateKind>
export function validateGitChangedEvent(value: unknown, ctx: CorrelationContext): Outcome<GitChangedEvent>
```

Additional port request/response types are declared in `ports.ts`; every operation takes `CorrelationContext` or explicit correlation parameters and returns `Outcome<T>` or `Promise<Outcome<T>>`. The port operation sets are exactly those in canonical `contracts.json` `providerPorts`; a mismatch is a contract defect, not a local extension. D-12 `ParserPort` is owned by `code-graph` and consumed by separate language adapter modules; it is not invented as a new shared-contracts provider port here.

## 2. State and invariants

- Library is stateless; `ClockPort`/`IdPort` are injected dependencies.
- Canonical name sets are frozen at module evaluation; unknown name use is a `SchemaMismatch` bootstrap refusal.
- Validation order (aligned to L3 guide): (1) principal/authority/AI tier, (2) plain-object/closed-key shape, (3) field types, (4) limits, (5) Unicode/encoding/path syntax, (6) JSON forbidden keys/duplicates and graph/wire semantics, (7) pattern/enum/semantic state, (8) return normalized value.
- **D-09 AI tiers:** `AI_TIER_ORDER` is `['none','non-generative','non-code','full']`. `validateAiTier` rejects non-string with `InvalidArgument` and unknown string with `ValueOutOfRange`; `requireAiTier(configured, required, ctx)` returns `ok(true)` when `required` is null/undefined or `rank(configured) >= rank(required)`, otherwise `AiTierDenied` (`subject` = tool name, `field` = `minAiTier`, detail redacted). No tier bypasses citations, gates, previews, or graph authority; no background automatic writes.
- **D-17/D-18/D-21/D-22 transport and capability:** `TransportContext` (`principal`, `authorship`, `origin`, `roles`, `kind`, `transport`, `sessionId?`, `correlationId`, `requestId?`, `actor?`) is supplied by the trusted gate and kept separate from business `args`. Closed business-args schemas reject `principal`, `correlationId`, `requestId`, `actor`, `origin`, `actingAgent`, `authority`, `action` as `UnknownField`. D-21 Option A: the foundation mints opaque `InvocationHandle` per tool/action call from authenticated transport/session/principal/roles/kind/correlation; `ToolInvocation.invocation` and `PrincipalResolver.resolve` consume it; modules pass `ServiceRequestOptions { invocation }` on service requests; the host mints short-lived signed `CapabilityClaims` (`v:1`, `aud`, `scope`, `sub`, `module`, `roles`, `kind`, `transport`, `sessionId?`, `iat`, `exp`, `jti`, `kid`; `exp <= iat + 300 s`) and injects auth/module/correlation headers. Bridge verifies signature/`kid`, `aud`/`scope`, module allowlist, route roles/transport, time predicates `0<exp-iat<=300000`, `exp>now` strict, `iat<=now+30000`, expiry, `jti` replay, and revocation, then derives `Authorship` only via `mapAuthorship`. D-22 Option A: authenticated host→bridge control channel carries `BridgeControlMessage` key publish/rotation overlap/retire and principal/session/module/`jti` revocation; deactivation/logout revokes immediately; key retirement overlap is enforced; invalid/unavailable control state fails closed. Missing/forged/expired/replayed/revoked capability -> `Unauthenticated` with zero engine call/mutation; missing/forged handle -> `NotAuthorized`/`SessionRequired`; bridge body/args `caller`, `actor`, `authorship` overrides -> `UnknownField`. Internal port request types carry explicit `correlationId` parameters.  `InvocationHandle` is delivered as an additive second handler argument `handler(args, invocation)` (not mutable `ctx`) with per-call registration/consumption at settle; listener/delivery or client-half `ctx.call` without an active window-session handle is refused. Policy snapshot is per-service and panel/IPC-approved; module manifests declare the closed request member `capability: {audience, scope, keyIdRef}` (supervisor request carries only those three fields; extra capability/manifest policy fields refused) and `keyIdRef` is a stable key-ring id; control channel uses OS-private spawned pipes with separate log pipes and bidirectional `controlHello`/`controlAuth` mutual authentication (external service: mutually authenticated loopback socket). Foundation real refusals map `service-config-malformed`/`service-lifecycle-malformed` -> `SchemaMismatch` and `approval-required`/`service-approval-required` -> `ApprovalRequired`.
- `validateProjectPath` accepts only relative POSIX paths with non-empty segments and no `.`/`..`/backslash/NUL/control/trailing-space; realpath containment is **not** claimed here (owned by `code-graph`).
- `canonicalJsonStringify` sorts object keys recursively, rejects arrays with holes, non-finite numbers, `undefined`/function/symbol values, and objects with non-plain prototypes; output has no whitespace. Arrays preserve order.
- `parseStructuredValue` uses a duplicate-key-detecting JSON parser, then walks values and rejects `__proto__`, `constructor`, `prototype` keys and nesting depth over `MAX_BLOCK_DEPTH`; failure returns `InvalidArgument` with JSON pointer in `field` and no raw value.
- `emitRefusal` chooses canonical `logLevel`; `detail` is redacted and truncated, `subject`/`field` bounded; required fields always present. It never throws; if sink throws, the call is contained (logged nowhere, no crash) — tests assert sink failure is contained.
- Redaction drops forbidden keys recursively, masks bearer/token/cookie/password-like substrings, and masks host-path shapes (POSIX/Windows absolute paths, home/temp roots, drive paths) to `<redacted-path>`. Boundaries must pass structured detail strings from a small canonical vocabulary (or ids/hashes) rather than raw exception messages; filesystem/provider exceptions are mapped centrally before logging (`InternalError`/named refusal with generic detail). A sink/client never receives a raw host path or stack. D-17 capability/authorization headers are always dropped/redacted.
- **D-04 graph/wire:** source-file graphs use one Gnosis document per file plus project manifest and derived auxiliary documents (`project-manifest`, `source-file`, `test-run` document types). Base wire nodes have `GnosisBaseNodeKind` (`Content`/`Fact`/`Reference`/`Community`); `OntologyNodeType` (`Block`/`Line`/`Declaration`/`Invocation`) is capital-first and assigned only via ontology instances in declare order (`POST /ontology/types` -> `/ontology/properties` -> `/ontology/constraints` -> `/ontology/instances`), never written into `Node.kind` or `Edge.kind`. Node IDs are stable local identities per canonical grammar. Unresolved/external invocations retain `resolution: 'unresolved' | 'external'` with `target: null` and never a fake `Link`; unresolved validation returns `UnresolvedReference`.
- **D-07 export:** `CompiledExport` is `{ text, sha256, lineCount, revision }`; interim `CodeGraphPort.compileExport` compiles deterministically in Emerald. future Gnosis wiki-specific compile spec (not accepted) adoption through canonical `CodeExportPort.compileExport` keeps the same shape and the Emerald compiler as verifier/oracle, with no second authority. Invalid graph export -> `ExportFailed`; save-receipt digest mismatch -> `ExportMismatch`.
- **D-10 test runner:** `TestRunnerPort` serves the distinct `emerald-tests` foundation module Option A (constrained OS-sandboxed child-process runner, Node/V8 precise coverage + sampling + reporter hook, deterministic Gnosis snapshot, validated derived `test-run`); no source rewriting. Trace validation maps to `CoverageDataInvalid`. Language-specific test instrumentation adapters are separate modules using the same port/trace contract.
- **D-12 language adapters:** `parseFile` first accepts TypeScript/JavaScript; unregistered language returns `UnsupportedLanguage`. Alternate language adapters are separate foundation modules registering through `ParserPort`; `code-graph` core has no per-language branches.
- **D-19 review staging and unified shapes:** `ChangeOrigin = 'llm' | 'mcp' | 'human'` is validated with `validateChangeOrigin` (non-string -> `InvalidArgument`, unknown value -> `ValueOutOfRange`) and is trusted context only. `PendingReview.origin`/`ReviewFilter.origin`/`ReviewStageRequest.origin` use this unified union including `human`; `ReviewPolicy.appliesToOrigins` stays `llm`/`mcp`, and `human` stages only on explicit trusted owner routing, except D-31 canonical `reviewPolicy.explicitHumanStaging` tools (`emerald.git.import_apply`) which always stage regardless of `reviewRequired`/origin. `shouldStageForReview(policy, origin, tool)` returns `ok(true)` when policy is enabled, `origin` is in canonical `appliesToOrigins` (`llm`/`mcp`) and `tool` is in canonical `gatedTools`, or when `tool` is a canonical explicit-human-staging tool; read-only/preview/test tools and `human` direct edits return `ok(false)` (except explicit-staging tools). Unified `ReviewTarget` (`documentId`, `path?`, `baseRevision`, `graphHash`, `candidateGraphHash`, `highlightRanges: ReviewHighlightRange[]`, `priorState: 'existing' | 'absent'`), `ReviewHighlight` (`documentId`, `path?`, `ranges: ReviewHighlightRange[]`; `buildReviewHighlights(targets)` derives it), and `ReviewStageResult` (`status:'review-required'`, `reviewId`, `highlights`, `targets`) replace diverging per-component target/highlight shapes. `PendingReview` validation enforces `reviewId` pattern, `projectId`, `origin`, `actingAgent`, non-empty `target`, bounded `candidateChange` or `null` stale tombstone (`MAX_GRAPH_PAYLOAD_BYTES` while pending), `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, and canonical `status`. Queue count is capped by `MAX_PENDING_REVIEWS` (full -> `OversizeInput`); `reviewId` comes from `IdPort.mint('review')`/`IdSequence.review` (deterministic in tests) and is never authority. Expiry or approval conflict transitions `pending -> stale`, clears `candidateChange` to `null`, retains a bounded metadata tombstone until pruning/withdraw, the default pending filter excludes stale, and late actions refuse `ConflictError` with zero authority mutation. Staging creates no authority (`createSourceDocument`/`createFact`/`commitFile`/`commitBatch` are not called); `priorState: 'absent'` Approve uses the project-locked atomic create+commit+manifest path only at Approve; Reject/Revise delete nothing in authority.
- **D-20 review action authority:** `requireReviewActionAuthority(caller, action, actingAgentPrincipalId?, selfApproval?)` enforces an authenticated window admin (Emerald Operator authority) human session (`transport === 'window'`, `roles` includes `admin` (operator is Emerald authority label, not signed role), `kind === 'human'`, `origin === 'human'`, live `sessionId`; missing session -> `SessionRequired`, other transport/roles/kind/origin -> `NotAuthorized`) and denies self-approval when `caller.principal === actingAgentPrincipalId` (`NotAuthorized`), except the narrow D-31 allowance where `selfApproval` satisfies `evaluateHumanSelfApproval` (human window admin approving own staged Git import from canonical explicit-staging tool and Git candidate kind with `approve` action; agent/LLM/MCP and non-Git self-approval remain denied). It covers `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, and `emerald.review.bulk`; business args carrying `origin`, `actingAgent`, `authority`, or `action` are `UnknownField`. Review action args are closed: individual tools take `reviewId` + optional `comment`; bulk takes `bulkAction` + `filter` + `reviewIdSnapshot` + `expectedCount` + optional `comment`. `ReviewFilter` is closed and AND-combined (canonical fields only incl `origin: ChangeOrigin`; `subdirectory` via `validateProjectPath` -> `PathInvalid`; `timeRange` ISO with `from <= to`; `metadataSearch` <= `MAX_SEARCH_QUERY_CHARS` over canonical `metadataSearchAllowList` only, never source text); canonical layout provides filter/chip nodes (`targetDocument`, `timeRange`, `chips`). `ReviewBulkSnapshot` requires valid unique reviewIds, `expectedCount === reviewIdSnapshot.length`, non-empty dispatch, and length <= `MAX_PENDING_REVIEWS`; processing order is `projectId asc, reviewId asc` within project-grouped atomic batches; changed matching set is `ConflictError` with zero mutation; hidden items are never acted on; zero matches disables bulk buttons.
- **D-23 event-bus staging:** `validateReviewStageRequest` validates closed `ReviewStageRequest` payloads for `emerald.review.stageRequest` (`projectId`, `origin`, `actingAgent`, non-empty `target[]`, bounded `candidateChange`, `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, `correlationId`, optional `requestId`; no `reviewId`/`status`/`approver` keys). `validateReviewStageReply` validates closed `ReviewStageReply` payloads for `emerald.review.stageReply`: success (`ok:true`, `status:'review-required'`, valid `reviewId`, `expiresAt`, `highlights`, `targets`, matching `correlationId`/`requestId`) or refusal (`ok:false`, `status:'refused'`, canonical `Refusal`, matching correlation); `validateReviewStageResult` validates the gated-tool result shape. `editor-ui` is the sole review owner and emits `emerald.review.staged`; staging modules send the request over the foundation event bus only. No `ReviewStorePort`/`ReviewStagingBoundary`/review provider port or sibling import exists; malformed/uncorrelated stage events refuse without staging/authority mutation.
- **D-24 sole approver:** `editor-ui` review action handler is the sole staged-review approver and invokes `CodeStorePort.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch; `refactor-cascade` registers no committer, consumes its preview token at staging, and never commits approved reviews. Review-approval conflict/stale returns canonical `ConflictError` and marks the review `stale` tombstone (candidate cleared, metadata retained, no overwrite); direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
- **D-31 Git profiles/catalog and GitPort:** `GitProfileSummary`/`GitProfileRecord` are closed operator-approved records bounded by `MAX_GIT_PROFILES`; `worktreeRootRef` and optional `gitDirRef` are opaque bounded refs (`validateGitOpaqueRef`; no path separators/host paths) and the absolute root is never accepted from args/renderer or returned/logged/rendered; remote/credential fields are refused `UnknownField`. `GitProfileCatalog` is an injected trusted operator-snapshot seam (human-window-admin settings/IPC only), not a canonical provider port; `GitProfileCatalog.get` resolves absent/unknown/unapproved profiles to canonical `GitProfileNotFound` (`info`) with zero Git/Store/Graph call. `GitPort` declares exactly canonical operations `status(input: GitStatusInput): Promise<Outcome<GitStatusResult>>`, `diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>>`, `log(input: GitLogInput): Promise<Outcome<GitLogResult>>`, `branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>>`, `stage(input: GitStageInput): Promise<Outcome<GitStageResult>>`, `unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>>`, `commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>>`, `checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>>`, `listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>>`, `readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>>`, `writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>>`; all request/result types are closed, validated, bounded by canonical Git limits, no-throw, and local-only. Paths use `validateGitWorktreePath` (project-relative plus `.git` segment refusal -> `PathInvalid`); host-path/option/ref/remote/credential/command/env/shell/cwd keys are refused; readOnly profile mutation -> `ReadOnlyProject`; dirty/conflicted checkout/branch switch/export -> `GitWorktreeDirty` (`warn`); unsupported network/remote/submodule operations -> `OperationUnsupported`; bounded diff/log/status/branches/list/read/write shapes never expose raw stderr/argv/env/host paths/credentials/source/diff/commit bodies to logs/errors/events (bounded structured diff tool output is returned only to the authorized caller and never logged).
- **D-31 Git sync and review candidates:** export/import preview/apply request/result shapes are closed (`GitExportPreviewInput`/`Result`, `GitImportPreviewInput`/`Result`, `GitExportApplyInput`/`Result`, `GitImportApplyInput`/`Result`); preview tokens are single-use opaque non-authority references bounded and expiring within `MAX_GIT_PREVIEW_AGE_MS` with active previews capped by `MAX_ACTIVE_GIT_PREVIEWS`; export/import apply revalidate Gnosis revisions/graph hashes/export hashes and worktree expected hashes/absence, returning `ConflictError` with zero worktree/Gnosis mutation on drift. Import classification is closed (`add`/`modify`/`delete`/`unchanged`/`unsupported`/`binary`/`oversize`/`parse-failed`/`conflict`); `emerald.git.import_apply` always stages homogeneous review items over D-23 with closed candidate kinds `git-import-modify` (one modify batch item with `files[]`), `git-import-add` (one item per new file carrying bounded title/tags/manifestBaseRevision), `git-import-delete` (one item per deleted file), bounded `MAX_GIT_SYNC_FILES`, multi-item `GitImportStageResult`, and zero Gnosis mutation before approval; mixed change kinds are not one global atomic batch. `ReviewTarget` optional `changeKind` (`modify`/`add`/`delete`) and delete-only required `manifestBaseRevision` extend validation without changing legacy targets (absent `changeKind` validates identically to D-19); delete targets require `priorState:'existing'`, `path`, and `manifestBaseRevision`; `validateReviewTargetsForGitCandidate` enforces target/candidate homogeneity.
- **D-31 reviewed committed-source deletion:** `ApproveStagedDeletionInput` requires `reviewId`, `correlationId`, `projectId`, `documentId`, `path`, `manifestBaseRevision`, `expectedRevision`, `expectedGraphHash`; `StagedDeletionReceipt` carries `projectId`, `documentId`, `path`, `manifestDocumentId`, `manifestRevision`, `status: 'deleted' | 'reconciled'`, and `deleted: true`. `CodeStorePort.approveStagedDeletion` is called solely by the `editor-ui` human-window-admin review handler, project-locks and revalidates manifest base revision, document revision/graph hash, and path binding, atomically removes the manifest entry and deletes the committed document, reconciles lost replies (`reconciled` idempotent, zero duplicate deletion), and returns `ConflictError` with zero mutation on stale/conflict; `deleteSourceDocument` remains optional orphan compensation for an uncommitted failed-import orphan and is never reused for committed source deletion.
- **D-31 explicit human-origin staging and human self-approval:** constants `EXPLICIT_HUMAN_STAGING_TOOLS` and `ALLOW_SAME_HUMAN_APPROVAL` mirror canonical `reviewPolicy.explicitHumanStaging`; `isExplicitHumanStagingTool`/`evaluateHumanSelfApproval` validate alignment. `shouldStageForReview` returns `ok(true)` for canonical explicit-staging tools (`emerald.git.import_apply`) for every origin and regardless of `reviewRequired`/`enabled`; other tools preserve existing gating (`llm`/`mcp` gated + enabled; human direct false; read-only/preview/non-gated false). `requireReviewActionAuthority` keeps D-20 window-admin human live-session checks unchanged and denies self-approval `NotAuthorized` unless `selfApproval` satisfies `evaluateHumanSelfApproval`: human origin, `approve` action, canonical explicit-staging tool, Git import candidate kind, human acting agent, and `ALLOW_SAME_HUMAN_APPROVAL === true`; agent/LLM/MCP self-approval and non-Git human self-approval remain denied. Existing unfenced review behavior and D-30 `AgentFenceReviewBinding`/`fenceScope` validation are unchanged; no Git-specific fence scope or new review port is added.
- **D-31 reserved Git arg keys and canonical drift:** `GIT_RESERVED_ARG_KEYS` mirrors the canonical closed list `contracts.gitManagement.reservedArgKeys` (root/worktree/repo paths, gitDir, remote/url/credential/credentialHelper/sshKey/hooks/config/filter/fsmonitor/command/executable/env/shell/cwd, profile/approval/source/diff/stderr/stdout); business args/closed Git requests carrying any key refuse `UnknownField` with JSON pointer and no echoed value. Canonical `agentFence.reservedArgKeys` remains fail-closed; Git stage/unstage business arg is `worktreePaths` (internal GitPort DTO `paths` is not a tool business arg), so no reserved-key exception is required. Canonical `GitProfileNotFound`/`GitWorktreeDirty`, Git limits, `emerald.git.changed`, faults `git.process`/`git.profile`/`git.conflict`/`git.fs`, vectors `AV-22`/`AV-23`/`AV-24`, and batteries `ATK-E2E-14`/`ATK-E2E-15` are single-sourced; no invented refusal, limit, tool, event, review-port, or profile-port name is introduced.
- **D-19 comment boundary:** `validateReviewComment` accepts absent/empty as `undefined`; non-empty string must be <= `MAX_REVIEW_COMMENT_CHARS` (`OversizeInput`); non-string/oversize/control-only misuse is `InvalidArgument`/`OversizeInput`. `redactReviewCommentForLog(comment)` masks secrets/tokens/cookies/capabilities/source-body/host-path shapes and bounds to `MAX_LOG_DETAIL_CHARS`; it is the only source for the `ReviewComment` event/log copy. `buildReviewAgentFeedback` returns `null` for Approve/Reject without comment, returns `retryRequested: true` for Revise (comment optional), and otherwise returns the intact comment within `MAX_REVIEW_COMMENT_CHARS`; it never uses the redacted log copy. Canonical lifecycle event names are `emerald.review.staged`, `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment`; canonical stage transport event names are `emerald.review.stageRequest` and `emerald.review.stageReply`; unknown event/action/policy/stage-event name is `SchemaMismatch`.
- **D-30 agent work fence closed schema and validation:** `validateAgentFencePolicySnapshot`, `validateAgentFencePolicy`, `validateAgentFenceRequestEnvelope`, `validateAgentFenceIdentity`, `validateAgentFenceContext`, and `validateAgentFenceReviewBinding` validate closed `emerald-agent-fence/1` objects with canonical JSON, `validateProjectPath`, and canonical limits: `policies` <= `MAX_FENCE_POLICIES`; file+derived rules per policy/envelope <= `MAX_FENCE_RULES`; line ranges/sections/declaration selectors per file rule <= `MAX_FENCE_RANGES`; path lists per rule bounded by `MAX_FENCE_RULES`; envelope canonical-JSON UTF-8 bytes and supplied `rawRequestBytes` <= `MAX_FENCE_REQUEST_BYTES`; line ranges 1-based inclusive with `1 <= startLine <= endLine <= MAX_SOURCE_FILE_LINES`; anchors `nodeId` canonical line-node id `^l:[1-9][0-9]{0,8}$` and `textSha256` `^[a-f0-9]{64}$` with distinct start/end; `policyId` bounded opaque id with unique `policyId`; `policyVersion` positive integer; `scopeKind:'blanket'` requires empty `match`, `scopeKind:'principal'` requires non-empty unique `principalIds` and optional non-empty selectors; no role selector exists (agent foundation roles empty); read/write rules require exactly the fields of their `kind` and non-empty lists for `line-ranges`/`declaration-signature`/`section-between-line-anchors`; derived rule optional fields are restricted by `kind` (`factKeyPrefix` for `fact`, canonical `documentType` for `derived-document`, non-empty unique `profileIds` for `test-run`). Non-plain/wrong type -> `InvalidArgument`, missing -> `MissingField`, extra key -> `UnknownField`, bad enum/range -> `ValueOutOfRange`, over limit -> `OversizeInput`, hostile path -> `PathInvalid`, unsupported schema/version -> `SchemaMismatch`. Snapshot validation recomputes digest and verifies `approvedBy`/`approvedAt`; mismatch/missing approval metadata -> `ApprovalRequired` (fail closed). Returned objects are normalized frozen copies; input is never mutated; no helper throws.
- **D-30 digests:** `computeAgentFenceSnapshotDigest` returns `sha256_hex(UTF8(canonicalJsonString({schema,requireFenceForAgents,policies})))` with policies sorted deterministically by `scopeKind` then `policyId`; `policyDigest`, `approvedBy`, and `approvedAt` are excluded so approval metadata changes do not alter it while policy/flag/schema changes do. `computeAgentFenceRequestDigest` returns `sha256_hex(UTF8(canonicalJsonString({schema,files,derived})))` over closed envelope constraints only, excluding `requestId`; both return 64 lowercase hex, reject malformed input with canonical input/contract refusals, and never log input bodies.
- **D-30 policy matching/intersection/narrowing:** `matchesAgentFencePolicy` matches human -> false (humans unfenced), blanket policy with empty `match` -> true for agents, principal policies requiring `principalIds` membership and every present `modules`/`tools`/`origins`/`transports` selector to include the trusted identity value. `resolveAgentFenceContext` validates snapshot (if present) and envelope (if present), resolves applicable layers (all matching blanket and principal policies), and: human -> inactive context; absent snapshot + `requireFenceForAgents=false` + no envelope -> inactive default; `requireFenceForAgents=true` with no applicable operator policy -> `AgentFenceDenied`; agent with no trusted distinct principal/identity while fencing enabled (or non-empty agent roles) -> fail closed; request envelope while an applicable policy has `requestsAllowed` absent/false -> `AgentFenceDenied`; otherwise `validateAgentFenceEnvelopeNarrowing` requires every envelope file rule to be fully contained in every applicable policy layer's granted project/path/prefix and read/write/derived/test-run scope using `intersect*`/`is*Subset` helpers (any ungranted/widened scope -> `AgentFenceDenied`), then produces a frozen `AgentFenceContext` with primary `policyId`/`policyVersion` (principal policy if one matches, else deterministic sorted first), snapshot `policyDigest`, `principalId`, `requestScoped`/`requestDigest`, applicable `policies[]`, and frozen `envelope?`; request-only active fence allowed with strict false. `evaluateAgentFenceFileScope` intersects matching rules across every applied layer (including envelope) with default-deny for no rule, wrong project, or excluded path; inactive context returns `{active:false}`. `evaluateAgentFenceDerivedScope`/`evaluateAgentFenceDerivedScope` enforce explicit derived allow across all layers (fact prefix, derived-document type, test-run profile), and test-run additionally requires `whole` read scope for every closure file; inactive returns `{active:false,allowed:true}`. `AGENT_FENCE_RESERVED_ARG_KEYS` are rejected as `UnknownField` by closed business args.
- **D-30 path/range/section/signature predicates:** `isAgentFenceProjectPathWithin(path, prefix)` is segment-safe (`path === prefix || path.startsWith(prefix + '/')`), never prefix-of-segment or glob/wildcard; `agentFenceFileRuleMatches` checks `projectId`, exact `paths`, segment-safe `pathPrefixes`, then applies `excludePaths` (exact or descendant on segment boundary); malformed target path -> `PathInvalid`. `intersectAgentFenceReadRules`/`isAgentFenceReadScopeSubset` implement `whole ⊇ line-ranges/declaration-signature ⊇ deny` lattice: `declaration-signature`∩`declaration-signature` keeps selectors satisfying both (ambiguous/empty -> deny); `line-ranges`∩`line-ranges` intersects 1-based inclusive ranges (empty -> deny); `declaration-signature`∩`line-ranges` uses supplied trusted `declarationSpan` resolver to test span containment, otherwise `deny`; `isAgentFenceLineAllowed` returns false for `declaration-signature` (projection helper owns signature span); `agentFenceDeclarationMatches` requires at least one selector field and matches all present fields. `isAgentFenceSectionEqual` compares both anchors; `isAgentFenceSectionWithin` returns true for equal anchors, else requires an `AgentFenceAnchorResolver` that resolves both inner and outer anchors with `status:'resolved'` and strict `outer.start.order < inner.start.order && inner.end.order < outer.end.order` (resolver verifies `textSha256`; missing/ambiguous/mismatch/stale/absent resolver -> false fail-closed, no numeric line fallback); `intersectAgentFenceWriteRules`/`isAgentFenceWriteScopeSubset` apply `whole ⊇ section-between-line-anchors ⊇ deny` and keep only sections within every granted layer; section fences never authorize creating/importing files (requires explicit `write.kind:'whole'`). In owning handlers, missing/ambiguous/deleted/reordered/wrong-kind anchors map to `AgentFenceDenied`; stale anchor `textSha256`/base revision/hash map to existing `ConflictError`; both with zero mutation and no numeric fallback.
- **D-30 review binding and lock:** `toAgentFenceReviewBinding(context)` emits only `{active, policyId?, policyVersion?, policyDigest?, principalId?, requestScoped, requestDigest?}`; inactive context -> `{active:false, requestScoped:false}` with other fields absent; active operator-policy context includes all three policy fields; active request-scoped includes `requestDigest`; never includes file rules, paths, source, envelope body, approval metadata, or tokens. `validateAgentFenceReviewBinding` enforces closed fields/consistency (active false forbids other fields; active true requires `principalId`; policy fields present together or absent for request-only; `requestDigest` present iff `requestScoped`; digests 64 hex; version positive integer). `validatePendingReview`/`validateReviewStageRequest` validate optional `fence`; when `opts.requireFence` true absence -> `MissingField`; when `opts.expectedFence` supplied any mismatch -> `InvalidArgument`; unfenced/human calls without `fence` retain existing D-19/D-20/D-23/D-24 behavior. `requireAgentFenceReviewCurrent(binding, current, ctx)` returns `ok(true)` only when binding equals `toAgentFenceReviewBinding(current)` (active/principal/policy/request/digests unchanged); narrowing, revocation, or digest change -> `ConflictError` (editor-ui marks review `stale`, zero authority mutation). Human window-admin D-20 review actions remain unfenced and unchanged and can commit only within staged/current fence, never widen it.
- **D-30 gate/context/resolver seam:** `ToolInvocation.requestFence?` is the only trusted wrapper/internal-adapter envelope slot (never business args); `PrincipalResolver.resolveFence?(input)` is an optional seam whose concrete implementation is owned by `mcp-contract` and delegates trusted identity extraction + `resolveAgentFenceContext`; `ToolGate.fence` and `ToolContext.fence` are required frozen `AgentFenceContext` values with inactive default (`{active:false,strict:false,requestScoped:false,policies:[]}`) when no policy applies. Pre-handler fence refusal makes zero handler/provider/store calls; no new provider port or foundation claim-schema change is introduced (D-05 unchanged).

## 3. Validation order and refusal mapping

| Step | Check | Refusal |
|---|---|---|
| 1 | authority/AI tier: unauthenticated context/capability (signature/`kid`/`aud`/`scope`/module/roles/transport/time-predicate/expiry/`jti`/revocation), below `minAiTier`, disallowed role/group/handle, transport/override key in business args | `Unauthenticated` / `AiTierDenied` / `NotAuthorized` / `SessionRequired` / `ToolGroupDisabled` / `UnknownField` |
| 2 | not plain object / missing required / extra key | `InvalidArgument` / `MissingField` / `UnknownField` |
| 3 | wrong type / invalid enum | `InvalidArgument` / `ValueOutOfRange` |
| 4 | size/count/depth/range exceeded | `OversizeInput` / `ValueOutOfRange` |
| 5 | invalid id/path/unicode | `InvalidArgument` / `PathInvalid` |
| 6 | invalid structured JSON / forbidden keys / ontology token in `kind` / unresolved reference | `InvalidArgument` / `ValueOutOfRange` / `GraphInvalid` / `UnresolvedReference` |
| 7 | semantic pattern / language / document type | `InvalidArgument` / `UnsupportedLanguage` / `ValueOutOfRange` |
| 8 | export post-condition | `ExportFailed` / `ExportMismatch` |
| 9 | review action authority (D-20): missing/invalid window session, wrong transport/roles/kind/origin, self-approval; forbidden review args keys | `SessionRequired` / `NotAuthorized` / `UnknownField` |
| 10 | review id/comment/filter/snapshot/expiry bounds and shapes; `pending -> stale` tombstone late action, changed snapshot, or approval stale/conflict after validation in handler | `InvalidArgument` / `MissingField` / `ValueOutOfRange` / `OversizeInput` / `PathInvalid` / `ConflictError` |
| 11 | D-23 stage request/reply closed shape, bounds, correlation match, canonical event names; D-24 sole approver/`approveStagedBatch` precondition stale/conflict | `InvalidArgument` / `MissingField` / `UnknownField` / `ValueOutOfRange` / `OversizeInput` / `SchemaMismatch` / `ConflictError` (direct refactor apply maps stale to `CascadePlanStale`) |
| 12 | D-30 fence identity/args/closed policy shape: reserved fence keys in business args; non-plain/missing/extra/wrong type/enum/path; unsupported `emerald-agent-fence/1` schema/version; blanket/principal match semantics; duplicate policyId | `UnknownField` / `InvalidArgument` / `MissingField` / `ValueOutOfRange` / `PathInvalid` / `SchemaMismatch` |
| 13 | D-30 fence bounds/digest/approval: policies > `MAX_FENCE_POLICIES`, rules > `MAX_FENCE_RULES`, ranges/sections/declarations > `MAX_FENCE_RANGES`, envelope bytes > `MAX_FENCE_REQUEST_BYTES`, line range outside `MAX_SOURCE_FILE_LINES`; snapshot digest mismatch/missing approval metadata | `OversizeInput` / `ValueOutOfRange` / `ApprovalRequired` |
| 14 | D-30 fence resolution/intersection/review: human unfenced; absent policy non-strict inactive; strict no matching policy; malformed/digest-mismatched policy fail closed; missing trusted agent identity/non-empty agent roles; envelope disallowed/widening; default-deny/no-rule/excluded path; missing/ambiguous/deleted/reordered section anchors -> AgentFenceDenied; stale anchor/base -> ConflictError; forged/mismatched stage/pending binding (MissingField/InvalidArgument); approval narrowing/revocation/digest change | `AgentFenceDenied` / `SchemaMismatch` / `ApprovalRequired` / `InvalidArgument` / `MissingField` / `ConflictError` (zero mutation, zero handler/provider/store calls) |
| 15 | D-31 Git authority/fence/profile: active-fence Git tool default-deny at mcp-contract gate; unknown/absent/unapproved profile; reserved Git arg keys/host-path keys in business args | `AgentFenceDenied` / `GitProfileNotFound` / `UnknownField` (zero Git/Store/Graph call) |
| 16 | D-31 Git closed shape/paths/bounds/semantics: non-plain/missing/extra/wrong type; path-like root refs/unsafe branches/commits; `.git`/absolute/traversal paths; over canonical Git limits; readOnly mutation; dirty/conflicted checkout/export; remote/network/submodule operation; preview token expiry/replay/drift; malformed Git review candidate/target/deletion extension or multi-item stage result | `InvalidArgument` / `MissingField` / `UnknownField` / `ValueOutOfRange` / `OversizeInput` / `PathInvalid` / `ReadOnlyProject` / `GitWorktreeDirty` / `OperationUnsupported` / `ConflictError` (zero worktree/Gnosis mutation) |
| 17 | D-31 human staging/self-approval/deletion: non-canonical explicit-staging tool or non-human/agent/LLM/MCP self-approval; missing live window session; stale/conflict `approveStagedDeletion` manifest/document/path/hash | `NotAuthorized` / `SessionRequired` / `ConflictError` (zero manifest/document mutation; editor-ui sole caller; `deleteSourceDocument` orphan path distinct) |

Refusals at any step return before any caller mutation; this library performs no mutation at all. Review staging runs only after step 1 (including AI tier) succeeds, is sent as a correlated `emerald.review.stageRequest` over the event bus, and never mutates authority; review action state changes occur only after D-20 authority and shape/limit validation succeed. Review filters and bulk snapshots are validated with the same closed-object/limit rules before any handler applies them; bulk processing order is deterministic `projectId asc, reviewId asc`. D-24 approval only commits through `editor-ui` handler -> `CodeStorePort.approveStagedBatch`; D-31 reviewed deletion only commits through the same `editor-ui` human-window-admin handler -> `CodeStorePort.approveStagedDeletion`; no `refactor-cascade` committer exists. D-30 fence resolution/validation (steps 12–14) runs after trusted identity/authority and before any handler dispatch; validation failure or `AgentFenceDenied` makes zero handler/provider/store calls and zero mutation, and fenced review staging/approval locks the binding per the D-30 rules above.

### Git validation order (D-31)

1. **Gate/fence/profile authority:** `mcp-contract` checks tool group/role and active agent fences before any Git/Store/CodeGraph call (`AgentFenceDenied` default-deny for all Git tools under an active fence; human window UI unfenced; no Git-specific fence scope defined). `GitProfileCatalog` resolution: absent/unknown/unapproved -> `GitProfileNotFound` (`info`) zero call; readOnly profile mutation -> `ReadOnlyProject`.
2. **Closed shape/reserved keys:** closed business args/port requests only; any `GIT_RESERVED_ARG_KEYS` key (root/worktree/repo paths, gitDir, remote/url/credential/credentialHelper/sshKey/hooks/config/command/executable/env/shell/cwd) or host-path key -> `UnknownField` with JSON pointer and no echoed value; missing -> `MissingField`; non-plain/wrong type/extra key -> `InvalidArgument`/`UnknownField`.
3. **Opaque refs/ids/paths:** `validateGitProfileId`/`validateGitOpaqueRef` reject host-path-shaped/oversized values (no path separators; absolute root never accepted/returned/logged); `validateGitBranchName`/`validateGitCommitSha` enforce safe local grammars (no leading option-like `-`, no `..`, no control/whitespace/path escape); `validateGitWorktreePath` = `validateProjectPath` plus `.git` segment refusal -> `PathInvalid`.
4. **Bounds:** canonical Git limits only (`MAX_GIT_PROFILES`, `MAX_GIT_PROCESS_TIMEOUT_MS`, `MAX_GIT_OUTPUT_BYTES`, `MAX_GIT_STDERR_BYTES`, `MAX_GIT_DIFF_FILES`, `MAX_GIT_DIFF_LINES`, `MAX_GIT_LOG_ENTRIES`, `MAX_GIT_FILES`, `MAX_GIT_BRANCHES`, `MAX_GIT_PATHS_PER_OP`, `MAX_GIT_SYNC_FILES`, `MAX_GIT_PREVIEW_AGE_MS`, `MAX_ACTIVE_GIT_PREVIEWS`, `MAX_GIT_COMMIT_MESSAGE_CHARS`); over -> `OversizeInput` with exact limit key; enum/range/expiry -> `ValueOutOfRange`.
5. **Semantics/state:** local-only unsupported operations -> `OperationUnsupported`; dirty/conflicted/untracked checkout/branch switch/export -> `GitWorktreeDirty` (`warn`); preview/apply drift/hash/absence/revision/graph-hash mismatch/expired token -> `ConflictError` zero writes/Gnosis mutation; duplicate/inconsistent plan/candidate/target -> `InvalidArgument`/`ValueOutOfRange`; stage reply refusals propagate canonical `Refusal`.
6. **Review/deletion extensions:** legacy `ReviewTarget` without `changeKind` validates exactly as D-19; `changeKind` optional closed `modify`/`add`/`delete` with compatible `priorState`; `delete` requires `path` and delete-only `manifestBaseRevision`; `GitReviewCandidate` closes candidate kinds `git-import-modify`/`git-import-add`/`git-import-delete`; `validateGitReviewStageRequest` + `validateReviewTargetsForGitCandidate` enforce homogeneous target/candidate pairing; `validateGitImportStageResult` enforces multi-item bounded shape; `validateApproveStagedDeletionInput`/`validateStagedDeletionReceipt` validate reviewed deletion input/receipt; stale/conflict -> `ConflictError` zero mutation.
7. **Human self-approval:** `requireReviewActionAuthority` base D-20 checks (window admin human live session) unchanged; same-principal self-approval allowed only when `evaluateHumanSelfApproval` proves human origin, `approve`, canonical explicit-staging tool, Git candidate kind, human acting agent, canonical `ALLOW_SAME_HUMAN_APPROVAL`; otherwise `NotAuthorized`; agent/LLM/MCP self-approval denied; fence binding/`fenceScope` unchanged.

Refusals at any step return before any caller mutation.

## 4. Log contract

Record emitted on each refusal by the owning boundary through `emitRefusal`: `level` (from canonical refusal), `subsystem`, `event`, `operation`, `refusal`, `correlationId`, `at`, plus `subject`, `field`, `detail`, `requestId`, `actor` when present. `detail` bounded to `MAX_LOG_DETAIL_CHARS` after redaction. Never log secrets/tokens/cookies/capabilities/authorization headers, request bodies, source text, raw host paths, or stack traces. `InternalError` detail is at most "internal failure" plus correlation id. Refusals added by rulings use canonical metadata: `AiTierDenied` (`warn`), `Unauthenticated` (`warn`), `UnknownField` (`warn`), `UnsupportedLanguage` (`warn`), `UnresolvedReference` (`warn`), `ExportFailed` (`error`), `ExportMismatch` (`error`), `SessionRequired` (`warn`), `NotAuthorized` (`warn`), `ConflictError` (`warn`), `InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid` (`warn`).

Agent fence refusals emit exactly one structured record at the owning boundary through `emitRefusal`: `AgentFenceDenied` (`warn`), `ApprovalRequired` (`warn`), `SchemaMismatch` (`error`), input refusals (`warn`), or `ConflictError` (`warn`) from canonical metadata; records carry `correlationId`/`requestId`, trusted actor principal id (never token), bounded opaque `policyId`/64-hex digest `subject` where applicable, `field` JSON pointer/key only for malformed input (never value), and generic bounded `detail`. Never log source text, excluded paths/sections/anchors/ranges, raw host paths, policy/envelope body, candidate payloads, tokens/capability material, or stack traces; reserved fence arg keys are `warn` `UnknownField` with pointer and no echoed value. Fence refusal logging does not duplicate records across gate/handler/bridge boundaries; sink failure is contained.

Review events follow the structured-log schema: `emerald.review.staged` (`{reviewId, origin, actor, tool, targets, highlights}`, no source text/secret), `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment` (`{reviewId, action, comment, actingAgent, target, at}`). For a non-empty comment on any action, the event/log copy is produced by `redactReviewCommentForLog` (secrets/tokens/cookies/capabilities/source bodies masked or omitted; secret-shaped substrings and host paths redacted; bounded to `MAX_LOG_DETAIL_CHARS`). The acting agent feedback path is separate (`ReviewAgentFeedback`) and carries the comment intact within `MAX_REVIEW_COMMENT_CHARS`; it is never populated from the redacted log copy. Approve/Reject without comment emit no `emerald.review.comment` and no agent feedback; Revise always emits an agent retry ping (`retryRequested: true`) with comment only when supplied. Review refusal logs use the trusted `correlationId`, never echo comment or source content in `detail`, and drop all forbidden log keys. Event-bus stage transport events `emerald.review.stageRequest`/`emerald.review.stageReply` carry closed validated payloads with correlation ids only on the private bus; their logs/refusal records never include raw candidate source, capability material, tokens, cookies, or raw host paths (bounded candidate bytes are transported on the bus, never logged). D-21/D-22 capability/control-channel values are always redacted and never included in `subject`/`detail`.

Git logging/redaction (D-31): `GitProfileNotFound` emits canonical `info` (`subject` bounded opaque `profileId`), `GitWorktreeDirty` emits canonical `warn`, input/authority/conflict/fence/extension refusals use canonical refusal metadata; exactly one structured record at the owning boundary with `level`, `subsystem`, `event`, `operation`, `refusal`, `correlationId`, `requestId?`, bounded opaque `profileId`/hash `subject`, `field` pointer/key only, and generic bounded `detail`. Never log raw host paths/absolute worktree roots/opaque root resolution, child-process stderr/argv/env, credentials/remotes/urls, source text, diff body, commit message/body, candidate payload, token, or stack trace. `emerald.git.changed` event payload is metadata-only `{event, profileId, projectId, operation, headCommit?, correlationId, requestId?, at}` with no host path/source/diff/commit body/credentials; bounded structured `diff` tool output is returned only to the authorized caller and never logged. `emitRefusal` redaction (`redactDetail`) masks path/secret shapes, drops forbidden keys, and bounds `detail` to `MAX_LOG_DETAIL_CHARS`; `git.process`/`git.profile`/`git.conflict`/`git.fs` faults remain owned by `git-management` and map to existing canonical refusals with redacted detail.

## 5. Happy and malformed behavior

- Happy: normalized copies returned; input never mutated; deterministic canonical JSON; valid AI tier at/above `minAiTier` passes; valid `TransportContext`/`InvocationHandle`/`ServiceRequestOptions` separate from business args pass; valid signed `CapabilityClaims` and authenticated `BridgeControlMessage` key/revocation lifecycle pass with `Authorship` derived via `mapAuthorship`; D-04 wire round-trip keeps base kinds and ontology annotations separate; D-07 export result shape valid; D-10/D-12 ports accept declared test/language contracts; D-19/D-20/D-23/D-24 review fixtures produce valid `PendingReview`/`ReviewTarget`/`ReviewHighlight`/`ReviewStageResult`/`ReviewStageRequest`/`ReviewStageReply`/`ReviewFilter`/`ReviewBulkSnapshot`/`ReviewComment`/`ReviewAgentFeedback` with trusted `ChangeOrigin` (incl `human` route), `IdSequence.review`, window admin (Emerald Operator authority) human authority, event-bus correlated staging creates zero authority, `pending -> stale` tombstone retains metadata with `candidateChange: null` and refuses late actions `ConflictError`, D-24 approval only through `approveStagedBatch`, comment log copy redacted/bounded and agent feedback intact/bounded, and review policy/events match canonical JSON; D-30 valid snapshot/policies/envelope/context/identity/binding fixtures validate, deterministic digests match canonical JSON SHA-256, narrowing intersection resolves frozen context, segment-safe path/read/write/section/signature/derived/test-run predicates and review-currentness helpers behave, inactive default context is returned when no policy applies, human calls remain unfenced, and fenced review binding round-trips.
- Malformed: no throw; refusal with correlation id; canonical log emitted once by caller; no partial normalized output; `AiTierDenied`/`Unauthenticated`/`UnknownField`/`UnsupportedLanguage`/`UnresolvedReference`/`ExportMismatch` returned without mutation or engine call; malformed/expired/replayed/revoked capability or control-channel state -> `Unauthenticated` zero engine call; review malformed inputs return `UnknownField`/`InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid`/`SessionRequired`/`NotAuthorized`/`ConflictError`/`SchemaMismatch` with no review/authority state change and no secret/source leakage; malformed/uncorrelated stage request/reply never stages and never mutates authority; D-30 malformed/unknown-schema policies/envelopes return `SchemaMismatch`/input refusals, digest/approval mismatch `ApprovalRequired`, strict missing/malformed/missing-identity/disallowed-envelope/widening/default-deny/section/derived/test-run denials `AgentFenceDenied` (or `ConflictError` for stale anchor/base or narrowed/revoked review binding; missing/ambiguous/deleted/reordered anchors use `AgentFenceDenied`), reserved args `UnknownField`, with zero handler/provider/store calls, zero mutation, and redacted logs.
- D-31 Git happy/malformed: happy closed Git profile summary/record (opaque root refs, no host paths), all 11 `GitPort` operation request/result fixtures, bounded status/diff/log/branches/list/read/write shapes, export/import preview/apply shapes, preview token/expiry bounds, closed Git review candidates `git-import-modify`/`git-import-add`/`git-import-delete`, multi-item `GitImportStageResult`, `ApproveStagedDeletionInput`/`StagedDeletionReceipt`, `GitChangedEvent`, explicit human staging/self-approval allowance, reserved Git args validation, and canonical drift checks validate/behave; malformed Git inputs return canonical `UnknownField`/`MissingField`/`InvalidArgument`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid`/`ReadOnlyProject`/`GitWorktreeDirty`/`OperationUnsupported`/`ConflictError`/`NotAuthorized`/`SessionRequired`/`GitProfileNotFound`/`AgentFenceDenied`/`SchemaMismatch` as mapped with zero mutation, no throw, and no host path/credential/stderr/source/diff/commit body leakage.
- Relevant vectors: `AV-01`, `AV-02`, `AV-03`, `AV-05`, `AV-08`, `AV-09`, `AV-10`, `AV-11`, `AV-13`, `AV-14`, `AV-16`, `AV-17`, `AV-19`, `AV-20`, `AV-21`, `AV-22`, `AV-23`, `AV-24` (batteries `ATK-E2E-13`, `ATK-E2E-14`, `ATK-E2E-15`).

## 6. Dependencies

Consumes only canonical JSON. No sibling modules.


- `CodeStorePort.getFencedFileDocument(input: GetFileInput): Promise<Outcome<FencedProjectionView>>` (optional D-30 fenced projection read; bridge authoritative, fail closed if unsupported).
- `GitPort` is implemented by `git-management` and declared here; `GitProfileCatalog` is an injected trusted operator-profile seam (not a canonical provider port); `CodeStorePort.approveStagedDeletion` is implemented by `gnosis-store`, called only by `editor-ui` human-window-admin review handler; `deleteSourceDocument` stays optional orphan compensation. No review provider port or Git-profile provider port is added; canonical provider port set adds only `GitPort` (D-31).


- **D-30 effective digest and review scope (coordinator reconciliation):** `AgentFenceContext.fenceDigest` is `sha256_hex(UTF8(canonicalJsonString({policyDigest, requestDigest: requestDigest ?? null})))` and partitions caches; `ReviewStageRequest`/`PendingReview` carry `fence?: AgentFenceReviewBinding` plus `fenceScope?: AgentFenceScopeSnapshot` (closed `{files,derived}` effective rules; both required iff active fence, absent for unfenced/human); reply carries no fence binding. Editor-ui validates binding/scope against a trusted current-policy provider for the acting-agent principal and revalidates approval; missing binding `MissingField`, malformed/forged/mismatched binding `InvalidArgument`, candidate outside scope `AgentFenceDenied`, policy narrowing/revocation/digest change `ConflictError`.
- **D-30 projection and query rule (coordinator reconciliation):** `FencedProjectionView` is the shared closed projection shape (`projection:'fenced-graph-projection'`, nonAuthoritative, sourceSchema, file, mode, lines, fragments, tokens, declarations, fenceDigest/projectionHash) exported by shared-contracts and returned by optional `CodeStorePort.getFencedFileDocument`; code-graph's `FencedGraphProjection` aliases it. Baseline adds no scoped query predicate to `CodeStorePort.query`: subset-fenced semantic search refuses `AgentFenceDenied` before store/provider; whole-project readable fences may use existing query.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
