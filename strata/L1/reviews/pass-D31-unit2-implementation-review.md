# Unit D-31-2 implementation review — `emerald-git` module foundation, profiles, GitPort, sync, and review staging

- **Unit scope:** new `src/modules/emerald-git/**` (manifest/UI, profile catalog/root resolver, locks, path jail, admission, process runner, GitPort adapter, preview store, tool validation, export/import sync, review-stage client, pane/client, main handlers), `tests/harness/git-fakes.ts`, `tests/unit/git-management/*.test.ts`, editor-ui `ReviewStore` Git idempotency + delivery forwarding, and canonical subsystem `git-management` admission.
- **Independent adversarial review:** one read-only pass produced 9 High, 8 Medium, and 9 Low findings plus missing-test gaps. A second independent read-only delta pass verifies the fix set.
- **Gate results after fixes:** `tsc --noEmit` clean; `vitest run` 36 files / 347+ tests passed; `docs-generate --check` 7 views / 89 documents current; `docs-lint --freeze` 0 errors, 0 warnings.

## Findings and dispositions

| Finding | Severity | Disposition |
|---|---|---|
| H1 commitAuthor not applied to child Git identity | High | Fixed; resolved profile `commitAuthor` is passed as internal `-c user.name=... -c user.email=...` on commit spawns and never logged/returned/evented; commit filesCommitted parsed from output; test asserts identity argv and 3 per-spawn admission scans |
| H2 path jail path-based lstat/realpath race + unbounded fd read | High | Fixed; `PathJail` now holds no-follow root/parent dirfd handles and traverses via `/proc/self/fd/<fd>/...` with `O_NOFOLLOW`/`O_DIRECTORY`, verifies fd realpath containment, publishes via the pinned parent fd, and reads target fds with a strict `MAX_SOURCE_FILE_BYTES` byte loop; intermediate symlink directory tests added |
| H3 predictable shared `/tmp` sandbox + relative executable `PATH=.` | High | Fixed; sandbox created with unique `mkdtempSync`, private dirs, `O_CREAT|O_EXCL` config/attributes files; non-absolute executable refused `ProviderUnavailable` before spawn; `PATH` uses resolved executable directory only |
| H4 admission not re-scanned immediately before every spawn | High | Fixed; admission scan moved into `runGit` immediately before each spawn under the profile lock; direct fs adapter ops scan under lock; commit test verifies scan-before-each-spawn (3 spawns = 3 scans) |
| H5 nested symlink attributes, merge drivers, Git booleans, unbounded walk | High | Fixed; nested symlinked/non-regular `.gitattributes`/`.gitmodules` refused, `merge.*` configuration refused, Git boolean parsing for `core.bare`/`core.fsmonitor`, bounded worktree admission walk depth/node caps; tests added |
| H6 adapter post-write verify corrupted export partial accounting | High | Fixed; adapter `writeFile` verifies post-write digest and marks post-write refusals with internal `__written`; `applyExport` accounts that path before partial-failure handling for all post-first-write failures (missing content, write/read failure, digest mismatch, exception), attaching `writtenCount` and emitting bounded `export-apply` changed event; tests added |
| H7 import plan item bound missing + payload checked only after staging started | High | Fixed; `buildImportPlan` enforces total item bound `MAX_GIT_SYNC_FILES` before preview/token; apply pre-builds/validates/canonical-JSON/size-checks every stage payload before any `stageRequest`; post-staging GM failures attach `stagedCount`; tests added |
| H8 lock seam fallback unlocked / reentrant cross-profile or upgrade bypass | High | Fixed; shared reentrant lease helpers (`runWithProfileLease`/`acquireProfileLease`) now used by main checkout, GitPort operations, and export/import apply, so acquire-only conforming managers work without self-conflict and shared→exclusive upgrades fail closed; `ProfileLockManagerImpl.runWithLease` fixed; cross-profile/upgrade and acquire-only tests added |
| H9 editor staging retry not idempotent + attach dropped delivery | High | Fixed; editor `ReviewStore` records `(tool, correlationId, requestId, canonical payload hash)` for Git staging, returns prior review on identical retry and refuses differing payload `InvalidArgument` zero staging; `ReviewBusEndpoint.attach` forwards host-stamped delivery; tests added |
| M1 export managed-scope duplicate extension logic | Medium | Fixed; export planner consumes single `isPathInManagedScope` helper |
| M2 temp file leak on absent-guard EEXIST | Medium | Fixed; guarded writer always unlinks unpublished temp in finally; race test asserts cleanup |
| M3 preview issuer/clock validation weak | Medium | Fixed; preview put requires non-empty bounded issuer and valid ISO timestamps/expiry ordering; consume requires valid ISO clock and non-empty issuer; apply validates clock before consume; tests added |
| M4 NoChanges event drops operation; fence policy id/digest missing; success logs missing | Medium | Fixed; NoChanges logs `${op}.applied`; fence refusal detail carries bounded opaque policyId/policyDigest; success paths emit bounded info records with counts only |
| M5 adapter path/closed-field/dirty-check gaps | Medium | Fixed; diff paths are managed-scope validated inside adapter, port closed fields validate correlation/request/actor IDs, checkout uses adapter unfiltered dirty check when available |
| M6 pane invents canonical node IDs + log not rendered | Medium | Fixed; pane emits only canonical layout node IDs (no staged/untracked list, plan rows, diff-file, review-stage item containers); bounded log metadata rendered in canonical status-line; export/import plan metadata kept in canonical plan props |
| M7 stage client concurrency/timer/fallback/publish-failure issues | Medium | Fixed; duplicate in-flight key rejected, timeout closure captures entry, correlation fallback requires unique match, publish failure returns immediate GM `InternalError` |
| M8 importApplyCtx overwrote actor with empty string | Medium | Fixed; actor derives through principal fallback consistently |
| L1 invented `STAGE_REPLY_TIMEOUT_MS` limit | Low | Fixed; only injected `timeoutMs` seam (default 10000) used |
| L3 diff header skip dropped `--- `/`+++ ` hunk content | Low | Fixed; header lines skipped only before first hunk |
| L4 requestId/limit override consistency | Low | Fixed; requestId forwarded on store calls where accepted; source-line/pending-age limits use limit override helper |
| L5 export changed event unvalidated | Low | Fixed; `emitChanged` validates through shared `validateGitChangedEvent` |
| L6 profile snapshot size / ancestor symlink | Low | Fixed snapshot byte cap; ancestor symlink tightening remains tracked residual with recheck trigger (root resolver still checks root and immediate parent no-follow) |
| L7 public barrel exposed handle factories/path accessors | Low | Fixed; module barrel exports limited profile API without handle factories/root-path accessors |
| L8 timeout 0 disables timer / killed child waits grace | Low | Fixed; non-positive timeout falls back to canonical limit; close after kill settles with pending killed outcome |
| L9 schema/handler commitRef grammar split | Low | Fixed; schema commitRef grammar aligned to 7–64 hex |
| L2 trailing deletion highlight mapping | Low | Tracked residual (highlight ranges are non-authoritative UI hints; no source text); owner git-management; recheck if UI highlight parity tests require deletion span semantics |

## Delta review (Medium closure)

The independent delta pass reported no remaining Blocker/High findings and eight Medium items; all eight were addressed:

| Delta finding | Disposition |
|---|---|
| M1 lock fallback broken for acquire-only `ProfileLockManager` | Fixed with shared reentrant lease helper; tests cover acquire-only manager and nested cross-profile/upgrade paths |
| M2 missing fixed commit identity when `commitAuthor` omitted | Fixed with fixed internal identity `Emerald Git <emerald-git@localhost>`; test covers no-author profile |
| M3 `GitPort.writeFile` post-write digest verification removed | Fixed: adapter restores post-write re-read digest verification while marking post-write refusals internally so export accounting counts the written path |
| M4 import conflict set unbounded / preview result unvalidated | Fixed: conflicts bounded by `MAX_GIT_SYNC_FILES`; export/import preview results validated through shared validators |
| M5 admission rejected benign `[merge]` settings and used non-canonical scan cap | Fixed: top-level `[merge]` benign options allowed, driver sections refused; scan cap uses canonical `MAX_GIT_FILES` |
| M6 editor dedupe unbounded / stale retry deleted tombstone | Fixed: centralized record deletion cleans deliveries/dedupe, dedupe cleaned on expiry/prune, stale retry stages fresh review while retaining tombstone; tests added |
| M7 `PathJail.resolveForRead`/`resolveParentForWrite` returned dangling `/proc/self/fd` paths | Fixed: these return stable root-relative validated paths after containment checks; production uses dirfd operations directly |
| M8 checkout dirty check undeclared capability / filtered fallback | Fixed contractually: required `hasDirtyWorktree` capability added to shared `GitPort`/design contract, implemented by real adapter and test fake; main fails closed if absent instead of using managed-filtered status |

**Residual / cross-component notes:** live Electron `PWS-17` pane/UI-MCP parity and long-running live Git/Electron batteries remain parked under `FR-FOUNDATION-03`; real-git temp-root smoke was exercised locally for status/stage/commit/log/branches/list and works with operator identity + admission-safe hooks. Live event-bus/editor-ui approval dispatch and gnosis-store `approveStagedDeletion` route remain the planned next implementation unit.

**REVIEW + FIX PASS for Unit D-31-2 (no production code outside declared unit scope plus editor-ui staging idempotency/delivery forwarding required by the frozen D-31 contract).**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->

## Final delta closure (scan bounds + checkout capability)

- Admission and `PathJail.listFiles` no longer use raw `MAX_GIT_FILES` as a total worktree node cap: admission prunes unmanaged directories using profile managed-scope helpers and `listFiles` applies managed-scope file/dir filters while preserving bounded `truncated:true` enumeration semantics for managed files.
- `hasDirtyWorktree` is now part of the declared `GitPort` contract; checkout fails closed `OperationUnsupported` if a port cannot provide unfiltered dirty status.
