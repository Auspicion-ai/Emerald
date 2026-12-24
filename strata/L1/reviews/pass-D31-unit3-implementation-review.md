# Unit D-31-3 implementation review — GS approval routes and editor-ui Git approval dispatch

- **Scope:** `src/gnosis/{engine,bridge,client}.ts`, `src/modules/emerald-editor/review-actions.ts`, test helper updates, `tests/unit/gnosis-store/d31-review.test.ts`, `tests/unit/editor-ui/d31-git-review.test.ts`.
- **Independent review:** one read-only adversarial pass; 3 High, 7 Medium, 1 Low findings.
- **Gates:** `tsc --noEmit` clean; `vitest run` 38 files / 356 tests passed; docs-generate 7 views / 90 docs current; docs-lint 0 errors.

## Dispositions
- **F1 (High, status probe route/auth):** Fixed; HTTP engine probes `GET /engine/status` with `noAuth: true`, no bearer header.
- **F2 (High, editor-ui deletion lost-reply reconciliation):** Fixed; delete approval re-reads manifest/document on EngineUnavailable/EngineError and returns `reconciled` receipt only for exact landed state, otherwise `EngineError` zero further mutation.
- **F3 (High, bulk partial committed entries):** Fixed; non-simple Git approval group stops on per-item failure while reporting/removing already committed entries and retaining conflict stop group.
- **F4 (Medium, over-broad reserved tag rule):** Fixed in bridge/client/editor filtering to exact `tag === 'emerald' || tag.startsWith('emerald:')`.
- **F5 (Medium, receipt validation):** Fixed; bridge validates delete result document id, client cross-checks receipt ids/path/manifestRevision.
- **F6 (Medium, shared ApproveStagedBatchInput validator drift):** Tracked residual — client/bridge domain validation covers Git modify fields; adopting the authoritative shared validator plus coordinator refusal-name alignment remains a follow-up (owner gnosis-store/shared-contracts; recheck trigger: shared validator parity test).
- **F7 (Medium, duplicate/ambiguous manifest path on add):** Fixed; duplicate manifest path/documentId binding refused `ConflictError` before reconcile/create.
- **F8 (Medium, auth NotAuthorized vs Unauthenticated):** Tracked residual — route-matrix denial remains `Unauthenticated` per existing auth/bridge tests; requires a coordinator/ruling-aligned auth matrix change across all approval routes (owner gnosis-store/auth; recheck trigger: auth matrix revision).
- **F9 (Medium, structured bridge deletion logging):** Tracked residual — bridge uses its existing logger seam; structured host refusal logger records for deletion route remain follow-up (owner gnosis-store/bridge; recheck trigger: foundation logger integration).
- **F10 (Medium, missing tests/dead flags):** Partially addressed with GS and editor-ui D-31 tests; broader matrix cases tracked for oracle-harness/D-31-4.
- **F11 (Low, candidate projectId equality):** Fixed in editor-ui Git approval preflight.

**REVIEW + FIX PASS for Unit D-31-3 (production code limited to declared gnosis-store/editor-ui scope and test helper updates).**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
