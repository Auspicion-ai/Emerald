# Code Graph — L3 Design

- **Subdivision:** `code-graph` · **Status:** DRAFT.
- **Ruled decisions:** D-04 (per-file Gnosis docs, custom ontology types, stable local IDs, unresolved/external representation), D-07 (export compiler location; Gnosis rejected export request interim), D-10 (test-run snapshot interface), D-12 (ParserPort/language slice), D-17 (no Gnosis transport in this library; FR-FOUNDATION-01 boundary).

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
```

`ParserPort` is the declared adapter extension point (D-12): the built-in TS/JS default adapter is the default registry entry; alternate language adapters are separate foundation modules that supply a `ParserPort`; `code-graph` core has no per-language branches. `createParserRegistry` refuses a duplicate language with `InvalidArgument`; `parseFile` resolves through the registry and returns `UnsupportedLanguage` when absent.

## 2. Internal structures, ontology mapping, and state

No mutable shared state except an injected read-only parser adapter registry. There is **no** cross-call realpath cache: every scan/read revalidates containment through a no-follow descriptor/path walk (INV-CG-6). Parsing creates a new graph object; validation returns a normalized copy (arrays sorted by canonical order) and never mutates input.

Node types (all ids are stable local ids matching `^[1-9][0-9]{0,8}$`; positions live in values):
- `FileRootNode { id:'f:root', value: FileRootPayload & { nextLocalId: number; adapterVersion: string } }`
- `BlockNode { id:'b:<local-id>', parentId, blockKind, name?, startLine, endLine, ordinalInParent, textRange }`
- `LineNode { id:'l:<local-id>', line, text, parentBlockId|null }`
- `DeclarationNode { id:'d:<local-id>', parentLine, declarationKind, name, symbolId:'sym:<local-id>', scopeBlockId, line, column, endColumn, exported }`
- `InvocationNode { id:'i:<local-id>', parentLine, invocationKind, name, scopeBlockId, line, column, endColumn, resolution:'resolved'|'external'|'unresolved', target: SymbolRef|null }`
- `CodeRelation { from: NodeRef; to: NodeRef; relationType: RelationType; resolution: 'local'|'cross-file' }` (endpoints always exist; unresolved/external invocations emit no relation or Link edge)

**Ontology mapping (D-04):** the logical node types map to custom Gnosis ontology annotations `Block`, `Line`, `Declaration`, `Invocation`; the file root has no custom ontology type. Canonical `codeGraph.gnosisOntology` governs name/property grammar, reserved names (Gnosis ontology registry is the source of truth), per-engine-store (global) registry scope, and route order (`POST /ontology/types`, `/ontology/properties`, `/ontology/constraints`, `/ontology/instances`); declarations are capital-first alphanumeric, properties snake_case. All encoded graph nodes stay built-in `Node.kind:'Content'` and all edges stay built-in Gnosis edge kinds; custom ontology names are never written into `Node.kind`/`Edge.kind` and are rejected there on decode. Ontology type/property/constraint declaration, idempotent per-store setup/repair, and instance assignment are derived metadata owned by `gnosis-store`; code-graph derives only the logical type mapping and never calls ontology routes or holds a Gnosis token (D-17).

**Import declarations and relations:** an `import` declaration carries `moduleSpecifier` (the module specifier string preserved from source) on its structured payload; import name is the declaration `name`. The `imports`/`exports` relations are coarse declaration -> file root (`f:root`) relations; cross-file target resolution to module-exported symbols is performed deterministically in `buildSymbolIndex` using `moduleSpecifier` + project-relative path matching (never name-only guessing). `buildSymbolIndex` requires an explicit `documentIds` mapping `{project-relative path -> Gnosis documentId}`; document identity is never path-derived.

**Invariants:** root/line/declaration/invocation node ids unique; line numbers contiguous 1..N; every line has one owner; block ranges valid and nested; declaration/invocation columns within its line; relation endpoints exist in same graph or carry `target.documentId`; canonical ordering. **Stable IDs (D-04):** fresh parse assigns deterministic local IDs in source order; with `previousGraph`, unchanged blocks, lines, declarations, and invocations keep their previous IDs, new IDs are minted after the root `nextLocalId` watermark, and removed IDs are never reused. Line/column positions never enter IDs. **Unresolved/external (D-04):** `resolution:'unresolved'|'external'` with `target:null` is valid payload state; validate/encode/decode preserve it and fabricate no Link/Relation edge; `UnresolvedReference` is raised by the consuming project reference validation/cascade boundary when a rename/apply needs every same-name reference resolved.

## 3. Validation order and refusal contract

`parseFile`:
1. closed-input shape/type (`InvalidArgument`/`MissingField`/`UnknownField`), correlation id, path validation (`PathInvalid`); if `previousGraph` is supplied, validate it first (`GraphInvalid`/`SchemaMismatch`), leaving input untouched.
2. language registry lookup (`ParserRegistry`, default built-in TS/JS) -> `UnsupportedLanguage`; delegate to the resolved `ParserPort`.
3. byte size > `MAX_SOURCE_FILE_BYTES` -> `FileTooLarge`; line count > `MAX_SOURCE_FILE_LINES` -> `OversizeInput`; line length > `MAX_LINE_LENGTH_CHARS` -> `OversizeInput`.
4. strict UTF-8/text well-formedness -> `ParseFailed`; source NUL/control characters are allowed as text but are never treated as terminators by the parser.
5. tokenize/parse with timeout checks (`ParseTimeout`), depth guard (`MAX_BLOCK_DEPTH` -> `OversizeInput`), block count (`MAX_BLOCKS_PER_FILE` -> `OversizeInput`), parse error -> `ParseFailed`; fault seams `parser.tokenize`/`parser.timeout`.
6. post-build structural validation (`GraphInvalid`/`GraphTooLarge`); with `previousGraph`, reconcile unchanged block/line/declaration/invocation IDs, mint new IDs after `nextLocalId`, never reuse removed IDs; no partial graph returned.

`createParserRegistry`: closed-input adapter shape (`InvalidArgument`/`MissingField`), duplicate language id -> `InvalidArgument`; no mutation of the supplied adapter list.

`validateGraph` checks schema (`SchemaMismatch`), closed shape/types (`InvalidArgument`/`MissingField`/`UnknownField`), limits (`GraphTooLarge`/`OversizeInput`), structure (`GraphInvalid`), canonical JSON values (`InvalidArgument`), and single-graph relation endpoints (`GraphInvalid` when a local endpoint is missing/malformed; cross-file source must be local with non-null target documentId; target document/node existence is verified at the project manifest/symbol-index/cascade boundary). `resolution:'unresolved'|'external'` invocations with `target:null` are valid and are not refused; no `UnresolvedReference` is raised by single-graph validation (that refusal belongs to the consuming project reference/cascade boundary). On any refusal, input untouched.

`compileExport`:
1. `validateGraph` (refuse corresponding names; no output).
2. lines 1..N unique and ordered; join `\n`; append final newline iff metadata; UTF-8 byte length > `MAX_EXPORT_BYTES` -> `OversizeInput`.
3. SHA-256 hex of bytes; unexpected exception -> `ExportFailed`; no stack/detail leak. This is the D-07 interim deterministic compiler and permanent verifier/oracle for the future Gnosis wiki-specific compile spec (not accepted); it never reads disk or calls Gnosis.

`encodeGnosisGraph`: validate graph + documentId non-empty; count limits against `MAX_NODES_PER_GRAPH`/`MAX_EDGES_PER_GRAPH`; canonical JSON payload byte size `MAX_GRAPH_PAYLOAD_BYTES`; build built-in `Content` nodes, sentinels, `DocChild`, `NextSection`, built-in `Relation` edges; never put custom ontology names in `Node.kind`/`Edge.kind`; emit no `Link`/`Relation` edge for unresolved/external targets; ontology annotations/instances are derived metadata assigned by `gnosis-store`, never a second authority. Return canonical wire; any failure returns refusal, no wire.

`decodeGnosisGraph`: wire shape -> `GraphInvalid`/`InvalidArgument`; sentinel counts -> `GraphInvalid`; unknown/custom node or edge kind (including `Block`/`Line`/`Declaration`/`Invocation` in `Node.kind`/`Edge.kind`) -> `GraphInvalid`; unknown node value -> `GraphInvalid`/`SchemaMismatch`; prototype keys/duplicate JSON keys -> `InvalidArgument`; limits -> `GraphTooLarge`/`OversizeInput`; reconstruct graph preserving stable local IDs and unresolved/external `resolution`/`target:null` with no fabricated edge.

`buildSymbolIndex`: validate every graph first; duplicate local symbol ids -> `GraphInvalid`; duplicate visible name/scope -> `AmbiguousSymbol`; explicit unresolved/external invocations stay `target:null` with `resolution` preserved and appear in diagnostics; deterministic sort; no heuristic or fabricated relation. Project reference validation refusing `UnresolvedReference` before rename/apply (D-04) is enforced by the consuming cascade/plan boundary over this index and decoded graphs; the D-10 snapshot path uses `decodeGnosisGraph`/`validateGraph`/`compileExport` with no writes or source mutation.

## 4. Logging contract

The pure functions return `Outcome` with `correlationId`; they do not own a sink. The invoking module/port boundary emits exactly one structured record via `shared-contracts.log.emitRefusal` with:
`level` canonical, `subsystem` = `code-graph`, `event` = operation name, `operation` = operation, `refusal` name, `correlationId`, `at` from ClockPort, `subject` = path hash or `${documentId}#${nodeId}` (never source text/raw host path), `field` = JSON pointer or line/column, `detail` bounded to `MAX_LOG_DETAIL_CHARS` (e.g. `line 12: parse failed`, no source snippet).

Never log source text, raw host paths, file bytes, provider responses, tokens/cookies/capability material, request bodies, or stack traces. Failure refusals never carry source in `detail`. D-17 / FR-FOUNDATION-01 boundary note: this library has no Gnosis HTTP client, bridge endpoint, or bearer token; any engine or ontology setup call (`gnosis-store`) remains fail-closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability, and code-graph supplies no alternate transport, credential, or unauthenticated loopback fallback.

## 5. Happy path and malformed behavior

- Happy parse returns full graph with root/blocks/lines/declarations/invocations/relations, deterministic ids and hashes; default TS/JS adapter or a registered `ParserPort` adapter handles the language. Encode/decode round-trip is lossless with every wire node `kind:'Content'`, built-in edge kinds, and no custom ontology name in `kind`/`edge.kind`. Export compiles exact bytes (D-07 interim; optional future Gnosis wiki-specific compile spec adoption oracle).
- Stable-ID edit: `previousGraph` reconciliation preserves unchanged block/line/declaration/invocation IDs, mints IDs after `nextLocalId`, never reuses removed IDs, and refuses invalid `previousGraph` with no mutation.
- Unresolved/external: `resolution:'unresolved'|'external'` and `target:null` survive validate/encode/decode; no fake Link/Relation edge; consumer cascade/project validation raises `UnresolvedReference` when a rename/apply requires every same-name reference resolved.
- D-10 snapshot: decode/validate/compile of committed source-file graphs yields deterministic path-ordered bytes; no source mutation, writes, or host reads.
- Malformed: every refusal returns `{ok:false}` with no partial graph; `encode` returns no wire; `compileExport` returns no partial bytes; imports read zero outside root. No uncaught throws; parser timeout/abort stops work. `createParserRegistry` duplicate language -> `InvalidArgument`; unknown language -> `UnsupportedLanguage`; no fallback parser.
- Relevant global vectors: `AV-03`, `AV-04`, `AV-06`, `AV-07`, `AV-09`, `AV-14`, `AV-16`.

## 6. Test/observability seams

Clock/fault injection for `parser.timeout`, `parser.tokenize`, `graph.validate`, `export.compile`; fixed fixtures and golden graph/export files; injectable `ParserPort` fixture adapter for alternate-language registration; `previousGraph` edit fixtures for ID reconciliation; ontology kind/base-`Content` assertions; multi-file snapshot fixtures; parser `adapterVersion` in `FileMeta`; no network/store dependency and no realpath cache seam (fd-based containment only).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
