# Test Instrumentation — Interface

- **Subdivision:** `test-instrumentation` · **Prefix:** `TI` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis documents and auxiliary derived records), `Ruled decision D-10` (Option A: distinct `emerald-tests` module, OS-sandboxed child runner, V8 coverage/sampling/reporter hook, deterministic Gnosis snapshot, no source rewriting; language adapters are separate modules), `Ruled decision D-12` (TS/JS first language slice; alternate language adapters are separate modules), `Ruled decision D-17` (bridge authentication/identity binding; bridge calls fail closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam; Option A). `Ruled decision D-07` (export compiler location / Gnosis rejected export request) is owned by `code-graph`/`gnosis-store`, not this subdivision. `Ruled decision D-09` AI tiers do not gate these tools (`minAiTier: null`; no LLM/embedding/decision-model use).
- **Runtime:** foundation module `emerald-tests` (main + client halves) on `provident-electron` / `provident-ssr`.
- **Purpose:** run a project's declared tests under sufficient debug settings and deterministically match each test to executed lines, recording per-test execution counts and per-line total/average execution times for the most recent debug run as a derived `test-run` document in Gnosis. Source graphs are never mutated by test code.

## 1. Provides

- Tools (canonical catalog names):
  - `emerald.tests.run` (group `emerald-tests`, mutates: true, UI action `run-tests`): resolve an operator-configured runner profile by `profileId` only, materialize a deterministic snapshot of project files from Gnosis per-file documents (D-04), run the OS-sandboxed constrained child-process test runner with a declared framework adapter (TS/JS first, D-10/D-12), validate the collected trace, and store one auxiliary derived `test-run` document via `CodeStorePort.writeDerivedDocument`.
  - `emerald.tests.latest` (group `read`, mutates: false, UI action `show-test-metrics`): read stored `test-run` documents via `CodeStorePort.readDerivedDocuments` newest-first with pagination and return the most recent valid record under sufficient debug settings. Allowed read-only for any principal granted `read` (including read-only roles); never requires the mutating `emerald-tests` group and never spawns a child.
- Panes: `pane-emerald-tests` (body `emerald-test-metrics`, includes `emerald-test-run-button` and rows `emerald-test-row-<testId>`) and `pane-emerald-problems` (body `emerald-problem-list`).
- `TestRunnerPort` implementation (`runTests`, `collectLineTrace`) as the constrained child-process runner seam consumed by the `emerald-tests` main handler; no other module imports this implementation. Language-specific test instrumentation adapters are separate foundation modules using the same `TestRunnerPort`/trace contract; the first implementation slice supports TypeScript/JavaScript (D-10/D-12).
- Canonical record types: `TestRunRecord`, `TestCaseRow`, `LineMetricRow`, `TestRunSummary`, `RunnerProfile`, `DebugSettings`, `TestRunReceipt`, `LatestTestRunView`.
- Event notification: `emerald.tests.completed` (quiet) with ids/counts/status only after a successful derived-document write.
- Deterministic numeric and selection rules for line metrics and most-recent-run selection (D-09 AI tiers are not applicable: both tools have `minAiTier: null`, call no model/embedding/decision provider, and work at tier `none`).

## 2. Consumes

- `shared-contracts`: `Outcome<T>`, `Refusal`, `CorrelationContext`, closed-object/limit/path validators, canonical JSON parser/serializer, structured redacted logging, `ClockPort`, `IdPort`.
- `code-graph` `CodeGraphPort`: `decodeGnosisGraph`/`compileExport` to obtain deterministic project file bytes from committed source graphs; no source editing.
- `gnosis-store` `CodeStorePort`: read-only project resolution (`getProject`), per-file project/file reads (`listFiles`, `getFileDocument`; D-04), derived document writes/reads (`writeDerivedDocument`, `readDerivedDocuments`), and change/project event context. `writeDerivedDocument` returns the updated receipt fields `{documentId, revision, status: 'created' | 'reconciled', payloadSha256, title, tags}` (per gnosis-store/interface and L3 design). The module never calls `openProject`, `commitFile`, or `commitBatch`. The module holds no bridge/engine credential: per D-17 Option A, bridge routes fail closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam; the module propagates `Unauthenticated` with no fallback and no mutation.
- Export compilation is not owned here (D-07 / Gnosis rejected export request): snapshot materialization consumes the declared `CodeGraphPort.compileExport` operation read-only.
- `mcp-contract` `ToolCatalogPort`: tool declarations, closed argument validation, principal/roles/tool-group gate, UI action binding, parity.
- Foundation operator configuration/settings for the runner-profile catalog and foundation client APIs (`ctx.call` for own tools, `ctx.render`, `ctx.events`, `ctx.action`, `ctx.node`).
- Foundation event bus: refreshes an optional active-project handle hint from `emerald.project.changed` (quiet, ids only); read-only `CodeStorePort.getProject` resolves a project handle when no hint is present; emits `emerald.tests.completed` after a successful write.

## 3. Ownership paths

`src/modules/emerald-tests/**` (planned: `manifest.ts`, `main.ts`, `client.ts`, `profiles.ts`, `snapshot.ts`, `runner.ts`, `coverage.ts`, `trace-validate.ts`, `metrics.ts`, `store.ts`, `test-pane.ts`, `problem-pane.ts`).

## 4. Public tool contracts

| Tool | Arguments (closed object) | Returns | Mutates |
|---|---|---|---|
| `emerald.tests.run` | `{projectId, profileId}` | `TestRunReceipt` | writes one derived `test-run` document; never source graphs |
| `emerald.tests.latest` | `{projectId, profileId?}` | `LatestTestRunView` | no |

- `correlationId`, `requestId`, and `actor` are supplied by the owning `mcp-contract`/foundation entry boundary and propagated through the handler; they are not caller-controlled tool argument fields.
- `profileId` is the only runner-selection argument. Command, argv, environment, working directory, timeout, framework, debug settings, and runner version come only from the operator-configured `RunnerProfile`. Any `command`, `args`, `env`, `cwd`, `timeoutMs`, `shell`, or `transform` key in tool arguments is refused as `UnknownField` before the profile catalog, runner, or store is touched.
- `emerald.tests.run` returns `TestRunReceipt = { documentId, revision, runId, status, summary, debugSettingsKey, endedAt, correlationId, verification? }`; line detail is stored in the derived document and read through `emerald.tests.latest` or the UI test pane. `verification: 'mismatch'` is present only as an `ok:true` warning when a committed derived write's receipt payload digest/title/tags disagree with the submitted canonical values.
- `emerald.tests.latest` returns `LatestTestRunView = { documentId, revision, mostRecent: true, debugSettingsKey, selection: { endedAt, runId, profileId, documentId }, record: TestRunRecord }`. It is a read-only tool allowed for a principal granted `read` (including a read-only role); it paginates newest-first across pages and never mutates Gnosis.
- Derived write receipt post-condition (updated `writeDerivedDocument` fields): the receipt is `{ documentId, revision, status: 'created' | 'reconciled', payloadSha256, title, tags }`; `payloadSha256` must equal the canonical payload digest, `title` must equal the submitted title, and `tags` must contain the bridge-derived required tags plus the submitted descriptive tags (bridge owns reserved `emerald`/`emerald:doc:*`/`emerald:project:*`/`emerald:nonce:*` tags; callers send only descriptive tags). A malformed/missing receipt field or store-confirmed failed write maps to `EngineError` with no success receipt/event; a committed-write verification mismatch is an `ok:true` receipt warning, not a no-mutation refusal.

### Runner profile (operator-configured)

```ts
export interface DebugSettings {
  lineMetrics: boolean              // explicit debug flag; insufficient settings refuse OperationUnsupported
  preciseCoverage: boolean          // V8 precise coverage hit counts
  profiler: 'sampling' | 'none'     // V8 sampling profiler for line time estimates
  samplingIntervalUs: number        // positive integer microseconds, operator configured
  reporterHook: boolean             // per-test lifecycle/reporter hook
  framework: string                 // registered framework adapter; first slice TypeScript/JavaScript (D-12), language-specific adapters are separate modules using the same port/trace contract
}

export interface RunnerProfile {
  profileId: string
  framework: string
  command: string                   // operator-approved executable or adapter, never from tool args
  args: string[]                    // operator-approved argv array, never from tool args
  env: Record<string, string>       // operator-approved environment allowlist, never from tool args
  timeoutMs: number                 // positive integer, operator configured
  runnerVersion: string
  debugSettings: DebugSettings
}
```

The profile catalog is loaded from foundation operator settings/service configuration. A profile whose `debugSettings` are absent or insufficient, or whose `framework`/adapter is unsupported, is refused `OperationUnsupported` before any test process is spawned. An absent or unknown `profileId` is refused `ProviderUnavailable`. Profile command/argv/env/timeout never appear in logs or tool responses.

### Test-run record (exact stored schema, canonical JSON payload)

```ts
export interface TestRunRecord {
  schema: 'emerald-test-run/1'
  runId: string
  projectId: string
  wikiId: string
  profileId: string
  runnerVersion: string
  framework: string
  debugSettings: DebugSettings
  debugSettingsKey: string          // lowercase sha256 hex of canonicalJson(debugSettings)
  startedAt: string                 // ISO-8601 UTC from ClockPort
  endedAt: string                   // ISO-8601 UTC, >= startedAt
  durationUs: number                // integer >= 0
  status: 'passed' | 'failed' | 'error' | 'aborted'
  summary: TestRunSummary
  tests: TestCaseRow[]              // ordered by testId ascending
  lines: LineMetricRow[]            // ordered by (testId, path, line) ascending
  samplingPrecision: {
    kind: 'cpu-samples'
    intervalUs: number              // positive integer, equals debugSettings.samplingIntervalUs
    note: string                    // bounded constant precision note
  }
}

export interface TestRunSummary {
  totalTests: number
  passed: number
  failed: number
  skipped: number
  errored: number
  totalExecutions: number
  totalLineRows: number
}

export interface TestCaseRow {
  testId: string
  outcome: 'passed' | 'failed' | 'skipped' | 'error'
  durationUs: number                // integer >= 0
  executions: number                // integer >= 0, sum of this test's line executions
  lineCount: number                 // integer >= 0, number of line rows for this test
}

export interface LineMetricRow {
  testId: string
  documentId: string
  path: string                      // project-relative canonical path
  line: number                      // integer >= 1
  executions: number                // integer >= 1
  totalTimeUs: number               // integer >= 0
  averageTimeUs: number             // integer >= 0, = roundHalfUp(totalTimeUs / executions)
  outcome: 'passed' | 'failed' | 'error'  // equals tests[testId].outcome; skipped tests emit no line rows
}
```

Numeric and selection rules are normative in `L3/design.md` §5: all counts/times are integers; timings are integer microseconds; `averageTimeUs` is rounded half-up with integer arithmetic and equals `totalTimeUs / executions`; rows are deterministically ordered; `debugSettingsKey` is recomputed and checked on read. Most-recent selection is computed on read (not stored stale) as the newest valid record under sufficient debug settings, ordered by `endedAt` descending, then `runId` descending, then `documentId` descending, optionally filtered by `profileId`.

## 5. Ruled decision D-10 (Option A, distinct module)

**`Ruled decision D-10` (ACCEPTED, 2026-12-22)** — Option A: a constrained OS-sandboxed child-process test runner using Node/V8 inspector/Profiler precise coverage plus CPU sampling and a test-reporter hook, with the project snapshot materialized from Gnosis per-file documents (`code-graph` compiled exports) into an ephemeral module-owned profile temp directory (never the workspace) and no source rewriting. `emerald-tests` is a distinct module; the first language slice is TypeScript/JavaScript (D-12), and language-specific test instrumentation adapters are separate modules using the same `TestRunnerPort`/trace contract without changing `emerald-tests` (D-10). Source-transform/rewrite requests remain refused with `UnsupportedEdit`/`OperationUnsupported`; no transform path exists under the ruled Option A.

Invariants under ruled Option A: the project snapshot lives only in an ephemeral module-owned temp directory; source graphs and workspace/import files are never mutated by a test run; source files are per-file Gnosis documents read only through `CodeStorePort` (D-04) and compiled only through `CodeGraphPort` (D-07 export compiler ownership is elsewhere); only `writeDerivedDocument`/`readDerivedDocuments` touch test-run persistence; trace validation, numeric rules, record schema, and refusal/log contracts below are independent of the collection mechanism.

## 6. Invariants

- **INV-TI-1:** A test run never writes source-file graphs, project manifests, drafts, refactor plans, or workspace/import files. The only persistent mutation of `emerald.tests.run` is one `CodeStorePort.writeDerivedDocument` with `documentType: 'test-run'` after full validation. Test code runs in a constrained child process under an **OS sandbox** (unprivileged user namespace/container or platform equivalent such as Landlock/seccomp/AppContainer): read-only bind of the ephemeral snapshot, writable only an ephemeral temp dir, no network/loopback access, no workspace/import/host profile paths mounted or readable, and no store handle or Gnosis token. If no supported OS sandbox is available, the run is refused `OperationUnsupported`/`ProviderUnavailable` and no child is spawned.
- **INV-TI-2:** Runner command/argv/env/cwd/timeout/debug settings come only from an operator-configured `RunnerProfile` selected by `profileId`; tool arguments are closed objects and never accept commands, arguments, environment, working directory, shell text, or transform directives.
- **INV-TI-3:** Snapshot materialization is deterministic: files are read from Gnosis, decoded/validated, compiled with `CodeGraphPort.compileExport`, ordered by project-relative path, written under an ephemeral module-owned temp directory with path containment, and removed on completion/failure/withdraw. Never write to the workspace.
- **INV-TI-4:** A trace is untrusted input until validated: the collector applies incremental raw-byte and per-string/event caps before buffering (a multi-MB testId/event is refused without allocation exhaustion); then non-negative integer counts/times, known test ids, known project document/path, known line within the file line count, no duplicate `(testId, documentId, line)` rows, complete (not truncated), within `MAX_TEST_EVENTS`/`MAX_TEST_LINE_ROWS`/`MAX_GRAPH_PAYLOAD_BYTES`; otherwise `CoverageDataInvalid` or `OversizeInput`, child killed, no derived document stored.
- **INV-TI-5:** Stored metrics are deterministic functions of the validated trace: integer microseconds, `averageTimeUs = roundHalfUp(totalTimeUs / executions)` with `executions >= 1`, canonical row order, summary counts and per-test aggregates consistent with rows, `debugSettingsKey` equal to the canonical hash of the stored debug settings.
- **INV-TI-6:** `emerald.tests.latest` never mutates Gnosis; it paginates stored derived documents newest-first via `readDerivedDocuments` (`limit` ≤ `MAX_SEARCH_TOP_K`, optional `offset`, `hasMore`, bounded by `MAX_PROJECT_FILES` pages) until the newest valid sufficient-debug record matches; ineligible records with insufficient debug settings are ignored without truncating at one page; malformed stored payload/schema/hash/inconsistent rows return the canonical refusal (`CoverageDataInvalid`/`SchemaMismatch`/`InvalidArgument`) with no mutation, and `TestRunNotFound` is returned only when no matching valid record exists. Allowed read-only for a principal granted `read` (including read-only roles).
- **INV-TI-7:** Every refusal emits one structured redacted log record and leaves source graphs and stored derived documents unchanged; no public handler throws or leaves an unhandled rejection. No token, secret, cookie, capability/FR-FOUNDATION-01 header, bridge credential, source text, coverage body, raw host path, profile command/env, or stack trace is logged or returned. Bridge/store authentication failures propagate `Unauthenticated` (D-17 Option A fail-closed; no unauthenticated fallback, zero mutation).
- **INV-TI-8:** UI actions (`run-tests`, `show-test-metrics`) invoke the same tools/gates as MCP callers. `emerald.tests.run` requires the `emerald-tests` group; a disabled group or unauthorized caller is refused `ToolGroupDisabled`/`NotAuthorized` on both surfaces with no spawn or write. `emerald.tests.latest` is allowed read-only for a principal granted `read` (including read-only roles) and is refused `ToolGroupDisabled`/`NotAuthorized` when `read` is absent; it never spawns or writes.

## 7. Refusals and limits

Canonical refusals used by this subdivision (names from `strata/canonical/refusals.json`; no local names): `CoverageDataInvalid`, `TestRunNotFound`, `OversizeInput`, `InvalidArgument`, `MissingField`, `UnknownField`, `ValueOutOfRange`, `PathInvalid`, `PathOutsideProject`, `TooManyFiles`, `OperationUnsupported`, `ProviderUnavailable`, `ProviderError`, `NotAuthorized`, `ToolGroupDisabled`, `RateLimited`, `ConflictError`, `DocumentNotFound`, `ProjectNotFound`, `FileNotFound`, `GraphInvalid`, `SchemaMismatch`, `ExportFailed`, `EngineUnavailable`, `EngineError`, `Unauthenticated`, `InvalidState`, `InternalError`, `UnsupportedEdit`.

Canonical limits enforced (from `strata/canonical/limits.json`): `MAX_TEST_EVENTS` (raw trace events per run and incremental event cap), `MAX_TEST_LINE_ROWS` (stored line rows per record), `MAX_TOOL_ARG_BYTES` (tool argument object), `MAX_LOG_DETAIL_CHARS` (redacted detail), `MAX_GRAPH_PAYLOAD_BYTES` (derived payload, encoded request, and incremental raw trace byte cap), `MAX_PATH_CHARS` (project-relative paths), `MAX_PROJECT_FILES` (snapshot/list files and latest pagination page cap), `MAX_RATE_BURST` / `MAX_RATE_PER_MINUTE` (caller budget), `MAX_SEARCH_TOP_K` (latest derived read page), plus `MAX_TITLE_CHARS` (derived title), `MAX_EXPORT_BYTES` / `MAX_SOURCE_FILE_BYTES` (snapshot export bytes), and `MAX_CORRELATION_ID_CHARS` (correlation/request ids). Missing per-test-id length and per-test-count caps are bounded transitively by `MAX_TEST_EVENTS`, `MAX_TEST_LINE_ROWS`, `MAX_TOOL_ARG_BYTES`, and `MAX_GRAPH_PAYLOAD_BYTES`; no local limit key is invented.

## 8. Integration rules and dependencies

- Depends on `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract`; no dependency cycle and no sibling module internal import. Other modules interact only through their own tool handlers or the foundation event bus (`emerald.project.changed`, `emerald.tests.completed`).
- Source graphs are per-file Gnosis documents (D-04) read through `CodeStorePort` and never rewritten; the only persistence calls are `writeDerivedDocument`/`readDerivedDocuments` with `documentType: 'test-run'` (auxiliary derived document). Snapshot compilation uses only the declared `CodeGraphPort.compileExport`; D-07 export-compiler ownership is not here.
- UI client calls only its own tools through `ctx.call`; main half owns the runner child process, profile catalog, ephemeral snapshot dir, and derived-document writes. Language-specific test instrumentation adapters are separate foundation modules using the same `TestRunnerPort`/trace contract; the first slice supports TypeScript/JavaScript (D-10/D-12).
- Failure mapping: trace/trace-shape problems -> `CoverageDataInvalid`; bound violations (including incremental raw trace byte/per-string/event caps before buffering) -> `OversizeInput`/`TooManyFiles`; profile absent/unreachable -> `ProviderUnavailable`; insufficient debug settings/unsupported or unregistered framework adapter/transform -> `OperationUnsupported`/`UnsupportedEdit`; runner timeout/crash/malformed metadata -> `ProviderError`; snapshot export failure -> `ExportFailed`/`GraphInvalid`/`SchemaMismatch`; missing project/file/document -> `ProjectNotFound`/`FileNotFound`/`DocumentNotFound`; no matching record -> `TestRunNotFound`; store/bridge failures -> `EngineUnavailable`/`EngineError`/`ConflictError`; bridge authentication fail-closed (D-17, with the `provident-electron` `^0.5.0` capability auth seam) -> `Unauthenticated`; render refusal -> canonical `InvalidState` (foreign/unknown target) or `InvalidArgument` (unaddressable/duplicate node); unexpected -> `InternalError`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.5.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
