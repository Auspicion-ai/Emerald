# FR-EMERALD-03 — Git management pane (`git-management` / `emerald-git`)

- **Requester / ruling:** user/architect (2026-12-24, recorded as D-31).
- **Owner:** Emerald cross-component feature; coordinator owns L1/canonical/tools integration; one independent per-component design subagent owns each affected L2/L3 directory.
- **Status:** DESIGN WAVE COMPLETE / FROZEN FOR IMPLEMENTATION (2026-12-24) — canonical contracts and per-component L2/L3 design docs applied; four independent adversarial reviews completed, fixes applied, and four final delta confirmations passed; no production code changed.

## 1. Rulings and scope

1. **New module:** add a fifth runtime subdivision `git-management` (prefix `GM`) and foundation module `emerald-git`, owning `src/modules/emerald-git/**`, pane `pane-emerald-git`, Git UI actions, Git tools, operator Git profile catalog consumption, and constrained `GitPort` adapter/child-process wrapper. This amends D-14's four-module roster.
2. **Repository authority:** Git operates only on operator-approved export worktrees/repositories identified by opaque profile IDs. Gnosis remains the sole source of code authority; Git history/worktree/index state is a derived, non-authoritative view. No arbitrary host path is accepted from tool args or renderer state.
3. **Explicit two-way sync:** Gnosis → worktree export writes deterministic compiled exports only after preview/revalidation; worktree → Gnosis import parses/validates candidate graphs, detects conflicts, and stages reviewed changes through the existing D-23 event bus to the `editor-ui` review owner. Git management never directly mutates Gnosis authority.
4. **Reviewed deletion included:** first increment supports add, modify, and delete sync. Deletions require a new D-24-approved committed-source deletion operation owned by `gnosis-store` and invoked solely by `editor-ui`; no reuse of orphan-compensation `deleteSourceDocument` for committed sources.
5. **Homogeneous review items:** one import operation stages homogeneous review items: all existing-file modifications in one staged batch item (existing `approveStagedBatch` path extended to Git import candidates), each new file as its own `approveNewSourceDocument` item, and each deletion as its own reviewed deletion item using the new approved deletion path. A Git sync across mixed change kinds is not one global atomic batch; each review item is atomic and stale/conflict leaves prior authority intact.
6. **Always staged for Git sync, human self-approval allowed:** emerald.git.import_apply always stages for human approval regardless of the general `reviewRequired` setting. Canonical policy gains an explicit human-origin staging allowance for this tool; a human window admin may approve their own staged Git import, while agent/LLM/MCP self-approval remains denied and D-20 review-action authority remains human-window-admin only.
7. **Local-first parity:** local Git operations only; no fetch, pull, push, clone, remote, submodule, SSH/HTTPS, credential helper, or network access in the first increment. All Git tools (`status`, `diff`, `log`, `branches`, `stage`, `unstage`, `commit`, `checkout`, preview/apply export/import) share full UI/MCP parity through the canonical gate/handlers; mutating tools require operator Git profile and role/group grants; emerald.git.import_apply is review-gated as above.
8. **Agent fences first increment:** an active agent work fence (D-30) default-denies all `emerald.git.*` tools before any Git/Store/CodeGraph call; Git-specific fence scope is a future extension. Human window/operator UI is unfenced as in D-30.

## 2. Tool surface (canonical)

All Git tools use new group `emerald-git`, `minAiTier:null`, and full UI/MCP parity:

| Tool | Mutates | Review-gated | Purpose |
|---|---|---|---|
| emerald.git.status | no | no | Bounded local worktree/index status by profileId |
| emerald.git.diff | no | no | Bounded local diff (worktree/staged/commit), no host paths |
| emerald.git.log | no | no | Bounded local commit log |
| emerald.git.branches | no | no | Local branch list/current/detached |
| emerald.git.stage | yes | no | Stage explicit validated local paths |
| emerald.git.unstage | yes | no | Unstage explicit validated local paths |
| emerald.git.commit | yes | no | Local commit with operator profile identity, bounded message; hooks/filters disabled |
| emerald.git.checkout | yes | no | Switch/create local branch or checkout commit; refuses dirty/conflicted worktree |
| emerald.git.export_preview | no | no | Preview Gnosis compiled exports → worktree plan + single-use token |
| emerald.git.export_apply | yes | no | Revalidate and write worktree only; no Gnosis write |
| emerald.git.import_preview | no | no | Parse worktree changes via CodeGraphPort; report add/modify/delete/conflicts + token |
| emerald.git.import_apply | yes | yes (always staged) | Revalidate and stage homogeneous review items via D-23; return review-stage results; zero Gnosis/Git mutation |

No direct worktree file-write tool or raw child-process tool is exposed. Deletion entries are represented in preview and staged as deletion review items.

## 3. Git profile, GitPort, and child-process hardening

- **Operator Git profiles:** operator-owned snapshot (`<userData>/emerald-git-profiles.json`, mode 0600, human-window-admin settings/IPC only; injected trusted `GitProfileCatalog` + `GitProfileRootResolver.resolveSnapshot`). Profile record: bounded `profileId`/label, `projectId`, `profileVersion`, opaque `worktreeRootRef`/optional `gitDirRef` (absolute root never returned/logged/rendered), `allowedPathPrefixes`/`allowedExtensions`/`excludePaths`, readOnly, optional `commitAuthor`, `approvedBy`/`approvedAt`; duplicate/overlapping roots rejected atomically `GitProfileNotFound`. No remote/credential fields.
- **GitPort:** canonical shared-contracts provider port implemented by `git-management`; operations are exactly status/diff/log/branches/stage/unstage/commit/checkout/listFiles/readFile/writeFile; sync preview/apply is git-management-internal orchestration over GitPort + read-only store/graph ports (no preview-sync port operation); all return `Outcome` and are bounded/no-throw. Writes require closed guard union absent|sha256, per-file atomic, post-write verified; trusted `GitProfileRootResolver` resolves opaque roots; `profileVersion` binds previews. `emerald-git` receives read-only `gnosis` service authorization (`getProject`, `listFiles`, `getFileDocument`, `getFencedFileDocument`, `getFileDocuments`, `readDocumentNode`, `subscribeChanges`) and no mutating or approval store operations.
- **Hardening:** spawn `git` with fixed executable and argv allowlist (`shell:false`, no caller-controlled options); reject option/path/ref injection with `--end-of-options`/validated grammars; sanitized environment (`GIT_CONFIG_GLOBAL`/`SYSTEM` off, terminal prompt/askpass/SSH disabled, protocol allowlist none); fixed config overrides (`core.hooksPath` empty jailed dir, `core.fsmonitor=false`, attributes/config protections, credential helper empty, commit gpgsign off, no verify); admission scans repo config/attributes/submodules for unsafe hooks/filters/fsmonitor/credential/remote settings and fails closed; no-follow/realpath path jail under profile root; `.git` paths refused; per-profile mutation lock; timeout + stdout/stderr byte caps + process-group kill; no raw stderr/argv/env/host paths/source/diff/commit body/credentials in logs/results/events.

## 4. Pane UX and sync flows

- **Pane:** `pane-emerald-git` (zone right, title Git, body `emerald-git-panel`) with authored nodes for profile, branch, dirty/status line, change/staged/untracked lists, bounded diff view, commit message/button, branch list/switch, export preview/plan/apply, import preview/plan/conflicts/apply/review-stage status, named empty/error states. Optional `git-diff` stage template bounded to a line viewport; all UI actions map 1:1 to Git tools through the same gate/handler.
- **Export plan/apply:** read Gnosis project/files/graphs (read-only) → compile exports via code-graph → preview result/record binds profileVersion/planHash/token → apply takes only previewToken, revalidates token/profile/fence/Gnosis revision+graphHash+compiled export hash and worktree expected hashes/absence → per-file atomic guarded writes (`absent|sha256`) under profile jail with post-write digest verification (`ExportMismatch` on drift); no global multi-file atomicity; partial failure emits bounded changed event/count and no success receipt; drift/conflict returns `ConflictError` with zero writes.
- **Import plan/apply:** read worktree files via GitPort (complete non-truncated enumeration before delete classification) and current Gnosis docs read-only; parse/validate via code-graph public D-31 helpers/CodeGraphPort with committed `previousGraph` for modifications (stable IDs), canonical-normalized EOL equivalence/final-newline semantics; preview binds profileVersion/planHash/worktree snapshot/Gnosis base revisions+graph hashes/candidate hashes/conflicts; apply takes only previewToken, revalidates and stages homogeneous review items via correlated `emerald.review.stageRequest`/`stageReply` (D-23, flat shapes, deterministic requestId idempotency, opaque fence binding only) with shared `ReviewTarget`s/sentinels/absence hash and trusted host-stamped delivery provenance/human-origin allowance. Zero Gnosis mutation before approval; stale/conflict at approval returns `ConflictError` and marks review stale with zero overwrite.
- **Deletion approval:** canonical `gnosis-store.approveStagedDeletion` project-locks, revalidates unique manifest path/documentId + manifest base revision + document revision/graphHash + path binding + `expectedCandidateGraphHash` absent sentinel, atomically removes manifest entry and deletes committed document via one atomic engine batch only (`OperationUnsupported` zero mutation if engine lacks batch delete), reconciles lost replies with `deleted:true` receipt, and is callable only by the human-window-admin `editor-ui` review action handler; editor-ui is sole staging/approval fence revalidation owner.

## 5. Security, canonical, and test-plan requirements (applied)

- **Applied canonical additions:** `GitPort` in providerPorts; module `emerald-git` in serviceAuthorization read-only operations; group `emerald-git`; 12 toolCatalog rows + emerald.git.import_apply in `reviewPolicy.gatedTools`; explicit human-origin staging allowance policy (trusted producer/window provenance; approve/approve-all per-item); pane `pane-emerald-git`/nodes/uiActions; `emerald.git.changed` event (mutation operations only); Git limits; canonical refusals `GitProfileNotFound` and `GitWorktreeDirty` (no other new refusals admitted); faults `git.process`/`git.profile`/`git.conflict`/`git.fs`; attack vectors AV-22, AV-23, AV-24 and batteries ATK-E2E-14/15; canonical sentinel constants (`absentGraphHash`, `pendingDocumentIdPrefix`/formula, authority-tag rule), `gitManagement.reservedArgKeys`/`agentFence.reservedArgKeys` mirrors, `gnosisWire` atomic batch-delete schema/probe. Adversarial fixes include exhaustive admission/optional locks, guarded per-file export/post-write verify/partial reporting, canonical EOL equivalence/no-op idempotence, atomic engine-batch-only deletion, trusted host-stamped `ReviewStageDelivery` provenance (no InvocationHandle cross-module), opaque fence binding only (editor-ui re-derives scope), stage requestId collision rules, profile root overlap validation.
- **Test requirements:** fake GitPort/process fixtures (no host git in core tests); optional real-git temp-root integration with narrow park `git-unavailable` when unavailable; exact golden graph/export comparisons; zero-mutation/authority-hash assertions; structured redacted refusal logs; UI/MCP parity; PWS-17 Git pane session exists in L1 and is parked/partial under FR-FOUNDATION-03 when live seam unavailable (spec/fixture implementation pending).

## 6. Per-component design briefs required (per AGENTS §2.4)

- `git-management` (new `GM`): six L2/L3 docs from scratch (interface, detailed-plan, integration-cases, L3 design/unit-tests/attack-surface) for module `emerald-git`, GitPort/adapter, profiles, pane, tools, export/import sync, deletion staging, fences, logs/tests.
- `shared-contracts`: GitPort/profile/request/result/sync candidate types, validators, review target/deletion extensions, limits/refusals/event references.
- `mcp-contract`: fifth module/group/tool admission, review-gated Git import, explicit human-origin staging allowance, reserved Git arg keys, gate/fence default-deny, parity/tests.
- `editor-ui`: Git module/review staging handling for homogeneous add/modify/delete items, explicit human-origin staging/self-approval rule, deletion approval dispatch, review pane metadata/no-secret rules, fence binding.
- `code-graph`: worktree file parse/validate/export composition, `previousGraph` stable IDs, path/symlink/limits semantics, fence projection for Git reads, no new CodeGraphPort operations unless ruled.
- `gnosis-store`: read-only `emerald-git` service authorization/operator policy digest, approved committed-source deletion operation, mixed sync constraints, docs route drift (`get-fenced-file`), fence behavior/no-mutation tests.
- `oracle-harness`: Git fixtures/fake GitPort/process, golden sync candidates, new vectors/batteries, PWS-17/park honesty, parity/redaction/release-gate coverage.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
