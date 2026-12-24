# Pass 4 — Dispositions After D-21..D-24 Rulings and Component Wave

- **Date:** 2026-12-22
- **Inputs:** `pass4-confirmation.md` (1 Blocker, 3 High, 4 Medium) + Provident-Node FR feedback; user rulings D-21 A, D-22 A, D-23 B (event bus), D-24 A (sole editor approver/GS approveStagedBatch).

| Finding | Status | Disposition |
|---|---|---|
| P4-01 (Blocker) | Fixed | D-23 event-bus staging (`emerald.review.stageRequest`/`stageReply`, correlated/closed/bounded); no `ReviewStorePort`; editor-ui owns store, modules stage over bus. Applied across shared-contracts, mcp-contract, ai-tooling, editor-ui, refactor-cascade, gnosis-store, oracle-harness. |
| P4-02 (High) | Fixed | Frozen `InvocationHandle`/`origin: ChangeOrigin`/`review: ReviewGateMetadata` on ToolInvocation/ToolGate/ToolContext and shared `ReviewTarget`/`ReviewHighlight`/`ReviewStageRequest/Reply` types; component aliases removed; MC-UT-37 drift assertion. |
| P4-03 (High) | Fixed | D-24: editor-ui review handler sole approver calls `gnosis-store.approveStagedBatch`; RC registers no committer/never calls commitBatch for approved reviews; review approval stale -> `ConflictError` + stale tombstone; direct non-review apply keeps `CascadePlanStale`. |
| P4-04 (High) | Fixed | Canonical layout nodes for targetDocument/timeRange filters and filter chips added (`emerald-review-filter-target/time/chips/chip-*`); editor/oracle/Playwright selectors updated. |
| P4-05 (Medium) | Fixed | `reviewPolicy.designStatus:'component-design-applied'`, stale pending/next-wave wording removed, per-tool `reviewGated` metadata added to toolCatalog and validated by MC/OH; FR/decisions/implementation/README updated. |
| P4-06 (Medium) | Fixed | Queue full at `MAX_PENDING_REVIEWS` -> canonical `OversizeInput` across shared, editor, ai, RC, GS, oracle. |
| P4-07 (Medium) | Fixed | Pending→stale lifecycle: candidate cleared, bounded metadata tombstone retained until pruning/withdraw, pending filter excludes stale, late action `ConflictError`. |
| P4-08 (Medium) | Fixed | Shared canonical review types reused (including routed `human` origin), one highlight shape, oracle `IdSequence` includes `review`, bulk order `projectId asc, reviewId asc`. |
| Foundation feedback | Applied | D-21 Option A trusted `InvocationHandle`/per-call signed principal attributes + `mapAuthorship`; D-22 Option A authenticated host→bridge control channel (keys/rotation/revocation); generic foundation policy/audience/scope/module allowlist; `ServiceHandle.state()` mapping; version/rollout pin note in revised FR-FOUNDATION-01. |

## Gate evidence

- `node strata/tools/docs-generate.mjs --check`: clean (7 canonical views, 75 documents current).
- `node strata/tools/docs-lint.mjs --freeze`: exit 0, 0 errors, 0 warnings.
- Per-component subagents completed for shared-contracts, mcp-contract, ai-tooling, editor-ui, gnosis-store, refactor-cascade, oracle-harness (delegation map updated).
- Remaining: independent pass-5 delta confirmation; implementation/real Playwright/real foundation capability lifecycle verification. No production code written.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
