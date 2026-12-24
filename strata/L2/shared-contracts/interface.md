# Shared Contracts — Interface

- **Subdivision:** `shared-contracts` · **Prefix:** `SC` · **Status:** DRAFT.
- **Purpose:** one pure, dependency-free contract boundary for Emerald types, validation, structured refusals/logging, canonical limits/IDs, AI tier gating, review staging/action/filter contracts, optional agent work fences, transport context, and provider ports. No persistence, UI, parser, or provider implementation lives here.
- **Ruled decisions applied:** `Ruled decision D-04` (per-file Gnosis documents and ontology annotations), `Ruled decision D-07` (export compiler and Gnosis rejected export request), `Ruled decision D-09` (four AI permission tiers and `AiTierDenied`), `Ruled decision D-10` (distinct `emerald-tests` module), `Ruled decision D-12` (TypeScript/JavaScript first plus separate language adapter modules), `Ruled decision D-17` (host capability and bridge fail-closed; FR-FOUNDATION-01), `Ruled decision D-18` (transport context outside business args), `Ruled decision D-19` (Review Required staging, comments, pane filters/bulk scope), `Ruled decision D-20` (review actions restricted to authenticated window admin (Emerald Operator authority) human sessions), `Ruled decision D-21` (Option A trusted invocation context: opaque `InvocationHandle` + per-call signed capability), `Ruled decision D-22` (Option A authenticated host→bridge control channel for key rotation/revocation + short-lived per-call capabilities), `Ruled decision D-23` (Option B event-bus correlated review staging; no review provider port), `Ruled decision D-24` (Option A `editor-ui` review handler as sole staged approver via `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer), `Ruled decision D-30` (optional agent work fences: closed `emerald-agent-fence/1` policy/envelope model, intersection-only effective fence, default-deny projection/section scopes, review binding lock; FR-EMERALD-02), `Ruled decision D-31` (Git management pane: `GitPort`, operator Git profile catalog, local Git sync contracts, homogeneous staged review items and reviewed committed-source deletion, explicit human-origin staging allowance; FR-EMERALD-03).

## 1. Provides

- Core result/refusal types: `Outcome<T>`, `Refusal`, `ValidationIssue`, `CorrelationContext`, `TransportContext`, `ReviewStageDelivery` (closed host-stamped delivery metadata; the host verifies `InvocationHandle` internally and stamps `producerModule`/`principalId`/`transport`/`principalKind`/`roles`/`sessionId?`/`origin`/`verified:true`; never carries or retains `InvocationHandle` across modules), and D-21 `InvocationHandle`/`ServiceRequestOptions`/`CapabilityClaims` plus D-22 `BridgeControlMessage`.
- Structured log record shape and redaction helper used at every boundary, including deterministic path-shape masking and structured detail whitelisting.
- Pure validators: closed objects, strings, ids, project-relative paths, bounded arrays/JSON payloads, canonical JSON serialization (reject prototype-polluting keys, duplicate keys, lone surrogates, non-finite numbers).
- AI permission tier model and gate helper (`AiTier`, canonical ascending order, `requireAiTier` -> `AiTierDenied`) matching canonical `aiTiers` and `toolCatalog[].minAiTier`.
- Review Required contract types and pure validators: `ChangeOrigin` (`llm`/`mcp`/`human`), `PendingReview` (`priorState: 'existing' | 'absent'`; stale tombstone lifecycle), unified `ReviewTarget`/`ReviewHighlightRange`/`ReviewHighlight`, `ReviewStageResult`, `ReviewStageRequest`/`ReviewStageReply` for canonical event-bus staging events `emerald.review.stageRequest`/`emerald.review.stageReply`, `PendingReviewStatus`, `ReviewFilter`, `ReviewBulkSnapshot` (bulk ordering `projectId asc, reviewId asc`), `ReviewAction`/`ReviewBulkAction`/`ReviewComment`, `ReviewAgentFeedback`, `ReviewPolicy`, canonical `ReviewEventName` and `ReviewStageEventName` values, review comment redaction/feedback helper (`redactReviewCommentForLog`, `buildReviewAgentFeedback`), stage request/reply/result validators, and D-20 review action authority helper (`requireReviewActionAuthority`). D-31 extends `ReviewTarget` with closed optional change/item-kind `changeKind` (`modify`/`add`/`delete`), delete-only `manifestBaseRevision`, exact synthetic add `GIT_PENDING_DOCUMENT_ID_FORMULA` documentId (`pending-<sha256(projectId:path).slice(0,24)>`)/baseRevision 0/`GIT_ABSENT_GRAPH_HASH` sentinel, delete `candidateGraphHash` absent sentinel, adds closed `ReviewStageDelivery` trusted host-stamped delivery metadata (`producerModule`/`principalId`/`transport`/`principalKind`/`roles`/`sessionId?`/`origin`/`verified:true`; never carries/retains `InvocationHandle` across modules, D-21), adds closed Git review candidate kinds (`git-import-modify`, `git-import-add`, `git-import-delete`), rejects both exact `emerald` and any `emerald:*` reserved authority tag on add candidates (`InvalidArgument` field `/tags`), maps unregistered language to `UnsupportedLanguage` and candidate language mismatch to `InvalidArgument` field `/language`, exposes flat authoritative `GitImportStageResult` as the sole `import_apply` result (no wrapper shape), and provides `GitReviewCandidate` validation helpers and constants/validators aligned to canonical `reviewPolicy.explicitHumanStaging` (`emerald.git.import_apply` always staged; a human window admin may approve their own human-origin staged Git import for `approve` or per-item `approve-all` only when `evaluateHumanSelfApproval` receives all required inputs including `actingAgentPrincipalId`/`actingAgentKind`/trusted `ReviewStageDelivery`; missing/invalid/forged self-approval inputs fail closed `NotAuthorized`; trusted delivery provenance is verified by `editor-ui`; agent/LLM/MCP self-approval remains denied); existing unfenced review validation/behavior and D-30 opaque `fence?: AgentFenceReviewBinding` semantics are preserved (no `fenceScope`/effective scope snapshot or effective scope rules/paths/anchors/policy body exists on the event bus or in `PendingReview`; `editor-ui` re-derives/validates effective scope from the trusted current-policy provider), `editor-ui` is sole fence revalidation owner for staging/approval while GS/bridge approval routes reject fence fields (`UnknownField`), and no review port is added. Pending review storage itself is owned by `editor-ui` and is non-authoritative; no review-storage/staging provider port exists (D-23).
- D-30 optional agent work fence contract: closed `emerald-agent-fence/1` types `AgentFencePolicySnapshot`, `AgentFencePolicy`, `AgentFenceIdentityMatch`, `AgentFenceFileRule`, `AgentFenceReadMode`, `AgentFenceWriteMode`, `AgentFenceLineRange`, `AgentFenceLineAnchor`, `AgentFenceSection`, `AgentFenceDeclarationSelector`, `AgentFenceDerivedRule`, `AgentFenceRequestEnvelope`, `AgentFenceIdentity`, `AgentFenceContext`, `AgentFenceAnchorResolver`, and non-secret `AgentFenceReviewBinding`; pure validators for snapshot/policy/envelope/context/identity/binding, deterministic snapshot and request-envelope digests, intersection evaluator (blanket ∩ principal ∩ request-scoped, narrowing only), path matching (project-relative segment-safe exact/prefix/exclude), read/write/section/signature/derived/test-run predicates, and review-binding comparison helpers. Fence contract fields are added to shared `PendingReview`/`ReviewStageRequest` (only opaque non-secret optional `fence?: AgentFenceReviewBinding`, required iff active fence; no `fenceScope`/effective scope snapshot or effective scope rules/paths/anchors/policy body exists on the bus or in `PendingReview`), `ToolInvocation` (optional trusted `requestFence`), `ToolGate`/`ToolContext` (required `fence` with inactive default and required D-21 `invocation`), and an optional `PrincipalResolver.resolveFence` seam (concrete resolver owned by `mcp-contract`). `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions and tests loop every canonical key; `editor-ui` is sole fence revalidation owner for review staging/approval and re-derives/validates effective scope from the trusted current-policy provider while GS/bridge approval routes reject fence fields (`UnknownField`). No new provider port is added (D-05 unchanged); canonical `agentFence` is the single source for schema, modes, derived kinds, digest rule, refusal `AgentFenceDenied`, and limits `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`.
- D-31 Git management shared contracts: closed `GitProfileSummary`, `GitProfileRecord` (opaque `worktreeRootRef`/optional `gitDirRef` resolved only through injected `GitProfileRootResolver.resolve`/`resolveSnapshot` into non-serializable no-follow handles, allowed path prefixes/extensions/exclusions, readOnly, optional operator commit author, approval metadata, and `profileVersion`; no host paths, remotes, or credentials), injected trusted `GitProfileCatalog` seam (not a canonical provider port), `GitPort` provider port with closed request/result/validator types for canonical operations `status`, `diff`, `log`, `branches`, `stage`, `unstage`, `commit`, `checkout`, `listFiles`, `readFile`, `writeFile` (bounded diff/log/status/branch/list/read/write shapes by canonical Git limits; project-relative `.git`-free worktree paths only; no host paths), sync preview/apply request/result shapes, single-use preview token/expiry bounds, closed Git review candidate kinds and flat authoritative `GitImportStageResult`, `GitChangedEvent` metadata-only shape narrowed to mutation operations with optional `changedCount`/`headCommit`, per-file `GitWriteGuard` closed union and post-write digest verification (`ExportMismatch` on drift; no global multi-file atomicity; partial failure after >=1 written file emits bounded `emerald.git.changed` `export-apply` with `changedCount`, logs bounded `writtenCount`, refusals `ExportMismatch`/`ProviderError` carry no success receipt, and clients refresh worktree status after any `export_apply` refusal), preview inputs taking only `profileId` with results exposing `profileVersion`/`planHash`, apply inputs taking only `previewToken` whose single-use CSPRNG token record binds issuer/kind/profile/project/profileVersion/planHash/fence and is consumed before revalidation (capacity evicts expired only else `RateLimited`), extended `GitSyncConflict`/`GitImportClassification`, canonical sentinel/authority-tag constants and validators mirroring `gitManagement.pendingDocumentIdPrefix`, `pendingDocumentIdFormula`, `absentGraphHash`, `reservedAuthorityTagPrefix`, `reservedAuthorityTagExact`, and `reservedAuthorityTagRule` (exact `emerald` OR any `emerald:*` tag rejected `InvalidArgument` field `/tags`), exact pending documentId formula validation, language mapping (unregistered -> `UnsupportedLanguage`; candidate language != `candidateGraph.language` -> `InvalidArgument` field `/language`), `expectedCandidateGraphHash` closed-input validation (absent -> `MissingField`; present but not canonical absent hash -> `InvalidArgument` field `/expectedCandidateGraphHash` before lock/engine; stale/conflict state -> `ConflictError`), and full single-source reserved-key mirrors: `GIT_RESERVED_ARG_KEYS` = canonical `contracts.gitManagement.reservedArgKeys` (incl. worktree/realpath/section) and `AGENT_FENCE_RESERVED_ARG_KEYS` = canonical `contracts.agentFence.reservedArgKeys` (incl. gate additions); Git business args are exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId`, and never reserved `paths`/`scope`. `ApproveStagedBatchInput` discriminated union is authoritative and GS mirrors its closed variants/fields exactly. Canonical refusals `GitProfileNotFound` and `GitWorktreeDirty` and canonical limits `MAX_GIT_PROFILES`, `MAX_GIT_PROCESS_TIMEOUT_MS`, `MAX_GIT_OUTPUT_BYTES`, `MAX_GIT_STDERR_BYTES`, `MAX_GIT_DIFF_FILES`, `MAX_GIT_DIFF_LINES`, `MAX_GIT_LOG_ENTRIES`, `MAX_GIT_FILES`, `MAX_GIT_BRANCHES`, `MAX_GIT_PATHS_PER_OP`, `MAX_GIT_SYNC_FILES`, `MAX_GIT_PREVIEW_AGE_MS`, `MAX_ACTIVE_GIT_PREVIEWS`, `MAX_GIT_COMMIT_MESSAGE_CHARS` are the single source; no invented refusal or limit names are used.
- Graph/wire contract types that keep base Gnosis node kinds (`Content`) distinct from capital-first ontology annotation types (`Block`, `Line`, `Declaration`, `Invocation`), and the D-07 `CompiledExport` result shape (`text`, `sha256`, `lineCount`, `revision`).
- Provider port interfaces consumed by modules: `CodeStorePort`, `CodeGraphPort`, `ProjectFsPort`, `EmbeddingPort`, `AttributionPort`, `TestRunnerPort`, `ToolCatalogPort`, `GitPort`, plus `ClockPort`, `IdPort`, `IdKind`/`IdSequence` including the `review` kind; every operation listed in canonical `providerPorts` is present on its port. `CodeStorePort.approveStagedBatch` is the sole staged-approval commit path (D-24); `CodeStorePort.approveStagedDeletion` is the sole reviewed committed-source deletion commit path (D-24/D-31) called only by the `editor-ui` human-window-admin review handler; `deleteSourceDocument` remains optional orphan compensation for an uncommitted failed-import orphan and is never reused for committed source deletion. No review provider port or Git-profile provider port is added to the canonical provider-port set.
- Canonical reference loaders/types generated from `strata/canonical/*.json` (runtime copies are compile-time constants; docs generator is the prose view).

## 2. Consumes

Only `strata/canonical/*.json` as the single source for refusal names, limits, AI tiers, tool names, layout ids, faults, attack vectors, D-30 agent-fence schema/modes/derived scopes/digest rule (`contracts.agentFence`), D-31 Git management contracts (`contracts.gitManagement`, `providerPorts[GitPort]`, canonical `emerald-git` tools/event, `reviewPolicy.explicitHumanStaging`, Git limits/refusals/faults/vectors/battery). It consumes no sibling implementation. `GIT_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.gitManagement.reservedArgKeys` (including `worktree`/`realpath`/`section`) and `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions, each as a single source; canonical `agentFence.reservedArgKeys` remains fail-closed and Git business args use `worktreePaths` for path lists (closed business args exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId`).

## 3. Public surface (planned types)

```ts
export type Outcome<T> =
  | { ok: true; value: T }
  | { ok: false; refusal: Refusal }

export interface Refusal {
  name: RefusalName                 // canonical refusal name
  subject?: string                  // bounded id/hash, never raw secret/source
  field?: string                    // JSON pointer or field name
  detail?: string                   // redacted, <= MAX_LOG_DETAIL_CHARS
  correlationId: string
}

export interface LogRecord {
  level: 'debug' | 'info' | 'warn' | 'error'
  subsystem: SubsystemName
  event: string
  operation: string
  refusal?: RefusalName
  correlationId: string
  requestId?: string
  actor?: string                    // principal id, never token
  subject?: string
  field?: string
  detail?: string                   // redacted
  at: string                        // ISO-8601 UTC from ClockPort
}

export type IdKind = 'document' | 'project' | 'correlation' | 'request' | 'preview' | 'review'
export const ID_KINDS: readonly IdKind[]          // includes 'review' (D-19/D-20)
export interface ClockPort { now(): string }
export interface IdPort { mint(kind: IdKind): string }
export interface IdSequence {                     // deterministic per-kind fixture queues; includes review
  readonly document: readonly string[]
  readonly project: readonly string[]
  readonly correlation: readonly string[]
  readonly request: readonly string[]
  readonly preview: readonly string[]
  readonly review: readonly string[]
}

export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
export const AI_TIER_ORDER: readonly AiTier[]                 // none < non-generative < non-code < full
export function validateAiTier(value: unknown, ctx: CorrelationContext): Outcome<AiTier>
export function requireAiTier(configured: unknown, required: AiTier | null | undefined, ctx: CorrelationContext): Outcome<true>

export type Authorship = 'Agent' | 'Operator' | 'User'
// Canonical single table (source: canonical contracts.authorshipMapping; no duplicated prose):
// roles is foundation role set {admin,user,guest}; precedence admin>user>guest; operator is NOT a signed foundation role
// agent/[]/stdio|http->Agent (kind=agent; roles empty; non-empty roles refused; mutation allowed)
// human/admin/stdio|window|http->Operator (mutation allowed)
// human/user/http|window->User (mutation allowed)
// human/guest/http|window->User (read-only; guest mutation refused)
// omitted combination -> tool gate NotAuthorized / bridge Unauthenticated
export function mapAuthorship(principal: { kind: 'human' | 'agent'; roles: readonly string[]; transport: string }): Outcome<Authorship>

export type ChangeOrigin = 'llm' | 'mcp' | 'human'
export function validateChangeOrigin(value: unknown, ctx: CorrelationContext): Outcome<ChangeOrigin>
export function shouldStageForReview(policy: ReviewPolicy, origin: ChangeOrigin, tool: string): Outcome<boolean>
  // D-31: canonical explicitHumanStaging tools (emerald.git.import_apply) always return true regardless of reviewRequired/origin; existing llm/mcp gating and human-direct false behavior are preserved otherwise

export type PendingReviewStatus = 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
export type ReviewAction = 'approve' | 'revise' | 'reject'
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export type ReviewFilterField = 'agent' | 'tool' | 'subdirectory' | 'origin' | 'targetDocument' | 'status' | 'timeRange' | 'metadataSearch'
export type ReviewMetadataField = 'reviewId' | 'origin' | 'agent' | 'tool' | 'documentId' | 'path' | 'status' | 'createdAt'
export type ReviewEventName =
  | 'emerald.review.staged'
  | 'emerald.review.approved'
  | 'emerald.review.rejected'
  | 'emerald.review.revise'
  | 'emerald.review.comment'
export const REVIEW_EVENT_NAMES: readonly ReviewEventName[]
export type ReviewStageEventName =
  | 'emerald.review.stageRequest'
  | 'emerald.review.stageReply'
export const REVIEW_STAGE_EVENT_NAMES: readonly ReviewStageEventName[]

export interface ReviewHighlightRange {
  startLine: number
  endLine: number
}
export interface ReviewHighlight {  // unified highlight shape for stage results and UI overlay
  documentId: string
  path?: string
  ranges: ReviewHighlightRange[]
}
export type ReviewTargetChangeKind = 'modify' | 'add' | 'delete'
export const GIT_ABSENT_GRAPH_HASH = '0000000000000000000000000000000000000000000000000000000000000000' // canonical gitManagement.absentGraphHash
export const GIT_PENDING_DOCUMENT_ID_PREFIX = 'pending-' // canonical gitManagement.pendingDocumentIdPrefix
export const GIT_PENDING_DOCUMENT_ID_FORMULA = 'pending-<sha256(projectId:path).slice(0,24)>' // canonical gitManagement.pendingDocumentIdFormula
export const GIT_AUTHORITY_TAG_PREFIX = 'emerald:' // canonical gitManagement.reservedAuthorityTagPrefix
export const GIT_AUTHORITY_TAG_EXACT = 'emerald' // canonical gitManagement.reservedAuthorityTagExact
export const GIT_AUTHORITY_TAG_RULE = "tag === 'emerald' || tag.startsWith('emerald:')" // canonical gitManagement.reservedAuthorityTagRule
export interface ReviewTarget {
  documentId: string                     // existing/modify/delete: real Gnosis id; add: synthetic `pending-<sha256(projectId:path).slice(0,24)>`
  path?: string                          // required for add/delete; project-relative
  baseRevision: number                   // add: 0; existing/delete: real revision
  graphHash: string                      // add: GIT_ABSENT_GRAPH_HASH; existing/delete: real committed graphHash
  candidateGraphHash: string             // add/modify: candidate graphHash; delete: GIT_ABSENT_GRAPH_HASH
  highlightRanges: ReviewHighlightRange[]
  priorState: 'existing' | 'absent'
  changeKind?: ReviewTargetChangeKind    // D-31 optional closed item kind; absent preserves legacy D-19 target validation/behavior
  manifestBaseRevision?: number          // D-31 delete-only extension: required iff changeKind === 'delete'; forbidden otherwise
}
export interface ReviewActingAgent {
  principalId: string
  transport: string
  tool: string
  correlationId: string
}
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
  reviewId: string                   // ^rev-[a-f0-9]{16,64}$; minted by IdPort.mint('review'); never an authority token
  projectId: string                  // validated project context; bulk ordering key with reviewId
  origin: ChangeOrigin               // llm/mcp gated by Review Required; human only when explicitly routed
  actingAgent: ReviewActingAgent     // bound from trusted transport/gate context, never args
  target: ReviewTarget[]
  candidateChange: unknown | null    // bounded by MAX_GRAPH_PAYLOAD_BYTES; non-authoritative; null on stale tombstone; D-31 Git import uses closed GitReviewCandidate kinds (git-import-modify/git-import-add/git-import-delete)
  createdAt: string                  // ISO-8601 UTC from ClockPort
  expiresAt: string                  // required; within MAX_PENDING_REVIEW_AGE_MS of createdAt
  status: PendingReviewStatus
  fence?: AgentFenceReviewBinding // D-30 opaque non-secret fence binding; required when staged under an active fence, absent for unfenced/human staging; no fenceScope/effective scope field exists here (editor-ui re-derives scope from trusted current policy)
}
export interface ReviewStageResult {
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlight[]      // derived from target[].highlightRanges; one unified shape for UI/agent
  targets: ReviewTarget[]
}
export interface ReviewStageRequest { // payload of canonical event emerald.review.stageRequest (D-23)
  projectId: string
  origin: ChangeOrigin               // llm/mcp gated; human only when explicitly routed by trusted owner
  actingAgent: ReviewActingAgent     // trusted transport/gate context, never business args
  target: ReviewTarget[]
  candidateChange: unknown           // bounded by MAX_GRAPH_PAYLOAD_BYTES; staging never mutates authority; D-31 Git import must validate as closed GitReviewCandidate kind
  createdAt: string                  // ISO-8601 UTC from ClockPort
  expiresAt: string                  // required; <= createdAt + MAX_PENDING_REVIEW_AGE_MS
  correlationId: string
  requestId?: string
  fence?: AgentFenceReviewBinding // D-30 opaque non-secret fence binding; required for fenced agent staging, absent for unfenced/human staging; no fenceScope/effective scope/InvocationHandle on the bus
}
export interface ReviewStageSuccessReply { // payload of canonical event emerald.review.stageReply
  ok: true
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlight[]
  targets: ReviewTarget[]
  expiresAt: string
  correlationId: string
  requestId?: string
}
export interface ReviewStageRefusalReply { // correlated refusal reply; zero pending/authority mutation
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
  subdirectory?: string             // project-relative path prefix via validateProjectPath
  origin?: ChangeOrigin
  targetDocument?: string
  status?: 'pending' | 'stale'
  timeRange?: { from?: string; to?: string }
  metadataSearch?: string           // bounded by MAX_SEARCH_QUERY_CHARS; metadata allow-list only, never source text
}
export interface ReviewBulkSnapshot {
  filter: ReviewFilter             // active filter; AND semantics
  reviewIdSnapshot: string[]       // unique reviewIds matching filter at dispatch; deterministic order
  expectedCount: number            // must equal reviewIdSnapshot.length
}
export interface ReviewComment {
  reviewId: string
  action: ReviewAction
  comment: string                   // redacted log/event copy, masked for secrets/tokens/cookies/capabilities/source bodies, <= MAX_LOG_DETAIL_CHARS
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  at: string
}
export interface ReviewAgentFeedback {
  reviewId: string
  action: ReviewAction
  comment?: string                  // bounded intact feedback <= MAX_REVIEW_COMMENT_CHARS; absent when no comment
  retryRequested: boolean           // always true for revise; false for approve/reject with comment
  target: ReviewTarget[]
  at: string
}
export interface TrustedCallerContext {
  transport: string                  // D-20: review actions require 'window'
  roles: readonly string[]           // D-20: foundation role set includes 'admin' (Emerald Operator authority; operator is not a signed foundation role)
  kind: 'human' | 'agent'            // D-20: review actions require 'human'
  origin: ChangeOrigin               // D-20: must be 'human' for review actions
  principal: string                  // authenticated window admin principal (Emerald Operator authority)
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
export function validateId(kind: IdKind, value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateReviewTarget(value: unknown, ctx: CorrelationContext): Outcome<ReviewTarget>
export function validateReviewStageResult(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageResult>
export function validatePendingReview(value: unknown, ctx: CorrelationContext, opts?: { expectedFence?: AgentFenceReviewBinding; requireFence?: boolean }): Outcome<PendingReview>
export function validateReviewStageRequest(value: unknown, ctx: CorrelationContext, opts?: { expectedFence?: AgentFenceReviewBinding; requireFence?: boolean }): Outcome<ReviewStageRequest>
export function validateReviewStageDelivery(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageDelivery>
  // closed trusted host-stamped delivery metadata; missing/unverified -> NotAuthorized; malformed/forged/mismatched -> InvalidArgument; never carries/retains InvocationHandle
export function validateReviewStageReply(value: unknown, ctx: CorrelationContext, expected?: { correlationId: string; requestId?: string }): Outcome<ReviewStageReply>
export function validateReviewComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined>
export function validateReviewFilter(value: unknown, ctx: CorrelationContext): Outcome<ReviewFilter>
export function validateReviewBulkSnapshot(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkSnapshot>
export function requireReviewActionAuthority(caller: TrustedCallerContext, action: ReviewAction | ReviewBulkAction, actingAgentPrincipalId: string, selfApproval: ReviewSelfApprovalInput): Outcome<true>
  // D-31: same-human self-approval allowed only when evaluateHumanSelfApproval returns true for all required inputs (canonical explicitHumanStaging tool, human origin, approve/approve-all action evaluated per item, Git import candidate, human actor/actingAgentKind, matching actingAgentPrincipalId/delivery provenance); missing/invalid/forged/untrusted inputs fail closed NotAuthorized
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
export interface AgentFenceLineRange { startLine: number; endLine: number } // 1-based inclusive; within MAX_SOURCE_FILE_LINES; per-rule count <= MAX_FENCE_RANGES
export interface AgentFenceLineAnchor { nodeId: string; textSha256: string } // canonical line-node id ^l:[1-9][0-9]{0,8}$; 64 lowercase hex SHA-256 of anchor line text
export interface AgentFenceSection { start: AgentFenceLineAnchor; end: AgentFenceLineAnchor } // open interval strictly between distinct immutable anchors
export interface AgentFenceDeclarationSelector { nodeId?: string; symbolId?: string; name?: string } // closed; at least one selector; every present field must match
export type AgentFenceReadRule =
  | { kind: 'whole' }
  | { kind: 'line-ranges'; ranges: readonly AgentFenceLineRange[] }             // non-empty; <= MAX_FENCE_RANGES
  | { kind: 'declaration-signature'; declarations: readonly AgentFenceDeclarationSelector[] } // non-empty; <= MAX_FENCE_RANGES
  | { kind: 'deny' }
export type AgentFenceWriteRule =
  | { kind: 'whole' }
  | { kind: 'section-between-line-anchors'; sections: readonly AgentFenceSection[] } // non-empty; <= MAX_FENCE_RANGES
  | { kind: 'deny' }
export interface AgentFenceDerivedRule {
  kind: AgentFenceDerivedKind
  read: 'allow' | 'deny'
  write: 'allow' | 'deny'
  factKeyPrefix?: string        // kind='fact' only
  documentType?: string         // kind='derived-document' only; canonical documentTypes
  profileIds?: readonly string[] // kind='test-run' only (allowlisted execution profiles)
}
export interface AgentFenceFileRule {
  projectId: string
  paths?: readonly string[]        // exact canonical project-relative paths
  pathPrefixes?: readonly string[] // segment-safe directory prefixes (no trailing slash)
  excludePaths?: readonly string[] // segment-safe exact-or-descendant exclusions applied after includes
  read: AgentFenceReadRule
  write: AgentFenceWriteRule
}
export interface AgentFenceIdentityMatch { // trusted selectors only; agent foundation roles are empty and no role selector exists
  principalIds?: readonly string[] // trusted foundation principal ids (sub/actorId)
  modules?: readonly string[]
  tools?: readonly string[]
  origins?: readonly ChangeOrigin[]
  transports?: readonly string[]   // trusted origin axis: stdio|http|window
}
export interface AgentFencePolicy {
  policyId: string
  policyVersion: number            // positive integer
  scopeKind: 'blanket' | 'principal'
  match: AgentFenceIdentityMatch   // blanket: empty {}; principal: non-empty principalIds plus optional selectors
  defaultAction: 'deny'
  files: readonly AgentFenceFileRule[]
  derived?: readonly AgentFenceDerivedRule[]
  requestsAllowed?: boolean        // explicit opt-in required for a request envelope while this policy applies; absent=false
}
export interface AgentFencePolicySnapshot {
  schema: AgentFenceSchema
  requireFenceForAgents: boolean
  policies: readonly AgentFencePolicy[] // <= MAX_FENCE_POLICIES; unique policyId; digest sorts by scopeKind then policyId
  policyDigest: string             // 64 lowercase hex; sha256_hex(UTF8(canonicalJson({schema,requireFenceForAgents,policies}))) excluding approvedBy/approvedAt
  approvedBy: string
  approvedAt: string               // ISO-8601 UTC
}
export interface AgentFenceRequestEnvelope { // constraints only, never authority; narrowing intersection only
  schema: AgentFenceSchema
  files: readonly AgentFenceFileRule[] // same closed file-rule shape; <= MAX_FENCE_RULES total rules
  derived?: readonly AgentFenceDerivedRule[]
  requestId?: string
  // closed: no policyId/scopeKind/match/defaultAction/requestsAllowed/approvedBy/approvedAt/principalIds/roles/authority keys
}
export interface AgentFenceIdentity { // trusted invocation identity supplied by mcp-contract resolver, never business args
  readonly principalId: string
  readonly kind: 'human' | 'agent'
  readonly roles: readonly string[] // agent roles must be empty; human roles subset admin|user|guest
  readonly module?: string
  readonly tool: string
  readonly origin: ChangeOrigin
  readonly transport: string
}
export interface AgentFenceContext { // immutable resolved metadata frozen on ToolGate/ToolContext; inactive default when no policy
  readonly active: boolean
  readonly strict: boolean
  readonly policyId?: string        // primary applicable operator policy (principal over blanket, else sorted first)
  readonly policyVersion?: number
  readonly policyDigest?: string    // snapshot digest when an operator snapshot exists
  readonly principalId?: string     // trusted agent principal id when active
  readonly requestScoped: boolean
  readonly requestDigest?: string   // sha256 over closed envelope constraints when requestScoped
  readonly policies: readonly AgentFencePolicy[] // applicable operator policy layers (frozen copies); [] when inactive/request-only
  readonly envelope?: AgentFenceRequestEnvelope // frozen copy; present iff requestScoped
}
export interface AgentFenceResolveInput {
  readonly handle: InvocationHandle
  readonly tool: string
  readonly uiAction?: string
  readonly origin: ChangeOrigin
  readonly snapshot: AgentFencePolicySnapshot | null // operator-approved snapshot; null when absent
  readonly requestEnvelope?: unknown                  // untrusted closed envelope candidate; validated by resolveFence
  readonly rawRequestBytes?: number                   // pre-parse raw envelope byte length; checked against MAX_FENCE_REQUEST_BYTES
  readonly correlationId: string
  readonly requestId?: string
}
export interface AgentFenceAnchorResolution {
  readonly status: 'resolved' | 'missing' | 'ambiguous' | 'mismatch' | 'stale'
  readonly order?: number          // base-graph line order when resolved; never derived from nodeId
}
export interface AgentFenceAnchorResolver {
  resolveAnchor(anchor: AgentFenceLineAnchor): AgentFenceAnchorResolution
}
export interface AgentFenceDeclarationTarget { nodeId?: string; symbolId?: string; name?: string }
export interface AgentFenceDerivedQuery {
  kind: AgentFenceDerivedKind
  access: 'read' | 'write'
  factKey?: string
  documentType?: string
  profileId?: string
}
export type AgentFenceFileScopeDecision =
  | { readonly active: false }
  | { readonly active: true; readonly read: AgentFenceReadRule; readonly write: AgentFenceWriteRule }
export interface AgentFenceDerivedDecision { readonly active: boolean; readonly allowed: boolean }
export interface AgentFenceReviewBinding { // opaque non-secret metadata on ReviewStageRequest/PendingReview; never file rules/paths/anchors/source/policy body
  active: boolean
  policyId?: string
  policyVersion?: number
  policyDigest?: string
  principalId?: string
  requestScoped: boolean
  requestDigest?: string           // 64 lowercase hex when requestScoped true; absent otherwise
}
export const AGENT_FENCE_RESERVED_ARG_KEYS: readonly string[] // mirrors full canonical contracts.agentFence.reservedArgKeys incl. fence/policy/scope/gate additions; tests loop every canonical key
  // canonical single source contracts.agentFence.reservedArgKeys; Git reserved keys mirror full contracts.gitManagement.reservedArgKeys
export function validateAgentFencePolicySnapshot(value: unknown, ctx: CorrelationContext): Outcome<AgentFencePolicySnapshot>
export function validateAgentFencePolicy(value: unknown, ctx: CorrelationContext): Outcome<AgentFencePolicy>
export function validateAgentFenceRequestEnvelope(value: unknown, ctx: CorrelationContext, opts?: { rawByteLength?: number }): Outcome<AgentFenceRequestEnvelope>
export function validateAgentFenceContext(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceContext>
export function validateAgentFenceIdentity(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceIdentity>
export function validateAgentFenceReviewBinding(value: unknown, ctx: CorrelationContext): Outcome<AgentFenceReviewBinding>
export function computeAgentFenceSnapshotDigest(snapshot: Pick<AgentFencePolicySnapshot, 'schema' | 'requireFenceForAgents' | 'policies'>, ctx: CorrelationContext): Outcome<string>
export function computeAgentFenceRequestDigest(envelope: Pick<AgentFenceRequestEnvelope, 'schema' | 'files' | 'derived'>, ctx: CorrelationContext): Outcome<string>
export function matchesAgentFencePolicy(policy: AgentFencePolicy, identity: AgentFenceIdentity, ctx: CorrelationContext): Outcome<boolean>
export function resolveAgentFenceContext(input: {
  snapshot: AgentFencePolicySnapshot | null
  identity: AgentFenceIdentity
  tool: string
  origin: ChangeOrigin
  requestEnvelope?: unknown
  rawRequestBytes?: number
}, ctx: CorrelationContext): Outcome<AgentFenceContext>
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
export function requireAgentFenceReviewCurrent(binding: AgentFenceReviewBinding, current: AgentFenceContext, ctx: CorrelationContext): Outcome<true> // ConflictError on narrowing/revocation/digest change

export interface TransportContext {
  principal: string                 // authenticated principal from foundation/mcp gate
  authorship: Authorship            // derived from signed principal claims via mapAuthorship (D-21)
  origin: ChangeOrigin              // D-19: trusted transport/proposal lineage; never business args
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
export interface InvocationHandle { readonly opaque: unique symbol } // D-21 Option A: foundation-minted per tool/action call from authenticated transport/session/principal/roles/kind/correlation; never renderer-constructed, serialized, or logged
export interface ServiceRequestOptions { readonly invocation: InvocationHandle } // host mints per-call signed capability + injects auth/module/correlation headers; module never sees token
export interface CapabilityClaims { // D-21 Option A signed capability payload minted by host from InvocationHandle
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
export interface ToolInvocation {
  tool: string
  uiAction?: string
  args: unknown                              // closed business object; never authority/transport fields
  invocation: InvocationHandle              // D-21 trusted foundation handle; never a renderer-constructed Principal
  origin: ChangeOrigin                      // supplied by transport/gate lineage, never inside args
  correlationId?: string                    // supplied by transport/gate, never inside args
  requestId?: string
  requestFence?: AgentFenceRequestEnvelope  // D-30 optional trusted wrapper/internal-adapter envelope only; never business args; validated by resolveFence
}

export type GraphNodeKind = 'File' | 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type OntologyNodeType = 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type GnosisBaseNodeKind = 'Content' | 'Fact' | 'Reference' | 'Community'
export interface OntologyAssignment {
  documentId: string
  nodeId: string
  type: OntologyNodeType            // ontology annotation only; never written into node.kind / edge.kind
}
export interface CompiledExport {
  text: string                      // UTF-8 text, deterministic
  sha256: string                    // SHA-256 over UTF-8 bytes
  lineCount: number
  revision: number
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
  // title/tags are forbidden (UnknownField); committed title/tags are preserved under project lock.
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
  deleteSourceDocument(input: { documentId: string; correlationId: string }): Promise<Outcome<true>> // optional compensation for an uncommitted failed-import orphan
  approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>> // D-31 extended for Git import add items (one review item per new file; rejects exact `emerald` and any `emerald:*` reserved authority tag InvalidArgument field /tags; enforces registered language UnsupportedLanguage and candidate language == candidateGraph.language else InvalidArgument field /language)
  approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>> // D-31 extended for homogeneous Git import modify batch items via validated review targets/candidates; authoritative ApproveStagedBatchInput discriminated union mirrored exactly by GS; revalidates unique manifest path/documentId binding and preserves committed title/tags
  approveStagedDeletion(input: ApproveStagedDeletionInput): Promise<Outcome<StagedDeletionReceipt>> // D-31 reviewed committed-source deletion; editor-ui human-window-admin review handler sole caller; atomic manifest removal + document deletion only when engine supports one atomic batch (else OperationUnsupported zero mutation); zero mutation on conflict; lost-reply reconciliation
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
  readonly fence: AgentFenceContext // D-30 required resolved immutable fence context; inactive default when no policy
  readonly invocation: InvocationHandle // D-21 trusted opaque invocation handle for host-capability service calls; never serialized/logged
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
  readonly fence: AgentFenceContext // D-30 required resolved immutable fence context; inactive default when no policy
  readonly invocation: InvocationHandle // D-21 trusted opaque invocation handle for host-capability service calls; never serialized/logged
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}
export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<unknown>
  resolveFence?(input: AgentFenceResolveInput): Outcome<AgentFenceContext> // D-30 optional seam; mcp-contract owns concrete resolver; no new provider port (D-05 unchanged)
}
export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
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

// ---- D-31 Git management shared contracts (canonical contracts.gitManagement; GitPort provider) ----
export type GitProfileId = string        // opaque bounded id; no host path separators; never an absolute/relative host path
export type GitOpaqueRef = string        // opaque bounded root/git-dir ref (worktreeRootRef/gitDirRef); never a host path; absolute root never returned/logged/rendered
export type GitBranchName = string       // bounded safe local branch ref grammar; no option-like leading '-', no '..', no control/whitespace/path escape
export type GitCommitSha = string        // bounded lowercase hex commit id grammar
export interface GitCommitAuthor { readonly name: string; readonly email: string }
export interface GitProfileSummary {
  readonly profileId: GitProfileId
  readonly label: string
  readonly projectId: string
  readonly readOnly: boolean
}
export interface GitProfileRecord extends GitProfileSummary {
  readonly worktreeRootRef: GitOpaqueRef
  readonly gitDirRef?: GitOpaqueRef
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedExtensions: readonly string[]
  readonly excludePaths: readonly string[]
  readonly commitAuthor?: GitCommitAuthor
  readonly approvedBy: string
  readonly approvedAt: string
  readonly profileVersion: string // opaque bounded digest/version of normalized record; previews bind it and apply revalidates it (ConflictError on change)
}
export interface GitProfileCatalog { // injected trusted operator profile seam; NOT a canonical provider port (operator snapshot human-window-admin settings/IPC only)
  list(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]>
  get(profileId: GitProfileId, ctx: CorrelationContext): Outcome<GitProfileRecord> // absent/unknown/unapproved -> GitProfileNotFound
}
export interface GitRootHandle { readonly opaque: unique symbol } // non-serializable no-follow root handle; never logged/rendered
export interface GitDirHandle { readonly opaque: unique symbol } // non-serializable no-follow git-dir handle; never logged/rendered
export interface GitResolvedProfileRoots { readonly root: GitRootHandle; readonly gitDir?: GitDirHandle }
export interface GitProfileRootResolver { // injected trusted root-handle seam; NOT a canonical provider port
  resolve(profile: GitProfileRecord, ctx: CorrelationContext): Outcome<GitResolvedProfileRoots>
  resolveSnapshot(profiles: readonly GitProfileRecord[], ctx: CorrelationContext): Outcome<ReadonlyMap<GitProfileId, GitResolvedProfileRoots>> // resolves all roots/gitDirs atomically; duplicate/overlapping roots/gitDirs across profiles rejected GitProfileNotFound before snapshot publication/handles issued
}
export interface GitOpInput extends CorrelationContext { readonly profileId: GitProfileId }
export interface GitStatusInput extends GitOpInput { readonly includeUntracked?: boolean }
export type GitStatusCode = 'unmodified' | 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflicted' | 'ignored' | 'type-changed'
export interface GitStatusEntry { readonly path: string; readonly indexStatus: GitStatusCode; readonly worktreeStatus: GitStatusCode; readonly conflict: boolean }
export interface GitStatusResult {
  readonly profileId: GitProfileId
  readonly branch: string | null
  readonly detached: boolean
  readonly clean: boolean
  readonly headCommit?: GitCommitSha
  readonly entries: readonly GitStatusEntry[] // <= MAX_GIT_FILES; bounded status shape
  readonly truncated: boolean
}
export type GitDiffMode = 'worktree' | 'staged' | 'commit'
export interface GitDiffInput extends GitOpInput { readonly mode: GitDiffMode; readonly commit?: GitCommitSha; readonly paths?: readonly string[] } // paths <= MAX_GIT_PATHS_PER_OP; commit required iff mode === 'commit'
export interface GitDiffLine { readonly kind: 'context' | 'add' | 'remove'; readonly text: string; readonly oldLine?: number; readonly newLine?: number }
export interface GitDiffHunk { readonly oldStart: number; readonly oldLines: number; readonly newStart: number; readonly newLines: number; readonly lines: readonly GitDiffLine[] }
export interface GitDiffFile { readonly path: string; readonly previousPath?: string; readonly status: GitStatusCode; readonly binary: boolean; readonly hunks: readonly GitDiffHunk[] }
export interface GitDiffResult {
  readonly profileId: GitProfileId
  readonly mode: GitDiffMode
  readonly files: readonly GitDiffFile[] // <= MAX_GIT_DIFF_FILES
  readonly totalFiles: number
  readonly totalLines: number             // <= MAX_GIT_DIFF_LINES
  readonly truncated: boolean
}
export interface GitLogInput extends GitOpInput { readonly limit?: number; readonly ref?: GitBranchName | GitCommitSha } // limit <= MAX_GIT_LOG_ENTRIES
export interface GitLogEntry { readonly commit: GitCommitSha; readonly subject: string; readonly authorName: string; readonly authoredAt: string; readonly parents: readonly GitCommitSha[] }
export interface GitLogResult { readonly profileId: GitProfileId; readonly entries: readonly GitLogEntry[]; readonly truncated: boolean } // <= MAX_GIT_LOG_ENTRIES
export interface GitBranchesInput extends GitOpInput {}
export interface GitBranchEntry { readonly name: GitBranchName; readonly current: boolean; readonly commit: GitCommitSha }
export interface GitBranchesResult { readonly profileId: GitProfileId; readonly branches: readonly GitBranchEntry[]; readonly current: string | null; readonly detached: boolean; readonly truncated: boolean } // <= MAX_GIT_BRANCHES
export interface GitStageInput extends GitOpInput { readonly paths: readonly string[] } // 1..MAX_GIT_PATHS_PER_OP validated .git-free project-relative worktree paths
export interface GitStageResult { readonly profileId: GitProfileId; readonly stagedPaths: readonly string[]; readonly clean: boolean }
export interface GitUnstageInput extends GitOpInput { readonly paths: readonly string[] } // 1..MAX_GIT_PATHS_PER_OP validated .git-free project-relative worktree paths
export interface GitUnstageResult { readonly profileId: GitProfileId; readonly unstagedPaths: readonly string[]; readonly clean: boolean }
export interface GitCommitInput extends GitOpInput { readonly message: string } // 1..MAX_GIT_COMMIT_MESSAGE_CHARS; operator profile identity; hooks/filters disabled; never logged
export interface GitCommitResult { readonly profileId: GitProfileId; readonly commit: GitCommitSha; readonly branch: string | null; readonly filesCommitted: number }
export type GitCheckoutTarget =
  | { readonly kind: 'branch'; readonly branch: GitBranchName; readonly create: boolean }
  | { readonly kind: 'commit'; readonly commit: GitCommitSha }
export interface GitCheckoutInput extends GitOpInput { readonly target: GitCheckoutTarget }
export interface GitCheckoutResult { readonly profileId: GitProfileId; readonly branch: string | null; readonly detached: boolean; readonly headCommit: GitCommitSha }
export interface GitListFilesInput extends GitOpInput { readonly includeIgnored?: boolean }
export interface GitWorktreeFile { readonly path: string; readonly size: number; readonly sha256?: string }
export interface GitListFilesResult { readonly profileId: GitProfileId; readonly files: readonly GitWorktreeFile[]; readonly truncated: boolean } // <= MAX_GIT_FILES
export interface GitReadFileInput extends GitOpInput { readonly path: string }
export interface GitReadFileResult { readonly profileId: GitProfileId; readonly path: string; readonly bytes: Uint8Array; readonly text?: string; readonly binary: boolean; readonly sha256: string; readonly size: number } // <= MAX_SOURCE_FILE_BYTES; bounded read shape; source bytes never logged
export type GitWriteGuard = { readonly kind: 'absent' } | { readonly kind: 'sha256'; readonly sha256: string }
export interface GitWriteFileInput extends GitOpInput { readonly path: string; readonly text: string; readonly guard: GitWriteGuard } // <= MAX_EXPORT_BYTES; required exactly one closed variant (missing -> MissingField; both/malformed -> InvalidArgument); per-file atomic conditional write only; no global multi-file atomicity
export interface GitWriteFileResult { readonly profileId: GitProfileId; readonly path: string; readonly sha256: string; readonly size: number; readonly written: boolean }
export interface GitPort { // canonical provider port implemented by git-management; local approved worktrees only; no network/remotes/credentials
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
export interface GitExportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId } // closed tool-facing input: project/managed paths derived from profile; tool args are {profileId} only
export interface GitExportPlanItem {
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly exportSha256: string
  readonly lineCount: number
  readonly expectedWorktreeSha256?: string
  readonly action: 'create' | 'overwrite' | 'unchanged'
}
export interface GitExportPreviewResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly profileVersion: string               // binds preview record and apply revalidation
  readonly planHash: string                     // deterministic plan digest; bound into preview token record
  readonly items: readonly GitExportPlanItem[] // <= MAX_GIT_SYNC_FILES
  readonly conflicts: readonly GitSyncConflict[]
  readonly previewToken: string                // CSPRNG single-use opaque preview token (never IdPort); bounded; never authority; never logged
  readonly expiresAt: string                   // <= createdAt + MAX_GIT_PREVIEW_AGE_MS; active previews bounded by MAX_ACTIVE_GIT_PREVIEWS (evict expired only; full -> RateLimited, never evict live)
  readonly correlationId: string
}
export interface GitImportPreviewInput extends CorrelationContext { readonly profileId: GitProfileId } // closed tool-facing input: project/managed paths derived from profile; tool args are {profileId} only
export type GitImportClassification = 'add' | 'modify' | 'delete' | 'unchanged' | 'unsupported' | 'binary' | 'oversize' | 'graph-invalid' | 'parse-failed' | 'path-conflict' | 'conflict'
export interface GitImportPlanItem {
  readonly path: string
  readonly classification: GitImportClassification
  readonly candidateKind?: GitReviewCandidateKind
  readonly documentId?: string
  readonly baseRevision?: number
  readonly graphHash?: string
  readonly candidateGraphHash?: string
  readonly manifestBaseRevision?: number
}
export interface GitImportPreviewResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly profileVersion: string               // binds preview record and apply revalidation
  readonly planHash: string                     // deterministic plan digest; bound into preview token record
  readonly items: readonly GitImportPlanItem[] // <= MAX_GIT_SYNC_FILES
  readonly conflicts: readonly GitSyncConflict[]
  readonly previewToken: string                // CSPRNG single-use opaque preview token (never IdPort); bounded; never authority; never logged
  readonly expiresAt: string                   // <= createdAt + MAX_GIT_PREVIEW_AGE_MS; active previews bounded by MAX_ACTIVE_GIT_PREVIEWS (evict expired only; full -> RateLimited, never evict live)
  readonly correlationId: string
}
export interface GitExportApplyInput extends CorrelationContext { readonly previewToken: string } // closed tool-facing input: tool args are {previewToken} only; token record binds issuer/kind/profile/project/planHash/profileVersion/fence
export interface GitExportApplyResult {
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly writtenPaths: readonly string[]    // <= MAX_GIT_SYNC_FILES; per-file atomic guarded writes with post-write digest verification (ExportMismatch on drift; no global multi-file atomicity)
  readonly unchangedPaths: readonly string[]
  readonly gnosisAuthorityMutated: false
  readonly correlationId: string
  // On failure after >=1 written file: bounded emerald.git.changed export-apply with changedCount emitted; bounded writtenCount logged; refusal ExportMismatch/ProviderError carries no success receipt; clients refresh worktree status after any export_apply refusal.
}
export interface GitImportApplyInput extends CorrelationContext { readonly previewToken: string } // closed tool-facing input: tool args are {previewToken} only; token record binds issuer/kind/profile/project/planHash/profileVersion/fence
export interface GitImportStageItemResult {
  readonly candidateKind: GitReviewCandidateKind
  readonly paths: readonly string[]           // deterministic: one path for add/delete; sorted paths for the single modify batch item
  readonly status: 'review-required'
  readonly reviewId: string
  readonly highlights: ReviewHighlight[]
  readonly targets: ReviewTarget[]
  readonly expiresAt: string
}
export interface GitImportStageResult { // sole authoritative import_apply result: flat multi-item homogeneous staging result; one modify batch item, one add item per file, one delete item per file; zero Gnosis/Git mutation; no wrapper shape
  readonly status: 'review-required'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly items: readonly GitImportStageItemResult[] // 1..MAX_GIT_SYNC_FILES
  readonly stagedCount: number
  readonly zeroAuthorityMutation: true
  readonly correlationId: string
  readonly requestId?: string
}
export interface GitImportModifyFileCandidate { readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph }
export interface GitImportModifyCandidate { readonly candidateKind: 'git-import-modify'; readonly profileId: GitProfileId; readonly projectId: string; readonly files: readonly GitImportModifyFileCandidate[] } // 1..MAX_GIT_SYNC_FILES; one staged batch item; unique paths; approval via extended ApproveStagedBatchInput discriminated union mirrored exactly by GS revalidates unique manifest path/documentId binding and preserves committed title/tags
export interface GitImportAddCandidate { readonly candidateKind: 'git-import-add'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly language: string; readonly title: string; readonly tags: readonly string[]; readonly manifestBaseRevision: number; readonly candidateGraphHash: string; readonly candidateGraph: SourceFileGraph } // language must be registered (else UnsupportedLanguage) and equal candidateGraph.language (else InvalidArgument field /language); candidateGraph validated SourceFileGraph with matching candidateGraphHash; tags must be bounded descriptive tags with exact `emerald` or `emerald:*` rejected InvalidArgument field /tags
export interface GitImportDeleteCandidate { readonly candidateKind: 'git-import-delete'; readonly profileId: GitProfileId; readonly projectId: string; readonly path: string; readonly documentId: string; readonly baseRevision: number; readonly graphHash: string; readonly candidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH; readonly manifestBaseRevision: number } // candidateGraphHash must equal GIT_ABSENT_GRAPH_HASH; approval via atomic-batch-only approveStagedDeletion
export type GitReviewCandidate = GitImportModifyCandidate | GitImportAddCandidate | GitImportDeleteCandidate
export interface ApproveStagedDeletionInput {
  readonly reviewId: string
  readonly correlationId: string
  readonly projectId: string
  readonly documentId: string
  readonly path: string
  readonly manifestBaseRevision: number
  readonly expectedRevision: number
  readonly expectedGraphHash: string
  readonly expectedCandidateGraphHash: typeof GIT_ABSENT_GRAPH_HASH // required closed-input check before lock/engine: absent -> MissingField; present but != canonical absent graph hash -> InvalidArgument field /expectedCandidateGraphHash; stale/conflict state -> ConflictError
}
export interface StagedDeletionReceipt {
  readonly projectId: string
  readonly documentId: string
  readonly path: string
  readonly manifestDocumentId: string
  readonly manifestRevision: number
  readonly status: 'deleted' | 'reconciled' // lost-reply reconciliation returns reconciled; zero duplicate deletion
  readonly deleted: true
}
export interface GitChangedEvent { // metadata-only event for Git mutations only (and partial export-apply failure after >=1 written file with changedCount); never emitted for read/preview/import-apply success operations
  readonly event: 'emerald.git.changed'
  readonly profileId: GitProfileId
  readonly projectId: string
  readonly operation: 'stage' | 'unstage' | 'commit' | 'checkout' | 'export-apply'
  readonly headCommit?: GitCommitSha
  readonly changedCount?: number
  readonly correlationId: string
  readonly requestId?: string
  readonly at: string
}
export const GIT_RESERVED_ARG_KEYS: readonly string[]
// full canonical mirror of contracts.gitManagement.reservedArgKeys (incl. worktree/realpath/section and all Git hardening/profile/approval keys); closed Git business args are exactly worktreePaths/path/target/targetKind/commitRef/limit/message/createBranch/previewToken plus validated opaque profileId; internal GitPort DTO field paths is not a tool business arg
export function validateGitProfileId(value: unknown, ctx: CorrelationContext): Outcome<GitProfileId>
export function validateGitOpaqueRef(value: unknown, ctx: CorrelationContext): Outcome<GitOpaqueRef>
export function validateGitWorktreePath(value: unknown, ctx: CorrelationContext): Outcome<string> // validateProjectPath + no '.git' path segment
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

`CodeGraphPort.buildSymbolIndex` consumes explicit `documentIds` mapping (path -> Gnosis documentId); import declarations carry optional `moduleSpecifier`. `CodeStorePort` methods are implemented by `gnosis-store`; `CodeGraphPort` by `code-graph`; provider ports by their named owners. Ports return `Outcome`; none throws on contract inputs.

### Applied ruling constraints on the surface

- **D-04 (per-file Gnosis documents):** `CodeStorePort` persists one Gnosis document per source file (`emerald:doc:source-file` tag family), one project manifest (`project-manifest`), and derived auxiliary documents (`test-run`; attribution records are Gnosis facts, not derived documents); `writeDerivedDocument`/`readDerivedDocuments` carry derived records. Base graph nodes remain `Content` with line text or structured canonical JSON in `value`; hierarchy uses `DocChild`/`NextSection`; semantics use `Relation.relation_type`. Custom ontology node types `Block`, `Line`, `Declaration`, `Invocation` are capital-first annotations declared through `POST /ontology/types`, `/ontology/properties`, `/ontology/constraints`, then assigned through `POST /ontology/instances` in that order; they are never written into graph `Node.kind` or `Edge.kind`. Node IDs are stable local identities (`f:root`, `b:/l:/d:/i:/sym:` grammar per canonical `codeGraph.nodeIdGrammar`); unresolved/external invocations retain `resolution: 'unresolved' | 'external'` with `target: null` (never a fake `Link`) and project validation raises `UnresolvedReference`.
- **D-07 (export and Gnosis rejected export request):** `CodeGraphPort.compileExport` returns `CompiledExport` `{ text, sha256, lineCount, revision }` deterministically in Emerald as the interim compiler; the future Gnosis wiki-specific compile spec adopts the same result shape through canonical `CodeExportPort.compileExport` (implemented client-side by `code-graph`); the interim compiler remains `CodeGraphPort.compileExport`, with Emerald's compiler retained as verifier/oracle and no second authority. Export digest mismatch against the save receipt is `ExportMismatch`; missing/corrupt graph compile is `ExportFailed`.
- **D-09 (AI permission tiers):** `AI_TIER_ORDER` is exactly `none < non-generative < non-code < full`; `requireAiTier` compares against canonical `toolCatalog[].minAiTier` and returns `AiTierDenied` (authority, `warn`) below the required tier. Unknown tier values are `ValueOutOfRange`. No tier bypasses citations, gates, previews, or graph authority, and no tier permits background automatic writes.
- **D-10 (distinct `emerald-tests` module):** `TestRunnerPort` is consumed by the separate `emerald-tests` foundation module, implementing Option A: constrained OS-sandboxed child-process runner with Node/V8 precise coverage + sampling + reporter hook, deterministic Gnosis snapshot, and validated derived `test-run` document; no source rewriting. Language-specific test instrumentation adapters are separate modules using the same port/trace contract.
- **D-12 (language adapters):** First language slice is TypeScript/JavaScript. `code-graph` owns schema, codec, export compiler, and `ParserPort`; alternate language adapters are separate foundation modules registering through `ParserPort`, never branches in `code-graph` core. Unknown language maps to `UnsupportedLanguage`.
- **D-17/D-18/D-21/D-22 (authenticated bridge, transport context, trusted invocation, capability lifecycle):** `InvocationHandle` is an opaque foundation-minted per tool/action value bound from authenticated transport/session/principal/roles/kind/correlation; module handlers receive it and pass `ServiceRequestOptions { invocation }` on service requests; the host mints the per-call signed `CapabilityClaims` (`v`, `aud`, `scope`, `sub`, `module`, `roles`, `kind`, `transport`, `sessionId?`, `iat`, `exp`, `jti`, `kid`) and injects auth/module/correlation headers. The bridge verifies signature/`kid`, `aud`/`scope`, module allowlist, route roles/transport, time predicates `0<exp-iat<=300000`, `exp>now` strict, `iat<=now+30000`, expiry, `jti` replay, and revocation, then derives `Authorship` solely through `mapAuthorship`; the host→bridge control channel is authenticated and carries key distribution/rotation overlap/retirement and principal/session/module/`jti` revocation, with immediate revocation on deactivation/logout (D-22). `TransportContext` (`principal`, `authorship`, `origin`, `roles`, `kind`, `transport`, `sessionId?`, `correlationId`, `requestId?`, `actor?`) is resolved by the trusted gate and never inside business tool `args`; closed business args reject `principal`, `correlationId`, `requestId`, `actor`, `origin`, `actingAgent`, `authority`, `action` as `UnknownField`. Internal port calls carry explicit correlation parameters. Capability-delivery rule (D-21/FR-FOUNDATION-01): the handler receives the opaque `InvocationHandle` as an additive second argument `handler(args, invocation)` (never a mutable `ctx` property); per-call register/consume applies, so a listener/delivery or client-half `ctx.call` without an active window-session handle cannot reach a capability-mode service. Capability policy is one per-service operator snapshot in `<userData>/provident-services.json` `capabilityPolicies.services[service]`, edited/approved only via the isolated foundation settings panel/IPC (no MCP tool); a module manifest declares the closed request member `capability: {audience, scope, keyIdRef}` (supervisor request carries only those three fields; extra capability/manifest policy fields refused `UnknownField`/`SchemaMismatch`); `keyIdRef` is a stable key-ring id so capability-key rotation over the live control channel does not require re-approval. The control channel uses dedicated OS-private spawned pipes (fd3 host->bridge, fd4 bridge->host) with separate stdout/stderr log pipes and bidirectional `controlHello`/`controlAuth` mutual authentication; external services use mutually authenticated loopback sockets. Foundation refusal names map as `service-config-malformed`/`service-lifecycle-malformed` -> `SchemaMismatch`, state `approval-required`/door `service-approval-required` -> `ApprovalRequired`, `401 unauthenticated` -> `Unauthenticated`. Under `provident-electron` `^0.5.0`, bridge routes fail closed `Unauthenticated` on missing/invalid capability or unavailable control channel with zero engine call/mutation and no connect/adopt fallback; body/args `caller`/`actor`/`authorship` overrides are `UnknownField`; capability/principal headers never enter args, logs, rendered output, or store records.
- **D-19 (Review Required) and D-20 (review action authority):** `reviewRequired` is an operator/workspace AI permission setting independent of `AiTier`; it gates `llm`/`mcp` origins on canonical `reviewPolicy.gatedTools` (`emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, `emerald.attribution.propose`, `emerald.fact.compile`, `emerald.git.import_apply`) by staging a non-authoritative `PendingReview` with `reviewId` (`^rev-[a-f0-9]{16,64}$` from `IdPort.mint('review')`/`IdSequence.review`), `projectId`, `priorState: 'existing' | 'absent'`, unified `ReviewTarget`/`ReviewHighlight` shapes, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, bounded candidate payload (`MAX_GRAPH_PAYLOAD_BYTES`), pending count cap `MAX_PENDING_REVIEWS` (full queue -> `OversizeInput`), and comment cap `MAX_REVIEW_COMMENT_CHARS`. No authority is mutated before Approve; Reject/Revise for priorState `absent` deletes nothing because staging never creates authority. Expiry/approval conflict transitions `pending -> stale`, clears `candidateChange` (`null`), retains a bounded metadata tombstone until pruning/withdraw, excludes stale from the default pending filter, and refuses late actions `ConflictError` with zero authority mutation (D-24/`reviewPolicy.pendingStore.expiryLifecycle`). `ChangeOrigin = 'llm' | 'mcp' | 'human'` is carried on trusted `TransportContext`/`ToolInvocation`/`ToolGate`/`ToolContext` and never accepted from business args; human direct edits remain normal unless explicitly routed, except D-31 canonical `reviewPolicy.explicitHumanStaging` tools (`emerald.git.import_apply`) which are always staged for human approval regardless of `reviewRequired`/origin using trusted host-stamped `ReviewStageDelivery` provenance verified by `editor-ui` (host verifies invocation internally and stamps delivery; never carries/retains `InvocationHandle`; missing/untrusted -> `NotAuthorized`, malformed/forged/mismatched -> `InvalidArgument` zero staging). `ToolContext`/`ToolGate` carry required frozen `fence` and D-21 `invocation`; `ReviewGateMetadata` carries `explicitHumanStaging`, `allowSameHumanApproval`, and `appliesToActions:['approve','approve-all']`. Review actions are canonical tools in group `emerald-review` (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) callable only from an authenticated window admin (Emerald Operator authority) session (`allowedTransports:['window']`, `allowedRoles:['admin']`, `kind:'human'`, `origin:'human'`, live `sessionId`, `mcpExposed:false`, `selfApprovalDenied:true`; refusal `NotAuthorized`/`SessionRequired`); no self-approval except the narrow D-31 human window-admin self-approval for their own human-origin staged Git import for `approve` or per-item `approve-all` only when `evaluateHumanSelfApproval` receives all required inputs (`candidateKind`/`actingAgentPrincipalId`/`actingAgentKind`/trusted `delivery: ReviewStageDelivery`; missing/invalid/forged inputs fail closed `NotAuthorized`; agent/LLM/MCP self-approval and non-Git human self-approval remain denied) and no review action fields in business args. `editor-ui` is sole fence revalidation owner for staging/approval re-deriving effective scope from trusted current policy with only opaque `fence?: AgentFenceReviewBinding` (no `fenceScope` field); GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`). Comments use `MAX_REVIEW_COMMENT_CHARS`: non-empty comments emit canonical `emerald.review.comment` with a redacted log/event copy bounded by `MAX_LOG_DETAIL_CHARS` and intact bounded feedback; Approve/Reject without comment are silent, Revise always retries. Filters are closed AND over canonical metadata only (never source text) with canonical layout filter nodes incl `targetDocument`/`timeRange`/`chips`; bulk actions carry `{filter, reviewIdSnapshot, expectedCount}`, order by `projectId asc, reviewId asc`, act only on the active snapshot, refuse `ConflictError` without mutation if the matching set changed, and are disabled on zero matches. D-20 is the narrow human-review exception to D-06 parity.
- **D-23 (event-bus review staging):** staging modules (`ai-tooling`, `refactor-cascade`, and editor-owned gated save/import) cross to the `editor-ui` review owner only over the foundation event bus with correlated `emerald.review.stageRequest` / `emerald.review.stageReply` events carrying closed, validated, bounded `ReviewStageRequest`/`ReviewStageReply` payloads; no `ReviewStorePort`, `ReviewStagingBoundary`, or other review provider port exists, and no sibling imports/calls occur. `editor-ui` validates, stages the non-authoritative `PendingReview`, and replies with `ReviewStageSuccessReply` (`reviewId`, `expiresAt`, `highlights`, `targets`, correlated) or `ReviewStageRefusalReply` (`refusal`); staging never mutates authority.
- **D-24 (sole approver and stale mapping):** `editor-ui` review action handler is the sole staged-review approver and invokes `CodeStorePort.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch; `refactor-cascade` registers no committer and never commits approved reviews (preview token consumed at staging). Review-approval stale/conflict returns canonical `ConflictError`, marks the review `stale` tombstone, and leaves authority intact; direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
- **D-31 (Git management shared contracts):** Git operates only on operator-approved local export worktrees identified by opaque `profileId`; `worktreeRootRef`/optional `gitDirRef` are opaque bounded refs resolved only through injected `GitProfileRootResolver` into non-serializable no-follow `GitRootHandle`/`GitDirHandle` handles, and the absolute host root is never accepted from args/renderer, returned, logged, or emitted. `GitProfileRootResolver.resolveSnapshot(profiles, ctx)` resolves all roots/gitDirs atomically and rejects duplicate/overlapping roots/gitDirs across profiles `GitProfileNotFound` before snapshot publication or handles are issued. `GitProfileSummary`/`GitProfileRecord` are closed, exclude remotes/credentials, and carry `profileVersion` derived from the normalized record; `GitProfileCatalog`/`GitProfileRootResolver` are injected trusted seams owned by human-window-admin settings/IPC, not canonical provider ports; absent/unknown/unapproved profile -> `GitProfileNotFound` (`info`) with zero Git/Store/Graph call. `GitPort` is the canonical provider port (`git-management`) with exactly `status`, `diff`, `log`, `branches`, `stage`, `unstage`, `commit`, `checkout`, `listFiles`, `readFile`, `writeFile` operations matching canonical `providerPorts`; every request/result is closed, `Outcome`-returning, no-throw, bounded by canonical Git limits, and uses project-relative `.git`-free paths (`validateGitWorktreePath` -> `PathInvalid`); `GitWriteFileInput.guard` is a required closed union `{kind:'absent'}|{kind:'sha256',sha256}` (missing -> `MissingField`, both/malformed -> `InvalidArgument`), writes are per-file atomic only (no global multi-file atomicity), and export apply re-reads each written digest (`ExportMismatch` on drift; residual external-writer check-to-rename race is a narrow accepted exception only for operator-approved exclusive profile roots, referencing L1 `oracle-and-exceptions`); on failure after >=1 written file, export apply emits bounded `emerald.git.changed` operation `export-apply` with `changedCount`, logs bounded `writtenCount`, and returns `ExportMismatch`/`ProviderError` with no success receipt; clients refresh worktree status after any `export_apply` refusal. Host paths, option/ref injection, remotes, network/credential operations are refused (`OperationUnsupported` for unsupported local-only operations); readOnly profile mutation -> `ReadOnlyProject`; dirty/conflicted checkout/export -> `GitWorktreeDirty` (`warn`). `emerald.git.changed` is metadata-only and emitted only for mutation operations `stage`/`unstage`/`commit`/`checkout`/`export-apply` (including partial export failure after >=1 written file) with `profileId`/`projectId`/`operation`/optional `headCommit`/optional `changedCount`/`correlationId`/`requestId?`/`at`; no host path/source/diff/commit body/credentials. Sync export/import preview and apply are closed tool-facing DTOs: previews take only `profileId` and results expose `profileVersion`/`planHash` plus bounded items/conflicts/token; apply inputs take only `previewToken`, whose CSPRNG single-use record (never `IdPort`) binds issuer/kind/profile/project/profileVersion/planHash/fence and is atomically validated and consumed before revalidation; tokens expire within `MAX_GIT_PREVIEW_AGE_MS` with active previews capped by `MAX_ACTIVE_GIT_PREVIEWS` (evict expired only; full -> `RateLimited`, never evict live); drift/conflict returns `ConflictError` with zero worktree/Gnosis mutation; import require complete non-truncated managed enumeration before delete classification (`truncated` -> `OversizeInput` zero staging); conflict/classification unions include worktree-drift/gnosis-drift/dirty-worktree/unsupported/binary/oversize/graph-invalid/parse-failed/path-conflict/existing-path/truncated and add/modify/delete/unchanged/unsupported/binary/oversize/graph-invalid/parse-failed/path-conflict/conflict. `emerald.git.import_apply` always stages homogeneous review items via D-23 (one modify batch item, one add item per file, one delete item per file; flat authoritative `GitImportStageResult` is the sole `import_apply` result, with no wrapper shape) using closed candidate kinds `git-import-modify`/`git-import-add`/`git-import-delete`, deterministic per-item idempotency keyed by `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending), and closed `ReviewTarget` optional `changeKind` (`modify`/`add`/`delete`); legacy targets without `changeKind` remain unchanged; add targets use exact `GIT_PENDING_DOCUMENT_ID_FORMULA` (`pending-<sha256(projectId:path).slice(0,24)>`) documentId, baseRevision 0, `GIT_ABSENT_GRAPH_HASH` graphHash and candidate candidateGraphHash; delete targets require `priorState:'existing'`, `path`, `manifestBaseRevision`, and `candidateGraphHash === GIT_ABSENT_GRAPH_HASH`; add candidates reject exact `emerald` and any `emerald:*` tag (`GIT_AUTHORITY_TAG_EXACT`/`GIT_AUTHORITY_TAG_PREFIX`, canonical `reservedAuthorityTagRule`) with `InvalidArgument` field `/tags`, map unregistered language to `UnsupportedLanguage` and candidate language != `candidateGraph.language` to `InvalidArgument` field `/language`, and validate `SourceFileGraph`/hash consistency; zero Gnosis mutation before approval. Modify approval through extended authoritative `ApproveStagedBatchInput` discriminated union (GS mirrors exactly)/`approveStagedBatch` revalidates unique manifest path/documentId binding under project lock and preserves committed title/tags (`ConflictError` zero mutation on drift). Reviewed deletion uses `CodeStorePort.approveStagedDeletion` (`reviewId`, `projectId`, `documentId`, `path`, `manifestBaseRevision`, `expectedRevision`, `expectedGraphHash`, `expectedCandidateGraphHash`, `correlationId`) called solely by `editor-ui` human-window-admin review handler; `expectedCandidateGraphHash` is closed-input validated before lock/engine (absent -> `MissingField`; present but not canonical absent hash -> `InvalidArgument` field `/expectedCandidateGraphHash`; stale/conflict state -> `ConflictError`); project-locked revalidation of unique manifest path/documentId binding, document revision/graph hash, and path binding; atomic manifest removal + document deletion only when the engine supports one atomic batch (otherwise `OperationUnsupported` zero mutation, no manifest-first fallback), lost-reply reconciliation (`StagedDeletionReceipt {status:'deleted'|'reconciled', deleted:true}`), `ConflictError` zero mutation on stale/conflict/duplicate/ambiguous binding; `deleteSourceDocument` stays distinct optional orphan compensation. Policy aligns to canonical `reviewPolicy.explicitHumanStaging`: `emerald.git.import_apply` is always staged regardless of `reviewRequired`/origin with trusted host-stamped `ReviewStageDelivery` provenance verified by `editor-ui` (missing/untrusted/forged/mismatched delivery -> `NotAuthorized`/`InvalidArgument` zero staging; never carries/retains `InvocationHandle` across modules); a human window admin may approve their own human-origin staged Git import for `approve` or per-item `approve-all` only when `evaluateHumanSelfApproval` receives all required inputs (`candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, trusted `delivery: ReviewStageDelivery`; missing/invalid/forged inputs fail closed `NotAuthorized`); agent/LLM/MCP self-approval remains denied, D-20 human-window-admin authority is unchanged, and D-30 fence binding semantics are preserved with only opaque non-secret `fence?: AgentFenceReviewBinding` on the bus/pending (no `fenceScope`/effective scope snapshot or effective scope rules/paths/anchors/policy body on bus/PendingReview; `editor-ui` re-derives/validates scope from trusted current-policy provider; `editor-ui` is sole fence revalidation owner at staging/approval; GS/bridge approval routes remain human-only and reject fence fields `UnknownField`; first-increment Git tool default-deny is enforced at `mcp-contract` gate before any Git/Store/CodeGraph call). `GIT_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.gitManagement.reservedArgKeys` (including `worktree`, `realpath`, `section`, and all hardening/profile/approval keys) and `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions; every reserved key in Git business args refuses `UnknownField` with JSON pointer/no echo, and closed Git business args are exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId` (no reserved `paths`/`scope`). Logging ownership for Git is gate -> owning module; stage-refusal logs are emitted by `editor-ui` only with no duplicate producer log. No new review/profile port, refusal name, limit name, or tool/event name is introduced.

## 4. Invariants

- **INV-SC-1:** every refusal `name` is a member of canonical `refusals.json`; unknown names are a compile/lint failure.
- **INV-SC-2:** every numeric bound is read from `limits.json`; no literal duplicate caps in implementation.
- **INV-SC-3:** every log record contains the required schema fields; forbidden keys are absent after redaction; `detail` is bounded to `MAX_LOG_DETAIL_CHARS`; host-path-shaped substrings are masked and callers supply structured detail only (free-form fs/provider error text is not forwarded).
- **INV-SC-4:** `correlationId`/`requestId` match canonical id regex; a missing correlation id is generated once at the entry boundary and propagated.
- **INV-SC-5:** canonical JSON rejects `__proto__`, `constructor`, `prototype`, duplicate keys, lone UTF-16 surrogates, non-finite numbers, and functions/symbols; serialization sorts object keys lexicographically and uses compact separators.
- **INV-SC-6:** project-relative path validation rejects absolute paths, empty segments, `.`/`..` segments, backslash ambiguity on POSIX, NUL, control chars, trailing spaces, and paths over `MAX_PATH_CHARS`; the resolved-realpath containment check is performed by `code-graph` before any read.
- **INV-SC-7:** validation order is principal/authority (including AI tier), shape/type, limits, encoding/path, semantics/state, store precondition, mutation, post-condition.
- **INV-SC-8:** no state mutation occurs on a refusal path; no raw source, secret, cookie, token, capability, request body, raw host path, or stack trace is exposed to callers or logs.
- **INV-SC-9:** AI tier order is canonical `none < non-generative < non-code < full`; a tool invocation below `minAiTier` is `AiTierDenied`; an unknown tier is `ValueOutOfRange`; a tier never bypasses citations, gates, previews, or graph authority.
- **INV-SC-10:** transport context is separate from business args; any `principal`/`correlationId`/`requestId`/`actor`/`origin`/`actingAgent`/`authority`/`action` key in tool args is `UnknownField`. `InvocationHandle` is opaque and foundation-minted per call; `ServiceRequestOptions.invocation` is passed only on service requests; `CapabilityClaims` are verified at the bridge (signature/`kid`/`aud`/`scope`/module/roles/transport/time predicates `0<exp-iat<=300000`/`exp>now`/`iat<=now+30000`/expiry/`jti`/revocation) and `Authorship` is derived only via `mapAuthorship`. `BridgeControlMessage` key distribution/rotation/retirement/revocation uses the authenticated control channel with immediate revocation on deactivation/logout (D-21/D-22). Bridge identity fails closed `Unauthenticated` with zero engine call/mutation; body `caller`/`actor`/`authorship` override is `UnknownField`; capability/principal material never enters args, logs, rendered output, or store records.
- **INV-SC-11:** Gnosis wire nodes carry only base kinds (`Content`/`Fact`/`Reference`/`Community`); ontology types `Block`/`Line`/`Declaration`/`Invocation` are annotations assigned through the canonical ontology declare order and never appear in `Node.kind` or `Edge.kind`; unresolved/external invocations carry `target: null` and never a fake `Link`.
- **INV-SC-12:** export results have `{ text, sha256, lineCount, revision }`; compilation is deterministic; save-receipt digest mismatch is `ExportMismatch`; optional future Gnosis wiki-specific compile spec adoption keeps the Emerald compiler as oracle/verifier only.
- **INV-SC-13:** `TestRunnerPort` performs no source rewriting and its `test-run` output is a validated derived document; language adapters register as separate modules through `ParserPort`, not branches in `code-graph` core.
- **INV-SC-14:** `PendingReview` is derived, non-authoritative review state owned in-memory by `editor-ui`; staging, Reject, and Revise never mutate authority (no `createSourceDocument`/`createFact`/`commitFile`/`commitBatch`), `priorState` is `existing` or `absent`, expiry is required and within `MAX_PENDING_REVIEW_AGE_MS`, queue count is capped by `MAX_PENDING_REVIEWS` (101st pending -> `OversizeInput`), candidate payload is bounded by `MAX_GRAPH_PAYLOAD_BYTES`, and `reviewId` matches canonical `^rev-[a-f0-9]{16,64}$` (`IdPort.mint('review')`/`IdSequence.review`) and is not an authority token. Expiry or approval conflict transitions `pending -> stale`, clears `candidateChange` to `null`, retains a bounded metadata tombstone until pruning/withdraw, excludes stale from the default pending filter, and refuses late actions `ConflictError` with zero authority mutation.
- **INV-SC-15:** `ChangeOrigin` is derived only from authenticated transport and trusted proposal lineage on `TransportContext`/`ToolInvocation`/`ToolGate`/`ToolContext` and never accepted from business args; business args carrying `origin`, `actingAgent`, `authority`, or `action` are refused `UnknownField`. Review Required gates `llm`/`mcp` origins on canonical gated tools (human only on explicit trusted route) and never bypasses AI-tier, principal/roles/tool-group, path, citation, or optimistic-concurrency gates (AI tier is checked before staging).
- **INV-SC-16:** Review action tools (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) are callable only from an authenticated window admin (Emerald Operator authority) session with `kind === 'human'`, `origin === 'human'`, and a live `sessionId` (D-20); missing session -> `SessionRequired`, MCP/agent/LLM or wrong roles/transport -> `NotAuthorized`, self-approval by the acting agent's principal -> `NotAuthorized` except the narrow D-31 human-window-admin self-approval of their own human-origin staged Git import for `approve`/per-item `approve-all` with all required `evaluateHumanSelfApproval` inputs (`reviewOrigin`, `action`, `tool`, `candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, trusted verified `delivery: ReviewStageDelivery`) and verified trusted provenance (missing/invalid/forged inputs, agent/LLM/MCP, and non-Git human self-approval remain `NotAuthorized`; bulk evaluate per item and never widens), and the same handler/gate path is used for UI and MCP-origin staged items.
- **INV-SC-17:** Review comments are bounded by `MAX_REVIEW_COMMENT_CHARS`; a non-empty comment on any action (Approve/Reject/Revise) is emitted as canonical `emerald.review.comment` (`{reviewId, action, comment, actingAgent, target, at}`) with the log/event copy redacted for secrets/tokens/cookies/capabilities/source bodies and bounded by `MAX_LOG_DETAIL_CHARS`, while the acting agent receives the intact bounded comment via the separate feedback path (`ReviewAgentFeedback`). Approve/Reject without comment emit no agent feedback and no comment event; Revise without comment still emits a retry ping. Canonical review lifecycle events are `emerald.review.staged`, `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, `emerald.review.comment`.
- **INV-SC-18:** `ReviewFilter` is closed and AND-combined over canonical fields (`agent`, `tool`, `subdirectory`, `origin`, `targetDocument`, `status`, `timeRange`, `metadataSearch`) with `origin: ChangeOrigin` including `human`, and canonical layout filter nodes/chips (including `targetDocument`, `timeRange`, `chips`); metadata search uses the canonical allow-list (`reviewId`, `origin`, `agent`, `tool`, `documentId`, `path`, `status`, `createdAt`) and never source text. `ReviewBulkSnapshot` `{filter, reviewIdSnapshot, expectedCount}` requires unique valid reviewIds, `expectedCount === reviewIdSnapshot.length`, and at most `MAX_PENDING_REVIEWS`; bulk actions apply only to that snapshot (hidden items never included), process in deterministic order `projectId asc, reviewId asc` within project-grouped atomic batches, refuse `ConflictError` without mutation if the matching set changed, and are disabled when zero items match.
- **INV-SC-19:** D-23 staging has no provider port and no sibling import/call: `ReviewStageRequest`/`ReviewStageReply` are closed, validated, bounded payloads of canonical events `emerald.review.stageRequest`/`emerald.review.stageReply`; trusted host-stamped closed `ReviewStageDelivery` metadata (validated by `validateReviewStageDelivery`; never carries/retains `InvocationHandle`, D-21) verifies producer/principal/transport/principalKind/roles/sessionId/origin with `verified:true`, and missing/untrusted/forged/mismatched delivery -> `NotAuthorized`/`InvalidArgument` zero staging; `editor-ui` is the sole review store owner (`PendingReview`, `reviewId` minting, limits, expiry/tombstone, `emerald.review.staged` emission); deterministic stage idempotency key is `(tool, correlationId, requestId, canonicalPayloadHash)` where same key+same payload returns the prior success reply/reviewId and same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending; a reply is correlated by `correlationId`/`requestId` to its request, success carries `reviewId`/`expiresAt`/`highlights`/`targets`, refusal carries canonical `Refusal`, and staging never mutates authority.
- **INV-SC-20:** D-24 `editor-ui` review action handler is the sole staged-review approver and commits only through `CodeStorePort.approveStagedBatch` (revalidating base revisions/graph hashes atomically); `refactor-cascade` registers no committer and preview tokens are consumed at staging. Review-approval conflict/stale returns canonical `ConflictError` and marks the review `stale` tombstone with zero authority mutation; direct non-review `emerald.refactor.apply` retains `CascadePlanStale`.
- **INV-SC-21:** D-30 agent-fence contracts are closed `emerald-agent-fence/1` objects aligned to canonical `contracts.json.agentFence.policySchema`: `AgentFencePolicySnapshot`, `AgentFencePolicy`, `AgentFenceIdentityMatch` (trusted `principalIds`/`modules`/`tools`/`origins`/`transports`; no role selector, agent roles empty), `AgentFenceFileRule`, `AgentFenceReadRule`/`AgentFenceReadMode` (`whole|line-ranges|declaration-signature|deny`), `AgentFenceWriteRule`/`AgentFenceWriteMode` (`whole|section-between-line-anchors|deny`), `AgentFenceLineRange`, `AgentFenceLineAnchor {nodeId,textSha256}`, `AgentFenceSection` (open interval strictly between immutable anchors), `AgentFenceDeclarationSelector`, `AgentFenceDerivedRule` (`fact|derived-document`), and `AgentFenceRequestEnvelope`. Validation uses only canonical refusal names, `validateProjectPath`, canonical JSON, and canonical limits `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES` (plus existing `MAX_SOURCE_FILE_LINES`); no new refusal, limit, tool, event, or provider-port name is introduced.
- **INV-SC-22:** D-30 fence identity/authority resolves only from the trusted invocation handle/`PrincipalResolver.resolveFence` seam, operator-approved snapshot, and closed request envelope; it is never read from business args or renderer state. Human callers and human window-admin D-20 review actions are always unfenced (`active:false`). Agent fences require a distinct trusted agent principal with empty foundation roles; if fencing is enabled and no trusted agent identity exists, resolution fails closed `AgentFenceDenied` rather than inheriting a human session. Absent policy leaves agents unfenced unless `requireFenceForAgents` is true; strict mode with no matching operator policy fails closed `AgentFenceDenied`; malformed/unknown schema is `SchemaMismatch`, malformed shape/bounds are input refusals, digest/approval mismatch is `ApprovalRequired`, and every malformed/digest-mismatched policy fails closed rather than being ignored. Snapshot digest is `sha256_hex(UTF8(canonicalJsonString({schema,requireFenceForAgents,policies})))` over policies sorted by `scopeKind` then `policyId`, excluding `approvedBy`/`approvedAt`/`policyDigest`; request digest hashes closed envelope constraints only (excluding `requestId`).
- **INV-SC-23:** D-30 effective fence is the intersection of every applicable blanket policy, matching per-principal policy, and request-scoped envelope with default-deny inside any applied fence. A request envelope contains constraints only (closed shape; no principal/authority/approval/match/policy keys), is bounded by `MAX_FENCE_REQUEST_BYTES` UTF-8 bytes of canonical JSON (and pre-parse `rawRequestBytes` when supplied), and may only narrow: any file/derived/read/write/section scope not already granted by every applicable operator policy layer refuses `AgentFenceDenied`; an envelope while an applicable policy has `requestsAllowed` absent/false refuses `AgentFenceDenied`; widening attempts never silently grant. Ordinary business args carrying any key in `AGENT_FENCE_RESERVED_ARG_KEYS` — which mirrors the full canonical `contracts.agentFence.reservedArgKeys` list including gate additions (`fence`, `agentFence`, `requestFence`, `fencePolicy`, `fencePolicies`, `fencePolicySnapshot`, `policy`, `policies`, `policyDigest`, `fenceDigest`, `scope`, `scopes`, `readScope`, `writeScope`, `derivedScope`, `requestEnvelope`, `envelope`, `allowedPaths`, `allowedNodes`, `allowedProfiles`, `anchors`, `sections`, `read`, `write`, `paths`, `files`, `ranges`, `guardrails`, `guardrail`, `readOnly`, `writePaths`, `requestScope`, `scopeTag`, `scopeField`, `profileIds`, `effectiveFence`, `policySnapshot`, `fencePolicyDigest`, `requireFenceForAgents`, `allowedScopes`, `writeSections`, `readRanges`, `sectionAnchors`, `derivedScopes`, `requestConstraints`, `pathPrefixes`, `excludePaths`, `delivery`, `producerModule`, `principalKind`, `verified`, `principalId`, `transport`, `sessionId`) — are refused `UnknownField` with JSON pointer/no echoed value; tests iterate every canonical key rather than a subset and only the trusted wrapper/internal-tool adapter carries the closed envelope. `AgentFenceContext` is resolved once and frozen on `ToolGate`/`ToolContext` with an inactive default (`active:false`, `policies:[]`, `requestScoped:false`); `ToolGate`/`ToolContext` also carry required D-21 `invocation`; pre-handler refusal makes zero handler/provider/store calls.
- **INV-SC-24:** D-30 path matching is project-relative, segment-safe, and canonical: `paths` match exact paths; `pathPrefixes` match the path equal to the prefix or beginning with `prefix + '/'` (never a partial path segment); `excludePaths` remove exact paths or descendants on a segment boundary after includes; malformed paths are `PathInvalid`; no wildcard/glob expansion exists; every applied layer defaults to `deny` when no rule matches or an exclusion matches. Read modes: `whole` permits all lines; `line-ranges` uses 1-based inclusive ranges within `MAX_SOURCE_FILE_LINES`; `declaration-signature` matches closed selectors (`nodeId?`/`symbolId?`/`name?`, at least one, deterministic unique resolution; ambiguous/unsupported fails closed in the owning projection helper); mixed `line-ranges`∩`declaration-signature` intersection is `deny` unless a trusted declaration-span resolver proves containment; `deny` always wins. Write modes: `whole`; `section-between-line-anchors` uses `AgentFenceSection {start,end}` anchors with canonical line-node ids `^l:[1-9][0-9]{0,8}$` and 64-lowercase-hex `textSha256`, open interval strictly between distinct anchors, anchors immutable; section containment requires anchor-identical equality unless a trusted `AgentFenceAnchorResolver` resolves both anchor pairs with `status:'resolved'` and strict order, otherwise fail closed with no numeric line fallback; missing/ambiguous/deleted/reordered/wrong-kind anchors are refused by the owning handler as `AgentFenceDenied`, and stale anchor `textSha256`/base revision/hash as `ConflictError`, both with zero mutation; section fences never authorize new-file creation/import and whole-file write requires explicit `whole` grant. Derived scopes (`fact`/`derived-document`/`test-run`) are default-deny and require explicit matching allow across every applied layer; `test-run` requires test-run write/execute allow with allowlisted `profileIds` and `whole` read coverage of every closure file.
- **INV-SC-25:** D-30 review binding is a closed opaque non-secret `AgentFenceReviewBinding` (`active`, `policyId?`, `policyVersion?`, `policyDigest?`, `principalId?`, `requestScoped`, `requestDigest?` when `requestScoped`; never file rules/paths/anchors/source/envelope/approval metadata/policy body) carried as optional `fence?: AgentFenceReviewBinding` on `ReviewStageRequest` and `PendingReview`, required iff an active fence (absent unfenced/human; missing required binding -> `MissingField`; malformed/forged/mismatched binding -> `InvalidArgument`). No `fenceScope`/effective scope snapshot field and no effective scope rules, excluded paths, anchors, or policy body exists on the event bus or in `PendingReview`; `editor-ui` re-derives and validates effective scope against the trusted current-policy provider for the acting-agent principal before staging/approval and rejects candidates outside that scope (`AgentFenceDenied`). `editor-ui` is the sole fence revalidation owner at staging and approval; narrowing, revocation, or any digest/policy/principal/request change makes the review `stale` via `ConflictError` with zero authority mutation (`requireAgentFenceReviewCurrent`); GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`). Human window-admin D-20 approval remains unfenced and unchanged, can commit only within the current fence, and can never widen it; bulk approve-all evaluates self-approval per item and never widens.
- **INV-SC-26:** D-30 fence refusals emit one structured redacted log record at the owning boundary (`AgentFenceDenied` at `warn`; malformed-policy/scope refusals use their canonical metadata; `ApprovalRequired`/`SchemaMismatch`/input refusals as mapped) with `correlationId`/`requestId`, trusted actor principal id (never token), bounded opaque policy id/digest subjects where applicable, and generic detail; logs/refusals never include source text, excluded paths/sections/anchors/ranges, raw host paths, policy body, tokens/capability material, or stack traces. `AGENT_FENCE_RESERVED_ARG_KEYS` in business args are `UnknownField`, and no fence evaluation mutates input or state.
- **INV-SC-27:** D-31 Git profiles are closed operator-approved `GitProfileSummary`/`GitProfileRecord` objects bounded by `MAX_GIT_PROFILES` with required bounded `profileVersion` derived from the normalized record; `worktreeRootRef`/`gitDirRef` are opaque bounded refs (never host paths), resolved only through injected `GitProfileRootResolver.resolve`/`resolveSnapshot` into non-serializable no-follow `GitRootHandle`/`GitDirHandle` handles (never serialized/logged/rendered), absolute host roots never enter args/logs/events/renders, remote/credential fields are refused `UnknownField`, `GitProfileCatalog`/`GitProfileRootResolver` are injected seams and not canonical provider ports, and absent/unknown/unapproved profile resolves `GitProfileNotFound` (`info`) with zero Git/Store/Graph call. `GitProfileRootResolver.resolveSnapshot(profiles, ctx)` resolves all roots/gitDirs atomically, rejecting duplicate or overlapping roots/gitDirs across profiles `GitProfileNotFound` before snapshot publication or handles are issued.
- **INV-SC-28:** D-31 `GitPort` declares exactly the canonical `status`, `diff`, `log`, `branches`, `stage`, `unstage`, `commit`, `checkout`, `listFiles`, `readFile`, `writeFile` operations; all requests/results are closed, bounded by canonical Git limits, local-only (`OperationUnsupported` for network/remote/submodule/credential operations), and never accept host paths, caller-controlled options, environment, hooks, config, executable, or shell fields. `GitWriteFileInput.guard` is the closed union `{kind:'absent'}|{kind:'sha256',sha256}` required exactly one variant (missing -> `MissingField`; both/malformed/extra -> `InvalidArgument`); each write is per-file atomic (temp+fsync+rename) with no global multi-file atomicity claim; guard mismatch -> `ConflictError` zero target write; export apply post-write digest verification mismatch -> `ExportMismatch`. Partial export failure after >=1 written file emits bounded `emerald.git.changed` operation `export-apply` with `changedCount`, logs bounded `writtenCount`, and returns refusal `ExportMismatch`/`ProviderError` with no success receipt; clients refresh worktree status after any `export_apply` refusal; the external concurrent-writer check-to-rename race is a narrow accepted exception only for operator-approved exclusive profile roots (reference L1 `oracle-and-exceptions`). Worktree paths are project-relative via `validateGitWorktreePath` (`.git` segments refused `PathInvalid`; containment owned by `git-management`); dirty/conflicted mutations refuse `GitWorktreeDirty`; readOnly profile mutation refuses `ReadOnlyProject`; no raw stderr/argv/env/host path/credential/source/diff/commit body leaks to logs/errors/events (bounded structured diff tool output is never logged).
- **INV-SC-29:** D-31 sync preview/apply request/result shapes are closed and tool-facing; previews take only `profileId` (project/paths derived from profile) and results expose required `profileVersion`/`planHash` plus bounded items/conflicts/token; apply inputs take only `previewToken` (extra `profileId`/`projectId`/`expectedPlanHash` -> `UnknownField`), whose single-use CSPRNG token record (never `IdPort`, never logged, returned only as opaque `previewToken`) binds issuer/kind/profile/project/profileVersion/planHash/fence and is atomically validated (expected binding checked) and consumed before revalidation; malformed token -> `InvalidArgument`, unknown/consumed/replayed -> `CascadePreviewRequired`, issuer/binding/expiry mismatch -> `ConflictError`; tokens expire within `MAX_GIT_PREVIEW_AGE_MS`, active previews capped by `MAX_ACTIVE_GIT_PREVIEWS` (evict expired only; full -> `RateLimited` subject `git-preview-store`, never evict live). Export apply writes per-file atomically with mandatory closed guard union absent|sha256 and post-write re-read digest verification (`ExportMismatch` on drift; no global multi-file atomicity claim; residual external-writer race is a narrow accepted exception only for operator-approved exclusive profile roots referencing L1 `oracle-and-exceptions`); partial failure after >=1 written file emits bounded `emerald.git.changed` `export-apply` with `changedCount`, logs bounded `writtenCount`, refusal `ExportMismatch`/`ProviderError` carries no success receipt, and clients refresh worktree status after any `export_apply` refusal; import requires complete non-truncated enumeration before delete classification (`truncated` -> `OversizeInput` zero staging); extended `GitSyncConflict.kind`/`GitImportClassification` values validate closed. Revalidation drift/conflicts return `ConflictError` zero worktree/Gnosis mutation. `emerald.git.import_apply` returns flat authoritative `GitImportStageResult` only (no wrapper shape) and always stages homogeneous review items through D-23 (one modify batch item, one add per new file, one delete per deleted file; bounded by `MAX_GIT_SYNC_FILES`) with closed candidate kinds and deterministic idempotency keyed by `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending); zero Gnosis mutation before approval; mixed change kinds are not one global atomic batch; `GitChangedEvent.operation` is restricted to mutation operations `stage`/`unstage`/`commit`/`checkout`/`export-apply` with optional `changedCount`.
- **INV-SC-30:** D-31 reviewed review targets/candidates and approval bindings extend `ReviewTarget` with optional closed `changeKind` (`modify`/`add`/`delete`) and delete-only required `manifestBaseRevision` without weakening legacy validation when `changeKind` is absent; add targets use exact canonical `GIT_PENDING_DOCUMENT_ID_FORMULA` documentId (`pending-<sha256(projectId:path).slice(0,24)>`), baseRevision 0, `priorState:'absent'`, `graphHash === GIT_ABSENT_GRAPH_HASH`, candidate `candidateGraphHash`, required `path`, and forbidden `manifestBaseRevision`; delete targets require `priorState:'existing'`, `path`, `manifestBaseRevision`, and `candidateGraphHash === GIT_ABSENT_GRAPH_HASH`; modify targets require existing real documentId/path/revision/hash and no `manifestBaseRevision`. Add candidates require bounded title/tags/manifestBaseRevision, reject exact `emerald` (`GIT_AUTHORITY_TAG_EXACT`) and any `emerald:*` tag (`GIT_AUTHORITY_TAG_PREFIX`, canonical `GIT_AUTHORITY_TAG_RULE`/`isReservedGitAuthorityTag`) with `InvalidArgument` field `/tags`, map unregistered language to `UnsupportedLanguage` and candidate language != `candidateGraph.language` to `InvalidArgument` field `/language` (not `SchemaMismatch`), and validate closed `SourceFileGraph`/candidateGraphHash consistency (`GraphInvalid`/`InvalidArgument`); modify candidates have unique paths and are approved through the authoritative `ApproveStagedBatchInput` discriminated union (GS mirrors exactly)/`approveStagedBatch` which revalidates unique manifest path/documentId binding under project lock and preserves committed title/tags (`ConflictError` zero mutation on drift). `CodeStorePort.approveStagedDeletion` validates `reviewId`, `correlationId`, `projectId`, `documentId`, `path`, `manifestBaseRevision`, `expectedRevision`, `expectedGraphHash`, and `expectedCandidateGraphHash`; closed-input validation occurs before lock/engine: absent -> `MissingField`, present but not canonical absent graph hash -> `InvalidArgument` field `/expectedCandidateGraphHash`, stale/conflict state -> `ConflictError`; it is called solely by the `editor-ui` human-window-admin review handler, project-locks and revalidates unique manifest path/documentId binding, document revision/graph hash, path binding, atomically removes the manifest entry and deletes the committed document only when the engine supports one atomic batch (otherwise `OperationUnsupported` zero mutation, no manifest-first fallback), reconciles lost replies via `StagedDeletionReceipt {status:'deleted'|'reconciled', deleted:true}`, and returns `ConflictError` with zero mutation on stale/conflict/duplicate/ambiguous binding. `deleteSourceDocument` remains optional orphan compensation for an uncommitted failed-import orphan and is never reused for committed source deletion; no review provider port is added.
- **INV-SC-31:** D-31 explicit human-origin staging allowance aligns to canonical `reviewPolicy.explicitHumanStaging` (`EXPLICIT_HUMAN_STAGING_TOOLS`, `ALLOW_SAME_HUMAN_APPROVAL`, actions `approve`/`approve-all` evaluated per item): `emerald.git.import_apply` is always staged for human approval regardless of the general `reviewRequired` setting and trusted origin, using trusted host-stamped closed `ReviewStageDelivery` provenance (`validateReviewStageDelivery`; never carries/retains `InvocationHandle`) verified by `editor-ui` (missing/untrusted/forged/mismatched delivery -> `NotAuthorized`/`InvalidArgument` zero staging). A human window admin (Emerald Operator authority) may approve their own staged human-origin Git import only when `evaluateHumanSelfApproval` receives all required inputs (`reviewOrigin`, `action`, `tool`, `candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, `delivery: ReviewStageDelivery`) and proves human origin, trusted verified human window-admin delivery/provenance, `approve` or per-item `approve-all` action, canonical explicit-staging tool, Git import candidate kind, and human acting agent; missing/invalid/forged identity, provenance, or required self-approval inputs fail closed `NotAuthorized`; bulk approve-all evaluates self-approval per item and never widens. Agent/LLM/MCP self-approval remains `NotAuthorized`, non-Git human self-approval remains denied, D-20 human-window-admin-only action authority is unchanged, `editor-ui` is sole fence revalidation owner for staging/approval while GS/bridge approval routes reject fence fields (`UnknownField`), and existing unfenced review validation plus D-30 opaque `fence?: AgentFenceReviewBinding` behavior remain unchanged (no `fenceScope`/effective scope snapshot exists on bus/PendingReview; `editor-ui` re-derives scope from trusted current policy).
- **INV-SC-32:** D-31 `GIT_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.gitManagement.reservedArgKeys` list including `worktree`/`realpath`/`section` and all hardening/profile/approval keys; any reserved key appearing in Git business args is refused `UnknownField` with JSON pointer and no echoed value. Closed Git business args are exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId` (internal `GitPort` DTO `paths` is not a tool business arg); `AGENT_FENCE_RESERVED_ARG_KEYS` mirrors the full canonical `contracts.agentFence.reservedArgKeys` including gate additions and canonical keys (`paths`/`scope`/etc.) remain fail-closed; tests iterate every canonical key instead of stale subsets. No reserved-key exception exists and no new refusal, limit, tool, event, or provider-port/review-port name is introduced.

## 5. Integration rules

- Feature modules import only this public surface and their own internal files; they do not import sibling modules.
- A new port or refusal is a canonical change routed through L1, not a local addition.
- Error mapping: Gnosis wire codes map to canonical refusals; unknown statuses become `EngineError` or `InternalError` without leaking the engine body.
- `Outcome` failures are logged exactly once at the owning boundary that creates the refusal; callers propagate `correlationId` and do not duplicate the log entry.
- AI tier checks run at the tool gate using `requireAiTier`; `AiTierDenied` is logged once at `warn` with canonical refusal metadata and no tier bypasses citations, previews, or graph authority.
- D-07 interim export uses the Emerald compiler; Gnosis rejected export request is tracked at L1 and does not create a second export authority.
- D-17/D-21/D-22 bridge routes fail closed `Unauthenticated` with zero engine call/mutation until the FR-FOUNDATION-01 Option A trusted invocation-context seam and host capability/control-channel land; no unauthenticated loopback or connect/adopt fallback exists. Modules pass `ServiceRequestOptions { invocation }` on service requests; tokens/capabilities never cross into args, logs, or renders; bridge validates claims and revocation/key lifecycle per D-22 and derives `Authorship` only via `mapAuthorship`.
- D-10 test instrumentation and D-12 language adapters are separate foundation modules behind declared ports; shared contracts declares the contracts only.
- D-18/D-21 transport context is supplied once by the trusted gate/`InvocationHandle` and carried separately from business args; internal port calls carry explicit correlation parameters, and `ServiceRequestOptions.invocation` is the only host-capability handoff.
- D-19/D-23 review staging: `mcp-contract`/tool gate resolves trusted `ChangeOrigin` and, when Review Required applies, the gated handler sends a correlated `ReviewStageRequest` on the foundation event bus (`emerald.review.stageRequest`) to `editor-ui` instead of committing; `editor-ui` verifies trusted host-stamped closed `ReviewStageDelivery` metadata (`validateReviewStageDelivery`; missing/untrusted/forged/mismatched -> `NotAuthorized`/`InvalidArgument` zero staging; never carries/retains `InvocationHandle`), validates/stages the non-authoritative `PendingReview`, dedupes deterministically on `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; same key with differing canonical payload hash -> `InvalidArgument` zero staging/no duplicate pending), and replies on `emerald.review.stageReply` with `ReviewStageReply` (`reviewId`, `expiresAt`, highlights/targets or `Refusal`). No review provider port or sibling call exists. The gated tool returns `ReviewStageResult` `{status:'review-required', reviewId, highlights, targets}`. `editor-ui` owns the in-memory review store/tombstone lifecycle and queue pane; shared contracts defines types/validators only.
- D-24 staged approval: `editor-ui` review action handler is the sole approver and calls `CodeStorePort.approveStagedBatch` after base-revision/graph-hash revalidation; the authoritative `ApproveStagedBatchInput` discriminated union is mirrored exactly by GS; `refactor-cascade` registers no committer and never commits approved reviews. Review-approval stale/conflict -> `ConflictError` + `stale` tombstone, no overwrite; direct `emerald.refactor.apply` still maps stale to `CascadePlanStale`.
- D-20 review action authority is checked at the tool gate with `requireReviewActionAuthority`; refusal logs use canonical `SessionRequired`/`NotAuthorized` at `warn` and never mutate review or authority state. Required `ReviewSelfApprovalInput` inputs (`reviewOrigin`, `action` approve/approve-all per item, `tool`, `candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, trusted `delivery: ReviewStageDelivery`) fail closed when missing/invalid/forged/untrusted; this is the narrow human-review exception to D-06 parity.
- Review comment boundary: the event/log copy is always redacted and bounded to `MAX_LOG_DETAIL_CHARS`; agent feedback is a separate bounded-intact copy (<= `MAX_REVIEW_COMMENT_CHARS`) and must not be sourced from a redacted log record.
- Review stage transport events `emerald.review.stageRequest`/`emerald.review.stageReply` are metadata/bounded-candidate envelopes only: no source text (except bounded candidate graph payloads on the private bus), no secrets/tokens/capabilities, no raw host paths, no `fenceScope`/effective scope snapshot/effective scope rules/excluded paths/anchors/policy body, and no `InvocationHandle`; only opaque `fence?: AgentFenceReviewBinding` may be carried (required iff active fence). Host-stamped `ReviewStageDelivery` metadata is verified separately; malformed payloads, untrusted/forged/mismatched delivery, or correlation mismatch are refused without staging or authority mutation.
- D-30 fence enforcement ownership: shared contracts owns the closed types, validators, digests, intersection/narrowing evaluator, and pure path/range/section/signature/derived/test-run predicates only. `mcp-contract` resolves/freezes immutable `AgentFenceContext` from the trusted handle/operator snapshot/request envelope via `PrincipalResolver.resolveFence` (concrete implementation; no new provider port, D-05 unchanged), checks identity/tool/envelope before handler and refuses pre-handler with zero handler/provider/store calls; module handlers enforce read projections, edit/section/derived/test-run scopes, and log once; `editor-ui` is the sole fence revalidation owner for review staging/approval using trusted current policy and stored opaque `fence?: AgentFenceReviewBinding` (required iff active) while re-deriving/validating effective scope from the trusted current-policy provider for the acting-agent principal (no `fenceScope`/effective scope rules/paths/anchors/policy body on the bus or in `PendingReview`), while GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`); `gnosis-store` bridge authoritatively re-enforces operator blanket/per-principal policies on other store routes from authenticated claims (`sub`/`kind`/`module`), with request-scoped narrowing enforced at the gate/handlers and bound into staged review; `code-graph` owns stable line-node anchor reconciliation and declaration-signature/read-projection helpers. Operator policy is written only by human window-admin settings panel/IPC, never MCP/agent/module; human UI and D-20 review actions stay unfenced and cannot widen an agent fence. Fence policy bodies, excluded paths, anchors, effective scope rules, source text, and capability material never enter logs, review bus payloads, or renders.
- D-31 Git sync and review boundaries: `git-management` owns `GitPort` implementation, operator Git profile catalog/root-resolver consumption (`profileVersion`, opaque no-follow handles, `resolveSnapshot` atomic all-root resolution rejecting duplicate/overlapping roots/gitDirs `GitProfileNotFound` before publication/handles), `pane-emerald-git`, tools, export/import preview/apply, and read-only `emerald-git` service authorization; it never mutates Gnosis authority and stages homogeneous import review items over existing D-23 event bus only (no sibling calls, no review provider port). Preview/apply DTOs are tool-facing (preview input only `profileId`, result includes `profileVersion`/`planHash`; apply input only `previewToken`), token records are CSPRNG (never `IdPort`) and bind issuer/kind/profile/project/profileVersion/planHash/fence and are consumed before revalidation (capacity evicts expired only else `RateLimited`); export apply uses required closed guard union per-file atomic writes and verifies post-write digests (`ExportMismatch` on drift; no global multi-file atomicity; partial failure after >=1 written file emits bounded `emerald.git.changed` `export-apply` with `changedCount` and logs bounded `writtenCount`; `ExportMismatch`/`ProviderError` carries no success receipt; clients refresh worktree status after any `export_apply` refusal; external concurrent-writer check-to-rename race is a narrow accepted exception only for operator-approved exclusive profile roots referencing L1 `oracle-and-exceptions`). `emerald.git.import_apply` returns flat authoritative `GitImportStageResult` only (no wrapper shape) with idempotency keyed by `(tool, correlationId, requestId, canonicalPayloadHash)` (same key+same payload returns prior success reply/reviewId; differing payload hash -> `InvalidArgument` zero staging/no duplicate pending); add candidate tags reject exact `emerald` and `emerald:*` (`InvalidArgument` field `/tags`), language maps unregistered -> `UnsupportedLanguage` and mismatch vs `candidateGraph.language` -> `InvalidArgument` field `/language`, pending documentId uses exact `GIT_PENDING_DOCUMENT_ID_FORMULA`, and `ApproveStagedBatchInput` discriminated union is authoritative with GS mirroring exactly. `editor-ui` remains sole review store owner and sole caller of `CodeStorePort.approveStagedBatch`/`approveNewSourceDocument`/`approveStagedDeletion`; deletion approval is human-window-admin review action only, closed-input validates `expectedCandidateGraphHash` before lock/engine (absent -> `MissingField`; non-sentinel -> `InvalidArgument` field `/expectedCandidateGraphHash`; stale/conflict state -> `ConflictError`), and commits only on an engine supporting one atomic batch (unsupported -> `OperationUnsupported` zero mutation, no manifest-first fallback). Explicit human-origin staging allowance and human self-approval apply only to staged Git import as aligned to canonical `reviewPolicy.explicitHumanStaging` with trusted host-stamped `ReviewStageDelivery` provenance verified by `editor-ui`; required self-approval inputs (`candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, `delivery`) fail closed, bulk approve-all evaluates self-approval per item, and agent/LLM/MCP self-approval remains denied. First-increment active agent fences default-deny all Git tools at `mcp-contract` gate before any Git/Store/CodeGraph call; human window UI remains unfenced; no Git-specific fence scope is defined in shared contracts; review staging/approval carries opaque `fence?: AgentFenceReviewBinding` only (no `fenceScope`). `GIT_RESERVED_ARG_KEYS` validates against the full canonical `contracts.gitManagement.reservedArgKeys` (incl. `worktree`/`realpath`/`section`) and `AGENT_FENCE_RESERVED_ARG_KEYS` against the full canonical `contracts.agentFence.reservedArgKeys` incl. gate additions; Git business args use exactly `worktreePaths`/`path`/`target`/`targetKind`/`commitRef`/`limit`/`message`/`createBranch`/`previewToken` plus validated opaque `profileId` so canonical `agentFence.reservedArgKeys` (`paths`) remains fail-closed. Git profile root refs stay opaque, resolved only through `GitProfileRootResolver` into non-serializable handles, and logs/refusals/events/results/renders never expose raw host paths, credentials, stderr/argv/env, or source/diff/commit bodies (except bounded structured `diff` tool output). Git logging ownership is gate -> owning module and stage refusal -> `editor-ui` only with no duplicate producer log.

## 6. Dependencies and consumers

Consumes nothing but canonical JSON. Consumed by every other subdivision. No dependency cycles.


- `CodeStorePort.getFencedFileDocument(input: GetFileInput): Promise<Outcome<FencedProjectionView>>` (optional D-30 fenced projection read; bridge authoritative, fail closed if unsupported).


- **D-30 effective digest and review scope:** `AgentFenceContext.fenceDigest` is `sha256_hex(UTF8(canonicalJsonString({policyDigest, requestDigest: requestDigest ?? null})))` and partitions caches; `ReviewStageRequest`/`PendingReview` carry only opaque non-secret `fence?: AgentFenceReviewBinding` (required iff active fence; absent for unfenced/human); reply carries no fence binding; no `fenceScope`/effective scope snapshot, effective scope rules, excluded paths, anchors, or policy body exists on the event bus or in `PendingReview`. `editor-ui` is the sole fence revalidation owner and re-derives/validates effective scope against a trusted current-policy provider for the acting-agent principal before staging/approval; missing required binding `MissingField`, malformed/forged/mismatched binding `InvalidArgument`, candidate outside derived scope `AgentFenceDenied`, policy narrowing/revocation/digest change `ConflictError`; GS/bridge approval routes remain human-only and reject fence fields (`UnknownField`).
- **D-30 projection and query rule:** `FencedProjectionView` is the shared closed projection shape (`projection:'fenced-graph-projection'`, nonAuthoritative, sourceSchema, file, mode, lines, fragments, tokens, declarations, fenceDigest/projectionHash) exported by shared-contracts and returned by optional `CodeStorePort.getFencedFileDocument`; code-graph's `FencedGraphProjection` aliases it. Baseline adds no scoped query predicate to `CodeStorePort.query`: subset-fenced semantic search refuses `AgentFenceDenied` before store/provider; whole-project readable fences may use existing query.
- `GitPort` operations are implemented by `git-management` and declared in shared contracts only; `GitProfileCatalog` and `GitProfileRootResolver` (`resolve`/`resolveSnapshot` atomic all-root resolution rejecting duplicate/overlapping roots/gitDirs `GitProfileNotFound` before publication/handles) are consumed by `git-management` as injected trusted operator-profile/root seams (not canonical provider ports); `git-management` and `oracle-harness` alignment notes, fixtures, and tests mirror this shared `resolveSnapshot` API and overlap rejection. `ApproveStagedBatchInput` discriminated union is authoritative and mirrored exactly by `gnosis-store`; `CodeStorePort.approveStagedDeletion` is declared here and implemented by `gnosis-store`, called only by `editor-ui`; no review port or Git-profile port is added to canonical `providerPorts`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
