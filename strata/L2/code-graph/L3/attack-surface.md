# Code Graph — L3 Attack Surface

- **Status:** DRAFT.
- **Ruled decisions:** D-04, D-07, D-10, D-12, D-17 (no Gnosis transport in this library; FR-FOUNDATION-01 boundary note).

## 1. Trust boundaries and assets

- **Boundary:** untrusted source bytes and paths cross into the parser/import reader; stored Gnosis graph JSON crosses into decode; graph crosses into export and symbol indexing. code-graph has no Gnosis HTTP client, bridge endpoint, or bearer token (D-17 / FR-FOUNDATION-01); engine and ontology calls stay at `gnosis-store`.
- **Assets:** parser/process availability, integrity of canonical graph/export, project root containment, no prototype pollution, deterministic output, stable local IDs across edits, explicit unresolved/external state, redacted logs.
- **Attacker:** malicious project file / import path / crafted graph document / hostile logs; can supply arbitrary bytes, deeply nested code, huge lines, invalid UTF-8, symlinks, hand-crafted graph values, custom ontology names in graph kinds, or source text/path tokens aimed at logs.
- **Preconditions:** attacker can place a file under an import root, supply a graph payload through a store/test client, or supply a stale/corrupt `previousGraph`.

## 2. Local vector table

| Local vector | Global AV | Capability/precondition | Impact | Mitigation / refusal | Unit tests | Battery | IT anchor / status |
|---|---|---|---|---|---|---|---|
| Import path escapes root | AV-03 | filename `../secret`, symlink, absolute path | read outside project | canonical path syntax + realpath containment via no-follow fd walk; no cross-call realpath cache -> `PathInvalid`/`PathOutsideProject` | CG-UT-17/23 | ATK-E2E-04 | CG-IT-06 covered |
| Malformed graph or ontology kind accepted | AV-04 | hand-crafted graph missing sentinel/duplicate node/bad line parent/custom ontology name in `Node.kind`/`Edge.kind` | corrupt export/refactor; broken authority or contract drift | structural validator + codec -> `GraphInvalid`/`InvalidArgument`; every encoded node `kind:'Content'`/built-in edge kinds; custom ontology types are annotations only, never graph kinds | CG-UT-06/09/15/24/30 | ATK-E2E-03 | CG-IT-04 covered |
| Parser resource exhaustion | AV-07 | 1 MiB minified file, 65-deep braces, 100k-line file, catastrophic regex | UI freeze/process kill | pre-parse byte/line/line-length caps, depth/block caps, timeout, payload/node caps -> `FileTooLarge`/`OversizeInput`/`GraphTooLarge`/`ParseTimeout` | CG-UT-13/14/18/28 | ATK-E2E-08 | CG-IT-07/08/14 covered |
| Prototype pollution in node value | AV-14 | crafted declaration JSON with `__proto__` or duplicate key | global pollution/logic bypass | canonical JSON parser forbidden keys/duplicates -> `InvalidArgument` | CG-UT-10 | ATK-E2E-03 | CG-IT-10 covered |
| Nondeterministic/mismatched export | AV-16 | array/order differences, injected compiler drift, divergent engine route or snapshot | silent source corruption | canonical ordering, D-07 interim byte oracle, digest post-check, optional future Gnosis wiki-specific compile spec adoption verified against oracle -> `ExportMismatch`; D-10 snapshot decode/validate/compile deterministic | CG-UT-11/12/27 | ATK-E2E-12 | CG-IT-03/11/15 (CG-IT-11 receipt boundary in editor partial) |
| Ambiguous symbol resolved by guess | AV-06 | duplicate declaration/import names, unresolved target null | wrong cascade edits | `AmbiguousSymbol` or target null; unresolved/external resolution preserved with no fake Link/Relation; `UnresolvedReference` at consuming cascade boundary; stable IDs across edit | CG-UT-19/20/21/26/29 | ATK-E2E-05 | CG-IT-09/13/17 covered |
| Unsupported language fallback | AV-04 | `.py` file passed to default TS/JS registry | wrong graph / per-language branch | D-12 `ParserPort` registry; default TS/JS adapter; alternate adapters are separate modules; unregistered -> `UnsupportedLanguage`; duplicate registration -> `InvalidArgument` | CG-UT-16/25 | ATK-E2E-03 | CG-IT-12/16 covered |
| Raw source/path/token leakage in logs or unexpected Gnosis transport | AV-09 | hostile file/graph text or caller detail; attempted token/bridge dependency | secret/raw-path disclosure; D-17 bypass | redacted structured refusals (no source/raw host path/token/cookie/capability/stack); code-graph has no Gnosis HTTP/bridge/token and supplies no unauthenticated fallback; `gnosis-store` bridge fails closed `Unauthenticated` with `provident-electron` `^0.5.0` | CG-UT-14/15/17/23/30 | ATK-E2E-06 | CG-IT-06 covered |

## 3. Explicit assertions

- **Happy-path control:** CG-UT-01/02/08/11/24/25/27 prove valid files produce exact canonical graphs/Content-only wire payloads, registered adapters dispatch, and deterministic export/snapshot bytes.
- **Malformed negative:** all invalid rows return refusal with no graph/bytes and no outside read; invalid `previousGraph` and custom ontology kinds are refused without mutation.
- **Log verification:** parse/import/codec/export refusals carry required structured fields, bounded detail, no source snippet/raw host path/token/capability/stack; one record per boundary; no Gnosis credential exists in this library.
- **Accepted exceptions:** No accepted exception. Gnosis rejected export request (engine export route) and FR-FOUNDATION-01 (bridge host capability) are tracked external dependency feature requests, not exceptions or boundary weakenings.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
