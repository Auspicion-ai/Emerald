# Code Graph — L3 Design

- **Subdivision:** `code-graph` · **Status:** DRAFT.
- **Ruled decisions:** D-04 (per-file Gnosis docs, custom ontology types, stable local IDs, unresolved/external representation), D-07 (export compiler location; Gnosis rejected export request interim), D-10 (test-run snapshot interface), D-12 (ParserPort/language slice), D-17 (no Gnosis transport in this library; FR-FOUNDATION-01 boundary), D-30 / FR-EMERALD-02 (agent work fences: insertion-stable anchor identity, signature spans, fenced read projection, section edit validation helpers), D-31 / FR-EMERALD-03 (Git management pane: worktree-to-candidate composition over existing `CodeGraphPort`, exact export-vs-worktree comparison, export byte oracle reuse, fenced Git read projection reuse, no write API/new port operation).

## 1. Planned signatures

```ts
export interface SourceFileGraph { schema: 'emerald-code-graph/1'; documentType: GraphDocumentType; file: FileMeta; root: FileRootNode; blocks: BlockNode[]; lines: LineNode[]; declarations: DeclarationNode[]; invocations: InvocationNode[]; relations: CodeRelation[] }
export interface ValidatedGraph { graph: SourceFileGraph; graphHash: string; nodeCount: number; edgeCount: number }
export interface CompiledExport { text: string; sha256: string; lineCount: number; revision: number }
export interface SymbolIndex { byDocument: Map<string, Map<string, SymbolEntry>>; byName: Map<string, SymbolEntry[]>; diagnostics: IndexDiagnostic[] }

export interface ParserAdapterInput { path: string; language: string; text: string; previousGraph?: SourceFileGraph; correlationId: string }
export interface ParserPort { readonly language: string; readonly adapterVersion: string; parse(input: ParserAdapterInput, deps: ParseDeps): Promise<Outcome<SourceFileGraph>> }
export interface ParserRegistry { resolve(language: string): ParserPort | undefined }
export interface ParseDeps { clock: ClockPort; fault?: FaultPredicate; parsers?: ParserRegistry }
export function createParserRegistry(adapters: readonly ParserPort[]): Outcome<ParserRegistry>
export function parseFile(input: ParseFileInput, deps: ParseDeps): Promise<Outcome<SourceFileGraph>>
export function validateGraph(input: ValidateGraphInput): Outcome<ValidatedGraph>
export function compileExport(input: CompileExportInput): Outcome<CompiledExport>
export function buildSymbolIndex(input: BuildIndexInput): Outcome<SymbolIndex>
export function encodeGnosisGraph(input: EncodeGraphInput): Outcome<GnosisGraphWire>
export function decodeGnosisGraph(input: DecodeGraphInput): Outcome<SourceFileGraph>
export function scanImportRoot(input: ScanInput, deps: FsDeps): Promise<Outcome<ImportFileRef[]>>
export function readImportFile(input: ReadImportInput, deps: FsDeps): Promise<Outcome<ImportFileBytes>>

// D-30 pure fence helpers (public exports, NOT CodeGraphPort operations)
export interface FenceLineRange { startLine: number; endLine: number }
export interface DeclarationSignatureSelector { nodeId?: string; declarationId?: string; symbolId?: string; name?: string; scopeBlockId?: string }
export interface FenceReadScope { kind: 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'; ranges?: readonly FenceLineRange[]; declarations?: readonly DeclarationSignatureSelector[] }
export interface FencedSignatureFragment { lineId: string; line: number; startColumn: number; endColumn: number; text: string }
export interface ResolvedSignatureSpan { declarationId: string; symbolId: string; scopeBlockId: string; name: string; declarationKind: string; startLine: number; startColumn: number; endLine: number; endColumn: number; shape: 'one-line-prefix' | 'one-line-full' | 'multirow'; fragments: readonly FencedSignatureFragment[] }
export interface ResolveSignaturesInput { graph: SourceFileGraph; selectors: readonly DeclarationSignatureSelector[]; correlationId: string }
export function resolveDeclarationSignatures(input: ResolveSignaturesInput): Outcome<ResolvedSignatureSpan[]>

export interface FencedLineFragment { lineId: string; line: number; text: string }
export interface FencedFragment { fragmentId: string; lineId: string; line: number; startColumn: number; endColumn: number; text: string; kind: 'line' | 'signature' | 'signature-prefix' }
export interface FencedToken { lineId: string; line: number; startColumn: number; endColumn: number; tokenKind: 'identifier' | 'keyword' | 'punctuator' | 'literal' | 'comment'; text: string }
export interface FencedDeclarationHeader { declarationId: string; symbolId: string; name: string; declarationKind: string; startLine: number; startColumn: number; endLine: number; endColumn: number; shape: 'one-line-prefix' | 'one-line-full' | 'multirow' }
export interface FencedGraphProjection { projection: 'fenced-graph-projection'; nonAuthoritative: true; sourceSchema: 'emerald-code-graph/1'; file: { path: string; language: string }; mode: 'whole' | 'line-ranges' | 'declaration-signature'; lines: readonly FencedLineFragment[]; fragments: readonly FencedFragment[]; tokens: readonly FencedToken[]; declarations: readonly FencedDeclarationHeader[]; policyDigest: string; projectionHash: string }
export interface ProjectFencedReadInput { graph: SourceFileGraph; scope: FenceReadScope; policyDigest: string; correlationId: string; requestId?: string }
export function projectFencedRead(input: ProjectFencedReadInput): Outcome<FencedGraphProjection>

export interface FenceSectionAnchor { nodeId: string; textSha256: string }
export interface FenceSection { start: FenceSectionAnchor; end: FenceSectionAnchor }
export interface SectionEditTraceEntry { operationId: string; sequence: number; sectionIndex: number; baseGraphHash: string; resultGraphHash: string; beforeAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }; afterAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }; lineDelta: number }
export interface ValidateFencedSectionEditInput { baseGraph: SourceFileGraph; baseRevision?: number; expectedBaseGraphHash: string; expectedBaseRevision?: number; candidateGraph: SourceFileGraph; sections: readonly FenceSection[]; editTrace: readonly SectionEditTraceEntry[]; allowEolChange?: boolean; allowFinalNewlineChange?: boolean; correlationId: string; requestId?: string }
export interface ValidatedFencedSectionEdit { ok: true; baseGraphHash: string; candidateGraphHash: string; sections: readonly { index: number; startNodeId: string; endNodeId: string; startLine: number; endLine: number }[]; changedLines: { removed: readonly string[]; inserted: readonly string[]; replaced: readonly string[] }; editTraceDigest: string }
export function validateFencedSectionEdit(input: ValidateFencedSectionEditInput): Outcome<ValidatedFencedSectionEdit>

// internal pure alignment helper (also used by fence-section validation)
export interface LineAlignmentResult {
  matches: readonly { previousLineId: string; candidateLineNodeId: string; line: number }[]
  ambiguousLineIds: readonly string[]
  candidateIdByLine: number[]                 // candidate line number -> assigned node id
}
export function alignLineIdentity(previousLines: readonly LineNode[], candidateLines: readonly { line: number; text: string; blockScopeKey: string }[]): LineAlignmentResult

// D-31 pure worktree sync composition helpers (public exports, NOT CodeGraphPort operations)
export interface WorktreeTextComparison {
  classification: 'unchanged' | 'modified'
  reason: 'identical' | 'eol-only' | 'final-newline-only' | 'eol-and-final-newline' | 'content'
  worktreeOriginalEol: 'lf' | 'crlf'
  worktreeFinalNewline: boolean
}
export interface CompareWorktreeTextInput { compiled: CompiledExport; worktreeText: string; correlationId: string }
export function compareWorktreeText(input: CompareWorktreeTextInput): Outcome<WorktreeTextComparison>

export interface ComposeWorktreeCandidateInput {
  path: string
  text: string
  language?: string
  previousGraph?: SourceFileGraph
  revision?: number
  correlationId: string
}
export interface WorktreeCandidate {
  path: string
  candidateKind: 'add' | 'modify'
  graph: SourceFileGraph
  compiled: CompiledExport
  originalEol: 'lf' | 'crlf'
  finalNewline: boolean
  contentHash: string
}
export function resolveLanguageForProjectPath(path: string): string | undefined
export function composeWorktreeCandidate(input: ComposeWorktreeCandidateInput, deps: ParseDeps): Promise<Outcome<WorktreeCandidate>>
```

`ParserPort` is the declared adapter extension point (D-12): the built-in TS/JS default adapter is the default registry entry; alternate language adapters are separate foundation modules that supply a `ParserPort`; `code-graph` core has no per-language branches. `createParserRegistry` refuses a duplicate language with `InvalidArgument`; `parseFile` resolves through the registry and returns `UnsupportedLanguage` when absent.

**D-30 public surface decision:** the fence helpers are pure public module exports (`resolveDeclarationSignatures`, `projectFencedRead`, `validateFencedSectionEdit`), consumed by owning handlers and the `gnosis-store` bridge. They are **not** new `CodeGraphPort` operations and no new provider port is added (canonical `agentFence.enforcement.noNewProviderPort`; D-05 canonical provider-port set unchanged). Adding existing-port operations would require shared-contracts + canonical `contracts.json` reconciliation and is not recommended/not part of D-30. Fence input types structurally mirror canonical `contracts.json.agentFence.policySchema` closed rule members and the shared-contracts exported fence types (`AgentFenceLineRange`, `AgentFenceLineAnchor`, `AgentFenceSection`, `AgentFenceDeclarationSelector` with canonical `nodeId?`/`symbolId?`/`name?`, plus helper alias `declarationId` and `scopeBlockId` extension); `shared-contracts` owns the fence schema/validation/intersection/digest/predicates and supplies already-resolved effective rule values + opaque `policyDigest`. Implementation should alias to the shared-contracts types where possible; selector count bound `MAX_FENCE_RANGES` matches shared-contracts and canonical `appliesTo` wording (line ranges, anchor pairs, declaration selectors).

**D-31 public surface decision:** `resolveLanguageForProjectPath`, `compareWorktreeText`, and `composeWorktreeCandidate` are pure public module exports (`language.ts`, `worktree-sync.ts`), **not** new `CodeGraphPort` operations; the canonical operation set stays exactly `parseFile`, `validateGraph`, `compileExport`, `buildSymbolIndex`, `encodeGnosisGraph`, `decodeGnosisGraph` and no new provider port is added. `git-management` owns `GitPort`/worktree jail/profile/read boundary/review staging and passes raw decoded text + committed `previousGraph`; shared-contracts owns Git sync transport DTOs; code-graph owns deterministic per-file composition/comparison over existing operations and `projectFencedRead`. Helper types are closed local structural types mapping to existing `SourceFileGraph`/`CompiledExport`; no disk/Git/Store/network/process access and no write API.

## 2. Internal structures, ontology mapping, and state

No mutable shared state except an injected read-only parser adapter registry. There is **no** cross-call realpath cache: every scan/read revalidates containment through a no-follow descriptor/path walk (INV-CG-6). Parsing creates a new graph object; validation returns a normalized copy (arrays sorted by canonical order) and never mutates input. Fence helpers hold no cache, no policy state, no authority: each call recomputes from validated graphs and closed inputs; no result is persisted. D-31 worktree helpers also hold no cache/state, perform no disk/Git/Store/network/process access, have no write API, and recompute solely from closed inputs + injected parser/clock/fault seams; worktree text is passed raw (no pre-normalization) so `contentHash`/`originalEol`/`finalNewline` are deterministic.

Node types (all ids are stable local ids matching `^[1-9][0-9]{0,8}$`; positions live in values):
- `FileRootNode { id:'f:root', value: FileRootPayload & { nextLocalId: number; adapterVersion: string } }`
- `BlockNode { id:'b:<local-id>', parentId, blockKind, name?, startLine, endLine, ordinalInParent, textRange }`
- `LineNode { id:'l:<local-id>', line, text, parentBlockId|null }`
- `DeclarationNode { id:'d:<local-id>', parentLine, declarationKind, name, symbolId:'sym:<local-id>', scopeBlockId, line, column, endColumn, exported }`
- `InvocationNode { id:'i:<local-id>', parentLine, invocationKind, name, scopeBlockId, line, column, endColumn, resolution:'resolved'|'external'|'unresolved', target: SymbolRef|null }`
- `CodeRelation { from: NodeRef; to: NodeRef; relationType: RelationType; resolution: 'local'|'cross-file' }` (endpoints always exist; unresolved/external invocations emit no relation or Link edge)

**Ontology mapping (D-04):** the logical node types map to custom Gnosis ontology annotations `Block`, `Line`, `Declaration`, `Invocation`; the file root has no custom ontology type. Canonical `codeGraph.gnosisOntology` governs name/property grammar, reserved names (Gnosis ontology registry is the source of truth), per-engine-store (global) registry scope, and route order (`POST /ontology/types`, `/ontology/properties`, `/ontology/constraints`, `/ontology/instances`); declarations are capital-first alphanumeric, properties snake_case. All encoded graph nodes stay built-in `Node.kind:'Content'` and all edges stay built-in Gnosis edge kinds; custom ontology names are never written into `Node.kind`/`Edge.kind` and are rejected there on decode. Ontology type/property/constraint declaration, idempotent per-store setup/repair, and instance assignment are derived metadata owned by `gnosis-store`; code-graph derives only the logical type mapping and never calls ontology routes or holds a Gnosis token (D-17).

**Import declarations and relations:** an `import` declaration carries `moduleSpecifier` (the module specifier string preserved from source) on its structured payload; import name is the declaration `name`. The `imports`/`exports` relations are coarse declaration -> file root (`f:root`) relations; cross-file target resolution to module-exported symbols is performed deterministically in `buildSymbolIndex` using `moduleSpecifier` + project-relative path matching (never name-only guessing). `buildSymbolIndex` requires an explicit `documentIds` mapping `{project-relative path -> Gnosis documentId}`; document identity is never path-derived.

**Invariants:** root/line/declaration/invocation node ids unique; line numbers contiguous 1..N; every line has one owner; block ranges valid and nested; declaration/invocation columns within its line; relation endpoints exist in same graph or carry `target.documentId`; canonical ordering. **Stable IDs (D-04 + D-30):** fresh parse assigns deterministic local IDs in source order; with `previousGraph`, unchanged blocks, lines, declarations, and invocations keep their previous IDs, new IDs are minted after the root `nextLocalId` watermark, and removed IDs are never reused. Line IDs follow the §9 insertion-stable alignment: lines inserted/removed/replaced strictly inside a section between anchors X/Y preserve X/Y's line-node IDs; duplicates follow the deterministic tie-break and ambiguous previous line ids are reported in `ambiguousLineIds` and fail closed at fenced section validation (`AgentFenceDenied`), never by numeric-line fallback. Line/column positions never enter IDs. **Unresolved/external (D-04):** `resolution:'unresolved'|'external'` with `target:null` is valid payload state; validate/encode/decode preserve it and fabricate no Link/Relation edge; `UnresolvedReference` is raised by the consuming project reference validation/cascade boundary when a rename/apply needs every same-name reference resolved. **Fence invariants:** `projectFencedRead` never returns a holed `SourceFileGraph` and never includes disallowed text/names/relations/targets/whole-file hashes/hidden counts; `validateFencedSectionEdit` never accepts out-of-section changes, anchor mutation, or partial multi-op candidates.

## 3. Validation order and refusal contract

`parseFile`:
1. closed-input shape/type (`InvalidArgument`/`MissingField`/`UnknownField`), correlation id, path validation (`PathInvalid`); if `previousGraph` is supplied, validate it first (`GraphInvalid`/`SchemaMismatch`), leaving input untouched.
2. language registry lookup (`ParserRegistry`, default built-in TS/JS) -> `UnsupportedLanguage`; delegate to the resolved `ParserPort`.
3. byte size > `MAX_SOURCE_FILE_BYTES` -> `FileTooLarge`; line count > `MAX_SOURCE_FILE_LINES` -> `OversizeInput`; line length > `MAX_LINE_LENGTH_CHARS` -> `OversizeInput`.
4. strict UTF-8/text well-formedness -> `ParseFailed`; source NUL/control characters are allowed as text but are never treated as terminators by the parser.
5. tokenize/parse with timeout checks (`ParseTimeout`), depth guard (`MAX_BLOCK_DEPTH` -> `OversizeInput`), block count (`MAX_BLOCKS_PER_FILE` -> `OversizeInput`), parse error -> `ParseFailed`; fault seams `parser.tokenize`/`parser.timeout`.
6. post-build structural validation (`GraphInvalid`/`GraphTooLarge`); with `previousGraph`, reconcile unchanged block/line/declaration/invocation IDs via the D-30 insertion-stable line alignment (mint new IDs after `nextLocalId`, never reuse removed IDs, track `ambiguousLineIds` deterministically without failing ordinary duplicates); no partial graph returned.

`createParserRegistry`: closed-input adapter shape (`InvalidArgument`/`MissingField`), duplicate language id -> `InvalidArgument`; no mutation of the supplied adapter list.

`validateGraph` checks schema (`SchemaMismatch`), closed shape/types (`InvalidArgument`/`MissingField`/`UnknownField`), limits (`GraphTooLarge`/`OversizeInput`), structure (`GraphInvalid`), canonical JSON values (`InvalidArgument`), and single-graph relation endpoints (`GraphInvalid` when a local endpoint is missing/malformed; cross-file source must be local with non-null target documentId; target document/node existence is verified at the project manifest/symbol-index/cascade boundary). `resolution:'unresolved'|'external'` invocations with `target:null` are valid and are not refused; no `UnresolvedReference` is raised by single-graph validation (that refusal belongs to the consuming project reference/cascade boundary). On any refusal, input untouched.

`compileExport`:
1. `validateGraph` (refuse corresponding names; no output).
2. lines 1..N unique and ordered; join `\n`; append final newline iff metadata; UTF-8 byte length > `MAX_EXPORT_BYTES` -> `OversizeInput`.
3. SHA-256 hex of bytes; unexpected exception -> `ExportFailed`; no stack/detail leak. This is the D-07 interim deterministic compiler and permanent verifier/oracle for the future Gnosis wiki-specific compile spec (not accepted); it never reads disk or calls Gnosis.

`encodeGnosisGraph`: validate graph + documentId non-empty; count limits against `MAX_NODES_PER_GRAPH`/`MAX_EDGES_PER_GRAPH`; canonical JSON payload byte size `MAX_GRAPH_PAYLOAD_BYTES`; build built-in `Content` nodes, sentinels, `DocChild`, `NextSection`, built-in `Relation` edges; never put custom ontology names in `Node.kind`/`Edge.kind`; emit no `Link`/`Relation` edge for unresolved/external targets; ontology annotations/instances are derived metadata assigned by `gnosis-store`, never a second authority. Return canonical wire; any failure returns refusal, no wire.

`decodeGnosisGraph`: wire shape -> `GraphInvalid`/`InvalidArgument`; sentinel counts -> `GraphInvalid`; unknown/custom node or edge kind (including `Block`/`Line`/`Declaration`/`Invocation` in `Node.kind`/`Edge.kind`) -> `GraphInvalid`; unknown node value -> `GraphInvalid`/`SchemaMismatch`; prototype keys/duplicate JSON keys -> `InvalidArgument`; limits -> `GraphTooLarge`/`OversizeInput`; reconstruct graph preserving stable local IDs and unresolved/external `resolution`/`target:null` with no fabricated edge.

`buildSymbolIndex`: validate every graph first; duplicate local symbol ids -> `GraphInvalid`; duplicate visible name/scope -> `AmbiguousSymbol`; explicit unresolved/external invocations stay `target:null` with `resolution` preserved and appear in diagnostics; deterministic sort; no heuristic or fabricated relation. Project reference validation refusing `UnresolvedReference` before rename/apply (D-04) is enforced by the consuming cascade/plan boundary over this index and decoded graphs; the D-10 snapshot path uses `decodeGnosisGraph`/`validateGraph`/`compileExport` with no writes or source mutation.

`resolveDeclarationSignatures` (D-30):
1. closed input shape/types (`InvalidArgument`/`MissingField`/`UnknownField`); correlationId; `selectors` non-empty closed array, each selector non-empty closed object with canonical shared-contracts `nodeId` (declaration node id) / alias `declarationId` (equal if both supplied) / `symbolId` / `name` / `scopeBlockId` grammar checks (`InvalidArgument`); selector array bound matches shared-contracts fence-rule `MAX_FENCE_RANGES` (excess -> `OversizeInput`, limit key `MAX_FENCE_RANGES`).
2. `validateGraph(graph)` first (`SchemaMismatch`/`GraphInvalid`/`GraphTooLarge`/`OversizeInput`); input untouched.
3. per selector: intersect supplied fields over validated declarations; 0 matches -> `SymbolNotFound`; >1 -> `AmbiguousSymbol` (unqualified overloads/name collisions); exactly 1 -> candidate declaration. Malformed id/name grammar -> `InvalidArgument`.
4. derive deterministic tokenizer-based signature spans (§10 detailed plan): unsupported syntax/form, non-derivable one-line body boundary, JSX/decorator/unbalanced/ambiguous form, or adapter without signature capability -> `OperationUnsupported`; include modifiers/exports; overloads through `;`; multiline headers through body opener; one-line body returns column-prefix fragment only (`one-line-prefix`/`one-line-full`); columns 1-based UTF-16 half-open. Never include body/remainder text in spans or refusal details; never read disk/eval/AST service; no partial result on any selector failure (whole call refuses atomically).

`projectFencedRead` (D-30):
1. closed input shape/types (`InvalidArgument`/`MissingField`/`UnknownField`), correlationId/optional requestId, `policyDigest` 64 lowercase hex (`InvalidArgument`), scope kind canonical readModes (`InvalidArgument` otherwise), scope-kind field discipline (`UnknownField`/`InvalidArgument`), `ranges` syntax/count: integers 1..`MAX_SOURCE_FILE_LINES`, `startLine <= endLine` (`InvalidArgument`/`ValueOutOfRange`), count > `MAX_FENCE_RANGES` -> `OversizeInput` (limit key `MAX_FENCE_RANGES`); selectors shape validated as in `resolveDeclarationSignatures`.
2. `validateGraph(graph)` first; preserves full-graph invariants and never constructs a holed `SourceFileGraph`; validation refusals surface before fence projection (`SchemaMismatch`/`GraphInvalid`/`GraphTooLarge`/`OversizeInput`).
3. `scope.kind === 'deny'` -> `AgentFenceDenied`; `whole` allows all full lines; `line-ranges` merges/dedupes ranges and intersects existing lines; `declaration-signature` invokes signature span derivation (propagating `SymbolNotFound`/`AmbiguousSymbol`/`OperationUnsupported` with no hidden names/source in detail).
4. build deterministic sorted `fragments` from allowed spans, `lines` only for fully covered lines, `tokens` only for tokens wholly inside allowed fragments (partial boundary token -> `OperationUnsupported`), `declarations` only allowed signature headers; build `projectionHash` over canonical JSON of projection without hash. Never include disallowed text, hidden names/targets/relations, whole-file `contentHash`/export sha256/`graphHash`, `lineCount`/hidden counts, policy body, raw host path, or timing. No mutation; no throw.

`validateFencedSectionEdit` (D-30):
1. closed input shape/types (`InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange`); correlationId/optional requestId; `expectedBaseGraphHash` 64 lowercase hex; optional `baseRevision`/`expectedBaseRevision` nonnegative integers (`expectedBaseRevision` without `baseRevision` -> `MissingField`); `sections` non-empty closed array count ≤ `MAX_FENCE_RANGES` (else `OversizeInput`, limit key `MAX_FENCE_RANGES`); `editTrace` non-empty closed array, each entry closed shape, bounded opaque `operationId`, integer fields, 64-hex hashes.
2. `validateGraph(baseGraph)` and `validateGraph(candidateGraph)` first (`SchemaMismatch`/`GraphInvalid`/`GraphTooLarge`/`OversizeInput`, no mutation). `baseGraphHash !== expectedBaseGraphHash` -> `ConflictError`; if `baseRevision`/`expectedBaseRevision` both supplied and differ -> `ConflictError`. New-file/mismatched file identity (`path`/`language`/`schema`) -> `AgentFenceDenied` (section fences never authorize new-file creation/import; whole-file grant required).
3. resolve each section anchor in base: nodeId grammar (`InvalidArgument`), must exist as `Line` node (`AgentFenceDenied` missing/deleted/wrong-kind), `textSha256` grammar (`InvalidArgument`) and equal base line `sha256_hex(UTF8(lineNodeValue))` (`ConflictError` stale anchor); anchors distinct, ordered line(X) < line(Y), sections disjoint/non-nested/non-duplicate -> else `AgentFenceDenied`; no numeric-line fallback.
4. validate handler `editTrace`: contiguous `sequence` 1..N, valid `sectionIndex`, hash chain baseGraphHash -> ... -> candidateGraphHash, anchors identical before/after to the section rule, bounded `lineDelta`; discontinuity/hash mismatch -> `ConflictError`; anchor/section retarget/widen -> `AgentFenceDenied`; handler enforces per-op identity before the next op, helper rejects contradictory traces.
5. candidate anchors exist as `Line` nodes with same text/id (`ConflictError` if text differs; missing/replaced -> `AgentFenceDenied`), remain ordered (`AgentFenceDenied`); recompute §9 base→candidate line alignment; base anchor in `ambiguousLineIds` or canonical match target lacks anchor id -> `AgentFenceDenied` ambiguous/moved anchor.
6. final candidate diff: base lines outside open intervals and anchors unchanged (id/text/order, no outside insertions); candidate new lines strictly between surviving anchors, fresh ids not reusing base ids; removed/replaced base lines only inside open intervals; block/declaration/invocation/relation changes outside allowed spans refused `AgentFenceDenied` (only enclosing block endLine shift exactly explained by in-section line deltas permitted); relations with both endpoints outside unchanged; file metadata: `finalNewline` change without `allowFinalNewlineChange === true` -> `AgentFenceDenied`; `originalEol`/CRLF change without `allowEolChange === true` -> `AgentFenceDenied`; explicit flags honored only when supplied from an explicit whole-file grant, never from section-only policy/agent args; `nextLocalId` monotonic ≥ base, never reuse retired ids.
7. success -> ordered `ValidatedFencedSectionEdit` with canonical in-section `changedLines` and deterministic `editTraceDigest`; any failure `{ok:false}`, zero mutation, no partial accepted candidate, no throw.

`resolveLanguageForProjectPath` (D-31): pure TS/JS extension map shared with `import-fs` (`.ts/.tsx/.mts/.cts -> typescript`; `.js/.jsx/.mjs/.cjs -> javascript`; other -> `undefined`); no disk/registry access, no core per-language branch. Callers map `undefined` to `UnsupportedLanguage`; alternate languages require a registered `ParserPort` + explicit `language` id. Existing `ProjectFsPort.readImportFile` keeps the same TS/JS-only map and is not used for Git worktree reads (it requires an absolute approved import root/fd walk and bypasses `GitPort` profile jail).

`compareWorktreeText` (D-31):
1. closed input shape/types (`InvalidArgument`/`MissingField`/`UnknownField`), correlationId; `compiled` must be a `CompiledExport`-shaped object (`text`/`sha256`/`lineCount`/`revision` types; no extra keys) else `InvalidArgument`; `worktreeText` string else `InvalidArgument`; no mutation.
2. exact code-unit/UTF-8 equality `compiled.text === worktreeText` -> `{classification:'unchanged', reason:'identical', worktreeOriginalEol, worktreeFinalNewline}` (detect raw EOL as `worktreeText.includes('\r\n') ? 'crlf' : 'lf'`, final newline from normalized content).
3. otherwise normalize worktree EOL only for classification (`\r\n?` -> `\n`): same normalized lines + same final newline -> `eol-only`; same lines + different final newline -> `final-newline-only`; CRLF + final-newline difference -> `eol-and-final-newline`; any line content difference -> `content`; all non-identical results -> `classification:'modified'`. CRLF/final-newline differences are never normalized to `unchanged`. Output contains no source text/hash/count; pure helper emits no log and never throws. Fenced callers must not use whole-file comparison under a fence without an explicit whole-file grant (fenced diff derives from `projectFencedRead` only).

`composeWorktreeCandidate` (D-31):
1. closed input shape/types (`InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange`), correlationId; `path` validated by `validateProjectPath` (`PathInvalid`); `text` string (`InvalidArgument`); optional `language` non-empty string (`InvalidArgument`) else resolve via `resolveLanguageForProjectPath`; optional `revision` nonnegative integer (`InvalidArgument`). Invalid closed inputs leave all state untouched.
2. if `previousGraph` supplied: validate graph first (`GraphInvalid`/`SchemaMismatch`/`GraphTooLarge`/`OversizeInput`, no mutation); require `documentType==='source-file'` and file-root payload (`SchemaMismatch`/`GraphInvalid`), and `previousGraph.file.path === path` and `previousGraph.file.language === language` (`InvalidArgument` field `/previousGraph/file/path` or `/previousGraph/file/language`); reject extra/unknown previousGraph shape per `validateGraph`.
3. resolve language registry adapter (`UnsupportedLanguage` when absent; no fallback parser; built-in TS/JS default or registered `ParserPort`); delegate `parseFile` with the exact raw `text` (never pre-normalized) and `previousGraph` when modify, with injected `clock`/`fault`/`parsers`: byte cap `FileTooLarge`, line/line-length/depth/block caps `OversizeInput`, lone surrogate/unparseable `ParseFailed`, parse budget `ParseTimeout`; `parseFile` validates result with `validateGraph`; no partial graph.
4. call `validateGraph` (re-check; refusal propagates unchanged) and `compileExport` with `revision` (default 0; for modify caller passes committed base revision): `ExportFailed`/`OversizeInput`/`GraphInvalid`; no partial bytes.
5. derive metadata from validated graph (`originalEol`, `finalNewline`, `contentHash`) and return complete `WorktreeCandidate { path, candidateKind: previousGraph ? 'modify' : 'add', graph, compiled, originalEol, finalNewline, contentHash }`. Inputs untouched; helper emits no log and never throws; no disk/Git/Store/network/process call and no write API. Worktree path jail/symlink/`.git`/binary/UTF-8-decode/conflict-preview-token enforcement stays in `git-management`; deletion returns no code-graph candidate; rename = delete+add in first increment.

## 4. Logging contract

The pure functions return `Outcome` with `correlationId` (and echo optional `requestId`); they do not own a sink. The invoking module/port boundary emits exactly one structured record via `shared-contracts.log.emitRefusal` with:
`level` canonical from refusal class (warn/error/info; `AgentFenceDenied` warn, `ConflictError` warn, `OperationUnsupported`/`AmbiguousSymbol` warn, `SymbolNotFound` info, `GraphInvalid`/`SchemaMismatch` error), `subsystem` = `code-graph`, `event` = operation name, `operation` = operation (`parseFile`/`resolveDeclarationSignatures`/`projectFencedRead`/`validateFencedSectionEdit`/...), `refusal` name, `correlationId`, `requestId` when supplied, `at` from ClockPort, `subject` = path hash or `${documentId}#${nodeId}` or opaque policy id/digest (never source text/raw host path/hidden declaration names), `field` = JSON pointer or line/column, `detail` bounded to `MAX_LOG_DETAIL_CHARS` with generic redacted text (e.g. `section anchor mismatch`, `signature form unsupported`; no source snippet, excluded line, hidden name, policy body, whole-file hash, or count).

Never log source text, excluded line text, file bytes, hidden declaration/invocation/relation/target names, raw host paths, whole-file hashes, provider responses, tokens/cookies/capability material, policy bodies, request bodies, or stack traces. Failure refusals never carry source or excluded content in `detail`. One record per refusal at the owning handler/bridge boundary (helpers do not emit, avoiding double logging); pre-handler gate denial makes zero handler/provider/store calls and logs once at the gate. D-17 / FR-FOUNDATION-01 boundary note: this library has no Gnosis HTTP client, bridge endpoint, or bearer token; any engine or ontology setup call (`gnosis-store`) remains fail-closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability, and code-graph supplies no alternate transport, credential, or unauthenticated loopback fallback. D-31 worktree helper refusals (`resolveLanguageForProjectPath` is pure lookup; `compareWorktreeText`; `composeWorktreeCandidate`) emit no log; `git-management` logs once per refusal with `operation` (`import_preview`/`import_apply`/`export_preview`/`export_apply` or `composeWorktreeCandidate`), canonical refusal, field/JSON pointer, correlationId, and generic redacted detail containing no worktree text/path content/hash/count; no hidden Git fence leak.

## 5. Happy path and malformed behavior

- Happy parse returns full graph with root/blocks/lines/declarations/invocations/relations, deterministic ids and hashes; default TS/JS adapter or a registered `ParserPort` adapter handles the language. Encode/decode round-trip is lossless with every wire node `kind:'Content'`, built-in edge kinds, and no custom ontology name in `kind`/`edge.kind`. Export compiles exact bytes (D-07 interim; optional future Gnosis wiki-specific compile spec adoption oracle).
- Stable-ID edit (D-04 + D-30): `previousGraph` reconciliation preserves unchanged block/line/declaration/invocation IDs; lines inserted/removed/replaced strictly between stable line-node anchors X/Y preserve X/Y line-node IDs; new IDs after `nextLocalId`, never reuse removed IDs; invalid `previousGraph` refused with no mutation; ambiguity tracked and fails closed at fenced section validation (`AgentFenceDenied`), no numeric-line fallback.
- Signature spans (D-30): selector resolution by nodeId/declarationId/symbolId/name/scopeBlockId; deterministic spans for TS/JS function/method/arrow/export/overload/multiline; one-line body returns column-prefix fragment only; unsupported/ambiguous fail closed (`OperationUnsupported`/`AmbiguousSymbol`/`SymbolNotFound`/`InvalidArgument`).
- Fenced projection (D-30): `projectFencedRead` validates full graph first; returns non-authoritative `FencedGraphProjection` with only allowed lines/fragments/tokens/allowed headers and deterministic `projectionHash`; no hidden text/names/relations/targets/whole-file hashes/counts; `deny` -> `AgentFenceDenied`; malformed/limits refuse without holed graph.
- Section edits (D-30): `validateFencedSectionEdit` accepts only open-interval anchor sections, immutable anchors, contiguous handler trace, atomic multi-op, arbitrary in-section inserts, structural-outside refusal, stale base/graphHash/anchor `ConflictError`, new-file refusal `AgentFenceDenied`, CRLF/final-newline-only refused unless explicit whole-file-grant flag; no partial candidate, no mutation.
- Unresolved/external: `resolution:'unresolved'|'external'` and `target:null` survive validate/encode/decode; no fake Link/Relation edge; consumer cascade/project validation raises `UnresolvedReference` when a rename/apply requires every same-name reference resolved.
- D-10 snapshot: decode/validate/compile of committed source-file graphs yields deterministic path-ordered bytes; no source mutation, writes, or host reads.
- D-31 worktree sync: raw decoded worktree text is parsed without pre-normalization (`contentHash` over raw UTF-8, `originalEol` raw detection, `finalNewline` preserved); modify candidates pass committed `previousGraph` preserving stable IDs, add candidates have none; `validateGraph`/`compileExport` run before candidate return; unsupported language/extension -> `UnsupportedLanguage` (TS/JS first increment, no fallback); binary/invalid UTF-8 classification at `GitPort`/`git-management` boundary, lone surrogate/syntax -> `ParseFailed`, limits/timeout -> `FileTooLarge`/`OversizeInput`/`ParseTimeout`; comparison is exact canonical export text vs raw worktree text (CRLF/final-newline differences visible `modified`, never normalized unchanged); deleted path has no candidate, rename = delete+add, deterministic project-relative path ordering; export bytes canonical LF/final-newline (`originalEol` not re-applied), post-write digest mismatch -> `ExportMismatch`, no code-graph write API; fenced Git diff derives only from `projectFencedRead` fragments with no hidden text/names/whole-file hashes/counts/change booleans.
- Malformed: every refusal returns `{ok:false}` with no partial graph/projection/span/edit/candidate; `encode` returns no wire; `compileExport` returns no partial bytes; imports read zero outside root. No uncaught throws; parser timeout/abort stops work. `createParserRegistry` duplicate language -> `InvalidArgument`; unknown language -> `UnsupportedLanguage`; no fallback parser. D-31 helpers refuse malformed closed inputs, invalid paths, invalid `previousGraph`/mismatched path/language, and never mutate inputs or touch disk/Git/Store/network/process.
- Relevant global vectors: `AV-03`, `AV-04`, `AV-06`, `AV-07`, `AV-09`, `AV-14`, `AV-16`, `AV-19`, `AV-20`, `AV-21`, plus D-31 `AV-22`, `AV-23`, `AV-24` (batteries `ATK-E2E-13`, `ATK-E2E-14`, `ATK-E2E-15`; code-graph owns `AV-21` anchor tampering/stale anchor and supplies helper-level defenses for `AV-19`/`AV-20`; for `AV-22`/`AV-23`/`AV-24` code-graph supplies deterministic path syntax, raw-text candidate/stable-ID composition, exact export/comparison oracle, no write/Git/process/network path, and fenced projection reuse, while `git-management`/`editor-ui`/`gnosis-store` own profile jail/child-process/review/deletion boundaries).

## 6. Test/observability seams

Clock/fault injection for `parser.timeout`, `parser.tokenize`, `graph.validate`, `export.compile`; fixed fixtures and golden graph/export files; injectable `ParserPort` fixture adapter for alternate-language registration; `previousGraph` edit fixtures for ID reconciliation and insertion-stable anchor fixtures (line insert/remove/replace inside section, ambiguous duplicate anchors, tampered/reordered/deleted/wrong-kind anchors); signature-span fixtures (function/method/arrow/export/overload/multiline/one-line prefix/unsupported); deterministic projection fixtures with sentinel excluded text/hidden names/whole-file hashes/counts asserted absent from serialized projection; section-edit fixtures with handler trace builder, stale hashes, CRLF/final-newline-only, multi-op atomic failure; ontology kind/base-`Content` assertions; multi-file snapshot fixtures; parser `adapterVersion` in `FileMeta`; D-31 raw worktree fixtures (LF/CRLF/final-newline variants, new file, modified with committed `previousGraph`, deleted path no-candidate, unsupported extension/language, binary/invalid UTF-8 boundary fixture, oversize/timeout faults, sentinel hidden spans/hashes/counts for fenced Git diff), GitPort/CodeStorePort/fs spies asserting zero code-graph calls/writes, export byte/digest fixtures and post-write mismatch; no network/store dependency and no realpath cache seam (fd-based containment only).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
