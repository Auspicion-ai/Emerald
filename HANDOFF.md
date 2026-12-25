# Emerald Session Handoff — 2026-12-25

## Repository state
- Branch: current working branch, clean before this handoff commit.
- Latest implementation commits:
  - `19360a8` — D-31 Unit 3: gnosis-store approval routes and editor-ui Git approval dispatch.
  - `f8be7a2` — D-31 Unit 2: `emerald-git` module, GitPort hardening, sync, and review staging.
  - `7a556be` — D-31 Unit 1: shared Git contracts, worktree helpers, MCP canonical sync.
  - `fbb3cb4` — D-31 design wave finalization with adversarial fixes.

## Completed in D-31 Git management
### Design corpus
- D-31 design is frozen under `strata/L2/{shared-contracts,code-graph,mcp-contract,editor-ui,gnosis-store,git-management,oracle-harness}`.
- Review dispositions:
  - `strata/L1/reviews/pass-D31-review.md`
  - `strata/L1/reviews/pass-D31-unit1-implementation-review.md`
  - `strata/L1/reviews/pass-D31-unit2-implementation-review.md`
  - `strata/L1/reviews/pass-D31-unit3-implementation-review.md`

### Unit 1 (`7a556be`)
- Shared Git/review contracts and validators in `src/shared/emerald/{git,review,ports,agent-fence}.ts`.
- Opaque fence binding (no bus scope rules), `ReviewStageDelivery`, Git candidates, guarded deletion input/receipt, canonical sentinels/tag rules/reserved keys.
- Code-graph public worktree helpers (`src/code-graph/{worktree,language,worktree-sync,import-fs}.ts`).
- MCP fifth module/group `emerald-git`, 12 Git tools, canonical metadata sync, active-fence Git default-deny.

### Unit 2 (`f8be7a2`)
- Full `src/modules/emerald-git/**` module:
  - manifest + pane/client authoring, canonical node IDs, bounded pane state;
  - operator profile snapshot loader/root resolver with atomic overlap rejection and profileVersion;
  - reentrant profile locks (`runWithProfileLease`/`acquireProfileLease`);
  - dirfd/no-follow path jail, guarded atomic writes, managed-scope pruning;
  - repository admission scanner (config/attributes/hooks/remotes/submodules/filters/alternates/promisor);
  - hardened child-process runner (`shell:false`, sanitized env/config, private sandbox, timeout/caps/process-group kill, absolute executable);
  - `GitChildProcessAdapter` with per-spawn admission re-scan, commit identity from `commitAuthor` with fallback `Emerald Git <emerald-git@localhost>`, post-write digest verification, required `hasDirtyWorktree` capability;
  - CSPRNG single-use preview store;
  - export/import planners with drift revalidation, partial-export accounting, `MAX_GIT_SYNC_FILES`/conflict bounds, shared preview result validation;
  - review staging client with deterministic request IDs, retries, dedupe key support, no self-asserted delivery;
  - tool validators, handler fence/logging ownership, narrowed `emerald.git.changed` events.
- Editor-ui `ReviewStore` Git staging idempotency keyed by `(tool, correlationId, requestId, canonicalPayloadHash)` and `ReviewBusEndpoint.attach` delivery forwarding.
- Harness fakes `tests/harness/git-fakes.ts`; tests `tests/unit/git-management/**`.

### Unit 3 (`19360a8`)
- Gnosis-store:
  - `/emerald-store/approve-staged-deletion` route/client/engine support;
  - no-auth read-only `GET /engine/status` `capabilities.batchDeleteDocument` probe;
  - atomic manifest update + document delete batch and lost-reply reconciliation;
  - `approveStagedBatch` pinned `git-import-modify` branch preserving committed title/tags;
  - `approveNewSourceDocument` exact reserved-tag rule and language checks.
- Editor-ui review actions:
  - Git modify/add/delete dispatch to canonical store approval operations;
  - manifest unique path/documentId pre-dispatch checks;
  - human-origin Git self-approval through stored verified `ReviewStageDelivery`;
  - typed `deletionReceipt` single/bulk results and partial bulk committed entry reporting;
  - deletion lost-reply reconciliation on `EngineUnavailable`/`EngineError`.
- Tests: `tests/unit/gnosis-store/d31-review.test.ts`, `tests/unit/editor-ui/d31-git-review.test.ts`.

## Current verification gates
Run from repository root:
```sh
npx tsc --noEmit --pretty false
npx vitest run --reporter=dot
node strata/tools/docs-generate.mjs --check
node strata/tools/docs-lint.mjs --freeze
git diff --check
```
Last verified results:
- TypeScript: clean.
- Tests: **38 files / 356 tests passed**.
- Docs: **7 canonical views / 91 documents current**; lint **0 errors / 0 warnings**.

## Next implementation work
1. **Unit D-31-4 / oracle-harness integration:**
   - Add D-31 fixtures/assertions/batteries for `ATK-E2E-14`/`ATK-E2E-15`, `GM-IT-*`, `EU-*`, `GS-*` Git review paths; optional real-git temp-root legs with narrow park when host git unavailable; `PWS-17` live Electron pane/UI-MCP parity remains parked/partial under `FR-FOUNDATION-03`.
   - Expand tests for GS/editor D-31 matrix: duplicate/ambiguous manifest, graph-hash/revision/tag-binding failures, mixed projectIds, candidate/target mismatches, auth/route matrix, lost-reply states, bulk partial entries with deletion receipts, log/redaction ownership.
2. **Tracked residual Medium findings from Unit 3 review (`pass-D31-unit3-implementation-review.md`):**
   - F6: converge client/bridge Git-modify `ApproveStagedBatchInput` validation on shared `validateApproveStagedBatchInput` and align shared-vs-GS refusal naming (coordinator/ruling needed for discrepancies).
   - F8: distinguish authenticated-but-unauthorized route/module-operation denials (`NotAuthorized`) from missing/invalid capability (`Unauthenticated`) across approval routes; update auth/bridge tests.
   - F9: thread structured host refusal logging into bridge deletion/approval refusals with bounded subject ids only.
   - F10: add broader negative/matrix tests and remove/cover unused fake-engine flags.
3. **Tracked residual Low/Medium from Unit 2 review:**
   - L2 highlight range mapping for trailing deletions (UI-hint only).
   - Cross-component live legs for real event bus/editor-ui/GS deletion and real Git integration remain owned by oracle-harness/next units.
4. **Existing foundation gaps:** `FR-FOUNDATION-02` (durable module family write) and `FR-FOUNDATION-03` (live battery seam) remain open; they affect live recovery/PWS-16/17 evidence, not the completed D-31 units.

## Important implementation notes
- Gnosis remains sole code authority; Git worktrees are derived/import/export views only.
- All Git handler/port/staging/approval paths must remain fail-closed, canonical refusal names only, single redacted log record at the owning boundary.
- Any design contract delta requires updating `strata/L2/git-management`/related frozen docs plus `docs-generate`/`docs-lint`; keep canonical single-source data in `strata/canonical/`.
- Real-git smoke tests in temp repos must remove/non-execute default `git init` `.sample` hooks before admission (executable hooks are deliberately refused).
- Do not bypass the adversarial review step for new implementation units; commit review dispositions alongside the unit.
