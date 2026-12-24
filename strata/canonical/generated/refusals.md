# Generated — refusals (do not edit)

Source: `strata/canonical/refusals.json`.

| Name | Class | Log level | Trigger |
| --- | --- | --- | --- |
| `InvalidArgument` | input | warn | argument has wrong shape, type, or disallowed value |
| `MissingField` | input | warn | required field is absent |
| `UnknownField` | input | warn | closed input object carries an unrecognized key |
| `ValueOutOfRange` | input | warn | numeric or enum value lies outside the canonical bounds |
| `OversizeInput` | limit | warn | input exceeds a canonical size, count, depth, or byte limit |
| `PathInvalid` | input | warn | project-relative path is malformed, absolute, has traversal segments, or contains NUL |
| `PathOutsideProject` | authority | warn | resolved path escapes the declared project root |
| `UnsupportedLanguage` | input | warn | file language has no registered parser adapter |
| `ParseFailed` | input | warn | source cannot be parsed into the code graph |
| `ParseTimeout` | limit | warn | parser exceeded the canonical parse budget |
| `GraphInvalid` | contract | error | graph violates emerald-code-graph/1 structure or sentinel rules |
| `GraphTooLarge` | limit | warn | graph exceeds node, edge, depth, or payload limits |
| `SymbolNotFound` | state | info | symbol lookup found no matching declaration |
| `AmbiguousSymbol` | state | warn | symbol reference matches more than one declaration |
| `CascadePlanInvalid` | input | warn | refactor plan is malformed, unsupported, or would produce an invalid graph |
| `CascadePlanStale` | conflict | warn | plan base revisions or graph hashes no longer match the committed state |
| `CascadePreviewRequired` | state | warn | apply was requested without a matching preview token |
| `CascadeLimitExceeded` | limit | warn | cascade exceeds file, edit, operation, or payload limits |
| `NoChanges` | state | info | edit or import was a no-op against the committed graph |
| `UnsupportedEdit` | input | warn | edit operation is not supported at the addressed node or language |
| `ExportFailed` | state | error | compiled export could not be produced from a valid graph |
| `ExportMismatch` | contract | error | committed graph hash and compiled export hash do not match the save receipt |
| `ConflictError` | conflict | warn | Gnosis rejected a stale base revision or precondition |
| `UnresolvedReference` | contract | warn | graph contains or would contain a broken or stale reference |
| `SchemaMismatch` | contract | error | code graph or wire schema version is unsupported |
| `EngineUnavailable` | availability | error | Gnosis service is not ready or unreachable |
| `EngineError` | availability | error | Gnosis returned a malformed or unexpected answer |
| `DocumentNotFound` | state | info | Gnosis document does not exist |
| `WikiNotFound` | state | info | Gnosis wiki does not exist |
| `ValidationError` | input | warn | Gnosis rejected a value at its boundary |
| `InvalidState` | state | warn | operation is illegal in the current document or workflow state |
| `DocumentInUse` | state | warn | deletion refused because another document holds a live reference |
| `ApprovalRequired` | authority | warn | operator-approved capability policy snapshot/digest missing, mismatched, malformed, or stale; conflicting capture/vault auth mode; control policyUpdate digest/policy invalid |
| `Unauthenticated` | authority | warn | service bearer/host capability absent, malformed, wrong signature/aud/scope/module/header mismatch, role/transport/claim invalid, expired/skewed/replayed/revoked, cache overflow, or control channel/auth unavailable |
| `AiTierDenied` | authority | warn | AI operation requires a higher configured AI permission tier |
| `NotAuthorized` | authority | warn | caller lacks the required role or granted tool group |
| `app-namespace-claimed` | authority | warn | foundation module declaration refused because a public tool leaf is already claimed |
| `SessionRequired` | authority | warn | operation requires an authenticated operator session |
| `ToolNotFound` | state | info | no registered tool matches the requested name |
| `ToolGroupDisabled` | authority | warn | tool is absent because its group is not granted |
| `ProjectNotFound` | state | info | project manifest or Gnosis wiki does not exist |
| `FileNotFound` | state | info | file graph or import source does not exist |
| `FileAlreadyExists` | state | warn | import target path is already present in the project |
| `FileTooLarge` | limit | warn | single source file exceeds the canonical byte or line limit |
| `TooManyFiles` | limit | warn | project or cascade exceeds the canonical file count |
| `BufferConflict` | conflict | warn | unsaved buffer no longer matches the base revision it was opened from |
| `DocumentEdited` | state | warn | document changed after a command read it and before it was applied |
| `ProviderUnavailable` | availability | warn | optional local embedding, attribution, or test provider is absent or unreachable |
| `ProviderError` | availability | error | optional provider returned malformed or untrustworthy output |
| `AttributionInvalid` | contract | warn | attribution candidate has no citation, invalid score, or unknown target |
| `SearchQueryInvalid` | input | warn | semantic search query is empty, malformed, or over the query limit |
| `CoverageDataInvalid` | contract | warn | test execution trace is malformed, negative, or refers to an unknown test or line |
| `TestRunNotFound` | state | info | no stored test-run record matches the request |
| `ReadOnlyProject` | authority | warn | project is opened read-only or the caller has read role only |
| `RateLimited` | limit | warn | operation budget for the caller or session is exhausted |
| `OperationUnsupported` | state | warn | feature is unavailable for the selected language, provider, or deployment |
| `InternalError` | internal | error | unexpected internal failure; never exposes stack traces or raw paths to callers |
| `AgentFenceDenied` | authority | warn | fenced agent requested a read, projection, write, section, test, derived resource, or request scope outside the effective agent fence |
| `GitProfileNotFound` | state | info | Git profileId is absent, unknown, or not operator-approved |
| `GitWorktreeDirty` | state | warn | Git checkout/branch switch/export refused because the approved worktree has conflicting dirty or untracked changes |
