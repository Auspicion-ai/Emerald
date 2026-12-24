# Generated — global attack vectors and batteries (do not edit)

Source: `strata/canonical/attack-vectors.json`.

| AV | Vector | Owner |
| --- | --- | --- |
| `AV-01` | Unauthorized tool or privilege escalation | `mcp-contract` |
| `AV-02` | Service token theft or cross-origin exfiltration | `gnosis-store` |
| `AV-03` | Path traversal or project-root escape | `code-graph` |
| `AV-04` | Malformed graph or code payload injection | `code-graph` |
| `AV-05` | Stale revision lost update or race | `gnosis-store` |
| `AV-06` | Broken or stale reference used in cascade or export | `refactor-cascade` |
| `AV-07` | Parser resource exhaustion or hostile source text | `code-graph` |
| `AV-08` | Prompt injection or poisoned retrieval steering a mutation | `ai-tooling` |
| `AV-09` | Secret or raw-path leakage in logs, render, or export | `shared-contracts` |
| `AV-10` | Tool argument confusion or unknown-field smuggling | `shared-contracts` |
| `AV-11` | Dependency cycle, sibling reach-in, or namespace collision | `mcp-contract` |
| `AV-12` | Test instrumentation tampering or spoofed coverage | `test-instrumentation` |
| `AV-13` | Fan-out denial of service | `editor-ui` |
| `AV-14` | Prototype pollution in graph JSON values | `shared-contracts` |
| `AV-15` | Untrusted provider output forging citations or authority | `ai-tooling` |
| `AV-16` | Nondeterministic or mismatched export | `code-graph` |
| `AV-17` | Stale pending decision or contract drift | `shared-contracts` |
| `AV-18` | UI direct-write bypass of the code graph | `editor-ui` |
| `AV-19` | Agent work fence bypass, scope widening, or alternate-tool escape | `mcp-contract` |
| `AV-20` | Fenced read projection, cache, review, or log leaks excluded source | `editor-ui` |
| `AV-21` | Line-node anchor tampering or stale anchor widens a fenced section | `code-graph` |
| `AV-22` | Git worktree path jail escape, .git/symlink tampering, or argv/option injection | `git-management` |
| `AV-23` | Git child-process execution or network/credential exfiltration via hooks, filters, config, or remotes | `git-management` |
| `AV-24` | Unreviewed, conflict-blind, widened, or silent-delete Git-to-Gnosis sync | `git-management` |

| Battery | Title |
| --- | --- |
| `ATK-E2E-01` | Auth, principal, and tool-group gates |
| `ATK-E2E-02` | Stale revision conflict with zero mutation |
| `ATK-E2E-03` | Malformed graph and source refusal with structured log |
| `ATK-E2E-04` | Path traversal import and export |
| `ATK-E2E-05` | Atomic multi-file cascade and rollback |
| `ATK-E2E-06` | Secret, token, and raw-path redaction |
| `ATK-E2E-07` | Injected retrieval cannot mutate without confirmation |
| `ATK-E2E-08` | Oversize, deep nesting, and fan-out limits |
| `ATK-E2E-09` | Test instrumentation integrity and stored metrics |
| `ATK-E2E-10` | UI and MCP handler parity |
| `ATK-E2E-11` | Foundation preflight and Gnosis auth handshake |
| `ATK-E2E-12` | Deterministic export byte oracle and canonical gate evidence |
| `ATK-E2E-13` | Agent work fence confinement, anchor stability, alternate-tool denial, and review widening |
| `ATK-E2E-14` | Git worktree confinement, child-process hardening, and local-only operations |
| `ATK-E2E-15` | Git two-way sync review, conflict, reviewed deletion, and fence isolation |
