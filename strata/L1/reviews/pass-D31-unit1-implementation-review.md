# Unit D-31-1 implementation review — shared Git contracts, code-graph helpers, MCP canonical sync

- **Unit scope:** `src/shared/emerald/git.ts`, shared review/Git extensions, `src/code-graph/worktree.ts` (+ `language.ts`/`worktree-sync.ts` aliases), `src/mcp` fifth-module/group/ownership/canonical review-policy metadata, and compile-compatibility updates in existing modules/harness/fakes.
- **Review:** one independent read-only adversarial code review (18 findings: 0 Blocker, 10 High, 7 Medium, 1 Low) before commit.
- **Gate results after fixes:** `tsc --noEmit` clean; `vitest run` 34 files / 316 tests passed; `docs-generate --check` 7 views / 88 docs current; `docs-lint --freeze` 0 errors.

## Findings and dispositions

| Finding | Severity | Disposition |
|---|---|---|
| F-01 typecheck missing ReviewGateMetadata fields in harness fake | High | Fixed; fake derives explicit-human-staging metadata from canonical policy; typecheck clean |
| F-02 missing D-31 shared validators/helpers | High | Fixed; added Git status/diff/log/branches result validators, authoritative `ApproveStagedBatchInput` validator, candidate-kind helper, `isExplicitHumanStagingTool`, deletion target extension validator; added tests |
| F-03 candidate language/graph validation weak | High | Fixed; built-in registered language check, exact language equality, closed file/root/graph structural validation, canonical JSON candidate graph hash consistency; tests updated |
| F-04 self-approval mismatch accepted | High | Fixed; `requireReviewActionAuthority` requires `selfApproval.actingAgentPrincipalId === actingAgentPrincipalId`; tests added |
| F-05 delivery provenance mapping/trust weak | High | Fixed; missing/unverified delivery -> `NotAuthorized`, malformed/forged producer/roles/transport/origin -> canonical `InvalidArgument`/`ValueOutOfRange`; tests added |
| F-06 editor-ui human Git staging / Git validation / delivery retention | High | Staging path fixed in Unit 1 compatibility pass: human origin accepted only for canonical explicit Git import tool, Git candidate/targets validated via shared `validateGitReviewStageRequest`, trusted `ReviewStageDelivery` required/matched and retained internally; full Git approval dispatch (modify/add/delete) remains the planned editor-ui/gnosis-store implementation unit |
| F-07 fenceScope removal/revalidation | High | Fixed currentness through `requireAgentFenceReviewCurrent` in editor-ui approval; effective-scope re-derivation for fenced non-Git candidates remains tracked for the editor-ui fence implementation unit |
| F-08 MCP gate missing active-fence Git default-deny | High | Fixed; all `emerald.git.*` tools denied `AgentFenceDenied` under active fence before handler; harness/fence test added |
| F-09 canonical reserved key `filter` edit | High | Fixed; restored canonical `filter` reserved key; mcp-contract allows only review-bulk's legitimate top-level `filter` via narrow existing review-filter exception; canonical regenerated/linted |
| F-10 candidate projectId/fence binding | High | Fixed; candidate `projectId` must equal stage request `projectId`; fences compared with `agentFenceReviewBindingsEqual`; tests |
| F-11 pending/request expectedFence options | Medium | Fixed; optional `expectedFence`/`requireFence` validation added to `validatePendingReview`/`validateReviewStageRequest` |
| F-12 correlation/request/actor coercion | Medium | Fixed; closed ID/string validation on Git write/preview/apply/event validators; malformed-input tests added |
| F-13 pending-document sentinel helper/ID | Medium | Fixed; canonical `gitPendingDocumentId` SHA-256 formula; add target requires `pending-[a-f0-9]{24}`; exact formula enforced in candidate pairing |
| F-14 worktree malformed language accepted | Medium | Fixed; supplied non-string/empty language -> `InvalidArgument`; tests added |
| F-15 GnosisCodeStore deletion stub bypasses input validation | Medium | Fixed input ordering: `validateApproveStagedDeletionInput` runs first (missing/non-sentinel refusal mapping); real atomic deletion route remains the planned gnosis-store implementation unit |
| F-16 stage result consistency bounds | Medium | Fixed; bounded unique paths, target kind/count/path consistency, requestId validation |
| F-17 MCP explicitHumanStaging metadata drift | Medium | Fixed; `CatalogEntry`/summary/validation include explicitHumanStaging; shared `ReviewGateMetadata` re-exported; explicit-staging tool must be gated/mutating |
| F-18 weak/missing tests | Medium | Partially addressed in Unit 1 with tests for Git results/approval union/self-approval/delivery/correlation/sentinel/MCP active-fence Git/worktree language/CRLF; full module/GS/editor integration cases remain planned for their implementation units |
| F-19 helper paths/profile/branch grammar | Low | Fixed paths via `language.ts`/`worktree-sync.ts` exports and `import-fs` language-only import; relaxed opaque profileId grammar and tightened branch ref grammar |

**REVIEW + FIX PASS for Unit D-31-1 (no production code outside declared unit scope beyond compile-compatibility cleanup).**

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
