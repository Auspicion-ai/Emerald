# Emerald — L1 Subdivision Map

- **Status:** DRAFT (design corpus; D-31 Git management design wave applied with adversarial review fixes pending re-review; implementation in progress under frozen canonical gates).
- **Rule:** every dependency edge points to a provider declared in `shared-contracts`; the graph is acyclic. A subdivision never reads or writes a sibling's internal files or state.

## 1. Subdivision table

| Subdivision | Prefix | Kind | Owns (planned paths) | Provides | Consumes | Depends on |
|---|---|---|---|---|---|---|
| `shared-contracts` | `SC` | pure library | `src/shared/emerald/**` | canonical types, validators, refusal/log envelope, ID/path rules, provider ports, clock/id seams | canonical JSON | — |
| `code-graph` | `CG` | pure library + main-half helper | `src/code-graph/**` | `CodeGraphPort`: parse, validate, encode/decode Gnosis graph, compile export, symbol index, import file scan | `ClockPort`, `ProjectFsPort` | `shared-contracts` |
| `gnosis-store` | `GS` | main adapter + bridge process | `src/gnosis/**`, `scripts/gnosis-bridge.mjs` (planned) | `CodeStorePort`: project/file documents, revisions, commits, batch, change feed, fact reads/writes | Gnosis wire contract, `CodeGraphPort` (encode/decode only) | `shared-contracts`, `code-graph` |
| `mcp-contract` | `MC` | catalog library + module tool gate | `src/mcp/**` | `ToolCatalogPort`, tool name/group/parity validation, principal/authority mapping | `shared-contracts` | `shared-contracts` |
| `editor-ui` | `EU` | foundation module `emerald-editor` | `src/modules/emerald-editor/**` | panes/stage, line viewport, editor actions, save/import/export/open/read tools | `CodeGraphPort`, `ProjectFsPort` (read-only import profile), `CodeStorePort`, `ToolCatalogPort` | `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract` |
| `refactor-cascade` | `RC` | foundation module `emerald-refactor` | `src/modules/emerald-refactor/**` | symbol resolution, cascade plan/preview/apply, refactor pane and tools | `CodeGraphPort`, `CodeStorePort`, `ToolCatalogPort` | `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract` |
| `ai-tooling` | `AI` | foundation module `emerald-intelligence` | `src/modules/emerald-intelligence/**` | embeddings/fact compilation, attribution matching, semantic search, proposals, attribution pane and tools | `CodeStorePort`, `CodeGraphPort`, `EmbeddingPort`, `AttributionPort`, `ToolCatalogPort` | `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract` |
| `test-instrumentation` | `TI` | foundation module `emerald-tests` | `src/modules/emerald-tests/**` | debug test run, line execution counts/timings, latest-run query, test pane and tools | `CodeStorePort`, `CodeGraphPort`, `TestRunnerPort`, `ToolCatalogPort` | `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract` |
| `git-management` | `GM` | foundation module `emerald-git` | `src/modules/emerald-git/**` | GitPort local Git adapter, `emerald.git.*` tools, `pane-emerald-git`, export/import sync staging, operator Git profile consumer | `CodeStorePort` (read-only), `CodeGraphPort`, `ToolCatalogPort`, D-23 event bus, operator Git profiles | `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract` |
| `oracle-harness` | `OH` | test/packaging library | `tests/**`, `scripts/verify-*.mjs` (planned) | deterministic fixtures, oracle comparators, E2E battery drivers, preflight checks | all declared ports only | `shared-contracts`, `mcp-contract` |

## 2. Dependency order (acyclic)

```text
shared-contracts
  ├── mcp-contract
  ├── code-graph
  │     └── gnosis-store (bridge adapter)
  ├── editor-ui        <- code-graph, gnosis-store, mcp-contract
  ├── refactor-cascade <- code-graph, gnosis-store, mcp-contract
  ├── ai-tooling       <- code-graph, gnosis-store, mcp-contract
  ├── test-instrumentation <- code-graph, gnosis-store, mcp-contract
  └── git-management   <- code-graph, gnosis-store, mcp-contract
oracle-harness -> (all public ports only; never private module internals)
```

No back-edge is permitted. `code-graph` does not import `gnosis-store`; persistence is injected through `CodeStorePort` at a module composition boundary. `mcp-contract` does not import feature modules; feature modules register with its `ToolCatalogPort`.

## 3. Foundation module mapping

| Foundation module | Main half | Client half | Declared surfaces |
|---|---|---|---|
| `emerald-editor` | own tools, `gnosis` service, draft record family, storage root `emerald-drafts` | editor/explorer/symbols panes, editor stage template, actions for open/import/save/export | panes `pane-emerald-explorer`, `pane-emerald-symbols`; template `editor`; tools `emerald.project.*`, `emerald.file.*`, `emerald.symbol.find`, `emerald.capabilities` |
| `emerald-refactor` | own tools, `gnosis` service, preview record | refactor pane, diff stage template | pane `pane-emerald-refactor`; template `diff`; tools `emerald.refactor.*` |
| `emerald-intelligence` | own tools, `gnosis` service, optional embedding/attribution provider handles | attribution pane, search stage template | pane `pane-emerald-attribution`; template `search`; tools `emerald.search.semantic`, `emerald.attribution.*`, `emerald.fact.compile` |
| `emerald-tests` | own tools, `gnosis` service, test runner child process | tests/probs panes, test rows | panes `pane-emerald-tests`, `pane-emerald-problems`; tools `emerald.tests.*` |
| `emerald-git` | own tools, read-only `gnosis` service, GitPort child-process adapter, `git-profiles` operator settings/consumer | Git management pane, status/diff/branch/commit/sync actions | pane `pane-emerald-git`; group `emerald-git`; tools `emerald.git.*` |

Foundation's own `menus`, `workspace`, and `tiles` modules remain foundation-owned and are not re-authored. Module tool registration follows the host's manifest declaration rules: internal names are `module:<module>.<tool>`, public leaves use the boot-owned `emerald` namespace, and duplicate leaves refuse the whole module (`app-namespace-claimed`). No module calls another module directly.

## 4. Ownership and boundary rules

- Only `gnosis-store` owns the Gnosis bridge and the engine bearer token; no other subdivision or module manifest carries the token.
- Only `code-graph` defines the `emerald-code-graph/1` encode/decode/export rules. `gnosis-store` uses that port; it does not hand-build node values.
- `editor-ui` never writes a workspace file path; only `code-graph`'s `ProjectFsPort` reads an import root, and export output is returned to the caller or offered through a declared save dialogue.
- `refactor-cascade` never edits a graph directly; it builds a plan and submits via `CodeStorePort.commitBatch`.
- `ai-tooling` never mutates source files or refactor plans; it proposes facts/attributions through its own tools.
- `test-instrumentation` never edits source; it records derived test-run documents/facts through `CodeStorePort`.
- `mcp-contract` owns catalog/parity validation; feature modules own their tool handlers and UI action bindings.
- `git-management` (`emerald-git`) owns only operator-approved export-worktree Git operations and a constrained local `GitPort`; it never writes Gnosis directly and stages explicit two-way sync import through D-23 to `editor-ui`/D-24 approval. Its `gnosis` service access is read-only; no network/remote/credential Git operations exist in the first increment.
- Agent work fences (D-30) are a cross-cutting authority layer: `shared-contracts` owns the closed `emerald-agent-fence/1` model/validation/intersection/digest and pure predicates; `mcp-contract` resolves immutable fence context from the trusted invocation handle/request envelope and enforces gate pre-checks; `code-graph` owns insertion-stable anchor reconciliation, signature projection, and section-edit validation helpers; owning handlers enforce projections/edit/plan/derived scopes; `gnosis-store` bridge re-enforces operator policies on every store route; `editor-ui` locks review staging/approval to the fence. Human window UI and D-20 review actions remain unfenced.
- `editor-ui` consumes `ProjectFsPort` (provided by `code-graph`) only through operator-configured `ImportProfile` roots; tool arguments never carry arbitrary host paths. Principal/role/groups come only from `PrincipalResolver` opaque handles, never from renderer-constructed objects.
- D-17 bridge authentication/identity binding is ruled Option A (2026-12-22; FR-FOUNDATION-01 addressed by `provident-electron` `^0.6.0`/D-29); runtime modules declare `auth:'host-capability'` with the closed manifest request member `capability:{audience,scope,keyIdRef}`; bridge routes fail closed `Unauthenticated` on missing/invalid capability or unavailable control channel.

## 5. Canonical single source

Canonical tool names, provider ports, node/relation vocabulary, UI surfaces, limits, refusals, fault points, and attack vectors are declared only in `strata/canonical/*.json`. This document states ownership and edges; it does not duplicate those tables.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->

## 6. Companion breakdown

See `strata/L1/component-breakdown.md` for the elaborated component responsibilities, state/data, boundaries, implementation units, and dependency waves; `strata/L1/playwright-session-tests.md` for the Playwright live-session test design.
