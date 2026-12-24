# Pass 1 — Triage and Disposition Record

- **Date:** 2026-12-22
- **Coordinator:** L1 design-phase coordinator (applied non-decision fixes and routed decision-blocked items to the user/architect).
- **Inputs:** `pass1-security-runtime.md` (14 findings: 1 Blocker, 7 High, 6 Medium) and `pass1-cross-doc.md` (15 findings: 1 Blocker, 6 High, 9 Medium; overlaps deduplicated by root cause).

## 1. Deduplicated root-cause dispositions

| Root cause | Findings | Disposition | Files / cases |
|---|---|---|---|
| Unauthenticated bridge / forgeable identity | F-01, F-04, EMR-X-06 | **Decision-blocked D-17** (bridge fails closed) + non-decision fix (opaque PrincipalHandle/PrincipalResolver) | gnosis-store interface/detailed/design, mcp-contract interface/design/unit/IT/attack, decisions D-17, GS-UT-21, GS-IT-18, MC-UT-25, MC-IT-17 |
| Provider port surface divergence / missing bridge routes / create import | F-05, EMR-X-01, EMR-X-06, F-06 | **Fixed** | shared-contracts interface/design, canonical contracts providerPorts + createSourceDocument, GS route table/design, lint check; EU import saga EU-IT-16/EU-UT-22 |
| Test runner isolation | F-02 | **Fixed** | TI interface/detailed/design/unit/IT/attack surface (OS sandbox, TI-UT-24, TI-IT-08) |
| Import root trust / path TOCTOU | F-03, F-11 | **Fixed** | editor-ui importProfileId/ProjectFsPort; code-graph fd/no-follow/no realpath cache; EU-UT-16/EU-IT-10, CG-UT-23 |
| Post-commit refusal after mutation | F-07, F-06 | **Fixed** | editor SaveReceipt verification/mismatch, import pending-repair; GS batch ok warning; EU-UT-15/EU-IT-11, GS design |
| Stable node/symbol identity | F-08 | **Fixed** | canonical contracts nodeIdGrammar/ids, code-graph interface/detailed/design/tests, refactor design/RC-UT-18 |
| Unresolved-reference representation / D-04 | F-09, F-03 cross-review | **Decision-tracked (D-04)** + baseline docs aligned | implementation-plan D-04, E2E-04, code-graph interface/detailed/design, CG-IT-13 |
| D-04/D-07/D-09/D-10/D-12 pending propagation | F-14, EMR-X-02, F-05 | **Fixed (markers); decisions later ruled 2026-12-22** | all affected L2/L3 headers, oracle headers, decisions D-05/06/08/11/17/18 |
| Authoring residue / noncanonical caps | EMR-X-03, F-12 | **Fixed** | cleaned detailed plans/designs; MAX_ACTIVE_PREVIEWS canonicalized |
| Noncanonical tokens / render names / events / groups | EMR-X-04, F-08, F-09, F-10, F-12 | **Fixed** | canonical refusals + emerald.search.openFile event, editor boundary mapping, MC groups note |
| Test-run write receipt mismatch | F-06 cross-review | **Fixed** | GS writeDerivedDocument receipt fields, TI post-condition, TI-UT-14 |
| Lint gate trust / stale views / table checks | EMR-X-05, F-15 | **Fixed** | docs-generate --check, docs-lint checks + --freeze; review records added |
| Missing unit/happy coverage and ID hygiene | EMR-X-10, EMR-X-12, F-13/F-14 | **Fixed** | added EU-UT-21..24, CG-UT-21..23, GS-UT-21/22, AI-UT-20/21, TI-UT-24, OH-IT-15 AV-11, SC IDs normalized |
| Shared redaction host-path risk | F-13 | **Fixed** | shared-contracts path-shape masking + structured detail; SC-UT-17/SC-IT-09 |
| UI live cases marked covered | EMR-X-08, F-14 | **Fixed** | EU review classifies live rows partial and lists missing live leg |
| Oracle layer type | EMR-X-09 | **Fixed** | HarnessLayer includes docs; duplicate liveElectron removed |
| correlationId ownership | F-02 cross-review | **Fixed by binding design constraint D-18** | shared-contracts/editor/refactor/TI/MC tables aligned; transport context never in business args |

## 2. Remaining blockers before freeze

1. User/architect ruling on D-04, D-07, D-09, D-10, D-12, D-17 (D-17 is the bridge auth/identity blocker resolution).
2. Rerun `node strata/tools/docs-generate.mjs` then `node strata/tools/docs-lint.mjs --freeze`; both must be clean (0 errors, 0 pending markers).
3. Independent delta-only re-review of changed files, canonical diffs, and lint output.
4. Implementation-phase verification of sandbox, stable-ID reconciliation, atomic import recovery, and live Electron UI/MCP parity legs.

## 3. Delta re-review items addressed (security/runtime delta pass)

A delta re-read after the first fix batch raised additional items; the following non-decision fixes were applied: `emerald.project.open` canonical metadata changed to `emerald-edit`/`mutates:true`; `ParseFileInput.previousGraph` added for stable-ID reconciliation and callers updated; bulk read operation `getFileDocuments`, read-only evidence read `readDocumentNode`, and `listProjects` added across canonical/shared/gnosis-store/ai-tooling; rate budget counts top-level authenticated operations and bulk reads use one token; bridge derives authorship/tags/pathHash/nonce and rejects reserved overrides; closed-schema supports nested/array/union validators; TI latest read is allowed for granted read principals and paginates rather than truncating one page; collector enforces incremental raw-trace byte/string caps; 409 mapping stays `ConflictError` at store with consumer mapping; MC post-condition is pre-commit only and post-commit mismatch is an ok receipt warning; refactor preview tokens are CSPRNG, issuer-principal-bound, single-use; bridge connect/adopt mode forbidden in baseline; DocHead sentinel canonical source fixed to `[documentId,'ROOT']`; symbol regex/importRoot/oracle microsecond wording reconciled; AI evidence reads use `readDocumentNode`; D-09 wording states the explicit tool call is confirmation.

Residual items not decidable by the coordinator: the pending user rulings (D-04, D-07, D-09, D-10, D-12, D-17) and implementation-phase verification cases. No Blocker/High design finding remains unaddressed without a pending ruling.

## 4. Post-review user rulings (2026-12-22)

All six pending decisions were ruled by the user/architect:

- **D-04:** per-file Gnosis documents; custom ontology node types `Block`, `Line`, `Declaration`, `Invocation` (capital-first alphanumeric, declared via `/ontology/types`, assigned via `/ontology/instances`, never written into `Node.kind`/`Edge.kind`); reserved names live in Gnosis ontology; unresolved refs stay explicit payload `resolution:'unresolved'` with no fake Link.
- **D-07:** file compiles to text like a document and text must return to client; Gnosis has no compile/export route, so **FR-GNOSIS-01** is drafted; Emerald deterministic compiler is the interim and `CodeExportPort` adopts the engine route when available.
- **D-09:** four operator-configured AI permission tiers `none` < `non-generative` < `non-code` < `full`; canonical `aiTiers`, `toolCatalog.minAiTier`, `AiTierDenied`; full-tier code/comment proposals apply only through explicit editor/refactor tools and gates.
- **D-10:** Option A as distinct `emerald-tests` module (OS-sandboxed child runner, V8 coverage/sampling/reporter hook); language-specific test adapters are separate modules.
- **D-12:** TS/JS first slice; alternate language adapters are separate modules using `ParserPort`, not branches in `code-graph` core.
- **D-17:** Option A accepted; **FR-FOUNDATION-01** drafted for host-issued authenticated service capability; bridge remains fail-closed `Unauthenticated` until that capability lands; connect/adopt mode forbidden.

## 5. Gate evidence at this record

- `node strata/tools/docs-generate.mjs`: wrote 7 canonical views; 67 documents current/updated; `--check` clean.
- `node strata/tools/docs-lint.mjs --freeze`: exit 0, **0 errors, 0 warnings** after ruling propagation and feature-request drafts.
- Feature requests: `strata/L1/feature-requests/FR-GNOSIS-01-file-export-text.md`, `FR-FOUNDATION-01-authenticated-service-handle.md`.
- No production code changed (design phase only). No finding is silently waived; no accepted exception was granted.

**Status:** Pass 1 triage, delta fixes, and user rulings complete; freeze gate clean. External dependencies FR-GNOSIS-01 and FR-FOUNDATION-01 are tracked; implementation-phase independent adversarial verification remains mandatory per unit. Final delta re-review of the post-ruling changes is the remaining process step before declaring the corpus frozen. Per-component ruling-application subagents completed and reported (`delegation-map.md`); coordinator reconciled shared-contracts ToolInvocation/PrincipalHandle, CodeStorePort/receipt shapes, ontology/FR/AI-tier wording, and L1 stale notes; final `docs-lint --freeze` exit 0 with 0 errors/warnings and `docs-generate --check` clean.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
