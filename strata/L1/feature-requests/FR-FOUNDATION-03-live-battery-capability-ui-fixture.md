# FR-FOUNDATION-03 — Live battery fixtures for host-capability lifecycle and authored module UI events

- **Requester:** Emerald (`editor-ui`/`gnosis-store`/`oracle-harness` live verification; FR-FOUNDATION-01 follow-on)
- **Owner requested:** `provident-electron` foundation host / battery harness
- **Status:** OPEN FOUNDATION TEST-SEAM REQUEST — `provident-electron` `^0.6.0` supplies the production host-capability runtime/control channel, capability-ring rotation, `service-status`, trusted invocation context fields, and renderer event view/`render-refused`, but still does not expose the documented test-only battery seam; Emerald's live Electron/Playwright legs need deterministic test-side access to those lifecycle surfaces to close integration cases against the real host rather than a fake seam.

## 1. Problem

Emerald's frozen integration catalog contains live/foundation-backed rows that cannot be completed against the production host without a documented deterministic test fixture:

- `EU-IT-02/12/13/17/24/25/26/33` need live authored forest rendering, synthetic input/scroll/filter/action dispatch, and render-refusal observation/retention in the real Electron renderer.
- `EU-IT-18/32` and `GS-IT-08/18/24/28/29` need the real host→bridge `host-capability` lifecycle: per-call signed capability headers from an opaque invocation handle, key `provision/overlap/retire` rotation, principal/session/module/`jti` revocation, logout/deactivation immediate revocation, and external `controlHello.bridgeKid/bridgeSignature` mutual authentication.
- `EU-IT-16/24` need durable module family persistence across a controlled module restart.
- `EU-IT-31` needs cross-module `emerald.review.stageRequest`/`emerald.review.stageReply` delivery on the real event bus with real approval-operation legs.

Foundation `0.5.0` exposes the production service runtime and `provident-electron/battery` helpers, but no documented test-only seam is specified for provisioning/rotating/revoking capability material and inspecting invocation handles/headers, driving authored module UI events in the live renderer, or controlling module/durable-store restarts in a battery run. Tests currently use Emerald's own in-process capability/bridge fixture (`tests/unit/gnosis-store/bridge-fixture.ts`, `tests/unit/editor-ui/real-bridge.test.ts`) and report live rows partial.

## 2. Requested foundation test-only capability (no production weakening)

Add a documented, test-harness-only battery seam (not exposed to modules or MCP; no production fallback/connect/adopt mode) that can run against a real Electron/battery host:

1. **Capability/control lifecycle fixture:** load an operator-approved service capability snapshot and control bootstrap key for an ephemeral test service, provision/overlap/retire capability-signing kids over the authenticated control channel, revoke principal/session/module/`jti`, simulate logout/deactivation/session expiry, and assert host refusal before signing when no live invocation handle exists. The fixture must emit/observe only redacted metadata (no private key/token logged); real production code must still verify real Ed25519 tokens and fail closed `Unauthenticated`.
2. **Opaque InvocationHandle fixture:** drive a module handler as `handler(args, invocation)` with a real per-call handle bound to the authenticated transport/session/principal/roles/kind/correlation; expose only an opaque handle and allow assertion that retained/replayed/cross-module/settled handles are refused. Do not expose capability claim contents to module code.
3. **Authored UI/battery driving:** synthetic input/click/scroll/filter dispatch against authored CSS/node ids (including value-bearing control first-argument rule), capture of the applied render forest/refusal reasons (`render-foreign`, `render-target-unknown`, `render-node-addressable`, duplicate id) with previous-paint retention, and real window-session logout/expiry.
4. **Restart/durable-family control:** deterministic module deactivate/reactivate and battery restart preserving declared durable families, so module hydration paths can be asserted without relying on fake stores.
5. **Cross-module event bus observation:** bounded test capture of canonical module events (`emerald.review.stageRequest`/`emerald.review.stageReply`, review lifecycle events) without exposing secrets/source bodies.

## 3. Acceptance criteria

- A battery run can exercise a real module through the production host with real capability signing/verification, real event bus, real render pipeline and real durable family, while retaining deterministic control of clock/id/key rotation/revocation/restart.
- Missing/invalid/expired/replayed/revoked/wrong-`kid`/wrong-aud-module-scope capability and missing invocation handle all fail closed with zero engine/service mutation and no capability/key/token material in module args, logs, rendered output or durable records.
- Synthetic UI dispatch can locate authored nodes by canonical layout ids (or page-scoped `nodeId`/`pageId`), and render refusals retain previous paint with the documented foundation refusal vocabulary.
- No test-only behavior changes production routing or policy: fixtures are battery-harness-scoped, operator-approval semantics remain, and no capability can be self-approved by a module or agent.

## 4. Emerald interim behavior

Emerald continues to prove capability/revocation/key predicate logic with its canonical fixtures and real in-process bridge (`gnosis-store` and `editor-ui` real-bridge tests); live Electron rows remain reported partial until this harness seam is available, and no production code contains a bypass or fallback.



## 5. 0.6.0 verification (2026-12-24)

- Installed `provident-electron` is `0.6.0`, and npm `latest` is `0.6.0`.
- `provident-electron/battery` (`dist/bin/battery-harness.mjs`) exports only the battery skeleton helpers (`declareCapabilities`, `capabilityViolation`, `waitFor`, `guardChild`); docs/guides do not document a test-only seam for capability/control lifecycle provisioning, opaque `InvocationHandle` driving, authored UI event dispatch/render-refusal observation, deterministic module/durable-family restart, or cross-module event-bus capture. `battery-host.mjs` ships as a dist file but is not the documented battery fixture API requested here.
- 0.6.0 does add renderer event view/`render-refused` and trusted invocation context fields (`groups`, `sessionExpiresAt`, `mutatingToolNames`, `localOrigin`, `boundary`), which are useful production surfaces but not the test-only lifecycle/UI fixture seam.
- **Disposition:** FR-FOUNDATION-03 remains OPEN under `^0.6.0`. Emerald's live Electron/Playwright rows and PWS-16 remain explicitly parked/partial (`foundation-battery-seam-unavailable`); no app-green claim.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
