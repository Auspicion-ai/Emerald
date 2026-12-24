# Pass D-31 — Independent adversarial design review (Git management pane)

- **Scope:** D-31 / `FR-EMERALD-03-git-management-pane.md`, canonical Git contracts, `git-management` (new), `shared-contracts`, `mcp-contract`, `editor-ui`, `code-graph`, `gnosis-store`, `refactor-cascade`, `ai-tooling`, and `oracle-harness` L2/L3 design updates.
- **Reviewers:** four independent read-only adversarial passes (runtime security; review/persistence/sync; cross-document/harness/canonical; dedicated attack-surface), followed by four read-only delta re-reviews of the fix pass.
- **Review rule:** authors do not review their own component; reviewers diagnosed only and changed no files.
- **Status:** initial findings and delta findings were triaged and fixed; four independent final delta confirmations PASS with no remaining Blocker/High/Medium findings. D-31 design wave is closed for implementation; no production code changed.

## 1. Initial review findings and dispositions

| Reviewer / finding group | Severity summary | Disposition | Owning fix surface |
|---|---|---|---|
| Attack-surface review D31-ADV-01..15 | 1 Blocker, 7 High, 6 Medium, 1 Low | Fixed (grouped fixes below) | git-management/shared-contracts/mcp-contract/editor-ui/gnosis-store/code-graph/oracle-harness/L1/canonical |
| Review/persistence/sync F-01..F-17 | 0 Blocker, 5 High, 9 Medium, 3 Low | Fixed / reconciled | shared-contracts/gnosis-store/editor-ui/code-graph/oracle-harness/canonical |
| Runtime-security GM-RV-01..18 | 0 Blocker, 9 High, 7 Medium, 2 Low | Fixed / reconciled | git-management/shared-contracts/mcp-contract/editor-ui/oracle-harness/L1 |
| Cross-document/harness R-01..R-21 | 0 Blocker, 5 High, 11 Medium, 5 Low | Fixed / reconciled | L1/canonical/shared-contracts/git-management/oracle-harness/gnosis-store/code-graph |

### Initial grouped fixes applied

1. **Git admission and local-only execution hardening:** exhaustive scan of repo/common/worktree config (`config.worktree`, includes, `core.worktree`, `core.bare`), linked-worktree gitdir/commondir containment, hooks/fsmonitor/credential/remote/submodule/filter/textconv/attributes, `.git/info/attributes`, nested `.gitattributes`, alternates/promisor/partial-clone, executable hooks; re-scan immediately before every spawn; profile-root exclusivity documented; read tools set `GIT_OPTIONAL_LOCKS=0`/`--no-optional-locks` and assert no `.git/index`/lock writes.
2. **Profile trust anchor:** injected `GitProfileCatalog` + `GitProfileRootResolver`; opaque refs resolve only to non-serializable no-follow handles; `GitProfileRecord.profileVersion` binds previews/apply; atomic validated operator snapshot with mode 0600/symlink/caps rules; `resolveSnapshot` rejects duplicate/overlapping roots atomically `GitProfileNotFound`.
3. **Export write safety:** `GitWriteFileInput.guard` required closed union `absent|sha256`; per-file atomic guarded writes only; post-write digest verification `ExportMismatch`; partial failure after ≥1 written emits bounded `emerald.git.changed` `export-apply` `changedCount` + bounded `writtenCount` log, no success receipt, client refresh on any refusal; external concurrent-writer race recorded as narrow accepted exception EX-GIT-01 in `oracle-and-exceptions.md` for operator-approved exclusive profile roots.
4. **Tool-facing sync contracts:** previews take only `{profileId}`, results expose `profileVersion`/`planHash`; apply takes only `{previewToken}`; flat `GitImportStageResult` is the sole `import_apply` result; CSPRNG token records bind issuer/kind/profile/project/profileVersion/planHash/fence and are validated/consumed before revalidation; capacity evicts expired only else `RateLimited`; no caller `projectId`/`paths`/`expectedPlanHash`; stage dedupe key `(tool, correlationId, requestId, canonicalPayloadHash)` with differing-payload `InvalidArgument` zero staging/no duplicate.
5. **Canonical single source:** canonical `agentFence.reservedArgKeys` includes gate/delivery additions; `gitManagement.reservedArgKeys` includes all hardening/profile keys plus `worktree`/`realpath`/`section`; shared `AGENT_FENCE_RESERVED_ARG_KEYS`/`GIT_RESERVED_ARG_KEYS` mirrors and tests loop every canonical key; canonical sentinel fields (`absentGraphHash`, `pendingDocumentIdPrefix`/formula, exact/prefix authority-tag rule) and `gnosisWire` atomic batch-delete operation/probe added; Git business args are closed (`profileId`, `path`, `worktreePaths`, `target`, `targetKind`, `commitRef`, `limit`, `message`, `createBranch`, `previewToken`).
6. **Modify-batch approval and manifest binding:** `ApproveStagedBatchInput` is a discriminated union (refactor vs Git modify) mirrored exactly by GS/editor-ui; Git modify operations carry `projectId`/`path`/`documentId`/`baseRevision`/`graph`/`expectedGraphHash`/`candidateGraphHash`, forbid `title`/`tags`, and preserve committed title/tags under project lock; unique manifest path/documentId same-entry binding revalidated before one atomic batch.
7. **Add/delete target semantics:** add targets use synthetic `pending-<sha256(projectId:path).slice(0,24)>` documentId, baseRevision 0, absent graphHash sentinel; delete targets require `manifestBaseRevision` and `candidateGraphHash === GIT_ABSENT_GRAPH_HASH`; add candidates carry bounded title/tags/manifestBaseRevision, reject exact `emerald` and any `emerald:*` tag (`InvalidArgument` field `/tags`), validate registered language (`UnsupportedLanguage`) and candidate language equality (`InvalidArgument` field `/language`); `ApproveStagedDeletionInput` adds `expectedCandidateGraphHash` with closed-input validation (missing `MissingField`, present non-sentinel `InvalidArgument` field `/expectedCandidateGraphHash` before lock/engine, stale/conflict `ConflictError`); legacy targets unchanged.
8. **Deletion atomicity and lost replies:** GS requires unique manifest path/documentId and same-entry binding; commits only via one atomic engine `POST /batch` (`updateDocument` + `deleteDocument`) gated by read-only `GET /engine/status` `capabilities.batchDeleteDocument === true`; unsupported engines fail closed `OperationUnsupported` zero mutation/no fallback; lost replies reconcile exact applied/nothing/ambiguous states with `StagedDeletionReceipt {deleted:true}`; editor-ui exposes typed `deletionReceipt` in `ReviewActionResult` and bulk committed entries and re-reads manifest/document on lost transport reply.
9. **Fence/provenance/self-approval:** staged review carries only opaque `fence?: AgentFenceReviewBinding` (no `fenceScope`/effective scope rules/paths/anchors/policy body on bus/PendingReview); editor-ui is sole fence revalidation owner and re-derives effective scope from trusted current policy; GS/bridge approval routes remain human-only and reject fence fields; first-increment Git fenced agents default-deny all Git tools; host-stamped closed `ReviewStageDelivery` metadata (`producerModule`, `principalId`, `transport`, `principalKind`, `roles`, `sessionId?`, `origin`, `verified:true`; never `InvocationHandle` across modules) is verified by editor-ui; required self-approval inputs (`candidateKind`, `actingAgentPrincipalId`, `actingAgentKind`, `delivery`) fail closed; approve and per-item approve-all apply narrow human self-approval only to own trusted human-origin Git import; non-Git producers (`refactor-cascade`, `ai-tooling`) aligned to flat shared request/reply shapes.
10. **Import/EOL/idempotency/logging:** complete non-truncated enumeration before delete (`truncated` -> `OversizeInput` zero staging); GM consumes code-graph public D-31 helpers; canonical-normalized LF comparison with EOL diagnostic only/no eol-only modified class, final-newline/content modified, identical candidate graph `unchanged`/`NoChanges`, idempotent repeated preview/approve; deterministic per-item requestId + dedupe collision rule; logging ownership gate -> owning module, handler refusals -> owning module, editor-ui stageReply refusal once no producer duplicate; `GitChangedEvent` mutation-only with `changedCount`/`headCommit`/correlation ids; GS out-of-module refusal `NotAuthorized` vs `Unauthenticated`; deletion logs ids only.
11. **Oracle/L1/canonical corrections:** OH review transport types use shared exact flat shapes; six canonical gated tools; ATK-E2E-01..15 battery matrix; CSPRNG token fixtures never IdPort/preview kind; deterministic Git per-item requestId (not IdPort); profile fixtures `excludePaths`/`commitAuthor`/`profileVersion` + `GitProfileRootResolver`; `approveStagedDeletion` counters; canonical review item kinds; PWS-17 L1/E2E rows exist with spec/fixture/verify wiring pending + park honesty; L1 topology/waves/delegation map/D-14/D-31/FR/Playwright/oracle register updated; canonical designStatus/allowedModules sort/bulk atomicity qualified; shared `ReviewPolicy` aligned to canonical/L3; oracle/Playwright park rules recorded.

## 2. Delta re-review findings and dispositions

| Delta finding | Severity | Disposition / fix |
|---|---|---|
| D31-DR-01 / D31-DELTA-R01 / R-01 trusted delivery provenance carrier missing; InvocationHandle cross-module risk | High | Fixed: shared closed `ReviewStageDelivery` host-stamped metadata (no `InvocationHandle`), validated/verified by editor-ui, required self-approval inputs fail closed; all producers/fixtures aligned |
| D31-DR-02 / D31-DELTA-R02 / R-02 `fenceScope` effective scope on bus and non-Git producer shape mismatch | High | Fixed: removed `fenceScope`/scope snapshot from bus/PendingReview/types; opaque `fence` binding only; editor-ui re-derives scope from trusted policy; refactor-cascade/ai-tooling flat request/reply shapes aligned |
| D31-DR-02 / cross-doc DR-01 import_apply result wrapper conflict | High | Fixed: flat shared `GitImportStageResult` is sole result; `GitImportApplyResult`/wrapper removed across shared/GM/OH/editor/mcp |
| D31-DR-03 language mismatch refusal conflict | High | Fixed: unregistered -> `UnsupportedLanguage`; candidate language mismatch -> `InvalidArgument` field `/language`; aligned all components/tests |
| D31-DR-04 / D31-DELTA-R04 partial export writing/reporting + external race exception | Medium | Fixed: bounded `emerald.git.changed` + `changedCount`, bounded `writtenCount` log, no success receipt, client refresh; narrow EX-GIT-01 accepted exception recorded in L1 oracle register |
| D31-DR-05 same-requestId differing-body rule | Medium | Fixed: dedupe key `(tool, correlationId, requestId, canonicalPayloadHash)`; differing canonical payload -> `InvalidArgument` zero staging/no duplicate; tests aligned |
| D31-DR-06 / R-03 / R-06 canonical sentinel/tag fields + expectedCandidateGraphHash refusal | Medium | Fixed: canonical sentinel/authority-tag fields and mirrors; exact `emerald` + `emerald:*` rejection; `expectedCandidateGraphHash` missing `MissingField`, non-sentinel `InvalidArgument` before lock/engine, stale/conflict `ConflictError`; tests aligned |
| Review/store delta R-04 `ApproveStagedBatchInput` union drift in GS | Medium | Fixed: GS mirrors shared discriminated union exactly; editor-ui dispatch pins exact shape; title/tags forbidden on modify ops |
| Review/store delta R-05 atomic batch-delete wire schema/probe | Medium | Fixed: canonical `gnosisWire.graphWrites.batchOperationSchema` and `batchAtomicDeleteSupport` probe via `GET /engine/status`; GS/OH tests align |
| Attack delta R-05 profile root overlap validation | Medium | Fixed: shared `GitProfileRootResolver.resolveSnapshot` atomic all-root resolution rejects duplicate/overlap `GitProfileNotFound` before publication/handles; GM/OH test fixtures align |
| Cross-doc DR-03 shared `ReviewPolicy` interface canonical drift | Medium | Fixed: shared interface aligned to L3/canonical nested queuePane/bulkScope shape |
| Cross-doc DR-04 oracle Git per-item requestId assigned to IdPort | Low | Fixed: OH docs/fixtures state deterministic derived requestId, never IdPort |
| Attack delta R-06 PWS-16/PWS-17 live spec wiring pending | Low | Tracked: PWS-17 row/E2E rows exist, spec/fixture/verify wiring pending + FR-FOUNDATION-03 narrow park/partial honesty; never app-green |
| Remaining stale/pending wording/status/report accuracy | Low | Fixed: FR/ADR/module-map/D-31 delta note updated; review gate count corrected |

## 3. Final delta confirmation

Four independent read-only delta confirmations returned **PASS**:
- Runtime-security reviewer: PASS (no remaining Blocker/High/Medium; canonical delivery reserved keys and all GM-RV residuals verified).
- Review/persistence/sync reviewer: PASS (no remaining Blocker/High/Medium).
- Cross-document/harness reviewer: PASS (no remaining Blocker/High/Medium; one Low oracle wording fixed).
- Attack-surface reviewer: PASS (no remaining Blocker/High/Medium; resolveSnapshot signature residual fixed).

## 4. Gate results after delta fix pass

- `docs-generate --check`: 7 canonical views, 88 documents current.
- `docs-lint --freeze`: 0 errors, 0 warnings.
- `git diff --check`: clean.
- No production code changed during the D-31 design/review pass.

**REVIEW + FIX PASS CLOSED (design docs/canonical only; no production code changed).**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
