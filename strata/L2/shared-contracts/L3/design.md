# Shared Contracts — L3 Design

- **Subdivision:** `shared-contracts` · **Status:** DRAFT.
- **Boundaries:** pure TypeScript library only. No filesystem, network, storage, UI, or provider implementation.
- **Rulings applied:** `Ruled decision D-04`, `Ruled decision D-07`, `Ruled decision D-09`, `Ruled decision D-10`, `Ruled decision D-12`, `Ruled decision D-17`, `Ruled decision D-18`, `Ruled decision D-19`, `Ruled decision D-20`, `Ruled decision D-21`, `Ruled decision D-22`, `Ruled decision D-23`, `Ruled decision D-24`.

## 1. Planned signatures

```ts
export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }
export const ok: <T>(value: T) => Outcome<T>
export const refuse: (name: RefusalName, ctx: CorrelationContext, extra?: { subject?: string; field?: string; detail?: string }) => Outcome<never>

export type IdKind = 'document' | 'project' | 'correlation' | 'request' | 'preview' | 'review'
export const ID_KINDS: readonly IdKind[]
export interface ClockPort { now(): string }
export interface IdPort { mint(kind: IdKind): string }
export interface IdSequence {
  readonly document: readonly string[]
  readonly project: readonly string[]
  readonly correlation: readonly string[]
  readonly request: readonly string[]
  readonly preview: readonly string[]
  readonly review: readonly string[]
}

export type Authorship = 'Agent' | 'Operator' | 'User'
// Canonical single table (source: canonical contracts.authorshipMapping; no duplicated prose):
// roles is foundation role set {admin,user,guest}; precedence admin>user>guest; operator is NOT a signed foundation role
// agent/[]/stdio|http->Agent (kind=agent; roles empty; non-empty roles refused; mutation allowed)
// human/admin/stdio|window|http->Operator (mutation allowed)
// human/user/http|window->User (mutation allowed)
// human/guest/http|window->User (read-only; guest mutation refused)
// omitted combination -> tool gate NotAuthorized / bridge Unauthenticated
export function mapAuthorship(principal: { kind: 'human' | 'agent'; roles: readonly string[]; transport: string }): Outcome<Authorship>

export interface TransportContext {
  principal: string                 // from foundation/mcp-contract gate, never business args
  authorship: Authorship            // derived from signed principal claims via mapAuthorship
  origin: ChangeOrigin              // trusted transport/proposal lineage; never business args
  roles: readonly string[]          // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  kind: 'human' | 'agent'
  transport: string
  sessionId?: string                // live session id; required for window review authority
  correlationId: string
  requestId?: string
  actor?: string
}
export interface CorrelationContext {
  correlationId: string
  requestId?: string
  actor?: string
}
export interface InvocationHandle { readonly opaque: unique symbol } // D-21 Option A: foundation-minted per call; never renderer-constructed/serialized/logged
export interface ServiceRequestOptions { readonly invocation: InvocationHandle } // host mints signed capability + injects auth headers
export interface CapabilityClaims { // D-21 Option A host-signed per-call capability payload
  readonly v: 1
  readonly aud: string
  readonly scope: string
  readonly sub: string
  readonly module: string
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string       // live foundation session id (1..128), distinct from sub, revoked with session; required for window review authority; omitted for non-session http/agent
  readonly iat: number              // integer Unix epoch ms; bridge requires iat <= now + 30000 (old iat accepted until exp)
  readonly exp: number              // integer Unix epoch ms; 0 < exp-iat <= 300000; exp > now strict
  readonly jti: string
  readonly kid: string
}
export type BridgeControlMessage = // D-22 Option A / FR-FOUNDATION-01 closed control channel (canonical contracts.controlChannel)
  | { readonly seq: number; readonly op: 'provisionKey'; readonly kid: string; readonly alg: 'Ed25519'; readonly publicKey: string; readonly notBefore: string; readonly notAfter?: string }
  | { readonly seq: number; readonly op: 'overlapKey'; readonly kid: string; readonly overlapUntil: string }
  | { readonly seq: number; readonly op: 'retireKey'; readonly kid: string }
  | { readonly seq: number; readonly op: 'revoke'; readonly subject: { readonly kind: 'principal' | 'session' | 'module' | 'jti'; readonly value: string }; readonly at: string; readonly retainUntil: string; readonly reason?: string }
  | { readonly seq: number; readonly op: 'policyUpdate'; readonly policyDigest: string; readonly audience: string; readonly scope: string; readonly allowedModules: readonly string[]; readonly keyIdRef: string }
  | { readonly seq: number; readonly op: 'controlAuth'; readonly capability: string }
export interface BridgeControlAck { readonly seq: number; readonly applied: boolean; readonly error?: string }
export interface ControlCapabilityClaims { // separate closed control schema; not a module capability
  readonly v: 1
  readonly typ: 'control'
  readonly aud: 'provident-control'
  readonly scope: 'service-control'
  readonly sub: 'host'
  readonly connNonce: string        // 32 lowercase hex, bridge-issued one-time per connection
  readonly iat: number
  readonly exp: number
  readonly jti: string
  readonly kid: string
}

export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
export const AI_TIER_ORDER: readonly AiTier[] // canonical order: none < non-generative < non-code < full
export function validateAiTier(value: unknown, ctx: CorrelationContext): Outcome<AiTier>
export function requireAiTier(configured: unknown, required: AiTier | null | undefined, ctx: CorrelationContext): Outcome<true>

export type ChangeOrigin = 'llm' | 'mcp' | 'human'
export function validateChangeOrigin(value: unknown, ctx: CorrelationContext): Outcome<ChangeOrigin>
export function shouldStageForReview(policy: ReviewPolicy, origin: ChangeOrigin, tool: string): Outcome<boolean>

export type PendingReviewStatus = 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
export type ReviewAction = 'approve' | 'revise' | 'reject'
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export type ReviewFilterField = 'agent' | 'tool' | 'subdirectory' | 'origin' | 'targetDocument' | 'status' | 'timeRange' | 'metadataSearch'
export type ReviewMetadataField = 'reviewId' | 'origin' | 'agent' | 'tool' | 'documentId' | 'path' | 'status' | 'createdAt'
export type ReviewEventName = 'emerald.review.staged' | 'emerald.review.approved' | 'emerald.review.rejected' | 'emerald.review.revise' | 'emerald.review.comment'
export type ReviewStageEventName = 'emerald.review.stageRequest' | 'emerald.review.stageReply'
export const REVIEW_EVENT_NAMES: readonly ReviewEventName[]
export const REVIEW_STAGE_EVENT_NAMES: readonly ReviewStageEventName[]
export interface ReviewHighlightRange { startLine: number; endLine: number }
export interface ReviewHighlight { documentId: string; path?: string; ranges: ReviewHighlightRange[] }
export interface ReviewTarget {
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
  reviewId: string                   // ^rev-[a-f0-9]{16,64}$ from IdPort.mint('review')/IdSequence.review; never authority
  projectId: string                  // validated project context; bulk ordering key with reviewId
  origin: ChangeOrigin               // llm/mcp gated; human only when explicitly routed
  actingAgent: ReviewActingAgent     // trusted transport/gate context, never args
  target: ReviewTarget[]
  candidateChange: unknown | null    // non-authoritative; bounded by MAX_GRAPH_PAYLOAD_BYTES; null on stale tombstone
  createdAt: string
  expiresAt: string                  // required; <= createdAt + MAX_PENDING_REVIEW_AGE_MS
  status: PendingReviewStatus
}
export interface ReviewStageResult { status: 'review-required'; reviewId: string; highlights: ReviewHighlight[]; targets: ReviewTarget[] }
export interface ReviewStageRequest { // payload of emerald.review.stageRequest (D-23)
  projectId: string
  origin: ChangeOrigin
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  candidateChange: unknown           // bounded by MAX_GRAPH_PAYLOAD_BYTES; no authority mutation
  createdAt: string
  expiresAt: string
  correlationId: string
  requestId?: string
}
export interface ReviewStageSuccessReply { // payload of emerald.review.stageReply success
  ok: true
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlight[]
  targets: ReviewTarget[]
  expiresAt: string
  correlationId: string
  requestId?: string
}
export interface ReviewStageRefusalReply { // payload of emerald.review.stageReply refusal
  ok: false
  status: 'refused'
  refusal: Refusal
  correlationId: string
  requestId?: string
}
export type ReviewStageReply = ReviewStageSuccessReply | ReviewStageRefusalReply
export interface ReviewFilter {
  agent?: string
  tool?: string
  subdirectory?: string
  origin?: ChangeOrigin             // includes 'human' for explicit routing/filtering
  targetDocument?: string
  status?: 'pending' | 'stale'
  timeRange?: { from?: string; to?: string }
  metadataSearch?: string
}
export interface ReviewBulkSnapshot { filter: ReviewFilter; reviewIdSnapshot: string[]; expectedCount: number }
export interface ReviewComment {
  reviewId: string
  action: ReviewAction
  comment: string                   // redacted event/log copy, <= MAX_LOG_DETAIL_CHARS
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  at: string
}
export interface ReviewAgentFeedback {
  reviewId: string
  action: ReviewAction
  comment?: string                  // bounded intact feedback <= MAX_REVIEW_COMMENT_CHARS
  retryRequested: boolean
  target: ReviewTarget[]
  at: string
}
export interface TrustedCallerContext {
  transport: string                  // D-20: 'window' only for review actions
  roles: readonly string[]           // D-20: foundation role set includes 'admin' (Emerald Operator authority; operator is not a signed foundation role)
  kind: 'human' | 'agent'            // D-20: review actions require 'human'
  origin: ChangeOrigin               // D-20: 'human' only for review actions
  principal: string
  sessionId?: string                 // live window session; missing -> SessionRequired
  correlationId: string
  requestId?: string
}
export interface ReviewToolAuthority {
  tools: readonly ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk']
  group: 'emerald-review'
  allowedTransports: readonly ['window']
  allowedRoles: readonly ['admin']
  mcpExposed: false
  selfApprovalDenied: true
  refusal: 'NotAuthorized' | 'SessionRequired'
}
export interface ReviewPolicy {
  setting: 'reviewRequired'
  configuredBy: string
  appliesToOrigins: readonly ['llm', 'mcp']
  gatedTools: readonly string[]
  actions: readonly ReviewAction[]
  silentWithoutComment: readonly ReviewAction[]
  alwaysNotifyAgent: readonly ReviewAction[]
  commentLoggedAsEvent: true
  commentReturnedToAgent: true
  noAuthorityMutationBeforeApprove: true
  queuePane: {
    id: 'pane-emerald-review'
    lists: string
    filters: readonly ReviewFilterField[]
    filterNodes: Readonly<Record<ReviewFilterField | 'chips', string>>
    bulkActions: readonly ReviewBulkAction[]
    bulkComment: string
    bulkApproveAtomicity: string
    emptyState: string
    filterSemantics: { combine: 'AND'; chips: true; matchCount: true; searchScope: string }
    bulkScope: {
      appliesTo: string
      requestCarries: readonly ['filter', 'reviewIdSnapshot', 'expectedCount']
      hiddenItemsIncluded: false
      changedSetRefusal: 'ConflictError'
      zeroMatches: string
      snapshotRevalidation: string
      approvalAtomicity: string
      staleFilterRule: string
      orderingKey: 'projectId asc, reviewId asc'
    }
  }
  reviewActions: ReviewToolAuthority
  commentPolicy: {
    maxCharsKey: 'MAX_REVIEW_COMMENT_CHARS'
    logEvent: 'emerald.review.comment'
    loggedRedacted: true
    agentFeedbackIntactWithinBound: true
    metadataSearchAllowList: readonly ReviewMetadataField[]
  }
  pendingStore: {
    owner: 'editor-ui'
    kind: string
    limits: readonly ['MAX_PENDING_REVIEWS', 'MAX_PENDING_REVIEW_AGE_MS', 'MAX_REVIEW_COMMENT_CHARS']
    reviewIdPattern: string
    expiryRequired: true
    queueFullRefusal: 'OversizeInput'
    expiryLifecycle: {
      transition: 'pending -> stale'
      candidateCleared: true
      tombstoneRetainedUntil: 'pruning/withdraw'
      pendingFilterExcludesStale: true
      lateActionRefusal: 'ConflictError'
    }
  }
  changeOrigin: { type: ChangeOrigin; source: string; neverFromArgs: true }
  noPriorState: { supported: true; stagingCreatesAuthority: false; approveUsesAtomicImport: string }
  stagedRefactor: { holdsCandidateGraphsInPendingReview: true; previewConsumedAtStage: true; approvalRevalidatesBaseRevisionAndHashes: true; expiryBoundToReview: true }
  stagingTransport: 'event-bus (correlated request/reply)'
  approvalCommitter: 'editor-ui review action handler -> gnosis-store approveStagedBatch (sole staged approval path; RC registers no committer)'
  reviewEventTypes: { stageRequest: 'emerald.review.stageRequest'; stageReply: 'emerald.review.stageReply' }
  events: readonly ReviewEventName[]
  designStatus: string
  enabled?: boolean                 // runtime operator snapshot; absent = enabled
}
export function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateReviewTarget(value: unknown, ctx: CorrelationContext): Outcome<ReviewTarget>
export function validateReviewStageResult(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageResult>
export function validateReviewStageRequest(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageRequest>
export function validateReviewStageReply(value: unknown, ctx: CorrelationContext, expected?: { correlationId: string; requestId?: string }): Outcome<ReviewStageReply>
export function validateReviewComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined>
export function validateReviewFilter(value: unknown, ctx: CorrelationContext): Outcome<ReviewFilter>
export function validateReviewBulkSnapshot(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkSnapshot>
export function requireReviewActionAuthority(caller: TrustedCallerContext, action: ReviewAction | ReviewBulkAction, actingAgentPrincipalId?: string): Outcome<true>
export function redactReviewCommentForLog(comment: string): string
export function buildReviewAgentFeedback(input: { review: PendingReview; action: ReviewAction; comment?: string; at: string }): Outcome<ReviewAgentFeedback | null>
export function buildReviewHighlights(targets: ReviewTarget[]): Outcome<ReviewHighlight[]>

export type FieldSpec =
  | { type: 'string'|'boolean'|'number'; required?: boolean; min?: number; max?: number; pattern?: RegExp; enum?: readonly string[] }
  | { type: 'object'; required?: boolean; fields: ClosedSchema }
  | { type: 'array'; required?: boolean; items: FieldSpec; minItems?: number; maxItems?: number }
  | { type: 'union'; required?: boolean; discriminator: string; variants: Record<string, ClosedSchema> }
export type ClosedSchema = Record<string, FieldSpec>
export function validateClosedObject<T>(schema: ClosedSchema, input: unknown, ctx: CorrelationContext): Outcome<T>
export function validateId(kind: IdKind | 'symbol' | 'node', value: unknown, ctx: CorrelationContext): Outcome<string>
export function validateProjectPath(value: unknown, ctx: CorrelationContext): Outcome<string>
export function parseStructuredValue(value: string, ctx: CorrelationContext): Outcome<unknown>
export function canonicalJsonStringify(value: unknown, ctx: CorrelationContext): Outcome<string>

export interface LogSink { write(record: LogRecord): void }
export function redactDetail(value: unknown, maxChars: number): string
export function emitRefusal(sink: LogSink, subsystem: SubsystemName, event: string, operation: string, refusal: Refusal, clock: ClockPort, extra?: { requestId?: string; actor?: string }): void
export function emitInfo(sink: LogSink, subsystem: SubsystemName, event: string, operation: string, ctx: CorrelationContext, clock: ClockPort, extra?: { subject?: string; detail?: string }): void

export type GraphNodeKind = 'File' | 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type OntologyNodeType = 'Block' | 'Line' | 'Declaration' | 'Invocation'
export type GnosisBaseNodeKind = 'Content' | 'Fact' | 'Reference' | 'Community'
export interface OntologyAssignment {
  documentId: string
  nodeId: string
  type: OntologyNodeType            // annotation only; never node.kind / edge.kind
}
export interface CompiledExport {
  text: string
  sha256: string
  lineCount: number
  revision: number
}

export interface SaveFileInput {
  correlationId: string             // internal port request; explicit correlation parameter (D-18)
  projectId: string
  path: string
  baseRevision: number
  operations: EditOperation[]
}
export interface ToolInvocation {
  tool: string
  uiAction?: string
  args: unknown                              // closed business object; never authority/transport fields
  invocation: InvocationHandle              // D-21 trusted foundation handle; never renderer-constructed
  origin: ChangeOrigin                      // supplied by transport/gate lineage, never inside args
  correlationId?: string                    // supplied by transport/gate, never inside args
  requestId?: string
}
export interface CodeStorePort {
  openProject(input: OpenProjectInput): Promise<Outcome<ProjectHandle>>
  getProject(input: { projectId: string; correlationId: string }): Promise<Outcome<ProjectHandle>>
  listProjects(input: { correlationId: string }): Promise<Outcome<ProjectSummary[]>>
  listFiles(input: ListFilesInput): Promise<Outcome<FileSummary[]>>
  getFileDocument(input: GetFileInput): Promise<Outcome<FileDocumentView>>
  getFileDocuments(input: { documentIds: string[]; correlationId: string }): Promise<Outcome<FileDocumentView[]>>
  readDocumentNode(input: { documentId: string; nodeId?: string; correlationId: string }): Promise<Outcome<DocumentNodeView>>
  createSourceDocument(input: CreateSourceDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled' }>>
  deleteSourceDocument(input: { documentId: string; correlationId: string }): Promise<Outcome<true>> // optional compensation for an uncommitted failed-import orphan
  approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>>
  approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>>
  approvePendingFact(input: ApprovePendingFactInput): Promise<Outcome<FactView>>
  commitFile(input: CommitFileInput): Promise<Outcome<CommitReceipt>>
  commitBatch(input: CommitBatchInput): Promise<Outcome<BatchReceipt>>
  subscribeChanges(input: SubscribeInput): Promise<Outcome<ChangeBatch>>
  query(input: StoreQueryInput): Promise<Outcome<StoreQueryResult>>
  readFacts(input: { wikiId: string; factKey?: string; prefix?: string; limit?: number; correlationId: string }): Promise<Outcome<FactView[]>>
  createFact(input: CreateFactInput): Promise<Outcome<FactView>>
  writeDerivedDocument(input: WriteDerivedDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled'; payloadSha256: string; title: string; tags: string[] }>>
  readDerivedDocuments(input: ReadDerivedDocumentsInput): Promise<Outcome<{ items: DerivedDocumentView[]; hasMore: boolean }>>
}
export interface CodeGraphPort {
  parseFile(input: ParseFileInput, deps: ParseDeps): Promise<Outcome<SourceFileGraph>>
  validateGraph(input: ValidateGraphInput): Outcome<ValidatedGraph>
  compileExport(input: CompileExportInput): Outcome<CompiledExport>
  buildSymbolIndex(input: BuildIndexInput): Outcome<SymbolIndex>
  encodeGnosisGraph(input: EncodeGraphInput): Outcome<GnosisGraphWire>
  decodeGnosisGraph(input: DecodeGraphInput): Outcome<SourceFileGraph>
}
export interface ProjectFsPort {
  scanImportRoot(input: ScanInput, deps?: FsDeps): Promise<Outcome<ImportFileRef[]>>
  readImportFile(input: ReadImportInput, deps?: FsDeps): Promise<Outcome<ImportFileBytes>>
}
export interface CodeExportPort {
  compileExport(input: { documentId: string; schema: 'emerald-code-graph/1'; baseRevision?: number; correlationId: string }): Promise<Outcome<CompiledExport>>
}
export interface EmbeddingPort { embed(input: { texts: string[]; correlationId: string }): Promise<Outcome<{ vectors: number[][]; dimension: number; providerId: string }>> }
export interface AttributionPort {
  proposeAttributions(input: AttributionProposeInput): Promise<Outcome<AttributionCandidate[]>>
  search(input: AttributionSearchInput): Promise<Outcome<AttributionCandidate[]>>
}
export interface TestRunnerPort {
  runTests(input: TestRunInput): Promise<Outcome<RawRunResult>>
  collectLineTrace(input: { runToken: string; correlationId: string }): Promise<Outcome<RawLineTrace>>
}
export interface ReviewGateMetadata {
  readonly policyEnabled: boolean
  readonly reviewGated: boolean
  readonly stageRequired: boolean
  readonly actingAgent: ReviewActingAgent
}
export interface ToolContext {
  readonly principal: string
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string
  readonly origin: ChangeOrigin     // trusted transport/lineage; never from business args
  readonly review: ReviewGateMetadata
  readonly correlationId: string
  readonly requestId?: string
  readonly tool: string
  readonly uiAction?: string
  readonly at: string
}
export interface ToolOutcome<T = unknown> {
  readonly tool: string
  readonly data: T
  readonly mutates: boolean
  readonly correlationId: string
  readonly requestId?: string
  readonly at: string
}
export interface ToolGate {
  readonly tool: string
  readonly entry: unknown
  readonly principal: unknown
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[] // foundation role set subset of admin|user|guest; precedence admin>user>guest; operator not signed
  readonly kind: 'human' | 'agent'
  readonly transport: string       // trusted origin axis: stdio|http|window (window is an origin, not a network transport)
  readonly sessionId?: string
  readonly origin: ChangeOrigin     // trusted transport/lineage; never from business args
  readonly review: ReviewGateMetadata
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}
export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { tool: string; uiAction?: string }): Outcome<unknown>
}
export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}
```

Additional port request/response types are declared in `ports.ts`; every operation takes `CorrelationContext` or explicit correlation parameters and returns `Outcome<T>` or `Promise<Outcome<T>>`. The port operation sets are exactly those in canonical `contracts.json` `providerPorts`; a mismatch is a contract defect, not a local extension. D-12 `ParserPort` is owned by `code-graph` and consumed by separate language adapter modules; it is not invented as a new shared-contracts provider port here.

## 2. State and invariants

- Library is stateless; `ClockPort`/`IdPort` are injected dependencies.
- Canonical name sets are frozen at module evaluation; unknown name use is a `SchemaMismatch` bootstrap refusal.
- Validation order (aligned to L3 guide): (1) principal/authority/AI tier, (2) plain-object/closed-key shape, (3) field types, (4) limits, (5) Unicode/encoding/path syntax, (6) JSON forbidden keys/duplicates and graph/wire semantics, (7) pattern/enum/semantic state, (8) return normalized value.
- **D-09 AI tiers:** `AI_TIER_ORDER` is `['none','non-generative','non-code','full']`. `validateAiTier` rejects non-string with `InvalidArgument` and unknown string with `ValueOutOfRange`; `requireAiTier(configured, required, ctx)` returns `ok(true)` when `required` is null/undefined or `rank(configured) >= rank(required)`, otherwise `AiTierDenied` (`subject` = tool name, `field` = `minAiTier`, detail redacted). No tier bypasses citations, gates, previews, or graph authority; no background automatic writes.
- **D-17/D-18/D-21/D-22 transport and capability:** `TransportContext` (`principal`, `authorship`, `origin`, `roles`, `kind`, `transport`, `sessionId?`, `correlationId`, `requestId?`, `actor?`) is supplied by the trusted gate and kept separate from business `args`. Closed business-args schemas reject `principal`, `correlationId`, `requestId`, `actor`, `origin`, `actingAgent`, `authority`, `action` as `UnknownField`. D-21 Option A: the foundation mints opaque `InvocationHandle` per tool/action call from authenticated transport/session/principal/roles/kind/correlation; `ToolInvocation.invocation` and `PrincipalResolver.resolve` consume it; modules pass `ServiceRequestOptions { invocation }` on service requests; the host mints short-lived signed `CapabilityClaims` (`v:1`, `aud`, `scope`, `sub`, `module`, `roles`, `kind`, `transport`, `sessionId?`, `iat`, `exp`, `jti`, `kid`; `exp <= iat + 300 s`) and injects auth/module/correlation headers. Bridge verifies signature/`kid`, `aud`/`scope`, module allowlist, route roles/transport, time predicates `0<exp-iat<=300000`, `exp>now` strict, `iat<=now+30000`, expiry, `jti` replay, and revocation, then derives `Authorship` only via `mapAuthorship`. D-22 Option A: authenticated host→bridge control channel carries `BridgeControlMessage` key publish/rotation overlap/retire and principal/session/module/`jti` revocation; deactivation/logout revokes immediately; key retirement overlap is enforced; invalid/unavailable control state fails closed. Missing/forged/expired/replayed/revoked capability -> `Unauthenticated` with zero engine call/mutation; missing/forged handle -> `NotAuthorized`/`SessionRequired`; bridge body/args `caller`, `actor`, `authorship` overrides -> `UnknownField`. Internal port request types carry explicit `correlationId` parameters.  `InvocationHandle` is delivered as an additive second handler argument `handler(args, invocation)` (not mutable `ctx`) with per-call registration/consumption at settle; listener/delivery or client-half `ctx.call` without an active window-session handle is refused. Policy snapshot is per-service and panel/IPC-approved; module manifests declare the closed request member `capability: {audience, scope, keyIdRef}` (supervisor request carries only those three fields; extra capability/manifest policy fields refused) and `keyIdRef` is a stable key-ring id; control channel uses OS-private spawned pipes with separate log pipes and bidirectional `controlHello`/`controlAuth` mutual authentication (external service: mutually authenticated loopback socket). Foundation real refusals map `service-config-malformed`/`service-lifecycle-malformed` -> `SchemaMismatch` and `approval-required`/`service-approval-required` -> `ApprovalRequired`.
- `validateProjectPath` accepts only relative POSIX paths with non-empty segments and no `.`/`..`/backslash/NUL/control/trailing-space; realpath containment is **not** claimed here (owned by `code-graph`).
- `canonicalJsonStringify` sorts object keys recursively, rejects arrays with holes, non-finite numbers, `undefined`/function/symbol values, and objects with non-plain prototypes; output has no whitespace. Arrays preserve order.
- `parseStructuredValue` uses a duplicate-key-detecting JSON parser, then walks values and rejects `__proto__`, `constructor`, `prototype` keys and nesting depth over `MAX_BLOCK_DEPTH`; failure returns `InvalidArgument` with JSON pointer in `field` and no raw value.
- `emitRefusal` chooses canonical `logLevel`; `detail` is redacted and truncated, `subject`/`field` bounded; required fields always present. It never throws; if sink throws, the call is contained (logged nowhere, no crash) — tests assert sink failure is contained.
- Redaction drops forbidden keys recursively, masks bearer/token/cookie/password-like substrings, and masks host-path shapes (POSIX/Windows absolute paths, home/temp roots, drive paths) to `<redacted-path>`. Boundaries must pass structured detail strings from a small canonical vocabulary (or ids/hashes) rather than raw exception messages; filesystem/provider exceptions are mapped centrally before logging (`InternalError`/named refusal with generic detail). A sink/client never receives a raw host path or stack. D-17 capability/authorization headers are always dropped/redacted.
- **D-04 graph/wire:** source-file graphs use one Gnosis document per file plus project manifest and derived auxiliary documents (`project-manifest`, `source-file`, `test-run` document types). Base wire nodes have `GnosisBaseNodeKind` (`Content`/`Fact`/`Reference`/`Community`); `OntologyNodeType` (`Block`/`Line`/`Declaration`/`Invocation`) is capital-first and assigned only via ontology instances in declare order (`POST /ontology/types` -> `/ontology/properties` -> `/ontology/constraints` -> `/ontology/instances`), never written into `Node.kind` or `Edge.kind`. Node IDs are stable local identities per canonical grammar. Unresolved/external invocations retain `resolution: 'unresolved' | 'external'` with `target: null` and never a fake `Link`; unresolved validation returns `UnresolvedReference`.
- **D-07 export:** `CompiledExport` is `{ text, sha256, lineCount, revision }`; interim `CodeGraphPort.compileExport` compiles deterministically in Emerald. future Gnosis wiki-specific compile spec (not accepted) adoption through canonical `CodeExportPort.compileExport` keeps the same shape and the Emerald compiler as verifier/oracle, with no second authority. Invalid graph export -> `ExportFailed`; save-receipt digest mismatch -> `ExportMismatch`.
- **D-10 test runner:** `TestRunnerPort` serves the distinct `emerald-tests` foundation module Option A (constrained OS-sandboxed child-process runner, Node/V8 precise coverage + sampling + reporter hook, deterministic Gnosis snapshot, validated derived `test-run`); no source rewriting. Trace validation maps to `CoverageDataInvalid`. Language-specific test instrumentation adapters are separate modules using the same port/trace contract.
- **D-12 language adapters:** `parseFile` first accepts TypeScript/JavaScript; unregistered language returns `UnsupportedLanguage`. Alternate language adapters are separate foundation modules registering through `ParserPort`; `code-graph` core has no per-language branches.
- **D-19 review staging and unified shapes:** `ChangeOrigin = 'llm' | 'mcp' | 'human'` is validated with `validateChangeOrigin` (non-string -> `InvalidArgument`, unknown value -> `ValueOutOfRange`) and is trusted context only. `PendingReview.origin`/`ReviewFilter.origin`/`ReviewStageRequest.origin` use this unified union including `human`; `ReviewPolicy.appliesToOrigins` stays `llm`/`mcp`, and `human` stages only on explicit trusted owner routing. `shouldStageForReview(policy, origin, tool)` returns `ok(true)` only when the policy setting is enabled, `origin` is in canonical `appliesToOrigins` (`llm`/`mcp`) unless an explicit human route is supplied by the owning handler, and `tool` is in canonical `gatedTools`; read-only/preview/test tools and `human` direct edits return `ok(false)`. Unified `ReviewTarget` (`documentId`, `path?`, `baseRevision`, `graphHash`, `candidateGraphHash`, `highlightRanges: ReviewHighlightRange[]`, `priorState: 'existing' | 'absent'`), `ReviewHighlight` (`documentId`, `path?`, `ranges: ReviewHighlightRange[]`; `buildReviewHighlights(targets)` derives it), and `ReviewStageResult` (`status:'review-required'`, `reviewId`, `highlights`, `targets`) replace diverging per-component target/highlight shapes. `PendingReview` validation enforces `reviewId` pattern, `projectId`, `origin`, `actingAgent`, non-empty `target`, bounded `candidateChange` or `null` stale tombstone (`MAX_GRAPH_PAYLOAD_BYTES` while pending), `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, and canonical `status`. Queue count is capped by `MAX_PENDING_REVIEWS` (full -> `OversizeInput`); `reviewId` comes from `IdPort.mint('review')`/`IdSequence.review` (deterministic in tests) and is never authority. Expiry or approval conflict transitions `pending -> stale`, clears `candidateChange` to `null`, retains a bounded metadata tombstone until pruning/withdraw, the default pending filter excludes stale, and late actions refuse `ConflictError` with zero authority mutation. Staging creates no authority (`createSourceDocument`/`createFact`/`commitFile`/`commitBatch` are not called); `priorState: 'absent'` Approve uses the project-locked atomic create+commit+manifest path only at Approve; Reject/Revise delete nothing in authority.
- **D-20 review action authority:** `requireReviewActionAuthority(caller, action, actingAgentPrincipalId?)` enforces an authenticated window admin (Emerald Operator authority) human session (`transport === 'window'`, `roles` includes `admin` (operator is Emerald authority label, not signed role), `kind === 'human'`, `origin === 'human'`, live `sessionId`; missing session -> `SessionRequired`, other transport/roles/kind/origin -> `NotAuthorized`) and denies self-approval when `caller.principal === actingAgentPrincipalId` (`NotAuthorized`). It covers `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, and `emerald.review.bulk`; business args carrying `origin`, `actingAgent`, `authority`, or `action` are `UnknownField`. Review action args are closed: individual tools take `reviewId` + optional `comment`; bulk takes `bulkAction` + `filter` + `reviewIdSnapshot` + `expectedCount` + optional `comment`. `ReviewFilter` is closed and AND-combined (canonical fields only incl `origin: ChangeOrigin`; `subdirectory` via `validateProjectPath` -> `PathInvalid`; `timeRange` ISO with `from <= to`; `metadataSearch` <= `MAX_SEARCH_QUERY_CHARS` over canonical `metadataSearchAllowList` only, never source text); canonical layout provides filter/chip nodes (`targetDocument`, `timeRange`, `chips`). `ReviewBulkSnapshot` requires valid unique reviewIds, `expectedCount === reviewIdSnapshot.length`, non-empty dispatch, and length <= `MAX_PENDING_REVIEWS`; processing order is `projectId asc, reviewId asc` within project-grouped atomic batches; changed matching set is `ConflictError` with zero mutation; hidden items are never acted on; zero matches disables bulk buttons.
- **D-23 event-bus staging:** `validateReviewStageRequest` validates closed `ReviewStageRequest` payloads for `emerald.review.stageRequest` (`projectId`, `origin`, `actingAgent`, non-empty `target[]`, bounded `candidateChange`, `createdAt`, required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, `correlationId`, optional `requestId`; no `reviewId`/`status`/`approver` keys). `validateReviewStageReply` validates closed `ReviewStageReply` payloads for `emerald.review.stageReply`: success (`ok:true`, `status:'review-required'`, valid `reviewId`, `expiresAt`, `highlights`, `targets`, matching `correlationId`/`requestId`) or refusal (`ok:false`, `status:'refused'`, canonical `Refusal`, matching correlation); `validateReviewStageResult` validates the gated-tool result shape. `editor-ui` is the sole review owner and emits `emerald.review.staged`; staging modules send the request over the foundation event bus only. No `ReviewStorePort`/`ReviewStagingBoundary`/review provider port or sibling import exists; malformed/uncorrelated stage events refuse without staging/authority mutation.
- **D-24 sole approver:** `editor-ui` review action handler is the sole staged-review approver and invokes `CodeStorePort.approveStagedBatch` to revalidate base revisions/graph hashes and commit one atomic batch; `refactor-cascade` registers no committer, consumes its preview token at staging, and never commits approved reviews. Review-approval conflict/stale returns canonical `ConflictError` and marks the review `stale` tombstone (candidate cleared, metadata retained, no overwrite); direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
- **D-19 comment boundary:** `validateReviewComment` accepts absent/empty as `undefined`; non-empty string must be <= `MAX_REVIEW_COMMENT_CHARS` (`OversizeInput`); non-string/oversize/control-only misuse is `InvalidArgument`/`OversizeInput`. `redactReviewCommentForLog(comment)` masks secrets/tokens/cookies/capabilities/source-body/host-path shapes and bounds to `MAX_LOG_DETAIL_CHARS`; it is the only source for the `ReviewComment` event/log copy. `buildReviewAgentFeedback` returns `null` for Approve/Reject without comment, returns `retryRequested: true` for Revise (comment optional), and otherwise returns the intact comment within `MAX_REVIEW_COMMENT_CHARS`; it never uses the redacted log copy. Canonical lifecycle event names are `emerald.review.staged`, `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment`; canonical stage transport event names are `emerald.review.stageRequest` and `emerald.review.stageReply`; unknown event/action/policy/stage-event name is `SchemaMismatch`.

## 3. Validation order and refusal mapping

| Step | Check | Refusal |
|---|---|---|
| 1 | authority/AI tier: unauthenticated context/capability (signature/`kid`/`aud`/`scope`/module/roles/transport/time-predicate/expiry/`jti`/revocation), below `minAiTier`, disallowed role/group/handle, transport/override key in business args | `Unauthenticated` / `AiTierDenied` / `NotAuthorized` / `SessionRequired` / `ToolGroupDisabled` / `UnknownField` |
| 2 | not plain object / missing required / extra key | `InvalidArgument` / `MissingField` / `UnknownField` |
| 3 | wrong type / invalid enum | `InvalidArgument` / `ValueOutOfRange` |
| 4 | size/count/depth/range exceeded | `OversizeInput` / `ValueOutOfRange` |
| 5 | invalid id/path/unicode | `InvalidArgument` / `PathInvalid` |
| 6 | invalid structured JSON / forbidden keys / ontology token in `kind` / unresolved reference | `InvalidArgument` / `ValueOutOfRange` / `GraphInvalid` / `UnresolvedReference` |
| 7 | semantic pattern / language / document type | `InvalidArgument` / `UnsupportedLanguage` / `ValueOutOfRange` |
| 8 | export post-condition | `ExportFailed` / `ExportMismatch` |
| 9 | review action authority (D-20): missing/invalid window session, wrong transport/roles/kind/origin, self-approval; forbidden review args keys | `SessionRequired` / `NotAuthorized` / `UnknownField` |
| 10 | review id/comment/filter/snapshot/expiry bounds and shapes; `pending -> stale` tombstone late action, changed snapshot, or approval stale/conflict after validation in handler | `InvalidArgument` / `MissingField` / `ValueOutOfRange` / `OversizeInput` / `PathInvalid` / `ConflictError` |
| 11 | D-23 stage request/reply closed shape, bounds, correlation match, canonical event names; D-24 sole approver/`approveStagedBatch` precondition stale/conflict | `InvalidArgument` / `MissingField` / `UnknownField` / `ValueOutOfRange` / `OversizeInput` / `SchemaMismatch` / `ConflictError` (direct refactor apply maps stale to `CascadePlanStale`) |

Refusals at any step return before any caller mutation; this library performs no mutation at all. Review staging runs only after step 1 (including AI tier) succeeds, is sent as a correlated `emerald.review.stageRequest` over the event bus, and never mutates authority; review action state changes occur only after D-20 authority and shape/limit validation succeed. Review filters and bulk snapshots are validated with the same closed-object/limit rules before any handler applies them; bulk processing order is deterministic `projectId asc, reviewId asc`. D-24 approval only commits through `editor-ui` handler -> `CodeStorePort.approveStagedBatch`; no `refactor-cascade` committer exists.

## 4. Log contract

Record emitted on each refusal by the owning boundary through `emitRefusal`: `level` (from canonical refusal), `subsystem`, `event`, `operation`, `refusal`, `correlationId`, `at`, plus `subject`, `field`, `detail`, `requestId`, `actor` when present. `detail` bounded to `MAX_LOG_DETAIL_CHARS` after redaction. Never log secrets/tokens/cookies/capabilities/authorization headers, request bodies, source text, raw host paths, or stack traces. `InternalError` detail is at most "internal failure" plus correlation id. Refusals added by rulings use canonical metadata: `AiTierDenied` (`warn`), `Unauthenticated` (`warn`), `UnknownField` (`warn`), `UnsupportedLanguage` (`warn`), `UnresolvedReference` (`warn`), `ExportFailed` (`error`), `ExportMismatch` (`error`), `SessionRequired` (`warn`), `NotAuthorized` (`warn`), `ConflictError` (`warn`), `InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid` (`warn`).

Review events follow the structured-log schema: `emerald.review.staged` (`{reviewId, origin, actor, tool, targets, highlights}`, no source text/secret), `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, and `emerald.review.comment` (`{reviewId, action, comment, actingAgent, target, at}`). For a non-empty comment on any action, the event/log copy is produced by `redactReviewCommentForLog` (secrets/tokens/cookies/capabilities/source bodies masked or omitted; secret-shaped substrings and host paths redacted; bounded to `MAX_LOG_DETAIL_CHARS`). The acting agent feedback path is separate (`ReviewAgentFeedback`) and carries the comment intact within `MAX_REVIEW_COMMENT_CHARS`; it is never populated from the redacted log copy. Approve/Reject without comment emit no `emerald.review.comment` and no agent feedback; Revise always emits an agent retry ping (`retryRequested: true`) with comment only when supplied. Review refusal logs use the trusted `correlationId`, never echo comment or source content in `detail`, and drop all forbidden log keys. Event-bus stage transport events `emerald.review.stageRequest`/`emerald.review.stageReply` carry closed validated payloads with correlation ids only on the private bus; their logs/refusal records never include raw candidate source, capability material, tokens, cookies, or raw host paths (bounded candidate bytes are transported on the bus, never logged). D-21/D-22 capability/control-channel values are always redacted and never included in `subject`/`detail`.

## 5. Happy and malformed behavior

- Happy: normalized copies returned; input never mutated; deterministic canonical JSON; valid AI tier at/above `minAiTier` passes; valid `TransportContext`/`InvocationHandle`/`ServiceRequestOptions` separate from business args pass; valid signed `CapabilityClaims` and authenticated `BridgeControlMessage` key/revocation lifecycle pass with `Authorship` derived via `mapAuthorship`; D-04 wire round-trip keeps base kinds and ontology annotations separate; D-07 export result shape valid; D-10/D-12 ports accept declared test/language contracts; D-19/D-20/D-23/D-24 review fixtures produce valid `PendingReview`/`ReviewTarget`/`ReviewHighlight`/`ReviewStageResult`/`ReviewStageRequest`/`ReviewStageReply`/`ReviewFilter`/`ReviewBulkSnapshot`/`ReviewComment`/`ReviewAgentFeedback` with trusted `ChangeOrigin` (incl `human` route), `IdSequence.review`, window admin (Emerald Operator authority) human authority, event-bus correlated staging creates zero authority, `pending -> stale` tombstone retains metadata with `candidateChange: null` and refuses late actions `ConflictError`, D-24 approval only through `approveStagedBatch`, comment log copy redacted/bounded and agent feedback intact/bounded, and review policy/events match canonical JSON.
- Malformed: no throw; refusal with correlation id; canonical log emitted once by caller; no partial normalized output; `AiTierDenied`/`Unauthenticated`/`UnknownField`/`UnsupportedLanguage`/`UnresolvedReference`/`ExportMismatch` returned without mutation or engine call; malformed/expired/replayed/revoked capability or control-channel state -> `Unauthenticated` zero engine call; review malformed inputs return `UnknownField`/`InvalidArgument`/`MissingField`/`ValueOutOfRange`/`OversizeInput`/`PathInvalid`/`SessionRequired`/`NotAuthorized`/`ConflictError`/`SchemaMismatch` with no review/authority state change and no secret/source leakage; malformed/uncorrelated stage request/reply never stages and never mutates authority.
- Relevant vectors: `AV-01`, `AV-02`, `AV-05`, `AV-08`, `AV-09`, `AV-10`, `AV-11`, `AV-13`, `AV-14`, `AV-16`, `AV-17`.

## 6. Dependencies

Consumes only canonical JSON. No sibling modules.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
