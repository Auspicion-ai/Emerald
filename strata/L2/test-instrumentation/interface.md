# Test Instrumentation — Interface

- **Subdivision:** `test-instrumentation` · **Prefix:** `TI` · **Status:** DRAFT.
- **Ruled decisions:** `Ruled decision D-04` (per-file Gnosis documents and auxiliary derived records), `Ruled decision D-10` (Option A: distinct `emerald-tests` module, OS-sandboxed child runner, V8 coverage/sampling/reporter hook, deterministic Gnosis snapshot, no source rewriting; language adapters are separate modules), `Ruled decision D-12` (TS/JS first language slice; alternate language adapters are separate modules), `Ruled decision D-17` (bridge authentication/identity binding; bridge calls fail closed `Unauthenticated` with the `provident-electron` `^0.5.0` capability auth seam; Option A), `Ruled decision D-30` / `FR-EMERALD-02` (optional agent work fences: default-deny fenced-agent test run/latest with explicit execute/test-run scope covering the full snapshot/test closure, operator-profile allowlist, trusted test-run scope binding, and `AgentFenceDenied`). `Ruled decision D-07` (export compiler location / Gnosis rejected export request) is owned by `code-graph`/`gnosis-store`, not this subdivision. `Ruled decision D-09` AI tiers do not gate these tools (`minAiTier: null`; no LLM/embedding/decision-model use); agent fences are a separate authority layer and are not AI tiers or review policy.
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
- Agent fence handling for both tools (D-30 / FR-EMERALD-02): baseline D-30 default-denies both test tools for any active fence (`AgentFenceDenied`, zero store/snapshot/spawn calls, one redacted log); no trusted test-run scope marker/binder seam exists. Human window/operator UI and unfenced control paths remain unchanged.

## 2. Consumes

- `shared-contracts`: `Outcome<T>`, `Refusal`, `CorrelationContext`, closed-object/limit/path validators, canonical JSON parser/serializer, structured redacted logging, `ClockPort`, `IdPort`; closed `emerald-agent-fence/1` model/validation/intersection/digest/pure predicates (`AgentFencePolicySnapshot`, `AgentFencePolicy`, `AgentFenceRequestEnvelope`, `AgentFenceContext`, `AGENT_FENCE_RESERVED_ARG_KEYS`, `evaluateAgentFenceDerivedScope`, `evaluateAgentFenceDerivedScope`), required immutable `ctx.fence: AgentFenceContext` on `ToolContext` frozen by `mcp-contract` (inactive default when unfenced; D-30), and the shared baseline default-deny rule (no trusted test-run scope tag/field or binder seam exists; derived test-run scope is deferred).
- `code-graph` `CodeGraphPort`: `decodeGnosisGraph`/`compileExport` to obtain deterministic project file bytes from committed source graphs; no source editing. Consumes `code-graph` fenced projection helpers only where a fenced derived projection is explicitly declared; no TI-local path/anchor filtering is invented.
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
- `profileId` is the only runner-selection argument. Command, argv, environment, working directory, timeout, framework, debug settings, and runner version come only from the operator-configured `RunnerProfile`. Any `command`, `args`, `env`, `cwd`, `timeoutMs`, `shell`, or `transform` key in tool arguments is refused as `UnknownField` before the profile catalog, runner, or store is touched. Any fence/policy/scope/derived-scope key from `AGENT_FENCE_RESERVED_ARG_KEYS` (including attempted scope tag/field or profile-allowlist override) in tool arguments is reserved and refused `UnknownField`; the effective fence comes only from the trusted invocation handle/operator policy/request envelope resolved by `mcp-contract` into `ctx.fence`.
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

### Agent fence scope (D-30 / FR-EMERALD-02)

- **Fence resolution before calls:** both handlers consume the immutable `ctx.fence: AgentFenceContext` frozen on `ToolContext` by `mcp-contract` and resolve the effective fence before any `getProject`, `listFiles`, `getFileDocument`, `compileExport`, temp-dir creation, spawn, `readDerivedDocuments`, or `writeDerivedDocument` call. The shared inactive default fence (`active:false`) on an unfenced/human/operator-UI call preserves existing behavior; a fenced/agent invocation with missing, malformed, unknown, or digest-mismatched `ctx.fence` fails closed `AgentFenceDenied` with zero calls and zero mutation (malformed/mismatched operator policy itself is refused upstream by shared-contract/gate `SchemaMismatch`/`InvalidArgument`/`ApprovalRequired`). In-app agent work without a distinct trusted agent principal while fencing is enabled refuses `AgentFenceDenied` rather than inheriting a human session.
- **`emerald.tests.run` fenced rule:** default-deny. A fenced agent succeeds only when the effective fence grants an explicit deferred test-run scope: `evaluateAgentFenceDerivedScope(fence,{kind:'test-run',access:'write',documentType:'test-run',profileId})` allows with operator-policy `profileIds` explicitly including the selected `profileId`, and whole-project full-closure file read coverage (zero-call precheck over all applicable policy layers requires unrestricted `read:{kind:'whole'}` with no `paths`/`pathPrefixes`/`excludePaths` narrowing; after listing, `evaluateAgentFenceDerivedScope(fence,{profileId,closureFiles})` re-verifies every closure file). Any partial file scope (`line-ranges`, `declaration-signature`, path exclusions, missing rule, or profile-specific mismatch) refuses `AgentFenceDenied` before `listFiles`; partial snapshot filtering is unsupported/unsafe under closure rules and is never performed. Profile allowlist comes only from operator policy (`profileIds`); absent/omitted/empty `profileIds` denies all profiles.
- **`emerald.tests.latest` fenced rule:** default-deny. Requires an explicit derived `test-run` `read:'allow'` rule and unavailable trusted scope metadata (baseline default-deny) bound to the stored record. Item scope/tags are checked before canonical JSON parsing so a malformed out-of-scope record cannot act as a parse oracle; out-of-scope items are skipped without parsing, while missing/unknown/mismatched unavailable trusted scope metadata (baseline default-deny) fails closed `AgentFenceDenied`. Only in-scope records/projections are returned; no out-of-fence path, line, testId, metric, hidden count, summary, or error detail leaks. A record whose scope cannot cover all of its referenced paths/lines/tests is refused rather than partially filtered unless an approved shared-contract/code-graph fenced derived projection is declared.
- **Test-run baseline default-deny (scope metadata decision):** descriptive tags are not trusted scope proof. Existing descriptive tag prefix drift (`profile:` / `debug-settings:` in the current implementation/tests versus `emerald:profile:` / `emerald:debug-settings:` in earlier prose) is recorded here; neither form is accepted as unavailable trusted scope metadata (baseline default-deny) for fenced access. Recommended design: bridge-owned reserved scope tags or a canonical record field registered through `shared-contracts`/`gnosis-store` (exact wire name/tag reserved by the coordinator/canonical owner; not invented here). The unavailable trusted scope marker (baseline default-deny) is bound by the bridge at write time from the trusted fence/policy context, cannot be supplied, altered, or omitted by an agent, and is verified before parsing on read. Until that binding is registered and enforced by the bridge, fenced `emerald.tests.run` writes and `emerald.tests.latest` reads fail closed `AgentFenceDenied` with zero provider/store/snapshot/spawn calls.
- **Derived write discipline:** a fenced derived write happens only after fence resolution plus full validation and only with the bridge-bound unavailable trusted scope marker (baseline default-deny) present; agent arguments cannot supply or omit it, and a missing/malformed receipt marker or binder unavailability refuses (`AgentFenceDenied`/`EngineError`) with no success event/record claim. The record contains no source text/snippets; `testId` and test names are untrusted data bounded transitively by canonical limits and never logged unbounded (logs prefer counts or bounded opaque subject ids).
- **Separation of concerns:** agent fences are distinct from `Ruled decision D-09` AI tiers and review policy. `minAiTier` remains `null`, `emerald.tests.run` is not review-staged, and review approval cannot widen an agent fence. Human window/operator UI and unfenced control calls retain the existing run/latest behavior and `read`/`emerald-tests` gates.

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
- **INV-TI-9:** Fenced agent resolution occurs before any project/store/snapshot/compile/temp/spawn call. Both tools default-deny for fenced agents; `emerald.tests.run` requires an explicit operator-policy deferred test-run scope covering the full snapshot/test closure and allowlisting the selected profile, and refuses partial snapshot filtering rather than filtering. A fence-resolution denial (default-deny/partial scope/profile not allowlisted/missing context) returns `AgentFenceDenied` with zero `getProject`/`listFiles`/`getFileDocument`/`compileExport`/temp-dir/spawn/`readDerivedDocuments`/`writeDerivedDocument` calls, zero mutation, no throw, and one structured redacted log record; a fenced latest item-metadata denial occurs after store page read with zero mutation, no parse of out-of-scope payloads, and one structured redacted log.
- **INV-TI-10:** Fenced `emerald.tests.latest` checks stored item unavailable trusted scope metadata (baseline default-deny)/tags before parsing payloads; out-of-scope items are skipped unparsed, missing/unknown/mismatched scope metadata fails closed `AgentFenceDenied`, and only in-scope records/projections are returned with no out-of-fence path, line, testId, metric, hidden count, summary, or error-detail leak. Test-run baseline default-deny is bridge-owned (wire form via shared-contract/canonical registration); agent args cannot supply or omit the marker, and fenced writes/reads fail closed until the binding is registered/enforced.
- **INV-TI-11:** A fenced derived `test-run` write occurs only after fence resolution and full validation and contains the bridge-bound unavailable trusted scope marker (baseline default-deny) plus no source text/snippets; `testId`/test names are untrusted, bound transitively by canonical limits, never logged unbounded, and a record is never returned across a disjoint fence. Agent fence refusal logs carry actor principal id and bounded opaque policy id/digest with generic detail and never source text, excluded path, policy body, token/capability, or stack.
- **INV-TI-12:** Agent fences are distinct from AI tiers and review policy: `minAiTier` stays `null`, runs are not review-staged, and review approval never widens a fence. Human window/operator UI and unfenced control calls are unchanged; an in-app agent without a distinct trusted principal while fencing is enabled fails closed `AgentFenceDenied` rather than inheriting a human session.

## 7. Refusals and limits

Canonical refusals used by this subdivision (names from `strata/canonical/refusals.json`; no local names): `AgentFenceDenied`, `CoverageDataInvalid`, `TestRunNotFound`, `OversizeInput`, `InvalidArgument`, `MissingField`, `UnknownField`, `ValueOutOfRange`, `PathInvalid`, `PathOutsideProject`, `TooManyFiles`, `OperationUnsupported`, `ProviderUnavailable`, `ProviderError`, `NotAuthorized`, `ToolGroupDisabled`, `RateLimited`, `ConflictError`, `DocumentNotFound`, `ProjectNotFound`, `FileNotFound`, `GraphInvalid`, `SchemaMismatch`, `ExportFailed`, `EngineUnavailable`, `EngineError`, `Unauthenticated`, `InvalidState`, `InternalError`, `UnsupportedEdit`. Malformed/mismatched fence policy itself is refused by the owning shared-contract/gate evaluation (`SchemaMismatch`/`InvalidArgument`/`ApprovalRequired`); handler-level missing/unknown/resolved-context denial is `AgentFenceDenied`.

Canonical limits enforced (from `strata/canonical/limits.json`): `MAX_TEST_EVENTS` (raw trace events per run and incremental event cap), `MAX_TEST_LINE_ROWS` (stored line rows per record), `MAX_TOOL_ARG_BYTES` (tool argument object), `MAX_LOG_DETAIL_CHARS` (redacted detail), `MAX_GRAPH_PAYLOAD_BYTES` (derived payload, encoded request, and incremental raw trace byte cap), `MAX_PATH_CHARS` (project-relative paths), `MAX_PROJECT_FILES` (snapshot/list files and latest pagination page cap), `MAX_RATE_BURST` / `MAX_RATE_PER_MINUTE` (caller budget), `MAX_SEARCH_TOP_K` (latest derived read page), plus `MAX_TITLE_CHARS` (derived title), `MAX_EXPORT_BYTES` / `MAX_SOURCE_FILE_BYTES` (snapshot export bytes), `MAX_CORRELATION_ID_CHARS` (correlation/request ids), and agent-fence limits `MAX_FENCE_POLICIES` (operator policy count), `MAX_FENCE_RULES` (file/derived scope rules per policy), `MAX_FENCE_RANGES` (line-range entries), `MAX_FENCE_REQUEST_BYTES` (request-scoped narrowing envelope pre-parse; owned/shared-contract validated, consumed here as resolved fence context). Missing per-test-id length and per-test-count caps are bounded transitively by `MAX_TEST_EVENTS`, `MAX_TEST_LINE_ROWS`, `MAX_TOOL_ARG_BYTES`, and `MAX_GRAPH_PAYLOAD_BYTES`; no local limit key is invented.

## 8. Integration rules and dependencies

- Depends on `shared-contracts`, `code-graph`, `gnosis-store`, `mcp-contract`; no dependency cycle and no sibling module internal import. Other modules interact only through their own tool handlers or the foundation event bus (`emerald.project.changed`, `emerald.tests.completed`). Agent-fence policy comes only from the trusted `AgentFenceContext` resolved by `mcp-contract`/shared-contracts; sibling internals or renderer state are never read. Fenced derived scope binding is supplied/verified through the shared-contract/bridge seam, never by agent args or TI-local tag parsing.
- Source graphs are per-file Gnosis documents (D-04) read through `CodeStorePort` and never rewritten; the only persistence calls are `writeDerivedDocument`/`readDerivedDocuments` with `documentType: 'test-run'` (auxiliary derived document). Snapshot compilation uses only the declared `CodeGraphPort.compileExport`; D-07 export-compiler ownership is not here.
- UI client calls only its own tools through `ctx.call`; main half owns the runner child process, profile catalog, ephemeral snapshot dir, and derived-document writes. Language-specific test instrumentation adapters are separate foundation modules using the same `TestRunnerPort`/trace contract; the first slice supports TypeScript/JavaScript (D-10/D-12).
- Failure mapping: fenced agent default-deny/missing or unknown fence context/partial snapshot scope/profile not allowlisted/missing or mismatched trusted test-run scope metadata/out-of-fence derived access -> `AgentFenceDenied` (zero calls/mutation on denial); trace/trace-shape problems (including out-of-snapshot/line-out-of-range trace events) -> `CoverageDataInvalid`; in-snapshot trace outside effective fence scope (unreachable after full-closure grant) -> `AgentFenceDenied`; bound violations (including incremental raw trace byte/per-string/event caps before buffering) -> `OversizeInput`/`TooManyFiles`; profile absent/unreachable -> `ProviderUnavailable`; insufficient debug settings/unsupported or unregistered framework adapter/transform -> `OperationUnsupported`/`UnsupportedEdit`; runner timeout/crash/malformed metadata -> `ProviderError`; snapshot export failure -> `ExportFailed`/`GraphInvalid`/`SchemaMismatch`; missing project/file/document -> `ProjectNotFound`/`FileNotFound`/`DocumentNotFound`; no matching record -> `TestRunNotFound`; store/bridge failures -> `EngineUnavailable`/`EngineError`/`ConflictError`; bridge authentication fail-closed (D-17, with the `provident-electron` `^0.5.0` capability auth seam) -> `Unauthenticated`; fence/policy/scope args keys -> `UnknownField`; render refusal -> canonical `InvalidState` (foreign/unknown target) or `InvalidArgument` (unaddressable/duplicate node); unexpected -> `InternalError`.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
