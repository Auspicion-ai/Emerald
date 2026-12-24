# Emerald — L3 Authoring Guide

This guide is the binding shape for every `strata/L2/<subdivision>/L3/` document. It repeats only the process obligations; normative IDs come from `strata/canonical/*.json`.

## 1. Required files per subdivision

- `L3/design.md`: scope, responsibilities, boundaries, file/module map, TypeScript-style signatures using `Outcome<T>` / `Promise<Outcome<T>>`, typed inputs/refusals, state transitions/invariants, validation order, canonical refusal names, structured log fields and redaction, happy/malformed behavior, no-mutation-on-refusal, relevant `AV-xx` mappings.
- `L3/unit-tests.md`: harness/fixtures, deterministic clock/fault seams, `<PREFIX>-UT-nn` case table covering happy path per signature/operation, malformed/invalid inputs (shape/type/missing/extra key/edge/oversize/depth/timeout/wrong state/authority/origin), structured error-log assertion on every invalid case, and AV-mapped attack cases. Ends with an **Integration-test review** classifying each `<PREFIX>-IT-nn` as covered/partial/missing and recommending exact missing L2 cases.
- `L3/attack-surface.md`: trust boundaries/assets/attacker capabilities/preconditions; local vector table mapped to global `AV-xx`, impact, mitigation/canonical refusal, unit test ID, E2E battery `ATK-E2E-xx`, and integration anchor/review status; explicit happy-path control, malformed negative, log verification, and accepted-exception statement.

## 2. Signatures and error contract

- Use `Outcome<T> = { ok: true; value: T } | { ok: false; refusal: Refusal }`; async operations return `Promise<Outcome<T>>`. A refusal carries `{ name, subject?, field?, detail?, correlationId }` with `name` from `strata/canonical/refusals.json`.
- Validation order is fixed: (1) caller/principal and tool group, (2) shape/closed keys/type, (3) size/count/depth bounds, (4) path/encoding normalization, (5) semantic/state/reference checks, (6) store preconditions, (7) mutation, (8) post-condition/export check. A refusal at any step returns before step 7 and leaves state unchanged.
- No throw across a public boundary. Unexpected failures become `InternalError` with redacted detail; no stack trace or raw host path reaches a client.
- Every refusal emits one structured log record using the canonical log schema: `level`, `subsystem`, `event`, `operation`, `correlationId`, `at`, plus `refusal`, `subject`/`field`, and redacted `detail` where applicable. Forbidden keys (`token`, `authorization`, `cookie`, `secret`, `password`, `requestBody`, `sourceText`, `hostPath`, `stack`, etc.) must never appear. Raw source text is not logged; log a file id/path hash or bounded subject token.
- Logs are emitted at the owning boundary (`shared-contracts` helper) and are not duplicated into a second audit authority. The foundation's `ctx.log` may carry the module's own summary line, but the structured record is the asserted artifact.

## 3. Case ID rules

- Integration cases: `<PREFIX>-IT-nn` in `integration-cases.md`; unique across the corpus. Each row has concrete steps, expected outcome or canonical refusal, required log assertion for invalid cases, AV mapping or explicit `N/A`, and parity/exception class where applicable.
- Unit cases: `<PREFIX>-UT-nn` in `L3/unit-tests.md`; unique across the corpus. Every invalid case row names the refusal, log assertion, and zero-mutation check.
- Never register a case ID only inside another subdivision's document. Cross-reference existing IDs only.

## 4. Boundary and attack rules

- Only declared provider ports from `shared-contracts` may cross a boundary. No sibling internal path, state, or direct import.
- Never invent refusal names, limit keys, tool names, fault points, AV IDs, or battery IDs. Use canonical sources or report a gap to the L1 coordinator.
- Every local attack vector maps to one or more global `AV-xx`; never invent a global vector. State the accepted-exception line explicitly, even when none.
- Dependencies must stay acyclic; a needed new edge or contract surface is a finding to L1, not a local invention.
- Documents carry the generated canonical reference block; never hand-edit that block. The coordinator runs `docs-generate` and `docs-lint` after edits.

## 5. Freeze checklist for an author

- [ ] Only assigned `strata/L2/<subdivision>/L3/` files edited.
- [ ] All signatures use `Outcome`/typed refusals; validation order and log contract complete.
- [ ] Happy, malformed, boundary/race, and AV attack cases present; every invalid case asserts log + no mutation + no throw.
- [ ] Integration-test review has covered/partial/missing classifications and exact L2 recommendations.
- [ ] Attack-surface maps every local vector to canonical `AV-xx` and `ATK-E2E-xx`; exception statement present.
- [ ] No unresolved pending decision marker unless the affected section names `Ruled decision D-xx` and the coordinator has recorded it.
- [ ] No production code changed in the design phase.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
