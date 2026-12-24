# Oracle Harness — Interface

- **Subdivision:** `oracle-harness` · **Prefix:** `OH` · **Status:** DRAFT.
- **Kind:** test/packaging library (not UI, not a runtime foundation module). **Ruled decisions affecting fixtures/export/test-run/review/Playwright evidence:** `Ruled decision D-04` (per-file Gnosis documents/ontology fixtures), `Ruled decision D-07` (Gnosis rejected export request interim export oracle), `Ruled decision D-09` (AI permission tiers), `Ruled decision D-10` (distinct `emerald-tests` Option A/test-run fixtures), `Ruled decision D-12` (TS/JS first + language adapter fixtures), `Ruled decision D-17` (FR-FOUNDATION-01 bridge auth fail-closed fixtures), `Ruled decision D-18` (transport context vs business tool arguments), `Ruled decision D-19` (Review Required staging/actions/queue fixtures), `Ruled decision D-20` (review actions human window session only), `Ruled decision D-21` (trusted `InvocationHandle` + per-call signed principal claims, canonical `mapAuthorship`), `Ruled decision D-22` (authenticated host→bridge control channel for key distribution/rotation/revocation), `Ruled decision D-23` (review staging over correlated event bus `emerald.review.stageRequest`/`emerald.review.stageReply`; no review provider port), `Ruled decision D-24` (`editor-ui` review handler sole approver via `gnosis-store.approveStagedBatch`; no refactor committer), `Ruled decision D-30` / `FR-EMERALD-02` (optional agent work fences: closed `emerald-agent-fence/1` policy snapshot + request-scoped narrowing envelope, intersection-only effective fence, projection/anchor/review-lock enforcement owned by other components, harness verification fixtures/assertions only), `Ruled decision D-31` / `FR-EMERALD-03` (Git management pane `git-management`/`emerald-git`: operator-approved local export worktrees only, constrained local `GitPort`/child-process evidence, explicit two-way reviewed sync with homogeneous add/modify/delete review items and reviewed deletion, always-staged Git import with explicit human-origin staging/self-approval allowance, first-increment Git fence default-deny, harness fixtures/fakes/golden sync evidence/PWS-17 park honesty only), and the L1 Playwright session plan (`strata/L1/playwright-session-tests.md`, PWS-01..PWS-16 plus planned PWS-17 for the Git pane per `FR-EMERALD-03`; the L1 plan row for PWS-17 is not yet present and is reported as a coordinator open item).
- **Purpose:** deterministic test fixtures, oracle comparators, E2E battery driver helpers, preflight and live Electron leg harness, Playwright session harness (real Electron UI + parallel MCP client), review staging/action/queue fixtures and assertions, agent-fence policy/projection/anchor/review-binding/cache-isolation/parity fixture corpus and verification assertions (oracle-harness only verifies; shared-contracts/mcp-contract/editor-ui/gnosis-store/etc enforce), canonical JSON and fixture hashing, export byte-identity oracle, graph golden comparator, fake providers/store/clock/id/fault injectors, Git verification harness (fake `GitPort`, fake worktree/profile catalog/process argv recorder, no host git in core tests, optional real-git temp-root integration leg with explicit narrow park when git is unavailable, golden sync graphs/exports/targets and review-staging/deletion/fence/redaction assertions), redaction and structured-log assertions, parity recorder, and release-gate runner for Emerald.

## 1. Provides

- Deterministic fixture project and fixture corpus loader under `tests/fixtures/emerald/**` (planned), including manifest SHA-256 integrity, golden graphs/exports, malformed graph/source, hostile paths, oversized/deep inputs, store-fake responses, auth/principal matrix, concurrency/stale-revision scenarios, prompt-injection fixtures, test-trace tampering fixtures, and fake redaction markers.
- Ruling fixtures: per-file Gnosis document and ontology fixtures (D-04), interim/Gnosis rejected export request export oracle fixtures (D-07), AI permission tier matrix fixtures (D-09), Option A `test-run` golden/tamper fixtures (D-10), TS/JS default and language-adapter fixtures (D-12), fail-closed bridge-auth fixtures including D-21 invocation handles/signed claims and D-22 control-channel key/revocation events (D-17/D-21/D-22), closed-argument transport-context fixtures (D-18), Review Required event-bus staging/action/queue/provenance/authority fixtures (D-19/D-20/D-23/D-24), agent-fence policy/request/principal/projection/section-anchor/review-binding/cache-isolation/parity/log-sweep fixtures (D-30 / `FR-EMERALD-02`; harness verifies only, never enforces production semantics), Git management verification fixtures and test doubles (`D-31` / `FR-EMERALD-03`: operator Git profile catalog fixtures with opaque `worktreeRootRef` values, fake in-memory `GitPort` worktree state/counters/snapshot hashes, deterministic fake process argv/env recorder with no host `git` execution in core tests, Git profile/status-diff-log/branches-commit-checkout/sync add-modify-delete/conflict/deletion/redaction fixtures, golden candidate graphs/exports/targets, explicit narrow park for an optional real-git temp-root integration leg when `git` is unavailable, and PWS-17 Git pane session/park fixtures), and Playwright session fixtures (fresh profile/store, window admin session, MCP token, PWS-01..PWS-16 data plus planned PWS-17 Git pane data, canonical filter/chip/Git selectors).
- Agent-fence verification support (D-30 / `FR-EMERALD-02`): deterministic `emerald-agent-fence/1` fixture corpus under `tests/fixtures/emerald/agent-fence/**` covering closed operator policy snapshots (blanket + per-principal), request-scoped narrowing envelopes, trusted fixture principal/handle seeds (agent principals, human window-admin control; fake markers only), fixed clock/IDs/digests, golden allowed-only read projections for `whole`/`line-ranges`/`declaration-signature`/`deny`, stable line-node anchor section fixtures with golden candidate graphs/export bytes, canonical alternate-tool allow/deny matrix, two-agent cache isolation evidence expectations, review staging/approval fence binding and widening/revocation/bulk fixtures, UI/MCP/alternate-tool parity fence matrix, and log/error no-leak sweep descriptors. `HarnessContext` never carries principal/fence authority; fixture seeds/trusted fixture handles are passed only to explicit fixture/fake operations. Fence policy IDs are fixed literal fixture strings unless/until a canonical policyId ID kind is ruled; no canonical ID kind is invented.
- Oracle comparators: `compareCanonicalGraph` (exact canonical graph equality after canonical JSON serialization) and `compareExportBytes` (byte-identical UTF-8 plus SHA-256 and line count; no normalization of line endings, whitespace, BOM, or encoding). The export oracle validates both the interim `CodeGraphPort.compileExport` output and, when available, the future Gnosis compile export response; the Emerald compiler remains the oracle/verifier and no second export authority is introduced.
- Structured assertions: `assertRefusal`, `assertStructuredLog`, `assertRedaction`, `assertFencedProjection`, `assertReviewAction`, `assertReviewQueue` using canonical refusal names (including `AgentFenceDenied`), canonical log schema, canonical review events, canonical `emerald-agent-fence/1` projection shape, and fixture fake markers. `assertReviewAction`/`assertReviewQueue` optionally verify staged/approved fence digest binding, narrowing/revocation/digest-change stale `ConflictError`, non-widening human approval, and bulk fence revalidation.
- Git verification harness (`D-31` / `FR-EMERALD-03`): `makeFakeGitPort` (in-memory `GitPort` implementation covering canonical `status`/`diff`/`log`/`branches`/`stage`/`unstage`/`commit`/`checkout`/`listFiles`/`readFile`/`writeFile`, fixture worktree snapshot/counters/hashes, no host `git`, no process spawn, no network/remote/credentials/hooks), `makeFakeGitProfileCatalog` (operator profile snapshots with opaque root refs, allowed prefixes/extensions/exclusions, readOnly, optional author; missing/unknown/unapproved -> `GitProfileNotFound`), `makeFakeGitProcessRecorder` (test-only child-process seam recording fixed executable/argv/closed env keys/cwdRef without spawning host `git`; asserts `shell:false`, option/path injection rejection, `.git`/symlink path jail, disabled hooks/filters/fsmonitor/attributes/credential helpers/remotes, bounded output; never a production provider port), `assertGitSync` (exact sync candidate graphs/exports/targets, homogeneous review items, zero Gnosis/Git mutation on preview/stage/refusal/conflict/stale deletion/approval, reviewed deletion authority, explicit human-origin staging allowance with agent/LLM/MCP self-approval denied, fence default-deny), and `assertGitArgvSafety` (argv/env/config/local-only/redaction checks). Optional real-git temp-root integration leg via `preflightRealGitLeg`/`runRealGitLeg` with explicit narrow park `surface:'real-git-leg', reason:'git-unavailable'` when the host `git` binary is unavailable; core unit/integration tests never require host git.
- Deterministic seams and test doubles: `withClock`, `withIdSequence`, `withFault`, `makeFakeCodeStore`, `makeFakeProviders`, `makeFakeToolCatalog`, `makeFakeFenceResolver`. Fence-aware fakes wrap the shared-contracts pure fence evaluator over fixed fixture snapshots/seeds and record deterministic call counts/cache-isolation evidence; they do not reimplement production fence validation/intersection/projection/anchor/review-enforcement semantics.
- Harness drivers: `makeFixtureProject`, `loadFixtureCorpus`, `runBattery`, `preflightLiveLeg`, `runLiveElectronLeg`, `preflightPlaywrightSession`, `runPlaywrightSession`, `resolveCanonicalSelector`, `recordParity`, `collectReleaseGate`.
- Planned CLI adapters under `scripts/verify-*.mjs` that only invoke the harness library and report evidence; they do not author production semantics. Playwright config/specs live under `tests/e2e/playwright/**` with `@playwright/test` as a devDependency only; `npm run e2e:playwright` / `npm run e2e:playwright:headed` are thin entry points over the harness.
- Planned module map inside the owned paths:

```text
tests/harness/
  comparators.ts        compareCanonicalGraph, compareExportBytes
  assertions.ts         assertRefusal, assertStructuredLog, assertRedaction
  fence.ts              assertFencedProjection, makeFakeFenceResolver, fence fixture/seed validation, cache-isolation evidence
  review.ts             assertReviewAction, assertReviewQueue, pending/action/filter + fence-binding fixtures
  git.ts                assertGitSync, assertGitArgvSafety, Git sync/deletion/fence assertions, real-git park
  seams.ts              withClock, withIdSequence, withFault
  fakes.ts              makeFakeCodeStore, makeFakeProviders, makeFakeToolCatalog,
                        makeFakeGitPort, makeFakeGitProfileCatalog, makeFakeGitProcessRecorder
  fixtures.ts           makeFixtureProject, loadFixtureCorpus, fixture hashing
  battery.ts            runBattery, preflightLiveLeg, runLiveElectronLeg
  playwright.ts         preflightPlaywrightSession, runPlaywrightSession, resolveCanonicalSelector
  parity.ts             recordParity
  release-gate.ts       collectReleaseGate
tests/e2e/playwright/
  playwright.config.ts  @playwright/test devDependency config; trace on failure, no video
  harness/launch.ts     fresh temp profile/store _electron.launch + readiness + cleanup
  harness/selectors.ts  canonical layout.json selector resolution and validation
  harness/mcp-client.ts parallel real MCP client (operator/agent token) in same session
  harness/trace.ts      failure-artifact redaction (secrets/cookies/host paths)
  sessions/pws-01.spec.ts ... pws-16.spec.ts  PWS-01..PWS-16 session anchors
  sessions/pws-17.spec.ts  planned PWS-17 Git pane session anchor (FR-EMERALD-03)
tests/fixtures/emerald/
  manifest.json         fixture schema + per-file SHA-256 manifest
  projects/minimal-ts/  two TS/JS source files + one test file, project manifest,
                        per-file source-file docs, golden graphs/exports
  golden/graphs/        canonical graph golden fixtures
  golden/exports/       golden UTF-8 export bytes, SHA-256, line count, and
                        future Gnosis compile export response goldens
  golden/ontology/      D-04 ontology declarations/instances and per-file doc goldens
  golden/gnosis/        encoded Gnosis wire goldens (Content nodes, sentinels, edges)
  golden/test-runs/     emerald-test-run/1 derived document goldens (D-10)
  corpus/               malformed graphs/source, hostile paths, oversize/deep,
                        prompt-injection, trace-tamper, ontology-refusal,
                        language-adapters, export-route, context-smuggling
                        descriptors and payloads
  agent-fence/          closed emerald-agent-fence/1 operator policy snapshots
                        (blanket + per-principal, fixed policyId strings),
                        request-scoped narrowing envelopes, trusted fixture
                        principal/handle seeds (agent + human control),
                        projection goldens (line-ranges/declaration-signature/
                        deny), stable line-node anchor section fixtures and
                        golden candidate graphs/export bytes, alternate-tool
                        allow/deny matrix, cache-isolation evidence, review
                        fence-binding/widening/revocation/bulk fixtures,
                        UI/MCP parity fence matrix, log/error no-leak sweep
  git/                  Git profiles (opaque worktreeRootRef values, fake author
                        markers only), status/diff/log/branches fixtures, commit/
                        checkout fixture state, export/import sync candidate graphs/
                        exports/targets, conflict/stale/dirty scenarios, reviewed
                        deletion/staging fixtures, argv/env/config admission and
                        redaction-marker descriptors, golden PWS-17 data
  review-required/      pending reviews (LLM/MCP origins + explicit human control,
                        existing/absent prior), D-23 stageRequest/stageReply bus
                        fixtures, action expectations (approve/reject/revise/stale/
                        expire tombstone), D-24 sole-approver/approveStagedBatch
                        fixtures, queue filter/bulk snapshot scenarios, D-20
                        authority matrix, canonical filter/chip node fixtures,
                        comment redaction/intact-feedback fixtures
  playwright/           PWS-01..PWS-16 and planned PWS-17 session fixtures, fresh
                        profile/store specs, canonical selector table (incl. filter
                        target/time/chips and Git pane nodes/actions),
                        fake marker/trace-redaction specs
  store-fakes/          deterministic 409/401/422/503, race, D-17/D-21/D-22
                        bridge-auth/invocation-handle/control-channel scenarios
  ai-tiers.json         tiers x canonical tool minAiTier + per-tool reviewGated expectations (AiTierDenied)
  auth-matrix.json      principals x canonical tools/groups + per-tool reviewGated expectations
  stale-revision-scenarios.json
  redaction-markers.json  fake markers only (no real secrets)
  clock-id/sequences.json
scripts/verify-oracle.mjs
scripts/verify-battery.mjs
scripts/verify-live-electron.mjs
scripts/verify-playwright.mjs
scripts/verify-release-gate.mjs
```

## 2. Consumes

- `shared-contracts` public surface only: `Outcome<T>`, `Refusal`, `CorrelationContext`, canonical refusal/limit/fault/attack-vector/tool/layout loaders, canonical review types/validators (`ChangeOrigin`, `ReviewHighlightRange`, `PendingReviewTarget`, `ReviewStageResult`, `PendingReviewStatus`, `ReviewFilter`, `ReviewBulkSnapshot`, `ReviewComment`, `ReviewAgentFeedback`), the shared-contracts agent-fence public surface (closed `emerald-agent-fence/1` policy snapshot/request-envelope schema types/validators, intersection, canonical `policyDigest`, and pure path/range scope predicates; exact exported type/function names owned by `shared-contracts` and not re-declared here), `LogRecord`/`LogSink`, redaction/log helpers, canonical JSON validators, `ClockPort`, `IdPort`, the declared provider port interfaces (`CodeStorePort`, `CodeGraphPort`, `ProjectFsPort`, `EmbeddingPort`, `AttributionPort`, `TestRunnerPort`, `ToolCatalogPort`, `GitPort`), and the shared-contracts Git public surface (Git profile/request/result/sync candidate/deletion/review item types/validators; exact names owned by shared-contracts and referenced, not re-declared here). No review provider port exists (D-23); staging/approval assertions observe the canonical event bus and canonical review tools/events only (`emerald.review.stageRequest`/`emerald.review.stageReply` and `emerald.review.staged|approved|rejected|revise|comment`), never sibling internals or `editor-ui`/`refactor-cascade` state.
- `mcp-contract` public `ToolCatalogPort` for catalog validation, principal/tool-group matrix scenarios, and black-box fence gate decisions in integration cases. Other fence enforcers (`code-graph` anchor/projection helpers, `editor-ui` read/save/import/review lock, `gnosis-store` bridge policy re-enforcement, `refactor-cascade`, `ai-tooling`, `test-instrumentation`) are consumed only as declared public ports/event-bus seams in integration tests; oracle-harness verifies their behavior and never imports internals or enforces fence semantics itself. No new provider port exists for agent fences.
- `strata/canonical/*.json` as read-only single source for canonical names, limits, faults, tools, and attack vectors/batteries, including `contracts.json.agentFence` (`emerald-agent-fence/1`, refusal `AgentFenceDenied`, limits `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES`, vectors `AV-19`/`AV-20`/`AV-21`, battery `ATK-E2E-13`), and `contracts.json.gitManagement` (`emerald-git`/`git-management`, `GitPort` operations, tools/group `emerald-git`, pane `pane-emerald-git`, `emerald.git.changed`, limits `MAX_GIT_`-prefixed canonical limits, refusals `GitProfileNotFound`/`GitWorktreeDirty`, faults `git.process`/`git.profile`/`git.conflict`/`git.fs`, vectors `AV-22`/`AV-23`/`AV-24`, batteries `ATK-E2E-14`/`ATK-E2E-15`).
- Foundation `provident-electron` host and local Gnosis bridge/service declared in canonical contracts only as black-box process/service endpoints during the live Electron and Playwright legs; the harness launches the installed runtime entry (`runtime/main/main.mjs` or built `dist/main/main.mjs`) without modifying foundation source. `@playwright/test` is a devDependency only, never a runtime dependency.
- Local loopback `gnosis` service endpoint `http://127.0.0.1:3789` (canonical), a parallel real MCP stdio/HTTP client to the same app process, and local temp test roots only. No other network access.

## 3. Public surface (contract types and operations)

```ts
export type HarnessLayer = 'unit' | 'integration' | 'envelope' | 'oracle' | 'docs' | 'live-electron' | 'playwright'
export type HarnessStatus = 'pass' | 'fail' | 'park' | 'missing'
export type ParityClass = 'P0' | 'P1' | 'P2' | 'P3'
// Shared-contracts canonical types are referenced, not re-declared: ChangeOrigin ('llm'|'mcp'|'human'),
// ReviewHighlightRange { startLine, endLine }, PendingReviewTarget, ReviewStageResult, PendingReviewStatus,
// ReviewFilter (origin: ChangeOrigin; optional timeRange.from/to), ReviewBulkSnapshot, ReviewComment, ReviewAgentFeedback.
export type ReviewOrigin = ChangeOrigin
export type ReviewAction = 'approve' | 'revise' | 'reject'
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export type ReviewStatus = PendingReviewStatus
export type ReviewFilterChipNode =
  | 'emerald-review-filter-chip-agent' | 'emerald-review-filter-chip-tool'
  | 'emerald-review-filter-chip-subdir' | 'emerald-review-filter-chip-origin'
  | 'emerald-review-filter-chip-target' | 'emerald-review-filter-chip-status'
  | 'emerald-review-filter-chip-time'
export type CanonicalReviewEvent =
  | 'emerald.review.staged' | 'emerald.review.approved' | 'emerald.review.rejected'
  | 'emerald.review.revise' | 'emerald.review.comment'
  | 'emerald.review.stageRequest' | 'emerald.review.stageReply'
export type CanonicalReviewStageTransportEvent =
  | 'emerald.review.stageRequest' | 'emerald.review.stageReply'
export type PlaywrightSessionId =
  | 'PWS-01' | 'PWS-02' | 'PWS-03' | 'PWS-04' | 'PWS-05' | 'PWS-06' | 'PWS-07' | 'PWS-08'
  | 'PWS-09' | 'PWS-10' | 'PWS-11' | 'PWS-12' | 'PWS-13' | 'PWS-14' | 'PWS-15' | 'PWS-16'
  | 'PWS-17' // planned Git pane session per FR-EMERALD-03; L1 plan row pending coordinator update

// D-18/D-30: context carries only correlation/request ids. Principal/fence/authority/actor/role
// authority never enters HarnessContext; trusted fixture handles/seeds are separate closed inputs
// to explicit fixture/fake operations. Extra keys here or fence/policy/scope keys in ordinary
// business tool arguments -> UnknownField.
export interface HarnessContext {
  correlationId: string          // canonical id regex, <= MAX_CORRELATION_ID_CHARS
  requestId?: string             // canonical id regex when present
}

// D-30 / FR-EMERALD-02 verification-only types. Closed emerald-agent-fence/1 policy snapshot,
// request envelope, intersection, digest, and pure predicates are owned by shared-contracts;
// fixtures hold inert JSON data and reference that public surface, never a local evaluator.
export type FenceReadMode = 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
export type FenceWriteMode = 'whole' | 'section-between-line-anchors' | 'deny'
export type FenceDerivedScopeKind = 'fact' | 'derived-document' | 'test-run'
export interface FenceFixturePrincipal { // trusted fixture seed/handle only; never production authority
  fixturePrincipalId: string     // fixed fixture literal
  principalId: string            // trusted foundation sub/actorId seed (fake marker fixture only)
  kind: 'agent' | 'human'
  transport: 'window' | 'mcp' | 'internal'
  module?: string
  tool?: CanonicalToolName
  roles: readonly ('admin' | 'user' | 'guest')[] // agent roles empty; human window admin control
}
export interface FenceFixtureSeed {
  fixtureId: string              // fixed fixture literal
  clock: FixedClockSpec          // fixed clock only; no wall clock
  ids: IdSequenceSpec
  principals: FenceFixturePrincipal[]
  policySnapshot: unknown        // closed emerald-agent-fence/1 snapshot validated via shared-contracts
  requestEnvelopes: unknown[]    // closed request-scoped narrowing envelopes validated via shared-contracts
  policyIds: readonly string[]   // fixed literal fixture policyId strings
}
export interface FencedProjectionExpectation {
  projectionId: string
  readMode: FenceReadMode
  allowedSpans: Array<{ line: number; columnStart?: number; columnEnd?: number; textSha256: string }>
  excludedMarkerRefs: string[]   // marker reference labels only; never excluded text or values
  forbidFields: readonly ['excludedText', 'graphNames', 'relations', 'wholeFileExportSha256', 'hiddenCounts']
  expectRefusal?: CanonicalRefusalName
}
export interface FenceReviewBindingExpectation {
  stagedFenceDigest: string
  currentFenceDigest: string
  fenceChange: 'unchanged' | 'narrowed' | 'revoked' | 'digest-changed' | 'widened-attempt'
  approvalWithinFence: boolean
  expectedOutcome: 'approved-within-fence' | 'ConflictError'
  zeroMutation: boolean
}
export interface FakeFenceResolver {
  resolve(input: unknown): Outcome<unknown> // closed AgentFenceContext owned by shared-contracts public surface
  decisions(): Array<{ fixturePrincipalId: string; tool: CanonicalToolName; decision: 'allow' | CanonicalRefusalName; effectivePolicyDigest: string }>
  callCounts(): Record<string, number>
  cacheEvidence(): { partitions: Array<{ fenceDigest: string; principalId: string; keys: string[] }>; crossFenceHits: number }
}

export interface AssertionCheck { check: string; passed: boolean; field?: string; expected: string; actual: string }
export interface AssertionResult { passed: boolean; checks: AssertionCheck[] }

export interface GraphCompareResult {
  equal: boolean
  expectedSha256: string
  actualSha256: string
  nodeCount: number
  edgeCount: number
  firstDifference?: { path: string; expected: string; actual: string }
}

export interface ExportCompareResult {
  equal: boolean
  expectedSha256: string
  actualSha256: string
  byteLength: number
  firstDifferenceOffset?: number
}

export interface RefusalExpectation {
  name: CanonicalRefusalName
  subject?: string
  field?: string
  correlationId?: string
  mutationCheck?: { beforeHash: string; afterHash: string }
}

export interface LogExpectation {
  subsystem: string
  event: string
  operation: string
  refusal?: CanonicalRefusalName
  level?: 'debug' | 'info' | 'warn' | 'error'
  correlationId?: string
  requestId?: string
  subject?: string
  field?: string
  forbidKeys?: string[]
  forbidMarkers?: string[]
  single?: boolean
}

export interface ReviewStageTransportExpectation { // D-23 closed/correlated bus envelope over canonical PendingReview fields; no provider port
  requestEvent: 'emerald.review.stageRequest'
  replyEvent: 'emerald.review.stageReply'
  correlationId: string
  request: {
    projectId: string; origin: ChangeOrigin; tool: string
    actingAgent: { principalId: string; transport: string; tool: string; correlationId: string }
    target: PendingReviewTarget[]; candidateChange: unknown
    createdAt: string; expiresAt: string
  }
  reply:
    | { correlationId: string; ok: true; result: ReviewStageResult } // {status:'review-required', reviewId, highlights: ReviewHighlightRange[], targets}
    | { correlationId: string; ok: false; refusal: CanonicalRefusalName; subject?: string; field?: string }
}

export interface ReviewActionExpectation {
  action: 'stage' | ReviewAction
  origin: ChangeOrigin            // shared canonical incl. 'human' explicit-routing control
  tool: string                    // canonical tool name; gated tool for stage
  priorState: 'existing' | 'absent'
  comment?: string                // bounded by MAX_REVIEW_COMMENT_CHARS; empty/absent = silent
  caller: { transport: 'window' | 'mcp' | 'ui'; kind?: 'human' | 'agent'; roles: readonly ('admin' | 'guest' | 'user')[] } // foundation role set subset admin|user|guest; agent roles empty; precedence admin>user>guest; operator is not a signed foundation role
  expect: {
    result: 'review-required' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
    stageResult?: ReviewStageResult // canonical shared outcome {status, reviewId, highlights: ReviewHighlightRange[], targets}
    stageTransport?: ReviewStageTransportExpectation // correlated stageRequest/stageReply; no ReviewStorePort
    authorityBeforeHash: string
    authorityAfterHash: string
    pendingStatus: PendingReviewStatus | 'removed'
    highlights: ReviewHighlightRange[] // canonical shared range shape; [] after approve/reject/revise/stale/expiry
    events: CanonicalReviewEvent[]
    agentPing: boolean
    agentFeedback: 'none' | { comment: string; intact: true; retryRequested: boolean } // shared ReviewAgentFeedback shape
    commentEventRedacted?: boolean
    mutationCalls?: {
      createSourceDocument?: number; createFact?: number; commitBatch?: number; deleteDocument?: number
      approveNewSourceDocument?: number; approveStagedBatch?: number; approvePendingFact?: number
      refactorCommitHandlerRegistered?: number
    }
    approver?: 'editor-ui'      // D-24 sole approver; staged refactor approval goes editor-ui -> gnosis-store.approveStagedBatch
    staleTombstone?: { status: 'stale'; candidateCleared: true; retainedUntil: 'pruning/withdraw'; lateActionRefusal: 'ConflictError' }
    fence?: FenceReviewBindingExpectation // D-30 staged candidate digest bound; narrowing/revocation/digest change -> ConflictError zero mutation; human approval never widens
  }
  expectRefusal?: CanonicalRefusalName
}

export interface ReviewQueueExpectation {
  filter: ReviewFilter           // shared canonical filter: origin ChangeOrigin, timeRange.from/to optional
  listSnapshot: string[]          // all pending reviewIds before filtering (pending filter excludes stale)
  expectedMatchIds: string[]
  expectedMatchCount: number
  expectedFilterChips: ReviewFilterChipNode[] // canonical layout chip node ids
  expectEmptyState?: boolean
  bulk?: {
    action: ReviewBulkAction
    filter: ReviewFilter
    reviewIdSnapshot: string[]
    expectedCount: number
    comment?: string
    orderingKey: 'projectId asc, reviewId asc' // D-24/canonical bulkScope.orderingKey
    projectGroups: Array<{ projectId: string; reviewIds: string[] }> // sorted projectId asc; reviewIds asc within group
    expect: {
      outcome: 'committed' | 'ConflictError' | 'no-action-disabled'
      committedGroups?: string[]
      failedGroup?: string
      listedReviewIds?: string[]
      hiddenReviewIdsUntouched?: string[]
      feedback?: Array<{ reviewId: string; action: ReviewAction; comment: string; intact: true; retryRequested: boolean }>
      commentEventCount?: number
      logRedacted?: boolean
      approvalCommitterPath?: 'editor-ui -> gnosis-store.approveStagedBatch' | 'gnosis-store.approveNewSourceDocument' | 'gnosis-store.approvePendingFact' | 'gnosis-store.commitFile'
      fences?: Array<{ reviewId: string } & FenceReviewBindingExpectation> // bulk revalidates each carried item/group fence binding; drift/revocation -> ConflictError zero mutation
    }
  }
}

// D-31 / FR-EMERALD-03 Git verification-only types. Shared-contracts owns GitPort,
// Git profile/request/result/sync-candidate/deletion/review-item production types and validators;
// oracle-harness fixture/fake/expectation types below are test evidence only.
export interface GitProfileFixture {
  profileId: string; label: string; projectId: string;
  worktreeRootRef: string       // opaque ref only; never an absolute host path
  gitDirRef?: string            // opaque ref for linked worktrees
  allowedPathPrefixes: string[]; allowedExtensions: string[]; exclusions: string[];
  readOnly: boolean; author?: { name: string; email: string }; // fake fixture markers only
  approvedBy: string; approvedAt: string
}
export interface GitWorktreeSnapshot {
  profileId: string; headSha: string; branch: string | null; detached: boolean;
  branches: string[]; indexSha256: string; worktreeSha256: string;
  files: Array<{ path: string; state: 'clean' | 'modified' | 'staged' | 'untracked' | 'deleted'; sha256: string }>;
  commits: Array<{ oid: string; parents: string[]; messageSha256: string; authorName: string; authorEmailSha256: string }>;
}
export interface GitCallCounters {
  calls: Record<string, number>; mutatingCalls: number; writeCalls: number;
  networkCalls: 0; remoteCalls: 0; spawnCount: 0; rejected: number;
}
export interface FakeGitPort extends GitPort {
  snapshot(): GitWorktreeSnapshot; counters(): GitCallCounters;
}
export interface GitArgvRecord {
  executable: 'git'; argv: readonly string[]; shell: false;
  envKeys: readonly string[]; sanitizedEnv: true; cwdRef: string; // no raw env values/host paths
  hooksDisabled: true; filtersDisabled: true; fsmonitorDisabled: true;
  credentialHelpersDisabled: true; protocolAllowlist: 'none'; networkAttempted: false;
}
export interface FakeGitProcessRecorder {
  records(): readonly GitArgvRecord[]; counters(): GitCallCounters;
  scenario(name: string): Outcome<{ stdoutRef: string; stderrRef: string; exitCode: number }>;
}
export interface FakeGitProfileCatalog {
  profiles(): readonly GitProfileFixture[];
  resolve(profileId: string): Outcome<GitProfileFixture>;
  counters(): { calls: number; missing: number; unapproved: number };
}
export interface GitSyncExpectation {
  operation: 'export-preview' | 'export-apply' | 'import-preview' | 'import-apply';
  profileId: string; projectId: string;
  expectedFiles: Array<{
    path: string; changeKind: 'add' | 'modify' | 'delete' | 'unsupported' | 'binary' | 'oversize' | 'parse-failed';
    graphSha256?: string; exportSha256?: string; lineCount?: number;
    reviewKind?: 'git-import-modify' | 'git-import-add' | 'git-import-delete';
  }>;
  expectedReviewItems?: Array<{ kind: 'modify-batch' | 'add' | 'delete'; paths: string[] }>; // homogeneous items only
  authorityBeforeHash: string; authorityAfterHash: string;
  zeroGnosisMutation: boolean; zeroGitMutation?: boolean;
  caller?: { kind: 'human' | 'agent' | 'llm' | 'mcp'; transport: 'window' | 'mcp' | 'ui'; roles: readonly ('admin' | 'user' | 'guest')[] };
  fenceActive?: boolean; expectFenceDefaultDeny?: boolean;
  staleOrConflict?: 'none' | 'ConflictError' | 'GitWorktreeDirty';
  expectRefusal?: CanonicalRefusalName;
}

export interface FixedClockSpec { at: string; tickMs?: number }
export interface IdSequenceSpec { document: string[]; correlation: string[]; request: string[]; preview: string[]; review: string[] }
export interface FaultInjection { fault: CanonicalFaultId; refusal: CanonicalRefusalName; once?: boolean; subject?: string; field?: string }
export type FaultPredicate = (fault: CanonicalFaultId, detail?: { correlationId: string }) => Outcome<never> | null

export function compareCanonicalGraph(actual: unknown, expected: unknown, ctx: HarnessContext): Outcome<GraphCompareResult>
export function compareExportBytes(actual: unknown, expected: unknown, ctx: HarnessContext): Outcome<ExportCompareResult>
export function assertRefusal(candidate: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertStructuredLog(source: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertRedaction(target: unknown, markers: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertFencedProjection(candidate: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertReviewAction(input: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertReviewQueue(input: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertGitSync(before: unknown, after: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>
export function assertGitArgvSafety(records: unknown, expectation: unknown, ctx: HarnessContext): Outcome<AssertionResult>

export function withClock<T>(spec: unknown, fn: (clock: ClockPort) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>
export function withIdSequence<T>(spec: unknown, fn: (ids: IdPort) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>
export function withFault<T>(injection: unknown, fn: (fault: FaultPredicate) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>

export function makeFixtureProject(spec: unknown, ctx: HarnessContext): Promise<Outcome<FixtureProject>>
export function loadFixtureCorpus<T>(kind: unknown, root: unknown, ctx: HarnessContext): Promise<Outcome<FixtureCorpus<T>>>
export function makeFakeCodeStore(seed: unknown, ctx: HarnessContext): Outcome<FakeCodeStore>
export function makeFakeProviders(seed: unknown, ctx: HarnessContext): Outcome<FakeProviders>
export function makeFakeToolCatalog(seed: unknown, ctx: HarnessContext): Outcome<FakeToolCatalog>
export function makeFakeFenceResolver(seed: unknown, ctx: HarnessContext): Outcome<FakeFenceResolver>
export function makeFakeGitPort(seed: unknown, ctx: HarnessContext): Outcome<FakeGitPort>
export function makeFakeGitProfileCatalog(seed: unknown, ctx: HarnessContext): Outcome<FakeGitProfileCatalog>
export function makeFakeGitProcessRecorder(seed: unknown, ctx: HarnessContext): Outcome<FakeGitProcessRecorder>

export interface PlaywrightPreflight {
  usable: boolean; display: string | null; displayMode: 'x11' | 'wayland' | 'xvfb' | null
  xvfbAvailable: boolean; profileFresh: boolean; engineStoreFresh: boolean
  loopbackOnly: boolean; electronAvailable: boolean; bridgeAuthReady: boolean
  park?: ParkRecord
}
export interface PlaywrightSessionReport {
  layer: 'playwright'; sessionId: PlaywrightSessionId; status: HarnessStatus
  preflight: PlaywrightPreflight; parity: ParityRecord[]; checks: AssertionCheck[]
  parks: ParkRecord[]; correlationId: string; displayMode: 'x11' | 'wayland' | 'xvfb' | null
  electronVersion: string; playwrightVersion: string; foundationVersion: string; gnosisVersion: string
  artifactPaths: string[]          // failure-only, post-redaction; temp path components hashed
}
export interface CanonicalSelector { nodeTemplate: string; selector: string; substitutions: Record<string, string> }

export function runBattery(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<BatteryReport>>
export function preflightLiveLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<LiveLegPreflight>>
export function runLiveElectronLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<LiveLegReport>>
export function preflightPlaywrightSession(input: unknown, ctx: HarnessContext): Promise<Outcome<PlaywrightPreflight>>
export function runPlaywrightSession(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<PlaywrightSessionReport>>
export function resolveCanonicalSelector(input: unknown, ctx: HarnessContext): Outcome<CanonicalSelector>
export function recordParity(input: unknown, ctx: HarnessContext): Outcome<ParityRecord>
export function collectReleaseGate(input: unknown, ctx: HarnessContext): Outcome<ReleaseGateReport>
export function preflightRealGitLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<RealGitLegPreflight>>
export function runRealGitLeg(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<RealGitLegReport>>
```

Optional real-git leg types: `RealGitLegPreflight { usable: boolean; gitAvailable: boolean; tempRootFresh: boolean; park?: ParkRecord }` and `RealGitLegReport { layer: 'integration'; status: HarnessStatus; preflight: RealGitLegPreflight; parks: ParkRecord[]; correlationId: string }`; absent host `git` yields `usable:false` with narrow `park: {surface:'real-git-leg', reason:'git-unavailable'}`, never pass, and core unit/integration tests use `FakeGitPort`/`FakeGitProcessRecorder` only.

All public operations return `Outcome<T>` (or `Promise<Outcome<T>>`) and never throw across the boundary. Assertion/comparator mismatches are represented as `ok:true` with `equal:false` or `passed:false`; malformed harness inputs and corpus/integrity violations return `ok:false` with a canonical `Refusal`. Test doubles and report types (`FixtureProject`, `FakeCodeStore`, `FakeProviders`, `FakeToolCatalog`, `BatteryReport`, `LiveLegPreflight`, `LiveLegReport`, `PlaywrightPreflight`, `PlaywrightSessionReport`, `CanonicalSelector`, `ReviewActionExpectation`, `ReviewQueueExpectation`, `ParityRecord`, `ReleaseGateReport`) are defined in `L3/design.md` and remain test evidence only. Review assertions are evidence about the owner's review behavior/fixtures, not a second review authority; Playwright sessions are evidence about the assembled Electron app, not production code.

## 4. Fixtures and fake test data

- `tests/fixtures/emerald/**` is test data, not production authority. The manifest declares a harness-local fixture schema and SHA-256 per file; unsupported schema or digest drift is refused (`SchemaMismatch`), never silently accepted.
- Fixture project `minimal-ts`: two TypeScript/JavaScript source files and one test file with fixed IDs, fixed clock `2026-01-01T00:00:00.000Z`, fixed ID sequences, golden canonical graphs, and golden exports. Per D-04 the fixture is partitioned as one project-manifest document, one Gnosis document per source file containing `emerald-code-graph/1`, and auxiliary derived-document fixtures; file `DocumentId`s are fixed opaque values minted by Gnosis and stored in the manifest (never path-derived). Each source-file document has one built-in `Content` file-root node; node IDs remain stable local identities (`f:root`, `b:<local-id>`, `l:<local-id>`, `d:<local-id>`, `i:<local-id>`, `sym:<local-id>`) with positions in structured node values. Custom ontology node types `Block`, `Line`, `Declaration`, `Invocation` (capital-first alphanumeric, no underscores/hyphens) are declared via `POST /ontology/types` -> properties -> constraints -> instances and are annotations only, never written into graph `Node.kind`/`Edge.kind`; lowercase or reserved-name attempts are expected `ValidationError` with zero declaration. Unresolved/external invocations retain `resolution:'unresolved'|'external'` with `target:null` and no fake Link edge; project reference validation returns `UnresolvedReference`.
- Export fixtures feed the interim `code-graph.compileExport` output (`text`, `sha256`, `lineCount`, `revision`) and the future Gnosis compile response fixture (`{documentId, revision, schema, text, sha256, lineCount}`) through the same exact byte/SHA-256 oracle; export-route descriptors cover repeat-call byte determinism, no revision bump/change row/journal write, `Unauthenticated` on missing/wrong Bearer, `SchemaMismatch` for unsupported schema, `ValidationError` for an invalid graph, and `ConflictError` for a stale supplied `baseRevision`, all with zero mutation. The Emerald compiler remains the oracle/verifier when the engine route lands (`CodeExportPort` selects the Gnosis route when available); no export authority is duplicated.
- AI tier fixtures (`ai-tiers.json`) cross `none`/`non-generative`/`non-code`/`full` with canonical `toolCatalog.minAiTier` metadata: `none` denies `emerald.search.semantic`/`emerald.attribution.query` with `AiTierDenied` and makes no provider call; `non-generative` allows embedding/decision search and attribution query but denies generative/fact/proposal tools; `non-code` allows fact compilation and attribution proposals; `full` adds LLM comment/code edit proposals only for explicit normal editor/refactor tools with preview/conflict/gates. Tier is operator-configured only, never supplied by tool args, and no tier permits background automatic writes. Fixtures also mirror canonical per-tool `reviewGated` metadata from `contracts.json` `toolCatalog`: `true` exactly for `emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, `emerald.attribution.propose`, `emerald.fact.compile`; `false` for read/preview/test tools and for `emerald.review.approve|revise|reject|bulk`; conflicting/missing per-tool flag is a fixture failure (`SchemaMismatch`).
- Test-run fixtures (D-10 Option A): sufficient debug-settings profile fixtures (precise coverage + sampling + reporter hook), synthetic raw run/trace fixtures, golden `emerald-test-run/1` derived document fixtures (sorted tests/lines, integer microseconds, half-up averages, `debugSettingsKey`), runner failure/timeout/crash/unavailable fixtures, and trace-tamper descriptors expecting `CoverageDataInvalid` with no stored test-run. Source-transform/rewrite descriptors expect `UnsupportedEdit`/`OperationUnsupported`; fixtures assume the distinct `emerald-tests` module materializes a Gnosis-derived snapshot and never rewrites source; language-specific test instrumentation adapters register through the same `TestRunnerPort`/trace contract without changing `emerald-tests`.
- Language adapter fixtures (D-12): TS/JS default golden parse/graph fixtures, unsupported-language descriptors (for example `.py`/`.rb`) expecting `UnsupportedLanguage` with no fallback parser, and an alternate-adapter descriptor registering through the declared `ParserPort`/registry with no per-language branch in `code-graph` core.
- Bridge auth fixtures (D-17 / D-21 / D-22 / revised FR-FOUNDATION-01, including P3-X-09 negatives): missing, wrong, or expired per-activation host capability, wrong signature/`alg`, wrong `aud` (not `emerald-gnosis`), wrong `scope`/`module`/`service` binding, invalid time predicates (canonical `capabilityValidation.timePredicates`: `exp <= now` strict with no grace, `iat > now + 30000`, `exp - iat <= 0` or `> 300000`; old `iat` remains valid until `exp`), `jti` replay within `exp`, revoked principal/session/module id or revoked `jti`, retired/unknown `kid` after host key rotation, and direct unauthenticated local loopback calls expect fail-closed `Unauthenticated` with zero engine call, zero mutation, and no unauthenticated retry; boundary-valid (e.g. `exp-iat==300000`, `iat==now+30000`) capability and newly rotated `kid` capability succeed with host-derived identity. **D-21 trusted invocation-context fixtures:** module handlers receive an opaque `InvocationHandle` bound per tool/action call from authenticated transport/session/principal/roles/kind/correlation; modules pass that handle on service requests; the host mints a per-call signed capability whose claims (`sub`, `module`, `roles`, `kind`, `transport`, `sessionId`, `iat`, `exp`, `jti`, `kid`, `aud`, `scope`) come from the handle; the bridge derives `Authorship` only via canonical `mapAuthorship` from signed principal attributes (never a precomputed signed authorship) and enforces guest/roles rules; missing/forged/bound-to-other-context handles and claim/handle mismatches fail closed (`NotAuthorized`/`Unauthenticated`) with zero service/engine call. **D-22 control-channel fixtures:** authenticated host→bridge control-channel messages distribute public keys by `kid`, rotate keys with a documented overlap window, retire old keys, and revoke principal/session/module/`jti`; deactivation/logout triggers immediate revocation on the next call (`Unauthenticated`, zero engine call/mutation, no retry); unauthenticated or malformed control messages are refused `Unauthenticated` with zero key/revocation state change; control-channel key/revocation material is fake-marker only and never logged. Body `caller`/`actor`/`authorship`/`principal`/`authority`/`role`/`correlationId`/`requestId` overrides expect `UnknownField`; an authenticated host-capability fixture (foundation-injected headers bound to `(module, service, principal/session)`) derives identity from host context; the bridge keeps a bounded `jti` accept/reject cache through `exp` and rejects rotated-out/revoked capabilities immediately; capability/principal headers and signing keys never appear in tool args, logs, status, render, or store records; connect/adopt mode is forbidden. Fixtures contain fake capability markers only.
- Context fixtures (D-18 / D-21): closed business tool-argument fixtures never accept `correlationId`, `requestId`, `actor`, `principal`, `roles`, `authority`, `groups`, `origin`, `actingAgent`, `action`, or `caller`; carrying one returns `UnknownField`. `HarnessContext` carries only `correlationId` and optional `requestId`; `actor`/origin/principal come only from the trusted `mcp-contract`/foundation boundary, and per-call `InvocationHandle` opaque tokens are never serialized into `HarnessContext`, business args, logs, or reports.
- Review Required fixtures (D-19/D-20/D-23/D-24; `tests/fixtures/emerald/review-required/**`): pending `PendingReview` records for `llm`/`mcp` origins (plus a `human` explicit-routing control that stays a normal draft unless operator-routed) across gated tools (`emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, `emerald.attribution.propose`, `emerald.fact.compile`, plus `emerald.git.import_apply` under D-31 always-staged Git import with explicit human-origin staging allowance and human self-approval allowance while agent/LLM/MCP self-approval stays denied), fixed `rev-<hex>` IDs matching canonical `ids.review` minted through the `review` ID sequence kind, `projectId`, actingAgent `{principalId, transport, tool, correlationId}` bound from trusted context, `priorState:'existing'|'absent'`, targets with `documentId`/optional `path`/`baseRevision`/`graphHash`/`candidateGraphHash`/`highlightRanges: ReviewHighlightRange[]`/`priorState`, candidate changes, fixed `createdAt`/required `expiresAt` within `MAX_PENDING_REVIEW_AGE_MS`, and statuses `pending`/`stale`. Shared canonical shapes are used directly: `ReviewHighlightRange {startLine,endLine}`, `PendingReviewTarget`, `ReviewStageResult {status:'review-required', reviewId, highlights: ReviewHighlightRange[], targets}`, `PendingReviewStatus`, `ReviewFilter` (`origin: ChangeOrigin` incl. `human`, optional `timeRange.from/to`), `ReviewComment`, and `ReviewAgentFeedback`. Action fixtures cover: staging crosses modules only over the foundation event bus using correlated `emerald.review.stageRequest` → `emerald.review.stageReply` (closed/bounded payload, correlation propagated; no `ReviewStorePort` and no sibling import/call; staging modules never mutate authority), emits `emerald.review.staged` metadata only, and returns the shared `ReviewStageResult` with zero Gnosis authority mutation/zero `createSourceDocument`/`createFact`/`commitFile`/`commitBatch`/approval calls before approval; gated refactor staging consumes the preview token at staging and RC registers no committer. Queue full at `MAX_PENDING_REVIEWS` (after pruning stale/expired tombstones) refuses `OversizeInput` naming the limit key with zero authority mutation. Approve without comment commits atomically/conflict-checked through the D-24 sole approver path (`editor-ui` review action handler; staged refactor candidate batches invoke `gnosis-store.approveStagedBatch` exactly once and never a refactor committer or `commitBatch` from `refactor-cascade`), drops highlighting, and produces no agent alert/comment event; Approve with comment commits, logs `emerald.review.comment` (redacted copy) once, and delivers bounded intact comment feedback to the acting agent; Reject existing reverts/discards pending with silent no-comment behavior and zero authority change; Reject/Revise absent prior state deletes nothing in authority (zero delete/create calls; pending removed and absent stays absent); Revise always pings the acting agent to retry with/without comment; stale/conflict Approve (baseRevision/graphHash mismatch or `approveStagedBatch` conflict) refuses `ConflictError` with zero authority mutation, marks pending `stale`, clears `candidateChange`, and retains a bounded metadata tombstone listed for re-review/re-plan; `review.expire` fault/expiry performs `pending -> stale` with candidate cleared and metadata tombstone retained until pruning/withdraw, excluded from the default pending filter but listed under stale, and late action on the stale/expired tombstone refuses `ConflictError` (withdrawn/unknown item `InvalidState`), zero authority mutation. Direct non-review `emerald.refactor.apply` keeps its owning `CascadePlanStale` mapping, distinct from review-approval `ConflictError`. Origin/provenance fixtures bind `origin` from trusted `ToolInvocation`/`ToolGate`/`ToolContext` only and reject args carrying `origin`/`actingAgent`/`authority`/`action` as `UnknownField`. D-20 authority fixtures cover review actions (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) as group `emerald-review`, `allowedTransports:['window']`, `allowedRoles:['admin']`, `mcpExposed:false`, `selfApprovalDenied:true`: window admin (Emerald Operator authority) allowed; window guest/user, MCP/LLM/agent callers, and acting-agent self-approval refused `NotAuthorized` or `SessionRequired` with zero mutation and no event/feedback. Queue fixtures cover composable AND filters over canonical `ReviewFilter` dimensions (agent, tool, subdirectory/path prefix, origin `ChangeOrigin` incl. human, target document, status pending/stale, time range with optional from/to, metadata search allow-list only — never source text), canonical layout filter/chip nodes (`emerald-review-filter-agent`, `emerald-review-filter-tool`, `emerald-review-filter-subdir`, `emerald-review-filter-origin`, `emerald-review-filter-target`, `emerald-review-filter-status`, `emerald-review-filter-time`, `emerald-review-filter-search`, `emerald-review-filter-count`, `emerald-review-filter-chips`, and `emerald-review-filter-chip-agent|tool|subdir|origin|target|status|time`), exact match count, named `emerald-review-empty` state, and bulk dispatch carrying `{filter, reviewIdSnapshot, expectedCount}`: applies only to the active filtered snapshot, excludes hidden items, revalidates whole snapshot first (new matching item or pending->stale status change -> `ConflictError`, zero mutation, refresh list), zero matches disables bulk buttons and sends no action, Approve All processes project groups in canonical ordering `projectId asc, reviewId asc` with per-group atomic batches (a group conflict leaves that group unchanged/listed and stops further groups; already-committed groups reported), and per-item/comment/feedback rules match single actions.
- Agent-fence fixtures (D-30 / `FR-EMERALD-02`; `tests/fixtures/emerald/agent-fence/**`, inert JSON data only, SHA-256 entries added to `manifest.json`): fixed clock `2026-01-01T00:00:00.000Z` and fixed ID sequences (no wall clock); closed operator policy snapshot `{schema:'emerald-agent-fence/1', requireFenceForAgents, policies[], policyDigest, approvedBy, approvedAt}` with fixed literal policy IDs `fence-policy-blanket-tests-v1` (blanket; writes only under `/tests`), `fence-policy-principal-unitwriter-v1` (per-principal agent keyed by trusted foundation principal seed with optional module/transport selectors), and golden strict-mode variants (absent policy unfenced control vs `requireFenceForAgents:true` fail-closed when no matching rule); policyDigest computed only via shared-contracts canonical digest over policies sorted by scopeKind then policyId excluding approvedBy/approvedAt, fixed in fixtures; request-scoped narrowing envelopes containing only closed file/derived constraints (may narrow, never widen; no principal/authority grants); trusted fixture principal/handle seeds (two disjoint agent principals, one human window-admin control; agent roles empty) passed only as explicit fixture/fake seeds, never in `HarnessContext`; fixed malformed/unknown-schema/digest-mismatch/oversize (`MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`) descriptors; golden allowed-only projection fixtures for `whole`/`line-ranges`/`declaration-signature`/`deny` (one-line declaration prefix when derivable; ambiguous/unsupported declaration refuses) with excluded-text/graph-name/relation/whole-file-export-hash/hidden-count forbidden fields; stable line-node anchor section fixtures (open interval strictly between anchor X/Y, anchors immutable, insertion inside section preserves anchor line-node IDs across `previousGraph` reconciliation; golden base/candidate graphs and export bytes under `golden/graphs/`/`golden/exports/`; missing/ambiguous/deleted/reordered/tampered-anchor and stale-base descriptors; new-file requires whole-file grant); canonical alternate-tool allow/deny matrix (default-deny export/read_graph/symbol.find/search/attribution/fact/refactor/test unless scoped by matching grant; no post-ranking filtering leak); two-agent cache isolation evidence (provider/embedding cache partitioned by effective fence digest or disabled; zero cross-fence hits; no out-of-fence source/evidence/fact text to provider/cache); review staging/approval fence-binding fixtures (immutable staged fence snapshot/digest; narrowing/revocation/digest-change/widening attempt -> `ConflictError` stale zero mutation; human approval cannot widen; D-20 human review actions unfenced; bulk per-item/group fence revalidation); UI/MCP/alternate-tool parity fence matrix (P1 gate decision/effective policy digest, P2 refusal/correlation, P3 allowed projection/write result digest/revision); log/error no-leak sweep descriptors (fake markers only across logs/errors/events/exports/caches/review bus payloads/parity/gate/projections). Policy IDs are fixed fixture literals because no canonical policyId ID kind is ruled; descriptors are data only and never evaluated.
- Git management fixtures (D-31 / `FR-EMERALD-03`; `tests/fixtures/emerald/git/**`, inert JSON/fixture data only, SHA-256 entries added to `manifest.json`): fixed clock `2026-01-01T00:00:00.000Z`, fixed ID sequences, and fixture preview tokens using the existing `preview` ID kind (no invented IdPort kind); `git/profiles.json` operator Git profile catalog fixtures (fixed opaque `profileId`/`worktreeRootRef`/`gitDirRef` values, `projectId`, allowed project-relative path prefixes/extensions/exclusions, `readOnly`, optional fake author name/email, approval metadata; no remote/credential fields; over-`MAX_GIT_PROFILES`/missing/unknown/unapproved/malformed descriptors expect `GitProfileNotFound`/`SchemaMismatch`/`OversizeInput`/`UnknownField` under `git.profile`); `git/status-diff-log.json`, `git/branches-commit-checkout.json` (fake worktree/index/head/branch snapshots, deterministic status/diff/log/branches outputs, bounded `MAX_GIT_DIFF_FILES`/`MAX_GIT_DIFF_LINES`/`MAX_GIT_LOG_ENTRIES`/`MAX_GIT_BRANCHES`/`MAX_GIT_COMMIT_MESSAGE_CHARS`/`MAX_GIT_PATHS_PER_OP` descriptors, dirty/untracked checkout -> `GitWorktreeDirty`, `git.process` timeout/nonzero/malformed-output faults); `git/sync-export.json` and `git/sync-import.json` golden Gnosis→worktree compiled export/graph/target fixtures and worktree→Gnosis add/modify/delete/unsupported/binary/oversize/parse-failed candidate graph/export/hash fixtures with `previousGraph` stable IDs, homogeneous review-item expectations (one modify batch via extended `approveStagedBatch`, per-file add via `approveNewSourceDocument`, per-file delete via new `approveStagedDeletion` invoked only by `editor-ui`), `MAX_GIT_FILES`/`MAX_GIT_SYNC_FILES`/`MAX_GIT_PREVIEW_AGE_MS`/`MAX_ACTIVE_GIT_PREVIEWS` and `git.conflict` drift descriptors; `git/deletion.json` reviewed deletion approval/stale/conflict/lost-reply/zero-mutation fixtures; `git/argv-recorder.json` fake argv/env/config/path-jail/hook-filter-fsmonitor-attributes-credential-remote-submodule admission negatives with fake markers only (no raw host paths, credentials, remote URLs, or real secrets); `git/log-sweep.json`/redaction markers for host paths/root refs, tokens, credentials, remotes, hook stderr, diff/source/commit body, argv/env, stacks (reference labels only); `git/playwright-pws-17.json` planned PWS-17 Git pane data using canonical `layout.json` nodes/actions (`pane-emerald-git`, `emerald-git-panel`, `emerald-git-*`, `git-*` actions) with the FR-FOUNDATION-03 narrow park rule when the live seam is unavailable. Profiles use opaque refs only; fake worktree roots exist only in caller-supplied temp test roots; no production imports, no host-git spawn in core fixtures, no network/remote/credentials/hooks, and no writes outside fixture/temp roots.
- Playwright session fixtures (`tests/fixtures/emerald/playwright/**`): fresh temp profile/engine-store specs, window admin session fixture, operator/guest/agent MCP client token fixtures (fake markers only), PWS-01..PWS-16 session data, canonical selector table resolved from `strata/canonical/layout.json` (`emerald-shell-root`, `emerald-editor-lines`, `emerald-editor-line-<line>`, `emerald-editor-token-<line>-<span>`, `emerald-review-list`, `emerald-review-row-<reviewId>`, `emerald-review-origin-<reviewId>`, `emerald-review-target-<reviewId>`, `emerald-review-highlight-<line>`, `emerald-review-comment-<reviewId>`, `emerald-review-approve-<reviewId>`, `emerald-review-reject-<reviewId>`, `emerald-review-revise-<reviewId>`, `emerald-review-filter-agent`, `emerald-review-filter-tool`, `emerald-review-filter-subdir`, `emerald-review-filter-origin`, `emerald-review-filter-target`, `emerald-review-filter-status`, `emerald-review-filter-time`, `emerald-review-filter-search`, `emerald-review-filter-count`, `emerald-review-filter-chips`, `emerald-review-filter-chip-agent`, `emerald-review-filter-chip-tool`, `emerald-review-filter-chip-subdir`, `emerald-review-filter-chip-origin`, `emerald-review-filter-chip-target`, `emerald-review-filter-chip-status`, `emerald-review-filter-chip-time`, `emerald-review-bulk-comment`, `emerald-review-bulk-approve`, `emerald-review-bulk-reject`, `emerald-review-bulk-revise`, `emerald-review-empty`, `emerald-save-receipt`, `emerald-test-row-<testId>`, etc.), fake DOM/log/trace redaction markers, and failure-artifact specs. Fixtures never embed real secrets and never reuse a profile outside PWS-13's explicit relaunch/recovery of its own temp profile. PWS-16 agent-fence session fixtures require the FR-FOUNDATION-03 foundation test-only battery seam to drive real host capability lifecycle/authored module UI events; while that seam is unavailable, seam-dependent live/Playwright PWS-16 evidence is a narrow park (`status:'park'`, reason `foundation-battery-seam-unavailable`) with integration-review classification `partial` under FR-FOUNDATION-03, never pass and never app-green; fixture/fake-seam evidence remains required and cannot substitute for the live seam.
- Corpus descriptors name the expected canonical refusal and target owner; expected-invalid payloads are loaded as untrusted data and never evaluated, executed, or treated as instructions.
- Fake tokens/cookies/passwords/request bodies/host-path/stack markers are non-secret fake marker strings only and are never expected in rendered output, logs, exports, parity records, or gate reports. Bridge-auth capability fixtures are non-secret fake markers only and are never logged. Review comment fixtures may place a fake marker in a comment to prove the log/event copy is redacted while the separate bounded agent-feedback path returns the comment intact; only the agent-feedback assertion may expect the fake marker, and the feedback is never rendered/exported/persisted in logs.
- Fake providers/store implement declared public ports only and operate in memory or under caller-supplied temp test roots; they perform no network calls and hold no real credentials. Fake tool catalog/provider seeds carry the operator-selected AI tier and the canonical per-tool `reviewGated` flag from `toolCatalog`, refuse `AiTierDenied` before any handler/provider call, and reject metadata conflicts (`SchemaMismatch`); fake bridge scenarios are fail-closed `Unauthenticated` unless the authenticated host-capability fixture is enabled, include D-21 `InvocationHandle`/signed-claim and D-22 control-channel/kid-rotation/revocation fixtures, and contain fake markers only.

## 5. Invariants

- **INV-OH-1 (layer law):** unit, integration, envelope, oracle, docs, live Electron, and Playwright session results are reported separately. `HarnessLayer` has exactly one identifier per layer: `docs`, `live-electron` (process/preflight/black-box live Electron leg), and `playwright` (Playwright session suite PWS-01..PWS-16 driving real renderer DOM events + parallel MCP client). `playwright` is the single canonical identifier for the Playwright session layer: no `liveElectron` alias, no `playwright-session` duplicate layer, and each report carries exactly one `layer` value. Envelope-green is never app-green. `appGreen` requires passing `live-electron` and `playwright` evidence with a usable DISPLAY, fresh profile/store, and authenticated loopback bridge capability; unavailable prerequisites produce a narrow park with an explicit surface and reason, never a pass.
- **INV-OH-2 (export oracle):** compiled exports are compared as exact UTF-8 bytes and SHA-256; line endings, trailing newline, BOM, and whitespace are never normalized away; any byte drift is a failure.
- **INV-OH-3 (graph oracle):** canonical graphs are compared for exact node/edge/order equality after canonical JSON serialization; no heuristic normalization; first difference is reported deterministically.
- **INV-OH-4 (no wildcard expectations):** refusal assertions require exact canonical refusal names and structured log fields; noncanonical names, unknown expectation keys, and wildcard-style expectations are refused.
- **INV-OH-5 (no production authority):** the harness never imports sibling internals or production module code, never writes production source or canonical/L1 design files, never generates source semantics, and writes only to caller-supplied temp test output roots or in-memory fakes. Production modules never import the harness.
- **INV-OH-6 (fixture integrity and safety):** fixture paths stay inside the fixture root; sizes/depths obey canonical limits; fixture payloads are data only; no real secrets are embedded; fake markers never appear in expected logs/render/export or assertion output.
- **INV-OH-7 (determinism and containment):** clock/id/fault scopes are explicit, nested, and restored LIFO; fake store optimistic concurrency and batch atomicity hold with zero mutation on refusal; all failures are `Outcome` values or assertion results, never uncaught throws or unhandled rejections.
- **INV-OH-8 (gate honesty):** `collectReleaseGate` requires explicit evidence for unit, integration, envelope, oracle, docs, live-electron, and playwright layers; missing, parked, or failing evidence makes `releaseReady` false and never app-green; stale pending decision markers make docs evidence fail. A parked `playwright` session never yields app-green, and a green `playwright` run never substitutes for `live-electron` (or vice versa).
- **INV-OH-9 (canonical names only):** harness refusals, faults, tools, limits, vectors, and batteries come from `strata/canonical/*.json`; harness refusals log through the shared-contracts log schema under subsystem `oracle-harness`.
- **INV-OH-10 (live leg isolation):** the live Electron leg requires a usable DISPLAY, a fresh empty temp profile, a fresh temp engine store, the installed foundation host, an authenticated host-capability bridge context (else narrow park `bridge-auth-unavailable`), and only the declared loopback service; it never writes a host profile or workspace file and never logs tokens or raw host paths.
- **INV-OH-11 (D-04/D-12 fixture fidelity):** fixture graphs and ontology fixtures assert per-file Gnosis document partitioning (one project manifest, one `source-file` document per file, auxiliary derived documents), built-in `Content` base node kinds with custom ontology types only as annotations, stable local node IDs with positions in values, unresolved/external invocation `target:null` with no fake Link edge, and TS/JS default plus adapter-registry fixtures (`UnsupportedLanguage` for unregistered language; no per-language branch in `code-graph` core).
- **INV-OH-12 (D-07 export oracle):** `compareExportBytes` is the single export oracle for both interim `CodeGraphPort.compileExport` output and the future Gnosis compile export response; comparison is exact UTF-8 bytes, SHA-256, and line count with no normalization, and engine-route fixtures assert zero revision/change-row mutation and no second authority.
- **INV-OH-13 (D-09 AI tiers):** fixture/assertion tier checks use only canonical `aiTiers` order and `toolCatalog.minAiTier`; lower tiers return `AiTierDenied` before provider/handler call, tier is operator-configured only, and `full` code/comment proposals apply only through explicit normal editor/refactor tools and gates.
- **INV-OH-14 (D-10 Option A fixtures):** test-run fixtures target the distinct `emerald-tests` module and `TestRunnerPort`/trace contract, keep source graphs/workspace immutable, refuse source-transform/rewrite requests with `UnsupportedEdit`/`OperationUnsupported`, and store only a validated derived `test-run` document.
- **INV-OH-15 (D-17/D-18/D-21/D-22 boundaries):** bridge-auth fixtures fail closed `Unauthenticated` with zero engine call/mutation and refuse body `caller`/`actor`/`authorship`/principal/authority overrides as `UnknownField`; wrong `aud`/`scope`/`module`/`service`, invalid time predicates (canonical `capabilityValidation.timePredicates`: `exp <= now` strict, `iat > now + 30000`, `exp - iat <= 0` or `> 300000`; old `iat` valid until `exp`), oversized token, `jti` replay, revoked ids, and retired/unknown `kid` after key rotation are also `Unauthenticated` with zero engine call. D-21 fixtures require the per-call `InvocationHandle` and signed principal claims bound from authenticated context; the bridge derives `Authorship` only via canonical `mapAuthorship` (never signed precomputed authorship), and missing/forged/mismatched handles fail closed. D-22 fixtures require authenticated host→bridge control-channel key distribution/rotation overlap/retirement and immediate principal/session/module/jti revocation (deactivation/logout next call denied, zero state change on unauthenticated control messages). Transport context (`correlationId`, `requestId`, `actor`, `principal`, `roles`, `authority`, `origin`, `actingAgent`, `action`) is never accepted inside closed business tool arguments (`UnknownField`).
- **INV-OH-16 (D-19/D-23/D-24 Review Required fixtures/assertions):** staging is non-authoritative (zero Gnosis mutation/create call before Approve) and crosses modules only via correlated event-bus `emerald.review.stageRequest` → `emerald.review.stageReply` (no `ReviewStorePort`/sibling call), emitting `emerald.review.staged` metadata only and returning shared `ReviewStageResult`; queue full at `MAX_PENDING_REVIEWS` refuses `OversizeInput`. `editor-ui` review action handler is the sole approver; staged refactor candidates approve through `gnosis-store.approveStagedBatch` (RC registers no committer and never commits approved reviews); direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`, review-approval stale/conflict returns `ConflictError`. Approve commits conflict-checked and drops highlighting, silent without comment; Reject reverts/discards pending with silent no-comment behavior and, for absent prior state, zero authority deletion/create; Revise always pings the acting agent; any non-empty bounded comment is logged once as redacted `emerald.review.comment` and returned intact within bound on the separate agent-feedback path; stale Approve refuses `ConflictError` with zero authority mutation, clears `candidateChange`, and keeps a `stale` metadata tombstone listed; expiry via `review.expire` performs `pending -> stale` tombstone (pending filter excludes stale; late action `ConflictError`; withdrawn/unknown `InvalidState`) with zero authority mutation; queue filters combine AND over canonical `ReviewFilter` metadata only (origin `ChangeOrigin` incl. human; optional timeRange from/to), show canonical filter/chip nodes, exact count and named empty state, and bulk actions act only on the active filtered snapshot with whole-snapshot revalidation, `ConflictError` zero-mutation on drift/new/stale items, and canonical group ordering `projectId asc, reviewId asc`; zero matches disables buttons with no action sent.
- **INV-OH-17 (D-20 review-action authority):** `emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, and `emerald.review.bulk` are group `emerald-review`, window admin (Emerald Operator authority) only (`allowedTransports:['window']`, `mcpExposed:false`, `selfApprovalDenied:true`, `reviewGated:false`); MCP/LLM/agent callers and self-approval are refused `NotAuthorized`/`SessionRequired` with zero mutation; origin/provenance (`ChangeOrigin` incl. human explicit routing) comes from trusted `ToolInvocation`/`ToolGate`/`ToolContext`, never args (`origin`/`actingAgent`/`authority`/`action` args -> `UnknownField`); canonical per-tool `reviewGated` metadata matches `toolCatalog` (true for the six `reviewPolicy.gatedTools` including `emerald.git.import_apply`, false otherwise); D-31 explicit human-origin staging/self-approval allowance applies only to `emerald.git.import_apply` (human window admin) while agent/LLM/MCP self-approval remains denied.
- **INV-OH-18 (Playwright session law):** Playwright sessions launch the installed `provident-electron` runtime with a fresh temp profile (`--provident-user-data=<temp>`) and fresh temp Gnosis engine store, wait canonical readiness nodes, use canonical selectors from `layout.json` including review filters/chips (`emerald-review-filter-agent`, `emerald-review-filter-tool`, `emerald-review-filter-subdir`, `emerald-review-filter-origin`, `emerald-review-filter-target`, `emerald-review-filter-status`, `emerald-review-filter-time`, `emerald-review-filter-search`, `emerald-review-filter-count`, `emerald-review-filter-chips`, and `emerald-review-filter-chip-agent|tool|subdir|origin|target|status|time`), drive real DOM click/type/keyboard/focus plus a parallel real MCP client, and record PWS-01..PWS-16 parity/refusal/log evidence. PWS-16 agent-fence live/Playwright evidence requires the FR-FOUNDATION-03 foundation test-only battery seam; when unavailable, seam-dependent live/Playwright PWS-16 rows record a narrow park (`status:'park'`, reason `foundation-battery-seam-unavailable`) and integration-review `partial`, never pass/app-green. No `provident.dispatch` substitute for a required real-click assertion; non-fresh profile/store or non-loopback service is refused/parked; trace/screenshot/video artifacts are failure-only, post-redaction, and fake-marker only; missing DISPLAY with xvfb unavailable records narrow `park: display-unavailable` and never app-green; no orphan processes or host profile/workspace writes.
- **INV-OH-19 (D-30 agent-fence verification law):** oracle-harness verifies agent-fence behavior through fixtures, assertions, fakes, and black-box owner seams only; it never enforces production fence semantics or reimplements shared-contracts/code-graph/mcp-contract/editor-ui/gnosis-store/refactor-cascade/ai-tooling/test-instrumentation logic. `HarnessContext` contains only `correlationId`/optional `requestId`; principal/fence/authority is supplied only by trusted fixture handles/seeds to explicit fixture/fake operations, never business args (`fence`/`policy`/`scope` keys in ordinary business args -> `UnknownField`). Fixture policy snapshots/request envelopes are closed `emerald-agent-fence/1` data validated/digested/intersected only through shared-contracts public surface; malformed/unknown-schema/digest-mismatch policy or strict-mode missing matching rule fails closed (`SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`), limits use `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`, policy IDs are fixed fixture literals (no canonical policyId kind invented), and clock/IDs/digests are fixed with no wall clock. Effective fence is intersection of applicable blanket + per-principal + request-scoped envelope (request only narrows); fenced reads return allowed-only projections with no excluded text/graph names/relations/whole-file export hash/hidden counts or post-ranking filter leaks; sections are the open interval strictly between immutable stable line-node anchors with insertion-preserving IDs and no numeric fallback, tamper/missing/ambiguous/deleted/reordered/stale anchors fail closed with zero mutation, and new files require whole-file write grant; alternate tools default-deny unless scoped with zero handler/provider/store calls on pre-handler denial; provider/embedding caches are partitioned or disabled across fences with zero cross-fence hits; review staging binds immutable fence snapshot/digest and approval revalidation narrowing/revocation/digest-change/widening refuses `ConflictError` stale with zero mutation while D-20 human review actions remain unfenced and approval never widens; bulk revalidates carried item/group fence bindings; parity compares fence decisions at P1 (gate decision/effective policy digest), P2 (refusal name/correlation), and P3 (allowed projection/write result digest/revision) with no secret/excluded content in traces; logs/errors/events/exports/caches/review bus payloads/parity/gate never leak excluded source, raw paths, policy bodies, tokens/capabilities, or stacks; `AgentFenceDenied` emits one structured redacted record; FR-FOUNDATION-03 seam absence is a narrow park/partial, never app-green. No wildcard expectations; no accepted exception.
- **INV-OH-20 (D-31 Git verification law):** oracle-harness verifies `git-management`/`emerald-git` behavior through inert fixtures, `FakeGitPort`/`FakeGitProfileCatalog`/`FakeGitProcessRecorder` test doubles, assertions, and black-box declared ports/event-bus seams only; it never spawns host `git` for core unit/integration tests, never imports `git-management` internals, and never writes Gnosis/worktree outside caller-supplied temp roots. Git operates only on operator-approved profiles by opaque `profileId`; absolute host roots never appear in args/logs/events/render/reports; remote/network/credential/hook/filter/fsmonitor/submodule operations stay absent/refused (`OperationUnsupported` for missing/unsupported ops); path/argv injection, `.git`/symlink escape, and unsafe config admission fail closed with zero mutation (`PathInvalid`/`PathOutsideProject`/`UnknownField`/`InvalidArgument`/`SchemaMismatch`/`GitWorktreeDirty` as applicable). Export apply writes worktree only after revalidation and never writes Gnosis; import preview/apply parses via `CodeGraphPort` with committed `previousGraph` and stages homogeneous add/modify/delete review items over correlated D-23 event bus; always-staged `emerald.git.import_apply` allows human-origin staging/self-approval only for human window admin (agent/LLM/MCP self-approval denied), and zero Gnosis mutation occurs before approval; conflict/stale/deletion approval drift refuses `ConflictError` with zero authority change and reviewed deletion is invoked solely by `editor-ui`. Active agent fences default-deny all `emerald.git.*` tools before any Git/Store/CodeGraph call (human window UI unfenced; Git-specific fence scope deferred). Golden sync candidate graphs/exports/targets match exactly via `compareCanonicalGraph`/`compareExportBytes`; UI/MCP parity and fence decisions are recorded P0–P3; logs/reports/events/parity/gate never leak host paths, tokens/credentials, remote URLs, hook stderr, diff/source/commit bodies, argv/env, or stacks. Optional real-git temp-root integration leg parks narrowly (`surface:'real-git-leg', reason:'git-unavailable'`) when `git` is absent; Playwright PWS-17 Git pane session is planned per `FR-EMERALD-03` and parks narrowly (`status:'park'`, reason `foundation-battery-seam-unavailable`, integration-review `partial`, never pass/app-green) under FR-FOUNDATION-03 while the live seam is unavailable, using existing canonical selectors/actions only. No wildcard expectations; no accepted exception.

## 6. Refusals and limits references

- Canonical refusals used at the harness boundary (names from `strata/canonical/refusals.json`): `InvalidArgument`, `MissingField`, `UnknownField`, `ValueOutOfRange`, `OversizeInput`, `PathInvalid`, `PathOutsideProject`, `SchemaMismatch`, `ExportMismatch`, `GraphInvalid`, `GraphTooLarge`, `FileTooLarge`, `UnresolvedReference`, `UnsupportedLanguage`, `UnsupportedEdit`, `OperationUnsupported`, `ConflictError`, `Unauthenticated`, `ValidationError`, `EngineUnavailable`, `EngineError`, `ProviderUnavailable`, `ProviderError`, `AttributionInvalid`, `CoverageDataInvalid`, `NotAuthorized`, `ToolGroupDisabled`, `ReadOnlyProject`, `AiTierDenied`, `SessionRequired`, `CascadePlanStale`, `BufferConflict`, `InvalidState`, `InternalError`, `AgentFenceDenied`, `ApprovalRequired`, `GitProfileNotFound`, `GitWorktreeDirty`.
- Limits referenced only by canonical key: `MAX_SOURCE_FILE_BYTES`, `MAX_SOURCE_FILE_LINES`, `MAX_LINE_LENGTH_CHARS`, `MAX_BLOCK_DEPTH`, `MAX_BLOCKS_PER_FILE`, `MAX_NODES_PER_GRAPH`, `MAX_EDGES_PER_GRAPH`, `MAX_GRAPH_PAYLOAD_BYTES`, `MAX_PARSE_TIMEOUT_MS`, `MAX_EXPORT_BYTES`, `MAX_PROJECT_FILES`, `MAX_PATH_CHARS`, `MAX_CASCADE_FILES`, `MAX_CASCADE_EDITS`, `MAX_CASCADE_PREVIEW_ITEMS`, `MAX_COMMIT_PLAN_AGE_MS`, `MAX_SEARCH_QUERY_CHARS`, `MAX_SEARCH_TOP_K`, `MAX_EMBEDDING_INPUT_CHARS`, `MAX_ATTRIBUTION_CANDIDATES`, `MAX_FACT_KEY_CHARS`, `MAX_RATIONALE_CHARS`, `MAX_TEST_EVENTS`, `MAX_TEST_LINE_ROWS`, `MAX_TOOL_ARG_BYTES`, `MAX_LOG_DETAIL_CHARS`, `MAX_CORRELATION_ID_CHARS`, `MAX_TITLE_CHARS`, `MAX_PENDING_REVIEWS`, `MAX_PENDING_REVIEW_AGE_MS`, `MAX_REVIEW_COMMENT_CHARS`, `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES`, `MAX_GIT_PROFILES`, `MAX_GIT_PROCESS_TIMEOUT_MS`, `MAX_GIT_OUTPUT_BYTES`, `MAX_GIT_STDERR_BYTES`, `MAX_GIT_DIFF_FILES`, `MAX_GIT_DIFF_LINES`, `MAX_GIT_LOG_ENTRIES`, `MAX_GIT_FILES`, `MAX_GIT_BRANCHES`, `MAX_GIT_PATHS_PER_OP`, `MAX_GIT_SYNC_FILES`, `MAX_GIT_PREVIEW_AGE_MS`, `MAX_ACTIVE_GIT_PREVIEWS`, `MAX_GIT_COMMIT_MESSAGE_CHARS`.
- Canonical Git facts referenced from `strata/canonical/*.json` (no local duplicates): group `emerald-git`; 12 tools `emerald.git.status`/`diff`/`log`/`branches`/`stage`/`unstage`/`commit`/`checkout`/`export_preview`/`export_apply`/`import_preview`/`import_apply`; pane/nodes/actions `pane-emerald-git`/`emerald-git-*`/`git-*`; event `emerald.git.changed`; refusals `GitProfileNotFound`/`GitWorktreeDirty`; faults `git.process`/`git.profile`/`git.conflict`/`git.fs`; limits `MAX_GIT_`-prefixed canonical limits; vectors `AV-22`/`AV-23`/`AV-24`; batteries `ATK-E2E-14`/`ATK-E2E-15`; `serviceAuthorization` read-only `emerald-git` operations (`getProject`, `listFiles`, `getFileDocument`, `getFencedFileDocument`, `getFileDocuments`, `readDocumentNode`, `subscribeChanges`) with no mutating/approval ops; `reviewPolicy.gatedTools` includes `emerald.git.import_apply` and `reviewPolicy.explicitHumanStaging` covers only that tool (`allowSameHumanApproval:true`); `routeRestrictions.reviewApprovalOperations` includes `approveStagedDeletion` for `emerald-editor` window admin only. No new canonical event/tool/refusal/limit/vector/battery IDs are invented.
- Canonical review events referenced from `strata/canonical/contracts.json` `events`: `emerald.review.staged`, `emerald.review.approved`, `emerald.review.rejected`, `emerald.review.revise`, `emerald.review.comment`, plus D-23 staging transport `emerald.review.stageRequest` and `emerald.review.stageReply`; review tools/group/limits/action authority/staging transport/approval committer/ordering key/filter-chip nodes come from `contracts.json` `reviewPolicy` and `layout.json` (no local duplicates). Agent-fence verification introduces no new canonical event/tool/refusal/limit IDs: it uses canonical `AgentFenceDenied`, `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`/`UnknownField`/`OversizeInput`/`ConflictError`/`InvalidState`, `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES`, canonical tool names, `contracts.json.agentFence`, and existing review events/transport.

## 7. Integration rules, dependencies, and consumers

- **Depends on:** `shared-contracts` public surface (including D-31 GitPort/profile/request/result/sync candidate/deletion/review-item types/validators) and canonical JSON; `mcp-contract` public `ToolCatalogPort` for catalog/gate fixtures; `git-management` is exercised only through its declared `GitPort`/tool/event/layout surfaces and fake seams, never internals. All other provider interactions go through declared public ports only; no sibling internals.
- **Consumed by:** test suites, verification scripts, and the release-gate/packaging workflow only. No production module imports or depends on `oracle-harness`; no cycle exists.
- **Boundary rules:** test doubles are never installed as runtime providers; live/integration drivers exercise public tools/ports as black boxes; harness assertions capture structured logs through a test-owned `LogSink` and never become a second production audit authority.
- **Ownership:** only `tests/harness/**`, `tests/e2e/playwright/**`, `tests/fixtures/emerald/**`, and `scripts/verify-*.mjs` are owned. Canonical JSON, L1 docs, sibling L2/L3 docs, and production code are read-only. Any needed canonical name/limit/fault/vector addition is a finding to L1, never a local invention.
- **Parity/evidence:** parity records report P0–P3 comparisons explicitly; the release-gate runner records each layer's status and park reasons and never conflates envelope-green with app-green. `HarnessLayer` has a single `live-electron` identifier for the process/preflight/black-box live Electron leg and a single `playwright` identifier for the Playwright PWS-01..PWS-16 session layer; both are required by `collectReleaseGate`, and no duplicate alias (`liveElectron`, `playwright-session`) exists. The L1 Playwright plan's "live assembled Electron" label describes the assembled family; the harness keeps the two evidence sets separate so neither substitutes for the other. Agent-fence evidence is likewise layer-separated: fixture/fake-seam `unit`/`integration` evidence (OH-UT-38..47, OH-IT-26..30) never substitutes for seam-dependent live/Playwright PWS-16 evidence (OH-IT-31), and FR-FOUNDATION-03 seam absence yields a narrow park (`foundation-battery-seam-unavailable`) with `partial` classification, never app-green. Git verification evidence is similarly layer-separated: fixture/`FakeGitPort`/argv-recorder `unit`/`integration` evidence (OH-UT-48..55, OH-IT-32..36) never substitutes for the optional real-git temp-root leg (narrow park `git-unavailable` when absent) or for Playwright PWS-17 Git pane evidence (OH-IT-37), which parks narrowly (`foundation-battery-seam-unavailable`, `partial`) under FR-FOUNDATION-03 while the live seam is unavailable, never app-green.
- **Ruling application:** D-04/D-07/D-09/D-10/D-12/D-17/D-18/D-19/D-20/D-21/D-22/D-23/D-24, D-30/`FR-EMERALD-02`, and D-31/`FR-EMERALD-03` are ruled and applied to fixtures/assertions/cases with no pending decision markers; D-30 fence enforcement is owned by shared-contracts/mcp-contract/code-graph/editor-ui/gnosis-store/refactor-cascade/ai-tooling/test-instrumentation, while oracle-harness only verifies. D-31 Git behavior is owned by git-management plus shared-contracts/mcp-contract/editor-ui/code-graph/gnosis-store; oracle-harness only verifies. Observed gaps reported to the coordinator: `tests/e2e/playwright/sessions/` currently lacks `pws-16.spec.ts` (PWS-01..PWS-15 only) though `PLAYWRIGHT_SESSION_IDS`/docs reference PWS-16, and L1 `playwright-session-tests.md` has no PWS-17 row yet; these are implementation/coordination gaps, not accepted exceptions. Gnosis rejected export request and FR-FOUNDATION-01 remain tracked external dependency records (FR-FOUNDATION-01 addressed by `provident-electron` `^0.6.0` host capability): the interim export oracle and fail-closed bridge-auth fixtures (including the P3-X-09 negatives and D-21 invocation-handle/signed-claims + D-22 control-channel/key-rotation/revocation cases) remain in effect. FR-FOUNDATION-03 (foundation test-only battery seam) is an open tracked external dependency for seam-dependent live/Playwright PWS-16 and PWS-17 evidence; it is not an accepted exception and while unavailable those rows record a narrow park + `partial`, never pass/app-green. No stale pending-decision marker is left in this component's six files; optional PWS-17 L1-plan-row and shared-contracts Git IdPort-kind questions are reported as coordinator open items, not blockers.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
