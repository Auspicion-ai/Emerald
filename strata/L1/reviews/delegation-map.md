# Emerald — Component Delegation Map

- **Date:** 2026-12-22
- **Rule:** one independent subagent per L2 component for research/design/planning; coordinator owns L1/canonical/tools integration and cross-component contracts. Authors are never their own adversarial reviewers.

## Initial component roster and waves

| Wave | Components | Authoring mode | Outputs | Reviewer |
|---|---|---|---|---|
| 0 | L1 + canonical + tools | Coordinator | `strata/L1/**`, `strata/canonical/**`, `strata/tools/**` | independent pass-1 reviewers |
| 1 | `test-instrumentation`, `mcp-contract`, `oracle-harness` | Per-component subagents | six L2/L3 files each | independent pass-1 reviewers |
| 1 | `shared-contracts`, `code-graph`, `gnosis-store`, `editor-ui`, `refactor-cascade`, `ai-tooling` | Coordinator draft before per-component wave 2 briefs (recorded as process debt) | six L2/L3 files each | independent pass-1 reviewers |
| 2 (ruling application) | `shared-contracts`, `code-graph`, `gnosis-store`, `ai-tooling`, `test-instrumentation`, `editor-ui`, `refactor-cascade`, `mcp-contract`, `oracle-harness` | One independent per-component subagent per row, each scoped to its own `strata/L2/<component>/` only | ruling-consistent component files + report | coordinator delta check + independent delta review pending |

## Rule-application briefs (2026-12-22)

| Component | Prefix | Inputs allowed | Rulings applied | Output directory | Status |
|---|---|---|---|---|---|
| `shared-contracts` | SC | AGENTS, canonical JSON, own files | D-04, D-07, D-09, D-10, D-12, D-17, D-18 | `strata/L2/shared-contracts/` | completed; report reconciled |
| `code-graph` | CG | AGENTS, canonical JSON, own files | D-04 ontology/stability, D-07 Gnosis rejected export request, D-10, D-12 | `strata/L2/code-graph/` | completed; report reconciled |
| `gnosis-store` | GS | AGENTS, canonical JSON, own files | D-04 ontology setup, D-07, D-09, D-10, D-17/FR-FOUNDATION-01 | `strata/L2/gnosis-store/` | completed; report reconciled |
| `ai-tooling` | AI | AGENTS, canonical JSON, own files | D-09 four tiers, D-04 evidence read, D-17 | `strata/L2/ai-tooling/` | completed; report reconciled |
| `test-instrumentation` | TI | AGENTS, canonical JSON, own files | D-10 Option A distinct module, D-04, D-12, D-17 | `strata/L2/test-instrumentation/` | completed; report reconciled |
| `editor-ui` | EU | AGENTS, canonical JSON, own files | D-04, D-07, D-09 full-tier path, D-10/D-12, D-17, D-18 | `strata/L2/editor-ui/` | completed; report reconciled |
| `refactor-cascade` | RC | AGENTS, canonical JSON, own files | D-04, D-12 stable IDs/language, D-17, D-18 | `strata/L2/refactor-cascade/` | completed; report reconciled |
| `mcp-contract` | MC | AGENTS, canonical JSON, own files | D-09 tier gate, D-17 principal handle, D-18 context | `strata/L2/mcp-contract/` | completed; report reconciled |
| `oracle-harness` | OH | AGENTS, canonical JSON, own files | D-04/D-07/D-09/D-10/D-12/D-17 fixtures, layer docs | `strata/L2/oracle-harness/` | completed; report reconciled |

## Coordinator integration checklist

- [x] Canonical `contracts.json` updated: ontology node types `Block`/`Line`/`Declaration`/`Invocation`, AI tiers and `minAiTier`, `AiTierDenied`, complete `CodeStorePort` ops, DocHead sentinel, `emerald.project.open` metadata, open-file event.
- [x] Feature requests drafted: `Gnosis rejected export request` (D-07), `FR-FOUNDATION-01` (D-17).
- [x] Decisions D-04/D-07/D-09/D-10/D-12/D-17 accepted in register; D-05/06/08/11/16/18 binding constraints recorded.
- [x] Component subagent reports reconciled: shared ToolInvocation/PrincipalHandle aligned; CodeStorePort/receipt shapes aligned; TI reserved tags/nonce/authorship derived by bridge; D-07/D-10/D-12/D-17 wording propagated; L1 stale notes fixed.
- [x] `docs-generate --check` clean (7 views, 70 docs current); `docs-lint --freeze` exit 0 (0 errors, 0 warnings).
- [x] Independent delta review recorded (`pass2-delta.md`, `pass3-review.md`); pass-4 confirmation (`pass4-confirmation.md`) NOT CONFIRMED (P4-01 Blocker, P4-02..04 High); pass-5 re-confirmation required after fixes.
- [ ] Implementation begins only after freeze; no production code written in design phase.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->


## Review Required design wave (D-19/D-20 + Playwright harness, 2026-12-22)

| Component | Prefix | Brief scope | Output directory | Status / reviewer |
|---|---|---|---|---|
| `shared-contracts` | SC | PendingReview/ChangeOrigin/review filters/bulk/comment contracts + tests | `strata/L2/shared-contracts/` | completed; reconciled (D-21..24 wave) |
| `mcp-contract` | MC | trusted origin, review action tools window-only/self-approval denial, review gate/tests | `strata/L2/mcp-contract/` | completed; reconciled (D-21..24 wave) |
| `ai-tooling` | AI | stage LLM proposals, review-required result, comment feedback, tiers interaction | `strata/L2/ai-tooling/` | completed; reconciled (D-21..24 wave) |
| `editor-ui` | EU | review pane/queue/filters/bulk/highlight/buttons, store, revert/delete | `strata/L2/editor-ui/` | completed; reconciled (D-21..24 wave) |
| `gnosis-store` | GS | atomic approve for absent prior state, staged batch, bridge-auth negative cases | `strata/L2/gnosis-store/` | completed; reconciled (D-21..24 wave) |
| `refactor-cascade` | RC | staged apply candidate handoff, preview consumption, approval revalidation | `strata/L2/refactor-cascade/` | completed; reconciled (D-21..24 wave) |
| `oracle-harness` | OH | Review Required fixtures/cases, Playwright session harness, bridge-auth negatives | `strata/L2/oracle-harness/` | completed; reconciled (D-21..24 wave) |

## Agent work fences design wave (D-30 / FR-EMERALD-02, 2026-12-23)

| Component | Prefix | Brief scope | Output directory | Status / reviewer |
|---|---|---|---|---|
| `shared-contracts` | SC | fence schema/types/validation/intersection/digest/request envelope/pure predicates | `strata/L2/shared-contracts/` | authored (independent adversarial review pending/triage) |
| `code-graph` | CG | insertion-stable anchors, signature spans, projection view, section-edit validation | `strata/L2/code-graph/` | authored (independent adversarial review pending/triage) |
| `mcp-contract` | MC | gate fence metadata/request narrowing/reserved args/pre-checks/logs | `strata/L2/mcp-contract/` | authored (independent adversarial review pending/triage) |
| `gnosis-store` | GS | bridge operator policy snapshot/routes/filtering/write diff/policy lifecycle | `strata/L2/gnosis-store/` | authored (independent adversarial review pending/triage) |
| `editor-ui` | EU | file read projections/save/import/section/draft/review lock | `strata/L2/editor-ui/` | authored (independent adversarial review pending/triage) |
| `refactor-cascade` | RC | preview/apply scope + all-or-nothing + review fence binding | `strata/L2/refactor-cascade/` | authored (independent adversarial review pending/triage) |
| `ai-tooling` | AI | scoped search/attribution/facts/providers/cache/review binding | `strata/L2/ai-tooling/` | authored (independent adversarial review pending/triage) |
| `test-instrumentation` | TI | test run/latest fence scope/default-deny/derived metadata | `strata/L2/test-instrumentation/` | authored (independent adversarial review pending/triage) |
| `oracle-harness` | OH | fence fixtures/fakes/assertions/parity/review/PWS-16/AV-19..21 | `strata/L2/oracle-harness/` | authored (independent adversarial review pending/triage) |

## Git management design wave (D-31 / FR-EMERALD-03, 2026-12-24)

| Component | Prefix | Design scope | Output directory | Author task | Reviewer / status |
|---|---|---|---|---|---|
| `git-management` | GM | new module/pane/GitPort/profiles/child-process/sync tools | `strata/L2/git-management/` | per-component design subagent | design applied; adversarial review 4 passes + final delta confirmations PASS |
| `shared-contracts` | SC | GitPort/types/validators/review sync shapes/limits/refusals | `strata/L2/shared-contracts/` | per-component design subagent + coordinator type reconciliation | design applied; adversarial fixes applied; final delta confirmation PASS |
| `mcp-contract` | MC | fifth module/group/tool admission/review/fence/parity | `strata/L2/mcp-contract/` | per-component design subagent | design applied; adversarial fixes applied; final delta confirmation PASS |
| `editor-ui` | EU | homogeneous Git review staging/approval/deletion/human staging rule | `strata/L2/editor-ui/` | per-component design subagent | design applied; adversarial fixes applied; final delta confirmation PASS |
| `code-graph` | CG | worktree parse/export/previousGraph/path/limits/fence projection | `strata/L2/code-graph/` | per-component design subagent | design applied; adversarial fixes applied; final delta confirmation PASS |
| `gnosis-store` | GS | read-only emerald-git authorization, deletion approval op, route/fence docs | `strata/L2/gnosis-store/` | per-component design subagent | design applied; adversarial fixes applied; final delta confirmation PASS |
| `oracle-harness` | OH | Git fixtures/fakes/vectors/battery/PWS-17/park honesty | `strata/L2/oracle-harness/` | per-component design subagent | design applied; adversarial fixes applied; final delta confirmation PASS |

**Independent adversarial reviewers (read-only, 2026-12-24):** runtime-security pass (`git-management`/`shared-contracts`/`mcp-contract`), review/persistence/sync pass (`editor-ui`/`gnosis-store`/`code-graph`), cross-document/harness/canonical pass, dedicated attack-surface pass. Findings and dispositions recorded in `strata/L1/reviews/pass-D31-review.md`.
