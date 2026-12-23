# Code Graph — Detailed Plan

- **Subdivision:** `code-graph` · **Status:** DRAFT. Ruled D-04, D-07, D-10, D-12 (2026-12-22); D-17 / FR-FOUNDATION-01 boundary noted (no Gnosis transport in this library).

## 1. Internal module map (planned)

| File | Responsibility |
|---|---|
| `schema.ts` | TypeScript types for `emerald-code-graph/1`, canonical constants, structural helpers |
| `parser-registry.ts` | `ParserPort` registry: built-in TS/JS default adapter, alternate adapter modules, unknown language -> `UnsupportedLanguage`, duplicate registration -> `InvalidArgument` |
| `adapters/typescript.ts` | default TS/JS `ParserPort` adapter: tokenizer + structural parser producing blocks/lines/declarations/invocations and deterministic bindings |
| `validate.ts` | INV-CG-1/2 checks, canonical encoding checks, limit checks |
| `gnosis-codec.ts` | `encodeGnosisGraph`/`decodeGnosisGraph` over Gnosis fixed Node/Edge schema; built-in `Content`/edge kinds only; ontology logical-type mapping is annotation metadata |
| `export.ts` | deterministic interim `compileExport` (D-07; Gnosis rejected export request oracle) and SHA-256 digest |
| `symbols.ts` | project symbol index, resolution, ambiguity detection, explicit unresolved diagnostics |
| `import-fs.ts` | read-only root scan, path jail, byte caps, per-read fd/no-follow containment verification |

## 2. Graph model details

**Document partitioning (D-04).** One project-manifest document plus one Gnosis document per source file carrying `emerald-code-graph/1`; derived auxiliary documents (`test-run`; attribution records are Gnosis facts, not derived documents) are owned by their subdivisions. Cross-file writes/cascades batch per-file updates through `gnosis-store`; a file's `DocumentId` is minted by Gnosis at create time and stored in the manifest, never path-derived.

**Ontology names (D-04).** Use `Block`, `Line`, `Declaration`, `Invocation` as custom Gnosis ontology node types matching canonical `codeGraph.gnosisOntology.nameGrammar` (`^[A-Z][A-Za-z0-9]{0,63}$`, ASCII capital-first alphanumeric only, no underscores/hyphens). Lowercase `block`/`line`/`declaration` are refused 400 `validation_error`. Properties use snake_case matching `propertyGrammar` (`^[a-z][a-z0-9_]{0,62}$`) via `POST /ontology/properties`, constraints via `POST /ontology/constraints`, and instances via `POST /ontology/instances`, in the canonical declare order `types -> properties -> constraints -> instances`. `Content`/`Fact`/`Reference`/`Community`, storage labels, derived-index names, edge kinds, and constraint names are reserved in Gnosis's ontology registry (source of truth there) and are never redeclared by Emerald. The registry is one per engine store (global across wikis); type declaration/setup/repair is idempotent per engine store and owned by the Gnosis boundary (`gnosis-store`), not by code-graph. Custom types are ontology annotations only: they are never written to graph `Node.kind`/`Edge.kind`; base nodes remain built-in `Content`, file root `Content` with no custom ontology type. File-root structured payload `kind` remains `'file'` as an internal value discriminator (not an ontology type name).

- **File root:** node id `f:root`; structured value `{kind:'file', schema:'emerald-code-graph/1', path, language, finalNewline, lineCount, contentHash, blockCount, nextLocalId, originalEol, adapterVersion}`; `contentHash` is SHA-256 of original UTF-8 text; `nextLocalId` is the monotonic next-ID watermark preserved across edits.
- **Stable identity:** all node IDs are local monotonic IDs matching `^[1-9][0-9]{0,8}$` (`b:<n>`, `l:<n>`, `d:<n>`, `i:<n>`; symbols `sym:<n>`), stored with `nextLocalId` in the file root. Fresh parse assigns IDs in deterministic source order. On edit/save with `previousGraph`, the previous graph is validated first (invalid/unsupported -> `GraphInvalid`/`SchemaMismatch`, no mutation); reconciliation preserves IDs for unchanged blocks/lines/declarations/invocations (same kind, scope, range/overlap, and name where unchanged), mints new IDs after `nextLocalId`, and never reuses removed IDs. Line/column positions live in structured values only. This keeps cross-file references valid when a rename or insertion shifts columns/lines.
- **Blocks:** recursive source ranges `{blockKind, name?, startLine, endLine, ordinalInParent}`; top-level blocks are children of file root. Blocks do not include line children of nested blocks. A block may have zero lines (empty body) but must still have valid range; child ranges are contained and non-overlapping.
- **Lines:** stable id `l:<n>`; `value` is raw line text without trailing `\n`/`\r\n`; `line` number lives in structured metadata or array order. Import normalizes line endings to LF for the graph/export and records `originalEol` (`lf` or `crlf`) in the file root. Line length ≤ `MAX_LINE_LENGTH_CHARS`; lines ≤ `MAX_SOURCE_FILE_LINES`.
- **Declarations:** stable id `d:<n>`; value `{declarationKind, name, symbolId:'sym:<n>', scopeBlockId, line, column, endColumn, exported}`. Declaration node is a `DocChild` of the line on which its identifier starts.
- **Invocations:** stable id `i:<n>`; value `{invocationKind, name, line, column, endColumn, scopeBlockId, resolution:'resolved'|'external'|'unresolved', target: {documentId, nodeId, symbolId} | null}`. `target` is deterministic only; no heuristic/model target. `unresolved`/`external` are valid payload states with `target:null`; they emit no `Relation`/`Link` edge and are preserved unchanged by validate/encode/decode. `unresolved` is reported by project reference validation (`UnresolvedReference`) at the consuming cascade/plan boundary before cascade/publish-sensitive operations.
- **Relations:** `{from: nodeId, to: nodeIdRef, relationType, resolution:'local'|'cross-file'}` where `nodeIdRef` is `{documentId, nodeId}`; local targets must exist in same graph; cross-file target doc must be declared by manifest/symbol index. Relation edges are encoded as Gnosis `Relation` edges with built-in edge kind; local `declares` relation from file/block to declaration is derivable from containment and need not duplicate `DocChild`, but canonical set includes `declares` for semantic index (explicit). No Relation/Link edge is fabricated for unresolved/external targets.
- **Project manifest graph:** a one-node document with `Content` value `{kind:'project', projectId, name, files:[{path, documentId, language, contentHash, revision}]}` and sentinels. It is encoded/decoded by the same codec with `documentType:'project-manifest'`.
- **Document identity (D-04):** a source file's Gnosis `DocumentId` is minted by Gnosis at create time and stored in the project manifest; it is never path-derived and is carried in graph relations/payload references as `documentId`.

## 3. Parser adapter contract (ParserPort; TS/JS v1 default)

- **`ParserPort` (D-12):** each adapter declares `language`, `adapterVersion`, and `parse(input, deps)` returning `Outcome<SourceFileGraph>`; `parseFile` performs input/limit validation, then resolves the language in `ParserRegistry` and delegates. The built-in TS/JS adapter is the default registry entry. Alternate language parsers are separate foundation modules (their own manifest) that register a `ParserPort` adapter at composition; `code-graph` core has no per-language branches. Duplicate language registration -> `InvalidArgument`; unregistered/unknown language -> `UnsupportedLanguage` (never a fallback parser).
- Tokenizer is deterministic, bounded, and never executes/evals input. It tracks brackets/braces/parens, strings/template literals/comments/regex literals sufficiently for block and identifier boundaries; malformed/unbalanced input returns `ParseFailed` with line/column subject, never a partial graph.
- Structural parser derives blocks from braces (functions, classes, methods, interfaces, types, enums, namespaces, control structures, top-level statements) and declarations/invocations from identifier tokens in scope. It must not use TypeScript compiler service or filesystem; source text and path only.
- Deterministic resolution rules within a file: lexical scope chain; same-scope declaration before use; imports/exports produce `imports`/`exports` relations with module specifier and imported name; unresolved or multiple candidates remain `target:null` (refactor reports `AmbiguousSymbol`/`SymbolNotFound`), never guess.
- Parser timeout checked every N tokens against `MAX_PARSE_TIMEOUT_MS` via ClockPort; over budget -> `ParseTimeout`. Tokenizer/hostile input over byte/line limits refused before parsing. Fault seams `parser.tokenize`/`parser.timeout` are owned here.
- Syntax errors: `ParseFailed`. A syntactically recognized construct that v1 does not model (for example JSX) is represented as a `statement` block and its lines; only input the adapter cannot parse fails. Language adapter version is recorded in file metadata.

## 4. Gnosis codec details

- Encode validates graph first, then emits nodes/edges in fixed order: file root, blocks pre-order, lines in line order, declarations/invocations by `(line,column,ordinal)`, relations in canonical order.
- Node `value` is canonical JSON string (via `shared-contracts`) or raw line text; `fact_key`/`target` null; `kind:'Content'`. Every wire node kind is built-in `Content` and every edge kind is a built-in Gnosis edge kind; custom ontology names `Block`/`Line`/`Declaration`/`Invocation` are never written into `Node.kind`/`Edge.kind`. The codec derives the deterministic logical node-type mapping (from node id/payload schema) for `gnosis-store` to annotate via `POST /ontology/instances`; file root maps to no custom ontology type, and code-graph issues no ontology HTTP calls itself.
- `DocChild`: file root -> top blocks and lines not in a block; each block -> child blocks and owned lines; each line -> declarations and invocations on that line.
- `NextSection`: consecutive nodes in pre-order (file root, then each block recursively with its lines/children, then remaining lines in order); this gives a deterministic linear spine; Gnosis requires one `DocHead`/`DocEnd`.
- `DocHead` source `[documentId,'ROOT']` -> first node; `DocEnd` last node -> `[documentId,'END']`.
- `Relation`: for every relation, source node coordinate -> target node coordinate; `relation_type` canonical; built-in edge kind `Relation`; `state:null`, `cross_wiki:false` unless target wiki differs (manifest knows wiki; v1 one project wiki, so false). For unresolved/external invocation targets, omit the edge entirely (no fake `Link`/`Relation`); the invocation payload retains `resolution` and `target:null`.
- Decode reconstructs structured payloads from canonical JSON values and line text, preserving stable local IDs; any unknown/missing/extra edge or node shape, or any custom ontology type name in `Node.kind`/`Edge.kind` -> `GraphInvalid` (or `InvalidArgument` for wrong shape); schema mismatch in file root -> `SchemaMismatch`; count/byte limits -> `GraphTooLarge`/`OversizeInput`; forbidden JSON keys -> `InvalidArgument`. Unresolved/external invocations are decoded with their `resolution`/`target:null` exactly (no fabricated Link/Relation edge).
- **D-17 / FR-FOUNDATION-01 boundary:** the codec is pure and has no Gnosis HTTP client, bridge endpoint, service credential, or ontology setup route. Ontology type/property/constraint declaration and instance assignment are owned by `gnosis-store` (D-04), whose bridge remains fail-closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability; no token, capability, or engine response body is handled or logged here.

## 5. Export compiler (D-07 ruled; Gnosis rejected export request interim)

- Option A (baseline): `compileExport` validates the graph, checks line sequence `1..N` with correct parents, sorts lines by number, joins with `\n`, appends `\n` iff `finalNewline`, and returns `{text, sha256, lineCount, revision}`. It never reads disk or calls Gnosis. An input graph over a limit is refused by validation; an output whose UTF-8 bytes exceed `MAX_EXPORT_BYTES` is refused `OversizeInput` with field `bytes`.
- Any missing line/duplicate/ordering error -> `GraphInvalid`; unexpected compiler exception -> `ExportFailed` (no stack); digest mismatch computed by caller on receipt -> `ExportMismatch`.
- D-07 (ruled 2026-12-22): Gnosis rejected export request requests a read-only Gnosis compile-export route returning `{text, sha256, lineCount, revision}`; it is requested, not landed. Until it lands, `compileExport` is the interim deterministic client-returned compiler (the save receipt records graph revision + export SHA-256); when the engine route lands, `CodeExportPort` selects it and keeps this compiler as verifier/oracle, with no second export authority and byte-identical results required against this oracle.
- **D-10 snapshot:** `test-instrumentation` materializes the deterministic project snapshot by decoding committed source-file graphs (`decodeGnosisGraph`), validating (`validateGraph`), and compiling (`compileExport`) each file, ordered by project-relative path; code-graph writes nothing, reads no host file for snapshots, mutates no source graph, and does not encode the derived `test-run` payload (schema owned by `test-instrumentation`).

## 6. Symbol index and deterministic interconnect

- Index key: `documentId + '#' + symbolId` plus visibility metadata `{path, language, name, declarationKind, scopeBlockId, exported, line, column}`.
- Build from validated graphs only; duplicate same-name symbols in same scope -> `AmbiguousSymbol` with subject; missing declaration for invocation -> unresolved (not refusal during indexing; refactor/query reports `SymbolNotFound` when asked to resolve specific target). Explicit `unresolved`/`external` invocations stay `target:null` with their `resolution` preserved and are exposed as diagnostics; no heuristic or fabricated relation.
- Relation resolution pass links `invocation.target` when exactly one declaration matches scope/import rules; emits `references/calls/constructs/assigns/reads/writes/extends/implements/imports/exports` relations; ambiguous -> target null; never model/heuristic.
- Project reference validation that refuses `UnresolvedReference` before rename/apply (when every same-name reference must be resolved) runs at the consuming cascade/plan boundary over `SymbolIndex` + decoded graphs; code-graph's single-graph validate/encode/decode operations accept and preserve unresolved/external invocations without refusal or fake Link/Relation edges.
- Index is derived, rebuildable, deterministic; no persistent authority.

## 7. Import filesystem

- `scanImportRoot`: caller gives an operator-approved absolute import root and optional include extensions; sorted walk; refuse symlinks pointing outside (`PathOutsideProject`) and special files; too many files -> `TooManyFiles`; individual file too large -> `FileTooLarge`. Unsupported extensions are omitted from the scan result; an explicit `readImportFile` for one returns `UnsupportedLanguage`. No cross-call realpath caching; each traversal revalidates.
- `readImportFile`: path validated (`PathInvalid`), opened via a no-follow descriptor/segment walk (`openat` + `O_NOFOLLOW`, or open then verify `/proc/self/fd` real path under root) so a symlink swap between check and read cannot escape; `PathOutsideProject` on escape; read at most `MAX_SOURCE_FILE_BYTES+1` bytes from the verified fd, decode UTF-8 strictly (`ParseFailed` on invalid UTF-8), return bytes/text + language. No write API.

## 8. Limits, faults, observability

- Limits: `MAX_SOURCE_FILE_BYTES`, `MAX_SOURCE_FILE_LINES`, `MAX_LINE_LENGTH_CHARS`, `MAX_BLOCK_DEPTH`, `MAX_BLOCKS_PER_FILE`, `MAX_NODES_PER_GRAPH`, `MAX_EDGES_PER_GRAPH`, `MAX_GRAPH_PAYLOAD_BYTES`, `MAX_PARSE_TIMEOUT_MS`, `MAX_EXPORT_BYTES`, `MAX_PROJECT_FILES`, `MAX_PATH_CHARS`.
- Faults: `parser.tokenize`, `parser.timeout`, `graph.validate`, `export.compile`.
- Logs emitted by callers/owning boundary; pure functions return `Outcome` and include `correlationId`; no raw source text, raw host path, token/capability, request body, or stack in logs (D-17 boundary note: no Gnosis credential exists in this subdivision).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
