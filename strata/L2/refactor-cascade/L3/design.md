# Refactor Cascade — L3 Design

- **Subdivision:** `refactor-cascade` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis documents/ontology annotations; unresolved/external representation; stable local IDs), `Ruled decision D-09` (AI permission tiers; preview/apply at `minAiTier:null`), `Ruled decision D-12` (TS/JS first slice; alternate language adapters are separate modules), `Ruled decision D-17` (bridge authentication/identity binding; fail closed `Unauthenticated`), `Ruled decision D-18` (transport context on trusted `ToolContext`, never business args), `Ruled decision D-19` (Review Required; staged candidate graphs in `PendingReview`, preview consumed at staging, expiry tied to pending review), `Ruled decision D-20` (review action tools window admin (Emerald Operator authority) only, `mcpExposed:false`, self-approval denied; owned by `editor-ui`/`mcp-contract`), `Ruled decision D-21` (Option A trusted invocation-context seam; RC consumes trusted `ToolContext`, never mints/holds capability material), `Ruled decision D-22` (Option A revocation/TTL/key-rotation lifecycle owned by foundation/bridge; RC holds no bridge credential/key and propagates fail-closed `Unauthenticated`), `Ruled decision D-23` (Option B event-bus review staging with correlated `emerald.review.stageRequest`/`emerald.review.stageReply`; no review-store provider port), `Ruled decision D-24` (Option A sole editor approval path via `editor-ui` review handler -> `gnosis-store.approveStagedBatch`; RC registers no committer and never commits approved reviews; review approval stale returns `ConflictError`, direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`). **Not owned:** `Ruled decision D-07` (export compiler location / Gnosis rejected export request; consumed via `CodeGraphPort.compileExport`), `Ruled decision D-10` (test instrumentation; separate language test adapters), and the `PendingReview` store/review pane/review action tools/approval commit path (`editor-ui`/`gnosis-store`/`mcp-contract`).
- **Scope and boundaries:** owns only `src/modules/emerald-refactor/**` (main + client halves), preview records, refactor pane, diff stage authoring, the two refactor tools, and the correlated review staging request/reply client over the foundation event bus. Consumes `CodeStorePort`, `CodeGraphPort`, `ToolCatalogPort`, `shared-contracts` canonical review types, and the foundation event bus (not a canonical provider port; no sibling internals). Registers no approval committer, exposes no review action tool, and has no approved-review commit path; never calls `commitFile`/`updateDocument` directly, never imports sibling internals, never writes ontology records, never reaches into a sibling preview/review map, and never calls the Gnosis bridge directly or holds engine credentials/capabilities.

## 1. Planned signatures

```ts
// Consumed canonical shared review types from shared-contracts (never redeclared locally):
// ChangeOrigin ('llm' | 'mcp' | 'human'), PendingReview, PendingReviewTarget,
// ReviewHighlightRange, ReviewActingAgent, ReviewStageResult, ReviewPolicy, Refusal.

export interface RenameRequest { projectId: string; documentId: string; symbolId: string; newName: string }
export interface RangeEdit { line: number; column: number; endColumn: number; oldText: string; newText: string }
export interface FilePlan { path: string; documentId: string; baseRevision: number; graphHash: string; candidateGraphHash: string; edits: RangeEdit[] }
export interface CascadePreview { previewToken: string; expiresAt: string; request: RenameRequest; files: FilePlan[]; totalEdits: number }
export interface CascadeReceipt { previewToken: string; files: Array<{ documentId: string; revision: number; graphHash: string }>; commitTokens: string[]; cursor: string; warnings?: Array<'post-commit-side-effect'> }

export interface RefactorReviewCandidate {
  kind: 'refactor-cascade'
  schema: 'emerald-code-graph/1'
  request: RenameRequest
  files: Array<{
    path: string
    documentId: string
    baseRevision: number
    graphHash: string
    candidateGraphHash: string
    graph: SourceFileGraph
    highlightRanges: ReviewHighlightRange[]   // canonical shared highlight shape
    priorState: 'existing'
  }>
}
export interface ReviewStageRequest {            // closed payload of canonical event emerald.review.stageRequest
  kind: 'refactor-cascade'
  correlationId: string                          // canonical correlationId; bus reply correlation key
  requestId?: string
  projectId: string
  origin: ChangeOrigin                           // trusted ToolContext origin; 'human' only when explicitly routed
  actingAgent: ReviewActingAgent                // canonical shared acting-agent shape
  target: PendingReviewTarget[]                 // canonical shared target shape; priorState:'existing'
  candidateChange: RefactorReviewCandidate      // bounded by MAX_GRAPH_PAYLOAD_BYTES; no raw preview token
  createdAt: string
  expiresAt: string                             // createdAt + MAX_PENDING_REVIEW_AGE_MS; editor-ui revalidates
}
export interface ReviewStageStagedReply {        // closed payload of canonical event emerald.review.stageReply
  kind: 'staged'
  correlationId: string
  reviewId: string                              // ^rev-[a-f0-9]{16,64}$
  expiresAt: string
}
export interface ReviewStageRefusedReply {
  kind: 'refused'
  correlationId: string
  refusal: { name: string; subject?: string; field?: string; detail?: string }
}
export type ReviewStageReply = ReviewStageStagedReply | ReviewStageRefusedReply
export type RefactorApplyResult = CascadeReceipt | ReviewStageResult   // shared canonical review-required result

export interface PreviewRecord {
  token: string
  principalId: string
  projectId: string
  issuedAt: string
  expiresAt: string
  request: RenameRequest
  files: Array<{ path: string; documentId: string; baseRevision: number; graphHash: string; candidateGraphHash: string; graph: SourceFileGraph; edits: RangeEdit[] }>
  consumed: boolean
}
export interface RefactorContext extends CorrelationContext { principalId: string; transport: string; origin: ChangeOrigin; reviewRequired: boolean }
export interface EventBus {                       // consumed foundation host API; not a canonical provider port
  publish(event: string, payload: unknown): void
  subscribe(event: string, handler: (payload: unknown) => void): () => void
}
export class ReviewStageClient {
  constructor(deps: { events: EventBus; logger: RefusalLogger })
  request(payload: ReviewStageRequest, ctx: CorrelationContext): Promise<Outcome<ReviewStageStagedReply>>
  withdraw(): void
}
export interface RefusalLogger {
  emit(subsystem: 'refactor-cascade', event: string, operation: string, refusal: Refusal, extra?: { subject?: string; field?: string; requestId?: string; actor?: string }): void
}

export class CascadePlanner {
  constructor(deps: { store: CodeStorePort; graph: CodeGraphPort; clock: ClockPort; logger: RefusalLogger; randomBytes: (bytes: number) => Uint8Array; stage: ReviewStageClient })
  preview(input: RenameRequest, ctx: RefactorContext): Promise<Outcome<CascadePreview>>
  apply(previewToken: string, ctx: RefactorContext): Promise<Outcome<RefactorApplyResult>>
}

export class EmeraldRefactorModule {
  constructor(deps: { store: CodeStorePort; graph: CodeGraphPort; catalog: ToolCatalogPort; clock: ClockPort; logger: RefusalLogger; randomBytes: (bytes: number) => Uint8Array; events: EventBus })
  registerTools(ctx: MainHalfCtx): void   // declares tools, wires ReviewStageClient stageReply subscription; registers no review committer
  previewRefactor(args: unknown, ctx: ToolContext): Promise<Outcome<CascadePreview>>
  applyRefactor(args: unknown, ctx: ToolContext): Promise<Outcome<RefactorApplyResult>>
}

export function collectOccurrences(index: SymbolIndex, graphs: SourceFileGraph[], target: SymbolRef, ctx: CorrelationContext): Outcome<Occurrence[]>
export function applyRangeEdits(lines: string[], edits: RangeEdit[], ctx: CorrelationContext): Outcome<string[]>
export function buildReviewCandidate(files: PreviewRecord['files'], request: RenameRequest, ctx: CorrelationContext): Outcome<{ candidate: RefactorReviewCandidate; targets: PendingReviewTarget[] }>
export function buildStageRequest(candidate: RefactorReviewCandidate, targets: PendingReviewTarget[], ctx: RefactorContext, clock: ClockPort): Outcome<ReviewStageRequest>
export function authorRefactorPane(preview: CascadePreview | null, state: RefactorPaneState): ProvidentForest
export function authorDiffStage(input: DiffStageInput): ProvidentForest
```

`ToolContext` (from `mcp-contract`/shared review contracts, trusted invocation context per D-21) supplies `actor` (mapped to `principalId`), `transport`, `correlationId`, `requestId`, `authorship`, `tool`, `at`, trusted `origin` (`ChangeOrigin`, including `human` only when explicitly routed), and the effective `reviewRequired` decision for the invocation (derived by the gate from operator settings, origin, and explicit human routing; never from args). Handler signatures take `args: unknown` only for business fields (D-18, D-19). `randomBytes` is the CSPRNG entropy seam; `IdPort` is not used for preview tokens; `reviewId` is minted by `editor-ui`'s review store (`IdPort.mint('review')`). RC defines no local `ChangeOrigin`/`PendingReviewTarget`/highlight/result shapes and no review-store boundary or approval-committer type.

## 2. State and invariants

- **`PreviewStore`:** in-memory `Map<token, PreviewRecord>` in module main; each record holds the 32-byte CSPRNG token as 64 lowercase hex (never deterministic `IdPort`), issuer `principalId`, bound `projectId`, immutable candidate graphs, base revisions/hashes, request, `issuedAt`, `expiresAt = issuedAt + MAX_COMMIT_PLAN_AGE_MS`, and `consumed`. Bounded by `MAX_ACTIVE_PREVIEWS` (evict expired first, then oldest; still full -> `RateLimited` subject `preview-store`); cleared on withdraw/exit; never persisted. Apply requires the same authenticated principal; cross-principal attempts are `NotAuthorized` (record untouched for its issuer), replay/unknown are `CascadePreviewRequired`, expiry is `CascadePlanStale`. No preview record is authority.
- **Review staging state:** `PendingReview` records live only in `editor-ui`'s in-memory non-authoritative review store (`MAX_PENDING_REVIEWS`, `MAX_PENDING_REVIEW_AGE_MS`, expiry fault `review.expire`, pending->stale tombstone lifecycle). RC keeps no map keyed by `reviewId` and never reads another module's preview/review state. At staging, RC constructs an immutable deep-copied `RefactorReviewCandidate` and shared `PendingReviewTarget[]` (`priorState:'existing'`, base revisions/hashes, merged `highlightRanges: ReviewHighlightRange[]`) and atomically consumes/removes its preview record before publishing the correlated stage request; the raw preview token is not copied. `ReviewStageClient` holds at most one in-flight correlation entry per canonical `correlationId` (cleared on reply/timeout/withdraw) and validates the closed `stageReply`; it never stores review state or calls a sibling handler. Pending review expiry (`createdAt + MAX_PENDING_REVIEW_AGE_MS`), pending->stale transition, candidate clearing/tombstone retention, and late-action `ConflictError` are owned by `editor-ui`; the original preview window only gates staging. Approval commit is owned by `editor-ui` -> `gnosis-store.approveStagedBatch` (D-24); RC has no committer/callback.
- **`RefactorPaneState`:** client-only display state `{previewToken?, status:'idle'|'previewing'|'ready'|'applying'|'staged'|'stale'|'applied', selectedFile?, reviewId?}`; `staged` shows reviewId/shared highlight ranges/targets and no committed receipt; not authority and never persisted as a draft.
- **Invariants:** every edit range lies inside a line and does not overlap another edit on the same line; every occurrence corresponds to the declaration itself, a resolved target equal to the declaration key, or an import/export binding bound to that key; local aliases and module specifiers are never edits; candidate graphs are parsed with `previousGraph` (preserving stable local IDs/`symbolId`s including sibling declarations on the same line), validated, compiled, and index-checked before any token is minted; preview tokens are single-use, CSPRNG, issuer/project-bound; direct apply sends only candidate graphs whose base revision/hash matched the re-read; staging copies candidate graphs, consumes the preview token before publishing, sends closed/bounded correlated event-bus payloads, and returns shared `ReviewStageResult`; RC never commits approved reviews, registers no committer, and never emits review events; reject/revise never touch authority.
- **D-04 boundary:** source files are separate Gnosis documents; `documentId` is minted by Gnosis and stored in the project manifest, not path-derived; ontology types `Block`/`Line`/`Declaration`/`Invocation` are annotations only and never authority; `code-graph` owns encode/decode and emits no fake `Link`/`Relation` edge for unresolved/external invocations.
- **D-09/D-19/D-20/D-21/D-22/D-23/D-24 boundary:** preview/apply are core tools at `minAiTier:null` and work at tier `none`; no AI tier bypasses preview/plan validation/gates; a `full`-tier proposal only calls these tools explicitly through `ToolCatalogPort`; under effective `reviewRequired` LLM/MCP (or explicitly routed human) apply stages a non-authoritative pending review over the foundation event bus and never commits; review action tools (`emerald.review.approve`/`emerald.review.revise`/`emerald.review.reject`/`emerald.review.bulk`) are window admin (Emerald Operator authority)-only (`mcpExposed:false`, `selfApprovalDenied:true`) and owned by `editor-ui`/`mcp-contract`; RC registers no approval committer and has no approved-review commit path, and approval stale returns `ConflictError` through `editor-ui`/`gnosis-store`. RC consumes the D-21 trusted invocation context and never mints/holds/revokes bridge capabilities or keys (D-22); bridge fail-closed `Unauthenticated` propagates.
- No mutation of committed graphs before direct apply; no direct `updateDocument`/`commitFile` call from planning, staging, or UI; only `commitBatch` on direct apply; no `createSourceDocument`/delete from RC (all targets are `priorState:'existing'`).

## 3. Validation order and refusals

Validation order follows shared-contracts: gate/principal -> shape/closed keys/types -> bounds -> encoding/ids -> semantic/state/references -> store preconditions -> mutation -> post-condition.

`preview` (never staged; read-only):
1. Gate/principal/group (`emerald-refactor`) enforced by `mcp-contract` before handler; closed args `{projectId, documentId, symbolId, newName}` and types (`MissingField`/`UnknownField`/`InvalidArgument`); any `principal`/`correlationId`/`requestId`/`actor`/`authority`/`role`/`caller`/`groups`/`token`/`cookie`/`session`/`capability`/`origin`/`changeOrigin`/`reviewRequired`/`reviewPolicy`/`reviewId`/`action`/`comment`/`actingAgent` key in args -> `UnknownField` (D-18, D-19); `symbolId` pattern `^sym:[1-9][0-9]{0,8}$`; `newName` identifier grammar of the registered parser adapter (v1 TS/JS `^[A-Za-z_$][A-Za-z0-9_$]{0,127}$`); args bytes ≤ `MAX_TOOL_ARG_BYTES`; context from trusted `ToolContext` (D-21).
2. Read project manifest/list/get graphs (`ProjectNotFound`/`DocumentNotFound`/`FileNotFound`/`Unauthenticated`/`EngineUnavailable`/`EngineError`); cap files `MAX_PROJECT_FILES` (`TooManyFiles`).
3. Build symbol index (`AmbiguousSymbol`/`GraphInvalid`); locate declaration by `(documentId, symbolId)` (`SymbolNotFound` if absent); check registered language adapter (`UnsupportedLanguage`); read current name; if no occurrence changes (`newName` equals current name) -> `NoChanges`.
4. Collect resolved occurrences + scan same-name `resolution:'unresolved'` invocations: any unresolved -> `UnresolvedReference` (subject doc/line, no token); `resolution:'external'` invocations are globals/builtins and are ignored (not edited, not an error); overlapping edits -> `CascadePlanInvalid`; skip occurrences already equal to `newName`.
5. Caps files/edits/preview items/payload (`CascadeLimitExceeded`/`OversizeInput` naming canonical limit keys).
6. Candidate apply lines -> parse with `previousGraph` (`ParseFailed`/`ParseTimeout`/`UnsupportedLanguage`) -> validate (`GraphInvalid`) -> compile (`ExportFailed`) -> rebuild index and check candidate collisions/ambiguities/unresolved (`CascadePlanInvalid` with file/line); no partial plan or token.
7. Mint CSPRNG token (32 bytes, 64 lowercase hex), store immutable record bound to issuer `principalId`/`projectId` (bounded store; full -> `RateLimited`), return preview.

`apply`:
1. Gate/principal/group (`emerald-edit`) enforced by `mcp-contract` before handler; closed `{previewToken}` (`MissingField`/`UnknownField`/`InvalidArgument`); token shape 64 lowercase hex -> otherwise `InvalidArgument`; context from trusted `ToolContext` including trusted `origin` and effective `reviewRequired` (D-18, D-19, D-21).
2. Look up `PreviewRecord`: unknown/consumed -> `CascadePreviewRequired`; expired -> `CascadePlanStale` (remove). Authenticated `principalId` must equal issuer `principalId`; mismatch -> `NotAuthorized` (record untouched for issuer, no write). The record is bound to its preview `projectId`; apply accepts no `projectId` argument (such a key is `UnknownField`), so the token can only stage/commit the previewed per-file documents from that project.
3. Re-read each touched doc via `CodeStorePort.getFileDocument`; missing -> `FileNotFound` (consume); revision != base or graphHash mismatch -> `CascadePlanStale` (consume, no write); store read refusals including `Unauthenticated` propagate. Revalidate candidate graph encoding/hash.
4. **Review staging branch** when effective `reviewRequired:true` (D-23): `buildReviewCandidate` deep-copies candidate graphs and produces shared `PendingReviewTarget[]` (`priorState:'existing'`, `baseRevision`, `graphHash`, `candidateGraphHash`, merged `highlightRanges: ReviewHighlightRange[]`); verify encoded candidate payload ≤ `MAX_GRAPH_PAYLOAD_BYTES` (`OversizeInput` naming `MAX_GRAPH_PAYLOAD_BYTES`); atomically consume/remove the preview record at staging before publishing; build closed `ReviewStageRequest` (`kind:'refactor-cascade'`, canonical `correlationId`/optional `requestId`, `projectId`, `origin: ChangeOrigin` from trusted context including `human` only for explicit operator routing, `actingAgent: ReviewActingAgent` from `ToolContext`, `target`, `candidateChange`, `createdAt` from `ClockPort`, `expiresAt = createdAt + MAX_PENDING_REVIEW_AGE_MS`); publish `emerald.review.stageRequest` over the foundation event bus and await the correlated `emerald.review.stageReply` via `ReviewStageClient`. `editor-ui` validates/stages the non-authoritative `PendingReview`, enforces `MAX_PENDING_REVIEWS`/`MAX_PENDING_REVIEW_AGE_MS`/`MAX_GRAPH_PAYLOAD_BYTES`, mints `reviewId`, owns expiry/tombstone lifecycle, and emits `emerald.review.staged` once with metadata only (no source/token/names/comment). Validate reply closed shape/correlationId/`reviewId` pattern (`^rev-[a-f0-9]{16,64}$`); ignore unmatched/late/duplicate replies; malformed or missing bounded reply -> `InternalError`; refused reply propagates canonical refusal unchanged (queue full -> `OversizeInput` naming `MAX_PENDING_REVIEWS`, not `RateLimited`; other editor canonical refusals unchanged). On success return shared `ReviewStageResult {status:'review-required', reviewId, highlights, targets}` (shared `PendingReviewTarget`/`ReviewHighlightRange` shapes only). Consume preview on success or any post-lookup failure; never call `commitBatch`/`createSourceDocument`/delete; never mutate Gnosis; never emit review events or comment.
5. **Direct commit branch** when effective `reviewRequired:false` (D-24): `commitBatch` with candidate graphs, base revisions, deterministic path order, `atomic:true` (never `dryRun`); `CodeStorePort` returns `ConflictError` on 409; this consumer maps any conflict (including failedOp conflict) to `CascadePlanStale`; other canonical op refusal propagates (including `Unauthenticated` from D-17/D-21/D-22 fail-closed bridge); consume preview; `applied:false` guarantees zero partial mutation. Success/warning -> consume preview, emit `emerald.refactor.applied` with only ids/revisions, return `CascadeReceipt`; `ok:true` with `warnings:['post-commit-side-effect']` returns committed receipt with warning (never a no-mutation refusal after mutation).
6. **Approval ownership (not RC; D-24):** RC registers no approval committer, exposes no approval handler, and has no approved-review commit path. `editor-ui`'s review action handler is the sole approver after D-20 gate/self-approval denial and invokes `gnosis-store.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch. Stale/conflict/expired approval returns canonical `ConflictError` and marks the review stale (candidate cleared, tombstone retained until pruning/withdraw; late action `ConflictError`, zero overwrite). RC never receives an approval callback, never normalizes review approval conflicts to `CascadePlanStale`, never emits `emerald.refactor.applied` for an approved review, and only its direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
7. **Reject/Revise / lifecycle:** `editor-ui` review store discards/supersedes the candidate; RC is not called and owns no committer; no `commitBatch`/`createSourceDocument`/delete; authority unchanged; RC keeps no candidate/preview state (preview consumed at staging). Preview lifecycle: pre-lookup malformed args/token shape create/touch no record; cross-principal attempt leaves issuer record untouched; every other post-lookup preview failure including staging refusal/bus failure consumes/removes the record so stale tokens are never reused. Pending review expiry (`review.expire`), pending->stale tombstone, clear-candidate, and late-action `ConflictError` are owned by `editor-ui`; approval conflicts never mutate committed state.

**Stable symbol IDs (D-04, D-12):** the canonical `symbolId` is `sym:<local-id>` with local id grammar `^[1-9][0-9]{0,8}$` (full symbol regex `^sym:[1-9][0-9]{0,8}$`); it is the declaration node's stable local identity assigned monotonically and reconciled by `code-graph.parseFile` with `previousGraph`. It is never derived from line/column positions (positions live in structured node values). Candidate parsing MUST pass the committed graph as `previousGraph`, so sibling declarations on the same line keep their IDs and cross-file references to them stay valid; candidate index validation over touched + untouched files confirms no stale reference.

No committed-state mutation on refusal; preview store may mark/remove consumed/stale records and the review store (owned by `editor-ui`) may mark pending items stale/discard candidates (not committed state). No exception crosses the public boundary; unexpected failures become `InternalError` with redacted detail.

## 4. Deterministic occurrence collection

- Build target key `{documentId, symbolId}` with canonical symbol regex `^sym:[1-9][0-9]{0,8}$`. The declaration node itself contributes its identifier range from graph declaration `column..endColumn`; `documentId` comes from the manifest-minted Gnosis id (D-04).
- Every `InvocationNode` with `resolution:'resolved'` whose `target` matches the target key contributes its identifier range (`column..endColumn`). Every import/export binding node whose deterministic `imports`/`exports` relation targets the key contributes only the imported/exported identifier range bound to the declaration; a local alias (`import { a as alias }`) is a separate local declaration with its own `symbolId` and is not renamed, and module specifiers are never edited.
- Dedupe by `(documentId, nodeId)`; sort by path, line, column.
- External invocations (`resolution:'external'`, `target:null`, language globals/builtins) are not broken references: they are never edited and never block a cascade. Unresolved invocations (`resolution:'unresolved'`, `target:null`): if `name === declaration.name`, return `UnresolvedReference` naming coordinates and issue no preview token; never edit by name. No fake `Link`/`Relation` edge is fabricated (code-graph codec owns representation) (D-04).
- Relations are used only to validate the declaration-node link; relations whose source is not an edited node are ignored (no extra edits). Edits on a line are applied right-to-left; overlapping ranges -> `CascadePlanInvalid`.
- Candidate file edit: compile current lines, apply ranges right-to-left, join with the file's EOL rule, parse with `previousGraph`, validate, compile; the declaration/invocation names change while stable `symbolId`s are preserved (never line/column-based). Rebuild the symbol index over candidate + untouched graphs; any new ambiguity/unresolved -> `CascadePlanInvalid` with file/line; parse/validate/compile failures return their canonical refusals. No candidate is stored on refusal.
- Review highlights derive only from sorted edited line numbers per file, merged when adjacent/overlapping into shared `ReviewHighlightRange {startLine,endLine}` entries on each `PendingReviewTarget.highlightRanges`; no source text, old/new names, or graph payload is included in highlight metadata, the staging request metadata beyond `candidateChange`, or the review-required result.

## 5. Logging contract

One structured record per refusal at the RC boundary via `shared-contracts` log helper:
`subsystem:'refactor-cascade'`, `operation` = `refactor.preview` or `refactor.apply` (staged path: `operation:'refactor.apply'`, `event:'refactor.apply.stage'`; direct path unchanged `refactor.apply`), `event` as above, `level` canonical for the refusal name, `refusal`, `correlationId`, `requestId` when present, `actor` = principal actor id (acting agent for staging; authenticated issuer for direct apply; never token/cookie), `at` from `ClockPort`, `subject` = `documentId`/`symbolId` or preview-token SHA-256 hash prefix or `reviewId` (never raw token), `field` = JSON pointer/line/column, `detail` bounded to `MAX_LOG_DETAIL_CHARS` and redacted. RC has no approval-path logs or approval handler.

Never log source lines, old/new identifier text, candidate graph payloads, review comment text, raw preview token/capability, raw host paths, request bodies, stack traces, or forbidden keys (`token`, `authorization`, `cookie`, `secret`, `capability`, `requestBody`, `sourceText`, `hostPath`, `stack`, etc.). Bus reply refusal names/subjects/fields are validated against canonical values and bounded/redacted; unmatched/late replies are ignored; malformed/missing replies log `InternalError` with generic bounded detail. Success logs are `info`/`debug` only: counts, ids, hashes, ranges, revisions (no content). `emerald.refactor.applied` is quiet with file ids/revisions only and emitted only after direct commit; RC emits no `emerald.refactor.applied` for approved reviews. `emerald.review.staged`/`emerald.review.approved`/`emerald.review.rejected`/`emerald.review.revise`/`emerald.review.comment` and comment/agent-feedback handling are emitted/owned once by the review store/`mcp-contract` plumbing (`emerald.review.comment` redacted+bounded, comment returned intact within `MAX_REVIEW_COMMENT_CHARS` via separate feedback path); RC never logs comments or emits review events.

## 6. Happy and malformed behavior

- **Happy:** preview returns the exact file/edit plan with base revisions/hashes and CSPRNG token bound to issuer/project; direct apply (policy off / trusted human direct) commits all files atomically in path order and returns revisions/commit tokens/cursor, emitting `emerald.refactor.applied` quiet; under effective `reviewRequired` LLM/MCP (or explicitly routed human) apply validates exactly as normal, consumes the preview token at staging, publishes a closed/bounded correlated `emerald.review.stageRequest` over the foundation event bus, receives correlated `emerald.review.stageReply` with valid `reviewId`/`expiresAt`, and returns shared `ReviewStageResult` with zero authority mutation; `editor-ui` stores the non-authoritative `PendingReview` (shared target/highlight shapes), owns expiry/tombstone lifecycle, and emits `emerald.review.staged`; window admin Approve is handled solely by `editor-ui` -> `gnosis-store.approveStagedBatch`, revalidating base revisions/graph hashes and committing one atomic batch, with stale approval returning `ConflictError` and marking the review stale; reject/revise discards candidate with zero authority mutation; the new name resolves in every touched scope; stable sibling IDs and local aliases are preserved.
- **Malformed/invalid:** invalid args/context/review keys, symbol, language adapter, limits, ambiguity, unresolved reference, overlap, stale/replayed/expired/cross-principal preview token, bridge `Unauthenticated`, staging refusal (queue full `OversizeInput` at `MAX_PENDING_REVIEWS`, payload oversize, editor canonical refusal), malformed/missing/unmatched/late stage reply, or direct batch conflict refuse with canonical names and zero committed mutation, no uncaught throw/unhandled rejection; candidate validation never leaves temp state in the store; preview records are consumed at staging or post-lookup failure to prevent reuse; RC has no approval committer and never handles review approval (stale/expired/tampered approval returns `ConflictError` via `editor-ui`/`gnosis-store`, zero overwrite, tombstone pending->stale); reject/revise discard candidates without touching Gnosis; post-commit warning receipts return `ok:true` with the warning; no no-mutation refusal after mutation.
- **Vectors:** `AV-01`, `AV-02`, `AV-05`, `AV-06`, `AV-08`, `AV-09`, `AV-10`, `AV-13`, `AV-18`.

## 7. Tests/seams

Fake `CodeStorePort` with revisioned docs and batch capture; canonical fault points `clock.now`, `gnosis.request`, `gnosis.conflict`, `gnosis.status`, `store.write`, `parser.timeout`, `parser.tokenize`, `graph.validate`, `export.compile`, `auth.principal`, `mcp.toolCall`, `ui.render`; fixed 32-byte CSPRNG `randomBytes` seam (never `IdPort` for preview tokens); fake foundation `EventBus` with a fake `editor-ui` review-owner responder that validates/clones `ReviewStageRequest`, returns deterministic `reviewId`s via fixed `IdPort` review sequence or canonical refusals (including queue full `OversizeInput`), and can inject unmatched/late/duplicate/malformed/timeout replies; internal bounded wait timer seam for `ReviewStageClient`; real `code-graph` parser for candidate/stable-ID cases; in-memory `LogSink`; trusted gate/context fixtures for `ChangeOrigin` (including explicit human routing), effective `reviewRequired`, D-20 window admin (Emerald Operator authority) vs MCP/agent authority (cross-component review actions owned by `editor-ui`/`mcp-contract`); preview-map-cleared/no-preview-reach-in fixture; forest snapshots for pane/diff; live Electron click row for UI parity and PWS-07/PWS-08 cross-component review flows. `review.expire`, pending->stale tombstone, late `ConflictError`, and approval conflict `ConflictError` are `editor-ui`/`gnosis-store`-owned and tested in their suites; RC tests assert it registers no committer and has no approval path. `Unauthenticated` bridge-fail-closed test uses fake store returning `Unauthenticated` with zero write (D-17/D-21/D-22).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
