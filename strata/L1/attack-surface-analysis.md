# Emerald — L1 Global Attack Surface Analysis

- **Status:** DRAFT (not frozen).
- **Canonical IDs:** `strata/canonical/attack-vectors.json` defines global vectors `AV-01`…`AV-24` and batteries `ATK-E2E-01`…`ATK-E2E-15`; this document assigns ownership and required evidence. L3 attack surfaces may cite only these IDs.

## 1. Trust boundaries

1. **MCP/agent boundary:** untrusted caller arguments cross the foundation's MCP gate into module tool handlers. Principal, role, tool group, argument schema, and size must be validated before any store or provider call.
2. **Renderer boundary:** UI actions in the provident graph are not implicitly trusted; they cross the same module tool handler as an agent. No renderer DOM write or filesystem save is authority.
3. **Import filesystem boundary:** an imported file is hostile input until parsed and validated. Paths must resolve inside the declared project import root; import reads only; no direct save path exists.
4. **Gnosis bridge boundary:** the bridge process holds the engine bearer token and is the only engine caller. Modules see a POST-only loopback API. Tokens, request bodies, and raw host paths never return to modules or render.
5. **Gnosis authority boundary:** Gnosis stores graphs with optimistic concurrency. Stale `base_revision` is a conflict with no mutation. Consistency states (`Broken`/`Stale`) must not be silently traversed.
6. **Provider boundary:** embedding/attribution providers and model output are untrusted advisory input. Proposed facts/attributions need schema, citation, and target validation before any stored change, and never grant authority or execute edits.
7. **Test runner boundary:** test commands execute code. The runner is constrained to the declared project test command, records its debug settings, and treats collected coverage as untrusted data validated against known tests/lines.

## 2. Attacker profiles

- **A1 — unprivileged MCP caller:** valid transport, low/guest role, tries forbidden tools, oversized inputs, or argument confusion.
- **A2 — malicious project content:** hostile source file, deep nesting, giant line, path traversal name, or graph with broken references.
- **A3 — untrusted provider/model:** returns poisoned embeddings, citations, attributions, or prompt-injected text.
- **A4 — concurrent editor/process:** races saves or cascades against a changing graph, or replays stale preview tokens.
- **A5 — local network/process attacker:** probes the bridge service port, tries token replay, redirects, or cross-origin calls.
- **A6 — malicious test fixture:** emits forged/negative/truncated coverage traces or tries to escape the test command.

## 3. Global vector ownership and evidence

| Vector | Trust boundary | Owner | Required mitigation / canonical refusal | Battery | E2E |
|---|---|---|---|---|---|
| **AV-01** | MCP/UI authority | `mcp-contract` | catalog validates name/args; foundation role + tool-group denial returns `NotAuthorized`/`ToolGroupDisabled`; UI cannot invoke an ungranted group | ATK-E2E-01, ATK-E2E-10 | E2E-03, E2E-10 |
| **AV-02** | Bridge transport | `gnosis-store` | POST-only loopback bridge, Bearer token held only by bridge child, no redirect follow, no token in logs/manifests/render; 401 -> `Unauthenticated`, no fallback | ATK-E2E-06, ATK-E2E-11 | E2E-10 |
| **AV-03** | Import filesystem | `code-graph` | canonical path validation: relative, no `..`, no NUL, no symlink escape; `PathInvalid` / `PathOutsideProject`; write access absent | ATK-E2E-04 | E2E-11 |
| **AV-04** | Graph/code input | `code-graph` | strict schema, closed keys, JSON values rejected when prototype-polluting; `GraphInvalid`/`InvalidArgument`; no partial write | ATK-E2E-03 | E2E-11 |
| **AV-05** | Gnosis concurrency | `gnosis-store` | `base_revision` on every update; `ConflictError` maps to `CascadePlanStale`/`BufferConflict`; batch is atomic; no blind retry of createDocument | ATK-E2E-02, ATK-E2E-05 | E2E-06, E2E-09 |
| **AV-06** | Reference integrity | `refactor-cascade` | symbol resolution rejects ambiguous targets; apply rejects plans with broken/stale references or missing targets (`UnresolvedReference`, `CascadePlanInvalid`) | ATK-E2E-05 | E2E-04, E2E-05 |
| **AV-07** | Parser resource use | `code-graph` | byte/line/depth/block limits, parse timeout, `FileTooLarge`/`OversizeInput`/`ParseTimeout`; no unbounded recursion | ATK-E2E-08 | E2E-11 |
| **AV-08** | AI proposal path | `ai-tooling` | retrieved/model text is data, never instructions; only explicit catalog tools with `emerald-intelligence` grant may write proposals; code/refactor tools never take model text as authority | ATK-E2E-07 | E2E-07 |
| **AV-09** | Logs/render/export | `shared-contracts` | log schema + forbidden keys; redaction of tokens/cookies/source bodies/raw host paths; exports contain declared project content only; no stacks to clients | ATK-E2E-06 | E2E-10 |
| **AV-10** | Tool arguments | `shared-contracts` | closed-object validation, exact types, range checks, unknown key refusal `UnknownField`; no coercion from strings to authority tokens | ATK-E2E-03 | E2E-11 |
| **AV-11** | Subdivision isolation | `mcp-contract` | acyclic dependency map, lint forbids sibling internal refs; public leaf duplication refuses module (`app-namespace-claimed`); no foundation API patch | ATK-E2E-10 | — |
| **AV-12** | Test data integrity | `test-instrumentation` | trace validated (non-negative counts, known test/node, bounded rows); `CoverageDataInvalid`; runner settings recorded; no arbitrary shell interpolation | ATK-E2E-09 | E2E-08 |
| **AV-13** | Fan-out/DoS | `editor-ui` | viewport line cap, cascade/search/provider caps, rate limits, abort on deactivate; `OversizeInput`/`CascadeLimitExceeded`/`RateLimited` | ATK-E2E-08 | E2E-12 |
| **AV-14** | Unsafe JSON values | `shared-contracts` | structured node JSON parsed with forbidden `__proto__`, `constructor`, `prototype`; canonical JSON serializer; reject duplicate keys / invalid UTF-16 surrogates | ATK-E2E-03 | E2E-11 |
| **AV-15** | Provider output | `ai-tooling` | citations must resolve to real nodes; score finite and in range; attribution target exists; unknown target/citation -> `AttributionInvalid`; no authority fields accepted from provider | ATK-E2E-07 | E2E-07 |
| **AV-16** | Export determinism | `code-graph` | canonical serializer, stable ordering, deterministic line endings/UTF-8, export digest compared on save; mismatch -> `ExportMismatch`, no silent overwrite | ATK-E2E-12 | E2E-02 |
| **AV-17** | Corpus drift | `shared-contracts` | canonical JSON source, generator, lint gate, no stale pending marker on freeze; unknown canonical token fails lint | ATK-E2E-12 | — |
| **AV-18** | UI authority bypass | `editor-ui` | no direct file-save/DOM-authority path; editor edits are draft operations committed only through `emerald.file.save`; rendered line nodes are authored graph nodes | ATK-E2E-10 | E2E-02, E2E-03 |
| **AV-19** | MCP/UI authority + agent fence | `mcp-contract` | immutable fence resolved only from trusted invocation handle/operator policy/request envelope; args fence keys `UnknownField`; request envelope intersection-only; gate/handlers/bridge enforce file/section/derived/tool scopes; default-deny alternate tools; zero handler/provider/store calls and `AgentFenceDenied`/canonical policy refusal; structured redacted log | ATK-E2E-01, ATK-E2E-10, ATK-E2E-13 | E2E-02, E2E-24, E2E-25 |
| **AV-20** | Fenced read/projection/cache/review/log leak | `editor-ui` | fenced read returns dedicated allowed-only projection; no disallowed line/graph/hash/count; search scopes before ranking or denies; provider/cache isolated; review staging/approval binds fence digest and rejects widening; no source/policy body/secret in logs/errors/events | ATK-E2E-06, ATK-E2E-07, ATK-E2E-10, ATK-E2E-13 | E2E-23, E2E-24, E2E-25 |
| **AV-21** | Line-node anchor tampering/stale anchor | `code-graph` | insertion-stable line-node ids across section inserts; open interval anchors immutable; sequential edit identity tracking + final candidate diff; missing/ambiguous/deleted/reordered anchor fails closed with no numeric fallback; zero mutation + redacted log | ATK-E2E-02, ATK-E2E-05, ATK-E2E-13 | E2E-09, E2E-24 |
| **AV-22** | Git worktree path jail escape, `.git`/symlink tampering, or argv/option injection | `git-management` | operator-approved opaque Git profile only; project-relative validated paths; no-follow/realpath jail; `.git` refused; fixed executable/argv allowlist/`--end-of-options`/`shell:false`; safe env/config; zero mutation + redacted log | ATK-E2E-14, ATK-E2E-04, ATK-E2E-08 | E2E-26, PWS-17 |
| **AV-23** | Git child-process execution or network/credential exfiltration via hooks, filters, config, or remotes | `git-management` | local-only no fetch/pull/push/clone/remote/submodule/credentials; admission refuses unsafe repo config/attributes/hooks/filters/fsmonitor/remotes; disabled credential helpers/askpass/SSH/protocols; no raw stderr/argv/env/source/diff/commit body leak | ATK-E2E-14, ATK-E2E-06 | E2E-26, E2E-27, PWS-17 |
| **AV-24** | Unreviewed, conflict-blind, widened, or silent-delete Git-to-Gnosis sync | `git-management`, `editor-ui`, `gnosis-store` | explicit preview/apply tokens with conflict/stale revalidation; zero Gnosis mutation before approval; always-staged homogeneous modify/add/delete review items via D-23; reviewed committed-source deletion via `approveStagedDeletion`; no direct Gnosis write from Git module; fence default-deny | ATK-E2E-15, ATK-E2E-02, ATK-E2E-13 | E2E-27, PWS-17 |

## 4. Accepted exceptions

None accepted at draft. Foundation constraints (service door cannot send Authorization headers; Node fetch rejects GET bodies; Gnosis has no engine-side code export compiler) are handled by the `gnosis-store` bridge and the ruled D-07 / Gnosis rejected export request compiler request, not by weakening a boundary.

## 5. Mandatory assertions

- **Happy-path control:** every vector row has at least one authorized happy-path case that succeeds and mutates exactly the intended document/revision.
- **Malformed/invalid negative:** each vector has an invalid input or unauthorized call that returns the named canonical refusal, changes no graph/document/revision, and emits a structured host log.
- **Error-log verification:** log includes `level`, `subsystem`, `event`, `operation`, `correlationId`, `at`; refusal cases include `refusal`, `subject`/`field`; no forbidden key or raw secret/path appears; no client stack trace.
- **No throw:** invalid inputs are values (`Outcome` refusal), never uncaught throws or unhandled rejections.
- **Agent fences:** every vector/happy path has an unfenced/control case, an allowed in-fence case, and an out-of-fence denial with zero mutation/handler/provider call and redacted log; request-scoped envelopes only narrow.

<!-- BEGIN GENERATED CANONICAL REFERENCE -->
> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.

- **Schema / foundation:** `emerald-code-graph/1`; `provident-electron` `^0.6.0`; Gnosis service `http://127.0.0.1:3789`.
- **Census:** 60 refusals, 65 limits, 24 global vectors, 15 E2E batteries, 22 fault points, 8 panes, 3 stage templates, 34 catalog tools.
- **Key limits:** `MAX_SOURCE_FILE_BYTES=1048576`, `MAX_SOURCE_FILE_LINES=20000`, `MAX_BLOCK_DEPTH=64`, `MAX_CASCADE_FILES=100`, `MAX_EDITOR_VIEWPORT_LINES=120`, `MAX_TOOL_ARG_BYTES=1048576`.
- **Provider ports:** `CodeStorePort`→`gnosis-store`, `CodeGraphPort`→`code-graph`, `ProjectFsPort`→`code-graph`, `EmbeddingPort`→`ai-tooling`, `AttributionPort`→`ai-tooling`, `TestRunnerPort`→`test-instrumentation`, `ToolCatalogPort`→`mcp-contract`, `CodeExportPort`→`code-graph`, `GitPort`→`git-management`.
- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.
<!-- END GENERATED CANONICAL REFERENCE -->
