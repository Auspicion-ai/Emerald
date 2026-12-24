import {
  AI_TIER_ORDER_CANONICAL,
  COMMENT_POLICY,
  GATED_TOOLS,
  ID_PATTERNS,
  LAYOUT,
  PENDING_STORE,
  REVIEW_EVENTS,
  REVIEW_POLICY,
  TOOL_BY_NAME,
  TOOL_CATALOG,
  type ToolCatalogRow
} from '../shared/emerald/canonical.js'
import { validateReviewPolicy } from '../shared/emerald/review.js'
import { GIT_RESERVED_ARG_KEYS } from '../shared/emerald/git.js'
import { canonicalJsonString } from '../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, type FieldSpec } from '../shared/emerald/validate.js'
import { deepFreeze, safeActionToken, sanitizeFieldKey } from './errors.js'
import { validatePrincipalValue } from './principal.js'
import {
  MODULE_NAMES,
  TOOL_GROUPS,
  type CatalogEntry,
  type CatalogEntrySummary,
  type FoundationRole,
  type ModuleName,
  type Principal,
  type ToolGroup,
  type TransportKind
} from './types.js'

export const REVIEW_ACTION_TOOLS: readonly string[] = (REVIEW_POLICY.reviewActions.tools as readonly string[])

export const MODULE_OWNERSHIP: Readonly<Record<ModuleName, readonly string[]>> = {
  'emerald-editor': [
    'emerald.capabilities',
    'emerald.project.open',
    'emerald.project.list',
    'emerald.file.read_graph',
    'emerald.file.read_source',
    'emerald.file.import',
    'emerald.file.save',
    'emerald.file.export',
    'emerald.symbol.find',
    'emerald.agent.scoped',
    'emerald.review.approve',
    'emerald.review.revise',
    'emerald.review.reject',
    'emerald.review.bulk'
  ],
  'emerald-refactor': ['emerald.refactor.preview', 'emerald.refactor.apply'],
  'emerald-intelligence': [
    'emerald.search.semantic',
    'emerald.attribution.query',
    'emerald.attribution.propose',
    'emerald.fact.compile'
  ],
  'emerald-tests': ['emerald.tests.run', 'emerald.tests.latest'],
  'emerald-git': ['emerald.git.status', 'emerald.git.diff', 'emerald.git.log', 'emerald.git.branches', 'emerald.git.stage', 'emerald.git.unstage', 'emerald.git.commit', 'emerald.git.checkout', 'emerald.git.export_preview', 'emerald.git.export_apply', 'emerald.git.import_preview', 'emerald.git.import_apply']
}

const OWNERSHIP_BY_TOOL = new Map<string, ModuleName>()
for (const module of MODULE_NAMES) {
  for (const tool of MODULE_OWNERSHIP[module]) OWNERSHIP_BY_TOOL.set(tool, module)
}

const CANONICAL_INDEX = new Map<string, number>(TOOL_CATALOG.map((row, i) => [row.name, i]))
const LAYOUT_ROWS = (LAYOUT.uiActions ?? []) as unknown

export const RESERVED_ARG_KEYS: ReadonlySet<string> = new Set([
  'origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired', 'authority',
  'roles', 'role', 'caller', 'principal', 'groups', 'grantedGroups', 'actor',
  'authorship', 'token', 'cookie', 'session', 'sessionId', 'capability', 'secret',
  'aiTier', 'minAiTier', 'tier', 'correlationId', 'requestId', 'action',
  'transport', 'kind', ...GIT_RESERVED_ARG_KEYS
])
const REVIEW_ONLY_ARG_KEYS = new Set([
  'reviewId', 'comment', 'bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount'
])

export interface DerivedEntryMeta {
  readonly reviewGated: boolean
  readonly mcpExposed: boolean
  readonly allowedTransports: readonly TransportKind[]
  readonly allowedRoles: readonly FoundationRole[]
  readonly selfApprovalDenied: boolean
  readonly isReviewAction: boolean
  readonly explicitHumanStaging: boolean
  readonly allowSameHumanApproval: boolean
  readonly appliesToActions: readonly ['approve', 'approve-all']
  readonly reviewAction?: 'approve' | 'revise' | 'reject' | 'bulk'
}

export function isReviewActionTool(tool: string): boolean {
  return REVIEW_ACTION_TOOLS.includes(tool)
}

export function reviewActionForTool(tool: string): 'approve' | 'revise' | 'reject' | 'bulk' | undefined {
  switch (tool) {
    case 'emerald.review.approve': return 'approve'
    case 'emerald.review.revise': return 'revise'
    case 'emerald.review.reject': return 'reject'
    case 'emerald.review.bulk': return 'bulk'
    default: return undefined
  }
}

export function canonicalRow(tool: string): ToolCatalogRow | undefined {
  return TOOL_BY_NAME.get(tool)
}

export function canonicalToolName(tool: unknown): tool is string {
  return typeof tool === 'string' && TOOL_BY_NAME.has(tool)
}

export function moduleOwnsTool(module: ModuleName, tool: string): boolean {
  return OWNERSHIP_BY_TOOL.get(tool) === module
}

export function moduleOwnsValid(module: unknown): module is ModuleName {
  return typeof module === 'string' && (MODULE_NAMES as readonly string[]).includes(module)
}

export function groupValid(group: unknown): group is ToolGroup {
  return typeof group === 'string' && (TOOL_GROUPS as readonly string[]).includes(group)
}

export function transportValid(value: unknown): value is TransportKind {
  return value === 'stdio' || value === 'http' || value === 'window'
}

export function roleValid(value: unknown): value is FoundationRole {
  return value === 'guest' || value === 'user' || value === 'admin'
}

export function internalNameMatches(module: ModuleName, tool: string, internalName: unknown): boolean {
  if (typeof internalName !== 'string' || internalName.length === 0 || internalName.length > 256) return false
  const leaf = tool.startsWith('emerald.') ? tool.slice('emerald.'.length) : tool
  const candidates = [`module:${module}.${tool}`, `module:${module}.${leaf}`]
  if (!candidates.includes(internalName)) return false
  return /^module:[a-z][a-z0-9-]{0,63}\.[A-Za-z0-9_.]+$/.test(internalName)
}

export function canonicalSort<T extends { readonly tool: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const ia = CANONICAL_INDEX.get(a.tool)
    const ib = CANONICAL_INDEX.get(b.tool)
    if (ia !== undefined && ib !== undefined && ia !== ib) return ia - ib
    if (ia !== undefined && ib === undefined) return -1
    if (ia === undefined && ib !== undefined) return 1
    return a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0
  })
}

export interface LayoutIntegrity {
  readonly actionToTool: ReadonlyMap<string, string>
  readonly toolToAction: ReadonlyMap<string, string>
}

export function validateCanonicalLayout(ctx: CorrelationContext): Outcome<LayoutIntegrity> {
  const actionToTool = new Map<string, string>()
  const toolToAction = new Map<string, string>()
  if (!Array.isArray(LAYOUT_ROWS)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.layout.uiActions', field: '/uiActions', detail: 'layout uiActions malformed' })
  }
  for (let i = 0; i < LAYOUT_ROWS.length; i += 1) {
    const row = LAYOUT_ROWS[i]
    if (!isPlainObject(row)) return refuse('SchemaMismatch', ctx, { subject: 'canonical.layout.uiActions', field: `/uiActions/${i}`, detail: 'layout action row malformed' })
    for (const k of Object.keys(row)) {
      if (k !== 'action' && k !== 'tool') return refuse('SchemaMismatch', ctx, { subject: 'canonical.layout.uiActions', field: `/uiActions/${i}/${k}`, detail: 'layout action row has unexpected field' })
    }
    if (typeof row.action !== 'string' || row.action.length === 0 || row.action.length > 128 || typeof row.tool !== 'string' || row.tool.length === 0) {
      return refuse('SchemaMismatch', ctx, { subject: 'canonical.layout.uiActions', field: `/uiActions/${i}`, detail: 'layout action row malformed' })
    }
    const canonical = TOOL_BY_NAME.get(row.tool)
    if (!canonical) return refuse('SchemaMismatch', ctx, { subject: 'canonical.layout.uiActions', field: `/uiActions/${i}/tool`, detail: 'layout action references unknown tool' })
    if (canonical.uiAction !== row.action) {
      return refuse('SchemaMismatch', ctx, { subject: row.tool, field: `/uiActions/${i}/action`, detail: 'layout action disagrees with canonical tool uiAction' })
    }
    if (actionToTool.has(row.action)) {
      return refuse('SchemaMismatch', ctx, { subject: safeActionToken(row.action), field: `/uiActions/${i}/action`, detail: 'duplicate layout action mapping' })
    }
    if (toolToAction.has(row.tool)) {
      return refuse('SchemaMismatch', ctx, { subject: row.tool, field: `/uiActions/${i}/tool`, detail: 'duplicate layout tool mapping' })
    }
    actionToTool.set(row.action, row.tool)
    toolToAction.set(row.tool, row.action)
  }
  for (const row of TOOL_CATALOG) {
    if (row.uiAction !== null) {
      const mapped = actionToTool.get(row.uiAction)
      if (mapped !== row.name) {
        return refuse('SchemaMismatch', ctx, { subject: row.name, field: `/uiActions/${row.uiAction}`, detail: 'canonical tool uiAction has no matching layout mapping' })
      }
      if (toolToAction.get(row.name) !== row.uiAction) {
        return refuse('SchemaMismatch', ctx, { subject: row.name, field: `/uiActions/${row.uiAction}`, detail: 'layout mapping disagrees with canonical tool uiAction' })
      }
    } else if (toolToAction.has(row.name)) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/uiActions', detail: 'layout maps a tool whose canonical uiAction is null' })
    }
  }
  return ok({ actionToTool, toolToAction })
}

function eq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

const EXPECTED_REVIEW_POLICY = {
  setting: 'reviewRequired',
  configuredBy: 'operator/workspace AI permission settings (never tool args)',
  appliesToOrigins: ['llm', 'mcp'],
  gatedTools: ['emerald.file.save', 'emerald.file.import', 'emerald.refactor.apply', 'emerald.attribution.propose', 'emerald.fact.compile', 'emerald.git.import_apply'],
  actions: ['approve', 'revise', 'reject'],
  silentWithoutComment: ['approve', 'reject'],
  alwaysNotifyAgent: ['revise'],
  commentLoggedAsEvent: true,
  commentReturnedToAgent: true,
  noAuthorityMutationBeforeApprove: true,
  queuePane: {
    id: 'pane-emerald-review',
    lists: 'unreviewed staged changes (LLM-driven and MCP-driven under Review Required), origin-labeled',
    bulkActions: ['approve-all', 'reject-all', 'revise-all'],
    bulkComment: 'optional shared comment per bulk action',
    bulkApproveAtomicity: 'non-Git refactor groups commit atomically by project; Git review items are individually atomic (modify batch approveStagedBatch, each add approveNewSourceDocument, each delete approveStagedDeletion) and never merged into one cross-item transaction; stale/conflict leaves item/group unchanged and listed and stops further groups; already committed items reported',
    emptyState: 'named empty state, no silent blank',
    filters: ['agent', 'tool', 'subdirectory', 'origin', 'targetDocument', 'status', 'timeRange', 'metadataSearch'],
    filterSemantics: { combine: 'AND', chips: true, matchCount: true, searchScope: 'review metadata only; never source text' },
    bulkScope: {
      appliesTo: 'currently active filtered result set only',
      requestCarries: ['filter', 'reviewIdSnapshot', 'expectedCount'],
      hiddenItemsIncluded: false,
      changedSetRefusal: 'ConflictError',
      zeroMatches: 'bulk buttons disabled, no action sent',
      snapshotRevalidation: 'any snapshot item not pending/matching -> ConflictError, zero mutation, refresh list',
      approvalAtomicity: 'whole snapshot revalidated first; then project groups in deterministic order; group conflict leaves that group unchanged/listed and stops further groups; already committed groups reported',
      staleFilterRule: 'pending->stale transition changes matching set; snapshot revalidation catches it',
      orderingKey: 'projectId asc, reviewId asc'
    },
    filterNodes: {
      agent: 'emerald-review-filter-agent',
      tool: 'emerald-review-filter-tool',
      subdirectory: 'emerald-review-filter-subdir',
      origin: 'emerald-review-filter-origin',
      targetDocument: 'emerald-review-filter-target',
      status: 'emerald-review-filter-status',
      timeRange: 'emerald-review-filter-time',
      metadataSearch: 'emerald-review-filter-search',
      chips: 'emerald-review-filter-chips'
    }
  },
  designStatus: 'component-design-applied (D-31 git management; adversarial review fixes applied)',
  events: ['emerald.review.staged', 'emerald.review.approved', 'emerald.review.rejected', 'emerald.review.revise', 'emerald.review.comment', 'emerald.review.stageRequest', 'emerald.review.stageReply'],
  reviewActions: {
    tools: ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk'],
    group: 'emerald-review',
    allowedTransports: ['window'],
    allowedRoles: ['admin'],
    mcpExposed: false,
    selfApprovalDenied: true,
    refusal: 'NotAuthorized',
    authorityNote: 'foundation role admin + window origin + live sessionId; operator is Emerald authority label derived from human admin, not a signed foundation role'
  },
  commentPolicy: {
    maxCharsKey: 'MAX_REVIEW_COMMENT_CHARS',
    logEvent: 'emerald.review.comment',
    loggedRedacted: true,
    agentFeedbackIntactWithinBound: true,
    metadataSearchAllowList: ['reviewId', 'origin', 'agent', 'tool', 'documentId', 'path', 'status', 'createdAt']
  },
  pendingStore: {
    owner: 'editor-ui',
    kind: 'in-memory review store (non-authoritative)',
    limits: ['MAX_PENDING_REVIEWS', 'MAX_PENDING_REVIEW_AGE_MS', 'MAX_REVIEW_COMMENT_CHARS'],
    reviewIdPattern: '^rev-[a-f0-9]{16,64}$',
    expiryRequired: true,
    queueFullRefusal: 'OversizeInput',
    expiryLifecycle: {
      transition: 'pending -> stale',
      candidateCleared: true,
      tombstoneRetainedUntil: 'pruning/withdraw',
      pendingFilterExcludesStale: true,
      lateActionRefusal: 'ConflictError'
    }
  },
  changeOrigin: {
    type: 'llm|mcp|human',
    source: 'trusted ToolInvocation/ToolGate/ToolContext metadata, never args',
    neverFromArgs: true
  },
  noPriorState: {
    supported: true,
    stagingCreatesAuthority: false,
    approveUsesAtomicImport: 'gnosis-store project-locked create+commit+manifest; reject/revise deletes nothing'
  },
  stagedRefactor: {
    holdsCandidateGraphsInPendingReview: true,
    previewConsumedAtStage: true,
    approvalRevalidatesBaseRevisionAndHashes: true,
    expiryBoundToReview: true
  },
  stagingTransport: 'event-bus (correlated request/reply)',
  approvalCommitter: 'editor-ui review action handler -> gnosis-store approveStagedBatch (sole staged approval path; RC registers no committer)',
  reviewEventTypes: { stageRequest: 'emerald.review.stageRequest', stageReply: 'emerald.review.stageReply' },
  runtimeEnabledField: 'enabled (optional operator snapshot boolean; absent = enabled)',
  explicitHumanStaging: {
    tools: ['emerald.git.import_apply'],
    allowSameHumanApproval: true,
    appliesToActions: ['approve', 'approve-all'],
    provenance: 'only trusted human window-admin origin/staging metadata verified by editor-ui; forged/untrusted producer or agent/LLM/MCP origin refused; bulk approve-all evaluates self-approval per item and never widens',
    note: 'Git sync import is always staged; a human window admin may approve their own staged human-origin Git import for approve or per-item approve-all; agent/LLM/MCP self-approval remains denied'
  }
}

export function validateReviewPolicyCandidate(policy: unknown, ctx: CorrelationContext): Outcome<true> {
  const fail = (field: string, detail: string): Outcome<never> => refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy', field, detail })
  if (!isPlainObject(policy)) return fail('/reviewPolicy', 'reviewPolicy must be a plain object')
  const shared = validateReviewPolicy(policy, ctx)
  if (!shared.ok) {
    return refuse(shared.refusal.name, ctx, { subject: 'canonical.reviewPolicy', field: shared.refusal.field ?? '/reviewPolicy', detail: shared.refusal.detail ?? 'reviewPolicy shape invalid' })
  }
  const comparable: Record<string, unknown> = { ...policy }
  const enabled = comparable.enabled
  delete comparable.enabled
  if (enabled !== undefined && typeof enabled !== 'boolean') return refuse('InvalidArgument', ctx, { subject: 'canonical.reviewPolicy', field: '/reviewPolicy/enabled', detail: 'enabled must be boolean' })
  let actualJson: string
  let expectedJson: string
  try {
    actualJson = canonicalJsonString(comparable)
    expectedJson = canonicalJsonString(EXPECTED_REVIEW_POLICY)
  } catch {
    return fail('/reviewPolicy', 'reviewPolicy is not canonical JSON')
  }
  if (actualJson !== expectedJson) return fail('/reviewPolicy', 'reviewPolicy drifted from independent expected contract')
  if (!eq((policy as any).gatedTools, ['emerald.file.save', 'emerald.file.import', 'emerald.refactor.apply', 'emerald.attribution.propose', 'emerald.fact.compile', 'emerald.git.import_apply'])) {
    return fail('/reviewPolicy/gatedTools', 'gated tool set drift')
  }
  void PENDING_STORE
  void COMMENT_POLICY
  void REVIEW_EVENTS
  return ok(true)
}

export function validateCanonicalReviewPolicy(ctx: CorrelationContext): Outcome<true> {
  return validateReviewPolicyCandidate(REVIEW_POLICY, ctx)
}

export function validateCanonicalCatalog(ctx: CorrelationContext, layout: LayoutIntegrity): Outcome<true> {
  const policyCheck = validateCanonicalReviewPolicy(ctx)
  if (!policyCheck.ok) return policyCheck
  const explicitTools = (REVIEW_POLICY as any).explicitHumanStaging?.tools as readonly string[] | undefined
  if (!Array.isArray(explicitTools)) return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.explicitHumanStaging', field: '/reviewPolicy/explicitHumanStaging', detail: 'explicitHumanStaging.tools missing' })
  for (const t of explicitTools) {
    const row = TOOL_BY_NAME.get(t)
    if (!row || row.reviewGated !== true || row.mutates !== true) return refuse('SchemaMismatch', ctx, { subject: t, field: '/explicitHumanStaging', detail: 'explicit human staging tool must be canonical gated mutating tool' })
  }
  for (const row of TOOL_CATALOG) {
    if (typeof row.name !== 'string' || !row.name.startsWith('emerald.')) {
      return refuse('SchemaMismatch', ctx, { subject: 'canonical.toolCatalog', field: '/toolCatalog/name', detail: 'canonical tool name malformed' })
    }
    if (!groupValid(row.group)) return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/group', detail: 'canonical tool group is unknown' })
    if (typeof row.mutates !== 'boolean') return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/mutates', detail: 'canonical tool mutates missing' })
    if (row.uiAction !== null && typeof row.uiAction !== 'string') return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/uiAction', detail: 'canonical tool uiAction malformed' })
    if (row.uiAction !== null && layout.toolToAction.get(row.name) !== row.uiAction) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/uiAction', detail: 'layout action mismatch' })
    }
    if (row.minAiTier !== null && (typeof row.minAiTier !== 'string' || !(AI_TIER_ORDER_CANONICAL as readonly string[]).includes(row.minAiTier))) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/minAiTier', detail: 'canonical tool minAiTier invalid' })
    }
    if (typeof row.reviewGated !== 'boolean') {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewGated', detail: 'canonical per-tool reviewGated metadata missing' })
    }
    const gatedMembership = GATED_TOOLS.includes(row.name)
    if (row.reviewGated !== gatedMembership) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewGated', detail: 'canonical reviewGated conflicts with reviewPolicy.gatedTools' })
    }
    if (row.reviewGated && !row.mutates) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewGated', detail: 'review-gated tool must be mutating' })
    }
    if (isReviewActionTool(row.name)) {
      if (row.group !== REVIEW_POLICY.reviewActions.group || row.mutates !== true || row.minAiTier !== null || row.reviewGated !== false) {
        return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewActions', detail: 'canonical review action metadata conflict' })
      }
    }
    const owner = OWNERSHIP_BY_TOOL.get(row.name)
    if (!owner) return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/module', detail: 'canonical tool has no runtime module owner' })
  }
  const gatedRows = TOOL_CATALOG.filter((r) => r.reviewGated).map((r) => r.name).sort()
  const gatedPolicy = [...GATED_TOOLS].sort()
  if (JSON.stringify(gatedRows) !== JSON.stringify(gatedPolicy)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.gatedTools', field: '/gatedTools', detail: 'gated tools disagree with canonical toolCatalog reviewGated' })
  }
  const actions = REVIEW_POLICY.reviewActions
  const expectedActions = ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk']
  if (!Array.isArray(actions.tools) || JSON.stringify([...actions.tools].sort()) !== JSON.stringify([...expectedActions].sort())) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.reviewActions', field: '/reviewActions/tools', detail: 'review action tool set drift' })
  }
  for (const tool of actions.tools) {
    const r = TOOL_BY_NAME.get(tool)
    if (!r) return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.reviewActions', field: '/reviewActions/tools', detail: 'review action tool missing from canonical toolCatalog' })
    if (r.uiAction === null || layout.actionToTool.get(r.uiAction) !== tool) {
      return refuse('SchemaMismatch', ctx, { subject: tool, field: '/uiActions', detail: 'review action uiAction mapping missing' })
    }
  }
  if (actions.group !== 'emerald-review' || JSON.stringify(actions.allowedTransports) !== JSON.stringify(['window']) ||
      JSON.stringify(actions.allowedRoles) !== JSON.stringify(['admin']) || actions.mcpExposed !== false || actions.selfApprovalDenied !== true) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.reviewActions', field: '/reviewActions', detail: 'review action restriction metadata drift' })
  }
  return ok(true)
}

export function deriveEntryMeta(row: ToolCatalogRow, ctx: CorrelationContext): Outcome<DerivedEntryMeta> {
  const reviewGated = row.reviewGated
  if (typeof reviewGated !== 'boolean') {
    return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewGated', detail: 'canonical per-tool reviewGated metadata missing' })
  }
  if (reviewGated !== GATED_TOOLS.includes(row.name)) {
    return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewGated', detail: 'canonical reviewGated conflicts with reviewPolicy.gatedTools' })
  }
  const reviewAction = reviewActionForTool(row.name)
  if (reviewAction !== undefined) {
    if (row.group !== REVIEW_POLICY.reviewActions.group || row.mutates !== true || row.uiAction === null || row.minAiTier !== null || reviewGated !== false) {
      return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/reviewActions', detail: 'review action metadata conflict' })
    }
    return ok({
      reviewGated: false,
      mcpExposed: false,
      allowedTransports: [...(REVIEW_POLICY.reviewActions.allowedTransports as readonly TransportKind[])],
      allowedRoles: [...(REVIEW_POLICY.reviewActions.allowedRoles as readonly FoundationRole[])],
      selfApprovalDenied: true,
      isReviewAction: true,
      reviewAction,
      explicitHumanStaging: false,
      allowSameHumanApproval: false,
      appliesToActions: ['approve', 'approve-all']
    })
  }
  if (reviewGated && row.mutates !== true) {
    return refuse('SchemaMismatch', ctx, { subject: row.name, field: '/mutates', detail: 'review-gated tool must be mutating' })
  }
  const explicit = (REVIEW_POLICY as any).explicitHumanStaging as { tools: readonly string[]; allowSameHumanApproval: boolean; appliesToActions: readonly ['approve', 'approve-all'] }
  const explicitHumanStaging = Array.isArray(explicit?.tools) && explicit.tools.includes(row.name)
  return ok({
    reviewGated,
    mcpExposed: true,
    allowedTransports: ['stdio', 'http', 'window'],
    allowedRoles: ['guest', 'user', 'admin'],
    selfApprovalDenied: false,
    isReviewAction: false,
    explicitHumanStaging,
    allowSameHumanApproval: explicitHumanStaging ? explicit.allowSameHumanApproval === true : false,
    appliesToActions: ['approve', 'approve-all']
  })
}

function sameArray(a: unknown, b: readonly unknown[]): boolean {
  return Array.isArray(a) && JSON.stringify(a) === JSON.stringify(b)
}

export function validateEntryAgainstCanonical(entry: CatalogEntry, ctx: CorrelationContext): Outcome<{ readonly row: ToolCatalogRow; readonly meta: DerivedEntryMeta }> {
  if (!isPlainObject(entry) || typeof entry.tool !== 'string') {
    return refuse('ToolNotFound', ctx, { subject: 'invalid-tool-name', field: '/tool', detail: 'catalog entry malformed' })
  }
  const row = TOOL_BY_NAME.get(entry.tool)
  if (!row) return refuse('SchemaMismatch', ctx, { subject: 'invalid-tool-name', field: '/tool', detail: 'registered tool not in canonical catalog' })
  const meta = deriveEntryMeta(row, ctx)
  if (!meta.ok) return meta
  if (!moduleOwnsValid(entry.module) || !moduleOwnsTool(entry.module, entry.tool)) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/module', detail: 'module ownership mismatch' })
  }
  if (!internalNameMatches(entry.module, entry.tool, entry.internalName)) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/internalName', detail: 'internal name grammar mismatch' })
  }
  if (entry.group !== row.group || entry.mutates !== row.mutates || entry.uiAction !== row.uiAction || entry.minAiTier !== row.minAiTier) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/metadata', detail: 'registered entry metadata conflicts with canonical tool metadata' })
  }
  if (entry.reviewGated !== meta.value.reviewGated || entry.explicitHumanStaging !== meta.value.explicitHumanStaging || entry.mcpExposed !== meta.value.mcpExposed ||
      entry.selfApprovalDenied !== meta.value.selfApprovalDenied ||
      !sameArray(entry.allowedTransports, meta.value.allowedTransports) || !sameArray(entry.allowedRoles, meta.value.allowedRoles)) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/reviewMetadata', detail: 'registered entry review metadata conflicts with canonical reviewPolicy' })
  }
  if (typeof entry.handler !== 'function' || (entry.postCondition !== undefined && typeof entry.postCondition !== 'function')) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/handler', detail: 'registered entry handler missing' })
  }
  if (!isPlainObject(entry.argSchema)) {
    return refuse('SchemaMismatch', ctx, { subject: entry.tool, field: '/argSchema', detail: 'registered entry argSchema malformed' })
  }
  return ok({ row, meta: meta.value })
}

function validateFieldSpec(spec: unknown, tool: string, ctx: CorrelationContext, field: string, isRoot: boolean): Outcome<true> {
  if (!isPlainObject(spec)) return refuse('SchemaMismatch', ctx, { subject: tool, field, detail: 'argSchema field malformed' })
  for (const k of Object.keys(spec)) {
    if (!['type', 'required', 'min', 'max', 'pattern', 'enum', 'fields', 'items', 'minItems', 'maxItems', 'discriminator', 'variants'].includes(k)) {
      return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/${sanitizeFieldKey(k)}`, detail: 'argSchema field has unexpected key' })
    }
  }
  const type = spec.type
  if (type !== 'string' && type !== 'number' && type !== 'boolean' && type !== 'object' && type !== 'array' && type !== 'union') {
    return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/type`, detail: 'argSchema field type invalid' })
  }
  if (spec.required !== undefined && typeof spec.required !== 'boolean') return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/required`, detail: 'argSchema required flag invalid' })
  if (spec.min !== undefined && (typeof spec.min !== 'number' || !Number.isFinite(spec.min) || !Number.isInteger(spec.min))) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/min`, detail: 'argSchema bound invalid' })
  if (spec.max !== undefined && (typeof spec.max !== 'number' || !Number.isFinite(spec.max) || !Number.isInteger(spec.max))) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/max`, detail: 'argSchema bound invalid' })
  if (spec.min !== undefined && spec.max !== undefined && (spec.min as number) > (spec.max as number)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/min`, detail: 'argSchema bounds inverted' })
  if (spec.minItems !== undefined && (typeof spec.minItems !== 'number' || !Number.isInteger(spec.minItems) || spec.minItems < 0)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/minItems`, detail: 'argSchema bound invalid' })
  if (spec.maxItems !== undefined && (typeof spec.maxItems !== 'number' || !Number.isInteger(spec.maxItems) || spec.maxItems < 0)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/maxItems`, detail: 'argSchema bound invalid' })
  if (spec.minItems !== undefined && spec.maxItems !== undefined && (spec.minItems as number) > (spec.maxItems as number)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/minItems`, detail: 'argSchema bounds inverted' })
  if (spec.pattern !== undefined && (!(spec.pattern instanceof RegExp) || spec.pattern.global || spec.pattern.sticky)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/pattern`, detail: 'argSchema pattern invalid or stateful' })
  if (spec.enum !== undefined) {
    if (!Array.isArray(spec.enum) || spec.enum.length === 0 || spec.enum.some((e) => typeof e !== 'string' && typeof e !== 'number' && typeof e !== 'boolean')) {
      return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/enum`, detail: 'argSchema enum invalid' })
    }
    const seenEnum = new Set<string>()
    for (const e of spec.enum as unknown[]) {
      const key = typeof e + ':' + String(e)
      if (seenEnum.has(key)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/enum`, detail: 'argSchema enum contains duplicate values' })
      seenEnum.add(key)
    }
  }
  if (type === 'object') {
    if (!isPlainObject(spec.fields)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/fields`, detail: 'argSchema object fields missing' })
    for (const key of Object.keys(spec.fields)) {
      const keyOutcome = validateArgKey(key, tool, ctx, field, false)
      if (!keyOutcome.ok) return keyOutcome
      const child = validateFieldSpec((spec.fields as Record<string, unknown>)[key], tool, ctx, `${field}/fields/${key}`, false)
      if (!child.ok) return child
    }
  }
  if (type === 'array') {
    const child = validateFieldSpec(spec.items, tool, ctx, `${field}/items`, false)
    if (!child.ok) return child
  }
  if (type === 'union') {
    if (typeof spec.discriminator !== 'string' || spec.discriminator.length === 0 || spec.discriminator.length > 64 || !isPlainObject(spec.variants) || Object.keys(spec.variants).length === 0) {
      return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/variants`, detail: 'argSchema union invalid' })
    }
    const discCheck = validateArgKey(spec.discriminator, tool, ctx, field, false)
    if (!discCheck.ok) return discCheck
    for (const [discValue, variant] of Object.entries(spec.variants)) {
      if (sanitizeFieldKey(discValue) !== discValue) {
        return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/variants/<redacted-key>`, detail: 'argSchema union variant key invalid' })
      }
      if (!isPlainObject(variant)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/variants/${discValue}`, detail: 'argSchema union variant invalid' })
      if (!Object.prototype.hasOwnProperty.call(variant, spec.discriminator)) {
        return refuse('SchemaMismatch', ctx, { subject: tool, field: `${field}/variants/${discValue}`, detail: 'argSchema union variant missing discriminator' })
      }
      for (const key of Object.keys(variant)) {
        const ko = validateArgKey(key, tool, ctx, field, false)
        if (!ko.ok) return ko
        const child = validateFieldSpec((variant as Record<string, unknown>)[key], tool, ctx, `${field}/variants/${discValue}/${key}`, false)
        if (!child.ok) return child
      }
    }
  }
  return ok(true)
}

function validateArgKey(key: string, tool: string, ctx: CorrelationContext, parent: string, isRoot: boolean): Outcome<true> {
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(key)) {
    return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/<redacted-key>`, detail: 'argSchema key grammar invalid' })
  }
  const reviewFilterOrigin = key === 'origin' && tool === 'emerald.review.bulk' && parent === '/argSchema/filter'
  const reviewBulkFilter = key === 'filter' && tool === 'emerald.review.bulk' && isRoot
  if (RESERVED_ARG_KEYS.has(key) && !(key === 'kind' && (!isRoot || tool === 'emerald.symbol.find')) && !reviewFilterOrigin && !reviewBulkFilter) {
    return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/${key}`, detail: 'argSchema declares reserved authority/context/provenance key' })
  }
  if (REVIEW_ONLY_ARG_KEYS.has(key)) {
    if (key === 'bulkAction') {
      if (tool !== 'emerald.review.bulk' || !isRoot) {
        return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/${key}`, detail: 'argSchema bulkAction allowed only on emerald.review.bulk' })
      }
      return ok(true)
    }
    if (!isReviewActionTool(tool)) {
      return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/${key}`, detail: 'argSchema declares review-only arg key on non-review tool' })
    }
    if (!isRoot) return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/${key}`, detail: 'argSchema review-only arg key must be top-level' })
    if (key === 'filter' || key === 'reviewIdSnapshot' || key === 'expectedCount') {
      if (tool !== 'emerald.review.bulk') return refuse('SchemaMismatch', ctx, { subject: tool, field: `${parent}/${key}`, detail: 'argSchema declares bulk-only arg key on non-bulk review tool' })
    }
  }
  return ok(true)
}

export function validateArgSchema(schema: unknown, tool: string, ctx: CorrelationContext): Outcome<true> {
  if (!isPlainObject(schema)) return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema', detail: 'argSchema must be a plain object' })
  for (const key of Object.keys(schema)) {
    const keyOutcome = validateArgKey(key, tool, ctx, '/argSchema', true)
    if (!keyOutcome.ok) return keyOutcome
    const spec = schema[key]
    if (tool === 'emerald.review.bulk' && key === 'bulkAction') {
      if (!isPlainObject(spec) || spec.type !== 'string' || !Array.isArray(spec.enum)) {
        return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/bulkAction', detail: 'argSchema bulkAction must be closed enum' })
      }
      const expected = [...(REVIEW_POLICY.queuePane.bulkActions as readonly string[])].sort()
      const actual = [...new Set((spec.enum as unknown[]).filter((v): v is string => typeof v === 'string'))].sort()
      if (JSON.stringify(actual) !== JSON.stringify(expected) || (spec.enum as unknown[]).length !== expected.length) {
        return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/bulkAction', detail: 'argSchema bulkAction enum conflicts with canonical bulkActions' })
      }
    }
    const validated = validateFieldSpec(spec, tool, ctx, `/argSchema/${key}`, true)
    if (!validated.ok) return validated
  }
  if (isReviewActionTool(tool)) {
    const bulk = tool === 'emerald.review.bulk'
    const allowed = new Set(bulk ? ['bulkAction', 'filter', 'reviewIdSnapshot', 'expectedCount', 'comment'] : ['reviewId', 'comment'])
    for (const key of Object.keys(schema)) {
      if (!allowed.has(key)) return refuse('SchemaMismatch', ctx, { subject: tool, field: `/argSchema/${key}`, detail: 'review argSchema key not allowed for action' })
    }
    if (schema.reviewId !== undefined) {
      const s = schema.reviewId
      if (!isPlainObject(s) || s.type !== 'string') return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/reviewId', detail: 'reviewId schema must be a string' })
    }
    if (schema.comment !== undefined) {
      const s = schema.comment
      if (!isPlainObject(s) || s.type !== 'string') return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/comment', detail: 'comment schema must be a string' })
    }
    if (bulk) {
      if (schema.filter !== undefined && (!isPlainObject(schema.filter) || schema.filter.type !== 'object')) return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/filter', detail: 'filter schema must be an object' })
      if (schema.reviewIdSnapshot !== undefined) {
        const s = schema.reviewIdSnapshot
        if (!isPlainObject(s) || s.type !== 'array' || !isPlainObject(s.items) || s.items.type !== 'string') return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/reviewIdSnapshot', detail: 'reviewIdSnapshot schema must be a string array' })
      }
      if (schema.expectedCount !== undefined && (!isPlainObject(schema.expectedCount) || schema.expectedCount.type !== 'number')) return refuse('SchemaMismatch', ctx, { subject: tool, field: '/argSchema/expectedCount', detail: 'expectedCount schema must be a number' })
    }
  }
  return ok(true)
}

export function resolveUiAction(action: string): Outcome<{ action: string; tool: string }> {
  const ctx: CorrelationContext = { correlationId: 'corr-ui-action-0001' }
  if (typeof action !== 'string' || action.length === 0 || action.length > 128) {
    return refuse('InvalidArgument', ctx, { field: 'uiAction', detail: 'uiAction must be a bounded string' })
  }
  const layout = validateCanonicalLayout(ctx)
  if (!layout.ok) return refuse('SchemaMismatch', ctx, { subject: safeActionToken(action), field: 'uiAction', detail: 'canonical layout drift' })
  const tool = layout.value.actionToTool.get(action)
  if (!tool) return refuse('ToolNotFound', ctx, { subject: safeActionToken(action), field: 'uiAction', detail: 'unknown ui action' })
  const canonical = TOOL_BY_NAME.get(tool)
  if (!canonical || canonical.uiAction !== action) {
    return refuse('SchemaMismatch', ctx, { subject: tool, field: 'uiAction', detail: 'canonical tool uiAction mismatch' })
  }
  return ok({ action, tool })
}

export function metadataSummary(entry: CatalogEntry): CatalogEntrySummary {
  const summary: CatalogEntrySummary = {
    tool: entry.tool,
    internalName: entry.internalName,
    module: entry.module,
    group: entry.group,
    mutates: entry.mutates,
    uiAction: entry.uiAction,
    minAiTier: entry.minAiTier,
    reviewGated: entry.reviewGated,
    explicitHumanStaging: entry.explicitHumanStaging,
    mcpExposed: entry.mcpExposed,
    allowedTransports: entry.allowedTransports,
    allowedRoles: entry.allowedRoles,
    selfApprovalDenied: entry.selfApprovalDenied
  }
  return deepFreeze(summary)
}

export function listMcpTools(entries: readonly CatalogEntry[]): readonly CatalogEntry[] {
  const filtered = entries.filter((e) => isPlainObject(e) && e.mcpExposed === true && !isReviewActionTool(e.tool) && Array.isArray(e.allowedTransports) && (e.allowedTransports.includes('http') || e.allowedTransports.includes('stdio')))
  return deepFreeze(canonicalSort(filtered).map(metadataSummary)) as unknown as readonly CatalogEntry[]
}

export function listVisibleTools(principal: Principal, entries: readonly CatalogEntry[]): Outcome<readonly CatalogEntry[]> {
  const ctx: CorrelationContext = { correlationId: 'corr-list-visible-0001' }
  const validated = validatePrincipalValue(principal, ctx)
  if (!validated.ok) {
    return refuse(validated.refusal.name, ctx, { subject: 'principal', field: validated.refusal.field, detail: validated.refusal.detail })
  }
  const clean = validated.value
  const effectiveRole = clean.kind === 'agent' ? 'agent' : ['admin', 'user', 'guest'].find((r) => clean.roles.includes(r as FoundationRole))
  const granted = new Set(clean.grantedGroups)
  const canSeeReview = clean.kind === 'human' && clean.transport === 'window' && clean.roles.includes('admin') && typeof clean.sessionId === 'string' && clean.sessionId.length > 0 && granted.has('emerald-review')
  const visible: CatalogEntry[] = []
  for (const entry of entries) {
    if (!isPlainObject(entry) || typeof entry.tool !== 'string' || !groupValid(entry.group)) continue
    if (!granted.has(entry.group)) continue
    if (isReviewActionTool(entry.tool)) {
      if (canSeeReview) visible.push(entry)
      continue
    }
    if (effectiveRole === 'guest' && entry.mutates === true) continue
    visible.push(entry)
  }
  return ok(deepFreeze(canonicalSort(visible).map(metadataSummary)) as unknown as readonly CatalogEntry[])
}
