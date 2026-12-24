# Editor UI — L3 Design

- **Subdivision:** `editor-ui` · **Status:** DRAFT. Ruled D-04, D-07, D-09, D-10, D-12, D-17, D-19, D-20, D-21, D-22, D-23, D-24 (2026-12-22), D-30 (FR-EMERALD-02 agent work fences, 2026-12-23); binding constraint D-18.

## 1. Planned signatures

```ts
export interface EditorLine { line: number; text: string; blockId: string | null; declarationIds: string[]; invocationIds: string[] }
export interface TokenSpan { start: number; end: number; className: TokenClass; text: string }
export interface EditorViewport { start: number; end: number; total: number; lines: Array<EditorLine & { tokens: TokenSpan[] }>; hasMore: boolean }
export interface EditorDraft { documentId: string; path: string; baseRevision: number; baseLines: string[]; operations: EditOperation[]; cursor: { line: number; column: number }; state: 'clean' | 'dirty' | 'saving' | 'conflicted'; dirty: boolean }
export interface SaveReceipt { documentId: string; revision: number; path: string; contentHash: string; graphHash: string; exportSha256: string; verification: 'matched' | 'mismatch'; lineCount: number; committedAt: string; correlationId: string }

export interface FencedVisibleRange { startLine: number; endLine: number; columnStart?: number; columnEnd?: number }
export interface DeclarationSignatureSpan { declarationNodeId?: string; symbolId?: string; name?: string; line: number; columnStart: number; columnEnd: number }
export interface FencedSourceProjection {
  kind: 'fenced-projection'
  fenced: true
  documentId: string
  path: string
  revision: number
  mode: 'line-ranges' | 'declaration-signature' | 'whole'
  visibleRanges: FencedVisibleRange[]
  lines: EditorLine[]
  tokens: TokenSpan[]
  signatureSpans?: DeclarationSignatureSpan[]
  hasMore: boolean
  fenceDigest: string
  exportSha256?: string                 // only when whole-file read granted
  totalLines?: number                   // only when whole-file read granted
}
export interface FencedFileGraphProjection {
  kind: 'fenced-graph-projection'
  fenced: true
  documentId: string
  path: string
  revision: number
  mode: 'line-ranges' | 'declaration-signature' | 'whole'
  visibleRanges: FencedVisibleRange[]
  declarations: DeclarationView[]
  invocations: InvocationView[]
  relations: CodeRelation[]
  fenceDigest: string
}
export interface FencedSymbolResult { kind: 'fenced-symbol-result'; fenced: true; hits: SymbolHit[]; fenceDigest: string }
export interface FencedWriteAllowance {
  mode: 'whole' | 'section-between-line-anchors'
  fenceDigest: string
  sections: Array<{ startNodeId: string; endNodeId: string; startLine: number; endLine: number }>
}
export interface FencedSectionEditValidation {
  fenceDigest: string
  survivingAnchors: { startNodeId: string; endNodeId: string; startLine: number; endLine: number }
  changedBaseLines: number[]             // all strictly inside section
  insertedLineNumbers: number[]          // all strictly between surviving anchors
}

export function applyEditOperations(baseLines: string[], ops: EditOperation[]): Outcome<string[]>
export function validateEditOperations(ops: unknown, limits: LimitCatalog, ctx: CorrelationContext): Outcome<EditOperation[]>
export function buildViewport(lines: EditorLine[], tokens: Map<number, TokenSpan[]>, start: number, end: number): Outcome<EditorViewport>
export function tokenizeLine(line: string, graphHints: { declarations: number[]; invocations: number[] }): TokenSpan[]
export function authorEditorStage(input: EditorStageInput): ProvidentForest
export function authorExplorerPane(input: ExplorerInput): ProvidentForest
export function authorSymbolsPane(input: SymbolsInput): ProvidentForest
```

Agent fence types are consumed from `shared-contracts`/`mcp-contract` and are not redefined locally: `AgentFenceContext` (immutable effective fence frozen on `ToolGate`/`ToolContext`; trusted principal identity, opaque policy id/digest, effective rules and canonical evaluators), `AgentFenceReviewBinding` (immutable stage fence snapshot/digest + acting-agent principal identity), and code-graph's public fenced read-projection/signature/section-edit helpers. Editor-ui-side fence orchestration is planned in `fence.ts`:

```ts
export class EditorFenceGuard {
  constructor(deps: { fenceEvaluator: SharedContractsFenceApi; graph: CodeGraphPort; logger: RefusalLogger; clock: ClockPort })
  // Coarse pre-check before store reads/result assembly; gate denial makes zero handler/provider/store calls.
  readPrecheck(ctx: EditorToolContext, op: FencedReadOperation, target: FenceTarget): Outcome<FenceReadScope>
  projectSource(input: { ctx: EditorToolContext; documentId: string; path: string; revision: number; graph: SourceFileGraph; request: { startLine?: number; endLine?: number } }): Outcome<FencedSourceProjection>
  projectGraph(input: { ctx: EditorToolContext; documentId: string; path: string; revision: number; graph: SourceFileGraph }): Outcome<FencedFileGraphProjection>
  scopeSymbols(input: { ctx: EditorToolContext; query: unknown; graph: CodeGraphPort; documentId?: string }): Outcome<FencedSymbolResult>
  projectScope(ctx: EditorToolContext, op: 'project-list' | 'project-open', projectId?: string): Outcome<FenceProjectScope>
  searchEventScope(ctx: EditorToolContext | undefined, event: { documentId: string; line: number }): Outcome<'unfenced' | 'projected' | 'denied'>
  writeAllowance(ctx: EditorToolContext, op: 'save-file' | 'import-file', target: FenceFileTarget, baseGraph?: SourceFileGraph): Outcome<FencedWriteAllowance>
  // Delegates anchor lookup/insertion-stable reconciliation and final diff to code-graph helpers.
  validateSectionEdit(input: { ctx: EditorToolContext; baseGraph: SourceFileGraph; candidateGraph: SourceFileGraph; operations: readonly EditOperation[]; anchors: FenceSectionAnchors }): Outcome<FencedSectionEditValidation>
  validateSectionPreApply(input: { ctx: EditorToolContext; baseGraph: SourceFileGraph; operations: readonly EditOperation[]; anchors: FenceSectionAnchors }): Outcome<FencedWriteAllowance>
  bindReview(ctx: EditorToolContext, target: FenceTarget): Outcome<AgentFenceReviewBinding | undefined> // derived from trusted ctx only; undefined when no fence applies
  validateStageBinding(binding: AgentFenceReviewBinding | undefined, actingAgent: ReviewActingAgent, target: PendingReviewTarget[], candidateChange: unknown, currentFence: AgentFenceContext): Outcome<AgentFenceReviewBinding | undefined>
  revalidateApproval(input: { binding: AgentFenceReviewBinding | undefined; actingAgent: ReviewActingAgent; target: PendingReviewTarget[]; candidateChange: unknown; currentFence: AgentFenceContext }): Outcome<FenceApprovalValidation>
  revalidateBulkApproval(items: ReadonlyArray<{ reviewId: string; binding?: AgentFenceReviewBinding; actingAgent: ReviewActingAgent; target: PendingReviewTarget[]; candidateChange: unknown }>): Outcome<FenceApprovalValidation[]>
}
```

`FencedReadOperation`, `FenceTarget`, `FenceReadScope`, `FenceFileTarget`, `FenceProjectScope`, `FenceSectionAnchors`, `FenceApprovalValidation`, and `SharedContractsFenceApi` are internal `fence.ts` helper aliases wrapping the canonical shared-contracts evaluator/context/binding types; they are not provider ports or new canonical contracts.

Review types are the canonical `shared-contracts` surface (no local divergent definitions); editor-ui uses these exact shapes:

```ts
export type ChangeOrigin = 'llm' | 'mcp' | 'human'
export interface ReviewHighlightRange { startLine: number; endLine: number }
export interface PendingReviewTarget {
  documentId: string
  path?: string
  baseRevision: number
  graphHash: string
  candidateGraphHash: string
  highlightRanges: ReviewHighlightRange[]
  priorState: 'existing' | 'absent'
}
export interface ReviewActingAgent { principalId: string; transport: string; tool: string; correlationId: string }
export interface PendingReview {
  reviewId: string                                  // IdPort.mint('review') / CSPRNG; ^rev-[a-f0-9]{16,64}$; never authority
  projectId: string
  origin: ChangeOrigin
  actingAgent: ReviewActingAgent
  target: PendingReviewTarget[]
  candidateChange: unknown                          // bounded by MAX_GRAPH_PAYLOAD_BYTES; null after stale/expiry
  fence?: AgentFenceReviewBinding            // immutable stage fence snapshot/digest; required for fenced principal; in-memory only
  createdAt: string
  expiresAt: string                                 // createdAt + MAX_PENDING_REVIEW_AGE_MS
  status: 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
}
export interface ReviewFilter {
  agent?: string
  tool?: string
  subdirectory?: string
  origin?: ChangeOrigin
  targetDocument?: string
  status?: 'pending' | 'stale'
  timeRange?: { from?: string; to?: string }
  metadataSearch?: string                           // allow-listed metadata only; ≤ MAX_SEARCH_QUERY_CHARS
}
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export interface ReviewBulkSnapshot {
  filter: ReviewFilter
  reviewIdSnapshot: string[]
  expectedCount: number
}
export interface ReviewStageResult {
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlightRange[]
  targets: PendingReviewTarget[]
}
export interface ReviewStageRequest {
  requestId: string
  correlationId: string
  projectId: string
  origin: 'llm' | 'mcp'
  actingAgent: ReviewActingAgent
  tool: string                                      // canonical reviewPolicy.gatedTools member with reviewGated:true
  target: PendingReviewTarget[]
  candidateChange: unknown
  fence?: AgentFenceReviewBinding            // derived from trusted producer AgentFenceContext; never candidate/args; required for fenced principal
}
export type ReviewStageReply =
  | { requestId: string; correlationId: string; ok: true; result: ReviewStageResult }
  | { requestId: string; correlationId: string; ok: false; refusal: Refusal }
export interface ReviewListSnapshot {
  rows: PendingReview[]
  matchCount: number
  chips: Array<{ dimension: string; value: string }>
  zeroMatches: boolean
}
export interface ReviewActionResult {
  reviewId: string
  action: 'approve' | 'reject' | 'revise'
  status: 'approved' | 'rejected' | 'revise-requested'
  committedTargets?: PendingReviewTarget[]
  agentPinged?: boolean
  commentDelivered: boolean
  feedback?: ReviewAgentFeedback
}
export interface ReviewBulkResult {
  bulkAction: ReviewBulkAction
  snapshotCount: number
  processedGroups: string[]
  committed: string[]
  stopGroup?: string
  commentDeliveries: number
}

export interface InvocationHandle { readonly opaque: unique symbol } // minted only by foundation host per tool/action call
export type EditorToolContext = ToolContext & { readonly invocation: InvocationHandle }

export class ReviewStore {
  constructor(deps: { clock: ClockPort; ids: IdPort; limits: LimitCatalog; logger: RefusalLogger; events: EventBus; faults?: { reviewExpire?: (review: PendingReview) => boolean } })
  stage(request: ReviewStageRequest): Outcome<PendingReview> // validates closed shape/bounds/queue + fence binding/candidate-in-fence, mints reviewId/createdAt/expiresAt, stores pending (fence in memory only), emits emerald.review.staged metadata/digest only
  stageResult(review: PendingReview): ReviewStageResult
  list(filter: ReviewFilter): ReviewListSnapshot                 // excludes stale unless status:'stale'; deterministic reviewId asc; chips + exact matchCount
  get(reviewId: string): Outcome<PendingReview>
  expireDue(): Outcome<{ transitioned: string[]; clearedCandidates: number; retainedTombstones: number }>
  pruneStale(): Outcome<{ pruned: string[] }>                    // deterministic oldest createdAt asc, reviewId asc; never prunes active pending
  markStale(reviewId: string, reason: 'expired' | 'conflict' | 'late-action' | 'fence-stale'): Outcome<PendingReview>
  revalidateSnapshot(snapshot: ReviewBulkSnapshot): Outcome<PendingReview[]>
  remove(reviewId: string): void
  withdraw(): void                                               // clears all records and tombstones
}

export class ReviewBusEndpoint {
  constructor(deps: { store: ReviewStore; logger: RefusalLogger; events: EventBus; clock: ClockPort; ids: IdPort; fence: EditorFenceGuard })
  onStageRequest(payload: unknown): Promise<Outcome<ReviewStageReply>> // closed validation + fence binding/candidate validation; always emits emerald.review.stageReply; never throws
}

export class ReviewActions {
  constructor(deps: { store: ReviewStore; codeStore: CodeStorePort; graph: CodeGraphPort; logger: RefusalLogger; events: EventBus; clock: ClockPort; ids: IdPort; feedback: AgentFeedbackSink; fence: EditorFenceGuard })
  approve(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>> // revalidates candidate against locked/current acting-agent fence before commit
  reject(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>>
  revise(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>>
  bulk(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewBulkResult>> // per-item fence validation before any approve-all mutation
}

export function authorReviewPane(input: ReviewPaneInput): ProvidentForest
export function authorReviewHighlights(input: ReviewHighlightInput): ProvidentForest

export class EmeraldEditorModule {
  constructor(deps: { store: CodeStorePort; graph: CodeGraphPort; fs: ProjectFsPort; importProfiles: ImportProfileCatalog; catalog: ToolCatalogPort; clock: ClockPort; logger: RefusalLogger; ids: IdPort; reviewStore: ReviewStore; reviewBus: ReviewBusEndpoint; reviewActions: ReviewActions; fence: EditorFenceGuard })
  registerTools(ctx: MainHalfCtx): void // registers own tools + review action tools + ctx.events subscription to emerald.review.stageRequest
  openProject(args: unknown, ctx: EditorToolContext): Promise<Outcome<ProjectHandle>>
  importFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<ImportReceipt | ReviewStageResult>>
  readSource(args: unknown, ctx: EditorToolContext): Promise<Outcome<SourceView | FencedSourceProjection>>
  saveFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<SaveReceipt | ReviewStageResult>>
  exportFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<CompiledExport>>
  readGraph(args: unknown, ctx: EditorToolContext): Promise<Outcome<FileGraphView | FencedFileGraphProjection>>
  findSymbol(args: unknown, ctx: EditorToolContext): Promise<Outcome<SymbolHit[] | FencedSymbolResult>>
  onSearchOpenFile(payload: unknown, ctx?: EditorToolContext): Promise<Outcome<void>> // trusted human UI unfenced; agent/ambiguous origin fenced projected or AgentFenceDenied
  reviewApprove(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>>
  reviewReject(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>>
  reviewRevise(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>>
  reviewBulk(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewBulkResult>>
}
```

Handlers receive `ToolGate`-supplied transport context (`principal`, `correlationId`, `requestId`, `actor`), trusted `changeOrigin`/`reviewRequired` metadata, per-tool canonical `reviewGated` catalog metadata (D-18/D-19), and the foundation opaque `InvocationHandle` (D-21/D-22) which they forward on `gnosis` service requests; business `args` remain closed and never carry transport, authority, `origin`, `actingAgent`, or `action` fields. Internal port calls pass an explicit `correlationId`/`CorrelationContext` because they are library boundaries. Editor-ui never constructs or reads capability claims/keys/revocation state, never logs/renders/stores the handle internals, and the bridge derives `Authorship` via canonical `mapAuthorship`. `CodeGraphPort.compileExport` is the interim D-07 compiler; if Gnosis later accepts a wiki-specific compile spec, `CodeExportPort` selects the engine route with this compiler as verifier/oracle. Review action handlers are reached only through canonical `emerald.review.approve|reject|revise|bulk` catalog rows and window UI actions; `ReviewStore`/`ReviewBusEndpoint` are internal to editor-ui and non-authoritative, and there is no `ReviewStorePort` provider. Staged approvals use `CodeStorePort` approval operations, with `approveStagedBatch` as the sole staged-refactor approval path (D-24).

## 2. State and invariants

- Main half persists drafts in the module-owned `emerald-drafts` family via `ctx.store` using a canonical JSON `EditorDraft` record, and hydrates them on activation; drafts are never authority and are cleared/replaced only on successful save or explicit discard. A recovered stale draft enters `conflicted` state and requires user rebase/discard (`BufferConflict`); explicit discard clears the durable record; successful save clears the draft; a post-commit verification mismatch keeps the draft with `baseRevision` updated to the committed `revision` for review. Client half mirrors the active draft for rendering. Draft/source text is never logged.
- `baseLines` are the committed compiled export lines at `baseRevision` (D-07 interim Emerald compiler; future Gnosis wiki-specific compile spec (not accepted) via `CodeExportPort` when available with Emerald verifier/oracle); `operations` are ordered line-level edits; `dirty = operations.length > 0`. No operation directly mutates a `SourceFileGraph`.
- D-04 per-file model: each source file is one Gnosis document whose base `Node.kind` is `Content`; custom ontology types `Block`, `Line`, `Declaration`, `Invocation` are annotations/instances only (declared/assigned by code-graph/gnosis-store setup), never `Node.kind`/`Edge.kind`; unresolved/external invocations keep `resolution` with `target:null` and no fake `Link`. Editor-ui never authors ontology declarations.
- D-09 AI boundary: no provider/model input mutates a draft, triggers save, or writes a graph; full-tier comment/code proposals are user-space text only and apply only through explicit `emerald.file.save` (or explicit `emerald.refactor.apply` in `emerald-refactor`) under normal gates/preview/conflict checks. Editor tools carry `minAiTier:null` and core editing works at operator tier `none`; no tier allows background automatic writes.
- D-17/D-21/D-22 bridge/identity state: every tool/action handler receives an opaque per-call `InvocationHandle` bound by the foundation from the authenticated transport/session/principal/roles/kind/correlation, passes it on `gnosis` service requests, and never inspects/stores/logs/renders its internals. The host mints short-lived per-call signed capability claims from the handle; the bridge derives `Authorship` via canonical `mapAuthorship` and validates signature, `aud`/scope/module binding, time predicates `0<exp-iat<=300000`, `exp>now` strict, `iat<=now+30000`, expiry, `jti` replay cache, revocation, and `kid` rotation. The authenticated host→bridge control channel owns key distribution/rotation overlap and immediate revocation of principal/session/module/`jti` on deactivation/logout. With `provident-electron` `^0.5.0` capability/control support, bridge endpoints fail closed `Unauthenticated` with zero engine call/mutation; no unauthenticated fallback, no retry after 401, no connect/adopt mode; no capability/token/key material enters args, drafts, logs, render, or review records.
- Viewport state `{path, documentId, revision, start, end, cursor, dirty}` in client. Only one active editor page per tab; tabs use runtime rows `{target:'editor-<documentId>', label:path, id:'editor-<documentId>'}`.
- Review store state: in-memory `Map<reviewId, PendingReview>` (never persisted, never authority, no `ReviewStorePort`); status transitions `pending -> approved | rejected | revise-requested | stale`; `pending -> stale` on expiry/conflict/late-action/fence-stale (fence narrowing/revocation/digest change/candidate outside locked/current fence at approval) or injected `review.expire`; stale transition **clears `candidateChange`** and retains only a bounded metadata tombstone (`reviewId`, projectId, origin, actingAgent, target metadata, createdAt, expiresAt, status, opaque policy digest only) until deterministic pruning (oldest `createdAt asc, reviewId asc` stale tombstones when needed before staging) or withdraw; `withdraw()` clears all entries and tombstones. The pending filter excludes stale records; `status:'stale'` lists tombstones. `reviewId` minted via `IdPort.mint('review')`/CSPRNG matching `^rev-[a-f0-9]{16,64}$`, collision-checked, not authority. Limits: `MAX_PENDING_REVIEWS`, `MAX_PENDING_REVIEW_AGE_MS`, `MAX_REVIEW_COMMENT_CHARS`, candidate payload `MAX_GRAPH_PAYLOAD_BYTES`, closed args `MAX_TOOL_ARG_BYTES`; full queue after expiry sweep/deterministic stale pruning refuses `OversizeInput` (`MAX_PENDING_REVIEWS`) with zero authority mutation.
- Review bus state (D-23): `ReviewBusEndpoint` subscribes to canonical `emerald.review.stageRequest` and always emits one correlated `emerald.review.stageReply` (success `ReviewStageResult` or refusal); malformed/unknown/oversize/non-gated/human-origin/queue-full requests do not mutate the store or authority; success emits `emerald.review.staged` metadata only and adds one pending record. Request/reply are closed metadata-only bus messages; no source/candidate text/secret/capability material is logged or emitted.
- Review client state: active `ReviewFilter`, active filter chips (canonical `emerald-review-filter-chips` + chip nodes), match count, per-row/bulk comment inputs, highlight overlay (derived from pending targets matching the open document); filter/selection never authority and never source-content indexed. Pending highlighting is derived presentation only; approve/reject/revise/stale/expiry removes it. Pending rows are ordered `reviewId asc`; bulk approval groups are ordered `projectId asc, reviewId asc`.
- Agent fence state (D-30): `AgentFenceContext` is immutable per call and comes only from trusted `ToolGate`/`ToolContext`; `EditorFenceGuard` holds no mutable policy store; it uses an injected trusted read-only current-policy provider for the acting-agent principal and fails closed if unavailable and never derives policy from args/candidate/renderer. Fence policies come from operator/workspace settings via shared-contracts evaluator; request-scoped envelopes narrow only; absent policy is unfenced unless operator `requireFenceForAgents`; malformed/mismatched policy or fenced principal without matching rule fails closed. Fenced read state is projected (`FencedSourceProjection`/`FencedFileGraphProjection`/`FencedSymbolResult`), never a full document in memory for excluded spans; `exportSha256`/`totalLines` appear only with whole-file read grant. Fence write state validates section anchors/surfaces before apply and again against the final candidate graph before staging/commit; zero draft/store mutation on refusal; drafts never store fence policy/digest/grant/authority and baseLines from fenced projections contain only allowed lines/spans. `PendingReview.fence` is an immutable stage-time snapshot/digest derived from trusted ctx (never candidate/args), held in memory only; approval never widens it and revalidates against current policy for the acting-agent principal; fence narrowing/revocation/digest change/candidate outside fence transitions `pending -> stale` with candidate cleared and bounded tombstone. Human UI and D-20 review actions are unfenced as reviewer actions. Emitted events/replies/logs contain no candidate/source/policy body; logs contain actor principal id and bounded opaque policy id/digest only.
- Invariants: all rendered line numbers unique and contiguous in viewport; token spans cover each line contiguously with no overlap and no gaps (whitespace may be `identifier`/plain); every node id unique per forest; viewport rows ≤ `MAX_EDITOR_VIEWPORT_LINES`; review pane rows ≤ `MAX_PENDING_REVIEWS` and highlights ≤ viewport lines; edits bounds hold before draft mutation; transport/authority/origin/fence keys never enter draft records or business args; fenced projections never include disallowed line text/tokens/graph hints/hidden counts/whole-file hash unless granted; review pane/search never renders or logs source text; no `ReviewStorePort` provider/consumer or sibling import exists.

## 3. Validation order and refusals

Validation order is fixed: gate/authority (including D-20 review authority, D-30 agent fence context/tool pre-check, and per-tool `reviewGated` metadata) -> closed args/transport/origin/fence-key refusal -> shape/type -> limits -> encoding/path -> semantics/state -> fence scope/section -> store precondition -> mutation -> post-condition.

`saveFile` fixed order:
1. principal/group/gate enforced by `mcp-contract` before handler (including immutable `AgentFenceContext` pre-check: identity/tool/envelope; pre-handler refusal makes zero handler/provider/store calls, D-30); editor tools require no AI tier (`minAiTier:null`, D-09); handler receives foundation `InvocationHandle` and forwards it on `gnosis` service requests (D-21/D-22); transport context (`principal`, `correlationId`, `requestId`, `actor`) and `agentFence` come from `ToolGate`/`ToolContext`, never business args (D-18/D-30).
2. args shape closed: `documentId` non-empty, `baseRevision` integer ≥0, `operations` array -> `MissingField`/`InvalidArgument`/`UnknownField`; any `correlationId`/`requestId`/`actor`/`principal`/`authority`/`role`/`origin`/`actingAgent`/`action`/fence/policy/scope/binding key in args is `UnknownField` (D-18/D-19/D-30).
3. op count ≤ `MAX_CASCADE_EDITS`; each op type/lines/text; line ≤ `MAX_LINE_LENGTH_CHARS`; resulting line count ≤ `MAX_EDITOR_BUFFER_LINES`; input bytes ≤ `MAX_TOOL_ARG_BYTES` -> `OversizeInput`/`ValueOutOfRange`/`InvalidArgument`.
4. read current document; not found -> `FileNotFound`/`DocumentNotFound`; bridge auth failure (including revoked/expired/replayed/misbound capability) -> `Unauthenticated` with zero mutation and no disk fallback/retry (D-17/D-21/D-22); current revision != base -> `BufferConflict` (no write).
5. **Fence write pre-validation (D-30, after base revision/doc load and before apply/parse/stage/commit):** `EditorFenceGuard.writeAllowance` resolves effective write mode for target path from the frozen `AgentFenceContext`; deny/no rule -> `AgentFenceDenied` zero draft/store mutation (coarse default-deny pre-check; no apply/parse); whole-file grant proceeds; `section-between-line-anchors` validates anchors `{start:{nodeId,textSha256}, end:{nodeId,textSha256}}` against `current.graph` using code-graph helpers before apply (anchors must exist uniquely, match base text hashes, be ordered, not deleted/reordered/changed; open interval strictly between; missing/ambiguous/deleted/reordered/hash mismatch -> `AgentFenceDenied` zero mutation with no numeric line fallback). Path/language preservation is enforced (change refused; fence never grants path/language change).
6. apply ops sequentially with an edit-operation identity map to current authoritative lines (compiled via D-07 interim `compileExport`; future Gnosis wiki-specific compile spec (not accepted) selected via `CodeExportPort` when available with Emerald verifier/oracle); empty/no change -> `NoChanges`; result bytes > `MAX_SOURCE_FILE_BYTES` or lines > `MAX_SOURCE_FILE_LINES` -> `FileTooLarge`/`OversizeInput`.
7. parse candidate with `previousGraph: current.graph` to preserve stable local IDs (D-04; code-graph reconciliation preserves anchor line-node ids across insertions inside the section per D-30) through the code-graph parser adapter registry (D-12; TS/JS default, unregistered -> `UnsupportedLanguage`) (`ParseFailed`/`ParseTimeout`/`UnsupportedLanguage`), validate per-file `emerald-code-graph/1` (`GraphInvalid`/`GraphTooLarge`; base `Node.kind` stays `Content`, ontology types are annotations not `Node.kind`/`Edge.kind`, unresolved/external invocations preserve `resolution`/`target:null` with no fake Link), compile candidate (`ExportFailed`); path/language preserved (`SchemaMismatch` if not). **Fence section final validation (before staging/commit, D-30):** using code-graph section helpers with sequential edit-operation identities and the final candidate-graph diff, verify every removed/replaced base line is strictly inside surviving anchors, every insert is strictly between surviving anchors, anchors are unchanged/immutable, and no structural change occurs outside the section; arbitrary inserts inside the section are allowed; any out-of-section edit/structural change/tampered anchor -> `AgentFenceDenied` zero draft/store/staging mutation; multiple operations atomic (any bad op refuses all). `UnresolvedReference` from project reference validation applies before cascade/publish-sensitive operations and propagates unchanged.
8. **Review staging branch (D-19/D-23/D-30):** if trusted context has `reviewRequired === true`, canonical catalog metadata for the tool has `reviewGated:true` and is in `reviewPolicy.gatedTools`, and `changeOrigin` is `llm` or `mcp`, derive `AgentFenceReviewBinding` internally from the trusted `AgentFenceContext` when fenced (never candidate/args), validate candidate is inside the fence, stage the candidate through `ReviewStore.stage` (same closed validation path as bus requests) after validating staging bounds (`MAX_GRAPH_PAYLOAD_BYTES`, `MAX_CASCADE_FILES`, `MAX_PENDING_REVIEWS`; expired records transitioned stale and oldest stale tombstones pruned deterministically first) and return `ok:true` `ReviewStageResult {status:'review-required', reviewId, highlights, targets}` without calling `CodeStorePort.commitFile` or any creation/commit. `target.priorState` is `existing`; candidate graph/ops, target hashes/base revision, and immutable `fence` are held in memory only; no draft/authority mutation; no candidate/source/policy body in emitted events/logs. `origin`/`actingAgent`/`authority`/`action`/fence/transport keys in args are `UnknownField`. Human `changeOrigin` bypasses staging (normal commit below); staging refusal including queue full `OversizeInput`/`AgentFenceDenied` leaves Gnosis and drafts unchanged.
9. commit via `CodeStorePort.commitFile` -> `ConflictError`/`Unauthenticated`/`EngineUnavailable`/`EngineError` on failure; no local commit.
10. decode committed graph and compile export; `verification:'matched'|'mismatch'` is returned inside an `ok:true` `SaveReceipt` with the committed `revision`. A mismatch is an integrity warning (one structured `warn` record, `event:'save-file-integrity'`, subject documentId, expected/observed digest prefix, no source/stack; never a refusal after mutation and never `ExportMismatch`, which remains for pre-commit/oracle comparisons only); success clears the draft, mismatch keeps the draft with `baseRevision` updated to the committed `revision` for review.

No state mutation on refusal steps 2–7: draft remains exactly as before; Gnosis untouched; no parse/stage/commit when fence pre-validation fails. On step 8 staging refusal (including fence binding/candidate denial), Gnosis untouched and no record added. On step 9 refusal (`ConflictError`/`Unauthenticated`/`EngineUnavailable`/`EngineError`), Gnosis unchanged and draft stays dirty with no fallback to disk. On step 10 mismatch, Gnosis has the commit (reported honestly through the `ok:true` `SaveReceipt` and integrity warning) while UI draft stays dirty at the committed base revision for review; no `ExportMismatch` refusal is returned.

`importFile` order: closed args + operator `importProfileId` lookup (missing -> `MissingField`; malformed/unapproved profile -> `InvalidArgument`/`NotAuthorized`; catalog unavailable -> `ProviderUnavailable`; args never carry root, `importRoot` -> `UnknownField`; origin/actingAgent/authority/action/transport/fence keys -> `UnknownField`) -> path syntax relative to approved root (`PathInvalid`) -> **fence create check (D-30):** fenced agent requires whole-file write grant for the target project path; section-between-line-anchors/deny/outside-fence -> `AgentFenceDenied` before any `ProjectFsPort` read/create/manifest (section fence cannot create/import a new file) -> language via code-graph parser adapter registry (D-12 -> `UnsupportedLanguage`) -> read bytes through read-only `ProjectFsPort` (`PathOutsideProject`/`FileTooLarge`/`UnsupportedLanguage`) -> parse/validate/compile -> manifest path check (`FileAlreadyExists`) -> **review staging branch (D-19/D-23/D-30):** if trusted `reviewRequired === true`, canonical catalog `reviewGated:true`, and `changeOrigin` is `llm`/`mcp`, derive `AgentFenceReviewBinding` internally from trusted ctx when fenced, validate candidate inside fence, stage a `PendingReview` with `priorState:'absent'` and immutable binding through `ReviewStore.stage` after staging bounds (no `createSourceDocument`/commit/manifest call) and return `ok:true` `ReviewStageResult {status:'review-required', reviewId, highlights, targets}`; otherwise bridge-serialized project import: `createSourceDocument` (idempotent by nonce/path tag; per D-04 one Gnosis document per source file, Gnosis-minted id stored in manifest; bridge owns ontology type/instance setup/repair) -> `commitFile` base 0 -> manifest append via batch (retry once on manifest conflict). No writes on refusal before create; no write to import root. If create/commit fails before manifest, bridge compensates by deleting the just-created untracked doc; if manifest append still fails after doc commit, return `ok:true` `ImportReceipt` with `manifestSync:'pending-repair'` (never a no-mutation refusal) plus one structured `warn` integrity record; `openProject`/`listFiles` repair by path tag and assert exactly one doc per path.

`openProject`/`readSource`/`readGraph`/`exportFile`/`findSymbol` validation: closed args (no transport/authority/origin/actingAgent/action/fence/policy/scope keys; `importRoot` -> `UnknownField`), bounds, gate metadata canonical (`emerald.project.open` is `emerald-edit`/`mutates:true`, creates wiki/manifest if absent; read tools non-mutating); **fence pre-check before store read/result assembly (D-30):** resolve frozen `AgentFenceContext` for the operation/target; coarse default-deny/no rule/project scope denies `AgentFenceDenied` before store read where possible, otherwise read only metadata needed for path resolution and refuse before result assembly/compilation; fenced `readSource` returns `FencedSourceProjection` (allowed lines/signature spans only via code-graph helpers; one-line column prefix when derivable, unsupported/ambiguous fail closed; no disallowed text/tokens/hidden counts/full `exportSha256`/`totalLines` unless whole read granted), fenced `readGraph` returns `FencedFileGraphProjection` filtered to visible spans/documents or refuses, fenced `exportFile` requires whole-file read grant else `AgentFenceDenied` with no text/hash/count leak and no compile, fenced `findSymbol` scopes before ranking/top-k (`MAX_SEARCH_TOP_K`; no hidden hits/counts/scores/timing) or refuses when unscopable, fenced `project.list`/`open` scope to permitted existing project (creating outside fence `AgentFenceDenied` zero mutation), and agent-origin/ambiguous `search.openFile` fails closed/projected while human UI stays unfenced; missing ids -> `ProjectNotFound`/`FileNotFound`/`DocumentNotFound`; bridge auth `Unauthenticated` propagates with no fallback/retry; unfenced `emerald.symbol.find` returns `SymbolHit[]` (empty when no match) not refusal; malformed query -> `InvalidArgument`; ambiguous -> `AmbiguousSymbol`; `readSource`/`exportFile` use D-07 interim `compileExport` (engine route via `CodeExportPort` if Gnosis later accepts a wiki-specific compile spec) and return compiled text bounded, preserving D-04 unresolved diagnostics without fake Link edges. Draft hydration/baseLines on agent-origin paths use only allowed projection lines/spans and store no fence authority; human UI hydration unfenced.

**StageRequest event validation order (D-23/D-30):** register a closed `emerald.review.stageRequest` listener on `ctx.events`; for every received payload:
1. envelope closed object shape: required `requestId`, `correlationId`, `projectId`, `origin`, `actingAgent`, `tool`, `target`, `candidateChange`, optional closed `fence` -> `MissingField`; unknown keys at envelope/target/actingAgent/candidate/fence closed levels -> `UnknownField`; wrong types -> `InvalidArgument`.
2. id/pattern/type values: `requestId`/`correlationId` canonical regex, `projectId` canonical pattern, `actingAgent` `{principalId, transport, tool, correlationId}` exact closed fields, `target[]` non-empty ≤ `MAX_CASCADE_FILES`, each `PendingReviewTarget` closed fields (`documentId`, optional `path` valid project path ≤ `MAX_PATH_CHARS`, `baseRevision` integer ≥0, `graphHash`/`candidateGraphHash` non-empty, `highlightRanges` closed `{startLine,endLine}` with 1 ≤ startLine ≤ endLine ≤ `MAX_SOURCE_FILE_LINES`, `priorState:'existing'|'absent'`) -> `InvalidArgument`/`ValueOutOfRange`/`PathInvalid`/`OversizeInput`.
3. policy/authority: `origin` must be in canonical `reviewPolicy.appliesToOrigins` (`llm`/`mcp`; `human` -> `InvalidArgument`); `tool` must be a canonical `reviewPolicy.gatedTools` member with catalog `reviewGated:true` and match `actingAgent.tool` (`InvalidArgument`); no bus caller can request non-gated staging.
4. **fence binding/candidate validation (D-30):** `EditorFenceGuard.validateStageBinding` resolves whether the acting-agent principal is fenced (current operator policy/strict mode); for a fenced principal the request must carry a well-formed `AgentFenceReviewBinding` derived from trusted producer context (never candidate/args) whose acting-agent principal/digest/scope match the current fence and whose closed fields are bounded (`MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`); missing binding -> `MissingField`/`AgentFenceDenied` (per canonical policy-required mapping: missing/malformed binding -> `MissingField`/`InvalidArgument`/`SchemaMismatch`; wrong/foreign/mismatched binding -> `AgentFenceDenied`); candidate targets/paths/sections/derived scopes must validate inside the binding fence (section anchors, visible read/write ranges) -> outside/widening/tampered -> `AgentFenceDenied`; zero store/authority mutation. Unfenced control stages without binding.
5. limits: `candidateChange` canonical-JSON encoded ≤ `MAX_GRAPH_PAYLOAD_BYTES` and conforms to its closed per-gated-tool candidate shape (`OversizeInput`/`InvalidArgument`); expire due records, deterministically prune oldest stale tombstones (`createdAt asc, reviewId asc`) if needed, then if `MAX_PENDING_REVIEWS` pending records remain -> `OversizeInput` subject `review-store`/limit key `MAX_PENDING_REVIEWS`.
6. stage/lookup/state: `store.stage` mints `reviewId`/`createdAt`/`expiresAt = createdAt + MAX_PENDING_REVIEW_AGE_MS`, stores `pending` with immutable in-memory `fence`; emit `emerald.review.staged` metadata/digest only (no candidate/source/policy body); emit `emerald.review.stageReply {requestId, correlationId, ok:true, result: ReviewStageResult}`.
Any refusal: no store mutation, no authority call; emit `emerald.review.stageReply {requestId, correlationId, ok:false, refusal}`; log one structured redacted refusal record at `subsystem:'editor-ui'`, `event:'review-stage'`, `operation:'review-stage'` (correlationId = supplied valid id or boundary-minted id; subject = requestId/tool/reviewId; field JSON pointer; actor principal id; bounded opaque policy id/digest; detail redacted bounded, no source/excluded path/policy body); no uncaught throw and no duplicate log by the producer.

**Review action validation order (D-19/D-20/D-24/D-30):** gate/authority (catalog group `emerald-review`, `allowedTransports:['window']`, roles include `admin` (Emerald Operator authority; operator is not a signed foundation role), `origin:'human'`, `mcpExposed:false`, `selfApprovalDenied:true`, `reviewGated:false`; MCP/agent/LLM -> `NotAuthorized`, missing/expired/logged-out window session -> `SessionRequired`, self-approval -> `NotAuthorized`; handler rechecks window/role/self context and forwards the foundation `InvocationHandle`, never trusts args; human window-admin reviewer actions are unfenced as reviewer actions under D-30 but cannot alter/widen an agent fence) -> closed args/shape/type/reviewId pattern/comment length/bulk action enum/filter/snapshot shape (unknown keys including `origin`/`actingAgent`/`authority`/`action`/transport/fence keys -> `UnknownField`; malformed -> `InvalidArgument`/`MissingField`/`ValueOutOfRange`; oversize -> `OversizeInput`; `ReviewFilter` fields closed and `origin` uses `ChangeOrigin`, `metadataSearch` ≤ `MAX_SEARCH_QUERY_CHARS`; `ReviewBulkSnapshot` `expectedCount === reviewIdSnapshot.length`, unique valid reviewIds ≤ `MAX_PENDING_REVIEWS`) -> expiry sweep/lookup (expired -> stale; missing, stale, expired, or non-pending -> canonical `ConflictError` with zero mutation, candidate cleared, tombstone retained/listed) -> bulk snapshot exact revalidation or approve target revalidation -> **fence revalidation (D-30):** approval resolves the acting agent's locked `fence` and current fence (current operator snapshot + bound request narrowing) and revalidates every target/candidate inside both using shared-contracts/code-graph helpers; a fenced acting agent without binding, fence narrowing/revocation/digest change, or candidate outside locked/current fence marks the review `pending -> stale` (candidate cleared, bounded tombstone retained/listed) and returns `ConflictError` with zero authority mutation; human approval can commit only within the fence and never widen it; bulk approve-all performs per-item fence validation for every snapshot item before any authority mutation and any fence-stale item becomes stale with `ConflictError` zero authority mutation (no partial group commit) -> mutation/atomic commit -> postcondition/events. Approve revalidates every target's `baseRevision`, `graphHash`, `candidateGraphHash`, prior state, expiry, and fence binding/scope; stale/conflict/expired/fence-stale marks the review `pending -> stale` (candidate cleared, bounded tombstone retained, listed) and returns `ConflictError` with zero mutation. Approve uses `CodeStorePort` approval operations: existing single-file target -> `commitFile` with `expectedGraphHash`; absent prior-state new source file -> `approveNewSourceDocument` (project-locked atomic create+commit+manifest); staged refactor candidate batch -> `approveStagedBatch({reviewId, correlationId, operations})` (revalidates every target baseRevision/expectedGraphHash then one atomic batch; preview token consumed at staging; expiry bound to review; `refactor-cascade` registers no committer and never commits approved reviews; any `ConflictError`/stale from `approveStagedBatch` marks stale/tombstone and returns `ConflictError`, never `CascadePlanStale` — direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`); pending fact -> `approvePendingFact` after citation/target/absence revalidation (no `createFact` before approve). Reject discards/reverts visible state and deletes nothing in authority (absent prior state remains absent); Revise supersedes/discards and always emits the agent retry ping. `ReviewStore.stage()`/`list()`/`revalidateSnapshot()` enforce exact filter semantics: dimensions AND, metadata search allow-list only (never source/candidate), pending filter excludes stale, stale listed only under status `stale`, snapshot equality against currently matching pending set (new matching item, `pending -> stale` transition, removed item, or hidden-item inclusion -> `ConflictError` zero mutation); Approve All validates whole snapshot first, groups by `projectId asc` then `reviewId asc`, commits each group atomically, stops on first group conflict leaving that group unchanged/stale-listed and reports already committed groups; Reject All/Revise All act only snapshot; zero matches disable UI and forged zero call -> `InvalidArgument`/`ValueOutOfRange` zero mutation.

## 4. Logging contract

Validation order is gate/authority/per-tool `reviewGated` -> closed args/transport/origin-key refusal -> shape/type -> limits -> encoding/path -> semantics/state -> store precondition -> mutation -> post-condition. One structured record per editor-ui-originated refusal is emitted once at the main tool/bus boundary via `shared-contracts` logger; port/store/engine refusals keep the gate `correlationId` and are logged once at their owning boundary, not duplicated here:
- `subsystem:'editor-ui'`, `event`: `open-project|list-projects|read-graph|read-source|import-file|save-file|export-file|find-symbol|render|review-stage|review-approve|review-reject|review-revise|review-bulk`, `operation`: same, `level`: canonical, `refusal`, `correlationId` (from `ToolGate`/stageRequest; malformed ids use boundary-minted canonical correlation id), `at`, `subject` (documentId/projectId/path hash/reviewId/requestId), `field` (JSON pointer/line), `detail` bounded to `MAX_LOG_DETAIL_CHARS` and redacted. D-17/D-21/D-22 `Unauthenticated` propagated from the store keeps its correlation id and never logs token/capability/key/revocation/`InvocationHandle` material or retries.
- Agent fence refusals (D-30): `AgentFenceDenied` for scope/projection/section/review-fence denial; malformed/mismatched policy/binding uses `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`; stale revision/anchor/conflict keeps `BufferConflict`/`ConflictError`. One structured record per refusal emitted once at the owning boundary with `level` canonical, `subsystem:'editor-ui'`, `event`, `operation`, `refusal`, `correlationId`, `at`, `subject`/`field`, actor principal id (never token), bounded opaque policy id/digest, and bounded redacted detail; never source text, excluded section/path/names, whole-file `exportSha256`/counts, policy body, token/capability/key, request body, or stack. Gate pre-handler denial makes zero handler/provider/store calls; handler fence denial makes zero draft/store/staging mutation and zero provider/store writes; no uncaught throw. Fenced read/write/review happy paths log only metadata/digests/counts, never excluded content or policy bodies.
- Success logs are `info` or `debug` only: counts, revision, digest prefix, reviewId/action/filter metadata (redacted/bounded); never line text, operations text, candidate payloads, raw host path, token, cookie, capability, key, request body, stack, or draft contents. Full-tier AI/model proposal text is data only and never logged as authority (D-09). Review events `emerald.review.staged`/`emerald.review.approved`/`emerald.review.rejected`/`emerald.review.revise`/`emerald.review.comment` and `emerald.review.stageReply` carry only metadata (`reviewId`, origin, actor/actingAgent, tool, target metadata, highlights, action, at, refusal where applicable; comment only for non-empty comment) and never source text, candidate payload, secrets, tokens, cookies, capabilities, raw host paths, or stack. Comment log/event copies are redacted and bounded while the acting agent receives the intact comment within `MAX_REVIEW_COMMENT_CHARS` through the feedback path. Approve/Reject without comment emit no comment event or agent alert; Revise without comment still pings; non-empty comment logs `emerald.review.comment` for any action.
- Post-commit integrity warnings are not refusals: save verification mismatch logs `level:'warn', subsystem:'editor-ui', event:'save-file-integrity', operation:'save-file'` with subject documentId and bounded expected/observed digest prefix; import pending-repair logs one structured `warn` record with committed documentId/path tag. Both return `ok:true` receipts without source/stack.
- Client render refusal logs `level:'warn', subsystem:'editor-ui', event:'render', operation:'render', refusal:'InvalidArgument'|'InvalidState'` with node id subject and bounded non-secret raw reason detail; mapping is `render-foreign`/`render-target-unknown` -> `InvalidState`, `render-node-addressable`/duplicate node id -> `InvalidArgument`; previous paint stands, no source text, no throw.
- Review refusals are canonical only: `NotAuthorized`/`SessionRequired` (D-20 authority/self-approval/expired session), `ConflictError` (stale/expired/non-pending target, late action, changed bulk snapshot, approval/group commit conflict including `approveStagedBatch`), `InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange` (closed review args/filter/snapshot/comment/stageRequest shape, non-gated tool, human origin on bus), `OversizeInput` (queue cap `MAX_PENDING_REVIEWS`/comment/candidate payload/target bounds), `Unauthenticated`/`EngineUnavailable`/`EngineError` propagated on approve/read/save commit, `SchemaMismatch` (catalog/`reviewGated` metadata mismatch), `InternalError` generic without stack. No source, candidate, secret, token, cookie, capability/key, raw host path, or stack is logged or rendered.

## 5. UI rendering contract

- `authorEditorStage` returns a forest with page root id `stage-emerald-editor` (or runtime page id), children: `emerald-editor-breadcrumbs`, `emerald-editor-tabs`, `emerald-editor-lines`, `emerald-editor-status`, `emerald-save-receipt`, `emerald-editor-unsaved-badge`.
- Line row: node id `emerald-editor-line-<line>` containing gutter node `emerald-editor-gutter-<line>` and text/token nodes `emerald-editor-token-<line>-<span>`; text as node content (escaped by renderer), classes from token class and foundation theme vars. Content derives only from decoded per-file Gnosis graphs (D-04); ontology annotations do not alter node kind or authority.
- Input/control handler mapping: authored line input events emit `{action:'edit-line', line, text}`; client validates line length, pushes operation `replaceLine`; no direct DOM text read outside authored control value argument. Scroll events update viewport and call `ctx.render.stage(pageId).author(newForest)`; foundation applies incrementally. On a foundation render refusal the module maps to canonical `InvalidState`/`InvalidArgument` as in §4 and keeps the previous forest painted.
- Full-tier AI comment/code proposals (D-09) are shown as user-space text/proposal data only; acceptance is an explicit normal edit operation followed by explicit `emerald.file.save` (or explicit refactor tool in `emerald-refactor`) under the catalog gate — never automatic, never at save time from provider output.
- `authorReviewPane` returns a forest for `pane-emerald-review` / `emerald-review-list`: rows `emerald-review-row-<reviewId>` in deterministic `reviewId asc` order with origin label `emerald-review-origin-<reviewId>` (`LLM`|`MCP`), target `emerald-review-target-<reviewId>` (documentId/path/highlights/createdAt), per-row comment `emerald-review-comment-<reviewId>`, and Approve/Reject/Revise controls `emerald-review-approve-<reviewId>`/`emerald-review-reject-<reviewId>`/`emerald-review-revise-<reviewId>`; filter controls from canonical layout `emerald-review-filter-agent`/`emerald-review-filter-tool`/`emerald-review-filter-subdir`/`emerald-review-filter-origin`/`emerald-review-filter-target`/`emerald-review-filter-status`/`emerald-review-filter-time`/`emerald-review-filter-search`, active chip container `emerald-review-filter-chips` with canonical chip nodes `emerald-review-filter-chip-agent`/`emerald-review-filter-chip-tool`/`emerald-review-filter-chip-subdir`/`emerald-review-filter-chip-origin`/`emerald-review-filter-chip-target`/`emerald-review-filter-chip-status`/`emerald-review-filter-chip-time`, match count `emerald-review-filter-count`, bulk comment `emerald-review-bulk-comment`, bulk controls `emerald-review-bulk-approve`/`emerald-review-bulk-reject`/`emerald-review-bulk-revise`, and named empty state `emerald-review-empty` (no pending vs no filter matches, never silent blank). Rows show only review metadata (never source/candidate text); active filter chips are rendered as UI state; pending filter excludes stale tombstones while status `stale` lists them; bulk buttons are disabled at zero matches and send no action; no node id outside canonical `layout.json` and its documented suffixes is authored.
- `authorReviewHighlights` overlays `emerald-review-highlight-<line>` for each visible editor line intersecting a pending review target for the open document; overlay is derived from pending ranges, bounded to `MAX_EDITOR_VIEWPORT_LINES`, contains no source text beyond the rendered line node, and disappears on Approve/Reject/Revise/stale/expiry (stale tombstones never highlight).
- Fenced read/client state (D-30): the client renders only the `FencedSourceProjection` returned for an agent-origin open/search-event path (`visibleRanges`/allowed lines), never a full file fetched around the projection; draft `baseLines` from a fenced projection contain only allowed lines/spans and no fence policy/digest/grant/authority; human window UI remains unfenced. Search-open from trusted human window may open unfenced; agent/ambiguous origin without trusted agent fence context fails closed `AgentFenceDenied` with no tab/draft mutation.
- The stage page descriptor must be captured after apply using `ctx.node({template: rowId, nodeId, pageId})`; no unscoped `document.getElementById` or `innerHTML`. No token/capability/key/`InvocationHandle` material is ever authored into the forest.

## 6. Happy/malformed/attack mapping

- Happy paths above; malformed inputs return canonical refusals with no mutation; post-commit save verification mismatch and import pending-repair return `ok:true` warning receipts, not no-mutation refusals. Review staging returns `ok:true` `ReviewStageResult` with zero authority mutation; bus stageRequest returns correlated `emerald.review.stageReply` with `ReviewStageResult` or canonical refusal and zero mutation on refusal; Approve conflict/stale/expired/late action and bulk snapshot change return `ConflictError` with zero mutation (stale clears candidate + retains bounded tombstone); Approve uses `approveStagedBatch` for staged refactor candidates with no refactor-cascade committer; Approve/Reject without comment are silent to the agent while any non-empty comment logs redacted `emerald.review.comment` and returns intact bounded feedback; Revise always pings; `InvocationHandle`/D-21/D-22 revocation/rotation failures return `Unauthenticated` zero mutation/no retry; queue full/comment/candidate/target bounds return `OversizeInput`; per-tool `reviewGated` metadata mismatch returns `SchemaMismatch`.
- Agent fence happy/malformed paths (D-30): fenced `read_source` returns labelled allowed-only projection with no disallowed text/tokens/hidden counts/full hash unless whole grant; `read_graph` filtered projection or refusal; `export` whole read grant only; `symbol.find` scoped before ranking/top-k; `project.list`/`open` and `search.openFile` agent-origin/draft hydration scope or fail closed while human UI stays unfenced; section save allows inserts strictly between immutable anchors with stable ids and refuses outside/structural/anchor changes/multi-op partial/stale with zero mutation; section fence cannot create/import new file (whole write grant required); review staging binds trusted `AgentFenceReviewBinding`, bus stageRequest missing/malformed/wrong binding for fenced principal refused; approval revalidates against locked/current acting-agent fence, narrowing/revocation/digest change -> stale tombstone + `ConflictError` zero mutation, human cannot widen, bulk per-item fence validation; malformed/mismatched policy -> `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`; fence refusal returns `AgentFenceDenied` with one redacted log (actor principal id + opaque policy id/digest only) and zero mutation/provider/store writes.
- Relevant vectors: `AV-01` (gate/review authority D-20, `reviewGated` metadata, fence bypass/widening/alternate-tool escape D-30), `AV-02` (bridge/auth fail-closed, per-call capability/revocation/key rotation, no token/capability leak, D-17/D-21/D-22), `AV-03` (import path), `AV-04` (malformed graph), `AV-05` (conflict/stale approve/approveStagedBatch/bulk snapshot/tombstone/fence-stale), `AV-06` (unresolved reference preservation, D-04), `AV-08` (full-tier proposal cannot steer mutation/staging, D-09/D-19), `AV-09` (log/render/comment redaction vs bounded feedback, no fence source/excluded path/names/policy body leak), `AV-10` (args/transport/origin/fence-key refusal, stageRequest closed fields, filters metadata-only), `AV-11` (no sibling import/`ReviewStorePort`, bus-only staging), `AV-13` (limits/viewport/queue fan-out, fence rule/range/request limits), `AV-16` (export), `AV-17` (canonical metadata/type drift), `AV-18` (UI authority bypass/pre-approval authority, review store non-authority), `AV-19` (agent fence bypass/widening/alternate-tool escape), `AV-20` (fenced read projection/cache/review/log leak), `AV-21` (line-node anchor tampering/stale anchor).

## 7. Seams

Fake foundation `InvocationHandle` + host capability signing/verification seam with fake key map by `kid`, fake clock for time-predicate/jti expiry, revocation list fixture, key-rotation helper (add new `kid`, retire old), and fail-closed bridge fixture (D-21/D-22); fake `CodeStorePort` (including `Unauthenticated`/conflict/atomic batch faults and `commitFile` expectedGraphHash / `approveNewSourceDocument` / `approveStagedBatch` / `approvePendingFact` faults), `CodeGraphPort`, `ProjectFsPort`, operator `ImportProfile` catalog, durable `emerald-drafts` store, in-memory review store with fixed clock/id and injectable `review.expire` fault, fake event bus capturing `emerald.review.stageRequest`/`emerald.review.stageReply` and `emerald.review.*` events, fake agent feedback sink, review filter/snapshot/tombstone/highlight fixtures, DOM shim envelope plus live Electron leg (live UI cases are partial until that leg runs), injected render faults (`ui.render`), snapshot forests for viewport/token/review-pane tests, per-file graph/ontology/unresolved-reference fixtures; D-30 fence fixtures: shared-contracts fence evaluator/context snapshot with blanket/per-principal/request-scoped layers, mode matrix (whole/line-ranges/declaration-signature/deny read; whole/section-between-line-anchors/deny write), policy digest mutation/revocation/narrowing between stage and approval, fake `AgentFenceReviewBinding`, code-graph fenced projection/signature/anchor-section helper test double with insertion-stable anchors and anchor tamper/missing/reordered cases, trusted vs agent-origin search-event context, and a spy asserting zero handler/provider/store calls on gate pre-handler denial and zero writes on handler fence denial.

- Coordinator alignment: code-graph public export is `FencedGraphProjection`; editor-ui read views wrap/alias that projection and never hand-build a holed graph.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 58 refusals, 51 limits, 21 global vectors, 13 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
