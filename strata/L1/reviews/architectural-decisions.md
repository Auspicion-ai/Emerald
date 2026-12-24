# Emerald — Architectural Decision Register (Draft)

- **Status:** DRAFT — proposals await user/architect ruling. Accepted rows come from the user brief or inherited foundation/engine constraints and are binding until superseded.
- **Date:** 2026-12-22

## D-01 — Foundation adoption (ACCEPTED)

**Source:** user brief: "similar to the sibling project Astrographer ... on the Provident-Electron/Node foundation". Astrographer consumes the published `provident-electron` package without modifying it.

**Decision:** Emerald is an app composed of foundation modules on `provident-electron`; the foundation is a dependency, not a fork. No foundation/engine package is edited. Findings about the foundation or Gnosis are recorded as handoffs, not patched here.

## D-02 — Gnosis is authoritative (ACCEPTED)

**Source:** user brief: "backend data store will be the Gnosis engine, and it is the authoritative source of truth for the current state of a project or file."

**Decision:** Every project/file state read comes from Gnosis (through `code-graph` decode and `gnosis-store` adapter). On-disk files are import inputs and compiled exports only. A direct filesystem save is refused (`UnsupportedEdit`/`ReadOnlyProject` path absent) and never exists as a UI or MCP tool.

## D-03 — Editor authority and display (ACCEPTED)

**Source:** user brief: "UI will be based on the VS Codium project, using a similar line-enumerated file display with syntactic text colorization for code elements. An edited file, however, is not directly saved as a file; instead, it is broken up in a file --> block (--> block recursive) --> line --> declaration/invocation hierarchy and saved as a graph within Gnosis."

**Decision:** The editor is a provident-authored UI with line-number gutter, virtualized line rows, token spans for syntax coloring, tabs/breadcrumbs/status, and a command palette. Edits mutate an unsaved draft buffer keyed by file document id + base revision; save converts the draft into the canonical hierarchy, commits to Gnosis, and produces the compiled export. No hidden DOM/textarea authority.

## D-04 — Per-file Gnosis document partitioning and ontology types (ACCEPTED 2026-12-22)

**Source (user ruling + Gnosis agent clarification):** one project manifest document, one Gnosis document per source file containing `emerald-code-graph/1`, and auxiliary documents for derived records; cross-file writes/cascades batch per-file updates. Gnosis accepts arbitrary custom ontology node types, but names are capital-first alphanumeric (ASCII capital + up to 63 alphanumerics, no underscores/hyphens; `Block`, `Line`, `Declaration` accepted; lowercase `block`/`line`/`declaration` refused 400 `validation_error`). Built-in kinds `Content`, `Fact`, `Reference`, `Community`, storage labels (`Doc`, `Wiki`, `N`, `Meta`, `Change`, `Alias`, `Canonical`), derived-index names (`node_text`, `node_vec`), edge kinds, and constraint names are reserved. Ontology registry is per engine store/global, types declared via `POST /ontology/types`, properties snake_case via `POST /ontology/properties`, constraints via `POST /ontology/constraints`, instances via `POST /ontology/instances`; custom types are annotations and are never written into graph `Node.kind`/`Edge.kind`.

**Ruling details:**
- Custom ontology types: `Block`, `Line`, `Declaration`, `Invocation` (capital-first alphanumeric); file root remains a built-in `Content` node. Base graph node kind is `Content`; ontology types are annotations/instances (derived metadata, never a second authority). Declaration order and idempotent re-declare/409 conflict behavior follow Gnosis ontology surface.
- Node IDs remain stable local identities (`f:root`, `b:<local-id>`, `l:<local-id>`, `d:<local-id>`, `i:<local-id>`; symbol `sym:<local-id>`), not positions; positions live in structured values.
- Unresolved/external invocations retain `resolution:'unresolved'|'external'` with `target:null`; no fake Link edge; project reference validation raises `UnresolvedReference` before cascade/publish-sensitive operations.
- A file's `DocumentId` is minted by Gnosis at create time and stored in the project manifest (never path-derived as document id).

**Consequences:** per-file optimistic concurrency/bounded writes; cascades need `POST /batch` and a project symbol index; ontology type declarations/instance assignments are derived setup/repair work (subject to Gnosis ontology routes/batch limits), not per-edit source authority.

**Affected surfaces:** canonical `contracts.json` `codeGraph.gnosisOntology`, `code-graph`, `gnosis-store`, `editor-ui`, `refactor-cascade`, `test-instrumentation`, `ai-tooling`, L1 module map.

## D-07 — Export compiler location (ACCEPTED 2026-12-22)

**Source (user ruling):** "The file is compiled to text is the same manner as a doc. If this cannot be returned to the Emerald client in text form, prepare a feature request."

**Ruling:** File graphs should compile to text the same way a document does, and the compiled text must be returnable to the Emerald client. Measured gap: Gnosis has no document/file text-export route or compiler. Therefore Emerald prepares **Gnosis rejected export request** (`strata/L1/feature-requests/Gnosis rejected export request-file-export-text.md`) requesting an engine-side read-only compile-export route returning `{text, sha256, lineCount, revision}`.

**Interim baseline:** until Gnosis accepts/ships the route, `code-graph.compileExport` deterministically compiles the committed graph in Emerald and returns text to the client; the save receipt records graph revision + export SHA-256. `CodeExportPort` will select the Gnosis route when available and keep the Emerald compiler as oracle/verifier. No export authority is duplicated.

**Affected surfaces:** `code-graph`, `gnosis-store`, `editor-ui`, `oracle-harness`, `strata/L1/feature-requests/Gnosis rejected export request-file-export-text.md`, E2E-02/E2E-12.

## D-09 — AI permission tiers and write authority (ACCEPTED 2026-12-22)

**Source (user ruling):** "Establish multiple tiers of AI permissioning - none (no LLM or LLM-derived models, including embedding and decision models needed for search), non-generative (only decision/embedding, no LLM-driven functions), non-code (fact creation, cross-linking, and other LLM tools that do not alter the visible or compiled code), and full (can update comments or code in user space)."

**Ruling:** Four ordered tiers, configured by the operator (foundation settings/vault), not by tool args:
- `none`: no LLM, embedding, or decision models; AI/embedding search tools unavailable (`AiTierDenied`); core editing/refactor/test works without models.
- `non-generative`: embedding/decision models only; semantic search and decision-scored attribution query allowed; no generative LLM functions.
- `non-code`: adds LLM fact creation, cross-linking, attribution proposals, and other LLM tools that do not alter visible/compiled code; explicit UI action/agent tool call is the confirmation; derived facts only with citations/authorship.
- `full`: adds LLM-generated comment/code edit proposals in user space; application still goes through the normal explicit editor/refactor tools, preview/conflict checks, and gates (no AI bypass of graph authority).

No tier permits source-graph mutation without an explicit call, citations/validation, or authority grants; no background automatic writes.

**Affected surfaces:** canonical `contracts.json` `aiTiers`/`toolCatalog.minAiTier` and refusal `AiTierDenied`, `ai-tooling`, `mcp-contract`, `gnosis-store`, `shared-contracts`, `editor-ui`, AV-08/AV-15.

## D-10 — Test line instrumentation mechanism (ACCEPTED 2026-12-22)

**Source (user ruling):** "A as distinct module - equivalent modules for different languages will be needed eventually."

**Ruling:** Option A: a distinct foundation module `emerald-tests` runs the constrained child-process test runner with Node/V8 inspector/precise coverage + sampling profiler + reporter hook, materializes the snapshot from Gnosis, validates trace, and stores the derived `test-run` document. No source rewriting. Language-specific test instrumentation adapters are separate modules/plugins with their own manifests; the first module supports the declared TS/JS framework adapter, and later language modules register through the same `TestRunnerPort`/trace contract without changing `emerald-tests`.

**Affected surfaces:** `test-instrumentation`, language-specific future modules, `code-graph`, `gnosis-store`, `editor-ui`, AV-12.

## D-12 — First language slice and adapter modules (ACCEPTED 2026-12-22)

**Source (user ruling):** "See D-10, alternate language adapters will be in other modules."

**Ruling:** First implementation slice is TypeScript/JavaScript. `code-graph` owns the `emerald-code-graph/1` schema, codec, export compiler, and `ParserPort`/adapter registry; the TS/JS adapter is the default. Alternate language parsers are separate foundation modules (with their own manifests) that register adapters through the declared port; `code-graph` core does not gain per-language branches. Unknown/unregistered language -> `UnsupportedLanguage`.

**Affected surfaces:** `code-graph`, future language adapter modules, `editor-ui`, `refactor-cascade`, `test-instrumentation`, fixtures/oracle.

## D-13 — Gnosis bridge (ACCEPTED, inherited constraint)

**Source/measurement:** foundation `src/main/modules/services.ts` calls `fetch` with method/path/body and fixed `content-type: text/plain`; it cannot add an `Authorization` header, and Node fetch rejects GET bodies while Gnosis read routes carry bodies. Gnosis `engine-wire-contract.md` §14.5 requires Bearer from spawn token and fetch-based SSE. Astrographer records the same foundation token gap (D-103) and uses a bridge.

**Decision:** `gnosis-store` owns a loopback POST-only bridge process; the bridge spawns/connects to Gnosis, reads the per-boot token from stdout, presents Bearer on all non-status routes, follows no redirect, maps every call to Gnosis wire, and exposes no token to modules. Modules declare `gnosis` service endpoint `http://127.0.0.1:3789` (bridge). Bridge startup/approval is under foundation service lifecycle/operator policy; fail closed on 401.

## D-14 — Runtime module split (ACCEPTED, design)

**Decision:** Four foundation modules originally — `emerald-editor`, `emerald-refactor`, `emerald-intelligence`, and `emerald-tests` — each own their tools/panes/stages and their own `gnosis` service declaration; **amended by D-31** to add fifth runtime module `emerald-git` (`git-management`). Pure libraries `shared-contracts`, `code-graph`, `mcp-contract`, and `oracle-harness` are bundled or test-only; no module imports sibling module source. Cross-module notifications use the foundation event bus only.

## D-15 — Viewport and draft buffer (ACCEPTED, design)

**Decision:** render at most `MAX_EDITOR_VIEWPORT_LINES` line nodes; draft buffer is module-owned, keyed by `{documentId, baseRevision, path}`, stores edit operations (insert/delete/replace line/block/declaration metadata) not authority; save rejects stale buffer with `BufferConflict` or `ConflictError`.

## D-16 — Verification layers (ACCEPTED, inherited)

**Decision:** red tests before code; unit/integration/envelope/live layers reported separately; export byte oracle; independent adversarial review per unit and for the design corpus; canonical generator + lint gate for docs; no production code during design phase.

## D-05 — Acyclic subdivision boundaries (ACCEPTED, design)

**Decision:** each L2 subdivision is a self-contained interface boundary; cross-boundary interaction goes only through declared `shared-contracts` ports or canonical events. Sibling internals are never imported. `CodeGraphPort`, `CodeStorePort`, `ProjectFsPort`, `CodeExportPort`, `EmbeddingPort`, `AttributionPort`, `TestRunnerPort`, and `ToolCatalogPort` are the complete provider-port set; every canonical `providerPorts` operation is present on its shared-contracts interface.

## D-06 — Structural UI/MCP parity (ACCEPTED, brief)

**Decision:** one catalog entry, gate, and handler per feature; UI actions resolve through canonical `layout.uiActions` and invoke the same handler as MCP callers under the same principal/group decision. No UI-only mutation path exists.

## D-08 — Previewed atomic cascade (ACCEPTED, design)

**Decision:** refactors are deterministic plans with a single-use, expiring preview token and base revisions/graph hashes; apply revalidates and submits one Gnosis `POST /batch` (atomic, ≤100 ops, ≤1 MiB). Stale/conflicting plans refuse with zero committed mutation; consumers map a store `ConflictError` to `CascadePlanStale`.

## D-11 — Local-first optional AI providers (ACCEPTED, suite constraint)

**Decision:** core editing/persistence/refactor/export works without any embedding or LLM provider. Optional local providers are operator-configured; absence is `ProviderUnavailable`, malformed/untrusted output is `ProviderError`/`AttributionInvalid`, and no cloud dependency is introduced for core function.

## D-17 — Gnosis bridge module authentication and identity binding (ACCEPTED 2026-12-22)

**Source (user ruling):** "draft feature request for A."

**Ruling:** Option A: the foundation host provides an authenticated service capability/session handle to modules and a per-activation credential to the Emerald bridge; the bridge derives identity from the authenticated host/module context, rejects body `caller`/`actor`/`authorship` overrides (`UnknownField`), and rejects missing/invalid credentials with `Unauthenticated`. **FR-FOUNDATION-01** (`strata/L1/feature-requests/FR-FOUNDATION-01-authenticated-service-handle.md`) is drafted for the foundation host. Bridge endpoints remain fail-closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability; no unauthenticated loopback fallback is implemented; connect/adopt mode is forbidden in baseline.

**Affected surfaces:** `gnosis-store`, all runtime modules, `mcp-contract`, `oracle-harness`, `FR-FOUNDATION-01`, AV-02/AV-05/AV-09.

## D-18 — Transport context vs tool arguments (ACCEPTED, design constraint)

**Decision:** `principal`, `correlationId`, `requestId`, and `actor` are supplied by the trusted `mcp-contract`/foundation boundary on `ToolInvocation`/`ToolContext`, never accepted inside business tool `args`. A public tool's closed argument schema contains only business fields; a request carrying `correlationId`/`actor`/`authority`/`role` in `args` is `UnknownField`. Internal port methods take an explicit `CorrelationContext`/`correlationId` parameter because they are library boundaries, not agent-callable tools. Shared-contracts fixtures and all L2 tool tables follow this split.

## D-19 — AI permission setting: Review Required (ACCEPTED feature request, 2026-12-22)

**Source (user request):** "Also additional feature request for AI permission settings (also applies to changes made via MCP) 'Review Required'. LLM/MCP-driven changes to code/docs are highlighted and accompanied by Approve/Revise/Reject buttons with optional comment fields. Approve without comment drops the highlighting and presents as normal code without alerting agent. Reject without comment reverts code to prior state (deletes if no prior state) without alerting agent, and revise pings the acting agent to try again. A comment is both logged as an event and returned to the agent regardless of action type."

**Ruling:** Recorded as accepted feature request `FR-EMERALD-01` (`strata/L1/feature-requests/FR-EMERALD-01-review-required.md`). It is an operator/workspace setting independent of the four AI tiers, applying to LLM- and MCP-driven code/doc mutations. Changes are staged as non-authoritative pending reviews with highlighted UI ranges and Approve/Revise/Reject + optional comment; Approve commits atomically (conflict-checked), Reject/Revise discards/reverts with no prior authority mutation, comments are always logged as events and returned to the acting agent, Approve/Reject without comment are silent to the agent, and Revise always pings the agent to retry. A dedicated pane (`pane-emerald-review`) lists unreviewed staged changes (origin-labeled) with per-row controls and **Approve All / Reject All / Revise All** bulk buttons plus optional shared comment; bulk Approve is project-grouped atomic with stale/conflict items left listed. The pane includes composable filters (agent, tool, subdirectory/path prefix, origin, target, status, time range, metadata search); bulk actions apply only to the currently active filtered snapshot (hidden items never included; changed matching set -> `ConflictError` without mutation; zero matches disables bulk actions). Per-component design briefs are listed in the FR and are not yet applied; no production code is written.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->


## D-20 — Review action authority: human window session only (ACCEPTED interpretation of D-19, 2026-12-22)

**Source:** D-19 review feature requires Approve/Revise/Reject buttons with human review; self-approval by the acting agent/LLM would defeat the review gate.

**Decision:** Review actions are canonical catalog tools in group `emerald-review` (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) with canonical layout UI mappings, callable only from an authenticated operator/admin window session (`allowedTransports:['window']`, `mcpExposed:false`, `selfApprovalDenied:true`). MCP/agent callers are refused `NotAuthorized`/`SessionRequired`; this is the narrow human-review exception to D-06 UI/MCP parity, while the same handler/gate path remains used. The pane `pane-emerald-review` and review tools/nodes/filters/bulk actions are canonical; component L2/L3 designs were updated in the D-19 per-component design wave.

## D-21 — Foundation trusted invocation context (ACCEPTED Option A, 2026-12-22)

**Source:** Provident-Node review of FR-FOUNDATION-01 (2026-12-22): foundation tool handlers receive only `args`, and `ctx.service(name).request` receives only `method/path/body`; host cannot mint per-call principal claims from the current module API.

**Option A (recommended):** foundation provides a trusted invocation-context seam (opaque `InvocationHandle` bound from authenticated transport/session/principal/role/kind/correlation on every tool/action call; module passes it on service requests; host mints per-call signed capability with principal attributes; bridge derives `Authorship` via canonical `mapAuthorship`). Requires new foundation API.

**Option B:** accept a per-activation/module credential without per-call principal identity; shell/tool gate enforces human/agent identity, bridge enforces module allowlist + route role/transport but cannot verify per-call principal; D-20 review approvals remain shell-only and bridge identity is module-scoped. Requires explicit D-17/D-20 revision.

**Ruling (2026-12-22): Option A accepted.** Foundation trusted invocation-context seam (`InvocationHandle`) + per-call signed capability with principal attributes; bridge derives `Authorship` via canonical `mapAuthorship`; FR-FOUNDATION-01 revised accordingly; bridge fail-closed until foundation release/feature lands.

## D-22 — Revocation, TTL, and key-rotation lifecycle for host capabilities (ACCEPTED Option A, 2026-12-22)

**Source:** Provident-Node review of FR-FOUNDATION-01 (2026-12-22): immediate revocation + ≤300 s tokens + no delivery channel is impossible.

**Option A (recommended):** authenticated host→bridge control channel for revocation/key-distribution (public keys/`kid` rotation overlap, revocation of principal/session/module/jti) plus short-lived per-call capabilities; immediate revocation on deactivation/logout.

**Option B:** bounded-TTL acceptance (≤300 s) with explicit narrow accepted exception: host stops issuing on deactivation/logout, bridge rejects at expiry; already-issued tokens remain valid until `exp`; record surface/owner/recheck trigger.

**Option C:** per-call request-bound one-use capabilities with route checks not depending on already-issued-token revocation; document residual expiry/replay semantics.

**Ruling (2026-12-22): Option A accepted.** Authenticated host→bridge control channel for keys/revocation/rotation overlap plus short-lived per-call signed capabilities; immediate revocation on deactivation/logout; FR-FOUNDATION-01 revised accordingly.


## D-23 — Cross-module review staging transport (ACCEPTED Option B, 2026-12-22)

**Source (user ruling):** "D-23: Use event bus for inter-module communication."

**Decision:** Staging modules (`ai-tooling`, `refactor-cascade`, and editor-owned import/save where gated) send a correlated review-stage request over the foundation event bus to the `editor-ui` review owner; `editor-ui` validates, stages the non-authoritative `PendingReview` in its store, and replies on the bus with the correlated result (`stageReply`). No shared `ReviewStorePort` provider port is added; no sibling imports/calls. Event names `emerald.review.stageRequest` / `emerald.review.stageReply` are canonical, payloads are closed/validated/bounded, and replies carry `reviewId`/refusals; staging never mutates authority. Review actions remain D-20 window/operator-only canonical tools. D-05 provider-port set stays without a review port.

## D-24 — Staged-refactor approval commit path and stale mapping (ACCEPTED Option A, 2026-12-22)

**Source (user ruling):** "D-21/22/24: Take recommended."

**Decision:** `editor-ui` review action handler is the sole approver and invokes `gnosis-store.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch. `refactor-cascade` registers no committer and never commits approved reviews; it stages candidate graphs via the D-23 event bus and consumes its preview token at staging. Stale/conflict at review approval returns canonical `ConflictError` and marks the review stale; direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.


## D-25 — Export compilation is client-side (ACCEPTED 2026-12-22, supersedes D-07 engine-side expectation)

**Source (user/Gnosis update):** Gnosis rejected Gnosis rejected export request and stated compilation should be the client's responsibility. A separate pending Gnosis feature for passing a custom wiki-specific spec for compiling may be implemented later.

**Ruling:** File-to-text compilation is owned by Emerald's client-side `code-graph.compileExport` (`CompiledExport {text,sha256,lineCount,revision}`). `Gnosis rejected export request` is REJECTED/retained as record only; it is no longer a dependency. Canonical `CodeExportPort.compileExport` is implemented by `code-graph` (client), not `gnosis-store`. If Gnosis later implements the separately pending custom wiki-specific compile-spec feature, Emerald may optionally adopt it behind `CodeExportPort` with the client compiler retained as oracle/verifier; it is not assumed or required.


## D-26 — Foundation RFC reconciliation: service-level policy, mutual control transport, two key tiers, role-set claims, additive handle delivery, panel/IPC approval, real refusal names (ACCEPTED 2026-12-22)

**Source:** Provident-Electron foundation RFC delta D1/D4/D5/D6/D7 plus panel/IPC and refusal-word feedback on FR-FOUNDATION-01 (2026-12-22). No consumer names or policies are hardcoded in foundation.

**Decision:**
- **D1 topology/policy:** operator capability policy is one **per-service** snapshot in `<userData>/provident-services.json` `capabilityPolicies.services[service]`; wire `policyUpdate` is per service and carries the single service policy; each module manifest/supervisor request carries only `{audience,scope,keyIdRef}` matching those fields of the one service snapshot and must be listed in `allowedModules`; no per-module snapshot copies; missing/mismatched/duplicated requests or supervisor references refuse `ApprovalRequired`.
- **D6 control transport/mutual auth:** spawned bridge control uses a dedicated OS-private spawned pipe pair (fd3 host->bridge JSON-line frames, fd4 bridge->host acks) separate from log-only stdout/stderr pipes; bidirectional `controlHello {connNonce}` -> `controlAuth` -> acks; restart uses new pipes/nonce/auth + full snapshot; operator-configured external service uses a mutually authenticated loopback socket (bridge proves operator-provisioned identity; unauthenticated listener/impostor refused).
- **D7 key tiers:** control keys are operator-provisioned public keys in settings with private key only in operator OS keystore/vault; rotation = operator settings + bridge restart/overlap; audit via `approvedBy`/`approvedAt` + structured key-lifecycle logs without key material. Capability signing keys are host-only in memory/OS keystore, public keys provisioned live over the control channel; `keyIdRef` is a stable key-ring id so kid rotation within the ring needs no re-approval; ring/policy change requires re-approval.
- **D5 claim axes:** payload carries `roles` (foundation role set subset of `admin|user|guest`, human non-empty, agent empty; precedence `admin>user>guest`); `operator` is not a signed foundation role (Emerald `Operator` label derives from human `admin`); `transport` is the trusted delivery-origin axis (`stdio|http|window`, `window` is an origin, distinct from `ChangeOrigin`); `sub` is the opaque foundation-stable principal id and `sessionId` the live session id (required for window review authority, distinct from `sub`); capability mode requires module names conform to `^[a-z][a-z0-9-]{0,63}$` at admission (no grammar widening).
- **D4 delivery:** handler receives additive second argument `handler(args, invocation)` (never mutable `ctx`); host registers/consumes per call and discards at settle; listener/delivery or client-half `ctx.call` without an active window-session handle cannot reach a capability service (host refusal).
- **Panel/IPC:** only the isolated foundation settings panel/IPC capability-policy section edits/approves the service snapshot (audience/scope/allowlist/`keyIdRef`/digest + Approve; key id/state visible); no MCP tool; modules cannot self-approve.
- **Refusal names:** foundation real names are `service-config-malformed`, `service-lifecycle-malformed`, state `approval-required`, door `service-approval-required`, and 401 unauthenticated; Emerald consumer maps them to `SchemaMismatch`/`ApprovalRequired`/`Unauthenticated`. `service-malformed` is retired/not used.

**Affected surfaces:** canonical `contracts.json` (`hostCapability`, `authorshipMapping`/`authorshipMappingPrecedence`, `serviceAuthorization`, `operatorCapabilityPolicy`, `controlChannel`, `capabilityValidation`, `keyTiers`, `reviewPolicy.reviewActions.allowedRoles`), FR-FOUNDATION-01, shared-contracts, mcp-contract, gnosis-store, editor-ui, ai-tooling, oracle-harness docs/tests. Bridge remains fail-closed `Unauthenticated` until `provident-electron` `^0.5.0` supplies it.


## D-27 — FR-FOUNDATION-01 residual implementation requirements: service-scoped runtime, MAX_POLICY_MODULES=64, status wording, admission scope, shared canonical vector (ACCEPTED 2026-12-22)

**Decision:** (1) policy and runtime are service-scoped: one process, one control connection, one key ring per service with per-module clients reference-counted; per-module supervisors must not spawn four bridges or open four control connections. (2) `MAX_POLICY_MODULES` canonical value is `64`. (3) Module status is `ctx.service().state()`/`ServiceHandle.state()`; operator status `window.provident.services.status()` exists (foundation 0.4.1); forbid `ctx.service().status()`/`authState()`. (4) Module-name conformity `^[a-z][a-z0-9-]{0,63}$` applies only to modules declaring/enabling an `auth:'host-capability'` service; non-capability modules are not narrowed. (5) Publish one canonical shared test vector (`contracts.capabilityValidation.sharedTestVectors`) covering canonical JSON, base64url, signing input, Ed25519 signature bytes, token, verification key, policy canonical JSON and digest; both foundation and Emerald bridge tests verify the identical bytes.

**Affected surfaces:** canonical `hostCapability.serviceRuntime`/`admissionScope`/`statusApi`, `limits.MAX_POLICY_MODULES=64`, `capabilityValidation.sharedTestVectors`; FR-FOUNDATION-01; shared-contracts, gnosis-store, oracle-harness docs/tests.


## D-28 — D26 review residual fixes: role-set migration, agent mapping roles, service-snapshot comparison rule, time wording (ACCEPTED 2026-12-22)

**Decision:** (1) Completed role-set migration across shared-contracts/mcp-contract/oracle-harness/editor-ui/ai-tooling/refactor-cascade types, tables, fixtures, tests, and active L1/L2 review-action wording: `roles: readonly string[]` replaces singular `role: string` in `TransportContext`/`TrustedCallerContext`/caller fixtures; `FoundationRole` is `guest|user|admin`; agent roles are empty; `operator` is never a signed foundation role; review actions use human window `admin` (Emerald Operator authority) only. (2) `authorshipMapping` agent row now stores `roles: []` (kind is the sentinel; non-empty agent roles refused); canonical lint asserts every row roles is an array subset of `admin|user|guest`, human non-empty, agent empty. (3) Module/supervisor policy request carries only `{audience,scope,keyIdRef}` and compares equal to those three fields of the single service snapshot; membership checked against snapshot `allowedModules`; no per-module copies stored; extra manifest `allowedModules`/`policyDigest` refused; duplicate/missing/mismatched request/supervisor reference -> `ApprovalRequired`; canonical `operatorCapabilityPolicy.policyScope` and gnosis-store docs use the same split (`policyUpdate` carries the full policy; module/supervisor request only the three fields). (4) Oracle harness interface/design time wording replaced with canonical `capabilityValidation.timePredicates` (strict `exp>now`, future iat bound `<=30s`, old iat valid until `exp`), and docs-lint rejects stale old wording.


## D-29 — FR-FOUNDATION-01 manifest request member shape: `capability: { audience, scope, keyIdRef }` (ACCEPTED 2026-12-22)

**Source:** user ruling: "Shape chosen by Provident-Electron project: Manifest request member: capability: { audience, scope, keyIdRef } (Recommended)."

**Decision:** A capability-mode service declaration keeps the locked `auth:'host-capability'` mode token and carries its policy request in the closed manifest member `capability: { audience, scope, keyIdRef }` (canonical `hostCapability.manifestRequestMember` = `capabilities.services[].capability`; `manifestRequestSchema` allows only those three bounded fields). The module's supervisor request carries the same three fields only. Neither carries `allowedModules` or `policyDigest`; extra fields inside `capability` or extra manifest policy fields are refused `UnknownField`/`SchemaMismatch`. Admission compares the three request fields against the single per-service operator-approved snapshot `capabilityPolicies.services[service]` and checks module membership in snapshot `allowedModules`; missing/mismatched/duplicated/stale requests or supervisor references refuse `ApprovalRequired`. Wire `policyUpdate` continues to carry the full service policy (`audience`, `scope`, sorted-unique `allowedModules`, `keyIdRef`, `policyDigest`).

**Affected surfaces:** canonical `hostCapability.manifestRequestMember`/`manifestRequestSchema`/`moduleManifestRequest`/`operatorApproval`/`refusalBoundary` and `operatorCapabilityPolicy.policyScope`/`comparison`; FR-FOUNDATION-01; shared-contracts, gnosis-store, editor-ui, ai-tooling, test-instrumentation, oracle-harness docs/tests; L1 module-map/component-breakdown.


## D-29 — Foundation 0.5.0 adoption: pin hostRange ^0.5.0 and proceed to implementation (ACCEPTED 2026-12-23)

**Source:** User/architect: "0.5.0 addresses the requested foundation capability, proceed." `provident-electron` 0.5.0 (published 2026-12-23, tag `v0.5.0`) ships `auth:'host-capability'`, closed manifest request `capability:{audience,scope,keyIdRef}`, service-level `CapabilityPolicySnapshot`/control records, additive second handler argument with per-call `InvocationHandle`, in-memory capability ring with stable `keyIdRef`, fd3/fd4 spawned control channel + external mutually authenticated `controlEndpoint` loopback socket (`controlHello {connNonce, bridgeKid, bridgeSignature}` signed over `provident-control-hello.<service>.<connNonce>`), service-scoped reference-counted runtime, operator panel/IPC approval, and the shared canonical vector.

**Decision:** Canonical `foundation.hostRange` and `hostCapabilityMinVersion` are pinned to `^0.5.0`/`0.5.0`; canonical bridgeConstraint/capabilityAuthStatus and control-channel transport reflect 0.5.0; FR-FOUNDATION-01 status is ADDRESSED by 0.5.0; manifests enable `auth:'host-capability'` with closed `capability` request under the canonical service policy snapshot; `provident-electron` `^0.5.0` is the host dependency. Design corpus is frozen for implementation; proceed with implementation order unit 1 (`shared-contracts`) under red→green→verify, with independent adversarial verification before unit completion.

**Affected surfaces:** `strata/canonical/contracts.json` foundation/controlChannel, FR-FOUNDATION-01, L1/L2 docs version/status references, README, `strata/L1/implementation-plan.md`; implementation scaffold and `shared-contracts`.

## D-30 — Optional agent work fences: provider/request-scoped read/write confinement (ACCEPTED 2026-12-23)

**Source (user request + rulings):** "While waiting on that, add additional optional guardrails and constraints on added MCP or in-app agent work to fence in specific agents to only have edit or read access to specific files or sections of a file. Example use case: a unit test writer agent in a Runestone system may have roles that forbid it from reading src code other than the specific function signature for the function it is writing tests for, and only have write access to predefined sections of the relevant test file (defined as between X and Y line nodes in the code file, regardless of how many lines it adds in between)." Rulings: policy layers may be blanket (e.g. all agents may only write in `/tests`), per-agent at `mcp-contract`, or request-scoped for adjacent apps such as Runestone by wrapping the MCP request or sending an event request to an Emerald-internal tool with requested constraints; operator snapshot + strict fail-closed; insertion-stable line-node node IDs; projection + default-deny.

**Decision:**
1. **Closed policy model:** canonical `emerald-agent-fence/1` optional operator/workspace-approved snapshot plus request-scoped narrowing envelope. Effective fence = intersection of applicable blanket policy, per-principal policy keyed by trusted foundation `sub`/actorId plus optional trusted module/transport selectors, and request envelope. Request constraints may only narrow, never widen; ordinary business args carrying fence/policy/scope keys are `UnknownField`; a dedicated wrapper/internal-tool adapter carries the closed envelope. Default-deny inside an applied fence; absent policy unfenced unless operator strict `requireFenceForAgents`; malformed/unknown/digest-mismatched policy or missing matching rule in strict mode fails closed. Only human window-admin operator settings write policy; no MCP/agent/module self-grant. In-app agent work must carry a distinct trusted principal/identity; if fencing is enabled and no trusted agent identity exists, fail closed rather than inherit a human session.
2. **Authority and enforcement (Option C accepted):** shared pure evaluator in `shared-contracts`; `mcp-contract` resolves immutable `AgentFenceContext` from the trusted invocation handle/request envelope and freezes it on `ToolGate`/`ToolContext`, checks identity/tool/envelope before handlers, and refuses pre-handler with zero handler/provider/store calls; module handlers enforce projections/edit/plan/derived/review locks and log once; `gnosis-store` bridge authoritatively re-enforces operator blanket/per-principal policies on every store route using authenticated capability claims (`sub`/`kind`/`module`) and shared code-graph projection/section helpers. Request-scoped narrowing is enforced at gate/handlers and bound to staged review; it cannot grant authority. No foundation capability-claim schema change and no new canonical provider port are required.
3. **Anchor/section semantics:** write sections use stable line-node anchors X/Y in the base graph, open interval strictly between anchors, anchors immutable. `code-graph` `previousGraph` reconciliation is changed to preserve anchor line-node ids across insertions inside the section; missing/ambiguous/deleted/reordered anchors fail closed with no numeric line fallback. Validation tracks sequential edit-operation identities and final candidate graph diff; only lines strictly between surviving anchors change; structural changes outside the section refuse; multiple operations atomic; stale base revision returns existing conflict with zero mutation. Section fences do not authorize creating/importing a new file; whole-file explicit write grant required.
4. **Read/write semantics (projection + default-deny):** read modes `whole|line-ranges|declaration-signature|deny`; fenced reads return a dedicated non-authoritative projection view containing only allowed lines/signature spans and never disallowed text, graph names/relations, full export hash, or hidden counts; one-line declaration signatures use a column-range prefix when derivable else fail closed. `emerald.file.export`, graph/symbol/search/attribution/fact/refactor/test tools default-deny unless scoped inside the fence; search/retrieval must scope before ranking/top-k/error/degraded (no post-ranking hidden-hit leaks); test run requires execute scope covering the full snapshot closure and allowlisted profile, test latest requires matching trusted scope metadata; facts/derived docs require explicit derived scopes and fenced citations/home docs; embedding/provider caches are partitioned or disabled across fences. Write modes `whole|section-between-line-anchors|deny`; refactor cascades are all-or-nothing inside the fence.
5. **Review lock and human authority:** Review Required staging binds an immutable fence snapshot/digest to the candidate, validates candidate scope before staging (including bus producers), and `editor-ui` revalidates at approval against current policy. Narrowing/revocation/changed digest marks the review stale (`ConflictError`, zero mutation); human window-admin approval can commit only within the fence and never widen it. D-20 human-only review actions remain unchanged and unfenced.
6. **Observability/canonical:** add refusal `AgentFenceDenied`; limits `MAX_FENCE_POLICIES=64`, `MAX_FENCE_RULES=64`, `MAX_FENCE_RANGES=128`, `MAX_FENCE_REQUEST_BYTES=65536`; global vectors `AV-19` (fence bypass/widening/alternate-tool escape), `AV-20` (projection/cache/review/log leak), `AV-21` (anchor tampering/stale anchor), battery `ATK-E2E-13`. One structured redacted log record per refusal; no source/excluded path/policy body/token/stack.

**Affected surfaces:** canonical `contracts.json.agentFence`, `limits.json`, `refusals.json`, `attack-vectors.json`; FR-EMERALD-02; L1 attacks/e2e/playwright/module-map/implementation-plan; `shared-contracts`, `code-graph`, `mcp-contract`, `gnosis-store`, `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`, `oracle-harness` L2/L3 docs and tests. No production code changes before the per-component design wave and freeze/delta review.

## D-31 — Git management pane: `git-management` / `emerald-git` (ACCEPTED 2026-12-24)

**Source (user request + rulings):** "Next module for planning phase: Git management pane." Rulings: operate on approved export worktrees; explicit two-way sync; new `emerald-git` module; full UI/MCP parity, local-first no network; include reviewed deletion; homogeneous review items for mixed add/modify/delete; Git sync import always staged with human self-approval allowed.

**Decision:**
1. Add fifth runtime subdivision `git-management` (prefix `GM`) and foundation module `emerald-git` owning `src/modules/emerald-git/**`, pane `pane-emerald-git`, Git tools/group/actions, operator Git profile catalog consumer, and constrained local `GitPort` adapter. D-14 roster is amended; Gnosis remains sole code authority (D-02).
2. Git operates only on operator-approved export worktrees identified by opaque `profileId` (operator-owned profile snapshot, absolute root never in args/logs/rendered state). First increment is local-only: no fetch/pull/push/clone/remote/submodule/network/credentials; child-process calls use fixed argv allowlist, `shell:false`, sanitized env/config, disabled hooks/filters/fsmonitor/credentials, path jail, timeouts/output caps.
3. Tool surface (canonical): emerald.git.status, emerald.git.diff, emerald.git.log, emerald.git.branches, emerald.git.stage, emerald.git.unstage, emerald.git.commit, emerald.git.checkout, emerald.git.export_preview, emerald.git.export_apply, emerald.git.import_preview, emerald.git.import_apply; group `emerald-git`; full UI/MCP parity; only emerald.git.import_apply is review-gated/always staged.
4. Explicit two-way sync: export reads Gnosis read-only and writes worktree compiled exports after preview revalidation; import parses/validates worktree files via `CodeGraphPort` using committed graphs as `previousGraph`, detects conflicts/stale/base hashes, and stages homogeneous review items through D-23 event bus to `editor-ui`; Git module has no Gnosis write/approval authority. Homogeneous items: modifications batch via extended `approveStagedBatch`, new files individually via `approveNewSourceDocument`, deletions individually via new D-24-approved committed-source deletion operation owned by `gnosis-store` and invoked only by `editor-ui`.
5. Always-staged Git sync: explicit human-origin staging allowance for emerald.git.import_apply; human window admin may approve own staged Git import; agent/LLM/MCP self-approval remains denied; D-20 review action authority remains human-window-admin only. Deletion operation must project-lock/revalidate manifest+document revisions/hashes and commit/delete atomically with lost-reply reconciliation.
6. Agent fences: first increment default-denies all `emerald.git.*` tools under active agent fence before any Git/Store/Graph call; Git-specific fence scope is deferred. Canonical additions applied: GitPort, module read-only service authorization, group/tools/layout/events, Git limits/refusals/faults, AV-22, AV-23, AV-24, ATK-E2E-14/15; no production code during design/review.

**Affected surfaces:** L1 module-map/component-breakdown/implementation-plan/delegation-map; `git-management` (new) and `shared-contracts`, `mcp-contract`, `editor-ui`, `code-graph`, `gnosis-store`, `oracle-harness` L2/L3 docs; canonical contracts/layout/limits/refusals/faults/attack-vectors (applied).

**Adversarial review integration (2026-12-24, within D-31):**
- Export apply is per-file atomic through `GitPort.writeFile` with mandatory closed guard `{kind:'absent'} | {kind:'sha256', sha256}` and post-write re-read digest verification (`ExportMismatch` on drift); no global multi-file atomicity claim; residual external-writer check-to-rename race documented.
- Git child-process hardening covers exhaustive repo/common/worktree config, linked-worktree `commondir`, `info/attributes`, nested `.gitattributes`, alternates/promisor/remote/credential sources, `core.worktree`/`core.bare` refusal, re-scan immediately before spawn, and `GIT_OPTIONAL_LOCKS=0`/`--no-optional-locks` for read tools so read-only commands do not rewrite `.git/index`.
- Trusted profile root acquisition is an injected `GitProfileRootResolver` seam resolving opaque refs into non-serializable no-follow handles; `GitProfileRecord.profileVersion` binds previews and apply revalidates.
- Tool-facing Git args are closed (`profileId`, `path`, `worktreePaths`, `target`, `targetKind`, `commitRef`, `limit`, `message`, `createBranch`, `previewToken`); `paths`/`scope` remain reserved; previews bind `profileVersion`/`planHash`; apply takes only `previewToken`; CSPRNG tokens never `IdPort`; preview capacity evicts expired only.
- Git sync EOL equivalence is canonical normalized LF comparison with final-newline semantics; EOL-only differences are informational, not review items; repeated preview/approve is idempotent; identical candidate graph is unchanged/NoChanges. GM consumes code-graph public D-31 pure helpers.
- Import delete classification requires complete non-truncated managed enumeration (`truncated` -> `OversizeInput` zero staging).
- Review target semantics use synthetic `pending-<sha256(projectId:path).slice(0,24)>` add documentId/baseRevision 0/absent graph-hash sentinel and delete candidate `GIT_ABSENT_GRAPH_HASH`/`manifestBaseRevision`; add candidate carries bounded title/tags/manifestBaseRevision and reserved-prefix tags rejected.
- Modify batch approval revalidates manifest unique path↔documentId binding under project lock and preserves committed title/tags via extended `approveStagedBatch`; deletion approval requires unique path/documentId manifest binding, `expectedCandidateGraphHash` absent sentinel, and engine atomic batch delete (unsupported -> `OperationUnsupported` zero mutation; no manifest-first fallback).
- Staged fence drift revalidation belongs solely to `editor-ui`; bridge/GS approval routes remain human-only and reject fence fields. Human-origin Git staging requires trusted producer/window provenance; self-approval helper inputs are required and fail closed; `approve` and per-item `approve-all` apply the narrow human self-approval allowance only to own human-origin Git import.
- Git sync import staging uses deterministic per-item requestId + editor-ui idempotent dedupe and bounded GM retry on lost reply; logging ownership is gate -> owning module, stage refusal -> editor-ui only, no duplicate producer log.
- Canonical reserved-key lists are single-source (`agentFence.reservedArgKeys` incl gate additions; `gitManagement.reservedArgKeys` incl worktree/realpath/section); `GitChangedEvent` only mutation operations; `StagedDeletionReceipt` includes `deleted:true`.

**Delta review integration (2026-12-24, within D-31):** trusted host-stamped `ReviewStageDelivery` provenance (producerModule/principalId/transport/principalKind/roles/sessionId?/origin/verified) verifies staging without carrying/retaining `InvocationHandle` across modules; `PendingReview`/`ReviewStageRequest` carry only opaque `fence?: AgentFenceReviewBinding` (no fenceScope/effective scope/paths on bus or store; editor-ui re-derives scope from trusted current policy); `GitImportStageResult` is the sole `import_apply` result; canonical sentinel fields (`pendingDocumentIdPrefix`/formula, authority-tag exact/prefix rule, absent hash) and `gnosisWire` atomic batch-delete operation/probe are single-sourced; wrong `expectedCandidateGraphHash` -> `InvalidArgument` before lock; `ApproveStagedBatchInput` discriminated union mirrored by GS/editor-ui; partial export failure emits bounded `emerald.git.changed` + count and requires client refresh; external concurrent-writer race recorded as narrow accepted exception only for operator-approved exclusive profile roots; `GitProfileRootResolver.resolveSnapshot` rejects duplicate/overlapping roots atomically; stage dedupe key includes canonical payload hash with mismatch -> `InvalidArgument`; language mismatch -> `InvalidArgument` field `/language`.

