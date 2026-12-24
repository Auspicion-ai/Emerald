# D-30 / FR-EMERALD-02 adversarial design review dispositions

- **Date:** 2026-12-24
- **Reviewers:** two independent read-only scopes (security/architecture/feasibility; cross-doc/canonical/test consistency). **REVIEW ONLY** — reviewers changed no files.
- **Scope:** D-30 design wave delta across L1, canonical, and nine L2/L3 components.

## Triage summary

| Finding | Severity | Disposition |
|---|---|---|
| In-app agent identity / bridge claim gap | Blocker | Fixed in contract/implementation posture: fences bind only trusted `kind:'agent'` principals with foundation `sub`; in-app/LLM work without an agent principal fails closed `AgentFenceDenied` when fencing is enabled; bridge enforces operator policies from authenticated claims; no foundation claim-schema change. |
| Review fence lock lacked current-policy source and field-name consistency | Blocker | Fixed: unified `fence`/`fenceScope` fields on `ReviewStageRequest`/`PendingReview`; replies carry no fence binding; `editor-ui` uses injected trusted `fencePolicy`/currentness revalidation and fails closed on change/revocation; human D-20 review actions remain unfenced and cannot widen. |
| Test-run trusted scope binding was an open invented seam | Blocker | Resolved by explicit baseline limitation: `emerald.tests.run`/`emerald.tests.latest` are default-denied for any active fence at gate/handler (`AgentFenceDenied`, zero store/snapshot/spawn calls); no trusted test-run scope tag/binder seam exists. |
| Bridge could not evaluate `tools`/`origins` selectors | High | Fixed: operator policy match selectors reduced to bridge-evaluable `principalIds`/`modules`/`transports`; bridge authoritatively re-enforces them on every store route. |
| Bridge "zero engine call" unachievable for documentId/anchor resolution | High | Fixed wording/contract: zero engine mutation and zero mutating calls on refusal; bounded read-only manifest/target resolution allowed. |
| Bridge approval routes could not revalidate agent fence | High | Resolved by explicit authority split: `editor-ui` is sole approver (D-24) and authoritative for approval fence revalidation; bridge approval routes remain human-only and reject fence fields. |
| Test-run scope metadata/ownership undefined | High | Resolved with baseline default-deny described above; derived `test-run` kind removed from canonical `derivedScopes`; no local tag/field invented. |
| Projection/query contracts missing from shared/CodeStorePort | High | Fixed: shared `FencedProjectionView`, optional `CodeStorePort.getFencedFileDocument` (client/bridge/editor projection implemented); baseline has no scoped query predicate—subset-fenced semantic search refuses `AgentFenceDenied` before store/provider. |
| Refusal mappings contradicted across components | High/Medium | Fixed in canonical `agentFence.refusalMapping` and implementation: unknown schema `SchemaMismatch`, over-limit `OversizeInput`, approval/digest mismatch `ApprovalRequired`, strict missing/scope/section/anchor tamper `AgentFenceDenied`, stale anchor/base `ConflictError`, binding missing `MissingField`, malformed/forged binding `InvalidArgument`, policy change/revocation at approval `ConflictError`. |
| Reserved fence arg keys not single-sourced | High | Fixed: canonical `agentFence.reservedArgKeys` -> shared `AGENT_FENCE_RESERVED_ARG_KEYS` -> gate rejects centrally before handlers (`UnknownField`). |
| Policy storage/lifecycle and approval metadata | High | Fixed in contract: operator-owned Emerald snapshot provider injected into gate/bridge/editor (`agentFence.settingStorage`), atomic/versioned/digest checked, never MCP/agent/module writable; implementation accepts injected snapshot/policy provider. |
| Optional resolver/current-fence seams could fail open | High | Fixed: malformed/present snapshot and strict mode fail closed; gate resolves via shared evaluator from trusted handle/principal and rejects human-LLM work when fencing is enabled; editor approval fails closed when current policy provider is absent for a fenced pending review. |
| Effective fence digest / cache partition | High | Fixed: canonical `fenceDigest = sha256(canonicalJson({policyDigest, requestDigest}))` exposed on `AgentFenceContext`; AI provider tools remain default-denied unless explicit derived scope/whole-project read. |
| Binding malformed/forged/stale test ambiguity | High/Medium | Fixed for core cases via canonical mapping and added regression tests; residual documentation rows using alternate phrasing remain tracked as Low editorial. |
| Bulk approval fence failure contradiction | Medium | Fixed: whole-snapshot fence preflight; any stale/invalid item returns `ConflictError` with zero commits. |
| Path include/exclude semantics | Medium | Resolved in implemented evaluator: `paths` exact + segment-safe `pathPrefixes`; omitted includes mean whole project for that rule; `excludePaths` always removes exact/descendant; request envelope containment is conservative and fails closed. |
| L1 attack header / park/delegation stale | Medium | Fixed: AV-01..21/ATK-E2E-01..13 header, PWS-16 FR-FOUNDATION-03 narrow park/partial rule, D-30 delegation wave status/reviewer. |
| `ToolContext.agentFence` drift / selector extension / log levels / alternate refusal wording / code-graph quadratic note | Medium/Low | Fixed field names, canonical selector closure, canonical log-level assertions, baseline default-deny; residual editorial/test-row wording tracked with owner coordinator and recheck at next delta review. |

## Verification performed

- `npm run typecheck`: clean.
- `npm test`: 32 files / 296 tests passed (new `tests/unit/agent-fences/agent-fences.test.ts` covers shared evaluation, insertion-stable anchors, signature projection, section edits, gate enforcement, editor fenced read/save, and bridge authoritative section enforcement).
- `node strata/tools/docs-generate.mjs --check`: 7 canonical views and 79 documents current.
- `node strata/tools/docs-lint.mjs --freeze`: 0 errors, 0 warnings.

## Residual tracked items

- Live Electron/Playwright fence session PWS-16 remains parked/partial under FR-FOUNDATION-03; no app-green claim.
- Operator settings surface implemented as the `emerald-editor` manifest settings section `agent-fence` (`settings-emerald-editor-agent-fence`) with authored policy/status/reload nodes, a registered `emerald-agent-fence-reload` action backed by the bounded non-symlink policy file loader, and dynamic `fencePolicyProvider` seams for gate/bridge/approval.
- Fenced test-run scope metadata is now implemented as a follow-up: explicit derived-document `test-run` read/write allow with `profileIds` and whole-project read coverage; bridge binds `emerald:scope:<fenceDigest>` on derived writes and filters derived reads before pagination. Other fenced test calls remain default-denied.
- Canonical wrapper tool `emerald.agent.scoped` (`emerald-editor`, group `emerald-edit`) accepts `{tool, argsJson, requestFenceJson?}`, rejects recursion and human review targets, and invokes the target through `ToolCatalogPort` with the same trusted handle/origin and validated narrowing `requestFence`; external Runestone MCP client wiring remains a host integration detail but no longer requires a new Emerald contract.
- Some test-case prose still lists alternate refusal names; canonical mapping is authoritative and implementation returns exact names.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
