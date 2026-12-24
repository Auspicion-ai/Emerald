# Oracle Harness — L3 Design

- **Subdivision:** `oracle-harness` · **Status:** DRAFT. **Ruled decisions affecting this harness:** `Ruled decision D-04` (per-file Gnosis docs/ontology fixtures), `Ruled decision D-07` (Gnosis rejected export request interim export oracle), `Ruled decision D-09` (AI permission tiers), `Ruled decision D-10` (distinct `emerald-tests` Option A/test-run fixtures), `Ruled decision D-12` (TS/JS first + language adapter fixtures), `Ruled decision D-17` (FR-FOUNDATION-01 bridge auth fail-closed fixtures), `Ruled decision D-18` (transport context vs business tool arguments), `Ruled decision D-19` (Review Required staging/actions/queue fixtures), `Ruled decision D-20` (review actions human window session only), `Ruled decision D-21` (trusted `InvocationHandle` + per-call signed principal claims, canonical `mapAuthorship`), `Ruled decision D-22` (authenticated host→bridge control channel for key distribution/rotation/revocation), `Ruled decision D-23` (review staging over correlated event bus `emerald.review.stageRequest`/`stageReply`; no review provider port), `Ruled decision D-24` (`editor-ui` review handler sole approver via `gnosis-store.approveStagedBatch`; no refactor committer), `Ruled decision D-30` / `FR-EMERALD-02` (optional agent work fences: closed `emerald-agent-fence/1` policy snapshot + request-scoped narrowing envelope, intersection-only effective fence; shared-contracts/mcp-contract/code-graph/editor-ui/gnosis-store/etc enforce, oracle-harness verifies only), `Ruled decision D-31` / `FR-EMERALD-03` (Git management pane `git-management`/`emerald-git`: operator-approved local export worktrees, constrained local `GitPort`/argv hardening, explicit two-way reviewed sync with homogeneous add/modify/delete review items and reviewed deletion, always-staged Git import with human-origin staging/self-approval allowance, fence default-deny; oracle-harness verifies only through fixtures/fakes/assertions/black-box seams), and the L1 Playwright session plan (`strata/L1/playwright-session-tests.md`, PWS-01..PWS-16 plus planned PWS-17 Git pane row pending coordinator update per `FR-EMERALD-03`).
- **Kind:** test/packaging library under `tests/harness/**`, `tests/e2e/playwright/**`, `tests/fixtures/emerald/**`, and `scripts/verify-*.mjs` (planned). Not a UI and not a runtime module.

## 1. Scope, responsibilities, and boundaries

- **Responsibilities:** deterministic fixture project/corpus management, canonical graph golden comparison, export byte-identity oracle, canonical JSON/fixture hashing, structured refusal/log/redaction assertions, Review Required staging/action/queue/filter/bulk/provenance/authority assertions, agent-fence fixture corpus and verification assertions (closed policy/request/digest/intersection fixtures, trusted principal seeds, allowed-only projection assertions, anchor section golden checks, fake resolver/catalog/store/provider call-count/cache-isolation evidence, review fence-binding/widening/revocation/bulk assertions, parity fence decision P1/P2/P3, log/error no-leak sweep), Git verification harness (fake `GitPort` in-memory worktree state/counters/snapshot hashes, fake profile catalog with opaque root refs, test-only fake process argv/env recorder with no host git in core tests, optional real-git temp-root leg narrow park `git-unavailable`, golden export/import candidate graphs/exports/targets, homogeneous review-staging/deletion/fence/redaction assertions, planned PWS-17 park honesty under FR-FOUNDATION-03), deterministic clock/ID/fault injectors, fake providers/store/catalog test doubles, E2E battery driver helpers, preflight and live Electron leg harness, Playwright session harness (fresh Electron profile/store, canonical selectors, real UI + parallel MCP client, PWS-01..PWS-16, park rules, trace redaction), parity recorder, and release-gate runner.
- **Boundaries:**
  - Consumes `shared-contracts` public surface and canonical JSON read-only; consumes `mcp-contract` public `ToolCatalogPort`; all provider interactions go through declared public port interfaces only (`CodeStorePort`, `CodeGraphPort`, `ProjectFsPort`, `EmbeddingPort`, `AttributionPort`, `TestRunnerPort`, `ToolCatalogPort`). D-05 provider-port set has no review port: the harness observes review behavior through canonical review events (`emerald.review.stageRequest`/`stageReply` bus envelopes, `emerald.review.staged|approved|rejected|revise|comment`), canonical review tools, and fixture-owned fake/black-box seams, never through editor-ui or refactor-cascade internals.
  - Never imports sibling module internals, runtime module source, or production private state; production modules never import the harness.
  - No production authority: the harness does not mutate Gnosis, project graphs, review authority, production stores, canonical JSON, L1/L2/L3 design docs, or user files. It writes only in-memory test doubles or under caller-supplied temp test roots and test-owned evidence output. Pending reviews and agent feedback are fixture/expected evidence only; harness never approves/commits authority.
  - No source-semantics code generation: fixtures are static fixture bytes/specs and deterministic size builders; the harness never generates parser/graph semantics, rewrites source, or compiles production exports.
  - No network outside the declared local loopback `gnosis` service (`http://127.0.0.1:3789`, canonical) during the live Electron/Playwright legs and local fixtures/temp dirs. No real secrets or credentials are stored or logged; fixture markers are non-secret fake strings only; Playwright artifacts are failure-only and redacted before retention.
  - Layer law: `unit`, `integration`, `envelope`, `oracle`, `docs`, `live-electron`, and `playwright` results are reported separately; envelope-green is never app-green; live UI claims require usable DISPLAY, fresh profile/store, and authenticated loopback bridge capability, else an explicit narrow park with reason. `playwright` is the single canonical identifier for the PWS-01..PWS-16 Playwright session layer; `live-electron` remains the process/preflight/black-box live Electron leg; no alias/duplicate layer exists and both are release-gate required.
  - D-04 fixture boundary: fixture graphs model per-file Gnosis documents (one project manifest, one `source-file` document per file, auxiliary derived documents) and custom ontology types `Block`/`Line`/`Declaration`/`Invocation` as annotations only; graph base node kind remains `Content`; ontology declarations/instances are fixture expectations, never live registry writes from the harness.
  - D-07 export boundary: the export oracle compares exact UTF-8 bytes/SHA-256/line count for both interim `CodeGraphPort.compileExport` output and the future Gnosis wiki-specific compile spec (not accepted) response fixture (`CodeExportPort` selects the engine route when available); the Emerald compiler remains the oracle/verifier and no second export authority is created.
  - D-09 AI tier boundary: fixture seeds carry only operator-configured tiers (`none` < `non-generative` < `non-code` < `full`); `minAiTier` checks return `AiTierDenied` before provider/handler calls; tool args can never raise tiers; `full` code/comment proposals apply only through explicit normal editor/refactor tools and gates.
  - D-10 Option A boundary: test-run fixtures target the distinct `emerald-tests` module and `TestRunnerPort`/trace contract; fixtures assert no source rewriting, no workspace write, and only derived `test-run` persistence; language-specific test adapters register separately without changing `emerald-tests`.
  - D-12 language boundary: TS/JS is the default fixture adapter; unsupported languages expect `UnsupportedLanguage`; alternate adapters register through declared `ParserPort`/registry with no per-language branch in `code-graph` core.
  - D-17/D-21/D-22 bridge-auth boundary: fixtures are fail-closed `Unauthenticated` with zero engine call/mutation and refuse body `caller`/`actor`/`authorship`/principal/authority overrides as `UnknownField`; `provident-electron` `^0.6.0` supplies the host-capability runtime/control channel and FR-FOUNDATION-01 is addressed; wrong signature/`alg`, wrong `aud`/`scope`/module/service, invalid time predicates (`exp<=now`, `exp<=iat`, `exp-iat>300000`, `iat>now+30000`), `jti` replay, revoked principal/session/module/jti, and retired/unknown `kid` after key rotation are also `Unauthenticated` with zero engine call; connect/adopt mode is forbidden; no unauthenticated fallback. D-21 fixtures cover the opaque per-call `InvocationHandle` bound from authenticated transport/session/principal/roles/kind/correlation, host-minted per-call signed capability claims (`sub`, `module`, `roles`, `kind`, `transport`, `sessionId`, `iat`, `exp`, `jti`, `kid`, `aud`, `scope`), and canonical `mapAuthorship` derivation from signed principal attributes (not signed precomputed authorship); D-22 fixtures cover the authenticated host→bridge control channel for public-key provisioning by `kid`, rotation overlap, retirement, revoked principal/session/module/`jti`, and immediate revocation on deactivation/logout. The live foundation test-only battery seam is requested by FR-FOUNDATION-03 and is not available in `^0.6.0`; seam-dependent live/Playwright rows park narrowly + `partial`, never pass/app-green.
  - D-18/D-21 context boundary: `HarnessContext` carries only `correlationId`/optional `requestId`; `principal`, `actor`, `roles`, `authority`, `origin`, `actingAgent`, `action`, and correlation/request IDs are never accepted inside closed business tool args (`UnknownField`) and come only from trusted `ToolContext`/foundation fixtures; opaque `InvocationHandle` tokens stay on module service-request seams and never serialize into args/context/logs/reports.
  - D-19/D-23/D-24 Review Required boundary: fixtures/assertions model staging as non-authoritative (`review-required`, shared `ReviewStageResult`, `emerald.review.staged`, zero Gnosis mutation/create call) crossing modules only via correlated event-bus `emerald.review.stageRequest`/`stageReply` (closed/bounded payloads, no `ReviewStorePort`/sibling call); full queue at `MAX_PENDING_REVIEWS` refuses `OversizeInput`; `editor-ui` review action handler is the sole approver and staged refactor approval calls `gnosis-store.approveStagedBatch` (RC registers no committer and never commits approved reviews); Approve is conflict-checked atomic with highlight drop and silent behavior without comment, Reject reverts/discards with silent/no-prior-state zero authority delete/create, Revise supersedes pending and always pings the acting agent, comment log copy redacted (`MAX_REVIEW_COMMENT_CHARS`) vs separate bounded intact agent feedback, stale/conflict Approve (`ConflictError`) zero mutation clearing candidate and keeping `stale` metadata tombstone listed, expiry via `review.expire` = `pending -> stale` tombstone with late action `ConflictError` (withdrawn/unknown `InvalidState`), stale filter excluded from pending list, original `ReviewHighlightRange`/`ChangeOrigin` (incl. human explicit control) from trusted `ToolInvocation`/`ToolGate`/`ToolContext`, and queue filters (canonical `ReviewFilter`, metadata allow-list only, AND semantics, canonical filter/chip nodes, count/named empty state) plus bulk actions scoped only to the active filtered `{filter, reviewIdSnapshot, expectedCount}` snapshot with whole-snapshot revalidation and project-group atomic Approve All ordered `projectId asc, reviewId asc`; direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`.
  - D-20 review-action authority boundary: review tools (`emerald.review.approve`, `emerald.review.revise`, `emerald.review.reject`, `emerald.review.bulk`) are group `emerald-review`, canonical UI-mapped, `allowedTransports:['window']`, `allowedRoles:['admin']`, `mcpExposed:false`, `selfApprovalDenied:true`, `reviewGated:false`; MCP/LLM/agent/guest/user/self-approval refusals are asserted `NotAuthorized`/`SessionRequired` with zero mutation and no event/feedback; args carrying `origin`/`actingAgent`/`authority`/`action` are `UnknownField`. D-30 adds no fence to human window/operator UI or D-20 human review actions; an agent review-staged candidate is fence-bound and human approval cannot widen its fence.
  - D-30 agent-fence verification boundary (oracle-harness only verifies; shared-contracts owns `emerald-agent-fence/1` schema/validation/intersection/digest/pure predicates; mcp-contract gate, code-graph projection/anchor helpers, editor-ui/gnosis-store/refactor-cascade/ai-tooling/test-instrumentation enforce): fixtures hold closed operator policy snapshots (blanket + per-principal) and request-scoped narrowing envelopes (intersection only, never widening; default-deny inside applied fence; absent policy unfenced unless strict `requireFenceForAgents`; malformed/unknown/digest-mismatched policy or strict missing matching rule fails closed `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`); trusted fixture principal/handle seeds are separate closed inputs (never in `HarnessContext`/business args; reserved fence/policy/scope keys in ordinary args -> `UnknownField`); fenced reads return allowed-only projections with no excluded text/graph names/relations/whole-file export hash/hidden counts/post-ranking leaks; sections are open intervals strictly between immutable stable line-node anchors with insertion-preserving IDs and no numeric fallback (tamper/missing/ambiguous/deleted/reordered/stale anchors fail closed with zero mutation; new files require whole-file grant); alternate tools default-deny unless scoped with zero handler/provider/store calls on pre-handler denial; provider/embedding caches are partitioned or disabled across fences; review staging binds immutable fence snapshot/digest and approval revalidation narrowing/revocation/digest-change/widening refuses `ConflictError` stale zero mutation; bulk revalidates carried item/group fence bindings; parity compares fence decisions P1/P2/P3; fixture policy IDs are fixed literals (no canonical policyId kind invented), clock/IDs/digests fixed (no wall clock), and no production semantics are reimplemented in fakes.
  - Playwright session boundary: sessions launch installed `provident-electron` runtime entry with fresh temp `--provident-user-data=<temp>` profile and fresh temp Gnosis engine store, wait canonical readiness nodes, use canonical `layout.json` selectors including `emerald-review-filter-target`, `emerald-review-filter-time`, `emerald-review-filter-chips`, `emerald-review-filter-chip-agent|tool|subdir|origin|target|status|time`, and Git pane nodes/actions (`pane-emerald-git`, `emerald-git-panel`, `emerald-git-profile`, `emerald-git-branch`, `emerald-git-status-line`, `emerald-git-change-list`, `emerald-git-diff-view`, `emerald-git-export-*`, `emerald-git-import-*`, `emerald-git-review-stage-status`, `emerald-git-empty`, `emerald-git-error`, `git-*` actions), drive real DOM click/type/keyboard/focus plus a parallel real MCP client, never substitute `provident.dispatch` for a required real-click assertion, cover PWS-01..PWS-16 plus planned PWS-17 Git pane session, and park narrowly (`display-unavailable`) when no usable DISPLAY/xvfb exists; PWS-16 agent-fence session and planned PWS-17 Git pane session use existing canonical selectors/actions only and require the FR-FOUNDATION-03 foundation test-only battery seam, else record narrow park (`status:'park'`, reason `foundation-battery-seam-unavailable`) + `partial`, never pass/app-green; failure artifacts are redacted before retention and no host profile/workspace writes or orphan processes occur. Observed gaps reported to coordinator: `pws-16.spec.ts` absent from `tests/e2e/playwright/sessions/` (PWS-01..PWS-15 only), `PLAYWRIGHT_SESSION_IDS` covers PWS-01..PWS-15, and L1 `playwright-session-tests.md` lacks a PWS-17 row.
  - D-31 Git verification boundary: oracle-harness verifies `git-management`/`emerald-git` through inert `tests/fixtures/emerald/git/**` fixtures, `FakeGitPort`/`FakeGitProfileCatalog`/`FakeGitProcessRecorder` test doubles, `assertGitSync`/`assertGitArgvSafety`/existing assertions, and declared `GitPort`/tool/event-bus/layout public surfaces only; it never spawns host `git` in core tests, imports `git-management` internals, or writes Gnosis/worktree outside caller temp roots. Git operates only on operator-approved profiles by opaque `profileId` with opaque `worktreeRootRef`/`gitDirRef` (no absolute host paths in args/logs/events/render/reports; no remote/credential fields); local-first only (no fetch/pull/push/clone/remote/submodule/SSH/HTTPS/credential/network; missing/unsupported -> `OperationUnsupported`); child-process fake records verify fixed `git` executable/closed argv allowlist/`shell:false`/`--end-of-options`/sanitized env/config with hooks/filters/fsmonitor/attributes/credential helpers/protocols disabled or admission-refused, no-follow path jail under profile root, `.git` paths refused, per-profile lock, timeout/stdout/stderr caps, and redacted results/logs. Export apply writes worktree only after revalidation (zero Gnosis writes); import preview/apply parses via `CodeGraphPort` with committed `previousGraph` stable IDs and stages homogeneous review items (one modify batch via extended `approveStagedBatch`, per-file add via `approveNewSourceDocument`, per-file delete via new `approveStagedDeletion` invoked only by `editor-ui`) over correlated D-23 event bus with zero Gnosis/Git mutation before approval; `emerald.git.import_apply` is always staged and covered by `reviewPolicy.explicitHumanStaging` (human window-admin self-approval allowed; agent/LLM/MCP self-approval denied); conflict/stale/dirty/deletion drift refuses `ConflictError`/`GitWorktreeDirty` with zero mutation/authority change; active agent fences default-deny all `emerald.git.*` before any Git/Store/CodeGraph call (human window UI unfenced; Git-specific fence scope deferred); UI actions `git-*` map 1:1 to the 12 tools with P0–P3 parity; optional real-git temp-root leg parks narrowly `surface:'real-git-leg', reason:'git-unavailable'`; PWS-17 Git pane session parks narrowly under FR-FOUNDATION-03 (`foundation-battery-seam-unavailable` + `partial`, never pass/app-green); no wildcard expectation or accepted exception.

### 1.1 File/module map (planned)

| Module | Exports / responsibility |
|---|---|
| `tests/harness/comparators.ts` | `compareCanonicalGraph`, `compareExportBytes` |
| `tests/harness/assertions.ts` | `assertRefusal`, `assertStructuredLog`, `assertRedaction`; `AgentFenceDenied` refusal/log checks |
| `tests/harness/fence.ts` | `assertFencedProjection`, `makeFakeFenceResolver`, fence fixture/seed validation, shared-contracts fence public-surface delegation, allowed-only projection/no-excluded-leak checks, call-count/cache-isolation evidence |
| `tests/harness/review.ts` | `assertReviewAction`, `assertReviewQueue`, D-19/D-23/D-24 review stageRequest/stageReply, sole-approver/approveStagedBatch, shared-shape/tombstone, action/filter/bulk assertions with canonical ordering, D-20 authority/origin checks, D-30 fence binding/widening/revocation/bulk revalidation; D-31 Git import human-origin staging/self-approval allowance and reviewed deletion approval via `editor-ui` -> `gnosis-store.approveStagedDeletion` |
| `tests/harness/git.ts` | `assertGitSync`, `assertGitArgvSafety`, Git export/import golden candidate graphs/exports/targets, homogeneous review staging/deletion authority, zero-mutation/conflict/stale/fence default-deny assertions, argv/env/config/path-jail/redaction checks, optional real-git preflight/run narrow park (`git-unavailable`) |
| `tests/harness/seams.ts` | `withClock`, `withIdSequence`, `withFault` (including `review.expire`) |
| `tests/harness/fakes.ts` | `makeFakeCodeStore`, `makeFakeProviders`, `makeFakeToolCatalog` (fence-aware seeds/call counts/cache evidence; no production semantics reimplemented), `makeFakeGitPort`, `makeFakeGitProfileCatalog`, `makeFakeGitProcessRecorder` (in-memory Git/worktree state/counters/snapshot hashes and test-only argv/env recorder; no host git/spawn/network) |
| `tests/harness/fixtures.ts` | `makeFixtureProject`, `loadFixtureCorpus` (incl. `agent-fence` corpus), manifest digest verification, path jail, deterministic size builders |
| `tests/harness/battery.ts` | `runBattery`, `preflightLiveLeg`, `runLiveElectronLeg` |
| `tests/harness/playwright.ts` | `preflightPlaywrightSession`, `runPlaywrightSession`, `resolveCanonicalSelector`, PWS session matrix/parity/report, park + trace redaction |
| `tests/harness/parity.ts` | `recordParity` |
| `tests/harness/release-gate.ts` | `collectReleaseGate` (includes `playwright` layer alongside `live-electron`) |
| `tests/e2e/playwright/**` | `playwright.config.ts` (+ `@playwright/test` devDependency only), launch/selectors/mcp-client/trace helpers, PWS-01..PWS-16 plus planned PWS-17 Git pane specs (incl. PWS-16 agent-fence and PWS-17 Git pane FR-FOUNDATION-03 seam-unavailable narrow park/partial); failure-only artifacts, no video by default; observed gap: `pws-16.spec.ts` absent (PWS-01..PWS-15 only) |
| `tests/fixtures/emerald/**` | Manifest, minimal-ts project with per-file docs and ontology/gnosis goldens, golden graphs/exports (interim + future Gnosis compile response; incl. D-30 fenced section golden variants), test-run goldens, malformed/hostile/oversize/prompt-injection/trace-tamper/ontology/language-adapter/export-route/origin-context-smuggling corpora, review-required pending/stageRequest-stageReply/action/queue/authority/tombstone fixtures, agent-fence policy/request/principal/projection/section/review-binding/cache-isolation/alternate-tool/parity/log-sweep fixtures, D-31 Git fixtures (`git/**`: profiles with opaque refs, status-diff-log/branches-commit-checkout, sync-export/import golden graphs/exports/targets, deletion/conflict/stale/dirty, argv-recorder, log-sweep/redaction markers, PWS-17 data), Playwright session fixtures with canonical filter/chip/Git selectors (incl. planned PWS-17), fake store/provider/bridge-auth fixtures (incl. D-21 invocation-handle/signed-claims and D-22 control-channel wrong aud/scope/module, time-predicate/lifetime, jti replay, revoked, key rotation), AI tier + per-tool reviewGated matrix, auth matrix, stale-revision scenarios, fake redaction markers, clock/ID sequences incl. `review` kind |
| `scripts/verify-*.mjs` | Thin CLI adapters writing deterministic evidence only (incl. `verify-playwright.mjs`) |

### 1.2 Dependencies and consumers

- **Depends on:** `shared-contracts` (types, canonical loaders/validators, canonical JSON, log schema/redaction, `ClockPort`/`IdPort`, port interfaces including `GitPort`, D-31 Git profile/request/result/sync candidate/deletion/review-item public types/validators, and D-30 closed `emerald-agent-fence/1` schema/validation/intersection/canonical digest/pure path-range predicates) and `mcp-contract` (`ToolCatalogPort`, black-box fence gate in integration cases); `git-management` only through declared `GitPort`/tool/event/layout/fake seams, never internals.
- **Consumed by:** test suites, verification scripts, and release-gate workflow only. No dependency back-edge from production subdivisions.
- **Ownership isolation:** canonical names/limits/faults/tools/vectors are read from `strata/canonical/*.json`; no canonical additions are invented here. Any missing canonical item is reported to the L1 coordinator. Gnosis rejected export request and FR-FOUNDATION-01 remain tracked external dependency records (FR-FOUNDATION-01 addressed by `provident-electron` `^0.6.0`); FR-FOUNDATION-03 (foundation test-only battery seam) is an open tracked dependency and never an accepted exception. D-30 enforcement belongs to shared-contracts/mcp-contract/code-graph/editor-ui/gnosis-store/refactor-cascade/ai-tooling/test-instrumentation; oracle-harness verifies only and never reimplements production fence semantics.

## 2. Planned TypeScript-style signatures

```ts
import type {
  Outcome, Refusal, CorrelationContext, LogRecord, LogSink, ClockPort, IdPort,
  CodeStorePort, CodeGraphPort, EmbeddingPort, AttributionPort, TestRunnerPort,
  ToolCatalogPort, SourceFileGraph, CompiledExport, GnosisGraphWire, CanonicalRefusalName,
  CanonicalFaultId, CanonicalBatteryId, CanonicalAvId, CanonicalToolName,
  ChangeOrigin, ReviewHighlightRange, PendingReviewTarget, ReviewStageResult, PendingReviewStatus,
  ReviewFilter, ReviewBulkSnapshot, ReviewComment, ReviewAgentFeedback
} from 'shared-contracts-public-surface' // conceptual public surface; no sibling internals

export type HarnessLayer = 'unit' | 'integration' | 'envelope' | 'oracle' | 'docs' | 'live-electron' | 'playwright'
export type HarnessStatus = 'pass' | 'fail' | 'park' | 'missing'
export type ParityClass = 'P0' | 'P1' | 'P2' | 'P3'
export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'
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

// D-18/D-30: context carries only correlation/request ids. actor/principal/fence/authority/role
// are never accepted here or inside closed business tool arguments; extra keys -> UnknownField.
// Trusted fixture principal/handle seeds are separate closed fixture/fake inputs only.
export interface HarnessContext { correlationId: string; requestId?: string }
export interface AssertionCheck { check: string; passed: boolean; field?: string; expected: string; actual: string }
export interface AssertionResult { passed: boolean; checks: AssertionCheck[] }

export interface GraphCompareResult {
  equal: boolean; expectedSha256: string; actualSha256: string;
  nodeCount: number; edgeCount: number;
  firstDifference?: { path: string; expected: string; actual: string }
}
export interface ExportCompareResult {
  equal: boolean; expectedSha256: string; actualSha256: string;
  byteLength: number; firstDifferenceOffset?: number;
}
export interface RefusalExpectation {
  name: CanonicalRefusalName; subject?: string; field?: string; correlationId?: string;
  mutationCheck?: { beforeHash: string; afterHash: string }
}
export interface LogExpectation {
  subsystem: string; event: string; operation: string;
  refusal?: CanonicalRefusalName; level?: 'debug' | 'info' | 'warn' | 'error';
  correlationId?: string; requestId?: string; subject?: string; field?: string;
  forbidKeys?: string[]; forbidMarkers?: string[]; single?: boolean
}

export interface ReviewStageTransportExpectation {
  requestEvent: 'emerald.review.stageRequest'; replyEvent: 'emerald.review.stageReply';
  correlationId: string;
  request: {
    projectId: string; origin: ChangeOrigin; tool: string;
    actingAgent: { principalId: string; transport: string; tool: string; correlationId: string };
    target: PendingReviewTarget[]; candidateChange: unknown; createdAt: string; expiresAt: string;
  };
  reply: { correlationId: string; ok: true; result: ReviewStageResult }
    | { correlationId: string; ok: false; refusal: CanonicalRefusalName; subject?: string; field?: string };
}

export interface ReviewActionExpectation {
  action: 'stage' | ReviewAction; origin: ChangeOrigin; tool: string;
  priorState: 'existing' | 'absent'; comment?: string;
  caller: { transport: 'window' | 'mcp' | 'ui'; kind?: 'human' | 'agent'; roles: readonly ('admin' | 'guest' | 'user')[] } // foundation role set subset admin|user|guest; agent roles empty; precedence admin>user>guest; operator is not a signed foundation role
  expect: {
    result: 'review-required' | 'approved' | 'rejected' | 'revise-requested' | 'stale';
    stageResult?: ReviewStageResult;
    stageTransport?: ReviewStageTransportExpectation;
    authorityBeforeHash: string; authorityAfterHash: string;
    pendingStatus: PendingReviewStatus | 'removed';
    highlights: ReviewHighlightRange[];
    events: CanonicalReviewEvent[]; agentPing: boolean;
    agentFeedback: 'none' | { comment: string; intact: true; retryRequested: boolean };
    commentEventRedacted?: boolean;
    mutationCalls?: {
      createSourceDocument?: number; createFact?: number; commitBatch?: number; deleteDocument?: number;
      approveNewSourceDocument?: number; approveStagedBatch?: number; approvePendingFact?: number;
      refactorCommitHandlerRegistered?: number;
    };
    approver?: 'editor-ui';
    staleTombstone?: { status: 'stale'; candidateCleared: true; retainedUntil: 'pruning/withdraw'; lateActionRefusal: 'ConflictError' };
    fence?: FenceReviewBindingExpectation;
  };
  expectRefusal?: CanonicalRefusalName;
}
export interface ReviewQueueExpectation {
  filter: ReviewFilter;
  listSnapshot: string[]; expectedMatchIds: string[]; expectedMatchCount: number;
  expectedFilterChips: ReviewFilterChipNode[]; expectEmptyState?: boolean;
  bulk?: {
    action: ReviewBulkAction; filter: ReviewFilter;
    reviewIdSnapshot: string[]; expectedCount: number; comment?: string;
    orderingKey: 'projectId asc, reviewId asc';
    projectGroups: Array<{ projectId: string; reviewIds: string[] }>;
    expect: {
      outcome: 'committed' | 'ConflictError' | 'no-action-disabled';
      committedGroups?: string[]; failedGroup?: string;
      listedReviewIds?: string[]; hiddenReviewIdsUntouched?: string[];
      feedback?: Array<{ reviewId: string; action: ReviewAction; comment: string; intact: true; retryRequested: boolean }>;
      commentEventCount?: number; logRedacted?: boolean;
      approvalCommitterPath?: 'editor-ui -> gnosis-store.approveStagedBatch' | 'gnosis-store.approveNewSourceDocument' | 'gnosis-store.approvePendingFact' | 'gnosis-store.commitFile';
      fences?: Array<{ reviewId: string } & FenceReviewBindingExpectation>;
    };
  };
}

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

// D-30 / FR-EMERALD-02 agent-fence verification types. closed emerald-agent-fence/1 policy
// snapshot/request-envelope schema, validation, intersection, canonical policyDigest, and pure
// path/range predicates are owned by shared-contracts public surface; oracle-harness references
// that surface, never re-declares/reimplements it. Policy IDs are fixed fixture literal strings.
export type FenceReadMode = 'whole' | 'line-ranges' | 'declaration-signature' | 'deny'
export type FenceWriteMode = 'whole' | 'section-between-line-anchors' | 'deny'
export type FenceDerivedScopeKind = 'fact' | 'derived-document' | 'test-run'
export interface FenceFixturePrincipal {
  fixturePrincipalId: string; principalId: string; kind: 'agent' | 'human';
  transport: 'window' | 'mcp' | 'internal'; module?: string; tool?: CanonicalToolName;
  roles: readonly ('admin' | 'user' | 'guest')[];
}
export interface FenceFixtureSeed {
  fixtureId: string; clock: FixedClockSpec; ids: IdSequenceSpec;
  principals: FenceFixturePrincipal[]; policySnapshot: unknown; requestEnvelopes: unknown[];
  policyIds: readonly string[];
}
export interface FencedProjectionExpectation {
  projectionId: string; readMode: FenceReadMode;
  allowedSpans: Array<{ line: number; columnStart?: number; columnEnd?: number; textSha256: string }>;
  excludedMarkerRefs: string[];
  forbidFields: readonly ['excludedText', 'graphNames', 'relations', 'wholeFileExportSha256', 'hiddenCounts'];
  expectRefusal?: CanonicalRefusalName;
}
export interface FenceReviewBindingExpectation {
  stagedFenceDigest: string; currentFenceDigest: string;
  fenceChange: 'unchanged' | 'narrowed' | 'revoked' | 'digest-changed' | 'widened-attempt';
  approvalWithinFence: boolean;
  expectedOutcome: 'approved-within-fence' | 'ConflictError'; zeroMutation: boolean;
}
export interface FakeFenceResolver {
  resolve(input: unknown): Outcome<unknown>; // AgentFenceContext type owned by shared-contracts
  decisions(): Array<{ fixturePrincipalId: string; tool: CanonicalToolName; decision: 'allow' | CanonicalRefusalName; effectivePolicyDigest: string }>;
  callCounts(): Record<string, number>;
  cacheEvidence(): { partitions: Array<{ fenceDigest: string; principalId: string; keys: string[] }>; crossFenceHits: number };
}

// D-31 / FR-EMERALD-03 Git verification-only fixture/fake/assertion types. Shared-contracts
// owns GitPort and production Git profile/request/result/sync/deletion/review-item types;
// these are harness evidence types only.
export interface GitProfileFixture {
  profileId: string; label: string; projectId: string;
  worktreeRootRef: string; gitDirRef?: string; // opaque refs only; never absolute host paths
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
  envKeys: readonly string[]; sanitizedEnv: true; cwdRef: string;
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
  expectedReviewItems?: Array<{ kind: 'modify-batch' | 'add' | 'delete'; paths: string[] }>;
  authorityBeforeHash: string; authorityAfterHash: string;
  zeroGnosisMutation: boolean; zeroGitMutation?: boolean;
  caller?: { kind: 'human' | 'agent' | 'llm' | 'mcp'; transport: 'window' | 'mcp' | 'ui'; roles: readonly ('admin' | 'user' | 'guest')[] };
  fenceActive?: boolean; expectFenceDefaultDeny?: boolean;
  staleOrConflict?: 'none' | 'ConflictError' | 'GitWorktreeDirty';
  expectRefusal?: CanonicalRefusalName;
}
export interface RealGitLegPreflight { usable: boolean; gitAvailable: boolean; tempRootFresh: boolean; park?: ParkRecord }
export interface RealGitLegReport {
  layer: 'integration'; status: HarnessStatus; preflight: RealGitLegPreflight;
  parks: ParkRecord[]; correlationId: string
}

export interface FixedClockSpec { at: string; tickMs?: number }
export function withClock<T>(spec: unknown, fn: (clock: ClockPort) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>

export interface IdSequenceSpec { document: string[]; correlation: string[]; request: string[]; preview: string[]; review: string[] }
export function withIdSequence<T>(spec: unknown, fn: (ids: IdPort) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>

export interface FaultInjection { fault: CanonicalFaultId; refusal: CanonicalRefusalName; once?: boolean; subject?: string; field?: string }
export type FaultPredicate = (fault: CanonicalFaultId, detail?: { correlationId: string }) => Outcome<never> | null
export function withFault<T>(injection: unknown, fn: (fault: FaultPredicate) => Promise<Outcome<T>> | Outcome<T>, ctx: HarnessContext): Promise<Outcome<T>>

export interface FixtureProjectSpec { fixture: 'minimal-ts' }
export interface FixtureProject {
  projectId: string; wikiId: string; manifest: ProjectFixtureManifest;
  documents: { manifestDocumentId: string; sourceDocumentIds: Record<string, string>; derivedDocumentIds: Record<string, string> };
  files: Array<{
    path: string; documentId: string; language: 'typescript' | 'javascript';
    sourceText: string; graph: SourceFileGraph; gnosisWire: GnosisGraphWire;
    ontology: OntologyFixture; exportSample: ExportSample
  }>;
  goldenGraphSha256: Record<string, string>;
  testRunFixture: TestRunFixture;
  clock: FixedClockSpec; ids: IdSequenceSpec; correlationId: string
}
export interface ExportSample { text: string; sha256: string; lineCount: number; revision: number }
export interface EngineExportSample {
  documentId: string; revision: number; schema: 'emerald-code-graph/1';
  text: string; sha256: string; lineCount: number
}
export interface OntologyFixture {
  nodeTypes: ['Block', 'Line', 'Declaration', 'Invocation'];
  fileRootBuiltInKind: 'Content';
  declareOrder: ['types', 'properties', 'constraints', 'instances'];
  refusalDescriptors: Array<{ input: unknown; expectedRefusal: CanonicalRefusalName }>;
}
export interface TestRunFixture {
  schema: 'emerald-test-run/1'; rawTrace: unknown; goldenRecord: unknown;
  transformRequests: Array<{ input: unknown; expectedRefusal: CanonicalRefusalName }>
}
export interface ProjectFixtureManifest {
  schema: 'emerald-oracle-fixtures/1'; projectId: string; wikiId: string;
  documents: Array<{ documentId: string; documentType: 'project-manifest' | 'source-file' | 'test-run'; path?: string }>;
  files: Array<{ path: string; documentId: string; language: string; contentSha256: string }>
}
export interface FixtureCorpus<T> { schema: 'emerald-oracle-fixtures/1'; kind: CorpusKind; sha256: string; entries: T[] }
export type CorpusKind = 'malformed-graphs' | 'hostile-paths' | 'oversized' | 'prompt-injection' | 'trace-tamper' | 'auth-matrix' | 'stale-revision' | 'store-fakes' | 'redaction-markers' | 'clock-id' | 'ontology' | 'export-route' | 'ai-tiers' | 'test-runs' | 'language-adapters' | 'bridge-auth' | 'context-smuggling' | 'review-required' | 'agent-fence' | 'playwright'

export function makeFixtureProject(spec: unknown, ctx: HarnessContext): Promise<Outcome<FixtureProject>>
export function loadFixtureCorpus<T>(kind: unknown, root: unknown, ctx: HarnessContext): Promise<Outcome<FixtureCorpus<T>>>

export interface FakeCodeStore extends CodeStorePort {
  snapshot(): StoreSnapshot
  revisionOf(documentId: string): number | null
  records(): readonly LogRecord[]
}
export interface StoreSnapshot { documents: Record<string, { revision: number; graphHash: string }>; cursor: string }
export interface FakeProviders {
  embedding: EmbeddingPort; attribution: AttributionPort; testRunner: TestRunnerPort
  callCounts(): Record<string, number>
}
export interface FakeToolCatalog extends ToolCatalogPort {
  operatorTier(): AiTier
  decisions(): Array<{ principal: string; tool: string; aiTier: AiTier; reviewGated: boolean; decision: 'allow' | CanonicalRefusalName }>
}
export function makeFakeCodeStore(seed: unknown, ctx: HarnessContext): Outcome<FakeCodeStore>
export function makeFakeProviders(seed: unknown, ctx: HarnessContext): Outcome<FakeProviders>
export function makeFakeToolCatalog(seed: unknown, ctx: HarnessContext): Outcome<FakeToolCatalog>
export function makeFakeFenceResolver(seed: unknown, ctx: HarnessContext): Outcome<FakeFenceResolver>
export function makeFakeGitPort(seed: unknown, ctx: HarnessContext): Outcome<FakeGitPort>
export function makeFakeGitProfileCatalog(seed: unknown, ctx: HarnessContext): Outcome<FakeGitProfileCatalog>
export function makeFakeGitProcessRecorder(seed: unknown, ctx: HarnessContext): Outcome<FakeGitProcessRecorder>

export interface BatteryCaseResult {
  caseId: string; layer: HarnessLayer; status: Exclude<HarnessStatus, 'missing'>;
  av: CanonicalAvId[]; checks: AssertionCheck[]
}
export interface ParkRecord { surface: string; reason: string }
export interface BatteryReport {
  batteryId: CanonicalBatteryId; layer: HarnessLayer; status: HarnessStatus;
  cases: BatteryCaseResult[]; parks: ParkRecord[]; correlationId: string;
  startedAt: string; finishedAt: string
}
export function runBattery(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<BatteryReport>>

export interface LiveLegPreflight {
  usable: boolean; display: string | null; profileFresh: boolean;
  engineStoreFresh: boolean; loopbackOnly: boolean; bridgeAuthReady: boolean;
  park?: ParkRecord
}
export interface LiveLegReport {
  layer: 'live-electron'; batteryId: CanonicalBatteryId; status: HarnessStatus;
  preflight: LiveLegPreflight; cases: BatteryCaseResult[];
  parks: ParkRecord[]; correlationId: string
}
export function preflightLiveLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<LiveLegPreflight>>
export function runLiveElectronLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<LiveLegReport>>

export interface PlaywrightPreflight {
  usable: boolean; display: string | null; displayMode: 'x11' | 'wayland' | 'xvfb' | null;
  xvfbAvailable: boolean; profileFresh: boolean; engineStoreFresh: boolean;
  loopbackOnly: boolean; electronAvailable: boolean; bridgeAuthReady: boolean;
  park?: ParkRecord;
}
export interface PlaywrightSessionReport {
  layer: 'playwright'; sessionId: PlaywrightSessionId; status: HarnessStatus;
  preflight: PlaywrightPreflight; parity: ParityRecord[]; checks: AssertionCheck[];
  parks: ParkRecord[]; correlationId: string; displayMode: 'x11' | 'wayland' | 'xvfb' | null;
  electronVersion: string; playwrightVersion: string; foundationVersion: string; gnosisVersion: string;
  artifactPaths: string[]; // failure-only, post-redaction, hashed temp paths
}
export interface CanonicalSelector { nodeTemplate: string; selector: string; substitutions: Record<string, string> }

export function preflightPlaywrightSession(input: unknown, ctx: HarnessContext): Promise<Outcome<PlaywrightPreflight>>
export function runPlaywrightSession(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<PlaywrightSessionReport>>
export function resolveCanonicalSelector(input: unknown, ctx: HarnessContext): Outcome<CanonicalSelector>

export interface ParityTrace {
  actor: string; transport: 'ui' | 'mcp'; tool: CanonicalToolName; // actor/correlation from trusted ToolContext, not args
  normalizedArgs: string; handlerTrace: string[]; outcome: 'ok' | 'refusal';
  refusal?: CanonicalRefusalName; resultDigest?: string; revision?: number; correlationId: string;
  fenceDecision?: { // D-30: no policy body/excluded source in traces
    gateDecision: 'allow' | 'deny'; refusal?: CanonicalRefusalName;
    effectivePolicyDigest: string; allowedProjectionDigest?: string; revision?: number
  }
}
export interface ParityRecord {
  parityClass: ParityClass; equal: boolean; ui: ParityTrace; mcp: ParityTrace;
  differences: Array<{ field: string; ui: string; mcp: string }>; correlationId: string
}
export function recordParity(input: unknown, ctx: HarnessContext): Outcome<ParityRecord>

export interface LayerEvidence {
  layer: HarnessLayer; status: HarnessStatus; reportSha256: string;
  parks?: ParkRecord[]
}
export interface ReleaseGateInput {
  layers: LayerEvidence[];
  oracle: { status: HarnessStatus; exportEqual: boolean; graphEqual: boolean; sha256: string };
  docs: { generateClean: boolean; lintErrors: number; pendingDecisionMarkers: number; sha256: string };
}
export interface ReleaseGateReport {
  layers: Record<HarnessLayer, HarnessStatus>; appGreen: boolean; releaseReady: boolean;
  missing: HarnessLayer[]; parks: Array<{ layer: HarnessLayer; surface: string; reason: string }>;
  failures: string[]; correlationId: string
}
export function collectReleaseGate(input: unknown, ctx: HarnessContext): Outcome<ReleaseGateReport>
export function preflightRealGitLeg(input: unknown, ctx: HarnessContext): Promise<Outcome<RealGitLegPreflight>>
export function runRealGitLeg(input: unknown, env: unknown, ctx: HarnessContext): Promise<Outcome<RealGitLegReport>>
```

All public functions accept `unknown` at untrusted input edges, validate closed shapes and canonical names, return `Outcome<T>`, and never throw. `AssertionResult` mismatch (`passed:false`) and comparator mismatch (`equal:false`) are evidence values, not exceptions.

## 3. State model, transitions, and invariants

- **No global mutable state.** Scopes are explicit stacks local to a call; restoration is LIFO in `finally` on success, refusal, or contained throw.
- **Fixture lifecycle:** `unloaded` -> `manifest verified` -> `per-file documents/ontology/export/tier/test-run/language/bridge/context/review/agent-fence fixtures loaded`; any refusal leaves fixture files untouched and returns no partial corpus. Hostile/expected-invalid payloads remain inert data. Per D-04 fixtures model one manifest document, one source-file document per file (fixed opaque `documentId` in the manifest), and auxiliary derived documents; ontology fixtures encode declaration order `types -> properties -> constraints -> instances` and never write a live Gnosis registry. D-30 agent-fence fixtures validate closed `emerald-agent-fence/1` policy snapshot/request-envelope/principal-seed shapes and canonical policyDigest only through shared-contracts public surface, enforce `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`, use fixed clock `2026-01-01T00:00:00.000Z`/fixed IDs/fixed literal policy IDs `fence-policy-blanket-tests-v1`/`fence-policy-principal-unitwriter-v1` (no wall clock, no canonical policyId kind invented), and keep trusted fixture handles/seeds out of `HarnessContext`/business args; any malformed/unknown/digest-mismatch policy or strict-mode missing matching rule fails closed `SchemaMismatch`/`ApprovalRequired`/`InvalidArgument` with zero mutation.
- **Fake store lifecycle:** `initialized` -> `read`/`committed` revision increments; `conflict`/`unavailable`/`validation` leaves every document at prior revision/hash; atomic batch is all-or-nothing; change-feed cursor advances only on successful commit and resyncs on jump. D-17/D-21/D-22 bridge-auth lifecycle: `fail-closed (no authenticated host capability)` -> `authenticated invocation-handle fixture enabled`; unauthenticated/wrong/expired/revoked calls, wrong `aud`/scope/module/service, invalid time predicates (`exp<=now`/`exp<=iat`/`exp-iat>300000`/`iat>now+30000`), replayed `jti`, retired/unknown `kid`, missing/forged/mismatched `InvocationHandle` or signed claims, and body identity overrides make zero engine call/mutation and never fall back or retry unauthenticated; bridge derives `Authorship` only via canonical `mapAuthorship` from signed principal attributes; bounded `jti` cache through `exp`, revocation list (principal/session/module/jti), provisioned key map, rotation overlap, and key retirement are fixture/control-channel state; deactivation/logout immediate revocation; unauthenticated/malformed/oversized control-channel messages (invalid controlAuth -> `Unauthenticated` zero state change) leave state unchanged; connect/adopt mode absent.
- **Review fixture lifecycle (D-19/D-20/D-23/D-24/D-30):** pending fixture `pending` -> `approved` | `rejected` | `revise-requested` | `stale`; reject/revise remove the pending item; conflict/expiry transitions `pending -> stale`, clears `candidateChange`, and retains a bounded metadata tombstone until pruning/withdraw (pending filter excludes stale; stale filter lists it); no harness path mutates production authority. D-30 fence binding: staged fixture candidate carries immutable fence snapshot/digest validated before staging (including bus producers); approval revalidates against current policy; fence narrowing/revocation/digest change/widening attempt transitions/refuses stale `ConflictError` with zero mutation; human window-admin approval commits only within fence and cannot widen while D-20 human review actions stay unfenced; bulk revalidates each carried item/group fence binding with `ConflictError` zero mutation on drift/revocation. Stage fixture checks correlated `emerald.review.stageRequest`/`stageReply` bus envelopes, shared `ReviewStageResult`/`ReviewHighlightRange` shape, zero authority hash/mutation-call delta, `emerald.review.staged`, and full-queue `OversizeInput`; Approve checks single atomic commit through the D-24 sole `editor-ui` approver (`gnosis-store.approveStagedBatch` exactly once for staged refactor candidate batches; zero refactor committer/RC `commitBatch`) + highlight drop + silent/comment rules; Reject existing checks revert/discard, absent prior checks zero create/delete authority calls; Revise checks supersede + agent ping always; stale/conflict Approve checks `ConflictError` zero authority mutation + candidate cleared + `stale` tombstone still listed, late action `ConflictError` (withdrawn/unknown `InvalidState`); direct non-review refactor apply keeps `CascadePlanStale`; comment fixture splits redacted log/event copy from bounded intact agent feedback; D-20 authority fixture allows only window admin (Emerald Operator authority) and refuses MCP/LLM/agent/self-approval (`NotAuthorized`/`SessionRequired`).
- **Git fixture/fake lifecycle (D-31):** `unloaded -> manifest verified -> git fixtures loaded`; any refusal leaves fixture files untouched and returns no partial corpus. `FakeGitPort` starts from an in-memory fixture worktree/index/head/branch/commit snapshot and serves canonical 11 `GitPort` operations (`status`/`diff`/`log`/`branches`/`stage`/`unstage`/`commit`/`checkout`/`listFiles`/`readFile`/`writeFile`) without host spawn/network/remotes/credentials/hooks; counters track `calls`/`mutatingCalls`/`writeCalls`/`rejected` with `networkCalls:0`/`remoteCalls:0`/`spawnCount:0`; snapshot before/after hashes prove zero mutation on refusal/conflict/stale/dirty; profile catalog resolves opaque `profileId`/`worktreeRootRef` only (`GitProfileNotFound` for absent/unknown/unapproved; `MAX_GIT_PROFILES` bound); test-only `FakeGitProcessRecorder` records fixed `git` executable/argv/env keys/cwdRef and returns fixture stdout/stderr/exit per scenario, asserting `shell:false`, closed allowlist/`--end-of-options`, sanitized env/config (hooks/filters/fsmonitor/attributes/credential helpers/protocols disabled), path jail (`.git`/symlink/traversal refused), timeout/output caps and zero mutation on `git.process`/`git.fs` faults. Git sync previews use existing `preview` ID kind, bounded `MAX_GIT_PREVIEW_AGE_MS`/`MAX_ACTIVE_GIT_PREVIEWS`; export apply revalidates and writes worktree only after preview (zero Gnosis mutation); import apply always stages homogeneous add/modify/delete review items over correlated D-23 event bus and makes zero Gnosis/Git mutation before approval; conflict/stale/deletion approval drift returns `ConflictError` zero mutation; human window-admin self-approval allowed only for `emerald.git.import_apply` via `reviewPolicy.explicitHumanStaging` while agent/LLM/MCP self-approval denied; active agent fences default-deny all `emerald.git.*` before any Git/Store/CodeGraph call; optional real-git temp-root leg parks narrowly `git-unavailable`; no production semantics reimplemented.
- **Fake provider/catalog lifecycle:** D-09 tier is seeded from operator settings (`none` -> `non-generative` -> `non-code` -> `full`); each tool's canonical `minAiTier` is checked before handler/provider call; lower tier -> `AiTierDenied` with zero provider/handler call and no mutation; tool args never elevate tier. D-10 `TestRunnerPort` fixture emits fixed raw traces and never rewrites source; D-12 adapter fixtures dispatch TS/JS default or registered adapter, else `UnsupportedLanguage`. D-30 fence fakes: `FakeFenceResolver`/fence-aware `FakeToolCatalog`/`FakeCodeStore`/`FakeProviders` delegate policy validation/intersection/digest to shared-contracts public surface over fixed fixture seeds and fixture decision tables only (no reimplementation of production projection/anchor/review enforcement); effective fence is intersection of blanket + per-principal + request-scoped envelope (request narrows only); call counts are deterministic (`handlerCalls`/`providerCalls`/`storeCalls` zero on pre-handler denial); bridge/store fixture decisions come from authenticated fixture claims (`sub`/`kind`/`module`) + operator policy snapshot with request envelope granting no bridge authority; cache evidence partitions by effective fence digest/principal or disables cache with `crossFenceHits:0`; refusal zero mutation; reserved fence/policy/scope keys in ordinary business args -> `UnknownField` pre-handler.
- **Clock/ID/fault seams:** `installed` -> `used` -> `restored`; nested installs stack; exhaustion of an ID queue or callback throw is converted at the scope boundary to `InvalidState`/`InternalError` with restored prior seam. `review.expire` fault injects pending expiry/stale transition with zero authority mutation.
- **Battery/live lifecycle:** `planned` -> `preflighted` -> (`parked` or `running` -> `passed`/`failed`); parked never transitions to pass; preflight requires usable DISPLAY, fresh temp profile, fresh temp engine store, loopback-only canonical endpoint, installed host, and authenticated host-capability bridge context, else narrow park (`display-unavailable`, `profile-not-fresh`, `engine-store-not-fresh`, `non-loopback-service`, `electron-unavailable`, `bridge-auth-unavailable`); live pass is recorded only under `layer:'live-electron'`.
- **Playwright session lifecycle:** `planned` -> `preflighted` -> (`parked` or `launching` -> `ready` -> `running` -> `passed`/`failed` -> `cleaned`); parked never transitions to pass; preflight requires usable DISPLAY/Wayland or available xvfb, fresh empty temp profile under caller temp root (passed via `--provident-user-data=<temp>`), fresh temp Gnosis engine store, installed unmodified runtime entry, loopback-only canonical `gnosis` endpoint, and authenticated host-capability bridge context; else narrow park (`display-unavailable`, `electron-unavailable`, `non-loopback-service`, `bridge-auth-unavailable`); profile/store non-freshness is refused `InvalidArgument`/`InvalidState` because the harness always creates fresh temp roots (PWS-13 relaunch reuses only its own session temp profile); launch waits foundation readiness markers/canonical nodes with bounded timeout; real UI events + parallel real MCP client; PWS-01..PWS-16 reports under `layer:'playwright'` only (PWS-16 uses existing canonical selectors only and requires the FR-FOUNDATION-03 foundation test-only battery seam; unavailable -> narrow park `status:'park'`, reason `foundation-battery-seam-unavailable`, integration review `partial`, never pass/app-green); cleanup removes temp roots/child processes; failure artifacts retained only after redaction.
- **Parity:** immutable record; comparison never mutates traces; `equal` false on any difference; context/actor come from trusted boundary fields, not business args. Playwright sessions feed real UI and MCP traces into `recordParity` for P0–P3 evidence (including D-20 review-action MCP denial vs window admin (Emerald Operator authority) success). D-30 fence decisions compare at **P1** (gate allow/deny decision, exact canonical refusal when denied, effective policy digest; no policy body), **P2** (refusal name `AgentFenceDenied`/canonical policy refusal + correlation, ignoring only actor/transport), and **P3** (allowed projection digest or committed revision/graph hash/export digest; allowed-only, never excluded text or whole-file hash for fenced reads); expected human-unfenced vs agent-fenced difference is recorded as `equal:false` with exact `fenceDecision` difference (never false equality); traces carrying fence keys in business args, policy bodies, excluded source, or fake markers are refused `InvalidArgument`/`UnknownField`.
- **Release gate:** `collecting` (read-only) -> `collected`; `HarnessLayer` has a single identifier per layer: `docs`, `live-electron` (process/preflight leg), and `playwright` (PWS session suite); no duplicate alias/field; any `missing`/`park`/`fail`/lint error/pending decision marker yields `releaseReady:false`; `appGreen` additionally requires both `live-electron` and `playwright` pass.
- **Invariants:**
  - **INV-OH-D1:** every harness refusal uses a canonical name from `strata/canonical/refusals.json`; unknown name -> `SchemaMismatch`.
  - **INV-OH-D2:** no production state mutation exists on any harness path; test doubles mutate only in-memory/temp test state.
  - **INV-OH-D3:** export comparison is exact UTF-8 bytes + SHA-256; canonical graph comparison is exact canonical JSON equality; no normalization.
  - **INV-OH-D4:** assertion output and logs never echo fake marker values, secrets, tokens, cookies, request bodies, source text, raw host paths, or stack traces.
  - **INV-OH-D5:** envelope-green is never app-green; parks carry surface + reason; missing evidence is `missing`.
  - **INV-OH-D6:** fixture reads stay in fixture root; live leg writes only fresh temp profile/engine store; loopback service only.
  - **INV-OH-D7:** no wildcard refusal matching; expectations require exact canonical names/fields.
  - **INV-OH-D8:** all canonical limits/faults/tools/vectors/batteries are read from canonical JSON; no local duplicates or invention.
  - **INV-OH-D9 (D-04/D-12 fixtures):** per-file document goldens assert one built-in `Content` file root per `source-file` document, stable local node IDs with positions in values, annotation-only custom ontology types (`Block`/`Line`/`Declaration`/`Invocation`) never in `Node.kind`/`Edge.kind`, lowercase/reserved ontology names refused `ValidationError`, changed live-name redeclare `ConflictError`, unresolved/external invocations `target:null` with no fake Link and project validation `UnresolvedReference`; language fixtures assert TS/JS default, `UnsupportedLanguage` for unregistered language, and adapter registration through declared `ParserPort`/registry with no core branch.
  - **INV-OH-D10 (D-07 export oracle):** `compareExportBytes` compares exact UTF-8 bytes, SHA-256, and line count for interim `compileExport` output and future Gnosis compile response fixture `{documentId, revision, schema, text, sha256, lineCount}`; no normalization; engine-route export fixtures assert zero revision/change-row/journal mutation and retain the Emerald compiler as oracle/verifier only.
  - **INV-OH-D11 (D-09 AI tiers):** operator tier (`none`/`non-generative`/`non-code`/`full`) is never supplied by args; canonical `minAiTier` gate returns `AiTierDenied` before provider/handler call; `full` proposals apply only through explicit normal editor/refactor tools/gates; no background automatic write.
  - **INV-OH-D12 (D-10 Option A fixtures):** `emerald-test-run/1` goldens assert integer microseconds, half-up average, sorted rows, and summary consistency; tamper fixtures return `CoverageDataInvalid` with no stored record; transform/rewrite fixtures return `UnsupportedEdit`/`OperationUnsupported`; fixtures assume distinct `emerald-tests` module with no source rewrite and language-specific test adapters via the same `TestRunnerPort`/trace contract.
  - **INV-OH-D13 (D-17/D-18/D-21/D-22 boundaries):** bridge-auth fixtures fail closed `Unauthenticated` with zero engine call/mutation and no retry while `provident-electron` `^0.6.0` host capability is available (FR-FOUNDATION-01 addressed; fixture path stays fail-closed when no authenticated host capability fixture is enabled); wrong `aud`/scope/module/service, invalid time predicates (`exp<=now`/`exp<=iat`/`exp-iat>300000`/`iat>now+30000`), `jti` replay, revoked ids, and retired/unknown `kid` are also `Unauthenticated` zero engine call; D-21 fixtures require the opaque per-call `InvocationHandle` and host-minted signed principal claims (`sub`/`module`/`roles`/`kind`/`transport`/`sessionId`/`iat`/`exp`/`jti`/`kid`/`aud`/`scope`) with `Authorship` derived only via canonical `mapAuthorship` (missing/forged/mismatched handle or claims fail closed); D-22 fixtures require the authenticated host→bridge control channel for key provisioning/rotation overlap/retirement and immediate principal/session/module/jti revocation (deactivation/logout next call denied; unauthenticated/malformed/oversized control messages (`>MAX_CONTROL_MESSAGE_BYTES` pre-parse -> `OversizeInput`) rejected with zero state change); body `caller`/`actor`/`authorship`/principal/authority overrides are `UnknownField`; capability/control-channel/principal headers never appear in args/logs/status/render/store; closed business tool args carrying `correlationId`/`requestId`/`actor`/`principal`/`roles`/`authority`/`origin`/`actingAgent`/`action` are `UnknownField` and `HarnessContext` remains closed to correlation/request IDs; opaque handles/claims never serialize into args/context/logs/reports. Live foundation test-only battery seam absence (FR-FOUNDATION-03) yields narrow park/partial, never pass/app-green.
  - **INV-OH-D14 (D-19/D-23/D-24 review fixtures/assertions):** staging is non-authoritative (zero Gnosis authority mutation/create call before Approve), crosses modules only via correlated `emerald.review.stageRequest`/`stageReply` bus envelopes (no `ReviewStorePort`/sibling call), returns shared `ReviewStageResult`/`ReviewHighlightRange[]`, emits `emerald.review.staged` metadata only, and refuses full queue `MAX_PENDING_REVIEWS` with `OversizeInput`; `editor-ui` review action handler is sole approver, staged refactor candidates approve via `gnosis-store.approveStagedBatch` (RC registers no committer/never commits approved reviews), and direct non-review `emerald.refactor.apply` keeps `CascadePlanStale`; Approve commits conflict-checked and drops highlight, silent without comment; Reject reverts/discards pending, silent without comment and zero authority delete/create for absent prior state; Revise always pings the acting agent; non-empty bounded comment logs `emerald.review.comment` once with redacted copy and returns intact comment only on the separate agent-feedback path (`MAX_REVIEW_COMMENT_CHARS`); stale/conflict Approve refuses `ConflictError` with zero authority mutation, clears candidate and keeps `stale` metadata tombstone listed; expiry via `review.expire` performs `pending -> stale` tombstone (candidate cleared, retained until pruning/withdraw, pending filter excludes stale, stale listed) and late action refuses `ConflictError` (withdrawn/unknown `InvalidState`); queue filters are AND over canonical `ReviewFilter` metadata allow-list only (origin `ChangeOrigin` incl. human; optional timeRange from/to) with canonical filter/chip nodes, exact count and named empty state; bulk acts only on carried active-filter snapshot with whole-snapshot revalidation, `ConflictError` zero mutation on drift/new/stale, hidden items untouched, zero matches disabled with no action sent, and deterministic project-group atomic Approve All ordered `projectId asc, reviewId asc`.
  - **INV-OH-D15 (D-20 review-action authority):** review action tools are group `emerald-review` with canonical UI mappings, window admin (Emerald Operator authority) only, `mcpExposed:false`, `selfApprovalDenied:true`, `reviewGated:false`; MCP/LLM/agent/guest/user and self-approval callers are refused `NotAuthorized`/`SessionRequired` with zero mutation/event/feedback; origin/provenance (`ChangeOrigin` incl. human explicit routing) comes from trusted transport/context only and args `origin`/`actingAgent`/`authority`/`action` are `UnknownField`; canonical per-tool `reviewGated` metadata matches `toolCatalog` (true for `reviewPolicy.gatedTools` including `emerald.git.import_apply`; false for all others including review actions); D-31 explicit human-origin staging/self-approval allowance applies only to `emerald.git.import_apply` (human window admin) while agent/LLM/MCP self-approval remains denied.
  - **INV-OH-D16 (Playwright session):** sessions launch installed runtime with fresh temp profile/store, canonical readiness nodes, canonical `layout.json` selectors (including `emerald-review-filter-target`, `emerald-review-filter-time`, `emerald-review-filter-chips`, and `emerald-review-filter-chip-agent|tool|subdir|origin|target|status|time`), real DOM events + parallel real MCP client, PWS-01..PWS-16 parity/refusal/log evidence; PWS-16 uses existing canonical selectors only and requires the FR-FOUNDATION-03 foundation test-only battery seam, else narrow park `foundation-battery-seam-unavailable` + `partial` (never pass/app-green) and fixture/fake evidence never substitutes; no `provident.dispatch` replacement for required real-click assertions; non-fresh profile/store refused, non-loopback/absent bridge-auth/display/electron narrow parks never pass; failure artifacts failure-only/post-redaction/checked with `assertRedaction`; no host profile/workspace writes, no orphan processes, no real secrets; `playwright` is the single Playwright layer identifier and does not duplicate/substitute `live-electron`.
  - **INV-OH-D18 (D-31 Git verification):** oracle-harness verifies Git behavior through inert fixtures, `FakeGitPort`/`FakeGitProfileCatalog`/`FakeGitProcessRecorder` test doubles, `assertGitSync`/`assertGitArgvSafety`/existing assertions, and black-box declared `GitPort`/tool/event-bus/layout seams only; it never spawns host `git` in core tests, never imports `git-management` internals, performs no network/remote/credential/hook operations, and writes no Gnosis/worktree outside caller temp roots. Profiles are operator-approved opaque `profileId`/`worktreeRootRef`/`gitDirRef` only (absolute host paths never in args/logs/events/render/reports; no remote/credential fields; `MAX_GIT_PROFILES` bound; absent/unknown/unapproved -> `GitProfileNotFound`). Child-process evidence asserts fixed `git` executable, `shell:false`, closed argv allowlist/`--end-of-options`, no caller options, rejected option/path/`.git`/symlink injection, sanitized env/config with hooks/filters/fsmonitor/attributes/credential helpers/protocols disabled or admission-refused, per-profile lock, timeout/stdout/stderr caps and zero mutation on faults; missing/unsupported network/remote op -> `OperationUnsupported`; dirty/untracked checkout -> `GitWorktreeDirty`. Export apply revalidates and writes worktree only (zero Gnosis mutation); import apply parses via `CodeGraphPort` with committed `previousGraph` stable IDs and stages homogeneous review items (one modify batch via extended `approveStagedBatch`, per-file add via `approveNewSourceDocument`, per-file delete via new `approveStagedDeletion` invoked only by `editor-ui`) over correlated D-23 event bus with zero Gnosis/Git mutation before approval; `emerald.git.import_apply` is always staged with explicit human-origin staging/human self-approval allowance (human window admin only) while agent/LLM/MCP self-approval is denied; stale/conflict/dirty/deletion drift refuses `ConflictError`/`GitWorktreeDirty` with zero authority/Git/FS mutation; active agent fences default-deny all 12 `emerald.git.*` tools before any Git/Store/CodeGraph call (human window UI unfenced; Git-specific fence scope deferred); UI actions map 1:1 with P0–P3 parity; logs/reports/events/parity/gate never leak host paths/root refs/tokens/credentials/remote URLs/hook stderr/diff/source/commit bodies/argv/env/stacks; optional real-git leg narrow park `git-unavailable`; planned PWS-17 parks narrowly under FR-FOUNDATION-03 (`foundation-battery-seam-unavailable` + `partial`, never pass/app-green); no wildcard or accepted exception.
  - **INV-OH-D17 (D-30 agent-fence verification):** oracle-harness verifies only through inert fixtures, assertions, fakes wrapping shared-contracts pure evaluator, and black-box owner seams; it never enforces production fence semantics or reimplements validation/intersection/projection/anchor/review logic. `HarnessContext`/business args never carry principal/fence authority (reserved fence/policy/scope args -> `UnknownField`); trusted fixture handles/seeds are closed fixture/fake inputs only. Closed `emerald-agent-fence/1` policy snapshot/request envelope validated/digested via shared-contracts; malformed/unknown/digest mismatch/strict missing rule fails closed (`SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`), limits `MAX_FENCE_POLICIES`/`MAX_FENCE_RULES`/`MAX_FENCE_RANGES`/`MAX_FENCE_REQUEST_BYTES`, policy IDs fixed fixture literals, fixed clock/IDs/digests (no wall clock). Effective fence = intersection of applicable blanket + per-principal + request envelope (only narrows); allowed-only projection has no excluded text/graph names/relations/whole-file export hash/hidden counts/post-ranking leaks; sections are open intervals strictly between immutable stable line-node anchors with insertion-preserving IDs and no numeric fallback (tamper/missing/ambiguous/deleted/reordered/stale fail closed zero mutation; new files need whole-file grant); alternate tools default-deny unless scoped with zero handler/provider/store calls on pre-handler denial; provider/embedding caches partitioned or disabled across fences with zero cross-fence hits; review staging binds immutable fence snapshot/digest, approval revalidation narrowing/revocation/digest-change/widening -> `ConflictError` stale zero mutation, human approval never widens and D-20 human review actions stay unfenced, bulk revalidates carried item/group fence bindings; parity compares fence decision P1/P2/P3 with no excluded content; logs/errors/events/exports/caches/review bus payloads/parity/gate never leak excluded source/raw path/policy body/token/capability/body/stack; `AgentFenceDenied` one structured redacted record; FR-FOUNDATION-03 seam absence is narrow park/partial never app-green; no wildcard/no accepted exception.

## 4. Validation order and refusal mapping

Every public operation follows the fixed order:

| Step | Check | Refusal (canonical) |
|---|---|---|
| 1 | context present/closed (`HarnessContext` only `correlationId`/optional `requestId`); shape, regex, `MAX_CORRELATION_ID_CHARS`; extra actor/principal/authority/role keys refused | `MissingField`, `InvalidArgument`, `ValueOutOfRange`, `OversizeInput`, `UnknownField` |
| 2 | input/expectation/corpus/trace/args is plain object; required keys present; unknown keys rejected; exact types; transport context, authority, origin/action keys and D-30 reserved fence/policy/scope keys inside closed business tool args (`correlationId`/`requestId`/`actor`/`principal`/`roles`/`authority`/`groups`/`caller`/`origin`/`actingAgent`/`action` plus fence/policy/scope keys) -> `UnknownField`; `HarnessContext` extra actor/principal/fence/authority/role keys -> `UnknownField` | `MissingField`, `UnknownField`, `InvalidArgument` |
| 3 | bounds: payload bytes, array counts, string lengths, path chars, depth, export bytes, review counts/comments, fence policy/rule/range/request bytes, Git profile/list/status/diff/log/branch/path/preview/message/output/timeout bounds using canonical limits (`MAX_PENDING_REVIEWS`, `MAX_REVIEW_COMMENT_CHARS`, `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES`, `MAX_GIT_PROFILES`, `MAX_GIT_PROCESS_TIMEOUT_MS`, `MAX_GIT_OUTPUT_BYTES`, `MAX_GIT_STDERR_BYTES`, `MAX_GIT_DIFF_FILES`, `MAX_GIT_DIFF_LINES`, `MAX_GIT_LOG_ENTRIES`, `MAX_GIT_FILES`, `MAX_GIT_BRANCHES`, `MAX_GIT_PATHS_PER_OP`, `MAX_GIT_SYNC_FILES`, `MAX_GIT_PREVIEW_AGE_MS`, `MAX_ACTIVE_GIT_PREVIEWS`, `MAX_GIT_COMMIT_MESSAGE_CHARS`) | `OversizeInput`, `ValueOutOfRange` |
| 4 | path normalization/jail and UTF-8 well-formedness (lone surrogates rejected) | `PathInvalid`, `PathOutsideProject`, `InvalidArgument` |
| 5 | canonical schema/name/semantic checks: fixture schema, refusal/fault/tool/battery/AV/review-event names (incl. `stageRequest`/`stageReply`), per-tool canonical `reviewGated` metadata (`toolCatalog`), reviewId grammar, review origin (`ChangeOrigin` incl. human)/status/action, shared `ReviewHighlightRange`/`ReviewStageResult` shape, canonical `ReviewFilter` allow-list + canonical filter/chip nodes, D-30 closed `emerald-agent-fence/1` policy snapshot/request envelope/principal-seed schema and canonical policyDigest via shared-contracts (malformed/unknown/digest mismatch/strict missing rule), allowed-only projection shape, stable-anchor descriptors, D-31 Git profile/sync/deletion/argv fixture shapes with opaque refs and canonical Git tool/group/pane/action/event names, graph shape, per-file doc/ontology type-name grammar (lowercase/reserved -> `ValidationError`), language adapter registry, AI `minAiTier`, test-run schema, export response schema, log schema, canonical selector template from `layout.json` | `SchemaMismatch`, `ApprovalRequired`, `GraphInvalid`, `ValidationError`, `UnsupportedLanguage`, `InvalidArgument` |
| 6 | preconditions/state: scope restore, fake-store revision/batch, auth matrix, D-20 review-action authority/self-approval denial (`NotAuthorized`/`SessionRequired`), D-24 sole `editor-ui` approver via `gnosis-store.approveStagedBatch` (no RC committer), stale/conflict review (`ConflictError`), expiry/conflict `pending -> stale` tombstone late action (`ConflictError`; withdrawn/unknown `InvalidState`), queue full `MAX_PENDING_REVIEWS` (`OversizeInput`), review absent-prior zero-authority check, D-30 fence out-of-scope/projection/anchor/alternate-tool/widening denial (`AgentFenceDenied`/`ApprovalRequired`/`ConflictError` zero mutation; zero handler/provider/store calls pre-handler), AI tier (`AiTierDenied`), bridge auth fail-closed (`Unauthenticated`/`UnknownField`; incl. wrong aud/scope/module/time-predicate/lifetime/jti/revoked/kid, D-21 invocation-handle/signed-claims, D-22 control-channel key/revocation), Option A test transform (`UnsupportedEdit`/`OperationUnsupported`), export stale revision (`ConflictError`), fresh profile/store/DISPLAY/bridge-auth/electron park, FR-FOUNDATION-03 PWS-16/PWS-17 seam-unavailable narrow park/partial, D-31 Git profile/argv/path-jail/read-only/dirty/sync conflict/stale/deletion approval refusal (`GitProfileNotFound`/`GitWorktreeDirty`/`PathInvalid`/`PathOutsideProject`/`UnknownField`/`SchemaMismatch`/`ConflictError`/`ReadOnlyProject`/`OperationUnsupported` zero Git/Gnosis/FS mutation; fence default-deny all `emerald.git.*` before any Git/Store/CodeGraph call; always-staged human-origin allowance with agent/LLM/MCP self-approval denied; optional real-git `git-unavailable` narrow park) | `ConflictError`, `OversizeInput`, `Unauthenticated`, `ValidationError`, `NotAuthorized`, `ToolGroupDisabled`, `ReadOnlyProject`, `AiTierDenied`, `SessionRequired`, `AgentFenceDenied`, `ApprovalRequired`, `UnsupportedEdit`, `OperationUnsupported`, `InvalidState`, `ExportMismatch`, `EngineUnavailable`, `GitProfileNotFound`, `GitWorktreeDirty`, `PathInvalid`, `PathOutsideProject`, `UnknownField`, `SchemaMismatch` or narrow park value including `display-unavailable`, `bridge-auth-unavailable`, `electron-unavailable`, `non-loopback-service`, `foundation-battery-seam-unavailable`, `git-unavailable` |
| 7 | test-double side effect only: in-memory fake store/review-fixture mutation or temp test root write; no source rewrite, no engine call on bridge-auth refusal, no provider/handler call on tier refusal, no handler/provider/store call on agent-fence pre-handler denial, no Electron launch when Playwright parked; Playwright temp profile/store cleanup | no production mutation; atomic rollback on failure |
| 8 | post-condition/assertion/oracle check: digests, line count, revision/hash, checks | mismatch -> `AssertionResult{passed:false}` or comparator `equal:false`; never a silent pass |

A refusal at any step returns before step 7 and leaves caller inputs, fixtures, production state, and sibling state unchanged. A refusal on a harness operation logs once at the owning harness boundary. Unexpected callback failure becomes `InternalError` with redacted detail. Bridge-auth refusals make zero engine call; `AiTierDenied` makes zero provider/handler call; review-action/stale/expired/absent-prior refusals make zero authority mutation/create/delete call; agent-fence pre-handler denials make zero handler/provider/store calls and zero mutation; `UnsupportedLanguage`/`UnsupportedEdit` make no parser/source mutation; parked Playwright preflight never launches Electron; FR-FOUNDATION-03 PWS-16 seam-unavailable narrow park/partial never launches or claims pass/app-green.

## 5. Logging and redaction contract

- Harness emits one structured record per harness refusal through the `shared-contracts` logger to a harness-owned sink/test artifact: `subsystem:'oracle-harness'`, `event`/`operation` one of `fixture-load`, `make-fixture-project`, `compare-graph`, `compare-export`, `assert-refusal`, `assert-log`, `assert-redaction`, `assert-review-action`, `assert-review-queue`, `with-clock`, `with-id`, `with-fault`, `fake-store`, `fake-provider`, `battery`, `preflight-live-leg`, `live-electron-leg`, `preflight-playwright`, `playwright-session`, `parity`, `release-gate`.
- Required fields from canonical `logSchema`: `level`, `subsystem`, `event`, `operation`, `correlationId`, `at`. Refusal records also include `refusal` (canonical name), `subject`/`field` when known, and redacted `detail` bounded to `MAX_LOG_DETAIL_CHARS`. `level` comes from canonical refusal metadata.
- **Review events/comments:** D-23 staging transport uses correlated canonical `emerald.review.stageRequest`/`emerald.review.stageReply` envelopes over the foundation event bus (closed/bounded; no `ReviewStorePort` provider port; reply carries `reviewId`/shared `ReviewStageResult` or canonical refusal). Canonical `emerald.review.staged` carries metadata only (reviewId, origin, actor, tool, targets, highlights; no source text/secret). `emerald.review.approved`/`emerald.review.rejected`/`emerald.review.revise` omit comment when empty; any non-empty comment emits `emerald.review.comment` once per item/action with payload `{reviewId, action, comment, actingAgent, target, at}` bounded by `MAX_REVIEW_COMMENT_CHARS` (structured copy redacted/bounded to `MAX_LOG_DETAIL_CHARS`). The structured log/event copy is redacted for secrets/tokens/cookies/capabilities/source bodies; the separate agent-feedback path returns the bounded intact comment to the acting agent. Assertions check both copies and never require marker-free agent-only feedback, while marker values never appear in logs/events/render/export/parity/gate.
- **Never logged:** fake marker values (except the bounded intact agent-feedback assertion boundary), real secrets/tokens/cookies/passwords/capability material, `authorization`/`bearer` material, per-activation host capability/principal headers (`Authorization`, `X-Provident-Module`, `X-Provident-Correlation` values), request bodies, source text, raw host paths, stack traces, provider/engine response bodies, fixture payload contents, review source bodies, excluded lines/sections, policy bodies, or fence request-envelope contents. `subject` uses bounded fixture/case/document/correlation/review IDs or SHA-256 prefixes; `detail` names canonical fields/limits/checks only (bounded tool/tier/language fields for `AiTierDenied`/`UnsupportedLanguage`; route/subject only for bridge-auth refusals; actor principal id (never token) and bounded opaque policy id/digest only for `AgentFenceDenied`, with generic detail and no excluded source/policy body). Agent-fence verification reuses existing harness operations (no new canonical event ID); `AgentFenceDenied` (`warn`) emits one structured redacted record; log/error no-leak sweep asserts absent markers across logs/errors/events/projections/exports/caches/review bus payloads/parity/gate, reporting marker/key reference labels only.
- **D-31 Git logs/redaction:** Git verification reuses existing harness operations and canonical event `emerald.git.changed` (no new canonical event/tool/refusal/limit ID); canonical refusals `GitProfileNotFound` (`info`) and `GitWorktreeDirty` (`warn`) plus shared `ConflictError`/`PathInvalid`/`PathOutsideProject`/`UnknownField`/`SchemaMismatch`/`OversizeInput`/`ReadOnlyProject`/`OperationUnsupported`/`AgentFenceDenied`/`NotAuthorized`/`SessionRequired` log once through the shared schema with `subsystem:'oracle-harness'`; faults `git.process`/`git.profile`/`git.conflict`/`git.fs` return canonical `Outcome` refusals only. Never logged: absolute host/worktree paths or raw root refs, tokens/credentials/SSH keys/remote URLs, hook/filter stderr, raw argv/env, diff/source/commit bodies, stack traces, or fake marker values; `subject` is bounded opaque `profileId`/project/path/tool/reviewId/hash and `detail` names canonical fields/limits/checks only; `assertGitSync`/`assertGitArgvSafety`/`assertRedaction` report marker/key reference labels only, never values.
- Assertion mismatch checks report forbidden content by marker reference ID or key label, never by the marker value. Captured production logs are asserted separately from harness logs; the harness is not an audit authority. Playwright failure artifacts (trace/screenshot, no video default) are sanitized before retention and checked by `assertRedaction`; raw artifacts that fail redaction are deleted and the session fails with a redacted log.
- A `LogSink` write failure is contained; harness assertions still return `Outcome` without crashing the caller.

## 6. Happy-path and malformed behavior

- **Happy:** fixture manifest verifies and returns deterministic minimal-ts project with one manifest document, three per-file `source-file` docs, golden Gnosis wire/ontology annotation fixtures, golden test-run fixture, and TS/JS adapter fixtures; golden graphs compare equal; golden exports compare byte-identical UTF-8 + SHA-256 + line count for interim `compileExport` and future Gnosis compile response fixture; assertions pass on canonical refusal/log records; D-09 tier matrix allows only tier-permitted tools and per-tool `reviewGated` matches canonical metadata; D-10 test-run golden record matches derived `emerald-test-run/1` expectations; D-19/D-23/D-24 review fixtures pass for correlated bus stageRequest/stageReply/no-authority, full-queue `OversizeInput`, silent/comment Approve via sole editor approver/`approveStagedBatch`, existing/absent Reject, Revise ping, stale/conflict and expiry `pending -> stale` tombstone with late `ConflictError`, `review` ID kind, origin/provenance (incl. human explicit control), canonical filter/chip nodes/count/empty state, and snapshot-scoped bulk atomicity ordered `projectId asc, reviewId asc`; D-20 window admin (Emerald Operator authority) review actions succeed while MCP/agent denials refuse; D-30 agent-fence fixtures validate closed `emerald-agent-fence/1` snapshots/envelopes/digests via shared-contracts, intersect blanket+per-principal+request fence (request narrows only), return allowed-only projection views without excluded text/graph names/relations/whole-file export hash/hidden counts, preserve stable line-node anchors across in-section inserts with exact golden graph/export bytes, default-deny alternate tools with zero pre-handler calls, isolate two-agent provider/embedding caches (`crossFenceHits:0`), bind review staging/approval to fence digest (narrowing/revocation/digest change/widening -> `ConflictError` stale zero mutation; human approval never widens; bulk revalidates item/group bindings), compare fence decisions at parity P1/P2/P3, and sweep logs/errors/artifacts for no leak; seams return fixed timestamps/IDs and inject canonical faults once (`review.expire` moves pending to stale tombstone); fake store commits with exact revisions and atomic batches (authenticated host-capability invocation-handle fixture with valid claims/`kid`/`aud`/scope/module/time-predicate/unique `jti` and D-22 control-channel key/revocation lifecycle only for authorized bridge path; `mapAuthorship` derivation); parity equal cases match per P0–P3; battery reports carry explicit layers including `docs`/`playwright`/AV mappings; preflight with usable DISPLAY/xvfb, fresh temp profile/store, installed host, loopback endpoint, and authenticated bridge capability allows live/Playwright legs; Playwright sessions launch fresh Electron app, use canonical selectors (incl. new filter/chip nodes), real DOM events + parallel MCP client, cover PWS-01..PWS-16, and produce layer `playwright` reports (PWS-16 uses existing canonical selectors only; FR-FOUNDATION-03 seam absence is narrow park/partial, never pass/app-green); release gate emits `appGreen:true` only when every required layer (`unit`/`integration`/`envelope`/`oracle`/`docs`/`live-electron`/`playwright`) and oracle/docs evidence passes; D-31 Git fixtures load manifest-verified opaque profiles/fake worktree state (fixed clock/IDs, no host git spawn/network/remote/credential/hook), local Git operations match golden bounded outputs with argv/config/path-jail hardening, export sync matches exact golden compiled exports/graphs/targets with zero Gnosis mutation, import sync classifies add/modify/delete and stages homogeneous review items over D-23 event bus with always-staged/explicitHumanStaging human-window-admin self-approval allowed while agent/LLM/MCP denied, reviewed deletion only via `editor-ui` -> `gnosis-store.approveStagedDeletion`, active fences default-deny all Git tools before any call, UI/MCP parity records P0–P3, and optional real-git leg parks narrowly `git-unavailable` when absent; Playwright PWS-17 Git pane session is planned per `FR-EMERALD-03` and parks narrowly under FR-FOUNDATION-03.
- **Malformed/invalid:** wrong shape/type, missing/extra keys, transport context/authority/origin/action keys inside business args, noncanonical names/schemas/selectors, noncanonical highlight/outcome shapes, per-tool `reviewGated` metadata conflict, lowercase/reserved ontology names, unregistered language, unsupported AI tier, export route stale/schema/401, oversize/deep input, hostile paths, fixture digest tampering, invalid clock/ID/fault specs, stale revisions/conflicts, unauthorized principals, review MCP/agent/self-approval and guest/user window calls, stale/expired review approval and late tombstone action, absent-prior Reject/Revise, oversize review comments, full review queue, hidden/new/stale bulk snapshot drift, missing `stageRequest`/`stageReply` correlation or forbidden ReviewStorePort/sibling call, tampered traces, source-transform/rewrite requests, bridge-auth missing/wrong/expired/revoked capability, wrong aud/scope/module/service, invalid time predicates (`exp<=now`, `exp<=iat`, `exp-iat>300000`, `iat>now+30000`), `jti` replay, retired/unknown `kid`, missing/forged/mismatched D-21 invocation handle/signed claims, unauthenticated/malformed/oversized D-22 control-channel message (invalid controlAuth -> `Unauthenticated` zero state change), or body identity overrides; D-30 malformed/unknown-schema/digest-mismatched policy or strict-mode missing matching rule (`SchemaMismatch`/`ApprovalRequired`/`InvalidArgument`), over-limit `MAX_FENCE_POLICIES`, `MAX_FENCE_RULES`, `MAX_FENCE_RANGES`, `MAX_FENCE_REQUEST_BYTES` (`OversizeInput`), request-envelope widening/principal-grant attempt (`AgentFenceDenied`/policy refusal), fence/policy/scope keys in ordinary business args (`UnknownField`), out-of-fence read/write/export/graph/search/refactor/test (`AgentFenceDenied`/canonical policy refusal zero handler/provider/store call), excluded-text/graph-name/relation/whole-file-export-hash/hidden-count leak in projection/error/cache/log/event/parity/gate, anchor tamper/missing/ambiguous/deleted/reordered/stale (`AgentFenceDenied`/`ConflictError` zero mutation no numeric fallback), review fence narrowing/revocation/digest-change/widening/bulk drift (`ConflictError` stale zero mutation), D-31 Git unknown/absent/unapproved profile (`GitProfileNotFound`), over-`MAX_GIT_`-prefixed canonical limits limits, option/path/`.git`/symlink/argv injection, unsafe hooks/filters/fsmonitor/attributes/credential/remote/submodule config, read-only mutation, dirty/untracked checkout (`GitWorktreeDirty`), missing/unsupported network/remote op (`OperationUnsupported`), export Gnosis/worktree drift or overwrite conflict (`ConflictError` zero writes), import stale/conflict at preview/apply/approval (`ConflictError` zero Gnosis/Git mutation), mixed-kind global batch attempt, agent/LLM/MCP self-approval or human approval widening, non-`editor-ui` deletion invocation, fence-active Git call before gate (`AgentFenceDenied` zero handler/Git/Store/CodeGraph calls), or host path/root ref/token/credential/remote/hook stderr/diff/source/commit body/argv/env leak -> canonical refusal or assertion/oracle mismatch as applicable; structured redacted log on refusal; zero production mutation/engine/provider/authority/Git/FS call as applicable; no throw/unhandled rejection.
- **Comparator/assertion mismatch:** returns `equal:false` or `passed:false` with deterministic bounded difference; never reported as pass and never mutates state.
- **Park behavior:** live leg without usable DISPLAY, with non-fresh profile/store, non-loopback service, missing host binary, or absent authenticated bridge capability returns an explicit narrow park (`surface` + `reason`, including `bridge-auth-unavailable`) and `status:'park'`; Playwright session without usable DISPLAY and unavailable xvfb returns narrow `park: {surface:'playwright-session', reason:'display-unavailable'}` (plus `electron-unavailable`/`non-loopback-service`/`bridge-auth-unavailable` when applicable) with no launch; PWS-16 when the FR-FOUNDATION-03 foundation test-only battery seam is unavailable returns narrow `park: {surface:'playwright-session'|'live-electron', reason:'foundation-battery-seam-unavailable'}` (`status:'park'`, integration-review `partial`), no launch and no fabricated live evidence, never pass; fixture/fake agent-fence evidence never substitutes; planned PWS-17 Git pane session follows the same FR-FOUNDATION-03 narrow park (`surface:'playwright-session'`, reason `foundation-battery-seam-unavailable`, `status:'park'`, `partial`, never pass/app-green) and uses existing canonical `layout.json` nodes/actions only, with fixture/fake Git evidence never substituting; optional real-git temp-root leg parks narrowly `park: {surface:'real-git-leg', reason:'git-unavailable'}` with no spawn when host `git` is absent and never pass; release gate records park and `appGreen:false`/`releaseReady:false`; a parked Playwright or real-git leg never counts as app-green and never silently skips. Observed gaps reported: `pws-16.spec.ts` absent and L1 PWS-17 row absent.

## 7. Attack-vector mapping

- **D-19/D-20/D-23/D-24 review fixtures/assertions (continued):** the harness asserts `emerald.review.stageRequest`/`stageReply` correlation and closed/bounded payloads, no `ReviewStorePort` or sibling call, `ReviewStageResult`/`ReviewHighlightRange` shared shapes, per-tool canonical `reviewGated` metadata, sole `editor-ui` approver via `gnosis-store.approveStagedBatch`, stale/expiry tombstones with late `ConflictError`, queue full `OversizeInput`, canonical filter/chip nodes, and bulk ordering `projectId asc, reviewId asc`; all review events/comment redaction and D-20 authority assertions remain exact (no wildcards).

## 7. Attack-vector mapping

Relevant global vectors: `AV-22` (Git worktree path jail escape/.git/symlink tampering/argv-option injection fixtures, `assertGitArgvSafety`, `PathInvalid`/`PathOutsideProject`/`UnknownField`/`InvalidArgument`/`SchemaMismatch` zero-mutation assertions, battery `ATK-E2E-14`), `AV-23` (Git child-process hooks/filters/fsmonitor/attributes/credential/remote/protocol exfiltration fixtures, sanitized env/config/local-only/network-none assertions, `OperationUnsupported`, battery `ATK-E2E-14`), `AV-24` (Git-to-Gnosis sync review/conflict/stale/deletion/widening/silent-delete fixtures, homogeneous review staging, always-staged human-origin allowance with agent/LLM/MCP self-approval denied, `approveStagedDeletion` editor-ui-only authority, fence default-deny, zero mutation/authority-hash assertions, battery `ATK-E2E-15`); `AV-01` (auth/principal matrix, D-20 window-only review-action authority/MCP denial, self-approval denial, AI tier gate fixtures and parity P1), `AV-02` (token/bridge/capability redaction, D-17/D-21/D-22 fail-closed bridge-auth fixtures including wrong aud/scope/module/time-predicate/lifetime/jti replay/revocation/key rotation/invocation-handle and control-channel tests, live/Playwright loopback isolation and trace redaction), `AV-03` (hostile path corpus and fixture path jail), `AV-04` (malformed graph/source corpus, D-04 per-file/ontology and D-12 language-adapter fixtures), `AV-05` (stale-revision/concurrency, fake-store atomicity, bridge identity binding, review stale Approve/ConflictError/zero mutation, tombstone lifecycle, bulk snapshot drift), `AV-06` (broken/stale reference fixtures and `UnresolvedReference`), `AV-07` (oversize/deep parser inputs), `AV-08` (prompt-injection fixtures data-only, D-09 AI tier authority, Review Required staging barrier for LLM/MCP origins, D-23 event-bus staging), `AV-09` (redaction/log/report assertions, no capability/context leakage, review comment log-redacted vs intact agent feedback, Playwright artifact redaction), `AV-10` (closed harness/expectation/args inputs, D-18 context smuggling, review origin/actingAgent/action args, noncanonical names/selectors/highlight shapes, per-tool metadata conflicts), `AV-11` (boundary/ownership isolation including language adapter separation, no sibling internals, event-bus-only review staging, scripts only adapters; OH-IT-15/OH-UT-23), `AV-12` (test-trace tampering and D-10 test-run/Option A fixtures), `AV-13` (fan-out/oversize descriptor caps, review queue full OversizeInput), `AV-14` (prototype-polluting graph JSON fixtures), `AV-15` (forged provider citations/authority and AI tier fixtures), `AV-16` (D-07 export byte-identity oracle for interim/Gnosis rejected export request and no normalization), `AV-17` (fixture/corpus integrity, canonical drift, D-04 ontology fixture checks, D-30 malformed policy/digest/strict fail-closed, and gate evidence honesty including Playwright park/layer separation and FR-FOUNDATION-03 seam-unavailable narrow park), `AV-18` (live leg/Playwright no direct-write bypass, fresh profile/temp engine store, canonical selectors/real DOM events, fail-closed bridge auth), `AV-19` (D-30 fence bypass/scope widening/alternate-tool escape: closed policy/request intersection via shared-contracts, request envelope narrowing-only, reserved fence/policy/scope args `UnknownField`, default-deny alternate tools with zero handler/provider/store calls and `AgentFenceDenied`, review widening refusal, UI/MCP/alternate-tool parity), `AV-20` (D-30 fenced read projection/cache/review/log leak: allowed-only projection with no excluded text/graph names/relations/whole-file export hash/hidden counts, no post-ranking leak, provider/embedding cache partition/disable with zero cross-fence hits, review fence-digest binding/approval non-widening, no excluded source/policy body/secret in logs/errors/events/exports/review bus payloads/parity/gate), `AV-21` (D-30 line-node anchor tampering/stale anchor: open interval between immutable stable anchors, insertion-preserving IDs, sequential edit identity + final candidate diff, tamper/missing/ambiguous/deleted/reordered/stale anchor fail-closed `AgentFenceDenied`/`ConflictError` zero mutation no numeric fallback, golden graph/export bytes exact). Detailed mitigation, tests, and batteries (including `ATK-E2E-13`) are in `L3/attack-surface.md`.
## 8. Test seams and observability

- In-memory collecting `LogSink`, fixed `ClockPort`/`IdPort` specs, canonical fault predicates (including `review.expire`), fixture manifest/path jail, deterministic size builders, temp fixture/import/profile/engine roots, fake `CodeStorePort`/bridge-auth/provider/catalog doubles, injectable env/process seam for live/Playwright preflight, Playwright Electron launch/MCP-client/canonical-selector/trace-redaction seams, and immutable report snapshots.
- Ruling fixture/seam set: D-31 Git fixtures/fakes (`git/**` manifest-verified profiles with opaque refs, status-diff-log/branches-commit-checkout, sync-export/import golden graphs/exports/targets, deletion/conflict/stale/dirty, argv-recorder/log-sweep/redaction markers, PWS-17 data; `makeFakeGitPort` in-memory `GitPort` snapshot/counters, `makeFakeGitProfileCatalog`, `makeFakeGitProcessRecorder` test-only argv/env recorder with no host git spawn; `assertGitSync`/`assertGitArgvSafety`; canonical Git tool/group/pane/action/event names from canonical JSON; optional real-git temp-root preflight/park `git-unavailable`; PWS-17 planned park/partial under FR-FOUNDATION-03; observations: `pws-16.spec.ts` absent, L1 PWS-17 row absent); D-04 per-file doc/ontology/gnosis goldens and refusal descriptors; D-07 interim/Gnosis rejected export request export samples and export-route descriptors; D-09 operator-tier seed + `ai-tiers.json` with per-tool `reviewGated` metadata and zero-provider-call assertion; D-10 raw trace/golden `emerald-test-run/1`/tamper/transform descriptors and fake `TestRunnerPort`; D-12 language-adapter descriptors and `UnsupportedLanguage` expectations; D-17/D-21/D-22 fail-closed bridge-auth fixture (wrong aud/scope/module, time-predicate/lifetime, jti replay, revoked, key rotation, invocation-handle/signed claims, authenticated host→bridge control-channel key provisioning/overlap/retirement/revocation) plus injectable authenticated host-capability seam (fake markers only); D-18 context-smuggling descriptors and closed `HarnessContext` checks; D-19/D-20/D-23/D-24 review-required pending/event-bus stageRequest-stageReply/action/sole-approver/tombstone/queue/filter/chip/bulk/authority fixtures and `assertReviewAction`/`assertReviewQueue`; D-30 agent-fence inert fixture corpus (`agent-fence/**`: closed policy snapshot/request envelope/principal seeds fixed clock/IDs/digests and fixed literal policy IDs, projection goldens, section anchor golden graphs/export bytes, alternate-tool/parity matrix, cache isolation, review binding, log sweep) + `makeFakeFenceResolver`/fence-aware catalog/store/provider call-count/cache evidence + `assertFencedProjection` + review fence-binding assertions + parity fence P1/P2/P3; Playwright PWS-01..PWS-16 session fixtures, fresh temp profile/store specs, canonical selector table (incl. filter target/time/chips), fake markers, trace-redaction specs, PWS-16 FR-FOUNDATION-03 seam-unavailable narrow-park seam.
- Harness refusals and assertion results are deterministic values; scripts write evidence JSON only under a test-owned output directory with layer labels (including `docs`, `live-electron`, and `playwright`) and park reasons. Gnosis rejected export request remains a tracked external dependency; FR-FOUNDATION-01 is tracked and addressed by `provident-electron` `^0.6.0`; FR-FOUNDATION-03 (foundation test-only battery seam) is an open tracked dependency (not an accepted exception) producing narrow park/partial for seam-dependent live/PWS-16 and planned PWS-17 rows; no accepted exception masks them. Git preview tokens use existing `preview` ID kind unless shared-contracts rules a distinct kind (open coordinator question); no stale pending-decision marker is recorded here.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
