# Generated — limits (do not edit)

Source: `strata/canonical/limits.json`.

| Key | Value | Unit | Applies to |
| --- | --- | --- | --- |
| `MAX_SOURCE_FILE_BYTES` | 1048576 | bytes | single source file parse/import/export |
| `MAX_SOURCE_FILE_LINES` | 20000 | lines | single source file |
| `MAX_LINE_LENGTH_CHARS` | 4096 | characters | single source line |
| `MAX_BLOCK_DEPTH` | 64 | levels | recursive block nesting |
| `MAX_BLOCKS_PER_FILE` | 4096 | blocks | source-file graph blocks |
| `MAX_NODES_PER_GRAPH` | 200000 | nodes | one Gnosis document graph; exceeds line + block + declaration/invocation worst case for MAX_SOURCE_FILE_LINES |
| `MAX_EDGES_PER_GRAPH` | 400000 | edges | one Gnosis document graph |
| `MAX_GRAPH_PAYLOAD_BYTES` | 1048576 | bytes | encoded Gnosis graph request payload |
| `MAX_PARSE_TIMEOUT_MS` | 5000 | milliseconds | single file parse |
| `MAX_EXPORT_BYTES` | 1048576 | bytes | compiled file export |
| `MAX_PROJECT_FILES` | 5000 | files | one project |
| `MAX_PATH_CHARS` | 1024 | characters | project-relative path |
| `MAX_CASCADE_FILES` | 100 | files | one refactor cascade; matches Gnosis POST /batch operation cap |
| `MAX_CASCADE_EDITS` | 500 | edit operations | one refactor cascade |
| `MAX_CASCADE_PREVIEW_ITEMS` | 500 | items | one preview answer |
| `MAX_COMMIT_PLAN_AGE_MS` | 300000 | milliseconds | preview token validity window |
| `MAX_ACTIVE_PREVIEWS` | 32 | previews | in-memory refactor preview store per activation |
| `MAX_EDITOR_VIEWPORT_LINES` | 120 | line nodes | rendered editor viewport |
| `MAX_EDITOR_BUFFER_LINES` | 20000 | lines | editor buffer and code graph |
| `MAX_SEARCH_QUERY_CHARS` | 500 | characters | semantic search query |
| `MAX_SEARCH_TOP_K` | 50 | results | semantic search and attribution candidates |
| `MAX_EMBEDDING_INPUT_CHARS` | 8000 | characters | one embedding input chunk |
| `MAX_ATTRIBUTION_CANDIDATES` | 100 | candidates | one attribution query |
| `MAX_FACT_KEY_CHARS` | 200 | characters | Gnosis factKey |
| `MAX_RATIONALE_CHARS` | 4000 | characters | attribution rationale text |
| `MAX_CHANGE_BUFFER_EVENTS` | 256 | events | bridge bounded change-feed ring |
| `MAX_CHANGE_BATCH_EVENTS` | 100 | events | one change-feed poll response |
| `MAX_TEST_EVENTS` | 50000 | events | one instrumented test run |
| `MAX_TEST_LINE_ROWS` | 5000 | line rows | one stored test-run record |
| `MAX_TOOL_ARG_BYTES` | 1048576 | bytes | one MCP/tool argument object |
| `MAX_LOG_DETAIL_CHARS` | 512 | characters | redacted log detail field |
| `MAX_CORRELATION_ID_CHARS` | 128 | characters | correlationId and requestId |
| `MAX_PROJECT_NAME_CHARS` | 100 | characters | project/wiki name |
| `MAX_TITLE_CHARS` | 200 | characters | Gnosis document title |
| `MAX_UI_PALETTE_ITEMS` | 100 | items | command palette and search lists |
| `MAX_RATE_BURST` | 60 | requests | per-caller burst budget |
| `MAX_RATE_PER_MINUTE` | 120 | requests | per-caller sustained budget |
| `MAX_PENDING_REVIEWS` | 100 | pending reviews | one review queue |
| `MAX_PENDING_REVIEW_AGE_MS` | 3600000 | milliseconds | pending review lifetime |
| `MAX_REVIEW_COMMENT_CHARS` | 1000 | characters | review action comment field |
| `MAX_CAPABILITY_TTL_MS` | 300000 | milliseconds | host capability lifetime |
| `MAX_CLOCK_SKEW_MS` | 30000 | milliseconds | host capability iat/exp skew |
| `MAX_CONTROL_MESSAGE_BYTES` | 65536 | bytes | host control channel message |
| `MAX_REVOCATION_ENTRIES` | 10000 | entries | bridge revocation retention through max exp |
| `MAX_POLICY_MODULES` | 64 | modules | policy allowedModules list |
| `MAX_CAPABILITY_TOKEN_BYTES` | 8192 | bytes | one host capability token/header |
| `MAX_JTI_CACHE_ENTRIES` | 10000 | entries | bridge jti replay cache (fail-closed overflow) |
| `MAX_FENCE_POLICIES` | 64 | policies | one operator agent-fence snapshot |
| `MAX_FENCE_RULES` | 64 | rules | file/derived scope rules per fence policy |
| `MAX_FENCE_RANGES` | 128 | ranges/anchors | line ranges, line-node anchor pairs, and declaration selectors per fence rule |
| `MAX_FENCE_REQUEST_BYTES` | 65536 | bytes | one request-scoped agent fence envelope |
| `MAX_GIT_PROFILES` | 32 | profiles | one operator Git profile catalog |
| `MAX_GIT_PROCESS_TIMEOUT_MS` | 10000 | milliseconds | one git child-process command |
| `MAX_GIT_OUTPUT_BYTES` | 1048576 | bytes | one git command stdout capture |
| `MAX_GIT_STDERR_BYTES` | 65536 | bytes | one git command stderr capture |
| `MAX_GIT_DIFF_FILES` | 100 | files | one git diff result |
| `MAX_GIT_DIFF_LINES` | 2000 | lines | one git diff result |
| `MAX_GIT_LOG_ENTRIES` | 100 | entries | one git log result |
| `MAX_GIT_FILES` | 5000 | files | one Git worktree list/sync |
| `MAX_GIT_BRANCHES` | 500 | branches | one local Git branch list |
| `MAX_GIT_PATHS_PER_OP` | 200 | paths | stage/unstage/checkout path list |
| `MAX_GIT_SYNC_FILES` | 100 | files | one Git sync review item set |
| `MAX_GIT_PREVIEW_AGE_MS` | 300000 | milliseconds | Git export/import preview token lifetime |
| `MAX_ACTIVE_GIT_PREVIEWS` | 32 | previews | in-memory Git preview store per activation |
| `MAX_GIT_COMMIT_MESSAGE_CHARS` | 4000 | characters | Git commit message |
