# Test Instrumentation — L3 Design

- **Subdivision:** `test-instrumentation` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis documents and auxiliary derived `test-run` document), `Ruled decision D-07` (export compiler location/Gnosis rejected export request owned by `code-graph`/`gnosis-store`, not here), `Ruled decision D-09` (AI permission tiers do not gate these tools; `minAiTier: null`, no model use), `Ruled decision D-10` (Option A: distinct `emerald-tests` module, OS-sandboxed child runner with Node/V8 precise coverage/sampling/reporter hook, deterministic Gnosis snapshot, no source rewriting; language-specific test instrumentation adapters are separate modules using the same port/trace contract), `Ruled decision D-12` (TypeScript/JavaScript first language slice), `Ruled decision D-17` (bridge auth/identity binding Option A; bridge calls fail closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam).
- **Boundaries:** owns only `src/modules/emerald-tests/**` and the `TestRunnerPort` adapter; consumes `CodeStorePort`, `CodeGraphPort`, `ToolCatalogPort`, shared-contracts types, and operator profile configuration. It never calls `commitFile`/`commitBatch`, never writes workspace/import files, never edits source graphs, never holds bridge/engine credentials, and never imports sibling module internals.

## 1. Scope, responsibilities, consumers

- Provide `emerald.tests.run` and `emerald.tests.latest` handlers, the `emerald-tests` module (main + client halves), panes `pane-emerald-tests` (body `emerald-test-metrics`) and `pane-emerald-problems` (body `emerald-problem-list`), and derived `test-run` persistence through `CodeStorePort.writeDerivedDocument`/`readDerivedDocuments` (auxiliary derived document per D-04).
- Deterministically match each test to executed lines, store per-test execution counts and per-line `totalTimeUs`/`averageTimeUs` for a debug run, and select the most recent debug run on read (paginating newest-first for a principal granted `read`, including read-only roles).
- First language slice is TypeScript/JavaScript with the declared framework adapter; language-specific test instrumentation adapters are separate foundation modules using the same `TestRunnerPort`/trace contract and do not change `emerald-tests` core (D-10/D-12). D-09 AI tiers do not apply: both tools have `minAiTier: null` and invoke no LLM/embedding/decision model.

### File/module map

| File (planned) | Responsibility |
|---|---|
| `manifest.ts` | foundation manifest (`emerald-tests` module, tools/panes/actions with `minAiTier: null`, `gnosis` service row, `emerald-tests` group) |
| `main.ts` | handlers, gate/principal assertion (run group `emerald-tests`; latest read-only allowed for granted `read`), validation order, state machine, cleanup, events, refusal logs, D-17 `Unauthenticated` fail-closed propagation |
| `profiles.ts` | operator profile catalog, closed profile validation, declared framework-adapter registry (TS/JS first per D-12; alternate language adapters separate modules per D-10), sufficiency predicate, `debugSettingsKey` |
| `snapshot.ts` | deterministic project snapshot from per-file Gnosis documents (D-04) compiled through declared `CodeGraphPort.compileExport` (D-07 not owned) to ephemeral temp dir, path jail, cleanup |
| `runner.ts` | `TestRunnerPort`: constrained child process inside OS sandbox, argv spawn, env allowlist, timeout/process-group kill, inspector/Profiler collection, path mapping |
| `coverage.ts` | normalize V8 precise coverage + sampling + reporter hook into `RawLineTrace` with incremental raw-byte/per-string/event caps before buffering |
| `trace-validate.ts` | closed-schema validation of raw run and trace against snapshot and canonical limits |
| `metrics.ts` | `buildTestRunRecord`, numeric rules, ordering, `selectMostRecentRun`, stored record parse/verify |
| `store.ts` | derived document write/read calls, title/tags/payload checks, updated receipt verification (`documentId`, `revision`, `status`, `payloadSha256`, `title`, `tags`), paginated read |
| `test-pane.ts` / `problem-pane.ts` | provident forests under canonical layout bodies |
| `client.ts` | pane authoring, own-tool calls, `emerald.tests.completed` refresh, canonical render refusal mapping (`InvalidState`/`InvalidArgument`) retaining prior paint |

## 2. Planned signatures

```ts
export type Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }

export interface CorrelationContext { correlationId: string; requestId?: string; actor?: string }

export interface DebugSettings {
  lineMetrics: boolean
  preciseCoverage: boolean
  profiler: 'sampling' | 'none'
  samplingIntervalUs: number
  reporterHook: boolean
  framework: string                 // registered adapter; TypeScript/JavaScript first slice (D-12), alternate languages are separate modules (D-10)
}

export interface RunnerProfile {
  profileId: string
  framework: string
  command: string
  args: string[]
  env: Record<string, string>
  timeoutMs: number
  runnerVersion: string
  debugSettings: DebugSettings
}

export interface SnapshotFileMeta {
  path: string
  documentId: string
  lineCount: number
  contentHash: string
  exportSha256: string
}

export interface RunTestsInput {
  profile: RunnerProfile
  sandboxDir: string
  files: SnapshotFileMeta[]
  correlationId: string
}

export interface RawRunnerTest {
  testId: string
  outcome: 'passed' | 'failed' | 'skipped' | 'error'
  durationUs: number
}

export interface RawRunResult {
  runToken: string
  runnerVersion: string
  framework: string
  startedAt: string
  endedAt: string
  exitCode: number
  timedOut: boolean
  crashed: boolean
  tests: RawRunnerTest[]
}

export interface RawCoverageEvent {
  testId: string
  documentId: string
  line: number
  executions: number
  totalTimeUs: number
}

export interface RawLineTrace {
  traceVersion: 1
  complete: boolean
  events: RawCoverageEvent[]
}

export interface CollectLineTraceInput { runToken: string; correlationId: string }

export interface TestRunnerPort {
  runTests(input: RunTestsInput): Promise<Outcome<RawRunResult>>
  collectLineTrace(input: CollectLineTraceInput): Promise<Outcome<RawLineTrace>>
}

export interface TestRunRecord {
  schema: 'emerald-test-run/1'
  runId: string
  projectId: string
  wikiId: string
  profileId: string
  runnerVersion: string
  framework: string
  debugSettings: DebugSettings
  debugSettingsKey: string
  startedAt: string
  endedAt: string
  durationUs: number
  status: 'passed' | 'failed' | 'error' | 'aborted'
  summary: TestRunSummary
  tests: TestCaseRow[]
  lines: LineMetricRow[]
  samplingPrecision: { kind: 'cpu-samples'; intervalUs: number; note: string }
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
  durationUs: number
  executions: number
  lineCount: number
}

export interface LineMetricRow {
  testId: string
  documentId: string
  path: string
  line: number
  executions: number
  totalTimeUs: number
  averageTimeUs: number
  outcome: 'passed' | 'failed' | 'error'
}

export interface DerivedWriteReceipt {
  documentId: string
  revision: number
  status: 'created' | 'reconciled'
  payloadSha256: string             // updated writeDerivedDocument receipt field; bridge-derived tags plus descriptive tags
  title: string
  tags: string[]
}

export interface TestRunReceipt {
  documentId: string
  revision: number
  runId: string
  status: TestRunRecord['status']
  summary: TestRunSummary
  debugSettingsKey: string
  endedAt: string
  correlationId: string
  verification?: 'mismatch'         // ok:true warning for committed-write receipt digest/title/tags mismatch
}

export interface LatestTestRunView {
  documentId: string
  revision: number
  mostRecent: true
  debugSettingsKey: string
  selection: { endedAt: string; runId: string; profileId: string; documentId: string }
  record: TestRunRecord
}

export interface RefusalLogger {
  emit(subsystem: 'test-instrumentation', event: string, operation: string, refusal: Refusal, extra?: { subject?: string; field?: string; requestId?: string; actor?: string }): void
}

export function isSufficientDebugSettings(s: DebugSettings): boolean
export function computeDebugSettingsKey(s: DebugSettings): string  // lowercase sha256 hex of canonicalJson(s)
export function validateRawRun(raw: unknown, snapshot: SnapshotFileMeta[], ctx: CorrelationContext): Outcome<RawRunResult>
export function validateRawTrace(raw: unknown, run: RawRunResult, snapshot: SnapshotFileMeta[], ctx: CorrelationContext): Outcome<RawCoverageEvent[]>
export function buildTestRunRecord(input: { runId: string; projectId: string; wikiId: string; profile: RunnerProfile; raw: RawRunResult; events: RawCoverageEvent[]; snapshot: SnapshotFileMeta[]; clock: ClockPort; ctx: CorrelationContext }): Outcome<TestRunRecord>
export function parseStoredRecord(payload: string, ctx: CorrelationContext): Outcome<TestRunRecord>
export function selectMostRecentRun(records: Array<{ documentId: string; revision: number; record: TestRunRecord }>, profileId?: string): Outcome<LatestTestRunView>
export function roundHalfUpAverage(totalTimeUs: number, executions: number): Outcome<number>
export function authorTestPane(view: LatestTestRunView | null, busy: boolean): ProvidentForest
export function authorProblemPane(view: LatestTestRunView | null, refusal: Refusal | null): ProvidentForest

export class EmeraldTestsModule {
  constructor(deps: {
    store: CodeStorePort
    graph: CodeGraphPort
    runner: TestRunnerPort
    catalog: ToolCatalogPort
    profiles: RunnerProfileCatalog
    clock: ClockPort
    ids: IdPort
    logger: RefusalLogger
    sandboxRoot?: string
    projectHandles: ProjectHandleCache
  })
  registerTools(ctx: MainHalfCtx): void
  runTests(args: unknown, ctx: CorrelationContext): Promise<Outcome<TestRunReceipt>>
  latestTests(args: unknown, ctx: CorrelationContext): Promise<Outcome<LatestTestRunView>>
}
```

## 3. State and invariants

- **Module state (main half, memory only):** `projectHandles` map `{projectId -> {wikiId, manifestDocumentId}}` as a hint populated from `emerald.project.changed` (quiet ids-only event) and successful handler calls; on a cache miss, handlers call read-only `CodeStorePort.getProject` (never `openProject`) and return `ProjectNotFound` when absent; bridge authentication failures propagate `Unauthenticated` (D-17 fail-closed with the `provident-electron` `^0.5.0` capability auth seam) with no fallback; `activeRuns` map `profileId -> runToken` (one active run per profile); `runHandles` map `runToken -> {profileId, snapshotDir, meta, startedAt}` (single-use, cleared after collect/failure/withdraw); `profileCatalog` from operator settings; no durable local state, no source/graph cache used as authority, no bridge/engine credential.
- **Derived document authority:** per D-04 source files are separate Gnosis documents and the only persisted test state is the auxiliary Gnosis derived `test-run` document written via `CodeStorePort.writeDerivedDocument` (a `Content`-rooted derived graph; D-04 ontology types `Block`/`Line`/`Declaration`/`Invocation` are derived annotations owned by `code-graph`/`gnosis-store`, never written into base graph kinds or claimed as source authority here); local memory never answers `latest` when store is unavailable (`EngineUnavailable`) or unauthenticated (`Unauthenticated`).
- **Record invariants:** `schema === 'emerald-test-run/1'`; `debugSettingsKey === computeDebugSettingsKey(debugSettings)`; `debugSettings` sufficient; `startedAt <= endedAt` parsed ISO UTC; `durationUs` non-negative integer; all `tests` sorted by `testId` unique; all `lines` sorted by `(testId, path, line)` with unique `(testId, documentId, line)` and `executions >= 1`; every line `testId` exists in `tests`, `outcome` equals test outcome, `path` matches snapshot `documentId` path and `line <= lineCount`; summary counts equal rows; per-test `lineCount`/`executions` equal row aggregates; `samplingPrecision.intervalUs === debugSettings.samplingIntervalUs`; payload canonical JSON, no floats/NaN/Infinity/negative counts.
- **Never-mutate invariants:** test code executes only in the ephemeral snapshot temp dir under the OS sandbox; module never calls `commitFile`/`commitBatch`; test child has no store handle, no Gnosis token, no bridge credentials/capability header; source graph revisions are identical before/after every run and refusal. D-07 export-compiler ownership is not here; snapshot materialization only consumes `CodeGraphPort.compileExport`.
- **State machine:** `idle -> resolving -> materializing -> running -> collecting -> validating -> storing -> done`; any refusal goes to cleanup then `idle`. Cleanup always kills the child process group, removes temp dir, clears run token/active profile lock. No derived write occurs before validation completes; a refusal at any pre-write step stores nothing; a store-confirmed write failure stores nothing; a committed-write receipt verification mismatch returns an `ok:true` receipt with `verification:'mismatch'` warning (never a no-mutation refusal), while a malformed/missing receipt -> `EngineError` with no success receipt/event.

## 4. Validation order and refusal mapping

All public handlers follow the fixed order; a refusal at any step returns before step 7 and leaves source graphs and stored derived documents unchanged.

| Step | Check | Refusal |
|---|---|---|
| 1 Principal/gate | catalog-invoked principal/roles and tool group (`emerald-tests` for run, `read` for latest); UI action uses same gate; missing/denied authority | `NotAuthorized` / `ToolGroupDisabled` |
| 2 Shape/closed keys/types | plain closed object; `projectId` required valid project id; `profileId` required for run / optional for latest; no extra keys (`command`, `args`, `env`, `cwd`, `timeoutMs`, `shell`, `transform`, `editSource` rejected); exact string types; correlation context valid | `MissingField` / `UnknownField` / `InvalidArgument` |
| 3 Limits/bounds | tool arg object bytes <= `MAX_TOOL_ARG_BYTES`; profile config numeric fields (`samplingIntervalUs` positive integer, `timeoutMs` positive integer); trace events <= `MAX_TEST_EVENTS`; incremental raw trace bytes <= `MAX_GRAPH_PAYLOAD_BYTES` with per-string/per-event length bounded transitively before buffering; unique line rows <= `MAX_TEST_LINE_ROWS`; record payload <= `MAX_GRAPH_PAYLOAD_BYTES`; title <= `MAX_TITLE_CHARS`; project files <= `MAX_PROJECT_FILES`; `MAX_SOURCE_FILE_BYTES`/`MAX_EXPORT_BYTES`; latest read page `limit` <= `MAX_SEARCH_TOP_K` and pages <= `MAX_PROJECT_FILES` | `OversizeInput` / `ValueOutOfRange` / `TooManyFiles` |
| 4 Path/encoding normalization | project-relative paths: no absolute, no `.`/`..`, no backslash ambiguity, no NUL/control, <= `MAX_PATH_CHARS`; UTF-8/Unicode well-formed; snapshot target path containment under ephemeral dir | `PathInvalid` / `PathOutsideProject` |
| 5 Semantic/state/references | profile exists and is sufficient debug profile with registered framework adapter (`OperationUnsupported`; TS/JS first slice D-12, alternate languages are separate adapter modules D-10); transform request refused (`UnsupportedEdit`; ruled Option A has no transform path); project handle/manifest exists (`ProjectNotFound`); per-file snapshot document/line exist (D-04); snapshot export failure (`ExportFailed`/`GraphInvalid`/`SchemaMismatch`; D-07 compiler not owned here); trace `complete === true`, known testId/documentId/line, non-negative integer counts/times, no duplicates, outcomes consistent (`CoverageDataInvalid`); one active run per profile (`ConflictError`); rate budget (`RateLimited`); for latest, insufficient-debug records are skipped across paginated pages and no matching valid record (`TestRunNotFound`) | `ProviderUnavailable` / `OperationUnsupported` / `UnsupportedEdit` / `ProjectNotFound` / `FileNotFound` / `DocumentNotFound` / `ExportFailed` / `GraphInvalid` / `SchemaMismatch` / `CoverageDataInvalid` / `ConflictError` / `RateLimited` / `TestRunNotFound` |
| 6 Store preconditions | project/wiki handle present; store/service ready; bridge authentication per D-17 (fail-closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam, no unauthenticated fallback); derived payload canonical and bounded; for latest, read request valid, read-only allowed for granted `read` principal, and store available | `Unauthenticated` / `EngineUnavailable` / `EngineError` / `ConflictError` / `ProjectNotFound` |
| 7 Mutation | `writeDerivedDocument` only after steps 1-6 pass and trace/record validated; OS sandbox must be active before spawn; `latest` has no mutation step | store refusal propagated (`Unauthenticated` / `EngineUnavailable` / `EngineError` / `ConflictError` / `OversizeInput`); sandbox unavailable -> `OperationUnsupported` before spawn |
| 8 Post-condition | updated receipt fields `{documentId, revision, status:'created'/'reconciled', payloadSha256, title, tags}`: `documentId` non-empty, integer `revision >= 1`, `payloadSha256`/title equal submitted values and tags match the expected bridge-derived set (reserved tags owned by bridge; callers send only descriptive tags), `status` valid; for latest, parsed stored record passes closed schema/hash/consistency checks before selection; a committed-write verification mismatch is an `ok:true` receipt with `verification:'mismatch'` warning, not a no-mutation refusal; a malformed/missing receipt -> `EngineError` | `EngineError` (store confirms write failed or malformed receipt) / `CoverageDataInvalid` or `SchemaMismatch` (stored payload) |

Additional mapping details:

- Runner process faults (`testRunner.run` timeout/crash/malformed run metadata) -> `ProviderError`; spawn/runner unavailable -> `ProviderUnavailable`; trace collection fault malformed/negative/truncated coverage (`testInstrumentation.collect`) -> `CoverageDataInvalid`; incremental raw-byte/per-string/event cap overflow kills child and refuses `OversizeInput` (bounded limit-key detail) / `CoverageDataInvalid`; no record stored.
- A nonzero exit code with a complete valid report is a normal failed run (`status: 'failed'`, test outcomes preserved), not a refusal.
- Stored payload canonical JSON parse rejects prototype-polluting keys/duplicate keys/lone surrogates -> `InvalidArgument` (via shared-contracts parser) with no raw payload in log; top-level schema other than `emerald-test-run/1` -> `SchemaMismatch`; malformed/missing fields or inconsistent trace -> `CoverageDataInvalid`. Malformed stored records are refused rather than skipped; only insufficient-debug records are ineligible/skipped during paginated selection.
- Bridge authentication failures per D-17 Option A (with the `provident-electron` `^0.5.0` capability auth seam) propagate `Unauthenticated` fail-closed with zero engine/store mutation, no spawn, and no unauthenticated fallback; the module never reads or logs the host capability header.
- Foundation render refusal reasons `render-foreign`/`render-target-unknown` map to canonical `InvalidState`; `render-node-addressable`/duplicate node id map to `InvalidArgument`; one structured `warn` record with `event:'tests.render'`, `subject` node id, bounded non-secret foundation reason in `detail`, previous paint retained, no throw.
- D-09 AI permission tiers do not gate either tool (`minAiTier: null`, no model/embedding/decision call; works at tier `none`); D-07 export compiler location/Gnosis rejected export request is not owned here.
- Unexpected exceptions are caught at handler boundary -> `InternalError` with generic redacted detail and correlation id; no stack/raw host path.

## 5. Deterministic metrics and most-recent selection

- **Integer microseconds:** all raw durations/times from the runner adapter are integer microseconds. Sampling counts convert as `totalTimeUs = sampleCount * samplingIntervalUs` using safe-integer arithmetic; overflow or non-integer -> `CoverageDataInvalid`. No floating-point field is stored in `TestRunRecord`.
- **Average rule:** for `executions >= 1`, `averageTimeUs = roundHalfUp(totalTimeUs / executions)` using integer arithmetic (`Math.floor((2 * totalTimeUs + executions) / (2 * executions))`, with safe-integer intermediate checked; result must be safe integer). Examples: 1/2 -> 1, 2/3 -> 1, 3/2 -> 2, 0/5 -> 0. `executions === 0` produces no line row; a line with no execution is absent rather than zero-execution row.
- **Aggregation:** each `(testId, documentId, line)` appears once; duplicate raw rows are refused `CoverageDataInvalid` rather than summed. `LineMetricRow.executions`/`totalTimeUs` come from the single validated raw event. `TestCaseRow.executions` is the sum of the test's line executions; `lineCount` is the number of its line rows. `TestRunSummary` counts tests by outcome, sums `totalExecutions` and `totalLineRows`.
- **Ordering:** tests ascending by `testId` (deterministic lexicographic comparator from shared-contracts ordering); lines ascending by `(testId, path, line)`; summary computed from ordered rows; canonical JSON serializer sorts keys. Map iteration order never determines output.
- **Settings key:** `debugSettingsKey` is lowercase hex SHA-256 over the canonical JSON string of normalized `debugSettings` (closed object, sorted keys, no whitespace). Stored key must equal recomputed hash on read.
- **Most recent selection (paginated):** computed on read, never stored as a mutable flag. `readDerivedDocuments` is called newest-first with `limit` ≤ `MAX_SEARCH_TOP_K`, `offset`, and `hasMore`, scanning up to `MAX_PROJECT_FILES` pages until the newest valid matching record is found (never truncating to one page); only principals granted `read` (including read-only roles) may call it, with zero mutation. Among valid stored records with sufficient debug settings (and matching `profileId` when supplied), choose max by `endedAt` (ISO UTC string) then `runId` then `documentId` descending (deterministic total order). Records with insufficient debug settings are ineligible and skipped across pages; malformed stored payloads/schema/hash/rows are refused `CoverageDataInvalid`/`SchemaMismatch`/`InvalidArgument` rather than silently dropped (honest integrity; no raw payload logged). `TestRunNotFound` is returned only when no matching valid record exists after pagination reaches `hasMore:false`. Returned view carries `mostRecent: true` and selection metadata; each returned line row is from this selected most-recent record.
- **Sampling precision limits (honest):**
  - V8 precise coverage hit counts are exact for instrumented scripts as reported by the runtime, but attribution to a specific test depends on reporter-hook start/end boundaries; asynchronous work overlapping a boundary, child workers, native/JIT code, or instrumentation overhead can time-predicate attribution. Counts are not a proof of deterministic wall-clock scheduling.
  - Per-line time comes from CPU sampling at `samplingIntervalUs` granularity, not exact instruction or wall-clock timing. Samples can be missed or attributed to inlined/native/neighbor lines; `totalTimeUs` is sampled CPU time (samples * interval), so values are quantized to the interval and the sum over lines does not equal wall duration. The record stores `samplingPrecision { kind:'cpu-samples', intervalUs, note }` and the exact settings key so comparisons are scoped to the same settings.
  - Deterministic numeric equality is guaranteed for a fixed validated trace/fake runner fixture; live child runs record their settings/runnerVersion and are not promised byte-identical times. If coverage/timing data is absent, truncated, or malformed, the run is refused `CoverageDataInvalid` and nothing is stored.

## 6. Structured log contract

- One structured record per refusal emitted at the owning handler boundary via shared-contracts logger:
  - required: `level` (canonical refusal logLevel; success `info`/`debug`), `subsystem: 'test-instrumentation'`, `event` (`tests.run` | `tests.latest` | `tests.collect` | `tests.snapshot` | `tests.render`), `operation` (tool/operation name), `correlationId`, `at` (ISO-8601 UTC from `ClockPort`);
  - refusal records add `refusal` (canonical name), `subject` (bounded id/hash: projectId, profileId, documentId, runId, path hash), `field` (JSON pointer/field for input/trace errors), `detail` (redacted, truncated to `MAX_LOG_DETAIL_CHARS` on code-point boundary), optional `requestId`/`actor` (principal id, never token).
- Never logged or returned: source text, file contents, coverage/trace body or event arrays, runner stdout/stderr raw, test source/names beyond bounded testId? (log testId only if bounded and non-secret; prefer count), profile `command`/`args`/`env`, tokens/authorization/bearer/cookies/secrets/passwords/capability material or FR-FOUNDATION-01 host capability headers, Gnosis bridge credentials, request bodies, raw host paths (temp/cwd/workspace/import root), stack traces. `InternalError` detail is generic (`internal failure`) plus correlationId. Success logs are `debug`/`info` containing only operation, profileId, status, counts, duration, revision, digest prefix; never coverage body.
- Client-facing `Refusal.detail` uses same redaction and never includes stack traces, runner stderr, engine bodies, or host paths. Render refusal logs one `warn` record with `event:'tests.render'`, canonical refusal (`InvalidState` for `render-foreign`/`render-target-unknown`, `InvalidArgument` for `render-node-addressable`/duplicate node id) and node id subject, bounded non-secret foundation reason token in `detail`, retaining previous paint.

## 7. Happy, malformed, and vector mapping

- **Happy:** `runTests` validates closed args/profile, snapshots per-file project compiled exports (D-04) to ephemeral temp dir via `CodeGraphPort.compileExport` (D-07 not owned), runs constrained OS-sandboxed child with TS/JS framework adapter + precise coverage + sampling + reporter hook (D-10/D-12), validates raw metadata/trace, builds canonical `TestRunRecord`, writes one auxiliary derived doc, verifies updated receipt `{documentId, revision, status, payloadSha256, title, tags}` (tags = bridge-derived required tags + submitted descriptive tags; reserved tags never sent by TI), emits `emerald.tests.completed`, returns bounded receipt; source graphs/workspace untouched. `latestTests` paginates derived docs newest-first, validates/decodes, skips insufficient-debug records, selects newest sufficient-debug record, returns `LatestTestRunView` without mutation and is allowed read-only for granted `read` principals. D-09 AI tier `none` still permits both tools (no model use).
- **Malformed:** missing/unknown/extra args, command/args injection, unsupported/unregistered/insufficient profile, oversize trace/rows/payload/files/incremental raw trace caps, negative/float/NaN/duplicate/unknown lines, truncated trace, runner crash/timeout, malformed stored payload, disabled group, missing `read` grant, bridge `Unauthenticated` fail-closed (D-17/FR-FOUNDATION-01), store failure -> named canonical refusal + structured redacted log + zero source/derived mutation + no throw/unhandled rejection; temp/child cleaned on failure. Committed-write receipt digest/title/tags mismatch is an `ok:true` `verification:'mismatch'` warning, not a refusal. Render refusal maps foundation reasons to canonical `InvalidState`/`InvalidArgument` and retains prior paint.
- **Vectors:** `AV-01` (gate/parity), `AV-02` (token/credential/bridge-auth boundary in child/log), `AV-03` (path traversal in snapshot), `AV-09` (secret/source/host-path leak), `AV-10` (argument confusion/command injection), `AV-12` (coverage tampering/spoofed metrics/source mutation), `AV-13` (fan-out/limits), `AV-14` (prototype-polluting stored payload). Details in `L3/attack-surface.md`.

## 8. Ruled decisions and seams

- **`Ruled decision D-10` (ACCEPTED, 2026-12-22):** Option A above is ruled: distinct `emerald-tests` module; OS-sandboxed constrained child runner with Node/V8 precise coverage + sampling + reporter hook; deterministic Gnosis snapshot; explicit sufficient debug settings; no source rewriting. Source-transform/rewrite requests are refused (`UnsupportedEdit`/`OperationUnsupported`) with no transform path. Language-specific test instrumentation adapters are separate modules using the same `TestRunnerPort`/trace contract without changing `emerald-tests`; the first slice supports TypeScript/JavaScript (D-12). D-04 per-file documents/auxiliary derived test-run doc, D-07 not owned here, D-09 AI tiers not applicable, and D-17 bridge fail-closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam are applied above.
- Fault points: `testRunner.run`, `testInstrumentation.collect`, `gnosis.request`, `gnosis.status`, `gnosis.conflict`, `store.write`, `clock.now`, `id.mint`, `auth.principal`, `mcp.toolCall`.
- Test seams: fake `CodeStorePort`/`CodeGraphPort` with paginated `readDerivedDocuments` and updated derived-write receipts, fake `TestRunnerPort`, injected profile catalog (TS/JS adapter first; alternate-language adapter registry fixture), fixed `ClockPort`/`IdPort`, in-memory log sink, injected sandbox temp root, snapshot forests, bridge `Unauthenticated` fail-closed fixture, foundation render-reason fault fixture.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 57 refusals, 47 limits, 18 global vectors, 12 E2E batteries, 18 fault points, 7 panes, 3 stage templates, 21 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
