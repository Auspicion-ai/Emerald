# MCP Contract — L3 Design

- **Subdivision:** `mcp-contract` · **Status:** DRAFT.
- **Boundaries:** pure catalog/authorization contract library plus per-call gate. No filesystem, network, store, provider, UI render, review store, review provider port, or module internals. Consumes `shared-contracts` and canonical JSON only.
- **Applied rulings:** D-09 (four AI tiers, `minAiTier` vs operator tier, `AiTierDenied`), D-17 Option A (FR-FOUNDATION-01 host capability), D-18 (transport context outside business args), D-19/FR-EMERALD-01 (Review Required policy interception, trusted `ChangeOrigin` incl. `human`, review action tools, comment/feedback/event rules), D-20 (review action authority window admin (Emerald Operator authority)-only, `mcpExposed:false`, `selfApprovalDenied:true`, narrow D-06 exception), D-21 Option A (trusted foundation invocation-context seam with opaque `InvocationHandle`; module passes it on service requests; host mints per-call signed capability; bridge derives `Authorship` via canonical `mapAuthorship`), D-22 Option A (authenticated host→bridge control channel for key distribution/`kid` rotation overlap and immediate principal/session/module/jti revocation; short-lived per-call signed capabilities), D-23 Option B (event-bus staging via canonical `emerald.review.stageRequest`/`emerald.review.stageReply`; no review provider port), D-24 Option A (`editor-ui` review action handler is sole approver via `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer; stale review -> `ConflictError`), canonical `app-namespace-claimed`, pre-commit-only post-condition with post-commit ok receipt warning. D-04/D-07/D-10/D-12 affect consumed canonical/tool metadata only.

## 1. Planned signatures

```ts
import type {
  ChangeOrigin,
  ServiceRequestOptions,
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
  ReviewStageEventName,
} from 'shared-contracts'

export type FoundationRole = 'guest' | 'user' | 'admin'
export type TransportKind = 'stdio' | 'http' | 'window'
export type Authorship = 'Agent' | 'Operator' | 'User'
export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
export type { ChangeOrigin } from 'shared-contracts' // canonical reviewPolicy.changeOrigin.type: 'llm' | 'mcp' | 'human'
export interface InvocationHandle { readonly opaque: unique symbol } // same opaque brand as shared-contracts; re-exported, never constructed locally
export type ModuleName = 'emerald-editor' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests'
export type ToolGroup =
  | 'read' | 'dispatch' | 'graph' | 'code' | 'module' | 'data'
  | 'emerald-edit' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests'
  | 'emerald-review'

export interface Principal {
  readonly actorId: string
  readonly transport: TransportKind
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly authorship: Authorship
  readonly grantedGroups: readonly ToolGroup[]
  readonly aiTier: AiTier
  readonly reviewRequired: boolean        // operator/workspace setting snapshot; independent of aiTier; never from args
  readonly sessionId?: string
}

export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<Principal>
}

export interface CatalogEntry {
  readonly tool: string
  readonly internalName: string
  readonly module: ModuleName
  readonly group: ToolGroup
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: AiTier | null
  readonly reviewGated: boolean            // canonical toolCatalog[].reviewGated; equal to reviewPolicy.gatedTools membership; false for review actions
  readonly mcpExposed: boolean
  readonly allowedTransports: readonly TransportKind[]
  readonly allowedRoles: readonly FoundationRole[]
  readonly selfApprovalDenied: boolean
  readonly argSchema: ClosedSchema
  readonly handler: ToolHandler
  readonly postCondition?: ToolPostCondition
}

export interface ToolRegistration {
  readonly tool: string
  readonly internalName: string
  readonly group: ToolGroup
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: AiTier | null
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
  readonly mcpEntries: readonly CatalogEntry[]   // mcpExposed:true only; MCP registration/tools-list source
}

export interface ReviewGateMetadata {
  readonly policyEnabled: boolean
  readonly reviewGated: boolean            // entry.reviewGated from canonical per-tool metadata
  readonly stageRequired: boolean          // policyEnabled && reviewGated && (origin === 'llm' || origin === 'mcp')
  readonly actingAgent: ReviewActingAgent  // shared type: {principalId, transport, tool, correlationId}
}

export interface ToolInvocation {
  readonly tool: string
  readonly uiAction?: string
  readonly args: unknown                   // closed business object; never carries authority, provenance, review-action, or transport context
  readonly invocation: InvocationHandle   // D-21 opaque host-minted handle bound to authenticated transport/session/principal/roles/kind/correlation
  readonly origin: ChangeOrigin            // D-19 required trusted transport/proposal-lineage metadata; never inside args
  readonly correlationId?: string          // supplied by trusted gate/transport envelope, never inside args
  readonly requestId?: string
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
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}

export interface ToolContext {
  readonly principal: string               // authenticated principal id; never token/capability material
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly transport: TransportKind
  readonly sessionId?: string
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly review: ReviewGateMetadata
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

export type ToolHandler = (args: Readonly<Record<string, unknown>>, ctx: ToolContext) => Promise<Outcome<unknown>>
// Pre-commit only. Post-commit verification mismatch is returned by the handler as
// an ok:true receipt carrying an explicit warning/verification field.
export type ToolPostCondition = (args: Readonly<Record<string, unknown>>, result: unknown, ctx: ToolContext) => Outcome<void>

export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}

export function resolveUiAction(action: string): Outcome<{ action: string; tool: string }>
export function listVisibleTools(principal: Principal, entries: readonly CatalogEntry[]): Outcome<readonly CatalogEntry[]>
export function listMcpTools(entries: readonly CatalogEntry[]): readonly CatalogEntry[]

export class ToolCatalog implements ToolCatalogPort {
  constructor(deps: { clock: ClockPort; ids: IdPort; log: LogSink; principalResolver: PrincipalResolver; catalog?: readonly CatalogEntry[] })
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
  invokeAction(input: { uiAction: string; args: unknown; invocation: InvocationHandle; origin: ChangeOrigin; correlationId?: string; requestId?: string }): Promise<Outcome<ToolOutcome>>
  listVisible(invocation: InvocationHandle): Outcome<readonly CatalogEntry[]>
  listMcp(): readonly CatalogEntry[]
}
```

`shared-contracts` owns the one shared review/highlight/origin type set (`InvocationHandle`, `ServiceRequestOptions`, `ChangeOrigin` incl. `human`, `ReviewActingAgent`, `ReviewHighlightRange {startLine, endLine}`, `ReviewHighlight {documentId, path?, ranges: ReviewHighlightRange[]}`, `ReviewTarget {documentId, path?, baseRevision, graphHash, candidateGraphHash, highlightRanges: ReviewHighlightRange[], priorState}`, `PendingReview`, `PendingReviewStatus`, `ReviewStageResult`, `ReviewStageRequest`, `ReviewStageReply`, `ReviewStageSuccessReply`, `ReviewStageRefusalReply`, `ReviewFilter`, `ReviewBulkSnapshot`, `ReviewAction`, `ReviewBulkAction`, `ReviewComment`, `ReviewAgentFeedback`, `ReviewPolicy`, `ReviewEventName`, `ReviewStageEventName`); mcp-contract consumes/re-exports those names and defines no `changeOrigin` field alias, `principalHandle`, top-level `reviewRequired`, or alternate highlight/target shape. The frozen invocation shape is exactly `invocation: InvocationHandle` + required `origin: ChangeOrigin` + immutable `review: ReviewGateMetadata` on `ToolGate`/`ToolContext`; `ToolContext` mirrors shared-contracts (`principal` id, `actor`, `authorship`, `roles`, `kind`, `transport`, `sessionId?`, `origin`, `review`, `correlationId`, `requestId?`, `tool`, `uiAction?`, `at`) and carries `invocation: InvocationHandle` for D-21 service-request forwarding.

The trusted foundation transport adapter implements `PrincipalResolver`: it maps the host-minted opaque `InvocationHandle` (D-21; bound per tool/action call to authenticated transport/session/principal/roles/kind/correlation) plus foundation auth/session records and the operator settings snapshot (granted groups, AI tier, and `reviewRequired`) to `Principal`, never accepting renderer-constructed objects, token values in args, or body overrides (D-17/D-21/FR-FOUNDATION-01). D-22 key distribution/rotation and immediate revocation via the authenticated host→bridge control channel are enforced host/bridge-side; a revoked/expired handle/session/capability fails closed and no token/key/capability material enters this library. The same trusted boundary constructs the required `ToolInvocation.origin` from authenticated transport and trusted proposal lineage: `human` for human window direct UI/editor actions, `mcp` for authenticated MCP transport calls (`http` token or stdio MCP tool calls), and `llm` only with a trusted LLM proposal-lineage marker; it is never read from business `args`. `ToolCatalog.invokeAction` resolves the action to its single canonical tool via `resolveUiAction`, carries the trusted `invocation` and `origin` supplied by the trusted boundary (no renderer-supplied origin/actingAgent/review), then calls the same internal gate/handler as `invoke` with both `uiAction` and `tool`. `validate` returns `Outcome<ToolGate>` and never calls a handler. `invoke` re-runs the complete gate from the raw `ToolInvocation` and never trusts a previously returned `ToolGate`.

## 2. State, transitions, invariants

- **Catalog states:** `empty` -> `declared(entries)` per module; declaration runs on a copy-on-write snapshot and swaps only on full success. A refusal leaves the previous snapshot untouched; duplicate public leaf returns canonical refusal `app-namespace-claimed` and registers zero entries from that module. `DeclaredModule.mcpEntries` is the frozen `mcpExposed:true` subset; review action entries are never MCP-registered.
- **Call states:** `invocation` -> (steps 1–5) -> `ToolGate` -> (step 6 handler) -> handler `Outcome` -> (step 7 pre-commit post-condition) -> `ToolOutcome` or refusal. Any refusal at steps 1–5 returns before handler invocation. Handler refusals propagate unchanged; sync/async throw or pre-commit post-condition failure becomes `InternalError`; post-commit verification mismatch is an `ok:true` receipt warning passed through without rollback claim.
- **Immutability:** stored `CatalogEntry` records and returned `ToolGate`/`ToolContext`/`ToolOutcome` values are frozen; `normalizedArgs` is a deep frozen plain-object copy. `invocation`, `origin`, and `review` metadata are frozen copies and are never derived from `args` or mutable settings mid-call. Input arguments are never mutated or coerced.
- **Authority purity:** `Principal` is built only from foundation auth/session and operator settings by `PrincipalResolver.resolve(invocation, ctx)` on the opaque D-21 `InvocationHandle`; `ToolInvocation` and `invokeAction` carry only that opaque host-minted handle, never a renderer-constructed `Principal` object. An absent/forged/expired/revoked handle is `NotAuthorized`/`SessionRequired` (or `Unauthenticated` for HTTP token/capability) before catalog lookup. Arguments cannot supply `origin`, `changeOrigin`, `actingAgent`, `review`, `reviewRequired`, `bulkAction`, `roles`, `role`, `authority`, `caller`, `principal`, `groups`, `grantedGroups`, `actor`, `authorship`, `correlationId`, `requestId`, `token`, `cookie`, `session`, `capability`, `aiTier`, `minAiTier`, or `action` (D-18/D-19); `action` is reserved on all tools and never confers review authority; `bulkAction` is allowed only on `emerald.review.bulk` as the shared closed non-authority enum (`approve-all`/`reject-all`/`revise-all`). No method mutates grants, AI tier, `reviewRequired`, or review state.
- **Authorship mapping:** canonical `contracts.authorshipMapping` / `mapAuthorship` is the single source (no duplicated prose): agent/[]/stdio|http->Agent (kind=agent; roles empty; non-empty roles refused); human/admin/stdio|window|http->Operator; human/user/http|window->User; human/guest/http|window->User read-only; roles are the foundation role set with precedence admin>user>guest and operator is not signed. Omitted combinations fail closed (`NotAuthorized` at gate, `Unauthenticated` at bridge). The bridge derives Authorship via canonical `mapAuthorship` from host-signed principal attributes (D-21/D-22); no precomputed authorship is trusted from args/bodies.
- **Trusted origin mapping:** the trusted adapter supplies required `origin`; `human` only for human `window` direct actions without LLM lineage, `mcp` for `http`/`stdio` MCP tool invocations and agent principals, `llm` only with trusted LLM proposal lineage. Missing `origin` -> `MissingField`; wrong type -> `InvalidArgument`; unknown enum -> `ValueOutOfRange`; an explicit origin inconsistent with the authenticated transport/principal/lineage (agent/MCP/stdio claiming `human`, `llm` without trusted lineage, window human claiming `mcp`, review action not `human`) is `NotAuthorized`. `invokeAction` never accepts origin/actingAgent/review fields from the renderer or args.
- **Group checks:** unknown groups in `grantedGroups` fail closed `NotAuthorized`; a canonical tool group absent from `grantedGroups` -> `ToolGroupDisabled`; `guest` on `mutates:true` (including `emerald.project.open` in `emerald-edit`) -> `NotAuthorized`. Grant changes from operator settings apply on the next invocation.
- **Review action authority (D-20/D-24):** canonical `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk` are group `emerald-review`, `mutates:true`, canonical UI actions, `minAiTier:null`, `reviewGated:false`, `mcpExposed:false`, `allowedTransports:['window']`, `allowedRoles:['admin']`, `selfApprovalDenied:true`, owned by `emerald-editor`. A non-window/MCP/agent/LLM caller is refused `NotAuthorized`; a window principal without live session `SessionRequired`; a window `user`/`guest` `NotAuthorized`; missing `emerald-review` grant `ToolGroupDisabled`; non-`human` `origin` `NotAuthorized`. Review tools are absent from `mcpEntries`/`listMcpTools`/MCP `tools/list` and refused on any MCP invocation before args/handler. The `editor-ui` review handler is the sole staged-change approver and calls `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer; the handler additionally denies self-approval (`pending.actingAgent.principalId === ctx.principal` -> `NotAuthorized`, no mutation). Stale/conflict approval returns canonical `ConflictError` and marks the review stale with zero authority overwrite; direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
- **AI tier check (D-09):** when a catalog entry has non-null canonical `toolCatalog.minAiTier`, the operator-configured `principal.aiTier` (canonical `aiTiers`/`AI_TIER_ORDER` `none` < `non-generative` < `non-code` < `full`, checked via shared `requireAiTier`) must be at least that tier; otherwise refuse `AiTierDenied` before args/handler. Tier comes only from the operator settings snapshot via the trusted resolver; args, handles, or principals cannot raise it. Full-tier comment/code edit proposals still apply only through explicit `emerald.file.save`/`emerald.refactor.apply` previewed/gated calls. `reviewRequired` is independent of the tier and checked after tier/authority gates.
- **Review Required policy interception (D-19/D-23):** canonical per-tool `toolCatalog[].reviewGated` is explicit on every row and must equal `reviewPolicy.gatedTools` membership; the gated set (`emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, `emerald.attribution.propose`, `emerald.fact.compile`) is `reviewGated:true`, `mutates:true`, not review action tools; all other tools are `reviewGated:false`. `stageRequired = principal.reviewRequired && entry.reviewGated && (origin === 'llm' || origin === 'mcp')`. The gate attaches immutable `review` metadata to `ToolGate`/`ToolContext` and never mutates authority, holds pending reviews, calls a review-store port (none exists), or emits review/bus events. Handlers for `stageRequired:true` build/validate the candidate normally, make zero authority mutation, send a correlated closed/bounded shared `ReviewStageRequest` over the foundation event bus (`emerald.review.stageRequest`) to editor-ui's review owner, await correlated shared `ReviewStageReply` (`emerald.review.stageReply`: `ReviewStageSuccessReply` with `ReviewStageResult` or `ReviewStageRefusalReply`), and return shared `ReviewStageResult {status:'review-required', reviewId, highlights: ReviewHighlight[], targets: ReviewTarget[]}`. `stageReply` refusals, including queue-full `OversizeInput` at `MAX_PENDING_REVIEWS`, propagate unchanged. Human origin remains normal unless explicitly routed by UI/editor-ui; review action tools are never staged.
- **Pending/stale lifecycle and bulk pass-through (P4-06/07/08):** expiry/withdraw in editor-ui transitions `pending -> stale`, clears `candidateChange` to `null`, retains the metadata tombstone until pruning/withdraw, and excludes stale items from the pending filter; a late action on a stale/expired tombstone returns canonical `ConflictError` (never `InvalidState`), logged once by the handler with zero authority mutation. `emerald.review.bulk` carries shared `{bulkAction, filter, reviewIdSnapshot, expectedCount, comment?}`; snapshot length is bounded by `MAX_PENDING_REVIEWS` (`OversizeInput`); whole-snapshot revalidation occurs before any mutation (`ConflictError` on changed set/status drift with zero mutation); project-group approval order is deterministic `projectId` asc then `reviewId` asc; hidden/new items are never included. Staging queue full at `MAX_PENDING_REVIEWS` is canonical `OversizeInput`, never `RateLimited`.
- **Parity:** each `layout.uiActions` row must name exactly one canonical tool whose canonical `uiAction` equals the action; each canonical tool with a non-null `uiAction` must be mapped by exactly one layout row to that tool (including `review-approve`/`review-revise`/`review-reject`/`review-bulk`). `declare` fails `SchemaMismatch` on disagreement; `invoke`/`invokeAction` revalidate. UI actions never call handlers directly. D-20 is the narrow human-review exception: review action tools share the same gate/handler for UI dispatch but have no MCP registration/invocation surface; all ordinary tools retain full parity.

## 3. Validation order and refusal contract

Validation order is fixed:

1. **Principal/group/action authority:** resolve opaque `invocation` via trusted `PrincipalResolver.resolve(handle, ctx)` and validate `Principal` shape/transport/role/authorship/aiTier/reviewRequired; HTTP absent/invalid/expired/revoked token/capability -> `Unauthenticated`; window absent/expired/revoked session -> `SessionRequired`; missing/forged/expired/revoked handle, malformed principal, unknown granted group, or `guest` mutation -> `NotAuthorized`; canonical tool group absent from `grantedGroups` -> `ToolGroupDisabled`. For canonical review action tools additionally require human `window` transport, foundation role `admin` (Emerald Operator authority), live `sessionId`, and `origin:'human'`; MCP/agent/LLM/non-window callers -> `NotAuthorized`, missing/expired window session -> `SessionRequired`, wrong window roles/non-human origin -> `NotAuthorized`, absent `emerald-review` grant -> `ToolGroupDisabled`. No argument field is inspected before this step.
2. **Catalog lookup, metadata, and AI tier:** registered entry must exist (`ToolNotFound`); entry metadata must still agree with canonical `toolCatalog`/layout including `minAiTier`, explicit per-tool `reviewGated` equal to `reviewPolicy.gatedTools` membership, `mcpExposed`, allowed transports/roles, selfApprovalDenied, and review action restrictions (`SchemaMismatch`); `uiAction` when present must resolve in `layout.uiActions` to exactly this tool and match canonical `uiAction` (`ToolNotFound` if action absent, `SchemaMismatch` if mismatch); when `entry.minAiTier` is non-null, shared `requireAiTier(principal.aiTier, entry.minAiTier, ctx)` must pass, else `AiTierDenied` before args/handler (tier denial precedes review staging metadata).
3. **Closed shape/bytes:** `args` must be a plain object; unknown or reserved key (including D-18 transport context `principal`/`actor`/`correlationId`/`requestId`, authority/tier keys, D-19 provenance/review keys `origin`/`changeOrigin`/`actingAgent`/`review`/`reviewRequired`, `action` on all tools, and `bulkAction` outside `emerald.review.bulk`) -> `UnknownField` with `field` = JSON pointer; missing required -> `MissingField`; wrong type without coercion -> `InvalidArgument`; numeric/enum bounds -> `ValueOutOfRange`; canonical JSON UTF-8 size > `MAX_TOOL_ARG_BYTES` or nesting depth > `MAX_BLOCK_DEPTH` -> `OversizeInput`. Review action business fields: `comment` string length > `MAX_REVIEW_COMMENT_CHARS` -> `OversizeInput` (`field:/comment`, descriptor only, never value); `reviewId`/bulk snapshot ids must match canonical `ids.review` pattern (`InvalidArgument`, bounded subject) and bulk snapshot array length ≤ `MAX_PENDING_REVIEWS` (`OversizeInput`); `emerald.review.bulk` accepts only shared closed non-authority `bulkAction` (`approve-all`/`reject-all`/`revise-all`) plus `filter`/`reviewIdSnapshot`/`expectedCount`/optional `comment`; filter/snapshot fields follow shared closed review schema and metadata allow-list only, never source text.
4. **Normalize/correlation:** deep frozen normalized args; supplied `correlationId`/`requestId` from the trusted invocation envelope validated against canonical id regexes and `MAX_CORRELATION_ID_CHARS` (`InvalidArgument`), missing `correlationId` minted once via `IdPort.mint('correlation')`; `actor = principal.actorId`. The host-minted `invocation` is frozen on `ToolGate`/`ToolContext` for service-request propagation; no token/capability/key is stored or logged.
5. **Trusted origin and Review Required metadata:** require `ToolInvocation.origin` (absent -> `MissingField`; wrong type `InvalidArgument`; unknown value `ValueOutOfRange`); enforce consistency with authenticated transport/principal/trusted proposal lineage (`NotAuthorized`); compute frozen `ReviewGateMetadata` (`policyEnabled = principal.reviewRequired`, `reviewGated = entry.reviewGated` from canonical per-tool metadata, `stageRequired = policyEnabled && reviewGated && (origin === 'llm' || origin === 'mcp')`, `actingAgent: ReviewActingAgent = {principalId: actor, transport: principal.transport, tool, correlationId}`); review action tools always have `stageRequired:false`.
6. **Handler invoke:** call `entry.handler(normalizedArgs, ctx)`; handler `Outcome` refusal propagates unchanged; sync throw or rejected promise -> `InternalError`. For review-gated `stageRequired:true`, handler performs normal validation and stages a non-authoritative `PendingReview` over D-23 event bus (`emerald.review.stageRequest` -> editor-ui -> correlated `emerald.review.stageReply`) with zero authority mutation and returns shared `ReviewStageResult`; `stageReply` refusals (including queue-full `OversizeInput`) propagate unchanged. For review actions, editor-ui handler/store enforces self-approval denial, sole-approver D-24 commit through `gnosis-store.approveStagedBatch`, pending→stale tombstone/late `ConflictError`, bulk `projectId` asc then `reviewId` asc ordering, event/log/comment/feedback rules.
7. **Post-condition:** optional `entry.postCondition` limited to pure/pre-commit checks. A pre-commit post-condition failure -> `InternalError` with no commit. A post-commit verification mismatch cannot be rolled back through `CodeStorePort`; handlers must return an `ok:true` receipt with an explicit verification/warning field (no no-mutation refusal after mutation) and the gate passes that outcome through without claiming rollback or reclassifying it as a refusal.

| Refusal | Originating step | Canonical level |
|---|---|---|
| `Unauthenticated`, `SessionRequired`, `NotAuthorized`, `ToolGroupDisabled` | 1 (and origin consistency 5) | `warn` |
| `AiTierDenied` | 2 | `warn` |
| `ToolNotFound` | 2 | `info` |
| `SchemaMismatch` | 2/declaration | `error` |
| `InvalidArgument`, `MissingField`, `UnknownField`, `ValueOutOfRange`, `OversizeInput` | 3/4/5/declaration (and propagated queue-full `OversizeInput` from handler) | `warn` |
| `InternalError` | 6/7 (pre-commit) | `error` |
| `app-namespace-claimed` | declaration duplicate public leaf | `warn` (canonical declaration refusal) |
| Handler refusals (for example `ReadOnlyProject`, `ConflictError` incl. stale/late review actions) | 6 pass-through | canonical level from handler's own record |

## 4. Logging contract

- Gate-originated refusals emit exactly one structured record via `shared-contracts`: `subsystem:'mcp-contract'`, canonical `level`, `event` and `operation` = canonical tool name (sanitized bounded `invalid-tool-name` when requested name is malformed/unknown), `refusal`, `correlationId`, `at`, `requestId` when present, `actor` = principal actor id (never token/cookie), `subject` = tool/module/action id or bounded valid `reviewId` (never raw malformed/filter/source value), `field` = JSON pointer when applicable, `detail` bounded to `MAX_LOG_DETAIL_CHARS` after redaction.
- `detail` is built from gate descriptors only (for example `"unrecognized key"`, `"required field missing"`, `"limit MAX_TOOL_ARG_BYTES exceeded"`, `"limit MAX_REVIEW_COMMENT_CHARS exceeded"`, `"limit MAX_PENDING_REVIEWS exceeded"`, `"tool group disabled"`, `"AI tier below minAiTier"`, `"origin not permitted"`, `"review action requires window admin session"`); raw argument values, comment text, filter/search text, source text, request bodies, tokens, cookies, capabilities, keys/control-channel material, raw host paths, and stack traces are never logged. Forbidden log keys from `tokens.json` are absent.
- Gate does not duplicate a handler-originated refusal log; the handler owns its single record and correlation/request propagation. Successful invocations emit at most one `debug`/`info` summary with tool/correlation/mutated only. A throwing `LogSink` is contained and never crashes the caller.
- Review event/log boundary: gate never emits review events or D-23 bus events and never logs comment/feedback content. `editor-ui` owns event-bus stageRequest/stageReply handling and emits `emerald.review.staged`/`approved`/`rejected`/`revise`/`comment` once with canonical payloads and redaction; `emerald.review.comment` `{reviewId, action, comment, actingAgent, target, at}` log copy is redacted and bounded (`MAX_LOG_DETAIL_CHARS`; input cap `MAX_REVIEW_COMMENT_CHARS`) while the acting-agent feedback copy is intact within `MAX_REVIEW_COMMENT_CHARS` over the separate feedback path; silent Approve/Reject emit no agent feedback event; Revise always pings; any non-empty comment is logged once and returned to the acting agent for any action; bulk shared comment is logged once per item and delivered to each item's acting agent; disconnected feedback remains in the review record/event log for reconnect.

## 5. Happy and malformed behavior

- **Happy:** canonical declarations register atomically with canonical metadata including `minAiTier`, explicit per-tool `reviewGated` (equal to `reviewPolicy.gatedTools`), `mcpExposed`, allowed transports/roles, and selfApprovalDenied; review action tools are declared by `emerald-editor`, excluded from `mcpEntries`, and mapped to canonical review UI actions; `validate` returns a frozen gate with `invocation`, required trusted `origin`, and `review` metadata; `invoke` calls the handler once, runs the pre-commit post-condition, returns `ToolOutcome` with timestamp from `ClockPort` and correlation/request ids (a post-commit handler ok receipt warning passes through as `ok:true`); UI action and MCP invocation for equivalent ordinary inputs share resolution, gate, handler, and error/log shape, including identical operator AI-tier enforcement. Review-gated `llm`/`mcp` calls receive `review.stageRequired:true` and stage non-authoritative pending review over D-23 event bus with zero authority mutation, returning shared `ReviewStageResult`; human window actions remain normal unless explicitly routed; review action tools invoked by an authenticated human window `admin` (Emerald Operator authority) session with `emerald-review` granted and `origin:'human'` reach the same handler/gate, with `editor-ui` as sole approver (D-24) and canonical review events/comment feedback rules.
- **Malformed/invalid:** unknown/malformed tool or action, ungranted/disabled group, AI tier below `minAiTier`, roles/session/token/handle/revocation denial, review action invoked by MCP/agent/LLM/non-window admin/without live session/wrong origin, self-approval attempt, missing/extra/reserved keys (including D-18 transport context and D-19 `origin`/`changeOrigin`/`actingAgent`/`review`/`reviewRequired`), missing/invalid/forged origin, wrong types, out-of-range values, oversize/deep args, oversize comment/bulk snapshot (`OversizeInput`), invalid ids, handler throw/reject, pre-commit post-condition failure, queue-full `OversizeInput`, and stale/late `ConflictError` all return typed `Outcome` refusals (or propagate handler refusals) with one redacted structured log, no catalog/handler/review-store mutation, and no uncaught throw/unhandled rejection. Gate logs never echo comment/source/filter/key values; review handler refusals propagate unchanged and are not duplicated by the gate. Expired/withdrawn pending reviews remain in the store as stale tombstones (candidate cleared, excluded from pending filter) and late actions return canonical `ConflictError` (never `InvalidState`) with zero mutation; bulk snapshots are revalidated whole and ordered `projectId` asc then `reviewId` asc.
- Relevant global vectors: `AV-01`, `AV-08`, `AV-09`, `AV-10`, `AV-11`, `AV-13`, `AV-17`, `AV-18`.

## 6. Dependencies and seams

Consumes `shared-contracts` port/types/log/validators including `InvocationHandle`, `ChangeOrigin` incl. `human`, the shared review policy/action/event/comment/feedback/highlight/target types (`ReviewHighlight`, `ReviewTarget`, `ReviewStageResult`, `ReviewStageRequest`, `ReviewStageReply`, `ReviewStageEventName`), event-bus `emerald.review.stageRequest`/`emerald.review.stageReply` payload contracts, and canonical JSON loaders. Consumed by `emerald-editor`, `emerald-refactor`, `emerald-intelligence`, `emerald-tests`, and `oracle-harness`. No sibling imports, review store access, review provider port, capability/key handling, or cycles. Seams: injected `ClockPort`/`IdPort`/`LogSink`/`PrincipalResolver`, opaque D-21 `InvocationHandle` fixtures (valid/absent/forged/expired/revoked/cross-transport), operator settings snapshots (groups + AI tier + `reviewRequired`), trusted `ChangeOrigin`/LLM proposal-lineage fixtures and mismatched-origin fixtures, fake handlers/post-conditions, event-bus `ReviewStageRequest`/`ReviewStageReply` fixtures emitting shared `ReviewStageResult`/refusals, fake review handlers emitting canonical review events/logs/feedback and ConflictError refusals, canonical/layout/minAiTier/per-tool-reviewGated/reviewPolicy mismatch fixtures, faults `auth.principal` and `mcp.toolCall`. D-17/D-21/D-22 host capability, invocation binding, and bridge control-channel lifecycle are tracked by FR-FOUNDATION-01; no anonymous fallback exists in this gate. `PendingReview` store/limits/lifecycle/fault `review.expire` belong to editor-ui and are not owned here.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
