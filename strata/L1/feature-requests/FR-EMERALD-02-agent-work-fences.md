# FR-EMERALD-02 — Optional agent work fences (read/write file and section confinement)

- **Requester / ruling:** user/architect (2026-12-23, recorded as D-30).
- **Owner:** Emerald cross-component feature; coordinator owns canonical/L1 integration, one independent per-component design/authoring subagent owns each affected L2/L3 component directory.
- **Status:** ACCEPTED — canonical `agentFence` model, refusal `AgentFenceDenied`, limits `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`, vectors `AV-19..AV-21`, battery `ATK-E2E-13` recorded. Per-component L2/L3 design wave and implementation follow the frozen design process.

## 1. Request and example

Add optional guardrails/constraints on MCP and in-app agent work so a specific agent/principal can be fenced to read and/or write only specific files or sections of files.

Example: a unit-test-writer agent in an adjacent system such as Runestone may be forbidden from reading source code other than the specific function signature for the function it is writing tests for, and may write only predefined sections of the relevant test file defined as between X and Y line nodes, regardless of how many lines it inserts in between.

## 2. Policy sources and layering (D-30)

1. **Operator-approved blanket policy:** applies to all agent principals, for example "all agents can only write under `/tests`".
2. **Operator-approved per-principal policy:** applies to a specific trusted agent principal (`sub`/`actorId` from the foundation invocation handle), with optional module/transport selectors. Agent foundation roles are empty; no profile/role is read from tool args or renderer state.
3. **Request-scoped narrowing envelope:** an adjacent app (for example Runestone) may communicate requested constraints by wrapping the MCP request or by sending an event request asking an Emerald-internal tool to handle the work with the requested constraints. The envelope may only **narrow** the operator effective policy; intersection only, never widening. Ordinary business tool arguments containing fence/policy/scope keys are refused `UnknownField`; a dedicated wrapper/internal adapter carries the closed envelope.
4. **Effective fence:** intersection of applicable blanket, per-principal, and request-scoped constraints. Within an applied fence the default is deny. Absent policy leaves agents unfenced unless the operator enables strict `requireFenceForAgents`; malformed policy, unknown schema/version/digest mismatch, or a fenced principal with no matching rule fails closed.
5. **Authority:** operator policy is set only through operator/workspace settings (human window admin settings panel/IPC), never by an MCP tool, agent, module, or renderer; policy changes are versioned/digested and take effect fail-closed on the next call/in-flight revalidation.

## 3. Enforcement architecture

- `shared-contracts` owns the closed `emerald-agent-fence/1` policy/request/envelope types, validation, intersection, canonical digest, and pure path/range predicates.
- `mcp-contract` resolves immutable `AgentFenceContext` metadata from the trusted invocation handle/request envelope and freezes it on `ToolGate`/`ToolContext`; checks identity/tool/envelope before handlers; reserves fence keys; pre-handler refusal makes zero handler/provider/store calls.
- Module handlers enforce read projections, section/edit/plan scopes, derived scopes, and review-staging locks; handler refusal logs once and makes zero mutation.
- `gnosis-store` bridge authoritatively re-enforces operator blanket/per-principal policies on every store route using authenticated capability claims (`sub`/`kind`/`module`) and shared code-graph projection/section helpers. Request-scoped narrowing is enforced at the gate/handlers and bound into staged review; it cannot grant authority if a handler is bypassed. No foundation capability-claim schema change and no new canonical provider port are required.
- Human window/operator UI and D-20 review actions are never constrained by an agent fence; review approval can commit only within the staged/current agent fence and cannot widen it.

## 4. Read and write semantics

- **Read modes:** `whole`, `line-ranges`, `declaration-signature`, `deny`. Fenced reads return a dedicated non-authoritative projection view containing only allowed lines/signature spans; never disallowed line text, graph names/relations, whole-file export hash, or hidden counts. One-line declaration signatures use a column-range prefix when deterministically derivable; otherwise fail closed. Unsupported/ambiguous declarations refuse.
- **Fenced test-run follow-up:** `emerald.tests.run`/`latest` require an explicit derived-document `test-run` scope with `profileIds` and whole-project read coverage; the bridge binds/validates reserved tag `emerald:scope:<fenceDigest>` on derived writes and filters reads before pagination. All other fenced test invocations default-deny.
- **Operator settings and wrapper follow-ups:** operator policy is exposed through the `emerald-editor` settings section `agent-fence` (file-backed operator snapshot, reload action, fail-closed validation). External agents can wrap a request via the canonical `emerald.agent.scoped` tool with `{tool, argsJson, requestFenceJson?}`; the wrapper uses the same trusted invocation handle/origin and cannot widen operator policy, recurse, or invoke human review actions.
- **Default-deny surfaces:** `emerald.file.export`, `emerald.file.read_graph`, `emerald.symbol.find`, semantic search/attribution/fact tools, refactor preview/apply, and test run/latest refuse unless the operation can be scoped inside the fence or has an explicit matching grant. Search/retrieval must scope before ranking/top-k/error/degraded decisions; post-filtering that leaks hidden hits/counts/scores/timing is forbidden. Test execution requires an execute scope covering the full snapshot/test closure and an allowlisted profile; test latest requires matching trusted scope metadata. Derived facts/derived documents require explicit derived scopes and fenced citations/home documents. Embedding/provider caches are partitioned or disabled across fences.
- **Write modes:** `whole`, `section-between-line-anchors`, `deny`. A section is the open interval strictly between two stable line-node anchors X and Y in the base graph; anchors are immutable and cannot be replaced/deleted/moved. `code-graph` `previousGraph` reconciliation preserves anchor line-node ids across insertions inside the section; missing/ambiguous/deleted/reordered anchors fail closed with no numeric line fallback. Sequential edit-operation identity tracking plus final candidate-graph diff ensure only lines strictly inside surviving anchors change; structural changes outside the section refuse; multiple operations are atomic; stale base revision returns existing conflict with zero mutation. Section fences do not authorize creating/importing a new file; whole-file explicit write grant required.
- **Refactor cascades:** all affected reads/writes must lie inside the fence; no partial/truncated cascade; preview/apply and staged approval revalidate current fence; fence tightening/revocation between preview and apply or stage and approval refuses with zero mutation and stale review state.
- **Search/retrieval:** if the backend cannot scope before ranking, a subset-fenced agent is denied rather than post-filtered. Provider text input is clipped to allowed ranges; no out-of-fence source/evidence/fact text reaches a provider or cache.
- **Review Required:** staged candidates carry an immutable fence snapshot/digest, are validated before staging (including bus producers), and are revalidated by `editor-ui` at approval against current policy. Narrowing/revocation/changed digest marks review stale (`ConflictError`) with zero authority mutation; human approval never widens a fence. D-20 human window-admin authority is unchanged.

## 5. Canonical contract and observability

- Canonical: `contracts.json.agentFence`, refusal `AgentFenceDenied`, limits `MAX_FENCE_POLICIES=64`, `MAX_FENCE_RULES=64`, `MAX_FENCE_RANGES=128`, `MAX_FENCE_REQUEST_BYTES=65536`, global vectors `AV-19`/`AV-20`/`AV-21`, battery `ATK-E2E-13`.
- Refusals: `AgentFenceDenied` for scope/projection/section denial; malformed/mismatched policy uses `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`; stale revision/anchor/conflict uses existing conflict refusals; unsupported signature/operation fails closed with the owning canonical refusal. Every refusal emits one structured redacted log record with correlation/request id, actor principal id (never token), bounded opaque policy id/digest, generic detail; never source text, excluded section, raw path, policy body, token/capability, or stack.
- Zero mutation, zero handler/provider/store calls on pre-handler denial, no uncaught throw/unhandled rejection, and no leak through errors, exports, caches, review bus payloads, or logs.

## 6. Component design briefs required (per AGENTS.md §2.4)

- `shared-contracts`: fence schema/types/validators/intersection/digest/request envelope/pure predicates/refusal/limits; contract tests and attack surface.
- `code-graph`: insertion-stable line-node anchor reconciliation, deterministic signature spans, fenced read projection view, section edit validation helpers; golden fixtures/tests.
- `mcp-contract`: gate fence metadata resolution, request-envelope narrowing/intersection, reserved args, tool/resource pre-checks, logging, UI/MCP parity; tests.
- `gnosis-store`: bridge operator fence policy snapshot/loading, authoritative route read filtering/projection/refusal and write diff/section enforcement via code-graph helpers, change-feed/query/facts/derived scoping, policy lifecycle; tests.
- `editor-ui`: fenced read_source/read_graph/export/symbol.find projections, file.save/import section/whole-file enforcement, draft/search.openFile/hydration, review staging/approval fence lock; tests.
- `refactor-cascade`: preview/apply read/write scope, all-or-nothing cascade, review candidate fence binding/revalidation; tests.
- `ai-tooling`: scoped search/attribution/fact reads/writes, provider/cache isolation, review staging fence binding; tests.
- `test-instrumentation`: test run/latest fence execute/scope rules, default-deny, derived scope metadata; tests.
- `oracle-harness`: fence policy/fixture corpus, fakes/assertions/parity/review checks, proposed OH-UT/IT/PWS-16 cases, new canonical vectors/battery mapping, live park honesty under FR-FOUNDATION-03.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
