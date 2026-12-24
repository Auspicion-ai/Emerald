# FR-FOUNDATION-02 — Module-owned durable family access across module halves

- **Requester:** Emerald (`editor-ui`, `FR-EMERALD-01` / INV-EU-2 durable `emerald-drafts` recovery)
- **Owner requested:** `provident-electron` foundation host / module storage and runtime doors
- **Status:** OPEN FOUNDATION FEATURE REQUEST — blocks complete end-to-end durable draft persistence/recovery for editor-ui under `provident-electron` `^0.6.0` (0.6.0 still documents no main-half family write D-585).

## 1. Problem

Emerald's frozen `editor-ui` contract (INV-EU-2, `strata/L2/editor-ui/detailed-plan.md` §2) requires:

- the module-owned durable `emerald-drafts` family to persist canonical `EditorDraft` records keyed by `{documentId, baseRevision, path}`;
- the main-half activation to hydrate those records, mark stale recovered drafts `conflicted`, and clear records on successful save or explicit discard;
- unsaved draft edits originating in the client half to survive module restart/app restart without becoming authority or crossing to another module.

Foundation `provident-electron` 0.5.0 `modules.md` §4 states:

- there is **no main-half family write** (`D-585`): `ctx.store.write` on the main half is address-scoped to the host store; a durable family record belongs to the module's `ctx.storage` root or is written from the client half's `ctx.store`;
- a declared durable family lives in the **REALM store**, which a client half writes with `ctx.store`;
- the main half cannot currently read/list/clear that realm family record on activation, while main-half tool handlers own save/discard/mismatch retention.

This leaves no foundation-supported path that satisfies both the frozen editor-ui split (client edit capture, main save/discard hydration) and the 0.5.0 store placement rule. Current editor-ui therefore keeps a `persistDraft` client seam and a main-side `DraftStorePort` seam, but cannot wire automatic restart recovery without foundation clarification/API.

## 2. Requested foundation capability (generic; no Emerald identifiers)

Provide one generic, fail-closed mechanism for a module to persist and recover its **own** declared durable family records across a main/client split. Options, in recommended order:

1. **Preferred — module-scoped dual-half family record door:** allow a module's own declared durable family root to be read/list/written/deleted from the module's main half (and client half) through a scoped API, e.g. `ctx.family(name).get/list/put/delete` or an extension of `ctx.storage`, bounded to the module's declared `families[].root` / `addresses` prefixes. Preserve `store-foreign`, tier rules, journaled writes, constraints and listeners; no cross-module or operator-namespace access; no foundation namespace writes.
2. **Alternative — explicit client→main family sync primitive:** a foundation-owned, module-private handler/action bridge (or request/reply event with module-scoped family handle) that lets the client half write a declared durable family record and lets the module's main half read/list it on activation, with ordered delivery and single-writer semantics.

Either option must preserve the foundation invariant that no authority store record is implied; `emerald-drafts` is non-authoritative module data.

## 3. Required behavior and acceptance criteria

- Module main/client halves can persist, hydrate, recover, and delete only records under their own declared family root/address prefixes; a write outside the declared set is refused with the existing foundation store refusal (`store-foreign`) and zero mutation.
- Journaled/temp+fsync+rename durability semantics and family tier rules remain unchanged; no fallback to memory when a durable family cannot be placed.
- Records survive module deactivation/reactivation and app restart; a client edit written before restart is visible to the module main half on next activation; main-half delete removes the durable record exactly once.
- No cross-module reads/writes, no operator/foundation namespace access, no MCP/agent write expansion beyond existing `authority` rules, and no foundation dependency on Emerald identifiers or record schemas.
- Existing capture/vault/service behavior and module manifest validation remain unchanged; malformed declarations keep current failures (`Schema/Mismatch` equivalents in foundation terms).

## 4. Emerald interim behavior

Until this lands, editor-ui keeps the durable draft seam injectable for tests (`hydrateDrafts`, `hydrateDraftRecord`, `discardDraft`, `persistDraft`) and preserves all draft/conflict/refusal semantics in memory; automatic client→main restart persistence remains pending this foundation request.



## 5. 0.6.0 verification (2026-12-24)

- Installed `provident-electron` is `0.6.0`, and npm `latest` is `0.6.0`.
- `node_modules/provident-electron/docs/guides/modules.md` §4 still states **"There is no main-half family write" (`D-585`)**; `ctx.store.write` on the main half is address-scoped to the host store, a durable main-half record belongs in `ctx.storage`, and a declared durable family lives in the REALM store written from the client half.
- 0.6.0 adds capability-ring rotation, `service-status`, trusted invocation context fields (`groups`, `sessionExpiresAt`, `mutatingToolNames`, `localOrigin`, `boundary`), and renderer event view/`render-refused`; none provides the requested main/client family record door or client→main family sync primitive.
- **Disposition:** FR-FOUNDATION-02 remains OPEN under `^0.6.0`. Emerald continues to keep durable draft persistence injectable and preserves in-memory/recovery/conflict semantics; no foundation workaround is claimed.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
