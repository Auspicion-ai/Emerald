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
export const GIT_ABSENT_GRAPH_HASH = '0000000000000000000000000000000000000000000000000000000000000000' // canonical gitManagement.absentGraphHash
export const GIT_PENDING_DOCUMENT_ID_PREFIX = 'pending-' // canonical gitManagement.pendingDocumentIdPrefix
export const GIT_PENDING_DOCUMENT_ID_FORMULA = 'pending-<sha256(projectId:path).slice(0,24)>' // canonical gitManagement.pendingDocumentIdFormula
export const GIT_AUTHORITY_TAG_PREFIX = 'emerald:' // canonical gitManagement.reservedAuthorityTagPrefix
export const GIT_AUTHORITY_TAG_EXACT = 'emerald' // canonical gitManagement.reservedAuthorityTagExact
export const GIT_AUTHORITY_TAG_RULE = "tag === 'emerald' || tag.startsWith('emerald:')" // canonical gitManagement.reservedAuthorityTagRule
export interface ReviewTarget {
  documentId: string                     // existing/modify/delete: real Gnosis id; add: synthetic `pending-<sha256(projectId:path).slice(0,24)>`
  path?: string                          // required for add/delete (and Git modify); project-relative
  baseRevision: number                   // add: 0; existing/delete: real revision
  graphHash: string                      // add: GIT_ABSENT_GRAPH_HASH; existing/delete: real committed graphHash
  candidateGraphHash: string             // add/modify: candidate graphHash; delete: GIT_ABSENT_GRAPH_HASH
  highlightRanges: ReviewHighlightRange[]
  priorState: 'existing' | 'absent'
  changeKind?: ReviewTargetChangeKind    // D-31 optional closed item kind; absent preserves legacy D-19 validation/behavior
  manifestBaseRevision?: number          // D-31 delete-only extension: required iff changeKind === 'delete'; forbidden otherwise
}
export interface ReviewActingAgent { principalId: string; transport: string; tool: string; correlationId: string }
export interface ReviewStageDelivery { // trusted host-stamped delivery metadata; never carries/retains InvocationHandle across modules (D-21)
  producerModule: string
  principalId: string
  transport: string
  principalKind: 'human' | 'agent'
  roles: readonly string[]
  sessionId?: string
  origin: ChangeOrigin
  verified: true
}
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
  fence?: AgentFenceReviewBinding    // D-30 opaque non-secret binding; required when staged under active fence; absent unfenced/human; no fenceScope/effective scope field exists here (editor-ui re-derives scope from trusted current policy)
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
  fence?: AgentFenceReviewBinding    // D-30 opaque non-secret binding; required for fenced agent staging; absent unfenced/human; no fenceScope/effective scope/InvocationHandle on the bus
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
    appliesToActions: readonly ['approve','approve-all']
    provenance: string               // trusted human window-admin origin/staging metadata verified by editor-ui; forged/untrusted producer or agent/LLM/MCP origin refused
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
export function validateReviewStageDelivery(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageDelivery>
  // closed trusted host-stamped delivery metadata; missing/untrusted -> NotAuthorized; malformed/forged/mismatched -> InvalidArgument; never carries/retains InvocationHandle
export function validateReviewStageReply(value: unknown, ctx: CorrelationContext, expected?: { correlationId: string; requestId?: string }): Outcome<ReviewStageReply>
export function validateReviewComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined>
export function validateReviewFilter(value: unknown, ctx: CorrelationContext): Outcome<ReviewFilter>
export function validateReviewBulkSnapshot(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkSnapshot>
export function requireReviewActionAuthority(caller: TrustedCallerContext, action: ReviewAction | ReviewBulkAction, actingAgentPrincipalId: string, selfApproval: ReviewSelfApprovalInput): Outcome<true>
  // D-31: same-human self-approval allowed only when evaluateHumanSelfApproval returns true with all required inputs (canonical explicitHumanStaging tool, human origin/provenance, approve/approve-all action, Git import candidate kind, human actor); missing/invalid/forged required inputs fail closed NotAuthorized; bulk approve-all evaluates pre-item self-approval
export function redactReviewCommentForLog(comment: string): string
export function buildReviewAgentFeedback(input: { review: PendingReview; action: ReviewAction; comment?: string; at: string }): Outcome<ReviewAgentFeedback | null>
export function buildReviewHighlights(targets: ReviewTarget[]): Outcome<ReviewHighlight[]>

// ---- D-31 review extensions: explicit human staging/self-approval, Git candidates, multi-item stage result, deletion target ----
export type GitReviewCandidateKind = 'git-import-modify' | 'git-import-add' | 'git-import-delete'
export const GIT_REVIEW_CANDIDATE_KINDS: readonly ['git-import-modify', 'git-import-add', 'git-import-delete']
export const EXPLICIT_HUMAN_STAGING_TOOLS: readonly string[] // canonical reviewPolicy.explicitHumanStaging.tools (['emerald.git.import_apply'])
export const ALLOW_SAME_HUMAN_APPROVAL: boolean            // canonical reviewPolicy.explicitHumanStaging.allowSameHumanApproval (true)
export const REVIEW_SELF_APPROVAL_DENIED = true
export interface ReviewSelfApprovalInput {
  readonly reviewOrigin: ChangeOrigin
  readonly action: ReviewAction | ReviewBulkAction // approve or approve-all only, evaluated per item
  readonly tool: string
  readonly candidateKind: GitReviewCandidateKind | null // null = non-Git/legacy candidate; required and fail-closed if omitted/invalid
  readonly actingAgentPrincipalId: string // required trusted acting-agent principal id; fail closed if omitted/invalid/mismatched
  readonly actingAgentKind: 'human' | 'agent' // required and fail-closed if omitted/invalid
  readonly delivery: ReviewStageDelivery // required trusted host-stamped delivery; verified/trusted human window provenance; no InvocationHandle
}
export function isExplicitHumanStagingTool(value: unknown, ctx: CorrelationContext): Outcome<boolean>
export function evaluateHumanSelfApproval(input: ReviewSelfApprovalInput, ctx: CorrelationContext): Outcome<boolean>
  // all required inputs present/valid and fail closed: human origin, trusted verified human window-admin delivery (principalKind human, transport window, admin role, live sessionId), matching actingAgentPrincipalId/delivery.principalId, actingAgentKind human, approve/approve-all per item, canonical explicit tool + Git candidate kind, ALLOW_SAME_HUMAN_APPROVAL
export function isReservedGitAuthorityTag(tag: string): boolean // canonical reservedAuthorityTagRule: exact 'emerald' OR startsWith('emerald:')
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
export const AGENT_FENCE_RESERVED_ARG_KEYS: readonly string[] // mirrors full canonical contracts.agentFence.reservedArgKeys incl gate additions; tests loop every canonical key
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
export interface RefactorStagedBatchApprovalOperation {
  documentId: string
  baseRevision: number
  graph: SourceFileGraph
  title: string
  tags: string[]
  expectedGraphHash: string
}
export interface GitModifyStagedBatchApprovalOperation {
  projectId: string
  path: string
  documentId: string
  baseRevision: number
  graph: SourceFileGraph
  expectedGraphHash: string
  candidateGraphHash: string
  // title/tags forbidden (UnknownField); committed title/tags preserved under project lock.
}
export type StagedBatchApprovalOperation = RefactorStagedBatchApprovalOperation | GitModifyStagedBatchApprovalOperation
export type ApproveStagedBatchInput =
  | (CorrelationContext & { reviewId: string; candidateKind?: 'refactor-cascade'; operations: readonly RefactorStagedBatchApprovalOperation[] })
  | (CorrelationContext & { reviewId: string; candidateKind: 'git-import-modify'; operations: readonly GitModifyStagedBatchApprovalOperation[] })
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
  deleteSourceDocument(input: { documentId: string; correlationId: string }): Promise<Outcome<true>> // optional compensation for an uncommitted failed-import orphan only
  approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>> // D-31 extended for Git import add items (one review item per new file; rejects exact `emerald` and any `emerald:*` reserved authority tag InvalidArgument field /tags; enforces registered language UnsupportedLanguage and candidate language == candidateGraph.language else InvalidArgument field /language)
  approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>> // D-31 extended for homogeneous Git import modify batch item; authoritative ApproveStagedBatchInput discriminated union mirrored exactly by GS; unique manifest path/documentId binding and committed title/tags preservation; ConflictError zero mutation on drift
  approveStagedDeletion(input: ApproveStagedDeletionInput): Promise<Outcome<StagedDeletionReceipt>> // D-31 reviewed committed-source deletion; editor-ui sole caller; atomic manifest removal + document deletion only on engine atomic batch (else OperationUnsupported zero mutation); ConflictError zero mutation; lost-reply reconciliation; receipt deleted:true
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
  readonly explicitHumanStaging: boolean
  readonly allowSameHumanApproval: boolean
  readonly appliesToActions: readonly ['approve','approve-all']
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
  readonly invocation: InvocationHandle // D-21 trusted opaque invocation handle for host-capability calls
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
  readonly invocation: InvocationHandle // D-21 trusted opaque invocation handle for host-capability calls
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
  readonly profileVersion: string
}
export interface GitProfileCatalog { // injected trusted operator profile seam; NOT a canonical provider port
  list(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]>
  get(profileId: GitProfileId, ctx: CorrelationContext): Outcome<GitProfileRecord> // absent/unknown/unapproved -> GitProfileNotFound
}
export interface GitRootHandle { readonly opaque: unique symbol } // non-serializable no-follow handle; never logged/rendered
export interface GitDirHandle { readonly opaque: unique symbol } // non-serializable no-follow handle; never logged/rendered
export interface GitResolvedProfileRoots { readonly root: GitRootHandle; readonly gitDir?: GitDirHandle }
export interface GitProfileRootResolver { // injected trusted seam; NOT a canonical provider port
  resolve(profile: GitProfileRecord, ctx: CorrelationContext): Outcome<GitResolvedProfileRoots>
  resolveSnapshot(profiles: readonly GitProfileRecord[], ctx: CorrelationContext): Outcome<ReadonlyMap<GitProfileId, GitResolvedProfileRoots>> // resolves all roots/gitDirs atomically; duplicate/overlapping roots/gitDirs across profiles rejected GitProfileNotFound before snapshot publication/handles issued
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
export type GitWriteGuard = { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }
export interface GitWriteFileInput extends GitOpInput { readonly path: string; readonly text: string; readonly guard: GitWriteGuard } // <= MAX_EXPORT_BYTES; required exactly one closed variant (missing -> MissingField; both/malformed -> InvalidArgument); per-file atomic conditional write only; no global multi-file atomicity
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
export interface GitSyncConflict { readonly path: string; readonly kind: 'worktree-drift' | 'gnosis-drift' | 'dirty-worktree' | 'unsupported' | 'binary' | 'oversize' | 'graph-invalid' | 'parse-failed' | 'path-conflict' | 'existing-path' | 'truncated'; readonly detail?: string } // detail redacted/bounded; no host path/source
export interface GitExportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId }
export interface GitExportPlanItem { readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly exportSha256: string; readonly lineCount: number; readonly expectedWorktreeSha256?: string; readonly action: 'create' | 'overwrite' | 'unchanged' }
export interface GitExportPreviewResult { readonly profileId: GitProfileId; readonly projectId: string; readonly profileVersion: string; readonly planHash: string; readonly items: readonly GitExportPlanItem[]; readonly conflicts: readonly GitSyncConflict[]; readonly previewToken: string; readonly expiresAt: string; readonly correlationId: string } // items <= MAX_GIT_SYNC_FILES; expiry <= MAX_GIT_PREVIEW_AGE_MS
export interface GitImportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId }
export type GitImportClassification = 'add' | 'modify' | 'delete' | 'unchanged' | 'unsupported' | 'binary' | 'oversize' | 'graph-invalid' | 'parse-failed' | 'path-conflict' | 'conflict'
export interface GitImportPlanItem { readonly path: string; readonly classification: GitImportClassification; readonly candidateKind?: GitReviewCandidateKind; readonly documentId?: string; readonly baseRevision?: number; readonly graphHash?: string; readonly candidateGraphHash?: string; readonly manifestBaseRevision?: number }
export interface GitImportPreviewResult { readonly profileId: GitProfileId; readonly projectId: string; readonly profileVersion: string; readonly planHash: string; readonly items: readonly GitImportPlanItem[]; readonly conflicts: readonly GitSyncConflict[]; readonly previewToken: string; readonly expiresAt: string; readonly correlationId: string } // items <= MAX_GIT_SYNC_FILES
export interface GitExportApplyInput extends CorrelationContext { readonly previewToken: string }
export interface GitExportApplyResult { readonly profileId: GitProfileId; readonly projectId: string; readonly writtenPaths: readonly string[]; readonly unchangedPaths: readonly string[]; readonly gnosisAuthorityMutated: false; readonly correlationId: string } // on failure after >=1 written file: bounded emerald.git.changed export-apply with changedCount; bounded writtenCount log; ExportMismatch/ProviderError refusal carries no success receipt; clients refresh worktree status after any export_apply refusal
export interface GitImportApplyInput extends CorrelationContext { readonly previewToken: string }
export interface GitImportStageItemResult { readonly candidateKind: GitReviewCandidateKind; readonly paths: readonly string[]; readonly status: 'review-required'; readonly reviewId: string; readonly highlights: ReviewHighlight[]; readonly targets: ReviewTarget[]; readonly expiresAt: string }
export interface GitImportStageResult { readonly status: 'review-required'; readonly profileId: GitProfileId; readonly projectId: string; readonly items: readonly GitImportStageItemResult[]; readonly stagedCount: number; readonly zeroAuthorityMutation: true; readonly correlationId: string; readonly requestId?: string } // sole authoritative import_apply result; flat multi-item shape; items 1..MAX_GIT_SYNC_FILES; no wrapper shape
export interface GitImportModifyFileCandidate { readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph }
export interface GitImportModifyCandidate { readonly candidateKind: 'git-import-modify'; readonly profileId: GitProfileId; readonly projectId: string; readonly files: readonly GitImportModifyFileCandidate[] } // 1..MAX_GIT_SYNC_FILES; one staged batch item; unique paths; approval via extended authoritative ApproveStagedBatchInput discriminated union mirrored exactly by GS revalidates unique manifest path/documentId binding and preserves committed title/tags
export interface GitImportAddCandidate { readonly candidateKind: 'git-import-add'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly language: string; readonly title: string; readonly tags: readonly string[]; readonly manifestBaseRevision: number; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph } // language must be registered (else UnsupportedLanguage) and equal candidateGraph.language (else InvalidArgument field /language); validated SourceFileGraph/hash consistency; exact `emerald` or `emerald:*` tags rejected InvalidArgument field /tags
export interface GitImportDeleteCandidate { readonly candidateKind: 'git-import-delete'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH; readonly manifestBaseRevision: number } // absent sentinel candidateGraphHash; approved only via atomic-batch-only approveStagedDeletion
export type GitReviewCandidate = GitImportModifyCandidate | GitImportAddCandidate | GitImportDeleteCandidate
export interface ApproveStagedDeletionInput { readonly reviewId: string; readonly correlationId: string; readonly projectId: string; readonly documentId: string; readonly path: string; readonly manifestBaseRevision: number; readonly expectedRevision: number; readonly expectedGraphHash: string; readonly expectedCandidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH } // closed-input check before lock/engine: absent -> MissingField; present but != canonical absent graph hash -> InvalidArgument field /expectedCandidateGraphHash; stale/conflict state -> ConflictError
export interface StagedDeletionReceipt { readonly projectId: string; readonly documentId: string; readonly path: string; readonly manifestDocumentId: string; readonly manifestRevision: number; readonly status: 'deleted' | 'reconciled'; readonly deleted: true }
export interface GitChangedEvent { readonly event: 'emerald.git.changed'; readonly profileId: GitProfileId; readonly projectId: string; readonly operation: 'stage' | 'unstage' | 'commit' | 'checkout' | 'export-apply'; readonly headCommit?: GitCommitSha; readonly changedCount?: number; readonly correlationId: string; readonly requestId?: string; readonly at: string }
export const GIT_RESERVED_ARG_KEYS: readonly string[]
// full canonical mirror of contracts.gitManagement.reservedArgKeys (incl. worktree/realpath/section and all Git hardening/profile/approval keys); closed Git business args are exactly worktreePaths/path/target/targetKind/commitRef/limit/message/createBranch/previewToken plus validated opaque profileId; internal GitPort DTO paths is not a tool business arg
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
export function validateApproveStagedBatchInput(value: unknown, ctx: CorrelationContext): Outcome<ApproveStagedBatchInput> // authoritative discriminated union; GS mirrors exactly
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
- **D-19 review staging and unified shapes:** `ChangeOrigin = 'llm' | 'mcp' | 'human'` is validated with `validateChangeOrigin` (non-string -> `InvalidArgument`, unknown value -> `ValueOutOfRange`) and is trusted context only. `PendingReview.origin`/`ReviewFilter.origin`/`ReviewStageRequest.origin` use this unified union including `human`; `ReviewPolicy.appliesToOrigins` stays `llm`/`mcp`, and `human` stages only on explicit trusted owner routing, except D-31 canonical `reviewPolicy.explicitHumanStaging` tools (`emerald.git.import_apply`) which always stage regardless of `reviewRequired`/origin using trusted host-stamped `ReviewStageDelivery` provenance verified by `editor-ui` (closed `{producerModule,principalId,transport,principalKind,roles,sessionId?,origin,verified:true}`; never carries/retains `InvocationHandle` across modules; missing/untrusted/forged/mismatched -> `NotAuthorized`/`InvalidArgument` zero staging). `shouldStageForReview(policy, origin, tool)` returns `ok(true)` when policy is enabled, `origin` is in canonical `appliesToOrigins` (`llm`/`mcp`) and `tool` is in canonical `gatedTools`, or when `tool` is a canonical explicit-human-staging tool; read-only/preview/test tools and `human` direct edits return `ok(false)` (except explicit-staging tools). Unified `ReviewTarget` (`documentId`, `path?`, `baseRevision`, `graphHash`, `candidateGraphHash`, `highlightRanges: ReviewHighlightRange[]`, `priorState: 'existing' | 'absent'`) with D-31 additive sentinel rules (add exact canonical `GIT_PENDING_DOCUMENT_ID_FORMULA` `pending-<sha256(projectId:path).slice(0,24)>` documentId/baseRevision 0/`GIT_ABSENT_GRAPH_HASH` graphHash; delete `candidateGraphHash === GIT_ABSENT_GRAPH_HASH` and required `manifestBaseRevision`; legacy targets without `changeKind` unchanged), `ReviewHighlight` (`documentId`, `path?`, `ranges: ReviewHighlightRange[]`; `buildReviewHighlights(targets)` derives it), and `ReviewStageResult` (`status:'review-required'`, `reviewId`, `highlights`, `targets`) replace diverging per-component target/highlight shapes. `PendingReview` validation enforces `reviewId` pattern, `projectId`, `origin`, `actingAgent`, non-empty `target`, bounded `candidateChange` or `null` stale tombstone (`MAX_GRAPH_PAYLOAD_BYTES` while pending), `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, canonical `status`, and D-30 opaque `fence?: AgentFenceReviewBinding` present iff active fence (`MissingField` when required/absent; malformed/forged/mismatched `InvalidArgument`); no `fenceScope`/effective scope snapshot or effective scope rules/paths/anchors/policy body exists on the bus or in `PendingReview` and `editor-ui` re-derives scope from trusted current policy. Queue count is capped by `MAX_PENDING_REVIEWS` (full -> `OversizeInput`); `reviewId` comes from `IdPort.mint('review')`/`IdSequence.review` (deterministic in tests) and is never authority. Expiry or approval conflict transitions `pending -> stale`, clears `candidateChange` to `null`, retains a bounded metadata tombstone until pruning/withdraw, the default pending filter excludes stale, and late actions refuse `ConflictError` with zero authority mutation. Staging creates no authority (`createSourceDocument`/`createFact`/`commitFile`/`commitBatch` are not called); `priorState: 'absent'` Approve uses the project-locked atomic create+commit+manifest path only at Approve; Reject/Revise delete nothing in authority.
- **D-20 review action authority:** `requireReviewActionAuthority(caller, action, actingAgentPrincipalId, selfApproval)` enforces an authenticated window admin (Emerald Operator authority) human session (`transport === 'window'`, `roles` includes `admin` (operator is Emerald authority label, not signed role), `kind === 'human'`, `origin === 'human'`, live `sessionId`; missing session -> `SessionRequired`, other transport/roles/kind/origin -> `NotAuthorized`) and denies self-approval when `caller.principal === actingAgentPrincipalId` (`NotAuthorized`), except the narrow D-31 allowance where all required `selfApproval` inputs satisfy `evaluateHumanSelfApproval` (`reviewOrigin`, `action` approve/approve-all per item, `tool`, `candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, trusted `delivery: ReviewStageDelivery`; human origin, trusted verified human window-admin delivery/provenance with `principalKind:'human'`, `transport:'window'`, admin role, live `sessionId`, `origin:'human'`, `verified:true`, matching `actingAgentPrincipalId === delivery.principalId`, canonical explicit-staging tool `emerald.git.import_apply`, Git import candidate kind, human acting agent, and `ALLOW_SAME_HUMAN_APPROVAL === true`; agent/LLM/MCP and non-Git self-approval remain denied; missing/invalid/forged required inputs fail closed `NotAuthorized`). Bulk `approve-all` evaluates self-approval per item and never widens. It covers `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, and `emerald.review.bulk`; business args carrying `origin`, `actingAgent`, `authority`, or `action` are `UnknownField`. `ReviewGateMetadata` carries `explicitHumanStaging`, `allowSameHumanApproval`, and `appliesToActions:['approve','approve-all']`; `ToolContext`/`ToolGate` carry required frozen `fence` and `invocation`. Review action args are closed: individual tools take `reviewId` + optional `comment`; bulk takes `bulkAction` + `filter` + `reviewIdSnapshot` + `expectedCount` + optional `comment`. `ReviewFilter` is closed and AND-combined (canonical fields only incl `origin: ChangeOrigin`; `subdirectory` via `validateProjectPath` -> `PathInvalid`; `timeRange` ISO with `from <= to`; `metadataSearch` <= `MAX_SEARCH_QUERY_CHARS` over canonical `metadataSearchAllowList` only, never source text); canonical layout provides filter/chip nodes (`targetDocument`, `timeRange`, `chips`). `ReviewBulkSnapshot` requires valid unique reviewIds, `expectedCount === reviewIdSnapshot.length`, non-empty dispatch, and length <= `MAX_PENDING_REVIEWS`; processing order is `projectId asc, reviewId asc` within project-grouped atomic batches; changed matching set is `ConflictError` with zero mutation; hidden items are never acted on; zero matches disables bulk buttons.
- **D-23 event-bus staging:** `validateReviewStageRequest` validates closed `ReviewStageRequest` payloads for `emerald.review.stageRequest` (`projectId`, `origin`, `actingAgent`, non-empty `target[]`, bounded `candidateChange`, `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, `correlationId`, optional `requestId`, optional opaque `fence?: AgentFenceReviewBinding` required iff active; no `fenceScope`/effective scope rules/paths/anchors/policy body, no `InvocationHandle`, no `delivery` field in payload; no `reviewId`/`status`/`approver` keys). `validateReviewStageDelivery` validates closed trusted host-stamped delivery metadata (`producerModule`, `principalId`, `transport`, `principalKind`, `roles`, optional `sessionId`, `origin`, `verified:true`; the host verifies `InvocationHandle` internally and stamps delivery; never carries/retains `InvocationHandle`); missing/untrusted -> `NotAuthorized`, malformed/forged/mismatched -> `InvalidArgument` zero staging. `validateReviewStageReply` validates closed `ReviewStageReply` payloads for `emerald.review.stageReply`: success (`ok:true`, `status:'review-required'`, valid `reviewId`, `expiresAt`, `highlights`, `targets`, matching `correlationId`/`requestId`) or refusal (`ok:false`, `status:'refused'`, canonical `Refusal`, matching correlation); `validateReviewStageResult` validates the gated-tool result shape. Stage idempotency key is `(tool, correlationId, requestId, canonicalPayloadHash)`: same key+same payload returns the prior success reply/reviewId, same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending. `editor-ui` is the sole review owner and emits `emerald.review.staged`; staging modules send the request over the foundation event bus only. No `ReviewStorePort`/`ReviewStagingBoundary`/review provider port or sibling import exists; malformed/uncorrelated stage events refuse without staging/authority mutation.
- **D-24 sole approver:** `editor-ui` review action handler is the sole staged-review approver and invokes `CodeStorePort.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch; `refactor-cascade` registers no committer, consumes its preview token at staging, and never commits approved reviews. Review-approval conflict/stale returns canonical `ConflictError` and marks the review `stale` tombstone (candidate cleared, metadata retained, no overwrite); direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
- **D-31 Git profiles/catalog/root resolver and GitPort:** `GitProfileSummary`/`GitProfileRecord` are closed operator-approved records bounded by `MAX_GIT_PROFILES`; `worktreeRootRef` and optional `gitDirRef` are opaque bounded refs (`validateGitOpaqueRef`; no path separators/host paths) resolved only through the injected trusted `GitProfileRootResolver.resolve(profile, ctx)` / `resolveSnapshot(profiles, ctx)` seam into non-serializable no-follow `GitRootHandle`/`GitDirHandle` handles; `resolveSnapshot` resolves all roots/gitDirs atomically and rejects duplicate/overlapping roots/gitDirs across profiles `GitProfileNotFound` before snapshot publication/handles are issued; the absolute root is never accepted from args/renderer or returned/logged/rendered; remote/credential fields are refused `UnknownField`; `profileVersion` is required bounded record version derived from the normalized record and bound into preview records (change invalidates apply `ConflictError`). `GitProfileCatalog`/`GitProfileRootResolver` are injected trusted seams (human-window-admin settings/IPC only), not canonical provider ports; `GitProfileCatalog.get` resolves absent/unknown/unapproved profiles to canonical `GitProfileNotFound` (`info`) with zero Git/Store/Graph call. `GitPort` declares exactly canonical operations `status(input: GitStatusInput): Promise<Outcome<GitStatusResult>>`, `diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>>`, `log(input: GitLogInput): Promise<Outcome<GitLogResult>>`, `branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>>`, `stage(input: GitStageInput): Promise<Outcome<GitStageResult>>`, `unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>>`, `commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>>`, `checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>>`, `listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>>`, `readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>>`, `writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>>`; all request/result types are closed, validated, bounded by canonical Git limits, no-throw, and local-only. `GitWriteFileInput.guard` is the required closed union `{kind:'absent'}|{kind:'sha256',sha256}` (missing -> `MissingField`; both/malformed/extra -> `InvalidArgument`); writes are per-file atomic temp+fsync+rename only with no global multi-file atomicity; guard mismatch -> `ConflictError` zero target write; export apply post-write digest verification mismatch -> `ExportMismatch`; partial export failure after >=1 written file emits bounded `emerald.git.changed` `export-apply` with `changedCount`, logs bounded `writtenCount`, returns refusal `ExportMismatch`/`ProviderError` with no success receipt, and clients refresh worktree status after any `export_apply` refusal; external concurrent-writer check-to-rename race is a narrow accepted exception only for operator-approved exclusive profile roots referencing L1 `oracle-and-exceptions`. Paths use `validateGitWorktreePath` (project-relative plus `.git` segment refusal -> `PathInvalid`); host-path/option/ref/remote/credential/command/env/shell/cwd keys are refused; readOnly profile mutation -> `ReadOnlyProject`; dirty/conflicted checkout/branch switch/export -> `GitWorktreeDirty` (`warn`); unsupported network/remote/submodule operations -> `OperationUnsupported`; bounded diff/log/status/branches/list/read/write shapes never expose raw stderr/argv/env/host paths/credentials/source/diff/commit bodies to logs/errors/events (bounded structured diff tool output is returned only to the authorized caller and never logged). `GitChangedEvent` is metadata-only and restricted to mutation operations `stage`/`unstage`/`commit`/`checkout`/`export-apply` (including partial export failure after >=1 written file) with `headCommit?`/`changedCount?`; read/preview/import-apply success operations emit no event.
- **D-31 Git sync and review candidates:** export/import preview/apply request/result shapes are closed tool-facing DTOs (`GitExportPreviewInput`/`Result`, `GitImportPreviewInput`/`Result`, `GitExportApplyInput`/`Result`, `GitImportApplyInput` and flat authoritative `GitImportStageResult` as the sole `import_apply` result with no wrapper shape); previews take only `profileId` (project/managed paths derived from profile) and results include `profileVersion`/`planHash` plus bounded items/conflicts/previewToken/expiresAt/correlationId; apply inputs take only `previewToken` (extra `profileId`/`projectId`/`expectedPlanHash` -> `UnknownField`); preview tokens are CSPRNG 32-byte 64-lowercase-hex opaque non-authority references (never `IdPort`, never logged, returned only as opaque `previewToken`), single-use, expiring within `MAX_GIT_PREVIEW_AGE_MS`, capped by `MAX_ACTIVE_GIT_PREVIEWS` (evict expired only; full -> `RateLimited` subject `git-preview-store`, never evict live). Each token record binds issuer/kind/profile/project/profileVersion/planHash/fence; apply validates closed token shape (`InvalidArgument`), looks up and verifies the expected binding, atomically consumes the record before any Gnosis/worktree revalidation (unknown/consumed/replayed -> `CascadePreviewRequired`; issuer/binding/expiry mismatch -> `ConflictError`), and then revalidates Gnosis revisions/graph hashes/export hashes and worktree expected hashes/absence, returning `ConflictError` with zero worktree/Gnosis mutation on drift. Export apply writes per-file atomically through `GitPort.writeFile` with the mandatory guard union and post-write re-read digest verification (`ExportMismatch` on drift; no global multi-file atomicity claim; residual external-writer check-to-rename race is a narrow accepted exception only for operator-approved exclusive profile roots referencing L1 `oracle-and-exceptions`); on failure after >=1 written file it emits bounded `emerald.git.changed` operation `export-apply` with `changedCount`, logs bounded `writtenCount`, and returns refusal `ExportMismatch`/`ProviderError` with no success receipt; clients refresh worktree status after any `export_apply` refusal. Import requires complete non-truncated managed enumeration before delete classification (`truncated` -> `OversizeInput` zero staging). `GitSyncConflict.kind` is closed (`worktree-drift`/`gnosis-drift`/`dirty-worktree`/`unsupported`/`binary`/`oversize`/`graph-invalid`/`parse-failed`/`path-conflict`/`existing-path`/`truncated`); `GitImportClassification` is closed (`add`/`modify`/`delete`/`unchanged`/`unsupported`/`binary`/`oversize`/`graph-invalid`/`parse-failed`/`path-conflict`/`conflict`). `emerald.git.import_apply` always stages homogeneous review items over D-23 with closed candidate kinds `git-import-modify` (one modify batch item with unique-path `files[]`; approval via extended authoritative `ApproveStagedBatchInput` discriminated union mirrored exactly by GS revalidates unique manifest path/documentId binding and preserves committed title/tags), `git-import-add` (one item per new file carrying bounded title/tags/manifestBaseRevision, registered language, validated `SourceFileGraph`/candidateGraphHash consistency, rejecting exact `emerald` and any `emerald:*` reserved authority tags `InvalidArgument` field `/tags`, and mapping unregistered language `UnsupportedLanguage` / candidate language != `candidateGraph.language` `InvalidArgument` field `/language`), `git-import-delete` (one item per deleted file with `candidateGraphHash === GIT_ABSENT_GRAPH_HASH`), bounded `MAX_GIT_SYNC_FILES`, flat multi-item `GitImportStageResult`, deterministic dedupe key `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending), and zero Gnosis mutation before approval; mixed change kinds are not one global atomic batch. `ReviewTarget` optional `changeKind` (`modify`/`add`/`delete`) and delete-only required `manifestBaseRevision` extend validation without changing legacy targets (absent `changeKind` validates identically to D-19); add targets use exact canonical `GIT_PENDING_DOCUMENT_ID_FORMULA` `pending-<sha256(projectId:path).slice(0,24)>` documentId, baseRevision 0, `priorState:'absent'`, `graphHash === GIT_ABSENT_GRAPH_HASH`, candidate `candidateGraphHash`, required `path`, and forbidden `manifestBaseRevision`; delete targets require `priorState:'existing'`, `path`, `manifestBaseRevision`, and `candidateGraphHash === GIT_ABSENT_GRAPH_HASH`; `validateReviewTargetsForGitCandidate` enforces target/candidate homogeneity and `validateGitReviewCandidate` enforces tags/language/candidateGraph rules with canonical sentinel/tag constant mirrors (`GIT_PENDING_DOCUMENT_ID_PREFIX`, `GIT_PENDING_DOCUMENT_ID_FORMULA`, `GIT_ABSENT_GRAPH_HASH`, `GIT_AUTHORITY_TAG_PREFIX`, `GIT_AUTHORITY_TAG_EXACT`, `GIT_AUTHORITY_TAG_RULE`, `isReservedGitAuthorityTag`).
- **D-31 reviewed committed-source deletion:** `ApproveStagedDeletionInput` requires `reviewId`, `correlationId`, `projectId`, `documentId`, `path`, `manifestBaseRevision`, `expectedRevision`, `expectedGraphHash`, and `expectedCandidateGraphHash`; closed-input validation occurs before lock/engine: absent -> `MissingField`, present but not canonical absent graph hash -> `InvalidArgument` field `/expectedCandidateGraphHash`, stale/conflict state -> `ConflictError`; `StagedDeletionReceipt` carries `projectId`, `documentId`, `path`, `manifestDocumentId`, `manifestRevision`, `status: 'deleted' | 'reconciled'`, and `deleted: true`. `CodeStorePort.approveStagedDeletion` is called solely by the `editor-ui` human-window-admin review handler, project-locks and revalidates manifest base revision, unique manifest path/documentId binding, document revision/graph hash, path binding, and expected candidate graph-hash sentinel, atomically removes the manifest entry and deletes the committed document only when the engine supports one atomic batch (otherwise `OperationUnsupported` zero mutation, no manifest-first fallback), reconciles lost replies (`reconciled` idempotent, zero duplicate deletion, receipt `deleted:true`), and returns `ConflictError` with zero mutation on stale/conflict/duplicate/ambiguous binding; `deleteSourceDocument` remains optional orphan compensation for an uncommitted failed-import orphan and is never reused for committed source deletion.
- **D-31 explicit human-origin staging and human self-approval:** constants `EXPLICIT_HUMAN_STAGING_TOOLS` and `ALLOW_SAME_HUMAN_APPROVAL` mirror canonical `reviewPolicy.explicitHumanStaging` (including actions `approve`/`approve-all` evaluated per item); `isExplicitHumanStagingTool`/`evaluateHumanSelfApproval` validate alignment. `shouldStageForReview` returns `ok(true)` for canonical explicit-staging tools (`emerald.git.import_apply`) for every origin and regardless of `reviewRequired`/`enabled`; trusted human-origin staging requires trusted host-stamped closed `ReviewStageDelivery` provenance verified by `editor-ui` (forged/untrusted/mismatched delivery or agent/LLM/MCP origin is never treated as human-origin; missing/untrusted -> `NotAuthorized`, malformed/forged/mismatched -> `InvalidArgument`, zero staging; never carries/retains `InvocationHandle`); other tools preserve existing gating (`llm`/`mcp` gated + enabled; human direct false; read-only/preview/non-gated false). `requireReviewActionAuthority` keeps D-20 window-admin human live-session checks unchanged and denies self-approval `NotAuthorized` unless all required `selfApproval` inputs satisfy `evaluateHumanSelfApproval`: human origin + trusted verified human window-admin delivery provenance (`principalKind:'human'`, `transport:'window'`, admin role, live `sessionId`, `origin:'human'`, `verified:true`), `approve` or per-item `approve-all` action, canonical explicit-staging tool, Git import candidate kind, human acting agent, required `candidateKind`/`actingAgentPrincipalId`/`actingAgentKind`/`delivery` present and valid with `actingAgentPrincipalId === delivery.principalId`, and `ALLOW_SAME_HUMAN_APPROVAL === true`; missing/invalid/forged inputs fail closed `NotAuthorized`; bulk approve-all evaluates self-approval per item and never widens; agent/LLM/MCP self-approval and non-Git human self-approval remain denied. Existing unfenced review behavior and D-30 opaque `fence?: AgentFenceReviewBinding` validation remain unchanged (no `fenceScope`/effective scope snapshot field exists; `editor-ui` re-derives effective scope from trusted current policy); `editor-ui` is sole fence revalidation owner for staging/approval, while bridge/GS approval routes remain human-only and reject fence fields (`UnknownField`); no Git-specific fence scope or new review port is added.
- **D-31 reserved Git arg keys and canonical drift:** `GIT_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.gitManagement.reservedArgKeys` list including `worktree`/`realpath`/`section` and all hardening/profile/approval keys; closed Git business args are exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId` (internal GitPort DTO `paths` is not a tool business arg), and business args/closed requests carrying any reserved key refuse `UnknownField` with JSON pointer and no echoed value. `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions; canonical `agentFence.reservedArgKeys` remains fail-closed and tests loop every canonical key rather than stale subsets. Canonical sentinel/authority-tag constants/validators mirror `gitManagement.pendingDocumentIdPrefix`, `pendingDocumentIdFormula`, `absentGraphHash`, `reservedAuthorityTagPrefix`, `reservedAuthorityTagExact`, `reservedAuthorityTagRule` (exact `emerald` AND any `emerald:*` tag rejected `InvalidArgument` field `/tags`); pending add documentId uses exact formula; add language mapping is unregistered -> `UnsupportedLanguage`, candidate language != `candidateGraph.language` -> `InvalidArgument` field `/language`; `expectedCandidateGraphHash` absent -> `MissingField`, present but not canonical absent hash -> `InvalidArgument` field `/expectedCandidateGraphHash` before lock/engine, stale/conflict state -> `ConflictError`; `ApproveStagedBatchInput` discriminated union is authoritative and GS mirrors exactly; `GitImportStageResult` is the flat sole `import_apply` result (no wrapper shape) with stage dedupe key `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; same key differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending). Git logging ownership is gate -> owning module and stage-refusal logs are emitted by `editor-ui` only with no duplicate producer log; reserved tokens/host paths/root resolution/credentials/source/diff/commit body never enter logs/events; partial export failure logs bounded `writtenCount` and emits bounded `emerald.git.changed` `export-apply` with `changedCount`. Canonical `GitProfileNotFound`/`GitWorktreeDirty`, Git limits, `emerald.git.changed`, faults `git.process`/`git.profile`/`git.conflict`/`git.fs`, vectors `AV-22`/`AV-23`/`AV-24`, and batteries `ATK-E2E-14`/`ATK-E2E-15` are single-sourced; no invented refusal, limit, tool, event, review-port, or profile-port name is introduced.
- **D-19 comment boundary:** `validateReviewComment` accepts absent/empty as `undefined`; non-empty string must be <= `MAX_REVIEW_COMMENT_CHARS` (`OversizeInput`); non-string/oversize/control-only misuse is `InvalidArgument`/`OversizeInput`. `redactReviewCommentForLog(comment)` masks secrets/tokens/cookies/capabilities/source-body/host-path shapes and bounds to `MAX_LOG_DETAIL_CHARS`; it is the only source for the `ReviewComment` event/log copy. `buildReviewAgentFeedback` returns `null` for Approve/Reject without comment, returns `retryRequested: true` for Revise (comment optional), and otherwise returns the intact comment within `MAX_REVIEW_COMMENT_CHARS`; it never uses the redacted log copy. Canonical lifecycle event names are `emerald.review.staged`, `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment`; canonical stage transport event names are `emerald.review.stageRequest` and `emerald.review.stageReply`; unknown event/action/policy/stage-event name is `SchemaMismatch`.
- **D-30 agent work fence closed schema and validation:** `validateAgentFencePolicySnapshot`, `validateAgentFencePolicy`, `validateAgentFenceRequestEnvelope`, `validateAgentFenceIdentity`, `validateAgentFenceContext`, and `validateAgentFenceReviewBinding` validate closed `emerald-agent-fence/1` objects with canonical JSON, `validateProjectPath`, and canonical limits: `policies` <= `MAX_FENCE_POLICIES`; file+derived rules per policy/envelope <= `MAX_FENCE_RULES`; line ranges/sections/declaration selectors per file rule <= `MAX_FENCE_RANGES`; path lists per rule bounded by `MAX_FENCE_RULES`; envelope canonical-JSON UTF-8 bytes and supplied `rawRequestBytes` <= `MAX_FENCE_REQUEST_BYTES`; line ranges 1-based inclusive with `1 <= startLine <= endLine <= MAX_SOURCE_FILE_LINES`; anchors `nodeId` canonical line-node id `^l:[1-9][0-9]{0,8}$` and `textSha256` `^[a-f0-9]{64}$` with distinct start/end; `policyId` bounded opaque id with unique `policyId`; `policyVersion` positive integer; `scopeKind:'blanket'` requires empty `match`, `scopeKind:'principal'` requires non-empty unique `principalIds` and optional non-empty selectors; no role selector exists (agent foundation roles empty); read/write rules require exactly the fields of their `kind` and non-empty lists for `line-ranges`/`declaration-signature`/`section-between-line-anchors`; derived rule optional fields are restricted by `kind` (`factKeyPrefix` for `fact`, canonical `documentType` for `derived-document`, non-empty unique `profileIds` for `test-run`). Non-plain/wrong type -> `InvalidArgument`, missing -> `MissingField`, extra key -> `UnknownField`, bad enum/range -> `ValueOutOfRange`, over limit -> `OversizeInput`, hostile path -> `PathInvalid`, unsupported schema/version -> `SchemaMismatch`. Snapshot validation recomputes digest and verifies `approvedBy`/`approvedAt`; mismatch/missing approval metadata -> `ApprovalRequired` (fail closed). Returned objects are normalized frozen copies; input is never mutated; no helper throws.
- **D-30 digests:** `computeAgentFenceSnapshotDigest` returns `sha256_hex(UTF8(canonicalJsonString({schema,requireFenceForAgents,policies})))` with policies sorted deterministically by `scopeKind` then `policyId`; `policyDigest`, `approvedBy`, and `approvedAt` are excluded so approval metadata changes do not alter it while policy/flag/schema changes do. `computeAgentFenceRequestDigest` returns `sha256_hex(UTF8(canonicalJsonString({schema,files,derived})))` over closed envelope constraints only, excluding `requestId`; both return 64 lowercase hex, reject malformed input with canonical input/contract refusals, and never log input bodies.
- **D-30 policy matching/intersection/narrowing:** `matchesAgentFencePolicy` matches human -> false (humans unfenced), blanket policy with empty `match` -> true for agents, principal policies requiring `principalIds` membership and every present `modules`/`tools`/`origins`/`transports` selector to include the trusted identity value. `resolveAgentFenceContext` validates snapshot (if present) and envelope (if present), resolves applicable layers (all matching blanket and principal policies), and: human -> inactive context; absent snapshot + `requireFenceForAgents=false` + no envelope -> inactive default; `requireFenceForAgents=true` with no applicable operator policy -> `AgentFenceDenied`; agent with no trusted distinct principal/identity while fencing enabled (or non-empty agent roles) -> fail closed; request envelope while an applicable policy has `requestsAllowed` absent/false -> `AgentFenceDenied`; otherwise `validateAgentFenceEnvelopeNarrowing` requires every envelope file rule to be fully contained in every applicable policy layer's granted project/path/prefix and read/write/derived/test-run scope using `intersect*`/`is*Subset` helpers (any ungranted/widened scope -> `AgentFenceDenied`), then produces a frozen `AgentFenceContext` with primary `policyId`/`policyVersion` (principal policy if one matches, else deterministic sorted first), snapshot `policyDigest`, `principalId`, `requestScoped`/`requestDigest`, applicable `policies[]`, and frozen `envelope?`; request-only active fence allowed with strict false. `evaluateAgentFenceFileScope` intersects matching rules across every applied layer (including envelope) with default-deny for no rule, wrong project, or excluded path; inactive context returns `{active:false}`. `evaluateAgentFenceDerivedScope`/`evaluateAgentFenceDerivedScope` enforce explicit derived allow across all layers (fact prefix, derived-document type, test-run profile), and test-run additionally requires `whole` read scope for every closure file; inactive returns `{active:false,allowed:true}`. `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions, every key in it is rejected as `UnknownField` by closed business args, and tests loop every canonical key rather than stale subsets.
- **D-30 path/range/section/signature predicates:** `isAgentFenceProjectPathWithin(path, prefix)` is segment-safe (`path === prefix || path.startsWith(prefix + '/')`), never prefix-of-segment or glob/wildcard; `agentFenceFileRuleMatches` checks `projectId`, exact `paths`, segment-safe `pathPrefixes`, then applies `excludePaths` (exact or descendant on segment boundary); malformed target path -> `PathInvalid`. `intersectAgentFenceReadRules`/`isAgentFenceReadScopeSubset` implement `whole ⊇ line-ranges/declaration-signature ⊇ deny` lattice: `declaration-signature`∩`declaration-signature` keeps selectors satisfying both (ambiguous/empty -> deny); `line-ranges`∩`line-ranges` intersects 1-based inclusive ranges (empty -> deny); `declaration-signature`∩`line-ranges` uses supplied trusted `declarationSpan` resolver to test span containment, otherwise `deny`; `isAgentFenceLineAllowed` returns false for `declaration-signature` (projection helper owns signature span); `agentFenceDeclarationMatches` requires at least one selector field and matches all present fields. `isAgentFenceSectionEqual` compares both anchors; `isAgentFenceSectionWithin` returns true for equal anchors, else requires an `AgentFenceAnchorResolver` that resolves both inner and outer anchors with `status:'resolved'` and strict `outer.start.order < inner.start.order && inner.end.order < outer.end.order` (resolver verifies `textSha256`; missing/ambiguous/mismatch/stale/absent resolver -> false fail-closed, no numeric line fallback); `intersectAgentFenceWriteRules`/`isAgentFenceWriteScopeSubset` apply `whole ⊇ section-between-line-anchors ⊇ deny` and keep only sections within every granted layer; section fences never authorize creating/importing files (requires explicit `write.kind:'whole'`). In owning handlers, missing/ambiguous/deleted/reordered/wrong-kind anchors map to `AgentFenceDenied`; stale anchor `textSha256`/base revision/hash map to existing `ConflictError`; both with zero mutation and no numeric fallback.
- **D-30 review binding and lock:** `toAgentFenceReviewBinding(context)` emits only `{active, policyId?, policyVersion?, policyDigest?, principalId?, requestScoped, requestDigest?}`; inactive context -> `{active:false, requestScoped:false}` with other fields absent; active operator-policy context includes all three policy fields; active request-scoped includes `requestDigest`; never includes file rules, paths, anchors, source, envelope body, approval metadata, policy body, or tokens. `validateAgentFenceReviewBinding` enforces closed fields/consistency (active false forbids other fields; active true requires `principalId`; policy fields present together or absent for request-only; `requestDigest` present iff `requestScoped`; digests 64 hex; version positive integer). `validatePendingReview`/`validateReviewStageRequest` validate optional opaque `fence?: AgentFenceReviewBinding` only; required iff active fence (`opts.requireFence` true or active context, absence -> `MissingField`); when `opts.expectedFence` supplied any mismatch -> `InvalidArgument`; forged/mismatched/malformed binding -> `InvalidArgument`; no `fenceScope`/effective scope snapshot field exists on bus/PendingReview; unfenced/human calls without `fence` retain existing D-19/D-20/D-23/D-24 behavior. `editor-ui` is the sole fence revalidation owner for staging/approval, validating the binding against trusted current policy for the acting-agent principal, re-deriving effective scope from that trusted current-policy provider, and rejecting candidates outside derived scope (`AgentFenceDenied`); GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`). `requireAgentFenceReviewCurrent(binding, current, ctx)` returns `ok(true)` only when binding equals `toAgentFenceReviewBinding(current)` (active/principal/policy/request/digests unchanged); narrowing, revocation, or digest change -> `ConflictError` (editor-ui marks review `stale`, zero authority mutation). Human window-admin D-20 review actions remain unfenced and unchanged and can commit only within current fence, never widen it; bulk approve-all evaluates self-approval per item and never widens.
- **D-30 gate/context/resolver seam:** `ToolInvocation.requestFence?` is the only trusted wrapper/internal-adapter envelope slot (never business args); `PrincipalResolver.resolveFence?(input)` is an optional seam whose concrete implementation is owned by `mcp-contract` and delegates trusted identity extraction + `resolveAgentFenceContext`; `ToolGate.fence`/`ToolContext.fence` are required frozen `AgentFenceContext` values with inactive default (`{active:false,strict:false,requestScoped:false,policies:[]}`) when no policy applies; `ToolGate.invocation`/`ToolContext.invocation` are required D-21 opaque handles never serialized/logged. `ReviewGateMetadata` carries `explicitHumanStaging`, `allowSameHumanApproval`, and `appliesToActions:['approve','approve-all']`. Pre-handler fence refusal makes zero handler/provider/store calls; no new provider port or foundation claim-schema change is introduced (D-05 unchanged).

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
| 15 | D-31 Git authority/fence/profile/root: active-fence Git tool default-deny at mcp-contract gate; unknown/absent/unapproved profile; missing/invalid `profileVersion`; root resolver/handle failure; reserved Git arg keys (full canonical mirror incl `worktree`/`realpath`/`section`) or `AGENT_FENCE_RESERVED_ARG_KEYS` (full canonical mirror incl gate additions) in business args; editor-ui sole fence revalidation for staging/approval; GS/bridge approval fence fields | `AgentFenceDenied` / `GitProfileNotFound` / `MissingField` / `InvalidArgument` / `UnknownField` (zero Git/Store/Graph call) |
| 16 | D-31 Git closed shape/paths/bounds/semantics: non-plain/missing/extra/wrong type; missing guard (`MissingField`) or both/malformed guard (`InvalidArgument`); preview DTO profileId-only/results `profileVersion`/`planHash`/apply previewToken-only; path-like root refs/unsafe branches/commits; `.git`/absolute/traversal paths; over canonical Git limits; preview token expiry/replay/missing binding/drift; preview capacity full (`RateLimited`, evict expired only); import truncated enumeration (`OversizeInput`); dirty/conflicted checkout/export; readOnly mutation; remote/network/submodule operation; post-write digest drift (`ExportMismatch`); malformed Git review candidate/target/sentinel/tags/language/candidateGraph/modify binding/deletion extension or multi-item stage result | `InvalidArgument` / `MissingField` / `UnknownField` / `ValueOutOfRange` / `OversizeInput` / `PathInvalid` / `ReadOnlyProject` / `GitWorktreeDirty` / `OperationUnsupported` / `CascadePreviewRequired` / `RateLimited` / `ExportMismatch` / `ConflictError` / `UnsupportedLanguage` / `GraphInvalid` (zero worktree/Gnosis mutation) |
| 17 | D-31 human staging/self-approval/deletion: missing/invalid/forged required self-approval inputs (`candidateKind`/`actingAgentPrincipalId`/`actingAgentKind`/`delivery`) or untrusted/forged/mismatched `ReviewStageDelivery` provenance; non-canonical explicit-staging tool or non-human/agent/LLM/MCP self-approval; non-approve action or bulk item not evaluated per item; missing live window session; stale/conflict/duplicate/ambiguous manifest/path/document binding; `expectedCandidateGraphHash` closed-input absent (`MissingField`) or non-sentinel (`InvalidArgument` field `/expectedCandidateGraphHash`) before lock/engine, stale/conflict `ConflictError`; engine without atomic batch delete; GS approval fence field | `NotAuthorized` / `SessionRequired` / `MissingField` / `InvalidArgument` / `PathInvalid` / `ConflictError` / `OperationUnsupported` (zero manifest/document mutation; editor-ui sole caller/revalidator; `deleteSourceDocument` orphan path distinct) |

Refusals at any step return before any caller mutation; this library performs no mutation at all. Review staging runs only after step 1 (including AI tier) succeeds, is sent as a correlated `emerald.review.stageRequest` over the event bus, and never mutates authority; `editor-ui` verifies host-stamped `ReviewStageDelivery` metadata (missing/untrusted -> `NotAuthorized`; malformed/forged/mismatched -> `InvalidArgument`; zero staging) and dedupes on `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload -> prior success reply/reviewId; differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending); review action state changes occur only after D-20 authority and shape/limit validation succeed and all required `ReviewSelfApprovalInput` inputs (including `actingAgentPrincipalId` and trusted `delivery`) are present/valid. Review filters and bulk snapshots are validated with the same closed-object/limit rules before any handler applies them; bulk processing order is deterministic `projectId asc, reviewId asc` and bulk approve-all evaluates self-approval per item. D-24 approval only commits through `editor-ui` handler -> `CodeStorePort.approveStagedBatch` using the authoritative `ApproveStagedBatchInput` discriminated union mirrored exactly by GS; D-31 reviewed deletion only commits through the same `editor-ui` human-window-admin handler -> `CodeStorePort.approveStagedDeletion` after closed-input `expectedCandidateGraphHash` validation (absent -> `MissingField`, present non-sentinel -> `InvalidArgument` field `/expectedCandidateGraphHash`, stale/conflict -> `ConflictError`) before lock/engine; no `refactor-cascade` committer exists. D-30 fence resolution/validation (steps 12–14) runs after trusted identity/authority and before any handler dispatch; validation failure or `AgentFenceDenied` makes zero handler/provider/store calls and zero mutation, and fenced review staging/approval locks only opaque `fence?: AgentFenceReviewBinding` per the D-30 rules above (no `fenceScope` field; `editor-ui` re-derives effective scope from trusted current policy) with `editor-ui` sole revalidation owner and GS/bridge approval routes rejecting fence fields (`UnknownField`).

### Git validation order (D-31)

1. **Gate/fence/profile authority:** `mcp-contract` checks tool group/role and active agent fences before any Git/Store/CodeGraph call (`AgentFenceDenied` default-deny for all Git tools under an active fence; human window UI unfenced; no Git-specific fence scope defined). `GitProfileCatalog` resolution: absent/unknown/unapproved -> `GitProfileNotFound` (`info`) zero call; `profileVersion` must be present/bounded (`MissingField`/`InvalidArgument`); `GitProfileRootResolver` resolves opaque refs into non-serializable no-follow `GitRootHandle`/`GitDirHandle` handles (failure -> canonical refusal, no raw root in logs); readOnly profile mutation -> `ReadOnlyProject`. For review staging/approval `editor-ui` is sole fence revalidation owner; GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`).
2. **Closed shape/reserved keys:** closed business args/port requests only; any key in `GIT_RESERVED_ARG_KEYS` (full canonical `contracts.gitManagement.reservedArgKeys` incl. `worktree`/`realpath`/`section`) or `AGENT_FENCE_RESERVED_ARG_KEYS` (full canonical `contracts.agentFence.reservedArgKeys` incl. gate additions) or host-path key -> `UnknownField` with JSON pointer and no echoed value; missing required -> `MissingField`; non-plain/wrong type/extra key -> `InvalidArgument`/`UnknownField`. Closed Git business args are exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId`; previews take only `profileId` and apply inputs only `previewToken` (extra fields -> `UnknownField`). `GitWriteFileInput.guard` missing -> `MissingField`; both variants/malformed/extra -> `InvalidArgument`.
3. **Opaque refs/ids/paths:** `validateGitProfileId`/`validateGitOpaqueRef` reject host-path-shaped/oversized values (no path separators; absolute root never accepted/returned/logged); root handles are non-serializable and never logged/rendered; `validateGitBranchName`/`validateGitCommitSha` enforce safe local grammars (no leading option-like `-`, no `..`, no control/whitespace/path escape); `validateGitWorktreePath` = `validateProjectPath` plus `.git` segment refusal -> `PathInvalid`.
4. **Bounds:** canonical Git limits only (`MAX_GIT_PROFILES`, `MAX_GIT_PROCESS_TIMEOUT_MS`, `MAX_GIT_OUTPUT_BYTES`, `MAX_GIT_STDERR_BYTES`, `MAX_GIT_DIFF_FILES`, `MAX_GIT_DIFF_LINES`, `MAX_GIT_LOG_ENTRIES`, `MAX_GIT_FILES`, `MAX_GIT_BRANCHES`, `MAX_GIT_PATHS_PER_OP`, `MAX_GIT_SYNC_FILES`, `MAX_GIT_PREVIEW_AGE_MS`, `MAX_ACTIVE_GIT_PREVIEWS`, `MAX_GIT_COMMIT_MESSAGE_CHARS`); over -> `OversizeInput` with exact limit key; enum/range/expiry -> `ValueOutOfRange`; preview store full after evicting expired only -> `RateLimited` subject `git-preview-store` (never evict live); truncated enumeration before delete classification -> `OversizeInput` zero staging.
5. **Semantics/state:** local-only unsupported operations -> `OperationUnsupported`; dirty/conflicted/untracked checkout/branch switch/export -> `GitWorktreeDirty` (`warn`); guard mismatch -> `ConflictError` zero target write; export apply post-write digest verification mismatch -> `ExportMismatch` zero Gnosis mutation; preview/apply drift/hash/absence/revision/graph-hash/profileVersion mismatch/expired token -> `ConflictError` zero writes/Gnosis mutation; malformed token shape -> `InvalidArgument`; unknown/consumed/replayed token -> `CascadePreviewRequired`; token record expected binding (issuer/kind/profile/project/profileVersion/planHash/fence) validated and consumed atomically before revalidation; duplicate/inconsistent plan/candidate/target -> `InvalidArgument`/`ValueOutOfRange`; stage reply refusals propagate canonical `Refusal`; `GitChangedEvent` only mutation operations `stage`/`unstage`/`commit`/`checkout`/`export-apply` with `changedCount?`.
6. **Review/deletion extensions:** legacy `ReviewTarget` without `changeKind` validates exactly as D-19; `changeKind` optional closed `modify`/`add`/`delete` with compatible `priorState`; add targets require exact canonical `GIT_PENDING_DOCUMENT_ID_FORMULA` `pending-<sha256(projectId:path).slice(0,24)>` documentId, baseRevision 0, `priorState:'absent'`, `graphHash:GIT_ABSENT_GRAPH_HASH`, candidate candidateGraphHash, `path`, and forbid `manifestBaseRevision`; delete requires `priorState:'existing'`, `path`, delete-only `manifestBaseRevision`, and `candidateGraphHash:GIT_ABSENT_GRAPH_HASH`; modify requires existing real documentId/path/revision/hash and no `manifestBaseRevision`; mismatched sentinels/forbidden extra fields -> `InvalidArgument`/`ValueOutOfRange`/`UnknownField`/`MissingField`/`PathInvalid`. `GitReviewCandidate` closes candidate kinds `git-import-modify`/`git-import-add`/`git-import-delete`; add candidate tags reject exact `emerald` and any `emerald:*` tag (`GIT_AUTHORITY_TAG_EXACT`/`GIT_AUTHORITY_TAG_PREFIX`, canonical `GIT_AUTHORITY_TAG_RULE`; `InvalidArgument` field `/tags`), language must be registered (`UnsupportedLanguage`) and equal `candidateGraph.language` (else `InvalidArgument` field `/language`, not `SchemaMismatch`), candidateGraph must be valid `SourceFileGraph` with matching hash (`GraphInvalid`/`InvalidArgument`); modify approval uses authoritative `ApproveStagedBatchInput` discriminated union (GS mirrors exactly) and revalidates unique manifest path/documentId binding and preserves committed title/tags (`ConflictError` zero mutation on drift); delete candidate `candidateGraphHash:GIT_ABSENT_GRAPH_HASH`. `validateGitReviewStageRequest` + `validateReviewTargetsForGitCandidate` enforce homogeneous target/candidate pairing; `validateGitImportStageResult` enforces flat bounded multi-item shape (sole `import_apply` result); `validateApproveStagedDeletionInput`/`validateStagedDeletionReceipt` validate reviewed deletion input/receipt, with `expectedCandidateGraphHash` closed-input validated before lock/engine (absent -> `MissingField`; present but not canonical absent graph hash -> `InvalidArgument` field `/expectedCandidateGraphHash`; stale/conflict state -> `ConflictError`) and `deleted:true`; engine without one atomic batch delete -> `OperationUnsupported` zero mutation; stale/conflict/duplicate/ambiguous binding -> `ConflictError` zero mutation; stage idempotency key `(tool, correlationId, requestId, canonicalPayloadHash)` returns prior success reply/reviewId for same key+same payload and `InvalidArgument` zero staging/no duplicate pending for differing canonical payload hash.
7. **Human self-approval:** `requireReviewActionAuthority` base D-20 checks (window admin human live session) unchanged; same-principal self-approval allowed only when all required `selfApproval` inputs satisfy `evaluateHumanSelfApproval`: verified trusted human-origin host-stamped `ReviewStageDelivery` provenance (`principalKind:'human'`, `transport:'window'`, admin role, live `sessionId`, `origin:'human'`, `verified:true`; never InvocationHandle), `approve` or per-item `approve-all` action, canonical explicit-staging tool, Git candidate kind, human acting agent, required `candidateKind`/`actingAgentPrincipalId`/`actingAgentKind`/`delivery` present/valid with matching principal, and canonical `ALLOW_SAME_HUMAN_APPROVAL`; missing/invalid/forged inputs -> `NotAuthorized`; bulk approve-all evaluates self-approval per item; otherwise `NotAuthorized`; agent/LLM/MCP self-approval denied; fence binding only (`fence?: AgentFenceReviewBinding`; no `fenceScope` field exists), `editor-ui` sole fence revalidation owner re-deriving scope from trusted current policy, GS rejects fence fields.

Refusals at any step return before any caller mutation.

## 4. Log contract

Record emitted on each refusal by the owning boundary through `emitRefusal`: `level` (from canonical refusal), `subsystem`, `event`, `operation`, `refusal`, `correlationId`, `at`, plus `subject`, `field`, `detail`, `requestId`, `actor` when present. `detail` bounded to `MAX_LOG_DETAIL_CHARS` after redaction. Never log secrets/tokens/cookies/capabilities/authorization headers, request bodies, source text, raw host paths, or stack traces. `InternalError` detail is at most "internal failure" plus correlation id. Refusals added by rulings use canonical metadata: `AiTierDenied` (`warn`), `Unauthenticated` (`warn`), `UnknownField` (`warn`), `UnsupportedLanguage` (`warn`), `UnresolvedReference` (`warn`), `ExportFailed` (`error`), `ExportMismatch` (`error`), `SessionRequired` (`warn`), `NotAuthorized` (`warn`), `ConflictError` (`warn`), `InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid` (`warn`).

Agent fence refusals emit exactly one structured record at the owning boundary through `emitRefusal`: `AgentFenceDenied` (`warn`), `ApprovalRequired` (`warn`), `SchemaMismatch` (`error`), input refusals (`warn`), or `ConflictError` (`warn`) from canonical metadata; records carry `correlationId`/`requestId`, trusted actor principal id (never token), bounded opaque `policyId`/64-hex digest `subject` where applicable, `field` JSON pointer/key only for malformed input (never value), and generic bounded `detail`. Never log source text, excluded paths/sections/anchors/ranges, raw host paths, policy/envelope body, candidate payloads, tokens/capability material, or stack traces; reserved fence arg keys are `warn` `UnknownField` with pointer and no echoed value. Fence refusal logging does not duplicate records across gate/handler/bridge boundaries; sink failure is contained.

Review events follow the structured-log schema: `emerald.review.staged` (`{reviewId, origin, actor, tool, targets, highlights}`, no source text/secret), `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment` (`{reviewId, action, comment, actingAgent, target, at}`). For a non-empty comment on any action, the event/log copy is produced by `redactReviewCommentForLog` (secrets/tokens/cookies/capabilities/source bodies masked or omitted; secret-shaped substrings and host paths redacted; bounded to `MAX_LOG_DETAIL_CHARS`). The acting agent feedback path is separate (`ReviewAgentFeedback`) and carries the comment intact within `MAX_REVIEW_COMMENT_CHARS`; it is never populated from the redacted log copy. Approve/Reject without comment emit no `emerald.review.comment` and no agent feedback; Revise always emits an agent retry ping (`retryRequested: true`) with comment only when supplied. Review refusal logs use the trusted `correlationId`, never echo comment or source content in `detail`, and drop all forbidden log keys. Event-bus stage transport events `emerald.review.stageRequest`/`emerald.review.stageReply` carry closed validated payloads with correlation ids only on the private bus and carry only opaque `fence?: AgentFenceReviewBinding` when active (no `fenceScope`/effective scope rules/paths/anchors/policy body and no `InvocationHandle`); host-stamped `ReviewStageDelivery` metadata is verified separately and never carries/retains `InvocationHandle`; their logs/refusal records never include raw candidate source, capability material, tokens, cookies, or raw host paths (bounded candidate bytes are transported on the bus, never logged). D-21/D-22 capability/control-channel values are always redacted and never included in `subject`/`detail`.

Git logging/redaction (D-31): `GitProfileNotFound` emits canonical `info` (`subject` bounded opaque `profileId`), `GitWorktreeDirty` emits canonical `warn`, `ExportMismatch` emits canonical `error`, `ProviderError`/`RateLimited`/`CascadePreviewRequired`/input/authority/conflict/fence/extension refusals use canonical refusal metadata; exactly one structured record at the owning boundary with `level`, `subsystem`, `event`, `operation`, `refusal`, `correlationId`, `requestId?`, bounded opaque `profileId`/hash `subject`, `field` pointer/key only, and generic bounded `detail`; partial export failure after >=1 written file logs bounded `writtenCount` and emits bounded `emerald.git.changed` `export-apply` with `changedCount`, refusal `ExportMismatch`/`ProviderError` carries no success receipt, and clients refresh worktree status after any `export_apply` refusal. Logging ownership for Git is gate -> owning module and stage-refusal logs are emitted by `editor-ui` only with no duplicate producer log. Never log raw host paths/absolute worktree roots/opaque root resolution/resolved handles, child-process stderr/argv/env, credentials/remotes/urls, source text, diff body, commit message/body, candidate payload, preview token, or stack trace. `emerald.git.changed` event payload is metadata-only `{event, profileId, projectId, operation, headCommit?, changedCount?, correlationId, requestId?, at}` for mutation operations `stage`/`unstage`/`commit`/`checkout`/`export-apply` only (including partial export failure after >=1 written file), with no host path/source/diff/commit body/credentials; bounded structured `diff` tool output is returned only to the authorized caller and never logged. `emitRefusal` redaction (`redactDetail`) masks path/secret shapes, drops forbidden keys, and bounds `detail` to `MAX_LOG_DETAIL_CHARS`; `git.process`/`git.profile`/`git.conflict`/`git.fs` faults remain owned by `git-management` and map to existing canonical refusals with redacted detail.

## 5. Happy and malformed behavior

- Happy: normalized copies returned; input never mutated; deterministic canonical JSON; valid AI tier at/above `minAiTier` passes; valid `TransportContext`/`InvocationHandle`/`ServiceRequestOptions` separate from business args pass; valid signed `CapabilityClaims` and authenticated `BridgeControlMessage` key/revocation lifecycle pass with `Authorship` derived via `mapAuthorship`; D-04 wire round-trip keeps base kinds and ontology annotations separate; D-07 export result shape valid; D-10/D-12 ports accept declared test/language contracts; D-19/D-20/D-23/D-24 review fixtures produce valid `PendingReview`/`ReviewTarget`/`ReviewHighlight`/`ReviewStageResult`/`ReviewStageRequest`/`ReviewStageReply`/`ReviewStageDelivery`/`ReviewFilter`/`ReviewBulkSnapshot`/`ReviewComment`/`ReviewAgentFeedback` with trusted `ChangeOrigin` (incl `human` route), `IdSequence.review`, window admin (Emerald Operator authority) human authority, event-bus correlated staging with host-stamped delivery verification and `(tool, correlationId, requestId, canonicalPayloadHash)` dedupe creates zero authority, `pending -> stale` tombstone retains metadata with `candidateChange: null` and refuses late actions `ConflictError`, D-24 approval only through `approveStagedBatch` (authoritative `ApproveStagedBatchInput` discriminated union), comment log copy redacted/bounded and agent feedback intact/bounded, and review policy/events match canonical JSON; D-30 valid snapshot/policies/envelope/context/identity/binding fixtures validate, deterministic digests match canonical JSON SHA-256, narrowing intersection resolves frozen context, segment-safe path/read/write/section/signature/derived/test-run predicates and review-currentness helpers behave, inactive default context is returned when no policy applies, human calls remain unfenced, and fenced review binding round-trips with only opaque `fence` on bus/pending (no `fenceScope`).
- Malformed: no throw; refusal with correlation id; canonical log emitted once by caller; no partial normalized output; `AiTierDenied`/`Unauthenticated`/`UnknownField`/`UnsupportedLanguage`/`UnresolvedReference`/`ExportMismatch`/`ProviderError` returned without mutation or engine call; malformed/expired/replayed/revoked capability or control-channel state -> `Unauthenticated` zero engine call; review malformed inputs return `UnknownField`/`InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid`/`SessionRequired`/`NotAuthorized`/`ConflictError`/`SchemaMismatch` with no review/authority state change and no secret/source leakage; missing/untrusted `ReviewStageDelivery` -> `NotAuthorized`, malformed/forged/mismatched delivery -> `InvalidArgument`, same stage dedupe key with differing canonical payload hash -> `InvalidArgument`, all with zero staging/no duplicate pending; malformed/uncorrelated stage request/reply never stages and never mutates authority; D-30 malformed/unknown-schema policies/envelopes return `SchemaMismatch`/input refusals, digest/approval mismatch `ApprovalRequired`, strict missing/malformed/missing-identity/disallowed-envelope/widening/default-deny/section/derived/test-run denials `AgentFenceDenied` (or `ConflictError` for stale anchor/base or narrowed/revoked review binding; missing/ambiguous/deleted/reordered anchors use `AgentFenceDenied`), reserved args `UnknownField`, with zero handler/provider/store calls, zero mutation, and redacted logs.
- D-31 Git happy/malformed: happy closed Git profile summary/record (`profileVersion`, opaque root refs, no host paths), `GitProfileRootResolver.resolve`/`resolveSnapshot` non-serializable handles with atomic duplicate/overlap rejection `GitProfileNotFound`, all 11 `GitPort` operation request/result fixtures, bounded status/diff/log/branches/list/read/write shapes, `GitWriteGuard` absent|sha256 required union, per-file atomic writes, export/import preview/apply tool-facing DTOs (`profileId` only / `profileVersion`/`planHash` / `previewToken` only), flat authoritative `GitImportStageResult` only (no wrapper shape), CSPRNG single-use token record binding issuer/kind/profile/project/profileVersion/planHash/fence and consume-before-revalidation, preview capacity evict-expired-only else `RateLimited`, extended conflict/classification unions, post-write digest `ExportMismatch`/partial failure after >=1 written file with bounded `emerald.git.changed` `export-apply` `changedCount` and bounded `writtenCount` log/`ExportMismatch`/`ProviderError` no success receipt/client worktree refresh, truncated enumeration `OversizeInput`, closed Git review candidate kinds with exact canonical sentinel/tag mirrors (`emerald` exact and `emerald:*` -> `InvalidArgument` field `/tags`; language unregistered `UnsupportedLanguage` and mismatch `InvalidArgument` field `/language`)/candidateGraph rules/modify manifest binding+title/tags preservation/delete `expectedCandidateGraphHash` closed-input validation before lock/engine atomic-only `OperationUnsupported`, multi-item `GitImportStageResult` with dedupe key `(tool, correlationId, requestId, canonicalPayloadHash)`, `StagedDeletionReceipt.deleted:true`, `GitChangedEvent` mutation ops + `changedCount`, explicit human staging with host-stamped `ReviewStageDelivery` provenance/required self-approval inputs (`candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, `delivery`)/bulk approve-all per item, authoritative `ApproveStagedBatchInput` discriminated union mirrored by GS, full canonical reserved-key mirrors, editor-ui sole fence revalidation with GS rejecting fence fields, and canonical drift checks validate/behave; malformed Git inputs return canonical `UnknownField`/`MissingField`/`InvalidArgument`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid`/`ReadOnlyProject`/`GitWorktreeDirty`/`OperationUnsupported`/`ExportMismatch`/`ProviderError`/`CascadePreviewRequired`/`RateLimited`/`ConflictError`/`NotAuthorized`/`SessionRequired`/`GitProfileNotFound`/`AgentFenceDenied`/`UnsupportedLanguage`/`GraphInvalid`/`SchemaMismatch` as mapped with zero mutation, no throw, and no host path/credential/stderr/source/diff/commit body leakage.
- Relevant vectors: `AV-01`, `AV-02`, `AV-03`, `AV-05`, `AV-08`, `AV-09`, `AV-10`, `AV-11`, `AV-13`, `AV-14`, `AV-16`, `AV-17`, `AV-19`, `AV-20`, `AV-21`, `AV-22`, `AV-23`, `AV-24` (batteries `ATK-E2E-13`, `ATK-E2E-14`, `ATK-E2E-15`).

## 6. Dependencies

Consumes only canonical JSON. No sibling modules.


- `CodeStorePort.getFencedFileDocument(input: GetFileInput): Promise<Outcome<FencedProjectionView>>` (optional D-30 fenced projection read; bridge authoritative, fail closed if unsupported).
- `GitPort` is implemented by `git-management` and declared here; `GitProfileCatalog`/`GitProfileRootResolver` are injected trusted operator-profile/root seams (not canonical provider ports); `CodeStorePort.approveStagedDeletion` is implemented by `gnosis-store`, called only by `editor-ui` human-window-admin review handler; `deleteSourceDocument` stays optional orphan compensation. No review provider port or Git-profile provider port is added; canonical provider port set adds only `GitPort` (D-31).


- **D-30 effective digest and review scope:** `AgentFenceContext.fenceDigest` is `sha256_hex(UTF8(canonicalJsonString({policyDigest, requestDigest: requestDigest ?? null})))` and partitions caches; `ReviewStageRequest`/`PendingReview` carry only opaque non-secret `fence?: AgentFenceReviewBinding` (required iff active fence; absent for unfenced/human); reply carries no fence binding; no `fenceScope`/effective scope snapshot, effective scope rules, excluded paths, anchors, or policy body exists on the event bus or in `PendingReview`. `editor-ui` is the sole fence revalidation owner and re-derives/validates effective scope against a trusted current-policy provider for the acting-agent principal before staging/approval; missing required binding `MissingField`, malformed/forged/mismatched binding `InvalidArgument`, candidate outside derived scope `AgentFenceDenied`, policy narrowing/revocation/digest change `ConflictError`; GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`).
- **D-30 projection and query rule:** `FencedProjectionView` is the shared closed projection shape (`projection:'fenced-graph-projection'`, nonAuthoritative, sourceSchema, file, mode, lines, fragments, tokens, declarations, fenceDigest/projectionHash) exported by shared-contracts and returned by optional `CodeStorePort.getFencedFileDocument`; code-graph's `FencedGraphProjection` aliases it. Baseline adds no scoped query predicate to `CodeStorePort.query`: subset-fenced semantic search refuses `AgentFenceDenied` before store/provider; whole-project readable fences may use existing query.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
