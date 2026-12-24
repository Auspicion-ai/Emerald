# Pass 1 — Independent Adversarial Review: Cross-Document / Canonical / Harness

- **Reviewer:** independent read-only subagent (2026-12-22).
- **Scope:** canonical/generated views, L1, decision register, all L2/L3 documents, lint output.
- **Evidence:** initial `node strata/tools/docs-lint.mjs` exit 0 with 0 errors, 16 pending-marker warnings.
- **Statement:** **REVIEW ONLY (no design docs or code changed)**.

## Finding summary

| ID | Severity | Type | Claim | Disposition |
|---|---|---|---|---|
| EMR-X-01 | Blocker | Defect | Shared `CodeStorePort` omitted canonical operations and other port shapes | Fixed: shared-contracts interface/design now declare every canonical port operation; docs-lint checks each operation appears in shared surface |
| EMR-X-02 | High | Decision conflict | Pending-decision propagation incomplete; oracle claimed no open decisions | Fixed: pending markers added to affected L2/L3 headers including oracle-harness; D-17 added; README/register updated |
| EMR-X-03 | High | Defect | L2 detailed plans had authoring monologue/open choices and noncanonical literal caps | Fixed: monologue cleaned from all detailed plans/designs; `MAX_ACTIVE_PREVIEWS` canonicalized; no literal 32 cap remains; wording made normative |
| EMR-X-04 | High | Defect | Noncanonical refusals/events/limit wildcards/groups used live | Fixed: `app-namespace-claimed` canonicalized; open-file event added `emerald.search.openFile`; wildcard limits removed; render reasons mapped at boundary to canonical `InvalidState`/`InvalidArgument`; foundation groups documented as foundation-owned |
| EMR-X-05 | High | Defect | docs-lint exited 0 despite real contract violations | Fixed: docs-lint now runs read-only generator freshness check, validates canonical port operations in shared surface, requires 7-column IT rows, flags wildcard limits/unknown catalog tools/abbreviated case IDs, broad pending regex, and `--freeze` treats pending markers as errors |
| EMR-X-06 | High | Defect | Bridge route table incomplete; 409 mapping leaked CascadePlanStale | Fixed: complete POST bridge route table added; GS always returns `ConflictError` on 409; refactor maps to `CascadePlanStale`; GS-IT-06/design updated |
| EMR-X-07 | Medium | Defect | SC-IT-03 contradicted detail truncation | Fixed: detail truncates; oversized topK/bytes separately assert refusal |
| EMR-X-08 | Medium | Test gap | Envelope/unit marked UI live-render cases covered | Fixed: EU-IT-02/12/13 classified partial; live leg required; missing recommendation updated |
| EMR-X-09 | Medium | Defect | Oracle HarnessLayer lacked `docs`; duplicate liveElectron representation | Fixed: `docs` added to HarnessLayer; duplicate top-level liveElectron removed; layers include docs/live-electron |
| EMR-X-10 | Medium | Test gap | Missing happy/invalid unit coverage for several declared operations | Fixed: added EU-UT-21..24, CG-UT-22/23, GS-UT-21/22, AI-UT-20/21, TI-UT-24; readFacts/embed/search/query cases added |
| EMR-X-11 | Medium | Defect | editor-ui consumed ProjectFsPort without declaring it | Fixed: module-map and editor-ui interface/design now declare `ProjectFsPort` dependency and import profiles |
| EMR-X-12 | Medium | Test gap | Noncanonical case citations/abbreviations and OH-IT-15 AV N/A | Fixed: SC attack surface uses SC-UT-nn; RC-UT-18 registered; OH-IT-15 maps AV-11; lint flags abbreviated case IDs |

## Additional cross-review findings addressed

- **F1/F2 (correlationId ownership):** D-18 records transport context on `ToolInvocation`/gate, never inside business tool `args`; port methods take explicit correlation parameters. MC/editor/TI/shared docs aligned.
- **F3 (D-04 unresolved representation):** baseline docs aligned with explicit `resolution` payload; D-04 remains pending ruling; E2E-04 updated.
- **F4 (draft durability):** module-map/D-15/editor L3 aligned on durable module-owned `emerald-drafts` family with activation recovery/conflict state; EU-UT-24/EU-IT-16 added.
- **F5 (pending propagation):** markers propagated; pending list in README/implementation-plan includes D-17; oracle headers updated.
- **F6 (test-run post-condition):** GS `writeDerivedDocument` receipt now returns `payloadSha256/title/tags/status`; TI post-condition uses it; committed mismatch is ok receipt warning.
- **F8/F9:** open-file event canonicalized; render refusal names mapped to canonical boundary refusals.
- **F11:** bridge route table now covers get-project/query/derived docs/create-source.
- **F13/F14:** attack-surface/case citations corrected; SC common invalid assertion and other unit headers added; EU live rows marked partial.
- **F15:** review reports and this disposition record now exist; docs-lint has `--freeze` mode.

## Counts

- Blocker: 0 (EMR-X-01 is fixed)
- High: 6 (fixed in docs; re-lint/delta pass pending)
- Medium: 9 (fixed/tracked; residual verification in implementation phase)
- Low: 0

**REVIEW ONLY (no design docs or code changed)**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
