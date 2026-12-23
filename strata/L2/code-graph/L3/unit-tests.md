# Code Graph — L3 Unit Tests

- **Harness:** vitest, fixed Clock/Id, fault-injected parser/export seams, golden TS/JS fixtures under `tests/fixtures/emerald/code-graph/`, temp directories for import-fs with symlink fixtures.
- **Implementation status (unit 2):** core operations and hardening tests are implemented in `src/code-graph/**` and `tests/unit/code-graph/**` (parser/tokenizer, validation, codec incl. project-manifest, export, symbol index/cross-file import resolution, import-fs fd-walk, port logging boundary); rows requiring exact payload/node-count boundary fixtures or multi-file snapshot drivers remain partial.
- **Common invalid assertion:** every invalid row returns the named canonical refusal, emits one structured redacted log record, leaves inputs/store/fixtures unchanged, and leaves no uncaught throw or unhandled rejection.

| ID | Case | Input / steps | Expected | Log assertion (invalid) | AV |
|---|---|---|---|---|---|
| **CG-UT-01** | parse TS happy | fixture with import, const, function, class, call, construction | valid graph; root `f:root`; contiguous lines; nested blocks; declarations/invocations with canonical ids; deterministic relation set | N/A | N/A |
| **CG-UT-02** | parse JS happy | JS function + reference | valid graph; language javascript; same canonical structure | N/A | N/A |
| **CG-UT-03** | parse no-op empty file | empty `.ts` | valid graph with 0 lines, one root, no blocks; export `""`; encode has one node + sentinels | N/A | N/A |
| **CG-UT-04** | final newline fidelity | fixture with and without final newline; CRLF input | export matches normalized LF and final-newline flag; original EOL metadata recorded | N/A | N/A |
| **CG-UT-05** | validate graph happy | golden graph | `ok:true`; canonical normalized copy; input object unchanged | N/A | N/A |
| **CG-UT-06** | validate structural violations | missing root; duplicate node id; overlapping blocks; line gap; declaration on wrong line; unknown relation | `GraphInvalid` each; no graph | error/warn; refusal; field; bounded detail | AV-04 |
| **CG-UT-07** | validate schema mismatch | schema `emerald-code-graph/2` | `SchemaMismatch` | error; refusal; subject schema | AV-17 |
| **CG-UT-08** | encode/decode round-trip | valid graph, documentId `doc-1` | wire has one `DocHead`/`DocEnd`, `DocChild` tree, `NextSection` chain, Relation edges; every wire Node.kind is `Content` and edge kinds are built-in with no ontology type name in kind/edge.kind; decode equals canonical graph | N/A | N/A |
| **CG-UT-09** | decode malformed wire | two DocHead; missing DocEnd; node not Content; custom `Node.kind:'Block'` or `Edge.kind:'Block'`; value non-JSON; extra edge; extra key | `GraphInvalid`/`InvalidArgument`; no graph | warn/error; field; refusal | AV-04 |
| **CG-UT-10** | prototype-polluting node JSON | structured value with `__proto__`, duplicate key, `constructor` | `InvalidArgument`; no pollution | warn; field; refusal; no raw value | AV-14 |
| **CG-UT-11** | export determinism (D-07 interim / Gnosis rejected export request oracle) | compile same graph twice and with shuffled internal arrays; compare to golden; simulated engine-route adoption compares against this oracle | byte-identical `text`/`sha256`/`lineCount`/`revision`; goldens match; no disk or network access; compiler retained as verifier/oracle | N/A | N/A |
| **CG-UT-12** | export failure and mismatch | injected export fault; mismatched digest check | `ExportFailed`; `ExportMismatch` at receipt check; no partial bytes | error; refusal; correlation; no stack | AV-16 |
| **CG-UT-13** | source limits | >1 MiB file; >20000 lines; >4096 chars line; block depth 65; block count 4097 | `FileTooLarge`/`OversizeInput`; no parse | warn; limit key; refusal | AV-07 |
| **CG-UT-14** | parse timeout | fault at tokenizer after 1 ms; Clock advanced over limit | `ParseTimeout`; parser stops; no graph | warn; refusal; limit detail | AV-07 |
| **CG-UT-15** | parse failure | unbalanced brace; invalid token; invalid UTF-8 at read | `ParseFailed`; no partial graph | warn; refusal; line/col field; no source text | AV-04 |
| **CG-UT-16** | unsupported language | parse Python input with default TS/JS registry only | `UnsupportedLanguage`; no fallback parser or core per-language branch | warn; field language; refusal | AV-04 |
| **CG-UT-17** | import path jail | temp root with `../out.ts`, symlink to outside, absolute path, NUL path, backslash, 1025-char path | `PathOutsideProject` / `PathInvalid`; outside bytes never read | warn; refusal; field; no raw host path | AV-03 |
| **CG-UT-18** | scan bounds | root with > `MAX_PROJECT_FILES` entries; unsupported files; special FIFO | `TooManyFiles`; unsupported omitted; special entries skipped/refused without blocking | warn; refusal; subject root hash | AV-07, AV-13 |
| **CG-UT-19** | symbol index happy | two files, exported decl + import + call | deterministic index; invocation target resolved exactly once; relation types correct | N/A | N/A |
| **CG-UT-20** | symbol ambiguity | duplicate declaration name/scope; two matching imports | `AmbiguousSymbol` for duplicate index; ambiguous invocation target null, no guessed edge | warn; refusal; subject symbol | AV-06 |
| **CG-UT-21** | stable IDs + multi-declaration line | `const a = 1, b = 2;` in file A referenced from B; rename `a` to `longName` and reparse with previousGraph; also insert lines; include invocation nodes | `b` and all sibling block/line/declaration/invocation IDs unchanged; cross-file reference to `b` still resolves; new IDs after `nextLocalId`; no stale `UnresolvedReference`; removed IDs never reused; positions absent from IDs | N/A | N/A |
| **CG-UT-22** | import scan/read happy | temp approved root with two TS files and an unsupported `.txt`; scan then read one TS | sorted refs omit `.txt`; read returns exact UTF-8 bytes/text+language; no write; no raw host path in result/log | N/A | N/A |
| **CG-UT-23** | TOCTOU symlink swap | replace a path with outside symlink between scan and read/open; verify fd-based path check | `PathOutsideProject`; outside bytes never returned; no realpath cache reuse; no throw | warn; refusal; field; no raw path | AV-03 |
| **CG-UT-24** | D-04 ontology mapping and base graph kinds | encode valid file graph with block/line/declaration/invocation; decode; feed custom ontology name in `Node.kind`/`Edge.kind`; verify ontology annotations are derived only | encoded nodes all `kind:'Content'`/edges built-in; logical mapping yields `Block`/`Line`/`Declaration`/`Invocation` and no custom annotation for file root; codec invokes no ontology route; custom kind refused `GraphInvalid`; no mutation | warn/error; refusal; field; no ontology/token detail | AV-04 |
| **CG-UT-25** | D-12 ParserPort registry | built-in TS/JS default resolves and parses; register a fixture alternate-language `ParserPort`; duplicate language id; unregistered language | default TS/JS parses; alternate adapter dispatches with schema `emerald-code-graph/1` and no core language branch; duplicate -> `InvalidArgument`; unregistered -> `UnsupportedLanguage`; adapter list not mutated | warn; refusal; field language; no source text | AV-04 |
| **CG-UT-26** | D-04 unresolved/external payload representation | graph with `resolution:'unresolved'` and `'external'` invocations target null; validate/encode/decode/buildSymbolIndex | valid graph; no `Link`/`Relation` edge fabricated; decode preserves resolution and target null; index keeps target null plus diagnostics; no heuristic resolution; no mutation | N/A | AV-06 |
| **CG-UT-27** | D-10 snapshot compilation bytes | decode/validate/compile two source-file graphs ordered by path; repeat; malformed member graph | deterministic path-ordered bytes/SHA-256 equal per-file exports; no writes or disk reads; malformed member returns named refusal with no partial bytes | warn/error; refusal; field; no source | AV-16, AV-04 |
| **CG-UT-28** | graph payload/node count boundary | encoded payload exactly `MAX_GRAPH_PAYLOAD_BYTES` then +1; node count exact `MAX_NODES_PER_GRAPH` then +1; max-line valid fixture (root + lines + blocks + declarations/invocations) | exact limits pass and round-trip; +1 -> `OversizeInput`/`GraphTooLarge`; no partial wire/graph; no payload body logged | warn; refusal; limit key; no raw payload | AV-07, AV-13 |
| **CG-UT-29** | previousGraph refusal and non-reuse | corrupt `previousGraph`, schema `emerald-code-graph/2` previousGraph, removed invocation then new node | `GraphInvalid`/`SchemaMismatch` with no mutation; removed IDs never reused; new IDs monotonic after `nextLocalId`; input previousGraph untouched | error/warn; refusal; field; no source | AV-04 |
| **CG-UT-30** | closed-input shape validation across operations | for parse/validate/compile/encode/decode/buildIndex/scan/read/createParserRegistry: missing required key, wrong type, extra key, bad correlationId | `MissingField`/`InvalidArgument`/`UnknownField` as applicable; no mutation; no partial output; one structured log per refusal | warn; refusal; field; bounded redacted detail; correlationId | AV-04 |

## Integration-test review

| L2 case | Classification | Note |
|---|---|---|
| CG-IT-01 | covered | CG-UT-01/02/03/04 |
| CG-IT-02 | covered | CG-UT-08/24 |
| CG-IT-03 | covered | CG-UT-11 |
| CG-IT-04 | covered | CG-UT-05/06/09/24/30 |
| CG-IT-05 | covered | CG-UT-07 |
| CG-IT-06 | covered | CG-UT-17/23 |
| CG-IT-07 | covered | CG-UT-13/28 |
| CG-IT-08 | covered | CG-UT-14/15 |
| CG-IT-09 | covered | CG-UT-19/20 |
| CG-IT-10 | covered | CG-UT-10 |
| CG-IT-11 | partial | compile fault/digest mismatch/empty-file export covered; L2 integration must exercise save receipt + Gnosis commit boundary |
| CG-IT-12 | covered | CG-UT-16/25 |
| CG-IT-13 | covered | CG-UT-26/21 cover unresolved/external representation and preservation; consuming `UnresolvedReference` refusal is exercised at the cascade boundary (`CG-IT-13` driver + `RC-IT-06`) |
| CG-IT-14 | partial | limits and zero-line/block/symbol-watermark checks covered; exact `MAX_NODES_PER_GRAPH`/`MAX_EDGES_PER_GRAPH`/payload byte boundary fixtures remain pending |
| CG-IT-15 | partial | per-file decode/validate/compile determinism covered; two-file path-ordered snapshot driver remains pending |
| CG-IT-16 | covered | CG-UT-25 |
| CG-IT-17 | covered | CG-UT-21/29 |

**Missing L2 recommendation:** add exact `MAX_NODES_PER_GRAPH`/`MAX_EDGES_PER_GRAPH`/`MAX_GRAPH_PAYLOAD_BYTES` exact/+1 boundary tests and an explicit two-file D-10 snapshot driver; real save-receipt/commit boundary remains `gnosis-store`/`editor-ui` integration.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
