# Emerald — Design Corpus (`strata/`)

This tree is the design-phase control corpus for Emerald, following `AGENTS.md` (L1/L2/L3 responsibility and adversarial review). No production code is written here.

## Layout

- `canonical/` — single-source JSON for refusals, limits, contracts (graph schema, tool catalog, provider ports, Gnosis wire), layout, fault points, retired tokens, and global attack vectors/batteries. `canonical/generated/` holds generated markdown views; never hand-edit.
- `tools/` — `docs-generate.mjs` (generates views and injects the canonical reference block into every L1/L2/L3 document) and `docs-lint.mjs` (deterministic corpus lint).
- `L1/` — implementation plan, subdivision map, E2E test plan, global attack surface, oracle/exceptions, L3 authoring guide, and architectural decisions register under `reviews/`.
- `L2/<subdivision>/` — one self-contained interface boundary each: `interface.md`, `detailed-plan.md`, `integration-cases.md`, and `L3/{design,unit-tests,attack-surface}.md`.

## Subdivisions

`shared-contracts`, `code-graph`, `gnosis-store`, `editor-ui`, `refactor-cascade`, `ai-tooling`, `test-instrumentation`, `mcp-contract`, `oracle-harness`.

## Status

DRAFT — rulings recorded 2026-12-22. D-04 (per-file Gnosis documents + ontology types `Block`/`Line`/`Declaration`/`Invocation`), D-07 (FR-GNOSIS-01 (rejected; client-side compile per D-25) engine compile-export request; Emerald interim compiler), D-09 (four AI permission tiers), D-10 (Option A distinct `emerald-tests` module), D-12 (TS/JS first; alternate language adapters in other modules), and D-17 (FR-FOUNDATION-01 authenticated host service capability) are accepted. Feature requests live under `L1/feature-requests/` (external: FR-GNOSIS-01 (rejected; client-side compile per D-25), FR-FOUNDATION-01; internal accepted: FR-EMERALD-01 Review Required / D-19). Independent adversarial review pass 1, pass 2 delta, and dispositions are under `L1/reviews/`; final delta confirmation remains.

## Commands

```sh
node strata/tools/docs-generate.mjs
node strata/tools/docs-lint.mjs
```

A freeze requires generator check clean, `docs-lint --freeze` exit 0 (0 errors, 0 pending markers), no unresolved Blocker/High finding, and user/architect acceptance of the decision register. Default `docs-lint` is the draft gate and reports pending markers as warnings. Foundation/Gnosis feature requests FR-GNOSIS-01 (rejected; client-side compile per D-25) and FR-FOUNDATION-01 are external dependencies, not pending design rulings; bridge calls remain fail-closed until FR-FOUNDATION-01 lands.
