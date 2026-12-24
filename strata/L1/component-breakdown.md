# Emerald — Component Breakdown

- **Status:** DRAFT (design corpus; rulings D-04/D-07/D-09/D-10/D-12/D-17/D-19/D-30/D-31 recorded; D-19/D-30/D-31 component design waves applied with D-31 adversarial review fixes pending re-review; implementation/Playwright verification pending).
- **Purpose:** one-page-per-subdivision elaboration of ownership, boundaries, data/state, external surfaces, dependencies, and implementation units. The canonical source for names/limits/refusals/tools/layout remains `strata/canonical/*.json`.

## 1. Runtime topology

```text
Electron main (provident-electron host)                    Renderer (provident-ssr)
  ├─ emerald-editor module      ─┐                           ├─ explorer/symbols panes
  ├─ emerald-refactor module     ├─ own tools + gnosis svc   ├─ editor stage (lines/tokens)
  ├─ emerald-intelligence module │  auth:'host-capability' + capability:{audience,scope,keyIdRef}   ├─ refactor diff stage
  ├─ emerald-tests module       ─┤                           ├─ search stage
  └─ emerald-git module         ─┘                           ├─ git management pane
  ├─ gnosis-store library + loopback bridge process ── Gnosis engine (authority)
  ├─ shared-contracts pure library (types/ports/validation/log)
  ├─ code-graph pure library (schema/parser/export/symbols)
  └─ mcp-contract gate/catalog library
  └─ oracle-harness (tests/fixtures/scripts only; no production import)
```

Foundation owns window/menu/zones/pane chrome/tabs/security/MCP transport/service supervisor. Emerald owns its modules, authored UI, project/code graph contracts, review queue, and Gnosis bridge adapter.

## 2. Subdivision breakdown

### 2.1 `shared-contracts` (SC)
- **Boundary / purpose:** pure, dependency-free library defining `Outcome<T>`/`Refusal`, canonical names/limits, closed-object/nested validators, canonical JSON, redaction/log schema, `AiTier`, `Authorship`, `PrincipalHandle`/`TransportContext`, all provider-port interfaces, `CompiledExport`, review types/bounds contract.
- **Owns:** `src/shared/emerald/**`.
- **Provides:** types, validators, `CodeStorePort`, `CodeGraphPort`, `ProjectFsPort`, `CodeExportPort`, `EmbeddingPort`, `AttributionPort`, `TestRunnerPort`, `ToolCatalogPort`, `ClockPort`, `IdPort` (`document|project|correlation|request|preview|review`).
- **Consumes:** canonical JSON only.
- **Key invariants:** canonical names only; validation order principal/authority -> shape -> bounds -> encoding/path -> semantics -> store precondition -> mutation -> post-condition; no mutation on refusal; redaction drops forbidden keys/masks tokens/paths; transport context never business args (D-18).
- **Implementation units:** result/canonical loaders -> validators/canonical JSON -> log/redaction -> ports/AI tier/authorship/review contracts -> fixtures.

### 2.2 `code-graph` (CG)
- **Boundary / purpose:** owns `emerald-code-graph/1`: logical graph schema, parser adapter registry (`ParserPort`/`ParserRegistry`; TS/JS default), graph validation, stable local-ID reconciliation (`previousGraph`), Gnosis wire encode/decode (`Content` base nodes + deterministic `DocChild`/`NextSection`/`Relation`, sentinels), deterministic export compiler, project symbol index, read-only import filesystem (`ProjectFsPort`).
- **Owns:** `src/code-graph/**`.
- **Provides:** `CodeGraphPort`, `ProjectFsPort`, `ParserPort` extension point, `CompiledExport {text,sha256,lineCount,revision}`.
- **Consumes:** `shared-contracts` types/validators/limits/clock/faults.
- **Key invariants:** no heuristic/model edges; unresolved/external explicit `resolution` payload, no fake Link; ontology types `Block/Line/Declaration/Invocation` annotations only (never `Node.kind`); stable IDs/nextLocalId; parse timeout/limits; TOCTOU-safe fd/no-follow import; export byte-deterministic; D-07 interim compiler with optional future Gnosis wiki-specific compile spec adoption.
- **Implementation units:** schema/constants -> TS/JS parser adapter -> validator/stable-ID reconciliation -> Gnosis codec + ontology logical mapping -> export + hash oracle -> symbol index -> import fs jail.

### 2.3 `gnosis-store` (GS)
- **Boundary / purpose:** sole adapter to Gnosis; owns loopback POST-only bridge process (token from spawned engine stdout), project/file/derived/fact/query/change-feed operations, optimistic concurrency and atomic batch, ontology setup/repair, error mapping.
- **Owns:** `src/gnosis/**`, bridge script (planned), bridge routes (20 POST routes).
- **Provides:** `CodeStorePort` (19 operations: open/get/list projects/files, getFileDocuments, readDocumentNode, createSourceDocument, commitFile/commitBatch, approveNewSourceDocument/approveStagedBatch/approvePendingFact, changes, query, facts read/write, derived read/write), future `CodeExportPort.compileExport` (D-07).
- **Consumes:** `shared-contracts`, `code-graph` codec, Gnosis wire contract; FR-FOUNDATION-01 host capability (D-17; fail-closed until lands), future Gnosis compile export route.
- **Key invariants:** Gnosis authority; no local authority cache; base_revision CAS; batch atomic ≤100 ops/1 MiB; bridge derives authorship/tags/pathHash/nonce from signed capability/principal; rejects body identity fields; no token leakage; connect/adopt mode forbidden; ontology declarations global/idempotent/409; derived docs `test-run` only; rate per top-level authenticated operation.
- **Implementation units:** bridge process/auth/fail-closed guard -> wire client/codec -> project/ontology bootstrap -> source document create/commit/batch -> change feed/resync -> query/facts/derived docs -> fake engine tests -> live Gnosis tests.

### 2.4 `editor-ui` (EU)
- **Boundary / purpose:** foundation module `emerald-editor`: VS Codium-inspired explorer/symbols panes, editor stage with numbered virtualized lines/token spans/breadcrumbs/tabs/status/receipt, draft buffer (durable `emerald-drafts`), import/save/export tools, read-only `emerald.project.list/open`, review pane/queue ownership (D-19 feature design pending).
- **Owns:** `src/modules/emerald-editor/**`.
- **Provides:** tools `emerald.capabilities`, `emerald.project.open/list`, `emerald.file.read_graph/read_source/import/save/export`, `emerald.symbol.find`; panes explorer/symbols + future `pane-emerald-review` (with review action tools after D-19 wave); stages editor.
- **Consumes:** `CodeGraphPort`, `ProjectFsPort` (approved ImportProfile roots), `CodeStorePort`, `ToolCatalogPort`, foundation `ctx.call/tabs/render/store/events`.
- **Key invariants:** graph-authored UI only; viewport ≤120 lines; no disk save authority; save pre-validates candidate graph/export and commits with base revision; post-commit verification mismatch is ok receipt warning; durable draft recovery/conflict; import uses operator profile + bridge serialized idempotent create; `emerald.project.open` is `emerald-edit`/mutates; search.openFile event consumer; D-19 review pane/buttons/filters/bulk pending component update.
- **Implementation units:** manifest/views/tokenizer -> explorer/symbols/editor stage viewport -> draft store/recovery -> open/read/export -> save/import flows -> event consumer -> Review Required queue/bulk (D-19 wave).

### 2.5 `refactor-cascade` (RC)
- **Boundary / purpose:** deterministic symbol occurrence planning, preview token (CSPRNG, issuer/project bound, single-use/expiry), candidate graph construction with stable IDs, atomic multi-file apply via `commitBatch`; diff stage/pane.
- **Owns:** `src/modules/emerald-refactor/**`.
- **Provides:** `emerald.refactor.preview`, `emerald.refactor.apply`; pane `pane-emerald-refactor`, diff stage.
- **Consumes:** `CodeGraphPort` (index/parse/validate/compile), `CodeStorePort` (reads/getFileDocuments/commitBatch), `ToolCatalogPort`.
- **Key invariants:** no name-only heuristic edits; unresolved/ambiguous refuse; preview bound to issuer principal/project, CSPRNG single-use, `MAX_ACTIVE_PREVIEWS`; apply rereads/checks base revision+hash; `ConflictError` from store mapped to `CascadePlanStale`; post-commit warning ok receipt; import/export alias handling; D-19 staged review mode pending component brief.
- **Implementation units:** plan/occurrence collection -> candidate graphs/index check -> preview store/expiry -> apply/conflict mapping -> pane/diff -> D-19 staged candidate handoff.

### 2.6 `ai-tooling` (AI)
- **Boundary / purpose:** foundation module `emerald-intelligence`: grounded semantic search, attribution matching/proposals, fact compilation, optional local embedding/attribution providers, AI permission-tier enforcement (at gate), citation validation; no source/refactor authority.
- **Owns:** `src/modules/emerald-intelligence/**`.
- **Provides:** `emerald.search.semantic`, `emerald.attribution.query/propose`, `emerald.fact.compile`; attribution pane, search stage; `EmbeddingPort`/`AttributionPort` implementations.
- **Consumes:** `CodeStorePort` (query/files/readDocumentNode/facts), `CodeGraphPort`, `ToolCatalogPort`, optional local provider; operator AI tier.
- **Key invariants:** no background writes; citations resolve; provider output closed-schema/validated; tiers none/non-generative/non-code/full (`AiTierDenied`); full-tier code/comment proposals only via explicit editor/refactor gates; prompt text data only; D-17 bridge fail-closed; D-19 Review Required staging for LLM/MCP proposals pending component brief.
- **Implementation units:** tier policy helper/citation helpers -> search -> embeddings/cache -> attribution scorer/propose -> fact compile -> UI pane/search stage -> D-19 review staging/feedback.

### 2.7 `test-instrumentation` (TI)
- **Boundary / purpose:** distinct foundation module `emerald-tests` (D-10 Option A): OS-sandboxed child runner, deterministic snapshot from Gnosis compiled exports, V8 precise coverage + CPU sampling + reporter hook, trace validation/metrics, derived `test-run` doc storage/pagination/latest; panes tests/problems.
- **Owns:** `src/modules/emerald-tests/**` (future language test adapters separate modules).
- **Provides:** `emerald.tests.run`, `emerald.tests.latest`; panes tests/problems; `TestRunnerPort`.
- **Consumes:** `CodeStorePort` (getProject/list/getFileDocuments/derived docs), `CodeGraphPort` compile/decode, `ToolCatalogPort`, operator runner profiles, OS sandbox.
- **Key invariants:** no source rewrite; sandbox required (no network/loopback/workspace/host mount; otherwise `OperationUnsupported`); test-run record exact schema/integer microseconds/half-up average; paginated latest selection; incremental trace caps; bridge fail-closed; AI tier not required (`minAiTier:null`); no source mutation.
- **Implementation units:** profiles -> snapshot materializer -> sandbox/launcher -> trace collector/validator -> metrics/record builder -> store read/write/pagination -> panes -> malicious sandbox fixtures.

### 2.8 `mcp-contract` (MC)
- **Boundary / purpose:** pure catalog/authorization/gate library: tool declaration admission, principal resolver/opaque handles, AI tier check, closed-arg validation/normalization, correlation, UI action resolution, single handler/gate path, pre-commit post-condition, review-action authority (D-20).
- **Owns:** `src/mcp/**`.
- **Provides:** `ToolCatalogPort` (`declare/validate/invoke`), `PrincipalHandle`/`PrincipalResolver`, `ToolGate`/`ToolContext`/`ToolOutcome`, tier/action gates.
- **Consumes:** `shared-contracts`, canonical JSON, foundation auth/session/operator settings.
- **Key invariants:** no self-grant/role from args; opaque handle only; duplicate public leaf atomic refusal `app-namespace-claimed`; disabled group hidden/denied; AI tier `AiTierDenied`; D-20 review actions human window admin (Emerald Operator authority) only, MCP excluded/self-approval denied; post-commit warning ok; no duplicate logs; no uncaught throw/rejection.
- **Implementation units:** catalog/declaration -> principal resolver -> arg validation/bounds -> gate/invoke -> UI action resolver -> tier/review gates -> log/correlation -> parity fixtures.

### 2.9 `oracle-harness` (OH)
- **Boundary / purpose:** test/packaging library only: fixture loader/hash manifest, golden graph/export comparators, structured refusal/log/redaction assertions, fake store/providers/catalog/clock/id/faults, battery/live/Playwright session harness, parity recorder, release gate; no production authority.
- **Owns:** `tests/harness/**`, `tests/fixtures/emerald/**`, `scripts/verify-*.mjs`, future `tests/e2e/playwright/**` harness (per D-19/Playwright brief).
- **Provides:** harness APIs (`compareExportBytes` supports `{text,sha256,lineCount,revision}`, `runBattery`, `preflightLiveLeg`/Playwright runner, `recordParity`, `collectReleaseGate`).
- **Consumes:** `shared-contracts` public surface, `mcp-contract` public `ToolCatalogPort`, canonical JSON, public ports only.
- **Key invariants:** layer separation (unit/integration/envelope/oracle/live-electron; docs layer in gate); no sibling internals/production imports; exact byte/SHA oracle; no wildcard expectations; fake markers only; deterministic seams; parks explicit; no writes outside temp roots.
- **Implementation units:** fixtures/manifest -> comparators/assertions -> seams/fakes -> battery/live harness -> Playwright session runner/page objects -> parity/gate -> release evidence.

### 2.10 `git-management` / `emerald-git` (GM)
- **Boundary / purpose:** foundation module `emerald-git`: operator-approved local export-worktree Git management pane, local `GitPort` adapter/child-process hardening, status/diff/log/branches/stage/unstage/commit/checkout, export preview/apply (Gnosis→worktree), import preview/apply (worktree→Gnosis staged review), no network/credentials/remotes in first increment.
- **Owns:** `src/modules/emerald-git/**`.
- **Provides:** `GitPort`; group `emerald-git`; tools status/diff/log/branches/stage/unstage/commit/checkout/export_preview/export_apply/import_preview/import_apply; pane `pane-emerald-git`; operator `git-profiles` settings consumer.
- **Consumes:** shared-contracts Git types/validators, code-graph parse/validate/compile/projection, gnosis-store read-only service operations, mcp-contract gate/catalog, foundation event bus (D-23 review staging), operator Git profiles.
- **Key invariants:** Gnosis sole code authority; no direct Gnosis writes from git-management; path/root jail under approved profile; child process argv allowlist/shell:false/hooks+filters+fsmonitor+credentials disabled; bounded output; no raw host paths/secrets; local-first no network; preview/apply single-use revalidation; homogeneous review items (modify batch/add single/delete single); deletion requires new approved committed-source delete operation; Git sync always staged; human self-approval allowance only for human-origin staging; fenced agents default-deny all Git tools in first increment.
- **Implementation units (planned):** contracts/profiles -> GitPort/process jail -> status/diff/log/branches -> stage/commit/checkout -> export preview/apply -> import preview/apply + review staging -> deletion approval path -> pane/actions -> oracle fixtures/Playwright.

### 2.11 External boundaries / feature requests
- **Gnosis engine:** authority for documents/graphs/facts/changes; no engine modification. Gnosis rejected export request requests read-only compile-export route returning `{text,sha256,lineCount,revision}`; Emerald interim compiler active.
- **Foundation (`provident-electron`):** shell, auth/session, UI/MCP host, service lifecycle. FR-FOUNDATION-01 requests signed host capability identity for bridge calls; bridge fails closed until landed.
- **Provider/LLM (optional local):** operator-configured only; AI tiers gate use; no cloud dependency for core.
- **Review Required (D-19/FR-EMERALD-01):** component design applied across `shared-contracts`, `mcp-contract`, `ai-tooling`, `editor-ui`, `gnosis-store`, `refactor-cascade`, `oracle-harness`; canonical pane/tools/filters/bulk/reviewPolicy are defined, component L2/L3 contracts/cases updated; implementation and real Playwright/owner-port verification remain.

## 3. Dependency waves and construction order

1. **Wave 0 — contracts:** `shared-contracts` + canonical/tools.
2. **Wave 1 — pure graph:** `code-graph` (parser/schema/export/symbols/import fs).
3. **Wave 2 — authority:** `gnosis-store` bridge + persistence/query/facts/derived docs; `mcp-contract` gate/catalog.
4. **Wave 3 — runtime modules (parallel):** `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`.
5. **Wave 4 — harness/release:** `oracle-harness` (unit/integration/oracle/live/Playwright), packaging/preflight.
6. **Feature wave — Review Required:** per-component briefs for D-19/D-20 before implementation; Playwright PWS-07/PWS-08 gates.
7. **Feature wave — Git management (D-31):** `git-management` design applied with shared-contracts/code-graph/gnosis-store/mcp-contract/editor-ui/oracle-harness updates; implementation follows design re-review/freeze; PWS-17 live seam parked/partial under FR-FOUNDATION-03 when unavailable.

No back-edges; shared contracts and canonical JSON are single source; sibling internals never imported.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
