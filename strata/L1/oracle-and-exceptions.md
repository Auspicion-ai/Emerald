# Emerald — L1 Oracle and Exception Strategy

- **Status:** DRAFT (not frozen).

## 1. What is compared

| Claim | Oracle | Replaced by web-host equivalent? | Match rule |
|---|---|---|---|
| Source file graph is canonical | golden `emerald-code-graph/1` graph for fixed TS/JS fixtures | no | exact node/edge/order equality after canonical JSON serialization |
| Compiled export is faithful | `compileExport(graph)` equals the golden source bytes for fixed fixtures | no | SHA-256 byte identity; line endings exactly `\n`, trailing newline as fixture declares |
| Save round-trip | edit operation -> graph -> Gnosis commit -> compiled export equals expected text | no | export bytes + graph revision + document id equality |
| Gnosis persistence | real Gnosis engine (or pinned contract fake for unit) accepts graph and returns expected revision/conflict | real engine required for process-level claims; fake only for unit/integration adapter tests | same body/status/refusal code; stale base returns 409 `conflict` and zero mutation |
| UI line display | rendered editor graph carries line numbers, text spans, token spans, gutter, status for the viewport | no | rendered DOM / rendered HTML assertions on authored nodes; not screenshot equality |
| UI/MCP parity | same normalized args -> same handler result and committed state | no | result equality and revision/digest equality |
| Attribution/search | grounded citations and deterministic score order for fixed fixtures/providers | provider replaced by deterministic local stub | exact ranked ids and citation set; no uncited result |
| Test line metrics | synthetic fixed trace -> per-test counts and per-line total/average times | real runner required for live claim; synthetic only unit | exact numeric equality; most recent debug run selected by recorded settings and timestamp |
| Foundation integration | module admission, tool registration, service lifecycle, preflight boot | no | published foundation batteries + live Electron leg |
| Git sync export/import candidates | exact golden compiled exports and candidate `SourceFileGraph`s for fixed worktree/Gnosis fixtures; fake GitPort for core; optional real-git temp-root leg | provider replaced by fake GitPort/process; real-git leg optional with narrow park `git-unavailable` when host git absent | exact canonical graph/export/target/hash equality; review candidate target/candidate/approval-binding equality; zero Gnosis/Git mutation before approval; post-write digest verification `ExportMismatch` on injected drift; no live pass from fake evidence |

## 2. Determinism seams

- Clock: `ClockPort.now()` injected; all timestamps in tests fixed.
- IDs: `IdPort.mint()` injected; document/correlation/request ids fixed in fixtures.
- Faults: canonical `strata/canonical/faults.json` points allow deterministic refusal injection at parser, graph validation, export compile, Gnosis request/status/conflict, embedding, attribution, test runner, UI render, auth, and tool call.
- Ordering: symbol tables, candidate lists, search hits, and graph node/edge arrays have explicit total orders (path, line, column, stable id). No map iteration order determines output.
- Floating-point timings: test metrics are stored and compared as integer microseconds only; `averageTimeUs = roundHalfUp(totalTimeUs / executions)` with integer arithmetic. No decimal milliseconds are authoritative; oracle fixtures use integers.

## 3. Exception register

No broad user hazard or oracle exception is granted at draft; one narrow accepted residual exception is recorded below for the Git external-writer race, plus tracked foundation/live parks. Known constraints that shape design without waiving a security/integrity claim:

1. **Foundation service door has no custom-header parameter and uses Node fetch (which rejects GET bodies).** `gnosis-store` therefore owns a POST-only local bridge that holds the Gnosis token and maps calls to the engine wire. This is a design boundary, not an exception to authentication or authorization.
2. **Gnosis graph model has fixed Node/Edge fields (no arbitrary property bag).** `emerald-code-graph/1` encodes structure in node ids, `value` payloads, `DocChild`/`NextSection`, and `Relation.relation_type`. This is lossless for the declared schema; unknown extra node properties are refused rather than silently dropped.
3. **Gnosis has no engine-side code export compiler.** D-07 is ruled (2026-12-22): Gnosis rejected export request requests an engine compile-export route returning text; until it lands, Emerald-side deterministic compilation is the interim and `CodeExportPort` will adopt the engine route with the Emerald compiler as verifier/oracle.
4. **Foundation module client halves cannot call another module's tools.** Each runtime module owns its own tools and UI actions; cross-module communication uses the event bus only.
5. **The Gnosis engine is optional by suite D2, but Emerald's project/file authority requires it.** If Gnosis is unavailable, Emerald refuses edits (`EngineUnavailable`); it never falls back to the filesystem as authority. This is a product constraint, not an oracle waiver.
6. **Optional real-git and live Git pane legs are narrow parks, not waivers.** Core Git evidence uses deterministic fake `GitPort`/process fixtures; the optional real-git temp-root leg records narrow park `git-unavailable` when host git is absent. PWS-17 live Electron evidence records narrow park `foundation-battery-seam-unavailable` under FR-FOUNDATION-03 when the live seam is unavailable; neither fake fixtures nor parked legs may be reported as live/app-green.

Any future exception must name the narrow affected surface, match rule, owner, reason, and recheck trigger; a broad wildcard is never accepted.

**Accepted narrow exception EX-GIT-01 — Git external concurrent-writer race (2026-12-24):**
- **Affected surface:** `git-management` admission scan-to-spawn and `GitPort.writeFile` guard-recheck-to-rename for operator-approved export worktree profiles only.
- **Match rule:** only when the operator Git profile root is approved as exclusive local storage for Emerald; profile root/gitDir exclusivity is part of operator approval. External processes concurrently mutating repo config/attributes or worktree targets are outside the trusted profile boundary.
- **Owner:** `git-management` (with `oracle-harness` race fixtures).
- **Reason:** POSIX rename/path operations cannot atomically compare-and-swap arbitrary file hashes without an OS-level exclusive lease; the design minimizes the window with exhaustive admission, immediate re-scan under the profile lock, no-follow root handles, mandatory absent/sha guard, `RENAME_NOREPLACE`/immediate recheck, and post-write digest verification (`ExportMismatch`), and reports partial writes honestly.
- **Recheck trigger:** any operator profile root not proven exclusive, availability of OS-level profile-root lease/CAS, or any observed profile-root race; re-evaluate before enabling non-exclusive profiles.

## 4. Evidence required before release

- Canonical generator + lint exit 0, design corpus frozen with no stale pending decision markers.
- Unit/integration batteries green for all subdivisions; each malformed case asserts refusal log and zero mutation.
- Export byte oracle and canonical graph golden battery green.
- Live Electron leg on a fresh profile: import -> edit -> save -> reopen -> refactor preview/apply -> test run -> metrics query, with UI and MCP equivalent calls.
- Independent adversarial review of the implemented units with all Blocker/High findings resolved or narrowly accepted.
- D-31 Git management evidence: fake GitPort/process admission (unsafe repo config/attributes/hooks/filters/fsmonitor/remotes/credentials/alternates; optional-lock-disabled reads), guarded per-file export write + post-write `ExportMismatch`, canonical-normalized EOL/idempotent preview, complete non-truncated delete classification, atomic reviewed deletion `approveStagedDeletion`, always-staged homogeneous add/modify/delete review items with human-origin provenance/self-approval rules, active-fence Git default-deny; AV-22, AV-23, AV-24 and ATK-E2E-14/15 coverage; PWS-17 parked/partial honestly if live seam unavailable.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
