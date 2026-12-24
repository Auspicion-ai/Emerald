# Emerald — L1 Review Records

This folder holds the independent adversarial review reports and disposition records for the design corpus.

## Rules

- Reviewers are read-only: they never edit design docs or code. Their report ends with `REVIEW ONLY (no design docs or code changed)`.
- Review scopes are independent and overlapping: security/runtime boundaries and cross-document/canonical/harness consistency.
- Each finding uses `FINDING-ID — Severity — claim` with Type, citations, why-it-matters, and recommendation/owner.
- Coordinator triages into non-decision fixes, decision-blocked items (`D-xx`), accepted exceptions (narrow surface + owner + recheck trigger), and stale/contradictory docs.
- Fixed findings are recorded in a dispositions file with the affected files and recheck result. A second delta-only pass reviews changed files and lint output.

## Files

- `architectural-decisions.md` — D-01…D-18 register (accepted rulings + binding constraints).
- `delegation-map.md` — component roster, dependency waves, per-component subagent briefs, and coordinator integration checklist.
- `../feature-requests/` — external feature requests drafted from rulings (Gnosis rejected export request, FR-FOUNDATION-01).
- `pass1-security-runtime.md` — independent security/runtime review report.
- `pass1-cross-doc.md` — independent cross-document/canonical/harness review report.
- `pass1-dispositions.md` — triage, fixes applied, residual/pending decisions, re-lint evidence.
- `pass2-delta.md` — independent delta review after rulings, findings and coordinator fixes.
- `pass3-review.md` / `pass3-dispositions.md` — pass-3 review of Review Required and cross-corpus delta; canonical/FR fixes and open component design wave.
- `pass4-confirmation.md` — pass-4 delta confirmation (findings).
- `pass4-dispositions.md` — dispositions after D-21..D-24 and component wave: all P4 findings fixed; pass-5 confirmation pending.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
