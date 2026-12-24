# Emerald — L1 Implementation Plan

- **Status:** FROZEN for implementation — design corpus rulings through D-31 recorded; D-31 Git management design wave applied, adversarial review and final delta confirmations passed, frozen for implementation; `provident-electron` 0.6.0 (published 2026-12-24) supplies FR-FOUNDATION-01 host capability/control channel and 0.6.0 extensions; canonical `hostRange` pinned to `^0.6.0`; implementation started at unit 1 (shared-contracts).
- **Date:** 2026-12-22
- **Scope:** top-level architecture, product boundaries, decision register, dependency order, and freeze gates; implementation proceeds under the per-unit red→green→verify rule.
- **Normative sources:** `strata/canonical/*.json` (single source), `strata/L1/module-map.md`, `strata/L1/e2e-test-plan.md`, `strata/L1/attack-surface-analysis.md`, `strata/L1/oracle-and-exceptions.md`, `strata/L1/L3-authoring-guide.md`.

## 1. Product goals

Emerald is the coding application and agent harness of the Auspicion suite. It gives a human and an MCP caller the same editing capability over a project whose authoritative state is a Gnosis graph, not a folder of files.

1. Open a project whose files are Gnosis documents in one Emerald project wiki.
2. Display an edited file in a VS Codium-style line-enumerated editor with syntactic text colorization.
3. Break every source file into the canonical hierarchy `file -> block (recursive) -> line -> declaration/invocation`, store that hierarchy in Gnosis, and compile a deterministic text export from it on save.
4. Deterministically connect declarations to references, calls, constructions, assignments, type references, etc.; a change to a declaration can produce a previewed cascading refactor of every reference.
5. Keep UI and MCP at feature parity: every UI action calls the same tool handler an agent can call under the same authorization gate.
6. Provide AI tooling as grounded, citation-bearing proposals: vector embeddings and fact compilation for Gnosis, intelligent attribution of spec/feature/request/defect to code segments, and semantic search.
7. Provide deterministic test instrumentation: under sufficient debug settings, match each test to executed lines with per-test execution counts and per-line average and total execution time for the most recent run.

## 2. Non-goals

- Replacing VS Code or VS Codium wholesale, or porting VS Code extensions.
- Multi-user real-time collaborative editing; optimistic concurrency with explicit conflict is the model.
- Saving directly to an on-disk workspace file as authority. Disk files are import sources and compiled exports only.
- Editing Gnosis, Provident-Electron, Provident-Node, or `provident-ssr` inside this repository.
- Letting an AI provider mutate a graph, approve a refactor, or grant authority on its own.
- Arbitrary-language parsing in the first vertical slice; language adapters are pluggable, with a limited declared set.

## 3. Architecture

```text
 Human UI (Provident graph panes/stage)        MCP client (agent)
              \                                  /
               \-- UI action -> same tool handler --/
                              |
                    +---------+----------+
                    | mcp-contract gates |
                    +---------+----------+
                              |
      +-----------+-----------+-----------+----------------+----------------+
      |           |                       |                |                |
 editor-ui   refactor-cascade        ai-tooling      test-instrumentation  git-management
      \           |                       |                /
       \----------+-----------+-----------+---------------/
                              |
                    shared-contracts ports
                      /       |        \
              code-graph  gnosis-store  oracle-harness
                 |            |
        source files       Gnosis bridge (loopback, POST-only)
                              |
                       Gnosis engine (authority)
```

The foundation (`provident-electron`) owns the window, menus, zones, pane chrome, tab strip, security gates, service supervision, and MCP transport. Emerald owns its modules, authored UI forests, project/code graph contracts, and the Gnosis bridge adapter.

## 4. Decision register

Accepted decisions are taken from the user brief or inherited constraints; proposed decisions show a recommended option and consequences and require a user/architect ruling before freeze.

- **D-01 (ACCEPTED, brief):** Emerald runs as an app on the untouched `provident-electron` foundation and `provident-ssr` renderer; no foundation package is modified.
- **D-02 (ACCEPTED, brief):** Gnosis is the authoritative store for project and file state. On-disk files are import/export views only; a direct save is refused.
- **D-03 (ACCEPTED, brief):** The UI is a VS Codium-inspired, line-enumerated editor authored through the provident graph; syntax coloring is token-span data derived from the code graph; unsaved edits live in a buffer state with a base revision, never as the authority.
- **D-04 (ACCEPTED, 2026-12-22):** One Gnosis document per source file plus one project manifest and derived-auxiliary documents. Base graph nodes remain `Content` with structured JSON or line text in `value`; hierarchy uses `DocChild`/`NextSection`; semantics use `Relation.relation_type` for known endpoints. Gnosis custom ontology node types `Block`, `Line`, `Declaration`, `Invocation` (capital-first alphanumeric; declared via `/ontology/types`, assigned via `/ontology/instances`) are annotations, never written into `kind`/`edge.kind`; reserved names live in Gnosis ontology. Node IDs are stable local identities; unresolved/external invocations retain `resolution:'unresolved'|'external'` and `target:null` (no fake Link); project validation raises `UnresolvedReference`. Cross-file cascades batch per-file updates atomically.
- **D-05 (ACCEPTED, design):** Modular subdivisions with an acyclic dependency graph. Cross-subdivision interaction goes only through declared interfaces/ports in `shared-contracts`; sibling internals are never imported.
- **D-06 (ACCEPTED, brief):** UI/MCP parity is structural. Each feature has one tool handler; UI actions invoke it through the same catalog and authorization gate an agent uses. There are no agent-only mutators of project state.
- **D-07 (ACCEPTED, 2026-12-22):** The file compiles to text the same way a document does, and the text must be returnable to the Emerald client. Gnosis has no compile/export route, so **Gnosis rejected export request** requests a read-only engine route returning `{text, sha256, lineCount, revision}`. Interim: `code-graph.compileExport` compiles deterministically in Emerald and returns text to the client; `CodeExportPort` adopts the Gnosis route when available with Emerald compiler as verifier/oracle.
- **D-08 (ACCEPTED, design):** Deterministic cascade planning and apply. A plan is previewed with a token and base revisions; apply revalidates and commits all file updates in one Gnosis `POST /batch` (≤100 ops, ≤1 MiB) so no partial cascade can land. Stale base -> `ConflictError`/`CascadePlanStale`, zero mutation.
- **D-09 (ACCEPTED, 2026-12-22):** Four ordered AI permission tiers configured by the operator: `none` (no LLM/embedding/decision models), `non-generative` (decision/embedding only), `non-code` (LLM facts/cross-linking/attribution without visible/compiled code changes), `full` (LLM comment/code edit proposals in user space, applied only via explicit editor/refactor tools/confirm). No tier bypasses citations, gates, previews, or graph authority; no background automatic writes.
- **D-10 (ACCEPTED, 2026-12-22):** Option A as distinct module `emerald-tests`: constrained OS-sandboxed child-process runner with Node/V8 precise coverage + sampling + reporter hook, deterministic Gnosis snapshot, validated derived `test-run`; no source rewriting. Language-specific test instrumentation adapters are separate modules using the same port/trace contract.
- **D-11 (ACCEPTED, suite constraint):** Local-first. Embedding/attribution providers are optional local services (for example an operator-configured Ollama endpoint); absence degrades with named `ProviderUnavailable`, never a cloud dependency for core editing/persistence.
- **D-12 (ACCEPTED, 2026-12-22):** First language slice is TypeScript/JavaScript. `code-graph` owns schema/codec/export compiler/`ParserPort`; alternate language adapters are separate foundation modules registering through the port, not branches in `code-graph` core.
- **D-13 (ACCEPTED, inherited):** The Gnosis bridge adopts `engine-wire-contract.md` §14.5: spawn token over child stdout, Bearer header on every non-status route, fetch-based SSE reader, fail closed on 401. Because the foundation service door cannot add headers and Node fetch refuses GET bodies, Emerald's `gnosis-store` owns a POST-only loopback bridge; the bridge is the only caller of the engine and never leaks the token.
- **D-14 (ACCEPTED, design; amended by D-31):** Runtime modules are full-stack foundation modules: `emerald-editor`, `emerald-refactor`, `emerald-intelligence`, `emerald-tests`, and (D-31) `emerald-git`. Shared pure libraries are bundled into each module; modules do not call each other directly, only via the event bus or their own tools. Each module that calls Gnosis declares its own `gnosis` service row pointing at the bridge.
- **D-15 (ACCEPTED, design):** The editor renders a bounded viewport of at most `MAX_EDITOR_VIEWPORT_LINES` line nodes from authored graph data. The authoritative file graph may be larger; off-screen lines are not rendered. Unsaved edit operations and buffer metadata are held in a module-owned draft record keyed by file document id and base revision, then submitted as one save operation.
- **D-16 (ACCEPTED, design):** Verification is layered: pure unit, integration through declared ports, foundation envelope, and live assembled Electron legs. Envelope-green is never reported as app-green. Export determinism is a byte-identity oracle; all malformed inputs require a structured refusal log and no-mutation/no-throw assertions.
- **D-17 (ACCEPTED, 2026-12-22):** Option A bridge module authentication/identity binding. **FR-FOUNDATION-01** requests host-issued per-activation capability/session identity; bridge rejects body caller/actor/authorship overrides and fails closed `Unauthenticated` now that `provident-electron` `^0.6.0` supplies host capability; connect/adopt mode forbidden. See `strata/L1/feature-requests/FR-FOUNDATION-01-authenticated-service-handle.md`.
- **D-18 (ACCEPTED, design constraint):** Transport context (`principal`, `correlationId`, `requestId`, `actor`) is supplied by the `mcp-contract`/foundation gate, never inside business tool `args`; internal port calls carry explicit correlation parameters.

- **D-30 (ACCEPTED 2026-12-23):** Optional agent work fences — closed `emerald-agent-fence/1` policy snapshot (blanket + per-principal) and request-scoped narrowing envelope, intersection-only; immutable fence context enforced at `mcp-contract` gate, module handlers, and authoritative `gnosis-store` bridge; projection + default-deny reads; stable line-node anchor sections with insertion-stable reconciliation; review staging/approval fence lock; `AgentFenceDenied`, `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES`, `AV-19..AV-21`, `ATK-E2E-13`. See `FR-EMERALD-02`.

- **D-31 (ACCEPTED 2026-12-24; design wave applied with adversarial review fixes):** Git management pane — new `git-management`/`emerald-git` module, pane `pane-emerald-git`, operator-approved export worktrees, local GitPort/child-process hardening (exhaustive config/attribute admission, optional locks disabled, trusted `GitProfileRootResolver`/`profileVersion`), local-first parity, explicit two-way reviewed sync with homogeneous reviewed items, per-file atomic guarded export writes with post-write verification, canonical-normalized EOL equivalence, reviewed committed-source deletion path requiring atomic engine batch delete (fail closed `OperationUnsupported` otherwise), always-staged Git sync import with trusted human-origin provenance/self-approval allowance, first-increment Git fence default-deny. Adversarial review and final delta confirmations passed; design wave frozen; no production code yet.

## 5. Implementation order after freeze

1. `shared-contracts` + tools canonical generator/lint baseline.
2. `code-graph` (schema, parser adapter, graph validation, deterministic export compiler).
3. `gnosis-store` (bridge, Gnosis wire mapping, conflict and batch semantics).
4. `mcp-contract` (tool catalog enforcement, auth/group mapping, parity checks).
5. `editor-ui` (panes/stage, line viewport, edit operations, save receipt, rendered surface).
6. `refactor-cascade` (symbol index, preview token, atomic batch apply, conflict path).
7. `test-instrumentation` (debug run, per-test/per-line counts and times, stored test-run record).
8. `ai-tooling` (embeddings, fact compilation, attribution, semantic search, grounded proposals).
9. `oracle-harness` and packaging/release gate; live Electron battery; adversarial delta review.
10. `git-management` (`emerald-git`) implementation wave after D-31 design re-review/freeze: contracts/profiles/root resolver -> GitPort admission/process/path jail -> local read/branch/commit/checkout tools -> export preview/apply -> import preview/apply + reviewed add/modify/delete staging -> pane/actions/parity -> oracle fixtures/real-git optional leg/PWS-17 park honesty.

Each unit must produce a red test set before implementation, pass the trio/legs, receive an independent adversarial review, and record dispositions before the next unit starts.

## 6. Freeze gate

The design corpus is frozen only when: `docs-generate` check is clean; `docs-lint --freeze` exits 0 with 0 errors and 0 pending markers; open Blocker/High findings are zero; and the user/architect accepts the decision register and module map. Ruled decisions D-04, D-07, D-09, D-10, D-12, and D-17 (2026-12-22) are recorded and propagated; D-05, D-06, D-08, D-11, D-16, and D-18 are accepted binding constraints. External dependency feature requests Gnosis rejected export request and FR-FOUNDATION-01 are supplied/tracked as recorded; they do not reopen rulings. D-19 Review Required is an accepted Emerald feature request (`FR-EMERALD-01`); its per-component design wave is applied but pass-4 confirmation remains open. FR-FOUNDATION-01 was revised after Provident-Node feedback; D-21 (trusted invocation-context seam) and D-22 (revocation/TTL/key lifecycle) were ruled Option A, D-23 (event-bus review staging) and D-24 (sole editor approval path) are accepted; component ruling-application wave is in progress.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
