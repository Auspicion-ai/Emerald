# Git Management — L3 Design

- **Subdivision:** `git-management` · **Prefix:** `GM` · **Status:** DRAFT (D-31 planning wave).
- **Ruled decisions:** `Ruled decision D-02` (Gnosis sole code authority), `Ruled decision D-05`/`D-06` (declared ports; structural UI/MCP parity with D-20 exception), `Ruled decision D-14` amended by `Ruled decision D-31` (module `emerald-git`), `Ruled decision D-17`/`D-21`/`D-22` (host-capability service identity; trusted invocation context; fail-closed `Unauthenticated`), `Ruled decision D-18` (trusted context only, never business args), `Ruled decision D-19` (shared review contracts, Review Required), `Ruled decision D-20` (review actions human window admin (Emerald Operator authority) only; no agent/LLM/MCP self-approval), `Ruled decision D-23` (correlated event-bus staging, no review-store port), `Ruled decision D-24` (sole editor approval path via `editor-ui` to `gnosis-store` approval operations), `Ruled decision D-30` (agent work fences), `Ruled decision D-31` (operator-approved local worktrees, local-first GitPort hardening, two-way reviewed sync, homogeneous review items, reviewed deletion, always-staged import with explicit human-origin allowance, first-increment Git fence default-deny).
- **Scope and boundaries:** owns only `src/modules/emerald-git/**` (main + client halves), the `GitPort` implementation, operator Git profile catalog consumer, pane `pane-emerald-git`, 12 `emerald.git.*` handlers, in-memory Git preview store, per-profile locks, and D-23 review-stage bus client. Consumes `shared-contracts` (all shared Git/profile/review/fence/log types and validators), `CodeGraphPort` (`parseFile`, `validateGraph`, `compileExport` only), read-only `CodeStorePort` subset (canonical `serviceAuthorization.moduleOperations['emerald-git']`), `ToolCatalogPort`, foundation event bus/UI/settings APIs, and operator Git profiles. Never writes Gnosis directly, never calls any approval/mutating store operation, registers no approval committer, never imports sibling internals, never calls bridge/engine directly or holds credentials/capabilities, never mutates/widens fence policy, never exposes arbitrary paths/raw child-process/network operations.

## 1. Planned signatures

```ts
// Shared-contracts owns and re-exports (GM consumes verbatim; no divergent local public shapes):
// Outcome<T>, Refusal, CorrelationContext, ClockPort, IdPort, LogRecord, LogSink,
// ChangeOrigin, ReviewTarget, ReviewHighlightRange, ReviewHighlight, ReviewActingAgent,
// ReviewStageResult, ReviewStageRequest, ReviewStageReply, ReviewStageSuccessReply,
// ReviewStageRefusalReply, ReviewPolicy, AgentFenceContext, AgentFenceReviewBinding,
// GitProfileSummary, GitProfileRecord, GitProfileCatalog, GitPort and all Git operation
// request/result types, GitSyncConflict, GitExport/ImportPreview/Apply results,
// GitReviewCandidate kinds, GitImportStageResult, ApproveStagedDeletionInput/StagedDeletionReceipt,
// GitChangedEvent, GIT_RESERVED_ARG_KEYS.
// Tool business arg names: profileId, path, worktreePaths (stage/unstage path list; avoids
// canonical agentFence.reservedArgKeys `paths`), target, targetKind, commitRef, limit,
// message, createBranch, previewToken. No local port/result/review shape diverges.

export interface ResolvedGitProfile { // adapter-internal only; never serialized/logged/rendered
  readonly record: GitProfileRecord
  readonly root: GitRootHandle
  readonly gitDir?: GitDirHandle
}
// GM consumes shared GitProfileCatalog.list(ctx)/get(profileId, ctx) and resolves the opaque
// worktreeRootRef/gitDirRef through an injected operator root-handle provider; the absolute
// host root/gitDir never leaves the adapter call stack.

// GitPort canonical operations are shared-contracts types verbatim; GM implements GitPort:
// status/diff/log/branches/stage/unstage/commit/checkout/listFiles/readFile/writeFile.
// Each method returns Promise<Outcome<shared result>>, takes the shared request shape
// (including profileId), and resolves the profile through GitProfileCatalog internally.
// No preview-sync operation is added to GitPort.

// Review item candidates are shared-contracts GitReviewCandidate verbatim:
// - git-import-modify: { candidateKind:'git-import-modify', profileId, projectId,
//     files:[{ path, documentId, baseRevision, graphHash, candidateGraphHash, candidateGraph }] }
// - git-import-add: { candidateKind:'git-import-add', profileId, projectId, path, language,
//     title, tags, manifestBaseRevision, candidateGraphHash, candidateGraph }
// - git-import-delete: { candidateKind:'git-import-delete', profileId, projectId, path,
//     documentId, baseRevision, graphHash, candidateGraphHash, manifestBaseRevision }
// A staged request is shared ReviewStageRequest with candidateChange: GitReviewCandidate;
// no top-level kind/tool; no local GitImportReviewCandidate or candidateKind fields.

export interface ReviewStageClient {
  request(payload: ReviewStageRequest, ctx: CorrelationContext): Promise<Outcome<ReviewStageSuccessReply>>
  withdraw(): void
}
export interface EventBus { publish(event: string, payload: unknown): void; subscribe(event: string, handler: (payload: unknown) => void): () => void }

export interface PreviewRecordBase { tokenHash: string; principalId: string; profileId: string; projectId: string; fenceDigest: string; issuedAt: string; expiresAt: string; consumed: boolean }
export interface ExportPreviewRecord extends PreviewRecordBase { kind: 'export'; profileVersion: string; manifestRevision: number; items: GitExportPlanItem[]; conflicts: GitSyncConflict[] }
export interface ImportPreviewRecord extends PreviewRecordBase { kind: 'import'; profileVersion: string; manifestRevision: number; conflicts: GitSyncConflict[]; items: GitImportPlanItem[]; expectedPlanHash: string }
export type GitPreviewRecord = ExportPreviewRecord | ImportPreviewRecord
export interface GitPreviewStore {
  put(record: Omit<GitPreviewRecord, 'tokenHash'>, randomBytes: (n: number) => Uint8Array, now: string): Outcome<{ token: string; record: GitPreviewRecord }>
  consume(token: string, principalId: string, now: string, ctx: CorrelationContext): Outcome<GitPreviewRecord>
  clear(): void
}
export interface ProfileLockManager { acquire(profileId: string): Outcome<() => void> }

export interface RefusalLogger {
  emit(subsystem: 'git-management', event: string, operation: string, refusal: Refusal, extra?: { subject?: string; field?: string; requestId?: string; actor?: string; policyId?: string; policyDigest?: string }): void
}

export class EmeraldGitModule {
  constructor(deps: { port: GitPort; store: Pick<CodeStorePort, 'getProject'|'listFiles'|'getFileDocument'|'getFencedFileDocument'|'getFileDocuments'|'readDocumentNode'|'subscribeChanges'>; graph: CodeGraphPort; catalog: ToolCatalogPort; profiles: GitProfileCatalog; locks: ProfileLockManager; previews: GitPreviewStore; events: EventBus; clock: ClockPort; ids: IdPort; logger: RefusalLogger; randomBytes: (bytes: number) => Uint8Array })
  registerTools(ctx: MainHalfCtx): void // declares 12 tools + canonical metadata; subscribes stageReply; registers no approval committer
  status(args: unknown, ctx: ToolContext): Promise<Outcome<GitStatusResult>>
  diff(args: unknown, ctx: ToolContext): Promise<Outcome<GitDiffResult>>
  log(args: unknown, ctx: ToolContext): Promise<Outcome<GitLogResult>>
  branches(args: unknown, ctx: ToolContext): Promise<Outcome<GitBranchesResult>>
  stage(args: unknown, ctx: ToolContext): Promise<Outcome<GitStageResult>>
  unstage(args: unknown, ctx: ToolContext): Promise<Outcome<GitUnstageResult>>
  commit(args: unknown, ctx: ToolContext): Promise<Outcome<GitCommitResult>>
  checkout(args: unknown, ctx: ToolContext): Promise<Outcome<GitCheckoutResult>>
  exportPreview(args: unknown, ctx: ToolContext): Promise<Outcome<GitExportPreviewResult>>
  exportApply(args: unknown, ctx: ToolContext): Promise<Outcome<GitExportApplyResult>>
  importPreview(args: unknown, ctx: ToolContext): Promise<Outcome<GitImportPreviewResult>>
  importApply(args: unknown, ctx: ToolContext): Promise<Outcome<GitImportStageResult>>
}

export class GitChildProcessAdapter implements GitPort { constructor(deps: { executable: string; jail: PathJail; admission: AdmissionScanner; clock: ClockPort }) ... }
export function denyActiveFence(ctx: ToolContext, operation: string): Outcome<true> // active -> AgentFenceDenied; inactive -> ok
export function authorGitPane(state: GitPaneState, profiles: GitProfileSummary[]): ProvidentForest
export function authorGitDiffView(entries: readonly GitDiffFile[], viewport: { startLine: number; maxLines: number }): ProvidentForest
```

`ToolContext` (shared-contracts/mcp-contract-owned) supplies `principal`/`actor`/`authorship`/`roles`/`kind`/`transport`/`sessionId?`/`invocation`/`origin`/`review`/immutable `fence`/`correlationId`/`requestId?`/`tool`/`uiAction?`/`at`. Handlers accept `args: unknown` for closed business fields only; reserved transport/authority/review/fence/Git-hardening keys are `UnknownField`. `actingAgent: ReviewActingAgent` is derived by the trusted gate/context (`{principalId, transport, tool:'emerald.git.import_apply', correlationId}`); `ToolContext` never carries policy body/source/host path. `randomBytes` is the CSPRNG seam for preview tokens; `IdPort` mints per-item `requestId` only (never preview tokens). Shared-contracts owns exact `GitProfileSummary`/`GitProfileRecord`/`GitProfileCatalog`/`GitPort`/result/candidate/deletion-target types; GM declares no divergent shared review/fence/result types. `ResolvedGitProfile` is adapter-internal only (opaque operator root handle).

## 2. State and invariants

- **Profile catalog snapshot:** operator-owned immutable snapshot loaded by injected trusted `GitProfileCatalog`; GM holds no write path and no cache of profile root in tool/result/pane state; `ResolvedGitProfile` root/gitDir handles exist only inside the adapter call stack. Profile change/approval/readOnly change or malformed snapshot invalidates active previews at apply token/profile revalidation (`GitProfileNotFound`/`ConflictError`). `MAX_GIT_PROFILES`; no remote/credential fields.
- **Preview store:** in-memory `Map<tokenHash, GitPreviewRecord>` per activation; token is 32 CSPRNG bytes as 64 lowercase hex; record stores token hash only, issuer `principalId`, `profileId`, `projectId`, effective fence digest (`inactive` marker or active binding; active fence denied before lookup), kind, `issuedAt`, `expiresAt = issuedAt + MAX_GIT_PREVIEW_AGE_MS`, `consumed`, and bounded metadata/hashes/plan (no source bytes/export bytes/graph bodies). Bounded `MAX_ACTIVE_GIT_PREVIEWS` (evict expired first then oldest deterministic; full -> `RateLimited` subject `git-preview-store`); cleared on withdraw/exit; never persisted. Lookup sequence: shape 64-hex -> `InvalidArgument`; unknown/consumed -> `CascadePreviewRequired`; issuer mismatch -> `NotAuthorized` (record untouched, zero write); expired -> `ConflictError` remove record; fence digest mismatch -> `ConflictError` consume; profile mismatch -> `ConflictError`/`GitProfileNotFound` consume; any post-lookup failure consumes record (single-use); replay after consumption/refusal -> `CascadePreviewRequired`.
- **Per-profile lock:** `Map<profileId, token>` in-memory exclusive; mutating tools/apply acquire non-blocking (`ConflictError` subject `profileId` if held); always release in `finally`; timeout/process-kill path releases; no unbounded wait queue. Read-only tools do not acquire mutation lock; sync previews bind hashes and apply revalidates.
- **Process state:** one child process per `GitPort` operation; fixed executable/argv, `shell:false`, sanitized env, fixed config; timeout/caps kill process group; no child survives; no raw stdout/stderr retained after parse; parsed structured data only.
- **Pane state:** client-only `GitPaneState { profileId?, selectedPath?, status?, diff?, log?, branches?, exportPreview?, importPreview?, reviewStageResult?, busy?: boolean, emptyState?: 'no-profiles'|'no-managed-scope'|'clean-worktree'|'no-export-plan'|'no-import-changes', errorState?: string }`; non-authoritative, never persisted as draft, never contains host paths/source/export/token/stderr/argv/env.
- **Invariants:** every refusal precedes mutation/staging; every mutating operation and apply under profile lock revalidates admission/profile/readOnly/path jail/token/issuer/fence before any mutation; preview token single-use CSPRNG bound to issuer/profile/project/fence; export writes only deterministic compiled exports to worktree and never Gnosis; import parses with committed `previousGraph` for modifications and never mutates Gnosis/Git; import_apply always stages homogeneous items (`git-import-modify` batch, `git-import-add` single, `git-import-delete` single) over D-23 bus with shared closed payloads/no top-level kind/flat reply, returns shared `GitImportStageResult` (`items` of `GitImportStageItemResult`, `stagedCount`, `zeroAuthorityMutation:true`), calls no approval/commit/delete op, and never emits review events; human self-approval allowed only for human-origin staged Git import at `editor-ui`; no approval committer in GM; active agent fence denies all 12 tools before any profile/Git/Store/CodeGraph/bus/lock/preview lookup.

## 3. Validation order and refusals

Canonical order: gate/principal/group/tier (mcp-contract, before handler) -> handler active-fence default-deny -> closed args shape/types -> bounds -> path/encoding -> profile approval/readOnly -> admission/semantics -> lock/token/revalidation -> mutation/staging -> post-condition/event. Unexpected failures caught at public boundary -> `InternalError` redacted, no throw/unhandled rejection.

1. **Gate and fence:** `mcp-contract` checks principal/group/role/guest/AI tier/catalog metadata and resolves immutable `ctx.fence`/`ctx.review`/`ctx.origin`/`actingAgent`; reserved context/review/fence keys in args -> `UnknownField`. Handler first step: if `ctx.fence.active === true` (or malformed/unknown active context fails closed per shared validator) return `AgentFenceDenied` with zero profile/GitPort/store/CodeGraph/bus/lock/preview calls, one structured redacted log (no hidden source/path/policy body/token/stack). Unfenced/human (`inactive`) continues unchanged. No Git-specific fence scope.
2. **Args:** per-tool closed object; missing -> `MissingField`; extra/reserved -> `UnknownField`; wrong types/enum/grammar -> `InvalidArgument`/`ValueOutOfRange`; bytes > `MAX_TOOL_ARG_BYTES`; counts/path/message/limits -> `OversizeInput` naming canonical limit key; token shape 64 lowercase hex -> `InvalidArgument`.
3. **Paths:** `PathInvalid` for absolute/traversal/dot/empty/NUL/backslash/`> MAX_PATH_CHARS`/`.git` segment (case-insensitive); `PathOutsideProject` for profile `allowedPathPrefixes`/`allowedExtensions`/`excludePaths` violation, symlink/non-regular/realpath escape (`git.fs`). `path`/`worktreePaths` only on documented tools; refs validated grammar/no leading `-`; branch/commit grammar; `paths` is always `UnknownField` (canonical reserved key).
4. **Profile:** `GitProfileNotFound` for absent/unknown/unapproved/malformed snapshot (zero config/root/host path leak); `ReadOnlyProject` for mutating tool/apply on `readOnly:true` profile; no Git/store/bus/lock call after refusal.
5. **Admission/process:** unsafe repo config/attributes/hooks/filters/fsmonitor/credentials/remotes/submodules -> `OperationUnsupported` before spawn; unsupported/network/remote op -> `OperationUnsupported`; process timeout/nonzero/malformed -> `ProviderError`; spawn unavailable -> `ProviderUnavailable`; output/stderr cap -> `OversizeInput` naming `MAX_GIT_OUTPUT_BYTES`/`MAX_GIT_STDERR_BYTES`; all zero mutation.
6. **Read tools (`status`/`diff`/`log`/`branches`):** profile resolve; no lock; adapter admission/spawn/structured parse; managed-scope filtering; bounded results with truncation; `GitPort`/process refusal propagated canonical.
7. **Mutating tools (`stage`/`unstage`/`commit`/`checkout`):** profile resolve/readOnly; profile lock; checkout worktree status check (`GitWorktreeDirty` if any staged/unstaged/untracked/conflicted change); adapter admission/spawn; on success emit quiet `emerald.git.changed`; on any refusal zero mutation, lock released. Commit requires non-empty message ≤ `MAX_GIT_COMMIT_MESSAGE_CHARS`; operator profile identity only; no message in result/log/event.
8. **Preview (`export_preview`/`import_preview`):** active fence denied; profile resolve (readOnly allowed); `getProject`/`listFiles`/`getFileDocuments` read-only store ops; `CodeGraphPort.validateGraph`/`compileExport` (export) or `parseFile`+validate+compile (import); bounded `MAX_PROJECT_FILES` (`TooManyFiles`), `MAX_GIT_FILES`, `MAX_GIT_SYNC_FILES`, `MAX_SOURCE_FILE_BYTES`/`LINES`, `MAX_EXPORT_BYTES`, `MAX_GRAPH_PAYLOAD_BYTES`; `NoChanges` if no planned changes (and no import conflicts); conflicts classified; store refusal propagates (`Unauthenticated`, `ProjectNotFound`, `EngineUnavailable`, `EngineError`, `GraphInvalid`, `ExportFailed`, etc.); preview store capacity after plan (`RateLimited` subject `git-preview-store`); return bounded plan/preview with CSPRNG token; zero mutation; zero token/source/host path in logs.
9. **Apply (`export_apply`/`import_apply`):** token shape/lookup/issuer/expiry/fence/profile/readOnly/lock; consume token; re-run planner/revalidation and compare plan hashes/revisions/worktree expected state/conflict set; any drift/conflict/import conflicts -> `ConflictError` zero writes/staging/mutation; export writes atomic worktree `writeFile` plan and emits `emerald.git.changed`; import stages items over D-23 bus and returns shared `GitImportStageResult` with zero Gnosis/Git mutation and no approval/commit/delete calls. All post-lookup failures consume token; no retry.

## 4. Export and import flow contracts

- **Export preview plan:** read project manifest and file documents (allowed read-only store ops); validate/compile each graph via `CodeGraphPort` using committed revision; compute `exportSha256`/`lineCount`; list worktree files via `GitPort.listFiles` and read managed target files via `GitPort.readFile`; profile managed-scope filters managed paths; planned target with staged/unstaged/untracked/conflicted Git change -> `GitWorktreeDirty` (no overwrite of conflicting local work); shared `GitExportPlanItem` entries for managed Gnosis files (`create`/`overwrite`/`unchanged`, `expectedWorktreeSha256?`); no delete action; bounded `MAX_GIT_SYNC_FILES`; no source/export bytes in preview/result/log.
- **Export apply:** revalidates token/profile/fence/lock; re-reads Gnosis/recompiles/reinspects worktree; compares every `baseRevision`/`graphHash`/`exportSha256`/`expectedWorktreeSha256`/absence and profile policy; drift -> `ConflictError` zero writes; builds deterministic compiled export bytes; preflight all target expected hash/absence/jail; atomic temp+fsync+rename via `GitPort.writeFile`; shared `GitExportApplyResult` (`writtenPaths`/`unchangedPaths`/`gnosisAuthorityMutated:false`) + quiet event; zero Gnosis write; no partial targets on pre-rename failure.
- **Import preview:** worktree managed files via `GitPort`; current Gnosis manifest/docs read-only; classify add/modify/delete/unchanged and conflicts (`unsupported`/`binary`/`oversize`/`parse-failed`/`graph-invalid`/`path-conflict`); modifications parse with committed graph as `previousGraph` (stable IDs), validate/compile candidate; adds parse without previousGraph; deletes recorded with documentId/expectedRevision/expectedGraphHash/manifestBaseRevision; conflicts explicit; no changes and no conflicts -> `NoChanges`; token binds snapshot hashes/absence/manifest revision/per-file revisions+graphHashes/export hashes/candidate hashes/conflict set/fence digest/issuer; no source/graph in result/log.
- **Import apply staging:** revalidates token/profile/fence/readOnly/lock; consumes token; re-reads/reclassifies/reparses; drift or conflicts -> `ConflictError` zero staging/mutation/Git; builds ordered homogeneous items: modify batch (`git-import-modify`, one item, files/targets all modified), add singles (shared `GitImportAddCandidate` with `path`/`language`/bounded `title`/`tags:[]`/`manifestBaseRevision`/`candidateGraphHash`/`candidateGraph` and one `ReviewTarget` `changeKind:'add'`/`priorState:'absent'` with matching hash/highlights but no target `manifestBaseRevision`), delete singles (shared `GitImportDeleteCandidate` with `path`/`documentId`/`baseRevision`/`graphHash`/`candidateGraphHash`/`manifestBaseRevision` and one `ReviewTarget` `changeKind:'delete'`/`priorState:'existing'` with matching values and required `manifestBaseRevision`, no candidate graph; `approveStagedDeletion` receives `expectedRevision=baseRevision`, `expectedGraphHash=graphHash`); total files/items ≤ `MAX_GIT_SYNC_FILES`, candidate payload ≤ `MAX_GRAPH_PAYLOAD_BYTES` before bus; each stage request closed shared `ReviewStageRequest` (no top-level `kind`/`tool`, `actingAgent.tool='emerald.git.import_apply'`, trusted `origin` incl. explicit `human`, `expiresAt=createdAt+MAX_PENDING_REVIEW_AGE_MS`, `correlationId`, unique per-item `requestId`, optional `fence` only when shared contract requires); await flat correlated reply, ignore unmatched/late/duplicate, malformed/missing -> `InternalError`; refusal propagates canonical (`OversizeInput` `MAX_PENDING_REVIEWS` etc.) and stops further staging; previously staged items remain pending non-authoritative (no Gnosis/Git mutation); success returns shared `GitImportStageResult`; GM emits no review events and never calls approval/commit/delete ops.
- **Approval ownership (not GM):** `editor-ui` human window admin review action handler is sole approver (D-20/D-24); dispatches `git-import-modify` -> extended `approveStagedBatch` (per-file baseRevision/expectedGraphHash), `git-import-add` -> `approveNewSourceDocument`, `git-import-delete` -> `gnosis-store.approveStagedDeletion` (project lock revalidates manifest base revision + document revision/graphHash + path binding; atomic manifest removal + document deletion + lost-reply reconciliation; no orphan `deleteSourceDocument` reuse); stale/conflict approval -> `ConflictError` zero overwrite, review stale tombstone; each review item atomic; mixed sync not one global batch; human self-approval allowed only for human-origin staged Git import (`explicitHumanStaging.allowSameHumanApproval`); agent/LLM/MCP self-approval denied; GM not invoked and registers no committer.

## 5. Logging contract

One structured record per refusal at GM boundary: `subsystem:'git-management'`, `operation` tool/leaf (`git.status`…`git.import_apply`; internal `git.admission`/`git.process` as needed), `event` e.g. `git.<op>.refused`/`.applied`/`.preview`/`.staged`, `level` canonical for refusal, `refusal` canonical name, `correlationId`, `requestId?`, `actor` principal id only (never token/cookie/capability), `at` from `ClockPort`, `subject` bounded (profileId/documentId/reviewId/token SHA-256 hash prefix/path hash/managed project-relative path only), `field` JSON pointer/line, `detail` bounded ≤ `MAX_LOG_DETAIL_CHARS` redacted. Success logs `info`/`debug` with counts/ids/hashes/head only. Never log: raw stderr/stdout/argv/env/config/diff/source/commit body, absolute/host paths/root/gitDir values, credentials/remote URLs, tokens/capabilities/cookies/secrets, candidate graphs/review comments/policy bodies/request bodies/stack traces; forbidden keys stripped; fence denials include actor + opaque policy id/digest + generic detail, no hidden data; bus refusal details validated/bounded/redacted; unmatched/late replies ignored; malformed/missing replies log `InternalError` bounded generic detail; GM emits no approval/review comment logs/events.

## 6. Happy and malformed behavior

- **Happy:** profile resolution; read tools return bounded structured status/diff/log/branches with no host paths/raw output; stage/unstage/commit/checkout run fixed hardened argv under profile lock, enforce readOnly/dirty rules, emit quiet `emerald.git.changed`; export preview/apply compiles deterministic exports, revalidates all hashes/revisions/expected worktree state, writes atomic worktree exports only, zero Gnosis write; import preview parses/validates/classifies add/modify/delete/conflicts with previousGraph for modifications, zero mutation; import apply always stages homogeneous items (modify batch, add singles, delete singles) over closed D-23 bus, returns shared `GitImportStageResult`, zero Gnosis/Git mutation, no approval/committer; human window admin approval through editor-ui/GS canonical ops incl. `approveStagedDeletion`; human self-approval allowed for human-origin Git import; UI/MCP parity on all 12 tools; active fence always denies; unfenced human UI works.
- **Malformed/invalid:** bad/missing/reserved args, wrong token shape, missing/unknown/unapproved/malformed profile, readOnly mutation, malformed/traversal/`.git`/symlink paths, unsafe repo admission, remote/network/credential requests, process timeout/output caps/nonzero/malformed output, dirty checkout/export target, stale/expired/used/cross-principal preview token, export/import drift/conflicts, unsupported/binary/oversize/parse-failed import entries, review queue full/payload oversize/editor refusal/partial staging, malformed/late/duplicate/unmatched stage replies, active fence denial, and store/auth refusals all return canonical refusal names with zero committed mutation, single redacted log record, lock/process/temp cleanup, no uncaught throw/unhandled rejection; preview token consumed per lifecycle; no partial export writes before rename; no import staging on conflict; no direct Gnosis/Git mutation from import staging; no approval/commit/delete call from GM.
- **Vectors:** `AV-22`, `AV-23`, `AV-24`, plus relevant `AV-01`, `AV-02`, `AV-03`, `AV-05`, `AV-06`, `AV-09`, `AV-10`, `AV-13`, `AV-16`, `AV-18`, `AV-19`, `AV-20`; batteries `ATK-E2E-14`, `ATK-E2E-15` plus relevant `ATK-E2E-01/02/03/04/05/06/08/10/11/12/13`.

## 7. Tests and seams

Fake `GitPort`/child-process runner (no host git in core tests), fake `CodeStorePort` (read-call counters/revisioned docs), fake `CodeGraphPort`, fake trusted `GitProfileCatalog` with opaque root refs/approval/readOnly/malformed/missing fixtures and `MAX_GIT_PROFILES`, fixed `ClockPort`/`IdPort` (`request`/`review` queues), CSPRNG `randomBytes` seam for preview tokens, fake foundation `EventBus` + fake `editor-ui` review-owner responder (closed request/response shapes, refusals incl. `OversizeInput` `MAX_PENDING_REVIEWS`, unmatched/late/duplicate/malformed/timeout replies, deterministic `reviewId`, human self-approval simulation), trusted `AgentFenceContext` fixtures (active/inactive, request-scoped narrowing/widening, policy digest, malformed policy), in-memory `LogSink`, filesystem/process fault injections for `git.*` faults, forest snapshots for `pane-emerald-git`/diff view, zero-call spies for GitPort/process/store read ops/approval-mutating ops/event bus/profile lock. Real-git temp-root integration optional with narrow explicit park when unavailable (owned `oracle-harness`); live Electron/PWS-17 parked/partial under `FR-FOUNDATION-03` when live seam unavailable.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
