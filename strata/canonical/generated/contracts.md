# Generated — contracts (do not edit)

Source: `strata/canonical/contracts.json`. Regenerate with `node strata/tools/docs-generate.mjs`.

- Code graph schema: `emerald-code-graph/1`
- Foundation: `provident-electron` `^0.6.0`, renderer `provident-ssr`
- Gnosis service: `http://127.0.0.1:3789` (methods POST)
- Graph node types: File, Block, Line, Declaration, Invocation (Gnosis ontology types: Block, Line, Declaration, Invocation)
- Graph relation types: declares, references, calls, constructs, assigns, reads, writes, extends, implements, imports, exports, member-of, overrides, tests, covers, attributed-to, attributed-from
- AI permission tiers (ascending): none < non-generative < non-code < full
- Provider ports: `CodeStorePort` → `gnosis-store`, `CodeGraphPort` → `code-graph`, `ProjectFsPort` → `code-graph`, `EmbeddingPort` → `ai-tooling`, `AttributionPort` → `ai-tooling`, `TestRunnerPort` → `test-instrumentation`, `ToolCatalogPort` → `mcp-contract`, `CodeExportPort` → `code-graph`, `GitPort` → `git-management`

## Tool catalog

| Tool | Group | Mutates | UI action | Min AI tier |
| --- | --- | --- | --- | --- |
| `emerald.capabilities` | read | no | — | — |
| `emerald.project.open` | emerald-edit | yes | `open-project` | — |
| `emerald.project.list` | read | no | `list-projects` | — |
| `emerald.file.read_graph` | read | no | — | — |
| `emerald.file.read_source` | read | no | `open-file` | — |
| `emerald.file.import` | emerald-edit | yes | `import-file` | — |
| `emerald.file.save` | emerald-edit | yes | `save-file` | — |
| `emerald.file.export` | read | no | `export-file` | — |
| `emerald.symbol.find` | read | no | `find-symbol` | — |
| `emerald.refactor.preview` | emerald-refactor | no | `preview-refactor` | — |
| `emerald.refactor.apply` | emerald-edit | yes | `apply-refactor` | — |
| `emerald.search.semantic` | read | no | `semantic-search` | `non-generative` |
| `emerald.attribution.query` | read | no | `query-attribution` | `non-generative` |
| `emerald.attribution.propose` | emerald-intelligence | yes | `propose-attribution` | `non-code` |
| `emerald.fact.compile` | emerald-intelligence | yes | `compile-fact` | `non-code` |
| `emerald.tests.run` | emerald-tests | yes | `run-tests` | — |
| `emerald.tests.latest` | read | no | `show-test-metrics` | — |
| `emerald.review.approve` | emerald-review | yes | `review-approve` | — |
| `emerald.review.revise` | emerald-review | yes | `review-revise` | — |
| `emerald.review.reject` | emerald-review | yes | `review-reject` | — |
| `emerald.review.bulk` | emerald-review | yes | `review-bulk` | — |
| `emerald.agent.scoped` | emerald-edit | yes | — | — |
| `emerald.git.status` | emerald-git | no | `git-status` | — |
| `emerald.git.diff` | emerald-git | no | `git-diff` | — |
| `emerald.git.log` | emerald-git | no | `git-log` | — |
| `emerald.git.branches` | emerald-git | no | `git-branches` | — |
| `emerald.git.stage` | emerald-git | yes | `git-stage` | — |
| `emerald.git.unstage` | emerald-git | yes | `git-unstage` | — |
| `emerald.git.commit` | emerald-git | yes | `git-commit` | — |
| `emerald.git.checkout` | emerald-git | yes | `git-checkout` | — |
| `emerald.git.export_preview` | emerald-git | no | `git-export-preview` | — |
| `emerald.git.export_apply` | emerald-git | yes | `git-export-apply` | — |
| `emerald.git.import_preview` | emerald-git | no | `git-import-preview` | — |
| `emerald.git.import_apply` | emerald-git | yes | `git-import-apply` | — |

## Gnosis write routes relied on

| Operation | Route |
| --- | --- |
| `createDocument` | `POST /documents` |
| `getDocument` | `GET /documents/:id` |
| `updateDocument` | `POST /documents/:id/update` |
| `deleteDocument` | `DELETE /documents/:id` |
| `publishDocument` | `POST /documents/:id/publish` |
| `unpublishDocument` | `POST /documents/:id/unpublish` |
| `archiveDocument` | `POST /documents/:id/archive` |
| `listDocuments` | `GET /documents` |
| `createWiki` | `POST /wikis` |
| `getWiki` | `GET /wikis/:id` |
| `listWikis` | `GET /wikis` |
| `batch` | `POST /batch` |
| `createFact` | `POST /graph/facts` |
| `updateFact` | `POST /graph/facts/:fact_key/update` |
| `deleteFact` | `POST /graph/facts/:fact_key/delete` |
| `batchOperationSchema` | `[object Object]` |
| `batchAtomicDeleteSupport` | `[object Object]` |
| `factList` | `GET /wikis/:id/facts` |
| `factGet` | `GET /wikis/:id/facts/:fact_key` |
| `nodes` | `GET /wikis/:id/nodes` |
| `edges` | `GET /wikis/:id/edges` |
| `changes` | `GET /changes` |
| `query` | `POST /rag/query` |

## Events

- `emerald.project.changed`
- `emerald.file.changed`
- `emerald.refactor.applied`
- `emerald.attribution.updated`
- `emerald.tests.completed`
- `emerald.search.openFile`
- `emerald.review.staged`
- `emerald.review.approved`
- `emerald.review.rejected`
- `emerald.review.revise`
- `emerald.review.comment`
- `emerald.review.stageRequest`
- `emerald.review.stageReply`
- `emerald.git.changed`

## Review Required policy

- Setting: `reviewRequired` (component-design-applied (D-31 git management; adversarial review fixes applied)); origins llm, mcp
- Queue pane: `pane-emerald-review`; filters: agent, tool, subdirectory, origin, targetDocument, status, timeRange, metadataSearch; bulk: approve-all, reject-all, revise-all
- Review tools (human window admin / Emerald Operator authority only): emerald.review.approve, emerald.review.revise, emerald.review.reject, emerald.review.bulk; MCP exposed: false
- Comment max: `MAX_REVIEW_COMMENT_CHARS`; pending limits: MAX_PENDING_REVIEWS, MAX_PENDING_REVIEW_AGE_MS, MAX_REVIEW_COMMENT_CHARS
