import type {
  Authorship,
  ChangeOrigin,
  ClockPort,
  CorrelationContext,
  InvocationHandle,
  Outcome
} from './result.js'
import type { ReviewActingAgent } from './review.js'
import type { AgentFenceContext, AgentFencePolicySnapshot, AgentFenceRequestEnvelope, AgentFenceReviewBinding } from './agent-fence.js'
export type { AgentFenceContext, AgentFencePolicySnapshot, AgentFenceRequestEnvelope, AgentFenceReviewBinding } from './agent-fence.js'
import type { ApproveStagedDeletionInput, StagedDeletionReceipt } from './git.js'
export type { ApproveStagedDeletionInput, StagedDeletionReceipt } from './git.js'
export type { GraphNodeKind, OntologyNodeType, GnosisBaseNodeKind } from './canonical.js'
export type { OntologyAssignment } from './graph.js'

export interface OpenProjectInput { readonly projectId?: string; readonly name: string; readonly correlationId: string }
export interface ProjectHandle {
  readonly projectId: string
  readonly wikiId: string
  readonly manifestDocumentId: string
  readonly revision: number
  readonly name: string
}
export interface ProjectSummary {
  readonly projectId: string
  readonly name: string
  readonly wikiId: string
  readonly manifestDocumentId: string
  readonly revision: number
}
export interface FileSummary {
  readonly path: string
  readonly documentId: string
  readonly language: string
  readonly contentHash: string
  readonly revision: number
}
export interface FileDocumentView {
  readonly documentId: string
  readonly revision: number
  readonly title: string
  readonly tags: readonly string[]
  readonly graph: SourceFileGraph
  readonly contentHash: string
}
export interface DocumentNodeView {
  readonly documentId: string
  readonly revision: number
  readonly title: string
  readonly tags: readonly string[]
  readonly nodeId: string
  readonly kind: 'Content' | 'Fact' | 'Reference' | 'Community'
  readonly value: string | null
  readonly factKey?: string | null
  readonly target?: [string, string] | null
}
export interface CommitFileInput extends CorrelationContext {
  readonly documentId: string
  readonly baseRevision: number
  readonly graph: SourceFileGraph
  readonly title: string
  readonly tags: readonly string[]
  readonly expectedGraphHash?: string
}
export interface CommitReceipt {
  readonly documentId: string
  readonly revision: number
  readonly graphHash: string
  readonly commitToken?: string
}
export interface BatchOperation {
  readonly documentId: string
  readonly baseRevision: number
  readonly graph: SourceFileGraph
  readonly title: string
  readonly tags: readonly string[]
  readonly label?: string
}
export interface CommitBatchInput extends CorrelationContext {
  readonly operations: readonly BatchOperation[]
  readonly dryRun?: boolean
}
export interface BatchReceipt {
  readonly results: readonly { readonly documentId: string; readonly revision: number; readonly graphHash: string }[]
  readonly commitTokens: readonly string[]
  readonly cursor: string
  readonly valid: true
  readonly warnings?: readonly string[]
}
export interface DerivedDocumentView {
  readonly documentId: string
  readonly revision: number
  readonly title: string
  readonly tags: readonly string[]
  readonly payload: string
}
export interface ReviewApprovalBase {
  readonly reviewId: string
  readonly correlationId: string
}
export interface ApproveNewSourceDocumentInput extends ReviewApprovalBase {
  readonly projectId: string
  readonly path: string
  readonly language: string
  readonly graph: SourceFileGraph
  readonly title: string
  readonly tags: readonly string[]
  readonly manifestBaseRevision: number
}
export interface NewSourceDocumentReceipt {
  readonly documentId: string
  readonly revision: number
  readonly graphHash: string
  readonly manifestDocumentId: string
  readonly manifestRevision: number
  readonly status: 'created' | 'reconciled'
}
export interface RefactorStagedBatchApprovalOperation extends BatchOperation {
  readonly expectedGraphHash: string
}
export interface GitModifyStagedBatchApprovalOperation {
  readonly projectId: string
  readonly path: string
  readonly documentId: string
  readonly baseRevision: number
  readonly graph: SourceFileGraph
  readonly expectedGraphHash: string
  readonly candidateGraphHash: string
}
export type StagedBatchApprovalOperation = RefactorStagedBatchApprovalOperation | GitModifyStagedBatchApprovalOperation
export type ApproveStagedBatchInput =
  | (ReviewApprovalBase & { readonly candidateKind?: 'refactor-cascade'; readonly operations: readonly RefactorStagedBatchApprovalOperation[] })
  | (ReviewApprovalBase & { readonly candidateKind: 'git-import-modify'; readonly operations: readonly GitModifyStagedBatchApprovalOperation[] })
export interface ApprovePendingFactInput extends ReviewApprovalBase {
  readonly wikiId: string
  readonly documentId: string
  readonly factKey: string
  readonly value: string
  readonly citations: readonly FactCitation[]
  readonly homeDocumentId?: string
}
export interface ScanInput {
  readonly rootRef: string
  readonly correlationId: string
  readonly include?: readonly string[]
  readonly maxFiles?: number
}
export interface ImportFileRef { readonly path: string; readonly language: string; readonly size: number }
export interface ReadImportInput {
  readonly rootRef: string
  readonly path: string
  readonly correlationId: string
  readonly maxBytes?: number
}
export interface ImportFileBytes { readonly path: string; readonly language: string; readonly bytes: Uint8Array; readonly text: string }
export interface FsDeps { readonly maxFiles?: number }
export interface ProjectFsPort {
  scanImportRoot(input: ScanInput, deps?: FsDeps): Promise<Outcome<readonly ImportFileRef[]>>
  readImportFile(input: ReadImportInput, deps?: FsDeps): Promise<Outcome<ImportFileBytes>>
}
export interface CreateSourceDocumentInput extends CorrelationContext {
  readonly wikiId: string
  readonly projectId: string
  readonly path: string
}
export interface ListFilesInput extends CorrelationContext {
  readonly wikiId: string
}
export interface GetFileInput extends CorrelationContext {
  readonly documentId: string
}
export interface ChangeBatch {
  readonly cursor: string
  readonly events: readonly { readonly kind: string; readonly documentId: string; readonly revision: number }[]
  readonly resyncRequired?: boolean
}
export interface SubscribeInput extends CorrelationContext {
  readonly cursor?: string
  readonly limit?: number
}
export interface StoreQueryInput extends CorrelationContext {
  readonly query: string
  readonly mode: 'keyword' | 'vector' | 'hybrid'
  readonly topK: number
  readonly filters?: Record<string, unknown>
}
export interface StoreQueryResult {
  readonly hits: readonly { readonly documentId: string; readonly nodeId?: string; readonly score: number; readonly snippet?: string; readonly citation?: unknown }[]
  readonly degraded?: string
  readonly engine?: string
}
export interface FactCitation { readonly wikiId?: string; readonly documentId: string; readonly nodeId?: string }
export interface CreateFactInput extends CorrelationContext {
  readonly wikiId: string
  readonly documentId: string
  readonly factKey: string
  readonly value: string
  readonly citations: readonly FactCitation[]
  readonly homeDocumentId?: string
  readonly authorship: Authorship
}
export interface FactView {
  readonly documentId: string
  readonly wikiId?: string
  readonly nodeId?: string
  readonly factKey: string
  readonly value: string
  readonly revision: number
  readonly citations: readonly FactCitation[]
  readonly authorship: Authorship
  readonly updatedAt?: string
  readonly attestation?: unknown
}
export interface ReadFactsInput extends CorrelationContext {
  readonly wikiId: string
  readonly factKey?: string
  readonly prefix?: string
  readonly limit?: number
  readonly offset?: number
}
export interface WriteDerivedDocumentInput extends CorrelationContext {
  readonly wikiId: string
  readonly documentType: 'test-run'
  readonly title: string
  readonly tags: readonly string[]
  readonly payload: string
}
export interface ReadDerivedDocumentsInput extends CorrelationContext {
  readonly wikiId: string
  readonly documentType: 'test-run'
  readonly tags?: readonly string[]
  readonly limit?: number
  readonly offset?: number
}
export interface FencedProjectionLine { readonly lineId: string; readonly line: number; readonly text: string }
export interface FencedProjectionFragment { readonly fragmentId: string; readonly lineId: string; readonly line: number; readonly startColumn: number; readonly endColumn: number; readonly text: string; readonly kind: 'line' | 'signature' | 'signature-prefix' }
export interface FencedProjectionToken { readonly lineId: string; readonly line: number; readonly startColumn: number; readonly endColumn: number; readonly tokenKind: string; readonly text: string }
export interface FencedProjectionDeclarationHeader { readonly declarationId: string; readonly symbolId: string; readonly name: string; readonly declarationKind: string; readonly startLine: number; readonly startColumn: number; readonly endLine: number; readonly endColumn: number; readonly shape: 'one-line-prefix' | 'one-line-full' | 'multirow' }
export interface FencedProjectionView { readonly projection: 'fenced-graph-projection'; readonly nonAuthoritative: true; readonly sourceSchema: 'emerald-code-graph/1'; readonly documentId?: string; readonly revision?: number; readonly file: { readonly path: string; readonly language: string }; readonly mode: 'whole' | 'line-ranges' | 'declaration-signature'; readonly lines: readonly FencedProjectionLine[]; readonly fragments: readonly FencedProjectionFragment[]; readonly tokens: readonly FencedProjectionToken[]; readonly declarations: readonly FencedProjectionDeclarationHeader[]; readonly policyDigest: string; readonly fenceDigest?: string; readonly projectionHash: string }
export interface CodeStorePort {
  openProject(input: OpenProjectInput): Promise<Outcome<ProjectHandle>>
  getProject(input: { readonly projectId: string; readonly correlationId: string }): Promise<Outcome<ProjectHandle>>
  listProjects(input: { readonly correlationId: string }): Promise<Outcome<readonly ProjectSummary[]>>
  listFiles(input: ListFilesInput): Promise<Outcome<readonly FileSummary[]>>
  getFileDocument(input: GetFileInput): Promise<Outcome<FileDocumentView>>
  getFencedFileDocument?(input: GetFileInput): Promise<Outcome<FencedProjectionView>>
  getFileDocuments(input: { readonly documentIds: readonly string[]; readonly correlationId: string }): Promise<Outcome<readonly FileDocumentView[]>>
  readDocumentNode(input: { readonly documentId: string; readonly nodeId?: string; readonly wikiId?: string; readonly correlationId: string }): Promise<Outcome<DocumentNodeView>>
  createSourceDocument(input: CreateSourceDocumentInput): Promise<Outcome<{ readonly documentId: string; readonly revision: number; readonly status: 'created' | 'reconciled' }>>
  /** Optional compensating cleanup for an uncommitted orphan created by a failed import. */
  deleteSourceDocument?(input: { readonly documentId: string; readonly correlationId: string }): Promise<Outcome<true>>
  commitFile(input: CommitFileInput): Promise<Outcome<CommitReceipt>>
  commitBatch(input: CommitBatchInput): Promise<Outcome<BatchReceipt>>
  approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>>
  approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>>
  approveStagedDeletion(input: ApproveStagedDeletionInput): Promise<Outcome<StagedDeletionReceipt>>
  approvePendingFact(input: ApprovePendingFactInput): Promise<Outcome<FactView>>
  subscribeChanges(input: SubscribeInput): Promise<Outcome<ChangeBatch>>
  query(input: StoreQueryInput): Promise<Outcome<StoreQueryResult>>
  readFacts(input: ReadFactsInput): Promise<Outcome<readonly FactView[]>>
  createFact(input: CreateFactInput): Promise<Outcome<FactView>>
  writeDerivedDocument(input: WriteDerivedDocumentInput): Promise<Outcome<{ readonly documentId: string; readonly revision: number; readonly status: 'created' | 'reconciled'; readonly payloadSha256: string; readonly title: string; readonly tags: readonly string[] }>>
  readDerivedDocuments(input: ReadDerivedDocumentsInput): Promise<Outcome<{ readonly items: readonly DerivedDocumentView[]; readonly hasMore: boolean }>>
}
export type GraphDocumentType = 'project-manifest' | 'source-file' | 'test-run'
export type OriginalEol = 'lf' | 'crlf'
export type ResolutionState = 'resolved' | 'external' | 'unresolved'

export interface FileMeta {
  readonly path: string
  readonly language: string
  readonly contentHash: string
  readonly finalNewline: boolean
  readonly lineCount: number
  readonly originalEol: OriginalEol
  readonly adapterVersion: string
}
export interface FileRootPayload {
  readonly kind: 'file'
  readonly schema: 'emerald-code-graph/1'
  readonly path: string
  readonly language: string
  readonly finalNewline: boolean
  readonly lineCount: number
  readonly contentHash: string
  readonly blockCount: number
  readonly nextLocalId: number
  readonly originalEol: OriginalEol
  readonly adapterVersion: string
}
export interface ProjectManifestFile {
  readonly path: string
  readonly documentId: string
  readonly language: string
  readonly contentHash: string
  readonly revision: number
}
export interface ProjectRootPayload {
  readonly kind: 'project'
  readonly schema: 'emerald-code-graph/1'
  readonly projectId: string
  readonly name: string
  readonly files: readonly ProjectManifestFile[]
}
export interface FileRootNode { readonly id: 'f:root'; readonly value: FileRootPayload | ProjectRootPayload }
export interface BlockNode {
  readonly id: string
  readonly parentId: string
  readonly blockKind: string
  readonly name?: string
  readonly startLine: number
  readonly endLine: number
  readonly ordinalInParent: number
}
export interface LineNode { readonly id: string; readonly line: number; readonly text: string; readonly parentBlockId: string | null }
export interface SymbolRef { readonly documentId: string | null; readonly nodeId: string; readonly symbolId: string }
export interface DeclarationNode {
  readonly id: string
  readonly parentLine: string
  readonly declarationKind: string
  readonly name: string
  readonly symbolId: string
  readonly scopeBlockId: string
  readonly line: number
  readonly column: number
  readonly endColumn: number
  readonly exported: boolean
  readonly moduleSpecifier?: string
  readonly importedName?: string
  readonly importedColumn?: number
  readonly importedEndColumn?: number
}
export interface InvocationNode {
  readonly id: string
  readonly parentLine: string
  readonly invocationKind: string
  readonly name: string
  readonly scopeBlockId: string
  readonly line: number
  readonly column: number
  readonly endColumn: number
  readonly resolution: ResolutionState
  readonly target: SymbolRef | null
}
export interface NodeRef { readonly documentId: string | null; readonly nodeId: string }
export interface CodeRelation {
  readonly from: NodeRef
  readonly to: NodeRef
  readonly relationType: string
  readonly resolution: 'local' | 'cross-file'
}
export interface SourceFileGraph {
  readonly schema: 'emerald-code-graph/1'
  readonly documentType: GraphDocumentType
  readonly file: FileMeta
  readonly root: FileRootNode
  readonly blocks: readonly BlockNode[]
  readonly lines: readonly LineNode[]
  readonly declarations: readonly DeclarationNode[]
  readonly invocations: readonly InvocationNode[]
  readonly relations: readonly CodeRelation[]
}
export interface ValidatedGraph {
  readonly graph: SourceFileGraph
  readonly graphHash: string
  readonly nodeCount: number
  readonly edgeCount: number
}
export interface CompiledExport { readonly text: string; readonly sha256: string; readonly lineCount: number; readonly revision: number }
export interface SymbolEntry {
  readonly documentId: string
  readonly symbolId: string
  readonly nodeId: string
  readonly path: string
  readonly language: string
  readonly name: string
  readonly declarationKind: string
  readonly scopeBlockId: string
  readonly exported: boolean
  readonly line: number
  readonly column: number
}
export interface IndexDiagnostic {
  readonly documentId: string
  readonly nodeId: string
  readonly name: string
  readonly resolution: 'external' | 'unresolved' | 'ambiguous'
  readonly message: string
}
export interface SymbolIndex {
  readonly byDocument: Map<string, Map<string, SymbolEntry>>
  readonly byName: Map<string, SymbolEntry[]>
  readonly diagnostics: IndexDiagnostic[]
  readonly documentIdsByPath?: Readonly<Record<string, string>>
  readonly targets?: Map<string, SymbolRef>
  readonly relations?: readonly CodeRelation[]
}
export interface GnosisWireNode {
  readonly document_id: string
  readonly node_id: string
  readonly kind: 'Content'
  readonly value: string
  readonly fact_key: null
  readonly target: null
}
export interface GnosisWireCoordinate { readonly document_id: string; readonly node_id: string }
export interface GnosisWireEdge {
  readonly document_id: string
  readonly kind: string
  readonly from: GnosisWireCoordinate
  readonly to: GnosisWireCoordinate
  readonly relation_type?: string
  readonly state?: null
  readonly cross_wiki?: false
}
export interface GnosisGraphWire {
  readonly document_id: string
  readonly nodes: readonly GnosisWireNode[]
  readonly edges: readonly GnosisWireEdge[]
}
export type FaultPredicate = (point: string, context: { readonly correlationId: string; readonly operation: string }) => boolean
export interface ParserAdapterInput {
  readonly path: string
  readonly language: string
  readonly text: string
  readonly previousGraph?: SourceFileGraph
  readonly correlationId: string
}
export interface ParserPort {
  readonly language: string
  readonly adapterVersion: string
  parse(input: ParserAdapterInput, deps: { readonly clock: ClockPort; readonly fault?: FaultPredicate }): Promise<Outcome<SourceFileGraph>>
}
export interface ParserRegistry { resolve(language: string): ParserPort | undefined }
export interface ParseDeps { readonly clock: ClockPort; readonly fault?: FaultPredicate; readonly parsers?: ParserRegistry }
export interface ParseFileInput {
  readonly path: string
  readonly language: string
  readonly text: string
  readonly previousGraph?: SourceFileGraph
  readonly correlationId: string
}
export interface ValidateGraphInput {
  readonly graph: SourceFileGraph
  readonly correlationId: string
  readonly fault?: FaultPredicate
}
export interface CompileExportInput {
  readonly graph: SourceFileGraph
  readonly revision?: number
  readonly correlationId: string
  readonly fault?: FaultPredicate
}
export interface BuildIndexInput {
  readonly graphs: readonly SourceFileGraph[]
  readonly correlationId: string
  readonly documentIds: Readonly<Record<string, string>>
}
export interface EncodeGraphInput {
  readonly graph: SourceFileGraph
  readonly documentId: string
  readonly correlationId: string
}
export interface DecodeGraphInput {
  readonly documentId: string
  readonly graph: GnosisGraphWire
  readonly correlationId: string
}
export interface ScanInput {
  readonly rootRef: string
  readonly correlationId: string
  readonly include?: readonly string[]
  readonly maxFiles?: number
}
export interface ImportFileRef { readonly path: string; readonly language: string; readonly size: number }
export interface ReadImportInput {
  readonly rootRef: string
  readonly path: string
  readonly correlationId: string
  readonly maxBytes?: number
}
export interface ImportFileBytes { readonly path: string; readonly language: string; readonly bytes: Uint8Array; readonly text: string }
export interface FsDeps { readonly maxFiles?: number }
export interface CodeGraphPort {
  parseFile(input: ParseFileInput, deps: ParseDeps): Promise<Outcome<SourceFileGraph>>
  validateGraph(input: ValidateGraphInput): Outcome<ValidatedGraph>
  compileExport(input: CompileExportInput): Outcome<CompiledExport>
  buildSymbolIndex(input: BuildIndexInput): Outcome<SymbolIndex>
  encodeGnosisGraph(input: EncodeGraphInput): Outcome<GnosisGraphWire>
  decodeGnosisGraph(input: DecodeGraphInput): Outcome<SourceFileGraph>
}
export interface CodeExportPort {
  compileExport(input: { readonly documentId: string; readonly schema: 'emerald-code-graph/1'; readonly baseRevision?: number; readonly correlationId: string }): Promise<Outcome<CompiledExport>>
}
export interface EmbeddingPort {
  embed(input: { readonly texts: readonly string[]; readonly correlationId: string }): Promise<Outcome<{ readonly vectors: readonly (readonly number[])[]; readonly dimension: number; readonly providerId: string }>>
}
export interface AttributionCandidate {
  readonly documentId: string
  readonly nodeId?: string
  readonly score: number
  readonly citations: readonly FactCitation[]
}
export interface AttributionProposeInput extends CorrelationContext {
  readonly projectId: string
  readonly documentId: string
  readonly nodeId?: string
  readonly candidates?: readonly AttributionCandidate[]
}
export interface AttributionSearchInput extends CorrelationContext {
  readonly projectId: string
  readonly query: string
  readonly topK: number
}
export interface AttributionPort {
  proposeAttributions(input: AttributionProposeInput): Promise<Outcome<readonly AttributionCandidate[]>>
  search(input: AttributionSearchInput): Promise<Outcome<readonly AttributionCandidate[]>>
}
export interface TestRunInput extends CorrelationContext {
  readonly projectId: string
  readonly profileId: string
  readonly snapshotRef: string
}
export interface RawRunResult {
  readonly runToken: string
  readonly exitCode: number | null
  readonly tests: readonly unknown[]
  readonly stdoutSha256?: string
}
export interface RawLineTrace {
  readonly runToken: string
  readonly lines: readonly { readonly testId: string; readonly line: number; readonly count: number; readonly totalMs: number; readonly avgMs: number }[]
}
export interface TestRunnerPort {
  runTests(input: TestRunInput): Promise<Outcome<RawRunResult>>
  collectLineTrace(input: { readonly runToken: string; readonly correlationId: string }): Promise<Outcome<RawLineTrace>>
}

export interface ReviewGateMetadata {
  readonly policyEnabled: boolean
  readonly reviewGated: boolean
  readonly stageRequired: boolean
  readonly actingAgent: ReviewActingAgent
  readonly explicitHumanStaging: boolean
  readonly allowSameHumanApproval: boolean
  readonly appliesToActions: readonly ['approve', 'approve-all']
}
export interface ToolContext {
  readonly principal: string
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: string
  readonly sessionId?: string
  readonly origin: ChangeOrigin
  readonly review: ReviewGateMetadata
  readonly fence?: AgentFenceContext
  readonly invocation: InvocationHandle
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
export interface ToolInvocation {
  readonly tool: string
  readonly uiAction?: string
  readonly args: unknown
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly correlationId?: string
  readonly requestId?: string
  readonly requestFence?: AgentFenceRequestEnvelope
}
export interface ToolGate {
  readonly tool: string
  readonly entry: unknown
  readonly principal: unknown
  readonly actor: string
  readonly authorship: Authorship
  readonly roles: readonly string[]
  readonly kind: 'human' | 'agent'
  readonly transport: string
  readonly sessionId?: string
  readonly origin: ChangeOrigin
  readonly review: ReviewGateMetadata
  readonly fence?: AgentFenceContext
  readonly invocation: InvocationHandle
  readonly correlationId: string
  readonly requestId?: string
  readonly normalizedArgs: Readonly<Record<string, unknown>>
}
export interface PrincipalResolver {
  resolve(handle: InvocationHandle, ctx: { readonly tool: string; readonly uiAction?: string }): Outcome<unknown>
  resolveFence?(input: { readonly handle: InvocationHandle; readonly tool: string; readonly origin: ChangeOrigin; readonly snapshot: AgentFencePolicySnapshot | null; readonly requestEnvelope?: unknown; readonly rawRequestBytes?: number }): Outcome<AgentFenceContext>
}
export interface ModuleToolDeclaration {
  readonly moduleName: string
  readonly tools: readonly unknown[]
  readonly uiActions?: readonly unknown[]
  readonly mcpEntries?: readonly unknown[]
}
export interface DeclaredModule {
  readonly moduleName: string
  readonly tools: readonly unknown[]
  readonly mcpEntries: readonly unknown[]
}
export interface ToolCatalogPort {
  declare(input: ModuleToolDeclaration): Outcome<DeclaredModule>
  validate(input: ToolInvocation): Outcome<ToolGate>
  invoke(input: ToolInvocation): Promise<Outcome<ToolOutcome>>
}

