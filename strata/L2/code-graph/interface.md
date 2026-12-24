# Code Graph — Interface

- **Subdivision:** `code-graph` · **Prefix:** `CG` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis document partitioning, custom ontology types, stable local IDs, unresolved/external reference representation), `Ruled decision D-07` (export compiler location; Gnosis rejected export request interim), `Ruled decision D-10` (test-run snapshot/graph interface), `Ruled decision D-12` (first language slice and ParserPort adapter modules), `Ruled decision D-17` (bridge authentication/identity binding; no Gnosis transport in this library).
- **Purpose:** define and own `emerald-code-graph/1`: turn source text into the `file -> block (recursive) -> line -> declaration/invocation` graph, validate it, convert to/from Gnosis's fixed graph schema, compile a deterministic text export, and build the project symbol index.

## 1. Provides

- `CodeGraphPort` implementations: `parseFile`, `validateGraph`, `compileExport`, `buildSymbolIndex`, `encodeGnosisGraph`, `decodeGnosisGraph`.
- `ProjectFsPort` read-only import operations: `scanImportRoot`, `readImportFile` (realpath/jail enforced here).
- `ParserPort`, `ParserRegistry`, and `createParserRegistry` with the built-in TypeScript/JavaScript default adapter (D-12; alternate language adapters are separate foundation modules that register through `ParserPort`, never branches in this core).
- Deterministic export oracle (SHA-256 bytes) consumed by `editor-ui`, `gnosis-store`, `oracle-harness`; `compileExport` is the interim D-07 compiler while Gnosis rejected export request awaits engine acceptance and remains the verifier/oracle if the engine route is adopted.
- Deterministic project snapshot support for `test-instrumentation` (D-10): `decodeGnosisGraph` + `validateGraph` + `compileExport` materialize committed source graphs to path-ordered bytes; no source mutation, no host filesystem reads, no writes.

## 2. Consumes

`shared-contracts` types/validators/limits/refusals/ClockPort; no store, no UI, no AI provider, and no Gnosis transport, bridge endpoint, or bearer token (D-17 / FR-FOUNDATION-01 boundary: all engine access stays in `gnosis-store`). `gnosis-store` consumes this port for encode/decode; this subdivision never calls `CodeStorePort` or the Gnosis engine directly.

## 3. Ownership paths

`src/code-graph/**` (planned: `schema.ts`, `parser-registry.ts`, `adapters/typescript.ts`, `validate.ts`, `gnosis-codec.ts`, `export.ts`, `symbols.ts`, `import-fs.ts`). Alternate language adapters live in their own separate foundation modules outside `src/code-graph/**` and integrate only through `ParserPort`.

## 4. Public types and operations

```ts
export interface ParseFileInput {
  path: string
  language: string                   // 'typescript' | 'javascript' supplied by the built-in default adapter
  text: string
  previousGraph?: SourceFileGraph    // enables stable local-ID reconciliation on edit/save
  correlationId: string
}
export interface ParserAdapterInput {
  path: string
  language: string
  text: string
  previousGraph?: SourceFileGraph
  correlationId: string
}
export interface ParserPort {
  readonly language: string          // one registered language id per adapter
  readonly adapterVersion: string
  parse(input: ParserAdapterInput, deps: { clock: ClockPort; fault?: FaultPredicate }): Promise<Outcome<SourceFileGraph>>
}
export interface ParserRegistry { resolve(language: string): ParserPort | undefined }
export function createParserRegistry(adapters: readonly ParserPort[]): Outcome<ParserRegistry>   // duplicate language -> InvalidArgument
export function parseFile(input: ParseFileInput, deps: { clock: ClockPort; fault?: FaultPredicate; parsers?: ParserRegistry }): Promise<Outcome<SourceFileGraph>>   // missing parsers uses built-in TS/JS default registry

export interface ValidateGraphInput { graph: SourceFileGraph; correlationId: string }
export function validateGraph(input: ValidateGraphInput): Outcome<ValidatedGraph>

export interface CompileExportInput { graph: SourceFileGraph; revision?: number; correlationId: string }   // revision defaults to 0 when no commit revision is supplied; callers pass the committed revision when available
export function compileExport(input: CompileExportInput): Outcome<CompiledExport>

export interface BuildIndexInput { graphs: SourceFileGraph[]; correlationId: string }
export function buildSymbolIndex(input: BuildIndexInput): Outcome<SymbolIndex>

export interface EncodeGraphInput { graph: SourceFileGraph; documentId: string; correlationId: string }
export function encodeGnosisGraph(input: EncodeGraphInput): Outcome<GnosisGraphWire>
export interface DecodeGraphInput { documentId: string; graph: GnosisGraphWire; correlationId: string }
export function decodeGnosisGraph(input: DecodeGraphInput): Outcome<SourceFileGraph>
```

`ParserPort` is code-graph's declared adapter extension point (D-12), not a canonical `shared-contracts` provider port; an alternate language adapter is a separate foundation module with its own manifest that supplies a `ParserPort` implementation at composition. `code-graph` core gains no per-language branch; an unregistered language returns `UnsupportedLanguage`.

`SourceFileGraph` mirrors canonical `codeGraph`: `{ schema: 'emerald-code-graph/1', documentType: 'source-file'|'project-manifest'|'test-run', file: FileMeta, root: FileRootNode, blocks: BlockNode[], lines: LineNode[], declarations: DeclarationNode[], invocations: InvocationNode[], relations: CodeRelation[] }`; source-file and project-manifest documents use this shape, while derived `test-run` payload schema are owned by their subdivisions (D-10: snapshot materialization consumes source-file graphs through decode/validate/compile). `CompiledExport = { text: string; sha256: string; lineCount: number; revision: number }`.

## 5. Graph contract (canonical reference)

All vocabulary and node-id grammar come from `strata/canonical/contracts.json` (`codeGraph`): node kinds `file/block/line/declaration/invocation`; relation types include `declares`, `references`, `calls`, `constructs`, `assigns`, `reads`, `writes`, `extends`, `implements`, `imports`, `exports`, `member-of`, `overrides`.

Encoding into Gnosis:
- **Document partitioning (D-04):** one project-manifest document and one Gnosis document per source file carrying `emerald-code-graph/1` (derived auxiliary `test-run` documents (attribution records are facts) belong to their subdivisions), with cross-file writes/cascades batched per-file by `gnosis-store` (`POST /batch`). A file's `DocumentId` is minted by Gnosis at create time and stored in the project manifest; it is never path-derived.
- **Ontology vocabulary (D-04, Gnosis clarification):** custom ontology node types are `Block`, `Line`, `Declaration`, `Invocation` — ASCII capital-first alphanumeric matching canonical `codeGraph.gnosisOntology.nameGrammar` (max 64 chars; no underscores/hyphens), declared with Gnosis `POST /ontology/types`, snake_case properties matching `propertyGrammar` with `POST /ontology/properties`, constraints with `POST /ontology/constraints` in that order, and assigned with `POST /ontology/instances`. The registry is one per Gnosis engine store (global across wikis); reserved built-in kind tokens, storage labels, derived-index names, edge kinds, and constraint names live in Gnosis's ontology registry (source of truth there) and are never redeclared. Custom types are ontology annotations only: base graph `Node.kind` stays built-in `Content` (file root is also `Content`, with no custom ontology type), and custom type names are never written into `Node.kind`/`Edge.kind`. Ontology instances are derived metadata, never a second authority; declaration/setup/repair is idempotent per engine store and belongs to the Gnosis boundary (`gnosis-store`), not to code-graph.
- Every node is a Gnosis `Content` node with `document_id = documentId` (`DocumentId` minted by Gnosis at document creation and stored in the project manifest; never path-derived), `node_id` from canonical grammar (`f:root`, `b:<local-id>`, `l:<local-id>`, `d:<local-id>`, `i:<local-id>`), `value` = line text for `line` nodes or canonical JSON for structured nodes (schema fields such as `blockKind`/`declarationKind`/`invocationKind` identify the logical type; the `Block`/`Line`/`Declaration`/`Invocation` ontology annotation is derived from that logical type by the Gnosis boundary and never written into `kind`/`edge.kind`), `fact_key = null`, `target = null`. Local IDs are stable identities matching `^[1-9][0-9]{0,8}$` and are preserved by reconciliation with the previous graph; line/column positions live inside structured values, never in IDs. New files assign deterministic IDs in source order; edits reconcile unchanged blocks, lines, declarations, and invocations to their previous IDs and mint IDs after the file root's `nextLocalId` without reusing removed IDs.
- Declarations carry `symbolId: sym:<local-id>`; invocations carry `resolution: 'resolved'|'external'|'unresolved'` and optional `target: {documentId, nodeId, symbolId}`. `external` covers language globals/builtins. `unresolved` is an explicit diagnostic (target null); `validateGraph` and the codec accept and preserve it, and project reference validation/cascade (the consuming refactor/plan boundary) refuses `UnresolvedReference` when a rename/apply needs every same-name reference resolved. Unresolved/external targets are NOT encoded as Gnosis `Link` edges or `Relation` edges because no valid target coordinate exists; all `Relation` edges have existing endpoint nodes.
- Containment: exactly one `DocChild` from parent to each child in the `file -> block -> line -> declaration/invocation` tree; lines belong to the nearest enclosing block (or file root).
- Order: `NextSection` edges connect consecutive nodes in deterministic pre-order; one `DocHead` from `[documentId,'ROOT']` to the first node and one `DocEnd` from the last node to `[documentId,'END']`.
- Semantics: `Relation` edge `{relation_type}` for every deterministic code relation whose endpoints are in the same document; cross-file relations whose target document id is known are emitted with cross-document target coordinates; unresolved/external targets emit no Relation edge (the payload keeps the resolution state).
- **Export compiler (D-07 / Gnosis rejected export request):** `compileExport` deterministically compiles the committed graph to text in Emerald and returns it to the client; Gnosis rejected export request requests the read-only engine route. Until that route lands, this compiler is the interim; now that `provident-electron` `^0.5.0` supplies it, `CodeExportPort` selects the engine route and keeps this compiler as verifier/oracle with no second export authority.
- **Snapshot interface (D-10):** `test-instrumentation` materializes its ephemeral project snapshot from committed source-file graphs through `decodeGnosisGraph`, `validateGraph`, and `compileExport`, ordered by project-relative path; this library never writes the snapshot, reads the workspace, or mutates source graphs.
- `document_id` is the Gnosis document id (minted by Gnosis); source path lives in file root value and project manifest.

## 6. Invariants

- **INV-CG-1:** `parseFile` never mutates input; output has exactly one file root, lines 1..N with no gaps, every line owned by exactly one parent, no sibling block overlap, block depth ≤ `MAX_BLOCK_DEPTH`, blocks ≤ `MAX_BLOCKS_PER_FILE`; with `previousGraph`, unchanged nodes keep their local IDs, new IDs are monotonic after `nextLocalId`, removed IDs are never reused, and an invalid/unsupported `previousGraph` is refused `GraphInvalid`/`SchemaMismatch` without mutation.
- **INV-CG-2:** `validateGraph` rejects noncanonical ids, unknown node/relation kinds, custom ontology names in `Node.kind`/`Edge.kind`, duplicate node ids, missing parent, cycle in containment, declarations/invocations not on their line, missing/invalid fields, line text mismatch, and any structural count over limit -> `GraphInvalid` / `GraphTooLarge` / `OversizeInput`. `unresolved`/`external` invocations with `target:null` are valid graph state and are preserved with no fabricated Link/Relation edge; project-level reference validation in the consuming cascade/plan boundary returns `UnresolvedReference` when an invocation marked `unresolved` would remain unreferenced by a rename/apply.
- **INV-CG-3:** encode/decode is lossless for every valid graph: decode(encode(g)) equals canonical g, and encoded graph has exactly one `DocHead` and one `DocEnd`; every encoded node has built-in `kind:'Content'` and every edge has a built-in edge kind, with no custom ontology type name in `kind`/`edge.kind`. Node count limit accommodates the worst-case valid file (root + lines + blocks + declarations + invocations); `MAX_NODES_PER_GRAPH` is above that sum.
- **INV-CG-4:** `compileExport` produces bytes solely from `file` metadata and ordered `line` text: join lines with `\n`, append final newline iff `file.finalNewline`; SHA-256 over UTF-8 bytes; deterministic regardless of map order/time; this deterministic compiler is the D-07 interim export and permanent verifier/oracle for any future Gnosis wiki-specific compile spec (not accepted).
- **INV-CG-5:** `buildSymbolIndex` is deterministic: keys ordered by document id then local symbol id; duplicate visible symbol with no adapter-resolved disambiguation -> `AmbiguousSymbol`; unresolved invocation stays `target:null` with its explicit `resolution` preserved (not a heuristic guess and not a fabricated edge).
- **INV-CG-6:** `ProjectFsPort` reads only under an operator-approved import root, opening through a no-follow/descriptor-based path walk or verifying the opened fd's real path (no cross-call realpath cache; TOCTOU-safe) before reading; no write method exists; traversal/symlink escape -> `PathOutsideProject`; unsupported/binary/oversize -> `FileTooLarge`/`UnsupportedLanguage`/`ParseFailed`.

## 7. Error/refusal mapping

- Shape/closed-key validation -> `InvalidArgument` / `MissingField` / `UnknownField`; duplicate `ParserPort` language registration -> `InvalidArgument`.
- Parse failure -> `ParseFailed`; budget exceeded -> `ParseTimeout`; missing/unregistered adapter -> `UnsupportedLanguage`.
- Limit violation -> `FileTooLarge` / `OversizeInput` / `GraphTooLarge`.
- Structural/semantic graph violation -> `GraphInvalid`; wrong schema version -> `SchemaMismatch`.
- Compile failure -> `ExportFailed`; digest mismatch on post-check -> `ExportMismatch`.
- Unresolved/external invocation preservation is not a single-graph refusal; project reference validation/cascade raises `UnresolvedReference` when a rename/apply requires every same-name reference resolved.
- Path syntax -> `PathInvalid`; escape -> `PathOutsideProject`.
- No mutation on refusal; this library only reads bytes and returns values; it has no Gnosis network, bridge, or token path (D-17 / FR-FOUNDATION-01).

## 8. Integration rules

- `gnosis-store` never builds node IDs or values itself; it calls encode/decode. D-04 ontology declaration/setup/repair and instance assignment are derived annotation work owned by `gnosis-store` (idempotent per engine store); code-graph emits only built-in `Content` nodes/edges and the deterministic logical node-type mapping, never custom ontology names in `kind`/`edge.kind`.
- `refactor-cascade` consumes `SymbolIndex` + decoded graphs, never private parser AST; project reference validation refusing `UnresolvedReference` before rename/apply is enforced at that consuming plan/preview boundary over the explicit `resolution` payload.
- `test-instrumentation` consumes `decodeGnosisGraph`/`validateGraph`/`compileExport` for D-10 deterministic snapshot materialization; it never writes source graphs through code-graph and owns its derived `test-run` payload schema.
- `editor-ui` calls `parseFile`/`compileExport` only through `emerald-editor` tools; it does not import parser internals. `compileExport` returns text to the client as the D-07 interim; if Gnosis later accepts a wiki-specific compile spec, `CodeExportPort` selects the engine route and keeps this compiler as oracle/verifier.
- D-17 / FR-FOUNDATION-01: code-graph owns no Gnosis HTTP client, bridge endpoint, service credential, or ontology setup route; those remain exclusively in `gnosis-store` (whose bridge routes fail closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability). code-graph must not provide an alternate transport or unauthenticated loopback fallback.
- Language adapter extension is a new `ParserPort` registration from a separate foundation module only (D-12); core gains no per-language branch, schema remains `emerald-code-graph/1`, and unregistered language -> `UnsupportedLanguage`.

## 9. Dependencies and consumers

Consumes `shared-contracts`. Consumers: `gnosis-store`, `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`, `oracle-harness`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
