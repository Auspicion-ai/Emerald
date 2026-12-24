# Pass 2 — Delta Adversarial Review (Post-Rulings)

- **Reviewer:** independent read-only delta reviewer (2026-12-22).
- **Scope:** canonical updates (ontology types, AI tiers, CodeStorePort ops, sentinels), L1 rulings/feature requests, delegation map, and ruling-application updates across all L2 components.
- **Statement:** **REVIEW ONLY (no design docs or code changed)**.

## Findings and dispositions

| ID | Severity | Claim | Disposition / fix |
|---|---|---|---|
| D2-01 | High | `CompiledExport` shape split (`bytes` vs `text`/`revision`) across shared/code-graph/editor/oracle | Fixed: canonical shape `{text, sha256, lineCount, revision}` everywhere; code-graph `CompileExportInput.revision?` (defaults 0, callers pass committed revision); oracle fixtures/checks aligned; lint rejects stale `{bytes,...}` |
| D2-02 | High | Shared vs mcp-contract `ToolInvocation`/`PrincipalHandle`/`ToolHandler` incompatible | Fixed: shared `PrincipalHandle` uses same `opaque` brand; shared `ToolInvocation` matches opaque handle/args `unknown`/uiAction/correlation; shared defines `ToolContext`/`ToolOutcome`/`ToolGate`/`PrincipalResolver`; mcp-contract `ToolContext` includes principal/uiAction/entry; editor handlers use `ToolContext`; shared `ToolInvocation` no longer carries a plain-string `TransportContext` as principal |
| D2-03 | High | FR-FOUNDATION-01 lacked concrete capability verification/revocation/provenance mapping | Fixed: FR specifies Ed25519-signed short-lived capability (aud/module/service/sub/role/kind/host-signed authorship/exp/jti/kid), host-provisioned public key, clock skew, jti/revocation handling, signed authorship mapping shared by `shared-contracts`/`mcp-contract`/bridge; GS interface updated |
| D2-04 | Medium | Module manifests omit `auth:'host-capability'` | Fixed: editor manifest explicit; module-map states all runtime modules' gnosis service rows require it; FR criterion 5 updated |
| D2-05 | High | TI sends reserved bridge-derived tags and expects them echoed; GS rejects | Fixed: TI submits only descriptive tags (`emerald:profile:*`, `emerald:debug-settings:*`); bridge owns `emerald`, `emerald:doc:test-run`, `emerald:project:*`, `emerald:nonce:*`; TI post-condition checks required bridge-derived tag set + descriptive tags, not reserved echo; reads filter via wikiId/documentType + descriptive profile tag |
| D2-06 | Medium | Orphan attribution index document type | Fixed: removed from canonical `documentTypes`, shared/code-graph/oracle docs/tests; attribution records are Gnosis facts owned by `ai-tooling` |
| D2-07 | Medium | `emerald.search.openFile` event had producer but no editor consumer | Fixed: editor-ui interface declares subscription/handler, closed payload validation/bounds, own read_source/tabs action, `InvalidArgument` refusal/no mutation; EU-UT-29 added |
| D2-08 | Medium | `CodeExportPort` not canonical | Fixed: added to canonical `providerPorts` (provider `gnosis-store`, operation `compileExport`), shared interface/design `CodeExportPort`, GS declares future implementation (`OperationUnsupported` until FR-GNOSIS-01 lands) |
| D2-09 | Medium | docs-lint missed cross-component drift | Fixed partially: lint now also rejects stale CompiledExport shapes, stale attribution document type, coordinator-gap residue; full cross-document type checker remains implementation-phase tooling work (tracked residual) |
| D2-10 | Low | Stale reconciliation/gap notes | Fixed: TI coordinator-gap comments removed; disposition/delegation records updated with actual reconciliation state; lint catches coordinator-gap residue |

## Gate evidence after fixes

- `node strata/tools/docs-generate.mjs`: 7 canonical views, 70 documents current.
- `node strata/tools/docs-lint.mjs --freeze`: exit 0, **0 errors, 0 warnings**.
- Feature requests FR-GNOSIS-01 and FR-FOUNDATION-01 remain tracked external dependencies; no production code changed.

**Counts:** Blocker 0, High 0 remaining (4 fixed), Medium 0 remaining (5 fixed/tracked), Low 0 remaining (1 fixed). Pass 3 delta review followed; final independent confirmation of the Review Required component design wave remains pending.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
