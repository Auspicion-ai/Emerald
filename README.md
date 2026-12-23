# Emerald

Emerald is the coding application and agent harness for the Auspicion suite, designed as a modular system on the `provident-electron` / `provident-ssr` foundation (sibling pattern: Astrographer). The Gnosis engine is the authoritative store for project and file state.

Design corpus: [`strata/`](strata/README.md). Status: **FROZEN design corpus — rulings through D-28; implementation started against `provident-electron` 0.5.0 (`hostRange ^0.5.0`)**. 0.5.0 supplies the FR-FOUNDATION-01 capability/control channel; implementation unit 1 (shared-contracts) is in progress. Feature requests: Gnosis file compile-export request (rejected; client-side compile per D-25: `strata/L1/feature-requests/FR-GNOSIS-01-file-export-text.md`), foundation authenticated service handle (`strata/L1/feature-requests/FR-FOUNDATION-01-authenticated-service-handle.md`, addressed by `provident-electron` 0.5.0), and accepted internal feature request Review Required (`strata/L1/feature-requests/FR-EMERALD-01-review-required.md`, D-19).

Key design points:

- VS Codium-inspired, line-enumerated editor with syntactic colorization, authored through the provident graph.
- Source files are stored as a recursive `file -> block -> line -> declaration/invocation` graph in Gnosis (`emerald-code-graph/1`); save commits the graph and compiles a deterministic text export. The workspace file is import/export only, never authority.
- Deterministic declaration/reference/call/construction interconnections and previewed, atomically applied cascading refactors across files.
- UI/MCP feature parity through one catalog, gate, and handler per action.
- Grounded, citation-bearing AI tooling: embeddings/fact compilation for Gnosis, spec/feature/request/defect attribution, and semantic search.
- Deterministic debug test instrumentation: per-test executed line counts and per-line total/average execution times for the most recent debug test run.

## Corpus commands

```sh
node strata/tools/docs-generate.mjs
node strata/tools/docs-lint.mjs
```
