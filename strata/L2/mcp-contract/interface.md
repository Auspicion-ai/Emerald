# MCP Contract — Interface

- **Subdivision:** `mcp-contract` · **Prefix:** `MC` · **Status:** DRAFT.
- **Kind:** pure catalog/authorization contract library and per-call tool gate; not a runtime UI module. It owns no panes, stages, store, provider, or process.
- **Purpose:** let every runtime module (`emerald-editor`, `emerald-refactor`, `emerald-intelligence`, `emerald-tests`) declare its tools against the canonical tool catalog/layout and invoke them through one principal, group, argument, provenance, review-policy, correlation, and parity gate shared by MCP callers and UI actions.
- **Canonical sources:** tool names/groups/mutates/ui actions/`minAiTier`/`reviewGated` and `reviewPolicy` come from `strata/canonical/contracts.json` and `strata/canonical/layout.json`; refusals, limits, log schema, fault points, and attack vectors come from the other `strata/canonical/*.json` files. Where the two canonical files disagree, declaration/invocation fails closed with `SchemaMismatch`; the discrepancy is a canonical-source fix for the L1 coordinator, never a local exception.
- **Ruled decisions affecting this boundary:** `D-04` (ontology types are code-graph/gnosis-store derived annotations; the gate validates only canonical tool metadata), `D-06` (structural UI/MCP parity, with the narrow D-20 review-action exception), `D-07` (file export compile is code-graph-owned with Gnosis rejected export request; the gate only gates `emerald.file.export`), `D-09` (four AI permission tiers and `AiTierDenied`), `D-10`/`D-12` (language/test adapters are separate foundation modules; the baseline gate admits only the four D-14 runtime modules), `D-17` (Option A host capability/FR-FOUNDATION-01), `D-18` (transport context is never accepted in business tool `args`), `D-19`/`FR-EMERALD-01` (Review Required staging policy, trusted `ChangeOrigin` incl. `human`, review comment/feedback/event rules), `D-20` (review action tools are window admin (Emerald Operator authority)-only canonical catalog tools with `mcpExposed:false` and `selfApprovalDenied:true`), `D-21` Option A (trusted foundation invocation-context seam: opaque `InvocationHandle` bound per tool/action call from authenticated transport/session/principal/roles/kind/correlation; module passes it on service requests; host mints per-call signed capability; bridge derives `Authorship` via canonical `mapAuthorship`), `D-22` Option A (authenticated host→bridge control channel for key distribution/`kid` rotation overlap and immediate revocation of principal/session/module/jti; short-lived per-call signed capabilities; revoked/expired capability fails closed), `D-23` Option B (correlated review staging over the foundation event bus via canonical `emerald.review.stageRequest`/`emerald.review.stageReply`; no review provider port), `D-24` Option A (`editor-ui` review action handler is sole approver via `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer; stale review approval returns canonical `ConflictError`).

## 1. Provides

- `ToolCatalogPort` (canonical provider port): `declare`, `validate`, `invoke`.
- `ToolGate`: the immutable per-call decision object that binds a validated principal, catalog entry, normalized closed arguments, the opaque `InvocationHandle`, trusted `ChangeOrigin` + immutable `ReviewGateMetadata`, correlation/request ids, and the same handler path used by MCP callers and UI actions.
- One frozen trusted invocation shape matching `shared-contracts`: `ToolInvocation`/`ToolGate`/`ToolContext` all use `invocation: InvocationHandle` (D-21) and `origin: ChangeOrigin` (D-19; `'llm' | 'mcp' | 'human'`), with `ToolContext`/`ToolGate` carrying `review: ReviewGateMetadata`; no `changeOrigin` field alias, `principalHandle`, or top-level `reviewRequired` context alias exists. `InvocationHandle` is opaque, bound by the foundation host to authenticated transport/session/principal/roles/kind/correlation on every call; handlers pass it on service requests via shared `ServiceRequestOptions { invocation: ctx.invocation }`. `ChangeOrigin` is derived only from authenticated transport and trusted proposal lineage, never read from business `args`. Review-gated handlers receive `ctx.review.stageRequired` metadata for `llm`/`mcp` origins; human direct UI edits remain normal unless the operator explicitly routes them through review in the UI.
- Review Required policy interception/metadata derived from the operator/workspace `reviewRequired` setting snapshot and canonical per-tool `toolCatalog[].reviewGated` cross-checked against canonical `reviewPolicy.gatedTools`; mcp-contract owns no `PendingReview` store and no review provider port exists. Review-gated staging crosses modules only over the foundation event bus using shared `ReviewStageRequest` (`emerald.review.stageRequest`) to the `editor-ui` review owner and correlated shared `ReviewStageReply` (`emerald.review.stageReply`: `ReviewStageSuccessReply` carrying shared `ReviewStageResult {status:'review-required', reviewId, highlights: ReviewHighlight[], targets: ReviewTarget[]}` or `ReviewStageRefusalReply` carrying canonical refusal incl. queue-full `OversizeInput`). Staging never mutates authority.
- Review action authority for canonical `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, and `emerald.review.bulk`: group `emerald-review`, callable only from an authenticated human window session with foundation role `admin` (Emerald Operator authority), window origin, live session, `origin:'human'`, and the granted group; `mcpExposed:false` (never registered or listed on the MCP surface and refused `NotAuthorized`/`SessionRequired` for MCP/agent/LLM callers); `selfApprovalDenied:true` (no agent/LLM/MCP self-approval; review handler additionally checks the pending record's acting agent is not the reviewer). `editor-ui`'s review action handler is the sole staged-change approver (D-24) and calls `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer. `emerald.review.bulk` uses the shared closed non-authority `bulkAction` selector (`approve-all`/`reject-all`/`revise-all`).
- Review comment/feedback boundary: gate validates optional bounded `comment` business args (`MAX_REVIEW_COMMENT_CHARS`) and never logs raw comment/filter/source values; review handler emits canonical review events/logs once (log/event copy redacted and bounded, acting-agent feedback copy intact within `MAX_REVIEW_COMMENT_CHARS` via the separate feedback path); silent Approve/Reject without comment produce no agent alert/feedback event; Revise always pings the acting agent; any non-empty comment is logged once as `emerald.review.comment` and returned to the acting agent for any action.
- Review lifecycle and bulk pass-through: pending expiry/withdraw transitions `pending -> stale`, clears the candidate payload, retains the metadata tombstone until pruning/withdraw, and excludes stale items from the pending filter; a late action on a stale/expired tombstone refuses canonical `ConflictError` (never `InvalidState`), logged once by the review handler. Bulk actions revalidate the whole snapshot first and group project approvals in deterministic `projectId` asc then `reviewId` asc order; any matching-set drift or stale item refuses `ConflictError` with zero mutation. `MAX_PENDING_REVIEWS` capacity refusal for staging is canonical `OversizeInput`.
- Shared review/origin types only, consumed/re-exported from `shared-contracts` with no divergent local shapes: `ChangeOrigin`, `InvocationHandle`, `ServiceRequestOptions`, `ReviewHighlightRange` (`{startLine, endLine}`), `ReviewHighlight` (`{documentId, path?, ranges: ReviewHighlightRange[]}`), `ReviewTarget` (`documentId`, optional `path`, `baseRevision`, `graphHash`, `candidateGraphHash`, `highlightRanges: ReviewHighlightRange[]`, `priorState: 'existing' | 'absent'`), `ReviewActingAgent` (`{principalId, transport, tool, correlationId}`), `PendingReview`, `PendingReviewStatus`, `ReviewStageResult`, `ReviewStageRequest`, `ReviewStageSuccessReply`, `ReviewStageRefusalReply`, `ReviewStageReply`, `ReviewFilter`, `ReviewBulkSnapshot`, `ReviewAction`, `ReviewBulkAction`, `ReviewComment`, `ReviewAgentFeedback`, `ReviewPolicy`, `ReviewEventName`, and `ReviewStageEventName`.
- `CatalogEntry`, `Principal`, `ToolInvocation`, `ToolGate`, `ToolContext`, `ToolOutcome`, `ReviewGateMetadata`, `DeclaredModule`, and registration/refusal types.
- Module tool declaration admission: canonical public leaves `emerald.*` and internal names `module:<module>.<tool>`; atomic whole-module refusal on a duplicate public leaf with canonical refusal `app-namespace-claimed`; canonical name/group/mutates/ui-action/minAiTier/reviewGated/ownership validation; `DeclaredModule.mcpEntries` excludes `mcpExposed:false` review tools from MCP registration.
- Foundation-principal to Emerald-authority mapping: stdio admin (Emerald Operator authority), HTTP token guest/user/admin, window session; agent authorship `Agent`, human authorship `Operator`/`User` as mapped; admin-configured tool-group, AI-tier, and `reviewRequired` snapshots; never accept role/authority/caller/transport-context/provenance/review-action fields from tool arguments. D-21 `InvocationHandle` resolution uses foundation host-bound attributes; D-22 revocation/key lifecycle is enforced host/bridge-side and a revoked/expired handle/session/capability fails closed on the next call.
- AI permission-tier gate: compare canonical `toolCatalog.minAiTier` against the operator-configured tier before any handler call; lower tier refuses with canonical `AiTierDenied`. The tier and the independent `reviewRequired` setting are never taken from tool arguments, tokens, or renderer state.
- Closed-argument validation and byte/depth bounds (`MAX_TOOL_ARG_BYTES`, `MAX_BLOCK_DEPTH`) before any handler call; canonical correlation/request id validation and minting (`MAX_CORRELATION_ID_CHARS`); transport context (`principal`, `correlationId`, `requestId`, `actor`) and trusted `origin` (`ChangeOrigin`)/`invocation` are supplied by the trusted boundary on `ToolInvocation`/`ToolGate`/`ToolContext`, never inside business `args`.
- Structural UI/MCP parity for ordinary catalog tools: a UI action names exactly one catalog tool and invokes it through the same `ToolGate` and handler; no UI-only mutation path exists. D-20 is the narrow human-review exception: review action tools map to canonical UI actions and share the gate/handler, but are absent from the MCP registration/list/invocation surface.
- Structured refusal logging at the boundary under subsystem `mcp-contract` with canonical level/refusal, correlation/request ids, actor id (never token), subject/field, and bounded redacted detail; gate never logs comment values, filter values, source text, review feedback payloads, capability material, or raw host paths.

## 2. Consumes

- `shared-contracts`: `Outcome`, `Refusal`, `CorrelationContext`, `TransportContext`, `ClosedSchema`, `LogSink`, `ClockPort`, `IdPort`, `AiTier`/`AI_TIER_ORDER`/`requireAiTier`, `ChangeOrigin` (incl. `human`), `InvocationHandle`/`ServiceRequestOptions`, `ReviewPolicy`/review action/comment/feedback types (`PendingReview`, `ReviewTarget`, `ReviewHighlightRange`, `ReviewHighlight`, `ReviewActingAgent`, `PendingReviewStatus`, `ReviewStageResult`, `ReviewStageRequest`, `ReviewStageReply`, `ReviewStageSuccessReply`, `ReviewStageRefusalReply`, `ReviewFilter`, `ReviewBulkSnapshot`, `ReviewAction`, `ReviewBulkAction`, `ReviewComment`, `ReviewAgentFeedback`, `ReviewEventName`, `ReviewStageEventName`), canonical JSON loaders, review/log redaction helpers, and shared refusal/log helpers.
- Canonical JSON only for tool names, groups (`read`, `dispatch`, `graph`, `code`, `module`, `data`, `emerald-edit`, `emerald-refactor`, `emerald-intelligence`, `emerald-tests`, `emerald-review`), UI actions, `aiTiers`/`minAiTier`, per-tool `reviewGated`, `reviewPolicy` (setting, gated tools, review actions and restrictions, changeOrigin `llm|mcp|human`, comment policy, pendingStore queue-full `OversizeInput`/expiry `pending->stale` tombstone/late `ConflictError`, `bulkScope.orderingKey` `projectId` then `reviewId`, review event types incl. `stageRequest`/`stageReply`), limits (including `MAX_REVIEW_COMMENT_CHARS`, `MAX_PENDING_REVIEWS`), refusal names/levels, forbidden log keys, faults `auth.principal`/`mcp.toolCall`, canonical `reviewId` pattern, and global attack vectors.
- Foundation auth/session/principal records through the opaque host-minted `InvocationHandle` (D-21; bound from authenticated transport/session/principal/roles/kind/correlation on every tool/action call), operator-maintained tool-group, AI-tier, and `reviewRequired` settings snapshots, trusted transport/proposal lineage for `ChangeOrigin`, and foundation module manifests during module admission. D-17 Option A/FR-FOUNDATION-01 supplies the trusted host capability; D-22 host→bridge control channel owns key distribution/rotation overlap and immediate revocation on deactivation/logout; no anonymous, renderer-constructed principal, or unverified capability fallback exists.
- No sibling subdivision implementation, store port, provider port, filesystem, network, UI render API, or review store is imported or called; no `ReviewStorePort` exists in canonical `providerPorts` (D-23). `PendingReview` storage, highlighting, pane/filter/bulk snapshot revalidation, event emission, and D-24 approval commit are owned by `editor-ui`/`gnosis-store`; staging modules communicate over the foundation event bus only, and mcp-contract only gates declaration, provenance/policy metadata, review action authority, and log boundaries.

## 3. Ownership paths

`src/mcp/**` (planned: `index.ts`, `catalog.ts`, `principal.ts`, `provenance.ts`, `review.ts`, `gate.ts`, `parity.ts`, `errors.ts`). Tests and oracle fixtures belong to `oracle-harness`; no runtime module imports these internals.

## 4. Public surface (planned types)

```ts
export type FoundationRole = 'guest' | 'user' | 'admin'
export type TransportKind = 'stdio' | 'http' | 'window'
export type Authorship = 'Agent' | 'Operator' | 'User'
export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
export type ChangeOrigin = 'llm' | 'mcp' | 'human'  // canonical reviewPolicy.changeOrigin.type; re-exported from shared-contracts
export interface InvocationHandle { readonly opaque: unique symbol } // D-21 opaque host-minted handle; same opaque brand as shared-contracts, re-exported by mcp-contract
export type ModuleName =
  | 'emerald-editor' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests'

export type ToolGroup =
  | 'read' | 'dispatch' | 'graph' | 'code' | 'module' | 'data'
  | 'emerald-edit' | 'emerald-refactor' | 'emerald-intelligence' | 'emerald-tests'
  | 'emerald-review'

export interface Principal {
  readonly actorId: string                 // stable id from foundation auth; never a token/cookie
  readonly transport: TransportKind
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly authorship: Authorship
  readonly grantedGroups: readonly ToolGroup[]  // operator-granted settings only
  readonly aiTier: AiTier                  // operator-configured tier only; never from args
  readonly reviewRequired: boolean        // operator/workspace Review Required setting snapshot; independent of aiTier; never from args
  readonly sessionId?: string              // window session id, not secret material
}

export interface CatalogEntry {
  readonly tool: string                    // canonical public leaf emerald.*
  readonly internalName: string            // module:<module>.<tool>
  readonly module: ModuleName
  readonly group: ToolGroup
  readonly mutates: boolean
  readonly uiAction: string | null
  readonly minAiTier: AiTier | null        // canonical toolCatalog row metadata
  readonly reviewGated: boolean            // canonical toolCatalog[].reviewGated; must equal reviewPolicy.gatedTools membership; false for review action tools
  readonly mcpExposed: boolean             // false for review action tools; true for ordinary tools
  readonly allowedTransports: readonly TransportKind[]  // all transports for ordinary tools; ['window'] for review actions
  readonly allowedRoles: readonly FoundationRole[]      // ordinary role matrix; ['admin'] for review actions
  readonly selfApprovalDenied: boolean     // true for review actions
  readonly argSchema: ClosedSchema
  readonly handler: ToolHandler            // invoked only by ToolGate
  readonly postCondition?: ToolPostCondition // pre-commit only; post-commit mismatch is an ok receipt warning
}

export interface DeclaredModule {
  readonly module: ModuleName
  readonly entries: readonly CatalogEntry[]      // internal catalog entries
  readonly mcpEntries: readonly CatalogEntry[]   // mcpExposed:true subset; only these may be registered with MCP tools/list
}

export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<Principal>
}

export interface ReviewGateMetadata {
  readonly policyEnabled: boolean          // principal.reviewRequired snapshot at invocation time
  readonly reviewGated: boolean            // entry.reviewGated from canonical toolCatalog[].reviewGated (equal to reviewPolicy.gatedTools membership)
  readonly stageRequired: boolean          // policyEnabled && reviewGated && (origin === 'llm' || origin === 'mcp')
  readonly actingAgent: ReviewActingAgent  // shared-contracts shape {principalId, transport, tool, correlationId}; trusted derivation, never from args
}

export interface ToolInvocation {
  readonly tool: string
  readonly uiAction?: string               // required for UI-action path; validated against layout
  readonly args: unknown                   // closed object; never carries authority, provenance, review-action, or transport-context fields
  readonly invocation: InvocationHandle   // D-21 opaque host-minted handle bound to authenticated transport/session/principal/roles/kind/correlation
  readonly origin: ChangeOrigin            // D-19 trusted transport/proposal-lineage metadata; required; never inside args
  readonly correlationId?: string           // supplied by trusted gate/transport envelope, never inside args
  readonly requestId?: string
}

export interface ToolGate {
  readonly tool: string
  readonly entry: CatalogEntry
  readonly principal: Principal
  readonly actor: string                   // principal.actorId
  readonly authorship: Authorship
  readonly roles: readonly FoundationRole[]
  readonly kind: 'human' | 'agent'
  readonly transport: TransportKind
  readonly sessionId?: string
  readonly invocation: InvocationHandle   // opaque trusted handle propagated for service requests
  readonly origin: ChangeOrigin            // trusted, immutable resolved origin
  readonly review: ReviewGateMetadata      // immutable policy interception metadata
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>  // frozen copy; no coercion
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

export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}
```

`ToolContext` is the only handler context shape and matches `shared-contracts` field names with one D-21 extension `invocation: InvocationHandle`: `principal` (authenticated principal id), `actor`, `authorship`, `roles`, `kind`, `transport`, optional `sessionId`, `invocation`, `origin`, `review`, `correlationId`, optional `requestId`, `tool`, optional `uiAction`, and `at`; `ToolGate` carries the same transport/role/kind/session fields plus `entry`, `principal: Principal`, `normalizedArgs`, and `invocation`. `ModuleToolDeclaration = { module, tools: ToolRegistration[] }`; `ToolRegistration` carries the module's public tools (canonical `emerald.*` leaves), internal tools (`module:<module>.<tool>`), group, mutates, uiAction, minAiTier, closed arg schema, handler, and optional pre-commit post-condition; review-policy/action restrictions (`reviewGated`, `mcpExposed`, `allowedTransports`, `allowedRoles`, `selfApprovalDenied`) are derived from canonical metadata, not caller-declared overrides. Declaration is atomic and returns `DeclaredModule` or a refusal; duplicate public leaves return canonical refusal `app-namespace-claimed` and register nothing from that module. Review staging handlers use shared `ReviewStageRequest`/`ReviewStageReply` payloads carrying `ReviewStageResult` (`highlights: ReviewHighlight[]`, `targets: ReviewTarget[]`); no local highlight or review shape is defined.

## 5. Authority mapping

| Foundation source | Transport | Role | Authorship | Rule |
|---|---|---|---|---|
| local stdio admin (Emerald Operator authority) | `stdio` | `admin` | canonical `authorshipMapping`: human/admin/stdio -> `Operator` (foundation role set includes `admin`) | Local operator path; principal derived from foundation process identity through the D-21 `InvocationHandle`. Tool invocations over the stdio MCP surface default to trusted origin `mcp` (fail-closed for Review Required); review actions are not window sessions and are refused. |
| HTTP MCP token | `http` | `guest` / `user` / `admin` from validated token record | canonical `authorshipMapping`: agent -> `Agent`; human user -> `User`; human admin -> `Operator`; guest read-only | Missing/invalid/expired/revoked token or capability -> `Unauthenticated`. Token value is never stored on `Principal`, passed in args, or logged. Tool invocations default to trusted origin `mcp`; `llm` requires trusted LLM proposal lineage. D-22 key rotation/revocation is enforced host/bridge-side; mcp-contract sees only the resolved invocation context. |
| window session | `window` | session foundation roles `user` / `admin` | canonical `authorshipMapping` (precedence admin>user>guest): human user -> `User`; admin -> `Operator`; guest read-only | Missing/expired/revoked session -> `SessionRequired`. Direct UI/editor tool actions default to trusted origin `human` unless the trusted proposal lineage marks an LLM-driven proposal (`llm`). Only authenticated human window sessions with foundation role `admin` (Emerald Operator authority) and `origin:'human'` may invoke review action tools. |

- Group grants, AI tier, and `reviewRequired` come only from operator-maintained foundation settings snapshots, resolved through the trusted `PrincipalResolver` on an opaque host-minted `InvocationHandle` (D-21). No tool, catalog method, module, agent, or renderer can grant itself a group, raise the AI tier, or toggle Review Required; no canonical catalog tool mutates settings/groups/tier/reviewRequired. There is no anonymous or renderer-constructed principal fallback. A forged, absent, expired, or D-22-revoked handle/session/capability fails closed on the next call (`NotAuthorized`/`SessionRequired`/`Unauthenticated` by surface).
- Review action tools (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) belong to group `emerald-review`, are canonical `mutates:true` tools with canonical UI actions, and are restricted to authenticated human window sessions with foundation role `admin` (Emerald Operator authority), window origin, and live session, `origin:'human'`, and the granted `emerald-review` group. `mcpExposed:false`: they are absent from `DeclaredModule.mcpEntries`, MCP `tools/list`, and MCP invocation; MCP/agent/LLM callers are refused `NotAuthorized`, and a window principal lacking a live session is refused `SessionRequired`. `selfApprovalDenied:true`: an agent/LLM/MCP caller can never approve/revise/reject its own pending review, and the review handler verifies the pending record's acting agent is not the reviewer principal (`NotAuthorized`, no mutation). `editor-ui`'s review handler is the sole approver (D-24) and calls `gnosis-store.approveStagedBatch`; stale/conflict approval returns canonical `ConflictError` and marks the pending review stale with zero authority overwrite; `refactor-cascade` registers no committer. This is the narrow D-20 human-review exception to D-06 parity; all ordinary tools keep full UI/MCP parity.
- A tool whose group is not in `principal.grantedGroups` is omitted from visible lists and refused `ToolGroupDisabled`; a role that cannot perform the operation (for example `guest` on a mutating tool such as `emerald.project.open` or `emerald.file.save`, a non-window admin (Emerald Operator authority) session invoking a review action, or a malformed/unknown principal group) is refused `NotAuthorized`.
- AI tiers are ordered per canonical `aiTiers` (`none` < `non-generative` < `non-code` < `full`). A tool with non-null canonical `minAiTier` requires `principal.aiTier` at least that tier; otherwise it is refused `AiTierDenied` before argument inspection or handler call. `none` allows core non-AI editing/refactor/test tools; `full` edit proposals still apply only through explicit editor/refactor tools and gates. Review Required is independent of the AI tier and may be enabled with any tier; tier denial occurs before review staging metadata/handler.
- Trusted `ChangeOrigin` is derived only by the trusted transport/proposal adapter from authenticated transport and trusted proposal lineage: `human` for human window direct UI/editor actions without MCP or LLM lineage; `mcp` for authenticated MCP transport calls (`http` token or stdio MCP tool call) without LLM lineage or agent principals; `llm` only when a trusted proposal-lineage marker from the LLM/proposal path is attached to the boundary invocation. It is supplied as required `ToolInvocation.origin` (never inferred from business `args`, tool name, comments, or renderer payloads). An origin inconsistent with the authenticated principal/transport/lineage is refused `NotAuthorized`.
- Tool arguments are a closed object checked against the declared schema. Keys such as `origin`, `changeOrigin`, `actingAgent`, `review`, `reviewRequired`, `bulkAction`, `authority`, `roles`, `caller`, `principal`, `groups`, `grantedGroups`, `actor`, `authorship`, `token`, `cookie`, `session`, `capability`, `aiTier`, `minAiTier`, `correlationId`, and `requestId` are reserved and always refused `UnknownField`; `action` is reserved in all business args (never confers authority). The only review bulk selector is the shared closed non-authority `bulkAction` enum (`approve-all`/`reject-all`/`revise-all`) allowed only on `emerald.review.bulk`. No role, group, caller, authority, provenance, review-action, or transport-context value is ever read from args (D-18/D-19).
- Review Required policy interception: when `principal.reviewRequired` is true and a canonical review-gated tool (`reviewPolicy.gatedTools`: `emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, `emerald.attribution.propose`, `emerald.fact.compile`, each carrying canonical `reviewGated:true`) is invoked with trusted origin `llm` or `mcp`, the gate sets `review.stageRequired:true` on immutable `ToolGate`/`ToolContext` metadata. All normal principal/group/tier/argument/authority checks still run; the handler must build/validate the candidate normally, stage a non-authoritative `PendingReview` over the D-23 event bus (`emerald.review.stageRequest` -> `editor-ui` -> correlated `emerald.review.stageReply`) instead of mutating authority, and return shared `ReviewStageResult` `{status:'review-required', reviewId, highlights: ReviewHighlight[], targets: ReviewTarget[]}`. A `stageReply` refusal, including queue-full `OversizeInput` at `MAX_PENDING_REVIEWS`, propagates unchanged with zero authority mutation. Read-only/preview/test tools and review action tools are never review-gated. Human origin remains a normal call; explicit human routing through review is a UI/editor-ui action, not a gate arg and not an implicit expansion. The gate owns no review store, never calls a review-store port (none exists), and never emits review events; review handlers emit canonical review events/logs once and preserve the separate agent feedback path.

## 6. UI/MCP parity invariants

- Every `layout.uiActions` row names exactly one canonical tool; the named tool's canonical `uiAction` must equal that action, and a canonical tool with a non-null `uiAction` must be mapped by exactly one layout row to that same tool. A mismatch is `SchemaMismatch`; an unknown action is `ToolNotFound`. This includes the canonical review action mappings `review-approve`, `review-revise`, `review-reject`, and `review-bulk`.
- A UI action resolves to `{action, tool}` and invokes through `ToolCatalogPort.invoke`/`invokeAction` with both `uiAction` and `tool`; the gate revalidates the mapping and runs the same validation pipeline and handler as an MCP call with the same arguments and principal, except for the D-20 review-action surface restriction: review action tools are UI-window admin (Emerald Operator authority)-only and have no MCP registration, listing, or invocation path.
- Disabled groups remove the tool from visible lists and refuse both surfaces with `ToolGroupDisabled`/`NotAuthorized`; a below-tier AI tool is refused `AiTierDenied` identically on both surfaces. Review action tools are additionally hidden from all MCP principals and refused `NotAuthorized`/`SessionRequired` for MCP/agent/LLM callers even if a group grant is present. UI and MCP refusals share canonical refusal names and correlation propagation.
- MCP-facing visible-tool projection uses only `mcpEntries`/`mcpExposed:true` tools; review action tools are never in MCP `tools/list`. Window window admin session (Emerald Operator authority)s see review action tools when the `emerald-review` group is granted so the canonical UI actions can dispatch through the same gate/handler.

## 7. Invariants

- **INV-MC-1:** the catalog accepts only canonical public leaves, canonical group/mutates/ui-action/`minAiTier`/per-tool `reviewGated`/`reviewPolicy` metadata, canonical internal name grammar, and L1-declared module ownership (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk` are owned by `emerald-editor` per D-19/FR-EMERALD-01); declaration is atomic and a duplicate public leaf refuses the whole module with canonical `app-namespace-claimed`. Per-tool canonical `reviewGated` must equal canonical `reviewPolicy.gatedTools` membership and agree with `mutates:true` for gated tools and `reviewGated:false` for review action tools; missing or conflicting metadata is `SchemaMismatch`. AI tier is operator-configured and checked against canonical `minAiTier` before handler (`AiTierDenied`); no argument can raise it.
- **INV-MC-2:** principal, roles, authorship, group grants, AI tier, and `reviewRequired` originate only from foundation auth/session and operator settings through `PrincipalResolver.resolve(invocation, ctx)` on the opaque D-21 `InvocationHandle`; an absent, forged, expired, or D-22-revoked handle/session/capability is `NotAuthorized`/`SessionRequired`/`Unauthenticated`. No argument field or renderer-constructed object can supply or change them.
- **INV-MC-3:** authority, AI-tier check, review-action transport/roles/session restriction, and catalog lookup precede argument inspection; closed shape/type/unknown-field checks (including reserved transport-context, provenance, `reviewRequired`, and review-action keys) and `MAX_TOOL_ARG_BYTES`/`MAX_BLOCK_DEPTH` bounds precede handler invocation; no coercion occurs.
- **INV-MC-4:** `correlationId`/`requestId` match canonical id rules and `MAX_CORRELATION_ID_CHARS`; a missing correlation id is minted once at the gate and propagated to handler, refusal, review events, and logs; actor is the principal actor id, never token/cookie material.
- **INV-MC-5:** one structured log record is emitted for each gate-originated refusal under subsystem `mcp-contract` with canonical level/refusal, required fields, and redacted bounded detail; handler-originated refusals are logged once by the handler and not duplicated; tokens, cookies, capabilities, key/control-channel material, request bodies, source text, raw host paths, stack traces, review comment values, and filter/search values never appear.
- **INV-MC-6:** no catalog or module state mutates on refusal; a refused validation never calls the handler; a thrown/rejected handler or failed pre-commit post-condition becomes `InternalError` with redacted detail and no uncaught throw or unhandled rejection. Post-conditions are pre-commit only; a post-commit verification mismatch is returned by the handler as an `ok:true` receipt with an explicit warning field, passed through without rollback or refusal conversion.
- **INV-MC-7:** boundaries are acyclic: `mcp-contract` consumes only `shared-contracts` and canonical JSON, never feature modules, store/provider ports, review store, or sibling internals. No `ReviewStorePort` provider port exists (D-23); review staging crosses modules only over the foundation event bus via canonical `emerald.review.stageRequest`/`emerald.review.stageReply`.
- **INV-MC-8:** the only trusted invocation shape is `ToolInvocation`/`ToolGate`/`ToolContext` with `invocation: InvocationHandle` (D-21), required `origin: ChangeOrigin` (`llm|mcp|human`, D-19), and `review: ReviewGateMetadata` on `ToolGate`/`ToolContext`; no `changeOrigin` field alias, `principalHandle`, or top-level `reviewRequired` context alias exists. `origin`/`changeOrigin`/`actingAgent`/`review`/`reviewRequired` fields in business args are always `UnknownField`; an origin inconsistent with authenticated principal/transport/lineage is `NotAuthorized`; handlers must use `ctx.origin`/`ctx.review`/`ctx.invocation`, never args, for review staging/acting-agent identity and service requests.
- **INV-MC-9:** Review Required metadata is computed per call from the operator-configured `reviewRequired` snapshot and canonical per-tool `entry.reviewGated` (equal to `reviewPolicy.gatedTools` membership): `stageRequired` is true only for review-gated tools with trusted origin `llm`/`mcp` when the policy is enabled; it never bypasses any authority/argument check and never causes the gate itself to mutate authority, hold pending reviews, or call a review-store port. Handlers for staged calls create no authority mutation before approval, stage via D-23 event bus, and return shared `ReviewStageResult`.
- **INV-MC-10:** canonical review action tools are group `emerald-review`, `mcpExposed:false`, `allowedTransports:['window']`, `allowedRoles:['admin']`, `selfApprovalDenied:true`, and `reviewGated:false`; they are absent from MCP registration/list/invocation (`NotAuthorized`/`SessionRequired` for MCP/agent/LLM callers) and callable only by an authenticated human window admin session (Emerald Operator authority) with `emerald-review` granted and `origin:'human'`; reserved authority/context/provenance/review/action args are `UnknownField`; no self-approval path exists. `editor-ui` is the sole approver (D-24) through `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer; stale review approval returns canonical `ConflictError`.
- **INV-MC-11:** review action `comment` business args are bounded to `MAX_REVIEW_COMMENT_CHARS`; gate refusal logs never include comment/filter/source/feedback content; review handlers emit canonical review events and redacted bounded log copies once, while acting-agent feedback is delivered intact within the bound over the separate feedback path; Approve/Reject without comment emit no agent feedback event; Revise always notifies the acting agent; any non-empty comment is logged and returned to the acting agent regardless of action type.
- **INV-MC-12:** `emerald.review.bulk` accepts only the shared closed non-authority `bulkAction` selector (`approve-all`/`reject-all`/`revise-all`); `action` remains reserved on all tools. Bulk snapshot length is bounded by `MAX_PENDING_REVIEWS` (`OversizeInput`), staging queue-full at `MAX_PENDING_REVIEWS` is canonical `OversizeInput`, the whole snapshot is revalidated first (`ConflictError` on drift with zero mutation), and project-group approval order is deterministic `projectId` asc then `reviewId` asc. Expired/withdrawn pending reviews transition `pending -> stale` with candidate cleared and metadata tombstone retained until pruning/withdraw; stale items are excluded from the pending filter and any late action refuses canonical `ConflictError` (never `InvalidState`), zero authority mutation.

## 8. Refusals, limits, faults

Gate-owned canonical refusals: `InvalidArgument`, `MissingField`, `UnknownField`, `ValueOutOfRange`, `OversizeInput`, `Unauthenticated`, `SessionRequired`, `NotAuthorized`, `AiTierDenied`, `ToolGroupDisabled`, `ToolNotFound`, `SchemaMismatch`, `InternalError`; declaration additionally owns canonical `app-namespace-claimed` (`warn`) for a duplicate public leaf. Handler-originated canonical refusals (for example `ReadOnlyProject`, `ConflictError`, `EngineUnavailable`, queue-full `OversizeInput`, stale-review `ConflictError`) propagate unchanged with the same correlation id and are not re-logged by the gate. Direct non-review `emerald.refactor.apply` keeps its owning-tool `CascadePlanStale`; review action stale approval is canonical `ConflictError` per D-24.

Limits enforced here: `MAX_TOOL_ARG_BYTES`, `MAX_BLOCK_DEPTH`, `MAX_CORRELATION_ID_CHARS`, `MAX_LOG_DETAIL_CHARS`, `MAX_REVIEW_COMMENT_CHARS` (review action comment bound; bulk snapshot count uses canonical `MAX_PENDING_REVIEWS`). Review store limits `MAX_PENDING_REVIEWS` (queue-full refusal `OversizeInput`)/`MAX_PENDING_REVIEW_AGE_MS` and fault `review.expire` are owned by `editor-ui`; `mcp-contract` validates only the gate-facing fields/limits and propagates event-bus `stageReply` refusals unchanged. Canonical faults owned here: `auth.principal` and `mcp.toolCall` on `ToolCatalogPort.invoke`.

## 9. Integration rules and dependencies

Runtime modules consume `ToolCatalogPort` to declare their own canonical tools and route UI actions/agent calls through `ToolGate`/`ToolContext`; they own their handlers and UI bindings and must not call handlers around the gate. Handlers pass `ctx.invocation` on service requests (D-21) and use only `ctx.origin`, `ctx.review.stageRequired`, `ctx.review.actingAgent`, and `ctx.review.policyEnabled` for provenance/staging (never args). `emerald-editor` owns the review queue pane/store and declares/owns the canonical review action tools per D-19; it stages pending reviews for review-gated calls arriving over the D-23 event bus (`emerald.review.stageRequest`/`stageReply`), emits canonical review events/logs, delivers comment feedback per the canonical comment policy, and is the sole staged-change approver (D-24) invoking `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer. `mcp-contract` depends only on `shared-contracts` and canonical JSON; consumers are `emerald-editor`, `emerald-refactor`, `emerald-intelligence`, `emerald-tests`, and `oracle-harness`. Future language-specific test/parser adapter modules (D-10/D-12) register through their declared ports and do not gain catalog tools without their own canonical tool rows and L1 ownership update. No dependency cycle, review provider port, or sibling internal reference is permitted; relevant global vectors are `AV-01`, `AV-08`, `AV-09`, `AV-10`, `AV-11`, `AV-13`, `AV-17`, `AV-18`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
