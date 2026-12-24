# Generated — fault points (do not edit)

Source: `strata/canonical/faults.json`.

| Fault | Owner | Surface | Use |
| --- | --- | --- | --- |
| `clock.now` | `shared-contracts` | ClockPort.now | deterministic timestamps and preview expiry |
| `id.mint` | `shared-contracts` | IdPort.mint | deterministic document/correlation ids in tests |
| `gnosis.request` | `gnosis-store` | CodeStorePort transport | inject HTTP refusal, timeout, or malformed envelope |
| `gnosis.status` | `gnosis-store` | CodeStorePort health | inject unavailable, starting, ready, degraded |
| `gnosis.conflict` | `gnosis-store` | CodeStorePort commit | inject stale base revision conflict with no mutation |
| `parser.tokenize` | `code-graph` | CodeGraphPort.parseFile | inject malformed token stream |
| `parser.timeout` | `code-graph` | CodeGraphPort.parseFile | abort parse at the canonical budget |
| `graph.validate` | `code-graph` | CodeGraphPort.validateGraph | return a named graph violation |
| `export.compile` | `code-graph` | CodeGraphPort.compileExport | inject deterministic compiler failure or byte drift |
| `embedding.embed` | `ai-tooling` | EmbeddingPort.embed | inject unavailable provider or malformed vector |
| `attribution.score` | `ai-tooling` | AttributionPort.proposeAttributions | inject untrusted score or missing citation |
| `testRunner.run` | `test-instrumentation` | TestRunnerPort.runTests | inject nonzero exit, timeout, or crash |
| `testInstrumentation.collect` | `test-instrumentation` | TestRunnerPort.collectLineTrace | inject malformed, negative, or truncated coverage |
| `ui.render` | `editor-ui` | render pipeline | inject refused render intent and retain prior paint |
| `auth.principal` | `mcp-contract` | ToolCatalogPort.invoke | inject guest/user/admin/agent principals |
| `mcp.toolCall` | `mcp-contract` | ToolCatalogPort.invoke | inject malformed or unauthorized tool calls |
| `store.write` | `gnosis-store` | CodeStorePort commit | inject persistence unavailable before/after commit |
| `review.expire` | `editor-ui` | review queue pending expiry | inject review expiry/stale transition |
| `git.process` | `git-management` | GitPort child process | inject timeout/nonzero/malformed output with zero mutation |
| `git.profile` | `git-management` | operator Git profile resolution | inject missing/unapproved/malformed Git profile |
| `git.conflict` | `git-management` | Git preview/apply and sync staging | inject worktree/Gnosis revision/hash drift between preview and apply |
| `git.fs` | `git-management` | Git worktree path jail | inject filesystem/symlink containment failure with zero mutation |
