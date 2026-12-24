# FR-EMERALD-01 — AI permission setting: Review Required

- **Requester / ruling:** user/architect (2026-12-22, recorded as D-19)
- **Owner:** Emerald (cross-component feature request; component design briefs to follow per `AGENTS.md` §2.4)
- **Status:** ACCEPTED FEATURE REQUEST — per-component L2/L3 design applied; D-23 event-bus staging and D-24 sole editor approval path accepted 2026-12-22; implementation/Playwright owner-port verification not yet authorized.

## 1. Setting and scope

Add a **Review Required** policy setting under AI permission settings (operator/workspace-configured, never tool-argument controlled). It is independent of the four AI tiers (`none` < `non-generative` < `non-code` < `full`) and may be enabled with any tier:

- When enabled, **LLM-driven and MCP-driven changes to code or documentation** are staged as reviewable changes rather than immediately accepted as normal edits.
- It applies to MCP callers as well as LLM/UI-initiated proposals; a human editing directly in the editor without MCP/LLM origin remains a normal draft/save unless the operator explicitly routes it through review (no implicit expansion).
- Gated mutation surfaces include code/document-changing tools: `emerald.file.save`, `emerald.file.import`, `emerald.refactor.apply`, and document/fact-changing AI tools `emerald.attribution.propose`, `emerald.fact.compile` (and any future mutating code/doc tool marked review-gated in canonical metadata).
- Read-only tools, previews, and test runs are not staged as code/doc edits; `emerald.tests.run` writes only a derived test-run record under its own contract.

## 2. Review staging model

1. A gated LLM/MCP call is validated and a candidate change is constructed exactly as normal (same schema, path, graph, cascade, citation, conflict, and authority checks). No authoritative Gnosis document is mutated before approval.
2. Instead of committing, the system records a non-authoritative `PendingReview`:
   ```ts
   interface PendingReview {
     reviewId: string                 // CSPRNG/id-minted; not an authority token
     origin: 'llm' | 'mcp'
     actingAgent: { principalId: string; transport: string; tool: string; correlationId: string }
     target: Array<{ documentId: string; path?: string; baseRevision: number; graphHash: string; candidateGraphHash: string; highlightRanges: Array<{ startLine: number; endLine: number }> }>
     candidateChange: unknown         // candidate graph(s)/edit ops/document/fact payload
     createdAt: string
     expiresAt?: string
     status: 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
   }
   ```
   The pending record is a derived review state, not project authority; it is bounded and cleared on expiry/module withdraw. The originating tool returns `{status:'review-required', reviewId, highlights, targets}`; it does not claim the change is committed.
3. The UI renders the affected code/docs with **highlighting** for the pending ranges and a review surface with:
   - **Approve** — accept candidate change and commit it atomically to Gnosis under the normal gate/base-revision/conflict checks;
   - **Revise** — reject the pending change and ping the acting agent to try again;
   - **Reject** — discard the pending change and revert visible/working state to the prior state;
   - an **optional comment field** per action (Approve/Revise/Reject).
4. **Review queue pane (`pane-emerald-review`):** a dedicated pane presents the list of unreviewed staged changes — LLM-driven changes and MCP-driven staged changes under Review Required, each labeled by origin (`LLM`/`MCP`), acting agent/principal, tool, target document/path, highlighted line ranges, reviewId, and created time. Each row has its own **Approve / Reject / Revise** controls and optional per-item comment field; the pane also provides **Approve All / Reject All / Revise All** bulk buttons with an optional shared comment field. When empty the pane shows a named empty state, not a spinner or silent blank.
   - **Approve All** processes pending items in deterministic `reviewId` order, grouping by project into atomic Gnosis batch(es); any stale/conflicting item marks its batch/items stale and refuses overwrite (no partial mutation), and unresolved items remain listed for re-plan/review. Approve All without comment is silent to agents; with comment, each acting agent receives the comment and the comment is logged once per item.
   - **Reject All** discards every pending item, reverts visible/working state to prior state, and removes new pending items with no prior state; without comment no agent is alerted; with comment each item's acting agent receives it and a comment event is logged.
   - **Revise All** supersedes every pending item and pings every acting agent to retry; a shared comment (if supplied) is logged and returned to each acting agent per item. Bulk actions require the same human window admin (Emerald Operator authority) authority as individual buttons; MCP/LLM callers cannot press or forge them.
5. **Pane filters and bulk scope:** the review pane provides composable filters over the unreviewed list, including at least **agent/principal**, **tool**, **subdirectory/path prefix**, **origin (`LLM`/`MCP`)**, **target document**, **status (pending/stale)**, and **time range**, plus free-text search over review metadata (never source text). Filters combine with AND semantics and may be cleared individually/all; the pane displays the active filter chips and the exact matching count.
   - **Bulk actions apply only to the currently active filtered result set** (not hidden items, not all pending items). At dispatch the UI sends the active filter plus the snapshot of matching `reviewId`s and expected count; the backend revalidates that every snapshot item is still pending and still matches the filter, applies only to that snapshot, and refuses `ConflictError` without mutation if the matching set changed (new items that arrived after the snapshot are not silently included; hidden items are never acted on). If the filter matches zero items the bulk buttons are disabled and no action is sent.
   - Filters are UI/review state, never authority; filter text/values never enter business tool arguments except the explicit review bulk-action filter contract and are logged as metadata (redacted/bounded), not source content.

## 3. Exact action semantics

| Action | Without comment | With optional comment |
|---|---|---|
| **Approve** | Commit candidate to authority (atomic, conflict-checked); drop highlighting and present as normal code/docs; **no agent alert/feedback event**. | Commit candidate; drop highlighting; log comment as event and **return comment to the acting agent** (regardless of action type); agent may receive the comment via the review feedback channel. |
| **Reject** | Discard pending; revert to prior state; if the change had no prior state (new file/new doc), it remains deleted/absent (no authority mutation was made); **no agent alert/feedback event**. | Discard pending/revert as above; log comment as event and **return comment to the acting agent**. |
| **Revise** | Discard/supersede pending; **ping the acting agent to try again** (always notifies agent); no comment log/return unless comment supplied. | Discard/supersede pending; log comment as event; **return comment to the acting agent** and ping agent to retry with the feedback. |

**Comment rule.** A non-empty comment is always (a) logged as an event and (b) returned to the acting agent, regardless of whether the action is Approve, Reject, or Revise. An empty/absent comment on Approve or Reject produces no agent alert and no comment event; Revise without comment still pings the agent to retry.

**No prior state.** Approve of a new file/document creates it in Gnosis on approval; Reject/Revise before approval simply discards the pending change (nothing to delete in authority; the visible pending new file disappears/remains absent).

**Staleness/conflict.** Approve rechecks base revisions/graph hashes; a stale preview/pending change refuses `ConflictError` (or the owning tool's stale refusal), leaves prior authority intact, and marks the pending review stale for re-review/re-plan; no silent overwrite.

## 4. Events and agent feedback

Canonical event names to add when components are designed:

- `emerald.review.staged` — pending review created (payload: reviewId, origin, actor, tool, targets, highlights; no source text/secret).
- `emerald.review.approved` — committed; comment omitted when empty; when comment present emit `emerald.review.comment`.
- `emerald.review.rejected` — discarded/reverted; comment omitted when empty; when comment present emit `emerald.review.comment`.
- `emerald.review.revise` — pending superseded and agent retry requested (comment optional).
- `emerald.review.comment` — `{reviewId, action, comment, actingAgent, target, at}`; emitted for any non-empty comment; comment returned to acting agent regardless of action type. Logs follow the canonical structured-log schema; secrets/cookies/tokens are redacted, comment bounded to `MAX_LOG_DETAIL_CHARS`/payload cap, and comment content is returned to the acting agent intact within the bound.

Agent-facing behavior: the original gated call returns the `review-required` result with `reviewId`; later Approve/Reject without comment produces no notification/event to the agent (silent); Revise always produces an agent ping/retry request; any comment is delivered to the acting agent as feedback alongside the action event. If the agent is disconnected, the feedback event remains in the review record/event log for delivery on reconnect; no second authority is introduced.

## 5. Security, provenance, and invariants

- Review Required never bypasses principal/role/tool-group/AI-tier gates, path jail, limits, citation validation, or optimistic concurrency; it adds a staging barrier before authority mutation.
- Only the human window admin UI (Emerald Operator authority) controls Approve/Revise/Reject; MCP/LLM callers cannot approve their own pending review or inject action/authority fields (`UnknownField`/`NotAuthorized`). The acting agent identity is bound from the authenticated transport/gate/context, never from args or comments.
- Logs/events never contain tokens, cookies, capability material, raw host paths, stack traces, or source/request bodies; comment payloads are bounded/redacted for secrets but returned to the acting agent as feedback within the bound.
- No pending change is authority; authority changes only on an approved commit through normal tools/ports. Reject/Revise with no prior authority state leaves zero Gnosis mutation.
- Parity: the same Approve/Revise/Reject behavior applies to UI action and MCP-origin changes; review state is observable through canonical UI nodes and structured events with one handler/gate path.

## 6. Component design briefs needed (per-component, not yet applied)

- `shared-contracts`: `PendingReview`/review action/event types, `ReviewPolicy`, comment bounds, refusal additions if any.
- `mcp-contract`: review interception/approval authority, agent feedback delivery (no self-approval), event/log plumbing.
- `ai-tooling`: LLM-tier interaction with Review Required and comment/feedback delivery.
- `editor-ui`: pending highlighting, review buttons/comment fields, `pane-emerald-review` queue with per-row Approve/Reject/Revise and bulk Approve All/Reject All/Revise All + optional shared comment, composable filters (agent, tool, subdirectory, origin, target, status, time-range, metadata search) with filter chips/match count, bulk actions scoped strictly to the active filtered snapshot, empty/stale states, handlers, revert/delete visual state, origin labels.
- `refactor-cascade` / `gnosis-store`: staged candidate validation, atomic Approve commit, conflict/stale handling, no authority mutation before approval.
- `oracle-harness`: review fixtures (silent approve/reject, revise ping, comment log+return, stale approve, no-prior-state delete, UI/MCP parity), attack surface/unit/integration cases.

No production code is written by this feature request.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->


## 7. Pass-3 review resolutions (2026-12-22)

- **Trusted origin/provenance:** add canonical `ChangeOrigin = 'llm'|'mcp'|'human'` carried on `ToolInvocation`/`ToolGate`/`ToolContext`, derived only from authenticated transport and trusted proposal lineage; never accepted from business args (`origin`/`actingAgent`/`authority`/`action` in args -> `UnknownField`). Review Required gates `llm`/`mcp` origins; human direct UI edits remain normal unless explicitly routed.
- **Review action authority:** review actions are catalog tools under group `emerald-review` (`emerald.review.approve|revise|reject|bulk`) with canonical UI mappings, restricted to authenticated window admin sessions (foundation role `admin` + live `sessionId`; Emerald Operator authority label) (`mcpExposed:false`, agent/LLM/MCP callers refused `NotAuthorized`/`SessionRequired`); no self-approval. This is the narrow human-review exception to D-06 parity, recorded as D-20.
- **Pending store, IDs, bounds:** `editor-ui` owns the in-memory non-authoritative review store; canonical limits `MAX_PENDING_REVIEWS` (100), `MAX_PENDING_REVIEW_AGE_MS` (1h), `MAX_REVIEW_COMMENT_CHARS` (1000); `reviewId` pattern `^rev-[a-f0-9]{16,64}$`; `IdPort.mint('review')`/oracle sequence; fault `review.expire`; expiry required; payload candidates bounded by `MAX_GRAPH_PAYLOAD_BYTES`; clearing on withdraw/expiry.
- **Absent prior state (new file/document/fact):** `PendingReview.target.priorState: 'existing'|'absent'`; staging never calls `createSourceDocument`/commits authority. Approve of a new file uses the project-locked atomic create+commit+manifest path; Reject/Revise before approval deletes nothing in authority (pending item removed). Facts use a pending fact-create candidate with no `createFact` before approve.
- **Staged refactor apply:** Review Required staging converts the preview plan into the pending review's candidate graphs, consumes the preview token at staging (no cross-module preview reach-in), sets pending expiry, and approval revalidates base revisions/graph hashes before atomic `commitBatch`; stale -> `ConflictError`/stale review, no overwrite.
- **Bulk atomicity:** whole-snapshot revalidation first (any snapshot item not pending/matching -> `ConflictError`, zero mutation, refresh list); then project groups in deterministic order; a group conflict leaves that group unchanged/listed and stops further groups, already committed groups reported. `pending->stale` changes filter matching and is caught by snapshot revalidation. Hidden items never acted on; zero matches disables buttons.
- **Comment boundary:** `emerald.review.comment` payload `{reviewId, action, comment, actingAgent, target, at}`; comment bounded by `MAX_REVIEW_COMMENT_CHARS`; structured log/event copy is redacted for secrets/tokens/cookies/capabilities and source bodies, while the acting agent receives the bounded intact comment via the separate feedback path. Review metadata search allow-list: `reviewId`, origin, agent, tool, documentId, path, status, createdAt (never source text).
- **Canonical layout/tool surfaces:** `pane-emerald-review` and review queue nodes/filter/bulk/action ids added to `layout.json`; review tools added to `toolCatalog`; `reviewPolicy` rendered in generated views and validated by lint (queue pane exists, gated tools exist and mutate, review tools/limits canonical).

D-23 ruling (2026-12-22): staging crosses modules only over the foundation event bus (`emerald.review.stageRequest` / `emerald.review.stageReply`); no shared review-store provider port. D-24 ruling: `editor-ui` review handler is sole approver through `gnosis-store.approveStagedBatch`; `refactor-cascade` registers no committer. Coordinator items P4-04..08: canonical filter nodes (target/time/chips), per-tool `reviewGated` metadata, `OversizeInput` for MAX_PENDING_REVIEWS, pending→stale tombstone lifecycle with late `ConflictError`, shared canonical types/highlight shape, oracle `review` ID kind, bulk order `projectId` then `reviewId` applied.
