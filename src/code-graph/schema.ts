import { CONTRACTS } from '../shared/emerald/canonical.js'
import type { ClockPort, Outcome } from '../shared/emerald/result.js'

export const CODE_GRAPH_SCHEMA = 'emerald-code-graph/1' as const
export const DOCUMENT_TYPES = CONTRACTS.codeGraph.documentTypes as readonly GraphDocumentType[]
export const BLOCK_KINDS: readonly string[] = CONTRACTS.codeGraph.blockKinds as readonly string[]
export const DECLARATION_KINDS: readonly string[] = CONTRACTS.codeGraph.declarationKinds as readonly string[]
export const INVOCATION_KINDS: readonly string[] = CONTRACTS.codeGraph.invocationKinds as readonly string[]
export const RELATION_TYPES: readonly string[] = CONTRACTS.codeGraph.relationTypes as readonly string[]
export const STRUCTURAL_EDGES: readonly string[] = CONTRACTS.codeGraph.structuralEdges as readonly string[]
export const REFERENCE_EDGES: readonly string[] = CONTRACTS.codeGraph.referenceEdges as readonly string[]
export const ONTOLOGY_NODE_TYPES: readonly string[] = CONTRACTS.codeGraph.gnosisOntology.nodeTypes as readonly string[]
export const ONTOLOGY_BASE_KIND = CONTRACTS.codeGraph.gnosisOntology.fileRootBuiltInKind as 'Content'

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
  readonly schema: typeof CODE_GRAPH_SCHEMA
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
  readonly schema: typeof CODE_GRAPH_SCHEMA
  readonly projectId: string
  readonly name: string
  readonly files: readonly ProjectManifestFile[]
}

export interface FileRootNode {
  readonly id: 'f:root'
  readonly value: FileRootPayload | ProjectRootPayload
}
export interface ProjectRootNode {
  readonly id: 'f:root'
  readonly value: ProjectRootPayload
}
export function isFileRootPayload(value: unknown): value is FileRootPayload {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'file'
}

export interface BlockNode {
  readonly id: string
  readonly parentId: string
  readonly blockKind: string
  readonly name?: string
  readonly startLine: number
  readonly endLine: number
  readonly ordinalInParent: number
}

export interface LineNode {
  readonly id: string
  readonly line: number
  readonly text: string
  readonly parentBlockId: string | null
}

export interface SymbolRef {
  readonly documentId: string | null
  readonly nodeId: string
  readonly symbolId: string
}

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

export interface NodeRef {
  readonly documentId: string | null
  readonly nodeId: string
}

export interface CodeRelation {
  readonly from: NodeRef
  readonly to: NodeRef
  readonly relationType: string
  readonly resolution: 'local' | 'cross-file'
}

export interface SourceFileGraph {
  readonly schema: typeof CODE_GRAPH_SCHEMA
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

export interface CompiledExport {
  readonly text: string
  readonly sha256: string
  readonly lineCount: number
  readonly revision: number
}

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
  readonly kind: typeof ONTOLOGY_BASE_KIND
  readonly value: string
  readonly fact_key: null
  readonly target: null
}

export interface GnosisWireCoordinate {
  readonly document_id: string
  readonly node_id: string
}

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

export interface ParserAdapterInput {
  readonly path: string
  readonly language: string
  readonly text: string
  readonly previousGraph?: SourceFileGraph
  readonly correlationId: string
}

export type FaultPredicate = (point: string, context: { readonly correlationId: string; readonly operation: string }) => boolean

export interface ParseDeps {
  readonly clock: ClockPort
  readonly fault?: FaultPredicate
  readonly parsers?: ParserRegistry
}

export interface ParserPort {
  readonly language: string
  readonly adapterVersion: string
  parse(input: ParserAdapterInput, deps: { readonly clock: ClockPort; readonly fault?: FaultPredicate }): Promise<Outcome<SourceFileGraph>>
}

export interface ParserRegistry {
  resolve(language: string): ParserPort | undefined
}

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

export interface ImportFileRef {
  readonly path: string
  readonly language: string
  readonly size: number
}

export interface ReadImportInput {
  readonly rootRef: string
  readonly path: string
  readonly correlationId: string
  readonly maxBytes?: number
}

export interface ImportFileBytes {
  readonly path: string
  readonly language: string
  readonly bytes: Uint8Array
  readonly text: string
}

export interface FsDeps {
  readonly maxFiles?: number
}

export interface GraphEnvelope<T> {
  readonly ok: boolean
  readonly value?: T
}
