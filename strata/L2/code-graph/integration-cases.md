# Code Graph — Integration Cases

- **Subdivision:** `code-graph` · **Prefix:** `CG` · All invalid cases assert canonical refusal, structured redacted log, no mutation, no throw.

| ID | Scenario | Steps / inputs | Expected outcome / refusal | Required log assertion (invalid) | AV | Parity |
|---|---|---|---|---|---|---|
| **CG-IT-01** | TS/JS parse happy | parse fixture `a.ts` with const/function/class/call/import | graph has root, ordered lines, nested blocks, declarations, invocations, relations; `validateGraph` ok | N/A | N/A | P3 |
| **CG-IT-02** | Encode -> Gnosis -> decode | encode valid graph for documentId `doc-1`; decode wire graph; inspect node/edge kinds | byte-equal canonical graph; exactly one `DocHead`/`DocEnd`; `DocChild` tree and `NextSection` spine present; line values are raw text; every wire node `kind:'Content'` and every edge kind built-in, with no `Block`/`Line`/`Declaration`/`Invocation` in `Node.kind`/`Edge.kind` | N/A | N/A | P3 |
| **CG-IT-03** | Deterministic export oracle (D-07 interim) | compile same graph twice; compile edited graph; compare golden bytes; when future Gnosis wiki-specific compile spec (not accepted) exists compare its result against this compiler | identical bytes/SHA-256 for same graph; exact golden bytes for fixture; final newline honored; interim compiler returns text to client and remains verifier/oracle for any engine route adoption | N/A | N/A | P3 |
| **CG-IT-04** | Malformed graph structure | decode graph missing `DocEnd`; duplicate node id; declaration off line; block overlap; unknown relation type; custom ontology name in `Node.kind`/`Edge.kind`; closed-input wrong/missing/extra key | `GraphInvalid`/`InvalidArgument`/`GraphTooLarge`/`MissingField`/`UnknownField`; no graph returned | error/warn; refusal; field JSON pointer; bounded detail; correlationId | AV-04 | P2 |
| **CG-IT-05** | Schema mismatch | decode file root with `schema:'emerald-code-graph/2'` | `SchemaMismatch` | error; refusal=SchemaMismatch; subject canonical schema | AV-17 | P2 |
| **CG-IT-06** | Path traversal import | scan/read root with `../outside.ts`, symlink -> outside, absolute path, NUL path | `PathOutsideProject`/`PathInvalid`; outside file bytes never returned | warn; refusal; field; no raw host path in detail | AV-03 | P2 |
| **CG-IT-07** | Oversize/deep source | file > `MAX_SOURCE_FILE_BYTES`, lines > max, nesting > `MAX_BLOCK_DEPTH`, block count > max, line > max chars | `FileTooLarge`/`OversizeInput`; zero graph output | warn; limit key; refusal; bounded detail | AV-07, AV-13 | P2 |
| **CG-IT-08** | Parse failure and timeout | invalid UTF-8, unbalanced braces, fault-injected parse timeout | `ParseFailed`/`ParseTimeout`; no partial graph | warn; refusal; line/column field; timeout detail names limit | AV-04, AV-07 | P2 |
| **CG-IT-09** | Symbol index ambiguity | two declarations with same name/scope plus a call | `buildSymbolIndex` returns `AmbiguousSymbol` for duplicate; unresolved call remains target null, no guessed edge | warn; refusal; subject symbol; no raw source | AV-06 | P2 |
| **CG-IT-10** | Prototype-polluting node value | decode node value `{"kind":"declaration","__proto__":{...}}` / duplicate key | `InvalidArgument`/`GraphInvalid`; no pollution | warn; field; refusal | AV-14 | P2 |
| **CG-IT-11** | Export mismatch | compile graph, then feed mismatched digest to receipt post-check (integration with editor/gnosis) | `ExportMismatch`; no commit receipt success | error; refusal=ExportMismatch; subject digest; correlationId | AV-16 | P2 |
| **CG-IT-12** | Unsupported language | parse/read `.py` with default TS/JS registry and no registered adapter | `UnsupportedLanguage`; no fallback parser; no per-language branch in core | warn; refusal; field=language; no file content logged | AV-04 | P2 |
| **CG-IT-13** | Unresolved/external reference representation | graph with `resolution:'unresolved'` and `'external'` invocations, target null; validate/encode/decode; project reference validation/cascade request over unresolved same-name | validate/encode/decode preserve resolution and target null; no fake `Link`/`Relation` edge; consuming project reference validation returns `UnresolvedReference` on unresolved same-name; no mutation | warn; refusal=UnresolvedReference; subject docId/line; no source | AV-06 | P2 |
| **CG-IT-14** | Graph payload boundary | encoded graph payload exactly `MAX_GRAPH_PAYLOAD_BYTES` then +1; node count exact `MAX_NODES_PER_GRAPH` max-line fixture | exact passes; +1 `OversizeInput`/`GraphTooLarge`; max-line valid graph (root+lines+blocks+decls) encodes/decodes; no partial graph | warn; refusal; limit key; no payload body | AV-07, AV-13 | P2 |
| **CG-IT-15** | D-10 project snapshot materialization | decode/validate/compile two committed source-file graphs via `CodeGraphPort` ordered by project-relative path; repeat run; compare per-file bytes/SHA-256 | deterministic path-ordered snapshot bytes equal per-file `compileExport` goldens; no source graph mutation or disk write; test-run payload schema stays owned by `test-instrumentation` | N/A | AV-16 | P3 |
| **CG-IT-16** | D-12 alternate language adapter through ParserPort | register a separate test adapter module for language `python` through `ParserPort`; parse a `.py` fixture; attempt parse of an unregistered language; register duplicate language id | registered adapter dispatches without a code-graph core language branch and graph schema stays `emerald-code-graph/1`; unregistered language -> `UnsupportedLanguage`; duplicate -> `InvalidArgument`; no file content in logs | warn; refusal; field language; no source | AV-04 | P2 |
| **CG-IT-17** | D-04 stable local IDs across edits | parse file A with `const a = 1, b = 2;` and an invocation; reparse with `previousGraph` after rename/insert; also pass invalid/unsupported `previousGraph` | unchanged sibling block/line/declaration/invocation IDs preserved; new IDs after `nextLocalId`; removed IDs never reused; cross-file reference to `b` still resolves; invalid `previousGraph` -> `SchemaMismatch`/`GraphInvalid` with no mutation | N/A (invalid path: error/warn; refusal; field; no source) | AV-06 | P2 |

## Review notes

- `CG-IT-04` must cover each structural violation as a separate assertion row in the case driver.
- `CG-IT-10` is the codec boundary check for `SC-UT-11`; both are required.
- `CG-IT-13` cross-checks the consuming `refactor-cascade` unresolved-reference boundary (`RC-IT-06`); code-graph itself preserves the explicit `resolution` payload and fabricates no edge.
- `CG-IT-17` invalid sub-path log assertion applies to the invalid `previousGraph` case; the happy reconciliation path has no refusal log.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
