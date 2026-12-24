# Pass 1 — Independent Adversarial Review: Security / Runtime

- **Reviewer:** independent read-only subagent (2026-12-22).
- **Scope:** canonical JSON, L1, and all L2/L3 interfaces, detailed plans, integration cases, designs, unit tests, and attack surfaces.
- **Statement:** **REVIEW ONLY (no design docs or code changed)**.

## Finding summary

| ID | Severity | Type | Claim | Disposition |
|---|---|---|---|---|
| F-01 | Blocker | Defect | Unauth loopback bridge accepted body-supplied caller/actor and could be called by any local process/test child | Routed to `Pending architectural decision D-17`; bridge now fails closed `Unauthenticated`; body caller/actor never authority; GS-UT-21/GS-IT-18 added |
| F-02 | High | Defect | Test runner not OS-sandboxed; cwd/env allowlist not a security boundary | Fixed: TI INV-TI-1 requires OS sandbox (unprivileged namespace/container or Landlock/seccomp/AppContainer), no network/loopback/host/workspace mount; sandbox absent -> `OperationUnsupported`; TI-UT-24/TI-IT-08 updated |
| F-03 | High | Defect | Caller-supplied `importRoot` allowed arbitrary host file import | Fixed: editor tools take operator-configured `importProfileId`; arbitrary `importRoot` is `UnknownField`; EU-IT-10/EU-UT-16 updated |
| F-04 | High | Defect | `Principal` was a forgeable plain object on `ToolInvocation`/invokeAction | Fixed: `ToolInvocation`/`invokeAction` carry opaque `PrincipalHandle`; `PrincipalResolver` is the only source of Principal; forged/expired handle -> `NotAuthorized`/`SessionRequired`; MC-UT-25/MC-IT-17 added |
| F-05 | High | Defect | `CodeStorePort`/other provider ports diverged from canonical operations; no create-source op/route | Fixed: shared-contracts declares all canonical operations and ports; `createSourceDocument`, `readFacts` prefix/limit, full GS bridge route table added; lint checks canonical operations in shared surface |
| F-06 | High | Defect | File import non-atomic (source doc committed before manifest; orphan risk) | Fixed: bridge per-project lock, idempotent `createSourceDocument`, compensation or `ImportReceipt.manifestSync:'pending-repair'`, open/list repair; EU-IT-16/EU-UT-22 added |
| F-07 | High | Defect | Post-commit failures returned refusals after authoritative mutation | Fixed: post-commit verification mismatch is `ok:true` receipt `verification:'mismatch'`; batch post-commit warning is ok receipt warning; `ExportMismatch` only pre-commit/oracle; docs/cases updated |
| F-08 | High | Defect | Position-derived symbol IDs could shift sibling IDs/break cross-file references after rename | Fixed: canonical IDs are stable local IDs with `nextLocalId` reconciliation; line/column in structured values; CG-UT-21/RC-UT-18 added |
| F-09 | Medium | Decision conflict | Unresolved references omitted from Gnosis edges vs D-04/E2E-04 wording | Fixed baseline docs/D-04: explicit `resolution:'unresolved'|'external'` in node payload, no fake Link, project validation raises `UnresolvedReference`; D-04 still pending ruling |
| F-10 | Medium | Defect | `MAX_SOURCE_FILE_LINES` + root/blocks exceeded `MAX_NODES_PER_GRAPH` | Fixed: `MAX_NODES_PER_GRAPH=200000`, `MAX_EDGES_PER_GRAPH=400000`; CG-IT-14 boundary test added |
| F-11 | Medium | Defect | realpath-before-read/cache TOCTOU on import | Fixed: no cross-call realpath cache; fd/no-follow segment walk or opened-fd realpath check; CG-UT-23 added |
| F-12 | Medium | Defect | `app-namespace-claimed` absent from canonical refusals | Fixed: added to canonical `refusals.json` and generated view |
| F-13 | Medium | Risk | Raw host paths not reliably redacted by shared helper | Fixed: deterministic path-shape masking + structured detail whitelist; SC-UT-17/SC-IT-09 added; boundary exception mapping required |
| F-14 | Medium | Decision conflict | Pending decisions baked in as settled Option A; decision register missed accepted D-05/06/08/11 | Fixed: D-05/06/08/11/D-17/D-18 recorded; pending markers propagated to affected headers; oracle no longer claims no open decisions; freeze gate defined |

## Counts

- Blocker: 1 (fixed by fail-closed bridge + D-17 pending ruling; no longer an unauthenticated design)
- High: 7 (all fixed in docs; residual verification is test/implementation phase)
- Medium: 6 (all fixed or explicitly decision-tracked)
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
