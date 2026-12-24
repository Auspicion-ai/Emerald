# Code Graph — Interface

- **Subdivision:** `code-graph` · **Prefix:** `CG` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis document partitioning, custom ontology types, stable local IDs, unresolved/external reference representation), `Ruled decision D-07` (export compiler location; Gnosis rejected export request interim), `Ruled decision D-10` (test-run snapshot/graph interface), `Ruled decision D-12` (first language slice and ParserPort adapter modules), `Ruled decision D-17` (bridge authentication/identity binding; no Gnosis transport in this library), `Ruled decision D-30` / `FR-EMERALD-02` (optional agent work fences: insertion-stable line-node anchor identity, deterministic declaration signature spans, fenced read projection, section write validation helpers), `Ruled decision D-31` / `FR-EMERALD-03` (Git management pane: worktree-to-candidate graph composition over existing `CodeGraphPort` operations plus public pure helpers, canonical-normalized raw-text/export comparison with final-newline semantics, fenced Git read projection reuse, GM-owned post-write verification, no write API or new `CodeGraphPort` operations).
- **Purpose:** define and own `emerald-code-graph/1`: turn source text into the `file -> block (recursive) -> line -> declaration/invocation` graph, validate it, convert to/from Gnosis's fixed graph schema, compile a deterministic text export, build the project symbol index, supply the pure code-graph fence helpers (insertion-stable line identity, declaration signature spans, fenced read projection, section edit validation) consumed by fenced handlers and the bridge, and supply the pure D-31 worktree sync composition/comparison helpers consumed by `git-management` through the declared public code-graph interface alongside the existing `CodeGraphPort` operations.

## 1. Provides

- `CodeGraphPort` implementations: `parseFile`, `validateGraph`, `compileExport`, `buildSymbolIndex`, `encodeGnosisGraph`, `decodeGnosisGraph`.
- `ProjectFsPort` read-only import operations: `scanImportRoot`, `readImportFile` (realpath/jail enforced here).
- `ParserPort`, `ParserRegistry`, and `createParserRegistry` with the built-in TypeScript/JavaScript default adapter (D-12; alternate language adapters are separate foundation modules that register through `ParserPort`, never branches in this core).
- Deterministic export oracle (SHA-256 bytes) consumed by `editor-ui`, `gnosis-store`, `oracle-harness`; `compileExport` is the interim D-07 compiler while Gnosis rejected export request awaits engine acceptance and remains the verifier/oracle if the engine route is adopted.
- Deterministic project snapshot support for `test-instrumentation` (D-10): `decodeGnosisGraph` + `validateGraph` + `compileExport` materialize committed source graphs to path-ordered bytes; no source mutation, no host filesystem reads, no writes.
- **D-30 pure public fence helpers (not provider-port operations):** `resolveDeclarationSignatures`, `projectFencedRead`, `validateFencedSectionEdit`, plus the insertion-stable line-identity reconciliation behavior of `parseFile`/`ParserPort` and the exported closed fence-helper types below. Canonical `agentFence.enforcement.noNewProviderPort` governs: no new provider port is added and the canonical `CodeGraphPort` operation set remains exactly `parseFile`, `validateGraph`, `compileExport`, `buildSymbolIndex`, `encodeGnosisGraph`, `decodeGnosisGraph`. Adding `CodeGraphPort` operations is not recommended; it would require canonical `contracts.json` + `shared-contracts` reconciliation (D-05) and is not part of D-30. Owning handlers (`mcp-contract`, `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`) and the authoritative `gnosis-store` bridge import these pure exports directly.
- **D-31 pure worktree sync helpers (public code-graph exports, NOT provider-port operations):** `resolveLanguageForProjectPath`, `compareWorktreeText`, `composeWorktreeCandidate` over the existing `parseFile`/`validateGraph`/`compileExport` operations, plus the closed worktree types below. Single-source roles: `resolveLanguageForProjectPath` is the TS/JS project-path extension lookup shared with `import-fs`; `compareWorktreeText` is the canonical-normalized raw-worktree-vs-committed-export comparison; `composeWorktreeCandidate` is the worktree candidate composition and stable-ID `previousGraph` reconciliation entry point over `parseFile`/`validateGraph`/`compileExport`. `git-management` consumes the declared code-graph public interface — `CodeGraphPort` operations (`parseFile`, `validateGraph`, `compileExport`) **plus** these public pure helpers — through declared exports, never sibling internals. They compose candidates from caller-supplied raw worktree text and optional committed `previousGraph`, never read/write files, never call `GitPort`/`CodeStorePort`/`ProjectFsPort`, never spawn processes, never log, and never add a `CodeGraphPort` operation or provider port (canonical operation set unchanged). `git-management` supplies worktree text read through `GitPort`; preview/apply revalidation, per-file guarded atomic worktree writes, post-write re-read digest verification (`ExportMismatch` on mismatch, no further writes), review staging, deletion, and all Git/Gnosis mutation ownership remain with `git-management`/`editor-ui`/`gnosis-store` (D-31).

## 2. Consumes

`shared-contracts` types/validators/limits/refusals/ClockPort and the shared-contracts-owned closed `emerald-agent-fence/1` policy/effective-fence model, validation, intersection, digest, and pure path/range predicates (D-30). The fence helpers consume the resolved effective read/write rule values and opaque policy digest; code-graph never reads policy storage, resolves principals, or widens a fence. No store, no UI, no AI provider, and no Gnosis transport, bridge endpoint, or bearer token (D-17 / FR-FOUNDATION-01 boundary: all engine access stays in `gnosis-store`). `gnosis-store` consumes this port for encode/decode and the fence helpers for route filtering/write-diff enforcement; this subdivision never calls `CodeStorePort` or the Gnosis engine directly. For D-31 worktree sync, `code-graph` consumes only caller-supplied raw worktree text/paths and committed `SourceFileGraph` values (read by `git-management` through `GitPort`/`CodeStorePort`); it never calls `GitPort`, owns no Git profile/worktree jail, and performs no worktree read/write. Its D-31 helpers are consumed only by `git-management` through this declared public code-graph interface (no sibling internals).

## 3. Ownership paths

`src/code-graph/**`: `schema.ts`, `parser-registry.ts`, `adapters/typescript.ts`, `validate.ts`, `gnosis-codec.ts`, `export.ts`, `symbols.ts`, `import-fs.ts`, `language.ts` (single shared TS/JS project-path extension lookup), `worktree-sync.ts` (D-31 public pure worktree candidate composition/comparison helpers), `fence-reconcile.ts` (line-identity alignment), `signature.ts` (declaration signature spans/selectors), `fence-projection.ts` (`FencedGraphProjection`/`projectFencedRead`), `fence-section.ts` (`validateFencedSectionEdit`). Alternate language adapters live in their own separate foundation modules outside `src/code-graph/**` and integrate only through `ParserPort`.

## 4. Public types and operations

```ts
export interface ParseFileInput {
  path: string
  language: string                   // 'typescript' | 'javascript' supplied by the built-in default adapter
  text: string
  previousGraph?: SourceFileGraph    // enables stable local-ID reconciliation on edit/save; D-30 insertion-stable line identity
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

// --- D-30 pure fence helpers (public module exports, NOT CodeGraphPort operations) ---

export interface FenceLineRange { startLine: number; endLine: number }   // 1-based inclusive; startLine <= endLine
export interface DeclarationSignatureSelector {
  nodeId?: string          // canonical shared-contracts fence selector: declaration node id d:<local-id>
  declarationId?: string   // helper alias for nodeId (d:<local-id>); both supplied must be equal
  symbolId?: string        // sym:<local-id>
  name?: string
  scopeBlockId?: string    // helper selector extension: b:<local-id> | 'f:root'
}                          // closed; at least one field; multiple fields intersect AND

export interface FenceReadScope {
  kind: 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
  ranges?: readonly FenceLineRange[]                        // line-ranges only
  declarations?: readonly DeclarationSignatureSelector[]    // declaration-signature only
}

export interface ResolvedSignatureSpan {
  declarationId: string
  symbolId: string
  scopeBlockId: string
  name: string
  declarationKind: string
  startLine: number; startColumn: number              // 1-based inclusive over UTF-16 code units
  endLine: number; endColumn: number                  // endColumn exclusive on endLine
  shape: 'one-line-prefix' | 'one-line-full' | 'multirow'
  fragments: readonly FencedSignatureFragment[]
}
export interface FencedSignatureFragment {
  lineId: string; line: number
  startColumn: number; endColumn: number; text: string
}
export interface ResolveSignaturesInput {
  graph: SourceFileGraph
  selectors: readonly DeclarationSignatureSelector[]
  correlationId: string
}
export function resolveDeclarationSignatures(input: ResolveSignaturesInput): Outcome<ResolvedSignatureSpan[]>

export interface FencedLineFragment { lineId: string; line: number; text: string }   // line fully covered by allowed spans only
export interface FencedFragment {
  fragmentId: string
  lineId: string; line: number
  startColumn: number; endColumn: number; text: string
  kind: 'line' | 'signature' | 'signature-prefix'
}
export interface FencedToken {
  lineId: string; line: number
  startColumn: number; endColumn: number
  tokenKind: 'identifier' | 'keyword' | 'punctuator' | 'literal' | 'comment'
  text: string
}
export interface FencedDeclarationHeader {
  declarationId: string; symbolId: string
  name: string; declarationKind: string
  startLine: number; startColumn: number
  endLine: number; endColumn: number
  shape: 'one-line-prefix' | 'one-line-full' | 'multirow'
}
export interface FencedGraphProjection {
  projection: 'fenced-graph-projection'
  nonAuthoritative: true
  sourceSchema: 'emerald-code-graph/1'
  file: { path: string; language: string }
  mode: 'whole' | 'line-ranges' | 'declaration-signature'
  lines: readonly FencedLineFragment[]          // only lines whose entire text is inside allowed spans
  fragments: readonly FencedFragment[]          // exact allowed line/column spans; one-line signature uses column prefix
  tokens: readonly FencedToken[]                // tokens fully inside allowed fragments only
  declarations: readonly FencedDeclarationHeader[]  // allowed declaration-signature headers only; empty for line modes
  policyDigest: string                          // opaque 64-hex effective fence/policy digest supplied by shared-contracts
  projectionHash: string                        // sha256_hex(UTF8(canonicalJson(projection without projectionHash)))
}
export interface ProjectFencedReadInput {
  graph: SourceFileGraph
  scope: FenceReadScope
  policyDigest: string
  correlationId: string
  requestId?: string
}
export function projectFencedRead(input: ProjectFencedReadInput): Outcome<FencedGraphProjection>

export interface FenceSectionAnchor { nodeId: string; textSha256: string }   // canonical write section anchor member
export interface FenceSection { start: FenceSectionAnchor; end: FenceSectionAnchor }
export interface SectionEditTraceEntry {
  operationId: string          // bounded opaque handler operation id
  sequence: number             // 1..N contiguous per request
  sectionIndex: number
  baseGraphHash: string        // current graph hash before this operation
  resultGraphHash: string      // graph hash after this operation
  beforeAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }
  afterAnchors: { start: FenceSectionAnchor; end: FenceSectionAnchor }
  lineDelta: number            // net inserted minus removed lines inside the section
}
export interface ValidateFencedSectionEditInput {
  baseGraph: SourceFileGraph
  baseRevision?: number                         // committed base revision supplied by the handler when available
  expectedBaseGraphHash: string
  expectedBaseRevision?: number                 // fence/review locked revision; supplied only with baseRevision
  candidateGraph: SourceFileGraph
  sections: readonly FenceSection[]
  editTrace: readonly SectionEditTraceEntry[]   // handler-maintained sequential identity tracking; >= 1 entry
  allowEolChange?: boolean                      // default false; only from an explicit whole-file grant, never agent args
  allowFinalNewlineChange?: boolean             // default false; only from an explicit whole-file grant, never agent args
  correlationId: string
  requestId?: string
}
export interface ValidatedFencedSectionEdit {
  ok: true
  baseGraphHash: string
  candidateGraphHash: string
  sections: readonly { index: number; startNodeId: string; endNodeId: string; startLine: number; endLine: number }[]
  changedLines: { removed: readonly string[]; inserted: readonly string[]; replaced: readonly string[] }
  editTraceDigest: string
}
export function validateFencedSectionEdit(input: ValidateFencedSectionEditInput): Outcome<ValidatedFencedSectionEdit>

// --- D-31 public pure worktree sync helpers (module exports consumed by git-management, NOT CodeGraphPort operations) ---

export type WorktreeEolClass = 'lf' | 'crlf' | 'cr' | 'mixed'   // diagnostic classification of raw worktree EOL; never by itself a modification

export interface WorktreeTextComparison {
  classification: 'unchanged' | 'content-modified' | 'final-newline-only'
  worktreeEol: WorktreeEolClass       // informational/diagnostic only; never by itself makes a file modified
  worktreeFinalNewline: boolean
  compiledFinalNewline: boolean
}
export interface CompareWorktreeTextInput {
  compiled: CompiledExport            // canonical committed compiled export; text is canonical LF with finalNewline policy applied
  worktreeText: string                // exact raw decoded worktree text; EOL is normalized inside the helper, never pre-normalized by caller
  correlationId: string
}
export function compareWorktreeText(input: CompareWorktreeTextInput): Outcome<WorktreeTextComparison>   // single normalized raw comparison source; public export consumed by git-management

export interface ComposeWorktreeCandidateInput {
  path: string                        // project-relative POSIX path; validated by validateProjectPath
  text: string                        // exact raw decoded worktree text supplied by GitPort; never pre-normalized
  language?: string                   // optional explicit adapter language; omitted => resolveLanguageForProjectPath(path)
  previousGraph?: SourceFileGraph     // committed graph for modify (single stable-ID reconciliation source); omitted for add (fresh IDs)
  revision?: number                   // compileExport revision (committed base revision for modify; 0 for add)
  correlationId: string
}
export interface WorktreeCandidate {
  path: string
  candidateKind: 'add' | 'modify'     // derived from previousGraph presence
  graph: SourceFileGraph
  compiled: CompiledExport
  originalEol: WorktreeEolClass       // diagnostic classification only; never by itself a modification
  finalNewline: boolean
  contentHash: string
}
export function resolveLanguageForProjectPath(path: string): string | undefined   // single built-in TS/JS extension lookup source; public export consumed by import-fs and git-management; no disk/registry access
export function composeWorktreeCandidate(input: ComposeWorktreeCandidateInput, deps: ParseDeps): Promise<Outcome<WorktreeCandidate>>   // single worktree candidate + stable-ID previousGraph composition source; public export consumed by git-management
```

`resolveLanguageForProjectPath` is the single TS/JS extension map shared with `import-fs` and consumed by `git-management` through this public code-graph export (`.ts`/`.tsx`/`.mts`/`.cts` -> `typescript`; `.js`/`.jsx`/`.mjs`/`.cjs` -> `javascript`; all other extensions -> `undefined` -> `UnsupportedLanguage` when composed, never a fallback language). First increment Git sync supports the built-in TS/JS adapters only; an alternate language requires a separately registered `ParserPort` and an explicit `language` id (no core language branch). Existing `ProjectFsPort.readImportFile` has the same TS/JS-only extension map and cannot read a Git worktree (it requires an absolute operator import root and fd-based root walk, bypassing the `GitPort` profile jail), so Git worktree sync reads via `GitPort` and supplies raw text to `parseFile`/`composeWorktreeCandidate`, not `readImportFile`.

D-31 worktree sync contract (consumed by `git-management` via `CodeGraphPort` operations plus these public pure helpers through the declared code-graph public interface; code-graph has no write API, no post-write verification helper, and never calls disk/Git/Store/network/process):
- **Raw text fidelity:** worktree text is passed to `parseFile`/`composeWorktreeCandidate` exactly as decoded from worktree bytes (strict UTF-8 decoding, no EOL normalization, no trim, no BOM rewrite). `parseFile`/the TS/JS adapter compute `contentHash` over the raw input string UTF-8 bytes, `originalEol` as a diagnostic class (`lf`/`crlf`/`cr`/`mixed`: `crlf` only CRLF terminators, `cr` only lone CR terminators, `mixed` more than one terminator kind present, `lf` only LF terminators or no terminator), and `finalNewline` from normalized line extraction (`\r\n?` -> `\n`; true iff normalized text ends with `\n`, empty text false); graph line text is LF-normalized. EOL class is informational/diagnostic metadata only and never by itself makes a file modified; pre-normalizing CRLF before parse would change `contentHash`/`originalEol` and is a contract violation.
- **Candidate composition:** `composeWorktreeCandidate` is the single candidate composition and stable-ID `previousGraph` entry point consumed by `git-management` (public export, not a `CodeGraphPort` operation). Modify candidates pass the committed graph as `previousGraph` (validated first; path and language must match; stable block/line/declaration/invocation IDs preserved; new IDs after `nextLocalId`; removed IDs never reused) and `revision` = committed base revision; add candidates omit `previousGraph` (fresh deterministic IDs from `nextLocalId:1`) with `revision` 0. `validateGraph` already ran inside `parseFile` and `compileExport` revalidates; candidate returns only after both succeed. Invalid/unsupported `previousGraph` -> `GraphInvalid`/`SchemaMismatch`; path/language mismatch with `previousGraph` -> `InvalidArgument`; no partial candidate.
- **Binary/UTF-8/limits/failures:** strict UTF-8 decode and binary classification (invalid UTF-8 or NUL-containing worktree bytes) are performed at the `GitPort`/`git-management` read boundary before calling code-graph; code-graph receives string text only and refuses lone surrogates/syntax failures `ParseFailed`, over `MAX_SOURCE_FILE_BYTES` `FileTooLarge`, over line/line-length limits `OversizeInput`, parse budget `ParseTimeout`, export byte cap `OversizeInput`, unexpected compile failure `ExportFailed`; no candidate/bytes on refusal, no mutation, no throw. A NUL/control character that reaches `parseFile` as a valid string remains text per existing parser invariant (not silently reclassified as binary). Lone CR/mixed EOL are valid string text and are not refusals.
- **Comparison:** `compareWorktreeText` is the single canonical-normalized raw-worktree-vs-committed-export comparison source consumed by `git-management` (public code-graph export, not a `CodeGraphPort` operation; no sibling internals). It normalizes worktree EOL (`\r\n?` -> `\n`, covering CRLF, lone CR, and mixed EOL) and compares normalized text including `finalNewline` against canonical committed `CompiledExport.text`: same normalized text + same final newline -> `unchanged`; same normalized lines + different final newline -> `final-newline-only`; different normalized lines -> `content-modified`. `worktreeEol` (`lf`/`crlf`/`cr`/`mixed`) is returned as informational/diagnostic only and never by itself makes a file modified; there is no `eol-only` or `eol-and-final-newline` modified class. `git-management` composes preview classification with deterministic project-relative path ordering: path in worktree only -> `added` (no `previousGraph`); path in committed snapshot only -> `deleted` (no code-graph candidate; reviewed deletion); path in both + comparison `unchanged` -> `unchanged` (no candidate/parse); path in both + `content-modified`/`final-newline-only` -> modified candidate parsed with committed `previousGraph`; if the composed candidate graph hash equals the committed graph hash, GM returns `NoChanges` and stages no no-op modify review. After approval (committed graph updated final newline as needed) and canonical LF export, repeated preview is idempotent (`unchanged`, no candidate parse/review). Deleted paths have no graph candidate and are handled as reviewed deletion by `git-management`/`editor-ui`/`gnosis-store`; first increment treats a rename as delete old path + add new path (two review items, no rename detection, no cross-path `previousGraph`); duplicate path in either list -> GM refusal `InvalidArgument`.
- **Export/output write semantics:** `compileExport` (existing `CodeGraphPort` operation) returns `{text, sha256, lineCount, revision}`; `text` is canonical export bytes (LF joins; final newline iff `file.finalNewline`), `sha256` is lowercase SHA-256 over its UTF-8 bytes, `lineCount` is the line count, `revision` is passed by caller (committed revision for export). `originalEol` metadata is recorded in Gnosis (diagnostic only) and is NOT re-applied to exported bytes in this increment (canonical LF bytes remain the single D-07 oracle; no second byte form). Post-write verification is owned by `git-management`: after writing `text` as exact UTF-8 bytes via per-file guarded atomic temp+fsync+rename under its jail, GM re-reads the written worktree file through `GitPort.readFile` and compares the re-read digest (and line count consistency) to `compileExport.sha256`; mismatch -> `ExportMismatch` with failure receipt and no further writes. code-graph exposes no write API, no post-write verification helper, and never touches disk; `git-management` owns preview/apply revalidation, writes, and post-write verification.
- **Fenced Git reads/diff:** first increment default-denies all `emerald.git.*` tools under an active agent fence before any Git/Store/CodeGraph call (gate/handler-owned; human UI unfenced). If a future Git fence scope or review path reads/diffs under a fence, fenced diff/preview data must be derived solely from `projectFencedRead` projected fragments for the effective read scope (whole-file sync requires an explicit whole-file read/write grant at the handler); it must never include disallowed line text, hidden declaration/invocation/relation/target names, whole-file `contentHash`/export `sha256`/`graphHash`, `lineCount`/hidden counts, overall hidden-change booleans, or hashes of disallowed regions. `deny` -> `AgentFenceDenied`; projection refusals propagate; code-graph never widens a fence.

`ParserPort` is code-graph's declared adapter extension point (D-12), not a canonical `shared-contracts` provider port; an alternate language adapter is a separate foundation module with its own manifest that supplies a `ParserPort` implementation at composition. `code-graph` core gains no per-language branch; an unregistered language returns `UnsupportedLanguage`.

`SourceFileGraph` mirrors canonical `codeGraph`: `{ schema: 'emerald-code-graph/1', documentType: 'source-file'|'project-manifest'|'test-run', file: FileMeta, root: FileRootNode, blocks: BlockNode[], lines: LineNode[], declarations: DeclarationNode[], invocations: InvocationNode[], relations: CodeRelation[] }`; source-file and project-manifest documents use this shape, while derived `test-run` payload schema are owned by their subdivisions (D-10: snapshot materialization consumes source-file graphs through decode/validate/compile). `CompiledExport = { text: string; sha256: string; lineCount: number; revision: number }` where `text` is canonical LF-only export bytes (final newline iff `file.finalNewline`).

The fence-helper input types structurally mirror the canonical `contracts.json.agentFence.policySchema` closed read/write rule members; `shared-contracts` owns the policy/envelope schema, validation, intersection, digest, principal resolution, and path/range predicates. Code-graph consumes only already-resolved effective rule values and the opaque `policyDigest`; it never treats helper inputs as authority grants or reads fence configuration. Shared-contracts exports the corresponding fence rule types (`AgentFenceLineRange`, `AgentFenceLineAnchor`, `AgentFenceSection`, `AgentFenceDeclarationSelector` with selector fields `nodeId?`/`symbolId?`/`name?`); code-graph exposes closed structural types matching those fields plus the helper `declarationId` alias and `scopeBlockId` selector extension, and validates them fail-closed (see §8).

## 5. Graph contract (canonical reference)

All vocabulary and node-id grammar come from `strata/canonical/contracts.json` (`codeGraph`): node kinds `file/block/line/declaration/invocation`; relation types include `declares`, `references`, `calls`, `constructs`, `assigns`, `reads`, `writes`, `extends`, `implements`, `imports`, `exports`, `member-of`, `overrides`.

Encoding into Gnosis:
- **Document partitioning (D-04):** one project-manifest document and one Gnosis document per source file carrying `emerald-code-graph/1` (derived auxiliary `test-run` documents (attribution records are facts) belong to their subdivisions), with cross-file writes/cascades batched per-file by `gnosis-store` (`POST /batch`). A file's `DocumentId` is minted by Gnosis at create time and stored in the project manifest; it is never path-derived.
- **Ontology vocabulary (D-04, Gnosis clarification):** custom ontology node types are `Block`, `Line`, `Declaration`, `Invocation` — ASCII capital-first alphanumeric matching canonical `codeGraph.gnosisOntology.nameGrammar` (max 64 chars; no underscores/hyphens), declared with Gnosis `POST /ontology/types`, snake_case properties matching `propertyGrammar` with `POST /ontology/properties`, constraints with `POST /ontology/constraints` in that order, and assigned with `POST /ontology/instances`. The registry is one per Gnosis engine store (global across wikis); reserved built-in kind tokens, storage labels, derived-index names, edge kinds, and constraint names live in Gnosis's ontology registry (source of truth there) and are never redeclared. Custom types are ontology annotations only: base graph `Node.kind` stays built-in `Content` (file root is also `Content`, with no custom ontology type), and custom type names are never written into `Node.kind`/`Edge.kind`. Ontology instances are derived metadata, never a second authority; declaration/setup/repair is idempotent per engine store and belongs to the Gnosis boundary (`gnosis-store`), not to code-graph.
- Every node is a Gnosis `Content` node with `document_id = documentId` (`DocumentId` minted by Gnosis at document creation and stored in the project manifest; never path-derived), `node_id` from canonical grammar (`f:root`, `b:<local-id>`, `l:<local-id>`, `d:<local-id>`, `i:<local-id>`), `value` = line text for `line` nodes or canonical JSON for structured nodes (schema fields such as `blockKind`/`declarationKind`/`invocationKind` identify the logical type; the `Block`/`Line`/`Declaration`/`Invocation` ontology annotation is derived from that logical type by the Gnosis boundary and never written into `kind`/`edge.kind`), `fact_key = null`, `target = null`. Local IDs are stable identities matching `^[1-9][0-9]{0,8}$` and are preserved by reconciliation with the previous graph; line/column positions live inside structured values, never in IDs. New files assign deterministic IDs in source order; edits reconcile unchanged blocks, lines, declarations, and invocations to their previous IDs and mint IDs after the file root's `nextLocalId` without reusing removed IDs.
- **Insertion-stable line identity (D-30 / canonical `agentFence.sectionSemantics.stability`):** line-node IDs are reconciled by the deterministic order-preserving exact-text alignment defined in `detailed-plan.md` §9; inserting/removing/replacing lines strictly inside a section between stable line-node anchors X and Y preserves X and Y's line-node IDs (no numeric line fallback; positions never enter ids). Anchors are resolved only by canonical line-node id + `textSha256` (sha256_hex of UTF-8 line text without trailing newline); missing, ambiguous, deleted, reordered, duplicated, or wrong-kind anchors refuse fail-closed. Ambiguity is never resolved by line number or by text search.
- Declarations carry `symbolId: sym:<local-id>`; invocations carry `resolution: 'resolved'|'external'|'unresolved'` and optional `target: {documentId, nodeId, symbolId}`. `external` covers language globals/builtins. `unresolved` is an explicit diagnostic (target null); `validateGraph` and the codec accept and preserve it, and project reference validation/cascade (the consuming refactor/plan boundary) refuses `UnresolvedReference` when a rename/apply needs every same-name reference resolved. Unresolved/external targets are NOT encoded as Gnosis `Link` edges or `Relation` edges because no valid target coordinate exists; all `Relation` edges have existing endpoint nodes.
- Containment: exactly one `DocChild` from parent to each child in the `file -> block -> line -> declaration/invocation` tree; lines belong to the nearest enclosing block (or file root).
- Order: `NextSection` edges connect consecutive nodes in deterministic pre-order; one `DocHead` from `[documentId,'ROOT']` to the first node and one `DocEnd` from the last node to `[documentId,'END']`.
- Semantics: `Relation` edge `{relation_type}` for every deterministic code relation whose endpoints are in the same document; cross-file relations whose target document id is known are emitted with cross-document target coordinates; unresolved/external targets emit no Relation edge (the payload keeps the resolution state).
- **Export compiler (D-07 / Gnosis rejected export request):** `compileExport` deterministically compiles the committed graph to text in Emerald and returns it to the client; Gnosis rejected export request requests the read-only engine route. Until that route lands, this compiler is the interim; now that `provident-electron` `^0.5.0` supplies it, `CodeExportPort` selects the engine route and keeps this compiler as verifier/oracle with no second export authority.
- **Snapshot interface (D-10):** `test-instrumentation` materializes its ephemeral project snapshot from committed source-file graphs through `decodeGnosisGraph`, `validateGraph`, and `compileExport`, ordered by project-relative path; this library never writes the snapshot, reads the workspace, or mutates source graphs.
- `document_id` is the Gnosis document id (minted by Gnosis); source path lives in file root value and project manifest.

## 6. Invariants

- **INV-CG-1:** `parseFile` never mutates input; output has exactly one file root, lines 1..N with no gaps, every line owned by exactly one parent, no sibling block overlap, block depth ≤ `MAX_BLOCK_DEPTH`, blocks ≤ `MAX_BLOCKS_PER_FILE`; with `previousGraph`, unambiguously unchanged nodes keep their local IDs, new IDs are monotonic after `nextLocalId`, removed IDs are never reused, and an invalid/unsupported `previousGraph` is refused `GraphInvalid`/`SchemaMismatch` without mutation. The line-ID alignment is the D-30 deterministic insertion-stable rule: line anchors outside edits keep IDs when lines are inserted/removed/replaced strictly between them; alignment ambiguities are tracked by the shared alignment result and fail closed at any fenced section boundary (`AgentFenceDenied`), never by numeric-line or text-search fallback.
- **INV-CG-2:** `validateGraph` rejects noncanonical ids, unknown node/relation kinds, custom ontology names in `Node.kind`/`Edge.kind`, duplicate node ids, missing parent, cycle in containment, declarations/invocations not on their line, missing/invalid fields, line text mismatch, and any structural count over limit -> `GraphInvalid` / `GraphTooLarge` / `OversizeInput`. `unresolved`/`external` invocations with `target:null` are valid graph state and are preserved with no fabricated Link/Relation edge; project-level reference validation in the consuming cascade/plan boundary returns `UnresolvedReference` when an invocation marked `unresolved` would remain unreferenced by a rename/apply.
- **INV-CG-3:** encode/decode is lossless for every valid graph: decode(encode(g)) equals canonical g, and encoded graph has exactly one `DocHead` and one `DocEnd`; every encoded node has built-in `kind:'Content'` and every edge has a built-in edge kind, with no custom ontology type name in `kind`/`edge.kind`. Node count limit accommodates the worst-case valid file (root + lines + blocks + declarations + invocations); `MAX_NODES_PER_GRAPH` is above that sum.
- **INV-CG-4:** `compileExport` produces bytes solely from `file` metadata and ordered `line` text: join lines with `\n`, append final newline iff `file.finalNewline`; SHA-256 over UTF-8 bytes; deterministic regardless of map order/time; this deterministic compiler is the D-07 interim export and permanent verifier/oracle for any future Gnosis wiki-specific compile spec (not accepted).
- **INV-CG-5:** `buildSymbolIndex` is deterministic: keys ordered by document id then local symbol id; duplicate visible symbol with no adapter-resolved disambiguation -> `AmbiguousSymbol`; unresolved invocation stays `target:null` with its explicit `resolution` preserved (not a heuristic guess and not a fabricated edge).
- **INV-CG-6:** `ProjectFsPort` reads only under an operator-approved import root, opening through a no-follow/descriptor-based path walk or verifying the opened fd's real path (no cross-call realpath cache; TOCTOU-safe) before reading; no write method exists; traversal/symlink escape -> `PathOutsideProject`; unsupported/binary/oversize -> `FileTooLarge`/`UnsupportedLanguage`/`ParseFailed`.
- **INV-CG-7 (D-30 signature spans):** `resolveDeclarationSignatures` validates the full graph first, resolves selectors only by canonical `nodeId`/`declarationId` (equivalent declaration node id selector), `symbolId`/`name`/`scopeBlockId` (never hidden names or positions), and returns deterministic, tokenizer-derived spans for TS/JS functions, methods, arrows, exports, overloads, and multiline/one-line declarations. A one-line declaration with a body yields only a column-prefix signature span when syntactically derivable; unsupported/ambiguous/unresolvable selectors fail closed with `OperationUnsupported`/`AmbiguousSymbol`/`SymbolNotFound`/`InvalidArgument` as applicable; no body text is included.
- **INV-CG-8 (D-30 fenced read projection):** `projectFencedRead` validates the full input graph with `validateGraph` first and never returns a holed `SourceFileGraph`; it returns a dedicated non-authoritative `FencedGraphProjection` (`nonAuthoritative:true`) containing only allowed line/signature fragments, their tokens, and allowed declaration headers. It never contains disallowed line text, hidden declaration/invocation/relation/target names, whole-file `contentHash`/export sha256/`graphHash`, or hidden counts; arrays are sorted deterministically and `projectionHash` is deterministic over canonical JSON of the projection excluding the hash field. `deny` refuses `AgentFenceDenied`; malformed ranges/inputs refuse `InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange`; range/anchor counts over `MAX_FENCE_RANGES` refuse `OversizeInput`.
- **INV-CG-9 (D-30 section write validation):** `validateFencedSectionEdit` accepts only existing-file section writes between two stable base line-node anchors X and Y; the allowed span is the open interval strictly between X and Y, anchors themselves are immutable (same nodeId + `textSha256`, ordered, never replaced/deleted/moved). Every removed/replaced base line and every inserted line must lie strictly inside an allowed section; structural node/block/declaration/invocation/relation changes outside allowed spans (except enclosing-block endLine shifts fully explained by allowed in-section line deltas) refuse `AgentFenceDenied`. Multiple operations must be contiguous in the handler `editTrace` and are validated atomically; stale `expectedBaseGraphHash`/`expectedBaseRevision` or stale anchor `textSha256` refuse `ConflictError`; CRLF/line-ending or final-newline-only changes refuse `AgentFenceDenied` unless the closed explicit `allowEolChange`/`allowFinalNewlineChange` flag is supplied from an explicit whole-file grant (never agent args); section scope never authorizes new-file creation/import (`AgentFenceDenied`). No mutation on refusal and no partial candidate graph is ever returned as accepted.
- **INV-CG-10 (D-31 worktree candidate composition):** `composeWorktreeCandidate` (public code-graph export consumed by `git-management` alongside `CodeGraphPort` operations, not a `CodeGraphPort` operation) is the single candidate composition and stable-ID `previousGraph` reconciliation entry point; it validates closed input/path/language/optional `previousGraph` before parsing, passes raw worktree text unmodified to `parseFile` (no pre-normalization), preserves committed stable IDs only for modify candidates (`previousGraph` path/language must match; add candidates have no `previousGraph`), runs `validateGraph`/`compileExport`, and returns only complete `WorktreeCandidate` values; `originalEol` is a diagnostic `WorktreeEolClass` (`lf`/`crlf`/`cr`/`mixed`) never by itself a modification. Refusals return no partial candidate, mutate nothing, and never throw. It never reads/writes files, never invokes `GitPort`/`CodeStorePort`/`ProjectFsPort`, never spawns a process, and never logs. Per-file limits/refusals use canonical names (`PathInvalid`, `UnsupportedLanguage`, `FileTooLarge`, `OversizeInput`, `ParseFailed`, `ParseTimeout`, `GraphInvalid`, `SchemaMismatch`, `GraphTooLarge`, `ExportFailed`, `InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange`).
- **INV-CG-11 (D-31 comparison/export/fenced-diff semantics):** `compareWorktreeText` (public code-graph export consumed by `git-management`, not a `CodeGraphPort` operation) normalizes worktree CRLF and lone CR (`\r\n?` -> `\n`) and compares normalized text including `finalNewline` against canonical committed `CompiledExport.text`; classifications are exactly `unchanged` (same normalized text + same final newline), `content-modified` (different normalized lines), `final-newline-only` (same normalized lines, different final newline). `worktreeEol` (`lf`/`crlf`/`cr`/`mixed`) is informational/diagnostic only and never by itself makes a file modified; no `eol-only`/`eol-and-final-newline` modified classes exist. After approval (committed graph updated final newline as needed) and canonical LF export, repeated preview is idempotent (`unchanged`; identical candidate graph hash -> `unchanged`/`NoChanges`, no no-op modify review, composed by `git-management`). Deleted paths have no graph candidate; rename is delete+add in first increment; ordering is deterministic by project-relative path. `compileExport` remains the only export byte authority (LF joins, final newline iff `file.finalNewline`; `originalEol` diagnostic metadata is not re-applied); code-graph has no write API and no post-write helper; `git-management` re-reads the written worktree file and compares digest to `compileExport.sha256` -> `ExportMismatch` on mismatch with no further writes. Fenced Git read/diff data derives only from `projectFencedRead` fragments and never exposes disallowed text, hidden names, whole-file `contentHash`/export `sha256`/`graphHash`, `lineCount`/hidden counts, or hidden-change booleans.

## 7. Error/refusal mapping

- Shape/closed-key validation -> `InvalidArgument` / `MissingField` / `UnknownField`; duplicate `ParserPort` language registration -> `InvalidArgument`; numeric range/column bounds -> `ValueOutOfRange`.
- Parse failure -> `ParseFailed`; budget exceeded -> `ParseTimeout`; missing/unregistered adapter -> `UnsupportedLanguage`.
- Limit violation -> `FileTooLarge` / `OversizeInput` / `GraphTooLarge`; fence line-range/anchor count over `MAX_FENCE_RANGES` -> `OversizeInput` with limit key `MAX_FENCE_RANGES`.
- Structural/semantic graph violation -> `GraphInvalid`; wrong schema version -> `SchemaMismatch`.
- Compile failure -> `ExportFailed`; digest mismatch on post-check -> `ExportMismatch`.
- Unresolved/external invocation preservation is not a single-graph refusal; project reference validation/cascade raises `UnresolvedReference` when a rename/apply requires every same-name reference resolved.
- Path syntax -> `PathInvalid`; escape -> `PathOutsideProject`.
- Fence read/write denial (out-of-scope projection/section, `deny`, missing/deleted/reordered/duplicate/wrong-kind/ambiguous anchor, structural change outside allowed spans, new-file section write, unpermitted EOL/final-newline change) -> `AgentFenceDenied`.
- Stale base revision/graphHash or stale anchor `textSha256` -> `ConflictError`.
- Signature selector malformed grammar -> `InvalidArgument`; no matching declaration/scope -> `SymbolNotFound`; multiple matching declarations (including unqualified TS overloads) -> `AmbiguousSymbol`; unsupported declaration/JS syntax form for a derivable signature span -> `OperationUnsupported`; graph errors inside helpers surface the `validateGraph` refusal (`GraphInvalid`/`SchemaMismatch`/`GraphTooLarge`/`OversizeInput`).
- D-31 worktree sync: malformed worktree helper input (including invalid `compiled` shape or non-LF `compiled.text` containing `\r`) -> `InvalidArgument`/`MissingField`/`UnknownField`/`ValueOutOfRange`; project-relative path syntax -> `PathInvalid` (symlink/realpath escape, `.git` path, and worktree root jail refusal -> `PathOutsideProject` owned by `git-management`); unregistered/unsupported language or extension -> `UnsupportedLanguage` (`resolveLanguageForProjectPath` is a pure lookup returning `undefined`); invalid UTF-8/lone surrogate/unparseable source -> `ParseFailed` (binary/invalid-UTF-8 worktree classification is `git-management` before parse); byte/line/line-length/export caps -> `FileTooLarge`/`OversizeInput`; parse budget -> `ParseTimeout`; graph errors -> `GraphInvalid`/`SchemaMismatch`/`GraphTooLarge`; unexpected compile failure -> `ExportFailed`; post-write or receipt digest mismatch -> `ExportMismatch` (owned by `git-management` post-write re-read verification; no further writes); stale Gnosis/worktree base revision, graphHash, or expected export/worktree hash during preview/apply revalidation -> `ConflictError` (owned by `git-management`/`editor-ui`; zero writes/staging); identical candidate graph hash -> `unchanged`/`NoChanges` with no no-op modify review (GM-composed; no refusal from code-graph helpers); EOL-only differences (CRLF/lone CR/mixed EOL with same normalized lines and final newline) are `unchanged`/diagnostic and never refuse; code-graph has no write API, no post-write helper, and no partial candidate on refusal.
- No mutation on refusal; pure helpers return `Outcome` and never throw on contract inputs. This library only reads bytes and returns values; it has no Gnosis network, bridge, or token path (D-17 / FR-FOUNDATION-01).

## 8. Integration rules

- `gnosis-store` never builds node IDs or values itself; it calls encode/decode. D-04 ontology declaration/setup/repair and instance assignment are derived annotation work owned by `gnosis-store` (idempotent per engine store); code-graph emits only built-in `Content` nodes/edges and the deterministic logical node-type mapping, never custom ontology names in `kind`/`edge.kind`.
- `refactor-cascade` consumes `SymbolIndex` + decoded graphs, never private parser AST; project reference validation refusing `UnresolvedReference` before rename/apply is enforced at that consuming plan/preview boundary over the explicit `resolution` payload. Fenced refactor preview/apply revalidates the fence and uses the code-graph projection/section helpers; all-or-nothing scope enforcement remains at that boundary.
- `test-instrumentation` consumes `decodeGnosisGraph`/`validateGraph`/`compileExport` for D-10 deterministic snapshot materialization; it never writes source graphs through code-graph and owns its derived `test-run` payload schema. Fenced test-run/latest scope checks consume shared-contracts predicates and code-graph projection helpers; execute scope must cover the full snapshot closure.
- `editor-ui` calls `parseFile`/`compileExport` only through `emerald-editor` tools; it does not import parser internals. `compileExport` returns text to the client as the D-07 interim; if Gnosis later accepts a wiki-specific compile spec, `CodeExportPort` selects the engine route and keeps this compiler as oracle/verifier. Fenced `read_source`/`read_graph`/draft/review paths consume `projectFencedRead`; `file.save`/`file.import` section paths consume `validateFencedSectionEdit`; review staging/approval revalidation is owned by `editor-ui` and stays locked to the fence snapshot/digest (D-30).
- `gnosis-store` bridge authoritatively re-enforces operator blanket/per-principal fences on every store route using authenticated capability claims and consumes `projectFencedRead`/`validateFencedSectionEdit` for route read filtering/projection and write diff/section enforcement; request-scoped narrowing is enforced at gate/handlers and bound to staged review, never granted by bridge bypass. `mcp-contract` resolves the immutable `AgentFenceContext` and refuses pre-handler with zero handler/provider/store calls.
- **D-30 authority ownership:** `shared-contracts` owns the closed `emerald-agent-fence/1` schema/validation/intersection/digest/predicates; `mcp-contract` gate/handlers and `gnosis-store` bridge select the effective rule and enforce default-deny; code-graph helpers are pure, never resolve principals or policy, and never log on their own (the invoking handler/bridge emits exactly one structured redacted log record per refusal). `allowEolChange`/`allowFinalNewlineChange` may only be set by a caller holding an explicit matching whole-file write grant, never from section-only policy or agent args. Cross-component alignment: shared-contracts exports `AgentFenceLineRange`, `AgentFenceLineAnchor`, `AgentFenceSection`, `AgentFenceDeclarationSelector` (selector fields `nodeId?`/`symbolId?`/`name?`, at least one) and bounds line ranges, anchor pairs, and declaration selectors with `MAX_FENCE_RANGES` (canonical `limits.json` updated accordingly); code-graph's closed structural fence-helper input types mirror those exports and alias them at implementation. Coordinator-resolved refusal mapping: malformed anchor syntax -> `InvalidArgument`; missing/ambiguous/deleted/reordered/duplicate/wrong-kind anchors or structural changes outside -> `AgentFenceDenied`; stale anchor `textSha256`/base revision/graphHash -> `ConflictError`; both zero mutation with no numeric line fallback.
- D-17 / FR-FOUNDATION-01: code-graph owns no Gnosis HTTP client, bridge endpoint, service credential, or ontology setup route; those remain exclusively in `gnosis-store` (whose bridge routes fail closed `Unauthenticated` now that `provident-electron` `^0.5.0` supplies host capability). code-graph must not provide an alternate transport or unauthenticated loopback fallback.
- Language adapter extension is a new `ParserPort` registration from a separate foundation module only (D-12); core gains no per-language branch, schema remains `emerald-code-graph/1`, and unregistered language -> `UnsupportedLanguage`. Signature-span derivation is TS/JS tokenizer-based for the built-in adapter; an alternate language adapter supplies signature spans only through its own adapter capability, otherwise `OperationUnsupported` (no core language branch).
- D-31 `git-management` integration: `git-management` consumes the declared code-graph public interface — `CodeGraphPort` operations (`parseFile`, `validateGraph`, `compileExport`) **plus** the public pure helpers (`resolveLanguageForProjectPath`, `compareWorktreeText`, `composeWorktreeCandidate`; plus `projectFencedRead` for any future fenced Git reads) — and never sibling internals or a new port operation. Single-source roles: `resolveLanguageForProjectPath` for TS/JS extension lookup (shared with `import-fs`), `compareWorktreeText` for canonical-normalized raw comparison, `composeWorktreeCandidate` for candidate composition and stable-ID `previousGraph` reconciliation. `git-management` reads local worktree files via `GitPort` under its operator-profile path jail (`.git`/symlink/containment/argv/child-process/log hardening owned there), classifies binary/unsupported/added/deleted/unchanged/modified/conflict at its preview boundary using these public helpers + `parseFile`/`validateGraph`/`compileExport`, and stages homogeneous review items through D-23 without code-graph writes. `code-graph` owns only deterministic path-syntax validation, TS/JS extension lookup, raw-text parse/validate/compile candidate composition, canonical-normalized comparison semantics, export byte oracle (`{text, sha256, lineCount, revision}`), and fenced projection reuse; it never calls `GitPort`, never mutates Gnosis/worktree, exposes no write API, and has no post-write verification helper. `git-management` owns preview/apply revalidation, per-file guarded atomic worktree writes, post-write re-read digest verification against `compileExport.sha256` (`ExportMismatch` on mismatch, no further writes), deletion, and conflict revalidation; deletion has no code-graph candidate and reviewed deletion remains with `git-management`/`editor-ui`/`gnosis-store`. Fenced Git reads use `projectFencedRead` (see §4); first increment default-denies all `emerald.git.*` tools under active agent fences before any code-graph call.

## 9. Dependencies and consumers

Consumes `shared-contracts` (including D-30 fence types/digest/predicates consumed as resolved values). Consumers: `gnosis-store`, `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`, `oracle-harness`, (D-30 fence helpers) `mcp-contract`, and (D-31 `CodeGraphPort` operations + public pure worktree sync helpers/projection through the declared public code-graph interface, no sibling internals) `git-management`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
