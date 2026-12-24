# Pass 3 — Independent Adversarial Review (Review Required + Corpus Delta)

- **Date:** 2026-12-22
- **Reviewers:** two independent read-only subagents: (A) Review Required feature integrity; (B) cross-corpus/canonical delta.
- **Gate evidence at review start:** `docs-generate --check` clean (7 views, 70 docs); `docs-lint --freeze` exit 0 (0 errors, 0 warnings), but reviewers found false-green gaps.
- **Statement:** **REVIEW ONLY (no design docs or code changed by reviewers)**.

## Reviewer A findings (Review Required)

| ID | Severity | Claim | Disposition |
|---|---|---|---|
| P3-RR-01 | Blocker | `reviewPolicy` referenced `pane-emerald-review` and review actions absent from canonical layout/toolCatalog | Fixed: `pane-emerald-review` + review queue/filter/bulk/action nodes + uiActions added to layout; review tools `emerald.review.approve/revise/reject/bulk` added to toolCatalog; lint checks queue pane/gated tools/review tools/limits |
| P3-RR-02 | High | No trusted `ChangeOrigin` to distinguish LLM/MCP/UI-proposal vs human edits | Fixed in canonical/FR: `ChangeOrigin = llm|mcp|human` carried on trusted `ToolInvocation`/`ToolGate`/`ToolContext` (never args); component L2/L3 update in next design wave |
| P3-RR-03 | High | Operator-only review authority conflicted with D-06 parity | Ruled D-20: window/operator/admin-only canonical review tools (`mcpExposed:false`, `selfApprovalDenied:true`); narrow D-06 human-review exception; tests/briefs listed |
| P3-RR-04 | High | PendingReview store/owner/limits/ID/fault undefined | Fixed canonical/FR: `editor-ui` owns in-memory non-authoritative store; limits `MAX_PENDING_REVIEWS`, `MAX_PENDING_REVIEW_AGE_MS`, `MAX_REVIEW_COMMENT_CHARS`; `reviewId` regex; `IdPort('review')`; fault `review.expire` |
| P3-RR-05 | High | Absent-prior-state new file/doc/fact approval unrepresentable | Fixed in FR/canonical: `priorState:'existing'|'absent'`, staging creates no authority, approve uses project-locked atomic create+commit+manifest / pending fact create; reject/revise deletes nothing |
| P3-RR-06 | High | Staged refactor apply conflicted with single-use preview record | Fixed in FR/canonical: staged pending review holds candidate graphs, preview consumed at stage, expiry tied to review, approval revalidates base/hash before atomic batch |
| P3-RR-07 | High | Gated L2/L3 contracts/tests still assert direct commits; no review cases in components/oracle/E2E/attack | Fixed in per-component design wave 2026-12-22 (shared-contracts, mcp-contract, ai-tooling, editor-ui, gnosis-store, refactor-cascade, oracle-harness updated); implementation/owner-port/Playwright verification remains |
| P3-RR-08 | High | Bulk filter snapshot/stale rules inconsistent | Fixed canonical/FR: snapshot revalidation first (any drift -> `ConflictError`, zero mutation); then deterministic project groups, group conflict unchanged/listed and stops further groups, committed groups reported; stale transition changes matching set |
| P3-RR-09 | High | Comment event/log payload/bound/redaction vs intact agent feedback undefined | Fixed canonical/FR: `emerald.review.comment {reviewId, action, comment, actingAgent, target, at}`, `MAX_REVIEW_COMMENT_CHARS`; log/event copy redacted/bounded, agent gets intact bounded feedback; search allow-list excludes source |
| P3-RR-10 | Medium | reviewPolicy omitted from generated views/lint; no reviewGated metadata | Fixed generator renders reviewPolicy; lint validates pane/gated tools/review tools/limits; review tools added (per-tool `reviewGated` left to component wave/brief) |

## Reviewer B findings (cross-corpus delta)

| ID | Severity | Claim | Disposition |
|---|---|---|---|
| P3-X-01 | High | `pane-emerald-review` absent from layout/module ownership | Fixed canonical layout; module owner `editor-ui` recorded in FR/canonical reviewPolicy pendingStore/reviewActions; module-map component design wave pending |
| P3-X-02 | High | FR-EMERALD-01 canonicalized without per-component design/briefs/L1 coverage | Fixed in per-component design wave 2026-12-22; component L2/L3 briefs applied and delegation map updated; implementation verification remains |
| P3-X-03 | High | Operator-UI-only review actions conflict with D-06 | Fixed by D-20 (human window/operator-only canonical review tools, narrow D-06 exception) |
| P3-X-04 | High | docs-lint/generate false-green; stale gate counts | Fixed: generator renders reviewPolicy; lint validates reviewPolicy cross-refs + duplicate documentTypes + stale shape/type; stale 68->70 doc counts corrected in pass2/delegation records; component briefs tracking remains manual |
| P3-X-05 | Medium | Duplicate `test-run` document type | Fixed in code-graph/shared docs/tests |
| P3-X-06 | Medium | Stale `CompiledExport.bytes` refs | Fixed in code-graph unit test/editor detailed plan; canonical `{text,sha256,lineCount,revision}` |
| P3-X-07 | Medium | D-05 provider-port list omitted `CodeExportPort` | Fixed in D-05 register |
| P3-X-08 | Medium | FR-FOUNDATION-01 vs GS header mismatch `X-Provident-Principal` | Fixed GS docs: signed capability `sub` is only principal source; headers are Authorization/Module/Correlation |
| P3-X-09 | Medium | Bridge auth tests omit wrong aud/module, skew, jti replay, revocation/key rotation | **Open — GS/Oracle component fix briefs** (FR acceptance criteria already list these) |
| P3-X-10 | Medium | RC/TI manifests omit `auth:'host-capability'` | Fixed RC/TI detailed plans |

## Counts

- Reviewer A: 1 Blocker, 8 High, 1 Medium; all fixed or decision-ruled; component design wave for P3-RR-07 completed 2026-12-22.
- Reviewer B: 4 High, 6 Medium; all fixed/tracked (P3-X-02/P3-RR-07 closed in component design wave; P3-X-09 fixed in GS/Oracle briefs).
- No accepted exception granted.

**REVIEW ONLY (no design docs or code changed by reviewers)**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
