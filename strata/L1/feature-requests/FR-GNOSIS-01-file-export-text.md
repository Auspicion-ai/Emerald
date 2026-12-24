# Gnosis rejected export request — Compile a stored file graph to text during/after save

- **Requester:** Emerald (D-07 ruling)
- **Owner requested:** Gnosis engine
- **Date:** 2026-12-22
- **Status:** **REJECTED by Gnosis (2026-12-22).** Gnosis stated compilation is the client's responsibility. A separate pending Gnosis feature may later add a custom wiki-specific spec for compiling; it is not accepted and is not a dependency. Emerald client-side deterministic `code-graph.compileExport` is the authoritative implementation (D-25).

## Outcome (2026-12-22)

Gnosis rejected engine-side file export compilation. The feature request is retained as a record only; no Gnosis route is expected. If Gnosis later implements the separately pending custom wiki-specific spec feature, Emerald may optionally adopt it behind `CodeExportPort` while keeping the client compiler as oracle/verifier.

## Problem

Emerald stores each source file as an `emerald-code-graph/1` Gnosis document. On save, Emerald must return the compiled source text to the Emerald client. The D-07 ruling asks that the file be compiled to text in the same manner as a Gnosis document, and if the engine cannot return that text, this feature request is prepared.

**Measured gap:** Gnosis has no compile/export route for a stored graph document (`route_bijection()` has CRUD/fact/query/changes routes only; `docs/specs/engine-wire-contract.md` documents no document-text compiler). Documents store nodes/edges, not compiled source text.

## Proposed contract (for Gnosis review)

Add an engine-side, read-only, schema-aware export route. Suggested shape:

```text
POST /documents/:id/compile-export        (Bearer required; read-only, no mutation, no /changes row)
{ schemaVersion: 1, idFormat: "opaque-string-v1",
  payload: { method: "compileDocumentExport",
             args: { caller, documentId, schema: "emerald-code-graph/1", baseRevision? } } }

200 { method: "compileDocumentExport", resultVersion: 2,
      result: { documentId, revision, schema: "emerald-code-graph/1",
                text: "<compiled UTF-8 file text>", sha256: "<hex>", lineCount: <int> } }
```

- `baseRevision` optional; if supplied and stale, answer `409 conflict` with no mutation (or document the exact rule).
- Unknown/unsupported schema -> `422 schema_mismatch` (or the engine's canonical schema code).
- Invalid graph for the schema -> `400 validation_error`.
- Engine unavailable/persistence failure -> existing §11 mapping; malformed answer is the consumer's `EngineError`.
- Response `text` is UTF-8 with `\n` line endings and the file's declared final-newline policy; `sha256` is over UTF-8 bytes; `lineCount` is the number of line nodes.
- No side effects: no revision bump, no change row, no content write; export is derived and deterministic.
- The compiler must be driven only by node/edge graph data (stable node IDs, line text, file metadata) and must not read the host filesystem or execute code.

## Acceptance criteria

1. Given a valid `emerald-code-graph/1` graph, route returns byte-identical UTF-8 text + SHA-256 + line count across repeated calls.
2. Missing/extra/dangling nodes or invalid sentinels refuse with the documented validation/schema code and zero mutation.
3. Missing/wrong Bearer -> `401 unauthenticated`; no token/body leakage in errors.
4. No `/changes` row, revision, epoch, or journal entry changes on export.
5. Works for a document created/updated through `createDocument` + `updateDocument` (or batch) and for a max-limit graph under the documented caps.
6. Conformance vectors and wire contract appendix added upstream; consumer then adopts via `CodeExportPort`.

## Emerald interim and adoption

Until accepted, Emerald's `code-graph.compileExport` compiles from the decoded Gnosis graph deterministically and records the digest in the save receipt (D-07 Option A fallback). When the Gnosis route lands, `CodeExportPort` selects the engine route and keeps Emerald's compiler as the oracle/verifier; no second authority is introduced.

## Alternatives considered

- Keep compilation entirely consumer-side (works now; does not satisfy engine-side wording).
- Return raw graph and let client compile (current `getDocument` does return the graph; this request is specifically for compiled text from the engine).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
