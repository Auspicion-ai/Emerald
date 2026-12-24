# Pass 4 — Independent Delta Confirmation (Review Required Component Wave)

- **Date:** 2026-12-22
- **Reviewer:** independent read-only subagent.
- **Gate evidence:** `docs-generate --check` clean (7 views, 74 docs); `docs-lint --freeze` exit 0 (0 errors, 0 warnings), but lint remains false-green for cross-contract drift.
- **Verdict:** **NOT CONFIRMED — 1 Blocker, 3 High, 4 Medium remain. Corpus is not freeze-ready for Review Required implementation.**
- **Statement:** **REVIEW ONLY (no design docs or code changed by reviewer)**.

## Findings

| ID | Severity | Type | Claim | Recommended owner |
|---|---|---|---|---|
| P4-01 | Blocker | Defect / Decision conflict | No single declared review-staging boundary: ai-tooling (`ReviewStagingBoundary.stage`), refactor-cascade (`ReviewStoreBoundary.stage` + `registerCommitHandler`), and editor-ui (`ReviewStore.stage`) define incompatible seams; canonical `providerPorts` has no review port | L1 coordinator + shared-contracts; declare one canonical review-storage/staging composition contract, align three components, add cross-module zero-mutation IT |
| P4-02 | High | Defect | Trusted origin/review context fields conflict: shared `origin` required vs mcp-contract `changeOrigin?` + `review` metadata vs editor-ui `changeOrigin`/`reviewRequired` vs ai-tooling `ctx.origin`/`reviewRequired` vs RC `RefactorContext`; TransportContext authorship/origin drift in detailed plan | shared-contracts + mcp-contract + editor-ui + ai-tooling + refactor-cascade; freeze one ToolInvocation/ToolGate/ToolContext/TransportContext shape and add drift assertions |
| P4-03 | High | Defect / Decision conflict | Staged-refactor approval has two competing commit paths (`approveStagedBatch` via editor review handler vs RC `commitApprovedReview` calling `commitBatch`), plus stale mapping conflict (`ConflictError` vs `CascadePlanStale`) | L1/architect ruling + RC/GS/EU; choose one approval committer and one stale refusal mapping |
| P4-04 | High | Defect | Canonical layout lacks nodes for required `targetDocument`, `timeRange` filters and filter chips; EU correctly refuses to invent ids, PWS-08 selectors incomplete | L1 coordinator: add canonical layout filter/chip nodes, regenerate, extend lint |
| P4-05 | Medium | Defect | Stale pending-design/status residue remains: `reviewPolicy.designStatus:'pending-component-design'`, FR §6/§7 "not yet applied", D-19/D-20 register prose, implementation-plan/component-breakdown/module-map/delegation-map, MC/GS authoring notes; per-tool `reviewGated` still deferred | L1 coordinator + shared/mcp/GS narrow cleanup; lint guard for status/residue |
| P4-06 | Medium | Defect | `MAX_PENDING_REVIEWS` capacity refusal disagrees: shared-contracts/editor-ui say `OversizeInput`, ai-tooling/refactor-cascade say `RateLimited` | L1/shared-contracts: rule one (recommend `OversizeInput`), align cases |
| P4-07 | Medium | Defect | Expiry/stale lifecycle disagreement: FR says cleared + `ConflictError`; editor-ui retains stale tombstone and allows `ConflictError`/`InvalidState`; oracle says cleared + `InvalidState` | L1/editor-ui/oracle/shared; rule pending→stale with metadata tombstone + `ConflictError`, align fixtures |
| P4-08 | Medium | Defect | Review shapes/deterministic bulk ordering diverge: origin union includes/excludes `human`, highlight shapes differ, target type names differ, oracle IdSequence lacks `review`, bulk order reviewId vs projectId+reviewId | shared-contracts + all affected components; re-export one type set, add `review` id kind, rule one ordering key |

## Required next actions

1. Fix canonical/coordinator items P4-04/05/06/07/08 (layout nodes, stale status cleanup, refusal/lifecycle/ordering rulings, shared types/ID sequence).
2. Apply per-component briefs for P4-01/P4-02/P4-03 under `AGENTS.md` §2.4 (one component each; coordinator integration only).
3. Re-run `docs-generate`/`docs-lint --freeze` and launch a new independent delta confirmation (pass 5). Do not freeze or implement Review Required until pass 5 confirms zero Blocker/High.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
