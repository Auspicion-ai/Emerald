# Emerald — L1 End-to-End Test Plan

- **Status:** DRAFT — rulings recorded 2026-12-22; E2E/Playwright scenarios added.
- **Layer law:** pure-unit and envelope tests prove contracts, not the assembled app. A UI or persistence claim requires a live Electron leg with a fresh profile and rendered graph observed through the foundation + MCP surface.
- **Companions:** `strata/L1/playwright-session-tests.md` (Playwright session suite), `strata/L1/oracle-and-exceptions.md`, `strata/L1/attack-surface-analysis.md`, `strata/L1/component-breakdown.md`.

## 1. Test layers and release gates

| Layer | What it proves | Gate |
|---|---|---|
| Unit | pure validation, encode/decode, parser adapter, deterministic export, cascade planner, review staging/queue, log/refusal shapes, provider isolation | every `*-UT-nn` green; red set recorded before implementation |
| Integration | cross-port behavior over deterministic fakes and one real Gnosis instance/bridge | every `*-IT-nn` green; malformed cases assert refusal log and zero mutation |
| Envelope / foundation | module manifest admission, tool registration, UI authoring, store constraints under DOM shim | typecheck, module build, envelope battery |
| Process / live Electron | preflight boot, service lifecycle/auth handshake, real renderer DOM, MCP + UI same handler, persistence round-trip | `preflight`, `battery`, `divergence`, `ui`, `live-drive` (fresh profile, DISPLAY available) |
| Playwright session | real Electron UI clicks/keyboard/tabs/focus + MCP client in one session; rendered DOM, review queue, filters, bulk actions, relaunch/recovery | `npm run e2e:playwright` (fresh profile/engine store per session; DISPLAY or xvfb) |
| Oracle | byte-identical compiled exports, canonical graph golden fixtures, rendered DOM/state equality, deterministic clock/id/fault seams | `oracle` battery; any byte drift is a failure, not a warning |

A unit is not reported done from an envelope-green alone. A UI-overhaul or assembled-renderer claim needs the live leg; if a surface cannot be exercised, it is recorded as a narrow park with reason, not silently skipped (Playwright layer records `park:display-unavailable` only when no usable display).

## 2. E2E scenario catalogue

Each scenario is an end-to-end session with preconditions, steps, oracle assertions, required refusal/log checks, AV mapping, and Playwright session anchor where applicable.

| ID | Scenario | Preconditions / steps | Expected outcome / oracle | AV | Playwright |
|---|---|---|---|---|---|
| **E2E-01** | Fresh-profile boot and layout | fresh profile + fresh fake/real Gnosis store; launch app; inspect rendered panes/stage | `menus`, `workspace`, `tiles` + Emerald panes render; editor/explorer/review/tests surfaces exist; no console errors; bridge fails closed `Unauthenticated` on invalid/missing capability (`provident-electron` `^0.5.0`); canonical census/log line present | AV-02, AV-11 | PWS-01 |
| **E2E-02** | Auth and role gates | window admin session (Emerald Operator authority); guest/user/agent MCP tokens; disable `emerald-edit`/`emerald-tests`; attempt save/run/review | window admin allowed; guest/agent mutations denied `NotAuthorized`/`ToolGroupDisabled`; review actions denied to MCP/agent (`NotAuthorized`/`SessionRequired`); zero mutation | AV-01, AV-18 | PWS-11 |
| **E2E-03** | Project create + import TS file | create project via UI/MCP; import `a.ts` from operator-approved ImportProfile; open file | project manifest + per-file Gnosis doc; ontology types `Block`/`Line`/`Declaration`/`Invocation` declared/annotated, base `Node.kind=Content`; editor shows line numbers and token spans; no disk write | AV-03, AV-04 | PWS-02 |
| **E2E-04** | Human edit + save + export | edit declaration line in editor; save; reopen; export | draft committed with base revision; graph revision +1; `CompiledExport{text,sha256,lineCount,revision}` matches; highlighting none; no disk save | AV-16 | PWS-03 |
| **E2E-05** | MCP/UI parity edit | perform same edit operation via MCP tool and via real UI click; compare | same handler/gate/outcome shape; byte-identical graph/export digest and revision; disabled group hides/denies both | AV-01, AV-18 | PWS-04 |
| **E2E-06** | Unsaved draft recovery + conflict | edit without save; restart module/app; external commit changes revision; save old draft | draft recovered from `emerald-drafts`; stale base -> `BufferConflict`, zero mutation, draft remains; diff/rebase/discard works | AV-05 | PWS-13 |
| **E2E-07** | External stale save / CAS | open revision N; external writer commits N+1; save draft base N | `ConflictError`/`BufferConflict`, zero mutation, previous paint/draft intact; no blind retry | AV-05 | PWS-13 |
| **E2E-08** | Deterministic interconnect | edit const declaration in A; inspect symbol graph for refs/calls/constructions/assigns | every resolved relation targets declaration node; invocation `resolution` is `resolved`/`external`/`unresolved`; no heuristic/LLM edges; unresolved listed | AV-06 | PWS-05 |
| **E2E-09** | Cascade rename preview/apply | rename declaration exported from A and referenced in B/C with sibling declarations same line; preview; apply | preview lists exact ranges; apply uses one atomic batch; sibling IDs/refs unchanged via previousGraph; exports updated; no stale refs | AV-05, AV-06 | PWS-06 |
| **E2E-10** | Cascade stale/conflict | external commit after preview; apply old plan | `CascadePlanStale`/`ConflictError`; zero documents changed; preview consumed; re-plan required; no partial batch | AV-05 | PWS-06 |
| **E2E-11** | Refactor unresolved/ambiguous | fixture with unresolved same-name invocation or duplicate symbol | `UnresolvedReference`/`AmbiguousSymbol`; no preview token, zero write | AV-06 | PWS-06 |
| **E2E-12** | AI tiers matrix | operator config tiers `none`/`non-generative`/`non-code`/`full`; invoke semantic search, attribution query/propose, fact compile, full-tier proposal | none denies model/search `AiTierDenied`; non-generative allows embedding/decision search only; non-code adds facts/proposals; full adds comment/code proposals only through normal explicit save/refactor; no background writes | AV-08, AV-15 | PWS-09 |
| **E2E-13** | Review Required staging/actions | enable Review Required; LLM/MCP save/refactor/fact change; UI highlights; Approve without comment; repeat with comments; Revise; Reject (existing + new file) | no authority before Approve; Approve commits conflict-checked and drops highlight, silent without comment; comment logged+returned to agent for any action; Revise supersedes + pings agent; Reject reverts/deletes pending with silent/no-prior-state behavior; stale Approve `ConflictError` | AV-01, AV-05, AV-08 | PWS-07 |
| **E2E-14** | Review pane filters + bulk scope | stage several LLM/MCP changes from different agents/tools/subdirs; filter by agent/tool/subdir/origin/status/time/search; click Approve All/Reject All/Revise All | pane lists only unreviewed origin-labeled rows; chips + match count correct; bulk applies only active filtered snapshot; hidden items untouched; new/stale matching item -> `ConflictError` zero mutation + refresh; zero matches disables buttons | AV-01, AV-05 | PWS-08 |
| **E2E-15** | Prompt injection / provider failure | poisoned source/spec/evidence text + malformed provider citations/scores/authority fields | text treated as data; no tool dispatch without explicit call; invalid provider output `AttributionInvalid`/`ProviderError`, no fact/source mutation; citations resolve | AV-08, AV-15 | PWS-09 |
| **E2E-16** | Grounded fact compile/attribution | explicit `emerald.fact.compile`/`emerald.attribution.propose` with citations, authorship; query later | fact has ≥1 citation, authorship from signed principal; attribution record deterministic score/citations; no source graph mutation; duplicate key `ConflictError` | AV-10, AV-15 | PWS-09 |
| **E2E-17** | Debug test metrics + sandbox | run constrained `emerald.tests.run` under OS sandbox with fixed/real trace; malicious fixture tries host/workspace/bridge access; query latest | per-test executed-line counts + per-line total/average integer microseconds for most recent valid debug run; derived test-run doc stored; sandbox denies malicious access; latest paginates, no source mutation | AV-03, AV-12 | PWS-10 |
| **E2E-18** | Malformed/hostile corpus | bad graph/JSON/proto keys/paths/symlink/oversize/deep/unknown keys/timeouts/duplicate IDs across UI+MCP | each returns canonical refusal, structured redacted log with correlationId, zero mutation, no uncaught throw/unhandled rejection; previous paint retained | AV-03, AV-04, AV-07, AV-10, AV-14 | PWS-12 |
| **E2E-19** | Engine/bridge failure | stop bridge/engine; wrong/missing host capability/401; timeout/malformed answer/redirect | `Unauthenticated`/`EngineUnavailable`/`EngineError`; no fallback to disk/unauthenticated; UI named refusal; no token/cookie/capability in DOM/log; previous state stands | AV-02, AV-09 | PWS-11/13 |
| **E2E-20** | Export integrity + recovery | inject post-commit compile drift; pre-commit compile failure; corrupted graph | post-commit drift -> `ok:true` receipt `verification:'mismatch'` with committed revision, no false refusal; pre-commit `ExportFailed` no commit; corrupt graph `GraphInvalid` zero mutation | AV-16 | PWS-03 |
| **E2E-21** | Admission/namespace/event parity | install duplicate public leaf module; duplicate/unknown UI ids; `emerald.search.openFile` event from search to editor | duplicate leaf refuses module `app-namespace-claimed` atomically; invalid UI id maps to canonical `InvalidArgument`/`InvalidState`, prior paint retained; valid search event opens/focuses file line through editor's own tool | AV-11, AV-17, AV-18 | PWS-05/12 |
| **E2E-22** | Soak / reconnect | 200 edit/save/close + refactor/test cycles; bridge/engine restart; change-feed reconnect with cursor jump; review queue churn | no duplicate docs, no lost committed revision, resync re-reads affected graph, bounded queues/temp cleanup, review queue/limits hold, latest metrics remain queryable | AV-05, AV-13 | PWS-13 |
| **E2E-23** | Security/log redaction sweep | fake markers for bearer/cookie/password/token/capability/host path/source/stack in failures/comments/events/provider output | sink/rendered HTML/export/receipts/parity contain no raw marker/secrets; comments redacted in logs but bounded intact feedback to acting agent; no stack to client | AV-02, AV-09 | PWS-12 |
| **E2E-24** | Agent fence read/write confinement | operator blanket + per-principal fence; agent reads signature-only and writes only section between stable line-node anchors while inserting lines; agent attempts read outside signature, write outside/anchor tamper, export/graph/search/refactor/test alternate-tool access; request envelope narrows, cannot widen; args fence keys refused | allowed projection/write succeeds with anchors preserved; every out-of-fence path returns canonical `AgentFenceDenied`/policy refusal with zero mutation/provider/handler call and redacted log; human UI unaffected; unfenced control unchanged | AV-01, AV-09, AV-10, AV-19, AV-20, AV-21 | PWS-16 |
| **E2E-25** | Agent fence review/multi-agent isolation | stage fenced agent change under Review Required; narrow/revoke fence before approval; two agents with disjoint fences plus unfenced human reviewer; bulk review attempt | staged candidate locked to fence digest; approval within fence commits; narrowing/revocation -> `ConflictError` stale zero mutation; human cannot widen; agents isolated; no cross-agent cache/projection leak | AV-01, AV-05, AV-08, AV-09, AV-19, AV-20 | PWS-16 |
| **E2E-26** | Git worktree confinement and local-only child-process hardening | Operator-approved Git profile; run status/diff/log/branches/stage/unstage/commit/checkout; attempt traversal/`.git`/symlink/option injection; repo with hostile hooks/filters/attributes/remotes/submodule/credential config; attempt remote verbs; invoke Git tools under an active agent fence | only approved worktree paths operate; unsafe repo/remote/credential/path/argv refused with canonical refusal, zero child/network/state mutation and redacted log; local Git operations work bounded; active fence default-denies every Git tool before handler/provider calls; no host path/root/stderr/argv/env/credential/source/diff/commit body leak | AV-22, AV-23, AV-09, AV-10, AV-19 | PWS-17 |
| **E2E-27** | Git two-way sync preview/apply, reviewed add/modify/delete, conflict and fence isolation | Export Gnosis compiled files to approved worktree; mutate worktree add/modify/delete; preview/apply import; approve modify batch/add/delete items under human review; inject stale base/worktree drift/conflict; narrow fence/fenced stage attempt; verify reject/revise zero deletion | export writes deterministic compiled bytes only and zero Gnosis mutation; import apply always stages homogeneous review items via D-23 with zero authority mutation before approval; human window admin may approve own staged human-origin Git import; add/modify/delete approval commits/reconciles atomically per item; stale/conflict `ConflictError` zero overwrite; fenced agent Git stage refused; no host path/secret leak | AV-24, AV-05, AV-08, AV-09, AV-19 | PWS-17 |

## 3. Attack batteries

`ATK-E2E-01`…`ATK-E2E-15` are canonical in `strata/canonical/attack-vectors.json` and mapped in `strata/L1/attack-surface-analysis.md`. Each battery is a live/process scenario set; a row passes only when expected refusal, zero-mutation assertion, and redacted log assertion all hold. Playwright session anchors are in `playwright-session-tests.md`.

## 4. Parity classes

| Class | Requirement | Measurement |
|---|---|---|
| P0 — same handler | UI action and MCP tool invoke the same module handler with same normalized args | handler trace + committed result equality |
| P1 — same gate | same principal/role/tool-group/AI-tier decision; UI cannot bypass disabled group; review actions human-window-only | disabled-group/agent-review attempts refused both surfaces with same canonical refusal |
| P2 — same errors | same canonical refusal name and correlation propagation | log/refusal diff empty except actor/transport |
| P3 — same data | same graph revision, export digest, test metrics, search hits | deterministic fixture + MCP/UI comparison |

## 5. Acceptance thresholds and determinism

- All malformed cases assert: canonical refusal, structured log fields (`level`, `subsystem`, `event`, `operation`, `correlationId`, `at`; `refusal`, `subject`, `field`, redacted `detail`), no state mutation, no uncaught throw/unhandled rejection.
- Export oracle: repeated compile of same committed graph yields byte-identical UTF-8 and SHA-256 at fixed clock/id fixtures.
- Cascade atomicity: a single failing op leaves every target at pre-batch revision/graph hash.
- Agent fences: effective fence is blanket ∩ per-principal ∩ request-scoped narrowing; allowed read projection/write section produces exact expected result, every out-of-fence denial has zero mutation/provider/handler call, and unfenced/human control paths remain unchanged.
- Review Required: Approve/Reject without comment emit no agent feedback; any non-empty comment is logged (redacted) and returned intact within bound to acting agent; Revise always pings; Approve with stale base refuses without overwrite.
- Coverage record determinism: fixed fake trace yields identical counts/times; real debug run records settings/runner version.
- Live UI/Playwright leg requires usable display; without one the leg is parked explicitly, never reported green.
- PWS-16/E2E-24/E2E-25 live fence execution requires FR-FOUNDATION-03 live battery seam; if unavailable it is explicitly parked/partial with reason `foundation-battery-seam-unavailable`, never app-green.
- PWS-17/E2E-26/E2E-27 live Git pane and real-git integration legs: live Electron pane requires FR-FOUNDATION-03 live seam and the optional real-git leg records a narrow park `git-unavailable` when host git is absent; fake GitPort fixtures never substitute for a live pass.

## 6. Fixtures

Fixed fixtures under `tests/fixtures/emerald/` (planned): minimal project with two TS files + one test file; golden graphs/exports/ontology types; malformed graph/source corpus; hostile paths; oversized/deep inputs; fake Gnosis responses 409/401/422/503; deterministic clock/id sequences; synthetic coverage trace; Review Required pending/diff/filter/bulk fixtures; Playwright session fixtures (fresh profile, window admin session, MCP token, fake markers).

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
