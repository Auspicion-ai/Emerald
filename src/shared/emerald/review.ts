import {
  APPLIES_TO_ORIGINS,
  COMMENT_POLICY,
  GATED_TOOLS,
  ID_PATTERNS,
  PENDING_STORE,
  REVIEW_POLICY,
  REVIEW_ACTIONS,
  isRefusalName,
  limitValue,
  type RefusalName
} from './canonical.js'
import { canonicalJsonString, parseJsonStrict } from './canonical-json.js'
import { redactDetail } from './log.js'
import {
  isPlainObject,
  validateIsoUtc,
  validateProjectPath
} from './validate.js'
import { ok, refuse, type ChangeOrigin, type CorrelationContext, type Outcome, type Refusal } from './result.js'
import { validateAgentFenceReviewBinding, type AgentFenceReviewBinding, type AgentFenceScopeSnapshot } from './agent-fence.js'
export type { AgentFenceReviewBinding, AgentFenceScopeSnapshot } from './agent-fence.js'

export type PendingReviewStatus = 'pending' | 'approved' | 'rejected' | 'revise-requested' | 'stale'
export type ReviewAction = 'approve' | 'revise' | 'reject'
export type ReviewBulkAction = 'approve-all' | 'reject-all' | 'revise-all'
export type ReviewFilterField = 'agent' | 'tool' | 'subdirectory' | 'origin' | 'targetDocument' | 'status' | 'timeRange' | 'metadataSearch'
export type ReviewMetadataField = 'reviewId' | 'origin' | 'agent' | 'tool' | 'documentId' | 'path' | 'status' | 'createdAt'
export type ReviewLifecycleEventName = 'emerald.review.staged' | 'emerald.review.approved' | 'emerald.review.rejected' | 'emerald.review.revise' | 'emerald.review.comment'
export type ReviewStageEventName = 'emerald.review.stageRequest' | 'emerald.review.stageReply'
export type ReviewEventName = ReviewLifecycleEventName | ReviewStageEventName

export const REVIEW_EVENT_NAMES: readonly ReviewEventName[] = REVIEW_POLICY.events as readonly ReviewEventName[]
export const REVIEW_LIFECYCLE_EVENT_NAMES: readonly ReviewLifecycleEventName[] = [
  'emerald.review.staged', 'emerald.review.approved', 'emerald.review.rejected', 'emerald.review.revise', 'emerald.review.comment'
]
export const REVIEW_STAGE_EVENT_NAMES: readonly ReviewStageEventName[] = [
  REVIEW_POLICY.reviewEventTypes.stageRequest as ReviewStageEventName,
  REVIEW_POLICY.reviewEventTypes.stageReply as ReviewStageEventName
]

export interface ReviewHighlightRange { startLine: number; endLine: number }
export interface ReviewHighlight { documentId: string; path?: string; ranges: ReviewHighlightRange[] }
export interface ReviewTarget {
  documentId: string
  path?: string
  baseRevision: number
  graphHash: string
  candidateGraphHash: string
  highlightRanges: ReviewHighlightRange[]
  priorState: 'existing' | 'absent'
}
export interface ReviewActingAgent { principalId: string; transport: string; tool: string; correlationId: string }
export interface PendingReview {
  reviewId: string
  projectId: string
  origin: ChangeOrigin
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  candidateChange: unknown | null
  createdAt: string
  expiresAt: string
  status: PendingReviewStatus
  fence?: AgentFenceReviewBinding
  fenceScope?: AgentFenceScopeSnapshot
}
export interface ReviewStageResult { status: 'review-required'; reviewId: string; highlights: ReviewHighlight[]; targets: ReviewTarget[] }
export interface ReviewStageRequest {
  projectId: string
  origin: ChangeOrigin
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  candidateChange: unknown
  createdAt: string
  expiresAt: string
  correlationId: string
  requestId?: string
  fence?: AgentFenceReviewBinding
  fenceScope?: AgentFenceScopeSnapshot
}
export interface ReviewStageSuccessReply {
  ok: true
  status: 'review-required'
  reviewId: string
  highlights: ReviewHighlight[]
  targets: ReviewTarget[]
  expiresAt: string
  correlationId: string
  requestId?: string
}
export interface ReviewStageRefusalReply {
  ok: false
  status: 'refused'
  refusal: Refusal
  correlationId: string
  requestId?: string
}
export type ReviewStageReply = ReviewStageSuccessReply | ReviewStageRefusalReply
export interface ReviewFilter {
  agent?: string
  tool?: string
  subdirectory?: string
  origin?: ChangeOrigin
  targetDocument?: string
  status?: 'pending' | 'stale'
  timeRange?: { from?: string; to?: string }
  metadataSearch?: string
}
export interface ReviewBulkSnapshot { filter: ReviewFilter; reviewIdSnapshot: string[]; expectedCount: number }
export interface ReviewComment {
  reviewId: string
  action: ReviewAction
  comment: string
  actingAgent: ReviewActingAgent
  target: ReviewTarget[]
  at: string
}
export interface ReviewAgentFeedback {
  reviewId: string
  action: ReviewAction
  comment?: string
  retryRequested: boolean
  target: ReviewTarget[]
  at: string
}
export interface TrustedCallerContext {
  transport: string
  roles: readonly string[]
  kind: 'human' | 'agent'
  origin: ChangeOrigin
  principal: string
  sessionId?: string
  correlationId: string
  requestId?: string
}
export interface ReviewToolAuthority {
  tools: readonly ['emerald.review.approve', 'emerald.review.revise', 'emerald.review.reject', 'emerald.review.bulk']
  group: 'emerald-review'
  allowedTransports: readonly ['window']
  allowedRoles: readonly ['admin']
  mcpExposed: false
  selfApprovalDenied: true
  refusal: 'NotAuthorized' | 'SessionRequired'
}
export interface ReviewPolicy {
  setting: 'reviewRequired'
  configuredBy: string
  appliesToOrigins: readonly ['llm', 'mcp']
  gatedTools: readonly string[]
  actions: readonly ReviewAction[]
  silentWithoutComment: readonly ReviewAction[]
  alwaysNotifyAgent: readonly ReviewAction[]
  commentLoggedAsEvent: true
  commentReturnedToAgent: true
  noAuthorityMutationBeforeApprove: true
  queuePane: {
    id: 'pane-emerald-review'
    lists: string
    filters: readonly ReviewFilterField[]
    filterNodes: Readonly<Record<ReviewFilterField | 'chips', string>>
    bulkActions: readonly ReviewBulkAction[]
    bulkComment: string
    bulkApproveAtomicity: string
    emptyState: string
    filterSemantics: { combine: 'AND'; chips: true; matchCount: true; searchScope: string }
    bulkScope: {
      appliesTo: string
      requestCarries: readonly ['filter', 'reviewIdSnapshot', 'expectedCount']
      hiddenItemsIncluded: false
      changedSetRefusal: 'ConflictError'
      zeroMatches: string
      snapshotRevalidation: string
      approvalAtomicity: string
      staleFilterRule: string
      orderingKey: 'projectId asc, reviewId asc'
    }
  }
  reviewActions: ReviewToolAuthority
  commentPolicy: {
    maxCharsKey: 'MAX_REVIEW_COMMENT_CHARS'
    logEvent: 'emerald.review.comment'
    loggedRedacted: true
    agentFeedbackIntactWithinBound: true
    metadataSearchAllowList: readonly ReviewMetadataField[]
  }
  pendingStore: {
    owner: 'editor-ui'
    kind: string
    limits: readonly ['MAX_PENDING_REVIEWS', 'MAX_PENDING_REVIEW_AGE_MS', 'MAX_REVIEW_COMMENT_CHARS']
    reviewIdPattern: string
    expiryRequired: true
    queueFullRefusal: 'OversizeInput'
    expiryLifecycle: {
      transition: 'pending -> stale'
      candidateCleared: true
      tombstoneRetainedUntil: 'pruning/withdraw'
      pendingFilterExcludesStale: true
      lateActionRefusal: 'ConflictError'
    }
  }
  changeOrigin: { type: ChangeOrigin; source: string; neverFromArgs: true }
  noPriorState: { supported: true; stagingCreatesAuthority: false; approveUsesAtomicImport: string }
  stagedRefactor: { holdsCandidateGraphsInPendingReview: true; previewConsumedAtStage: true; approvalRevalidatesBaseRevisionAndHashes: true; expiryBoundToReview: true }
  stagingTransport: 'event-bus (correlated request/reply)'
  approvalCommitter: string
  reviewEventTypes: { stageRequest: 'emerald.review.stageRequest'; stageReply: 'emerald.review.stageReply' }
  events: readonly ReviewEventName[]
  designStatus: string
  enabled?: boolean
}

const REVIEW_ID_RE = new RegExp(ID_PATTERNS.review)
const PROJECT_ID_RE = new RegExp(ID_PATTERNS.project)
const CORRELATION_RE = new RegExp(ID_PATTERNS.correlation)
const REQUEST_ID_RE = new RegExp(ID_PATTERNS.request)
const MODULE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

const ACTIONS = new Set<ReviewAction>(REVIEW_POLICY.actions as readonly ReviewAction[])
const BULK_ACTIONS = new Set<ReviewBulkAction>(REVIEW_POLICY.queuePane.bulkActions as readonly ReviewBulkAction[])
const STATUSES = new Set<PendingReviewStatus>(['pending', 'approved', 'rejected', 'revise-requested', 'stale'])
const FILTER_KEYS = new Set<string>(REVIEW_POLICY.queuePane.filters as readonly string[])
export const REVIEW_METADATA_SEARCH_ALLOW_LIST: readonly string[] = COMMENT_POLICY.metadataSearchAllowList
const METADATA_SEARCH_ALLOW = new Set<string>(REVIEW_METADATA_SEARCH_ALLOW_LIST)

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) return true
  }
  return false
}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function missingRequired(
  obj: Record<string, unknown>,
  keys: readonly string[],
  ctx: CorrelationContext,
  prefix: string
): Outcome<true> {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
      return refuse('MissingField', ctx, { field: `${prefix}/${key}`, detail: 'required field missing' })
    }
  }
  return ok(true)
}

function unknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  ctx: CorrelationContext,
  prefix: string
): Outcome<true> {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return refuse('UnknownField', ctx, { field: `${prefix}/${key}`, detail: 'unrecognized key' })
    }
  }
  return ok(true)
}

function boundedString(
  value: unknown,
  ctx: CorrelationContext,
  field: string,
  max = 128,
  allowEmpty = false
): Outcome<string> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field, detail: 'expected string' })
  if (hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field, detail: 'string contains lone surrogate' })
  const len = codePointLength(value)
  if (!allowEmpty && len === 0) return refuse('ValueOutOfRange', ctx, { field, detail: 'string too short' })
  if (len > max) return refuse('OversizeInput', ctx, { field, detail: 'string exceeds bound' })
  return ok(value)
}

function validateTimestamp(value: unknown, field: string, ctx: CorrelationContext): Outcome<string> {
  return validateIsoUtc(value, ctx, field)
}

export function validateReviewEventName(value: unknown, ctx: CorrelationContext): Outcome<ReviewEventName> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: 'event', detail: 'event name must be a string' })
  if (!(REVIEW_EVENT_NAMES as readonly string[]).includes(value)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.events', field: 'event', detail: 'unknown review event name' })
  }
  return ok(value as ReviewEventName)
}

export function validateReviewStageEventName(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageEventName> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: 'event', detail: 'stage event name must be a string' })
  if (!(REVIEW_STAGE_EVENT_NAMES as readonly string[]).includes(value)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.reviewEventTypes', field: 'event', detail: 'unknown stage event name' })
  }
  return ok(value as ReviewStageEventName)
}

export function validateReviewAction(value: unknown, ctx: CorrelationContext): Outcome<ReviewAction> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: 'action' })
  if (!ACTIONS.has(value as ReviewAction)) return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.actions', field: 'action' })
  return ok(value as ReviewAction)
}

export function validateReviewBulkAction(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkAction> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: 'bulkAction' })
  if (!BULK_ACTIONS.has(value as ReviewBulkAction)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.queuePane.bulkActions', field: 'bulkAction' })
  }
  return ok(value as ReviewBulkAction)
}

export function validateReviewPolicy(value: unknown, ctx: CorrelationContext): Outcome<ReviewPolicy> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/policy', detail: 'expected review policy object' })
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    return refuse('InvalidArgument', ctx, { field: '/policy/enabled' })
  }
  const copy: Record<string, unknown> = { ...value }
  delete copy.enabled
  try {
    const raw = canonicalJsonString(copy)
    const want = canonicalJsonString(REVIEW_POLICY)
    if (raw !== want) {
      return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy', field: '/policy', detail: 'review policy drifts from canonical' })
    }
  } catch {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy', field: '/policy', detail: 'review policy is not canonical JSON' })
  }
  return ok({ ...(copy as unknown as ReviewPolicy), ...(value.enabled !== undefined ? { enabled: value.enabled } : {}) })
}

function validateEventsMatchCanonical(value: unknown, ctx: CorrelationContext): Outcome<true> {
  if (!Array.isArray(value) || JSON.stringify(value) !== JSON.stringify(REVIEW_POLICY.events)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.events', field: '/policy/events' })
  }
  return ok(true)
}

export function validateChangeOrigin(value: unknown, ctx: CorrelationContext): Outcome<ChangeOrigin> {
  if (value === undefined) return refuse('MissingField', ctx, { field: 'origin', detail: 'origin is required' })
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: 'origin', detail: 'origin must be a string' })
  if (value !== 'llm' && value !== 'mcp' && value !== 'human') {
    return refuse('ValueOutOfRange', ctx, { field: 'origin', detail: 'unknown origin' })
  }
  return ok(value)
}

export function shouldStageForReview(
  policy: ReviewPolicy,
  origin: ChangeOrigin,
  tool: string
): Outcome<boolean> {
  const ctx: CorrelationContext = { correlationId: 'review-policy' }
  if (!isPlainObject(policy)) return refuse('InvalidArgument', ctx, { field: '/policy', detail: 'expected policy object' })
  if (typeof origin !== 'string' || !['llm', 'mcp', 'human'].includes(origin)) {
    return refuse('ValueOutOfRange', ctx, { field: 'origin' })
  }
  if (typeof tool !== 'string' || tool.length === 0 || tool.length > 128) {
    return refuse('InvalidArgument', ctx, { field: 'tool' })
  }
  if (policy.setting !== 'reviewRequired') {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.setting', field: '/policy/setting' })
  }
  if (!Array.isArray(policy.appliesToOrigins) || !Array.isArray(policy.gatedTools)) {
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy', field: '/policy' })
  }
  if (policy.enabled === false) return ok(false)
  if (!policy.appliesToOrigins.includes(origin as 'llm' | 'mcp')) return ok(false)
  if (!policy.gatedTools.includes(tool)) return ok(false)
  if (!GATED_TOOLS.includes(tool) || !APPLIES_TO_ORIGINS.includes(origin)) return ok(false)
  return ok(true)
}

function validateHighlightRange(value: unknown, ctx: CorrelationContext, field: string): Outcome<ReviewHighlightRange> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field, detail: 'expected range object' })
  const allowed = new Set(['startLine', 'endLine'])
  const u = unknownKeys(value, allowed, ctx, field)
  if (!u.ok) return u
  const miss = missingRequired(value, ['startLine', 'endLine'], ctx, field)
  if (!miss.ok) return miss
  const start = value.startLine
  const end = value.endLine
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end)) {
    return refuse('InvalidArgument', ctx, { field, detail: 'line bounds must be integers' })
  }
  if (start < 1 || end < start) {
    return refuse('InvalidArgument', ctx, { field, detail: 'invalid line range' })
  }
  return ok({ startLine: start, endLine: end })
}

export function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string> {
  if (value === undefined) return refuse('MissingField', ctx, { field: 'reviewId', detail: 'reviewId is required' })
  if (typeof value !== 'string') {
    return refuse('InvalidArgument', ctx, { field: 'reviewId', detail: 'reviewId must be a string' })
  }
  if (hasLoneSurrogate(value) || !REVIEW_ID_RE.test(value)) {
    return refuse('InvalidArgument', ctx, { field: 'reviewId', detail: 'invalid reviewId format' })
  }
  return ok(value)
}

export function validateReviewTarget(value: unknown, ctx: CorrelationContext, prefix = '/target'): Outcome<ReviewTarget> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: prefix, detail: 'expected target object' })
  const allowed = new Set([
    'documentId', 'path', 'baseRevision', 'graphHash', 'candidateGraphHash', 'highlightRanges', 'priorState'
  ])
  const u = unknownKeys(value, allowed, ctx, prefix)
  if (!u.ok) return u
  const miss = missingRequired(value, ['documentId', 'baseRevision', 'graphHash', 'candidateGraphHash', 'highlightRanges', 'priorState'], ctx, prefix)
  if (!miss.ok) return miss
  const documentId = value.documentId
  if (typeof documentId !== 'string' || hasLoneSurrogate(documentId) || documentId.length === 0 || documentId.length > 128) {
    return refuse('InvalidArgument', ctx, { field: `${prefix}/documentId`, detail: 'invalid documentId' })
  }
  const out: ReviewTarget = {
    documentId,
    baseRevision: 0,
    graphHash: '',
    candidateGraphHash: '',
    highlightRanges: [],
    priorState: 'existing'
  }
  if (Object.prototype.hasOwnProperty.call(value, 'path') && value.path !== undefined) {
    const p = validateProjectPath(value.path, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: `${prefix}/path`, detail: p.refusal.detail ?? 'invalid path' })
    ;(out as { path?: string }).path = p.value
  }
  const baseRevision = value.baseRevision
  if (typeof baseRevision !== 'number' || !Number.isInteger(baseRevision) || baseRevision < 0) {
    return refuse('InvalidArgument', ctx, { field: `${prefix}/baseRevision`, detail: 'invalid baseRevision' })
  }
  out.baseRevision = baseRevision
  for (const key of ['graphHash', 'candidateGraphHash'] as const) {
    const v = value[key]
    if (typeof v !== 'string' || v.length === 0 || v.length > 128 || hasLoneSurrogate(v)) {
      return refuse('InvalidArgument', ctx, { field: `${prefix}/${key}`, detail: 'invalid hash' })
    }
    out[key] = v
  }
  const ranges = value.highlightRanges
  if (!Array.isArray(ranges)) {
    return refuse('InvalidArgument', ctx, { field: `${prefix}/highlightRanges`, detail: 'highlightRanges must be an array' })
  }
  if (ranges.length > limitValue('MAX_SOURCE_FILE_LINES')) {
    return refuse('OversizeInput', ctx, { field: `${prefix}/highlightRanges`, detail: 'highlightRanges exceeds bound' })
  }
  const parsedRanges: ReviewHighlightRange[] = []
  for (let i = 0; i < ranges.length; i += 1) {
    const r = validateHighlightRange(ranges[i], ctx, `${prefix}/highlightRanges/${i}`)
    if (!r.ok) return r
    parsedRanges.push(r.value)
  }
  out.highlightRanges = parsedRanges
  const priorState = value.priorState
  if (priorState !== 'existing' && priorState !== 'absent') {
    return refuse('ValueOutOfRange', ctx, { field: `${prefix}/priorState`, detail: 'invalid priorState' })
  }
  out.priorState = priorState
  return ok(out)
}

export function buildReviewHighlights(
  targets: readonly ReviewTarget[],
  ctx: CorrelationContext = { correlationId: 'review-highlights' }
): Outcome<ReviewHighlight[]> {
  try {
    if (!Array.isArray(targets) || targets.length === 0) {
      return refuse('InvalidArgument', ctx, { field: '/targets', detail: 'expected non-empty targets array' })
    }
    if (targets.length > limitValue('MAX_PROJECT_FILES')) {
      return refuse('OversizeInput', ctx, { field: '/targets', detail: 'targets exceeds bound' })
    }
    const out: ReviewHighlight[] = []
    for (let i = 0; i < targets.length; i += 1) {
      const t = validateReviewTarget(targets[i], ctx, `/targets/${i}`)
      if (!t.ok) return t
      const highlight: ReviewHighlight = {
        documentId: t.value.documentId,
        ranges: t.value.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine }))
      }
      if (t.value.path !== undefined) (highlight as { path?: string }).path = t.value.path
      out.push(highlight)
    }
    return ok(out)
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/targets', detail: 'invalid targets' })
  }
}

function validateTargetList(value: unknown, ctx: CorrelationContext, prefix: string): Outcome<ReviewTarget[]> {
  if (!Array.isArray(value)) {
    return refuse('InvalidArgument', ctx, { field: prefix, detail: 'targets must be an array' })
  }
  if (value.length === 0) return refuse('InvalidArgument', ctx, { field: prefix, detail: 'targets must be non-empty' })
  if (value.length > limitValue('MAX_PROJECT_FILES')) {
    return refuse('OversizeInput', ctx, { field: prefix, detail: 'targets exceeds MAX_PROJECT_FILES' })
  }
  const out: ReviewTarget[] = []
  for (let i = 0; i < value.length; i += 1) {
    const t = validateReviewTarget(value[i], ctx, `${prefix}/${i}`)
    if (!t.ok) return t
    out.push(t.value)
  }
  return ok(out)
}

function validateHighlightList(value: unknown, ctx: CorrelationContext, prefix: string): Outcome<ReviewHighlight[]> {
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field: prefix, detail: 'expected highlights array' })
  if (value.length === 0) return refuse('InvalidArgument', ctx, { field: prefix, detail: 'highlights must be non-empty' })
  if (value.length > limitValue('MAX_PROJECT_FILES')) {
    return refuse('OversizeInput', ctx, { field: prefix, detail: 'highlights exceeds bound' })
  }
  const out: ReviewHighlight[] = []
  for (let i = 0; i < value.length; i += 1) {
    const h = value[i]
    if (!isPlainObject(h)) return refuse('InvalidArgument', ctx, { field: `${prefix}/${i}`, detail: 'expected highlight object' })
    const allowed = new Set(['documentId', 'path', 'ranges'])
    const u = unknownKeys(h, allowed, ctx, `${prefix}/${i}`)
    if (!u.ok) return u
    const miss = missingRequired(h, ['documentId', 'ranges'], ctx, `${prefix}/${i}`)
    if (!miss.ok) return miss
    if (typeof h.documentId !== 'string' || h.documentId.length === 0 || h.documentId.length > 128 || hasLoneSurrogate(h.documentId)) {
      return refuse('InvalidArgument', ctx, { field: `${prefix}/${i}/documentId` })
    }
    const item: ReviewHighlight = { documentId: h.documentId, ranges: [] }
    if (h.path !== undefined) {
      const p = validateProjectPath(h.path, ctx)
      if (!p.ok) return refuse(p.refusal.name, ctx, { field: `${prefix}/${i}/path`, detail: p.refusal.detail ?? 'invalid path' })
      ;(item as { path?: string }).path = p.value
    }
    if (!Array.isArray(h.ranges)) return refuse('InvalidArgument', ctx, { field: `${prefix}/${i}/ranges`, detail: 'ranges must be an array' })
    if (h.ranges.length > limitValue('MAX_SOURCE_FILE_LINES')) return refuse('OversizeInput', ctx, { field: `${prefix}/${i}/ranges`, detail: 'ranges exceeds bound' })
    for (let j = 0; j < h.ranges.length; j += 1) {
      const r = validateHighlightRange(h.ranges[j], ctx, `${prefix}/${i}/ranges/${j}`)
      if (!r.ok) return r
      item.ranges.push(r.value)
    }
    out.push(item)
  }
  return ok(out)
}

export function validateReviewStageResult(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageResult> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected result object' })
  const allowed = new Set(['status', 'reviewId', 'highlights', 'targets'])
  const u = unknownKeys(value, allowed, ctx, '')
  if (!u.ok) return u
  const miss = missingRequired(value, ['status', 'reviewId', 'highlights', 'targets'], ctx, '')
  if (!miss.ok) return miss
  if (value.status !== 'review-required') {
    return refuse('ValueOutOfRange', ctx, { field: '/status', detail: 'expected review-required' })
  }
  const reviewId = validateReviewId(value.reviewId, ctx)
  if (!reviewId.ok) return reviewId
  const highlights = validateHighlightList(value.highlights, ctx, '/highlights')
  if (!highlights.ok) return highlights
  const targets = validateTargetList(value.targets, ctx, '/targets')
  if (!targets.ok) return targets
  return ok({ status: 'review-required', reviewId: reviewId.value, highlights: highlights.value, targets: targets.value })
}

function validateActingAgent(value: unknown, ctx: CorrelationContext, prefix: string): Outcome<ReviewActingAgent> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: prefix })
  const allowed = new Set(['principalId', 'transport', 'tool', 'correlationId'])
  const u = unknownKeys(value, allowed, ctx, prefix)
  if (!u.ok) return u
  const miss = missingRequired(value, ['principalId', 'transport', 'tool', 'correlationId'], ctx, prefix)
  if (!miss.ok) return miss
  const principal = boundedString(value.principalId, ctx, `${prefix}/principalId`, 128)
  if (!principal.ok) return principal
  const transport = boundedString(value.transport, ctx, `${prefix}/transport`, 32)
  if (!transport.ok) return transport
  if (!['stdio', 'http', 'window', 'mcp', 'ui'].includes(transport.value)) {
    return refuse('ValueOutOfRange', ctx, { field: `${prefix}/transport` })
  }
  const tool = boundedString(value.tool, ctx, `${prefix}/tool`, 128)
  if (!tool.ok) return tool
  if (typeof value.correlationId !== 'string' || !CORRELATION_RE.test(value.correlationId)) {
    return refuse('InvalidArgument', ctx, { field: `${prefix}/correlationId`, detail: 'invalid correlationId' })
  }
  return ok({ principalId: principal.value, transport: transport.value, tool: tool.value, correlationId: value.correlationId })
}

function checkExpiryWindow(createdAt: string, expiresAt: string, ctx: CorrelationContext, prefix: string): Outcome<true> {
  const c = Date.parse(createdAt)
  const e = Date.parse(expiresAt)
  if (!(e > c)) return refuse('ValueOutOfRange', ctx, { field: `${prefix}/expiresAt`, detail: 'expiry must be after creation' })
  if (e - c > limitValue('MAX_PENDING_REVIEW_AGE_MS')) {
    return refuse('ValueOutOfRange', ctx, { field: `${prefix}/expiresAt`, detail: 'expiry beyond MAX_PENDING_REVIEW_AGE_MS' })
  }
  return ok(true)
}

function checkCandidateBounds(
  value: unknown,
  ctx: CorrelationContext,
  field: string,
  opts: { allowNull?: boolean } = {}
): Outcome<unknown> {
  if (value === null) {
    if (opts.allowNull) return ok(null)
    return refuse('InvalidArgument', ctx, { field, detail: 'candidateChange may not be null except stale tombstone' })
  }
  try {
    const text = canonicalJsonString(value)
    if (Buffer.byteLength(text, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', ctx, { field, detail: 'candidate payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    parseJsonStrict(text, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: field })
    return ok(value)
  } catch {
    return refuse('InvalidArgument', ctx, { field, detail: 'candidate payload is not canonical JSON within depth bound' })
  }
}

export function validatePendingReview(value: unknown, ctx: CorrelationContext): Outcome<PendingReview> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/pendingReview', detail: 'expected PendingReview object' })
  const keys = ['reviewId', 'projectId', 'origin', 'actingAgent', 'target', 'candidateChange', 'createdAt', 'expiresAt', 'status', 'fence', 'fenceScope']
  const required = ['reviewId', 'projectId', 'origin', 'actingAgent', 'target', 'candidateChange', 'createdAt', 'expiresAt', 'status']
  const u = unknownKeys(value, new Set(keys), ctx, '/pendingReview')
  if (!u.ok) return u
  const miss = missingRequired(value, required, ctx, '/pendingReview')
  if (!miss.ok) return miss
  const reviewId = validateReviewId(value.reviewId, ctx)
  if (!reviewId.ok) return reviewId
  if (typeof value.projectId !== 'string' || !PROJECT_ID_RE.test(value.projectId)) {
    return refuse('InvalidArgument', ctx, { field: '/pendingReview/projectId' })
  }
  const origin = validateChangeOrigin(value.origin, ctx)
  if (!origin.ok) return refuse(origin.refusal.name, ctx, { field: '/pendingReview/origin' })
  const actingAgent = validateActingAgent(value.actingAgent, ctx, '/pendingReview/actingAgent')
  if (!actingAgent.ok) return actingAgent
  const target = validateTargetList(value.target, ctx, '/pendingReview/target')
  if (!target.ok) return target
  const status = value.status
  if (typeof status !== 'string' || !STATUSES.has(status as PendingReviewStatus)) {
    return refuse('ValueOutOfRange', ctx, { field: '/pendingReview/status' })
  }
  const candidate = checkCandidateBounds(value.candidateChange, ctx, '/pendingReview/candidateChange', {
    allowNull: status === 'stale' || status === 'rejected' || status === 'revise-requested' || status === 'approved'
  })
  if (!candidate.ok) return candidate
  if (status === 'stale' && value.candidateChange !== null) {
    return refuse('InvalidArgument', ctx, { field: '/pendingReview/candidateChange', detail: 'stale tombstone requires candidateChange null' })
  }
  if (status === 'pending' && value.candidateChange === null) {
    return refuse('InvalidArgument', ctx, { field: '/pendingReview/candidateChange', detail: 'pending review requires candidateChange' })
  }
  const createdAt = validateTimestamp(value.createdAt, '/pendingReview/createdAt', ctx)
  if (!createdAt.ok) return createdAt
  const expiresAt = validateTimestamp(value.expiresAt, '/pendingReview/expiresAt', ctx)
  if (!expiresAt.ok) return expiresAt
  const expiry = checkExpiryWindow(createdAt.value, expiresAt.value, ctx, '/pendingReview')
  if (!expiry.ok) return expiry
  let fence: AgentFenceReviewBinding | undefined
  if (value.fence !== undefined) {
    const f = validateAgentFenceReviewBinding(value.fence, ctx)
    if (!f.ok) return refuse(f.refusal.name, ctx, { field: f.refusal.field ?? '/pendingReview/fence', detail: f.refusal.detail })
    fence = f.value
  }
  let fenceScope: AgentFenceScopeSnapshot | undefined
  if (value.fenceScope !== undefined) {
    if (!isPlainObject(value.fenceScope) || !Array.isArray(value.fenceScope.files) || !Array.isArray(value.fenceScope.derived)) return refuse('InvalidArgument', ctx, { field: '/pendingReview/fenceScope' })
    fenceScope = value.fenceScope as unknown as AgentFenceScopeSnapshot
  }
  if (fence?.active && fenceScope === undefined) return refuse('MissingField', ctx, { field: '/pendingReview/fenceScope' })
  if (fence && !fence.active && fenceScope !== undefined) return refuse('InvalidArgument', ctx, { field: '/pendingReview/fenceScope', detail: 'inactive fence must omit fenceScope' })
  return ok({
    ...(fence !== undefined ? { fence } : {}),
    ...(fenceScope !== undefined ? { fenceScope } : {}),
    reviewId: reviewId.value,
    projectId: value.projectId,
    origin: origin.value,
    actingAgent: actingAgent.value,
    target: target.value,
    candidateChange: candidate.value,
    createdAt: createdAt.value,
    expiresAt: expiresAt.value,
    status: status as PendingReviewStatus
  })
}

export function expirePendingReview(review: PendingReview, ctx: CorrelationContext = { correlationId: 'review-expire' }): Outcome<PendingReview> {
  const validated = validatePendingReview(review, ctx)
  if (!validated.ok) return validated
  if (validated.value.status !== 'pending') {
    return refuse('ConflictError', ctx, { subject: validated.value.reviewId, field: 'status', detail: 'late action on non-pending review' })
  }
  return ok({
    ...validated.value,
    status: 'stale',
    candidateChange: null
  })
}

export function assertPendingReviewCapacity(currentCount: unknown, ctx: CorrelationContext): Outcome<true> {
  if (typeof currentCount !== 'number' || !Number.isInteger(currentCount) || currentCount < 0) {
    return refuse('InvalidArgument', ctx, { field: 'count' })
  }
  if (currentCount >= limitValue('MAX_PENDING_REVIEWS')) {
    return refuse('OversizeInput', ctx, { field: 'pendingReviews', detail: 'queue full at MAX_PENDING_REVIEWS' })
  }
  return ok(true)
}

export function validateReviewStageRequest(value: unknown, ctx: CorrelationContext): Outcome<ReviewStageRequest> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected stage request' })
  const allowed = new Set([
    'projectId', 'origin', 'actingAgent', 'target', 'candidateChange', 'createdAt', 'expiresAt', 'correlationId', 'requestId', 'fence', 'fenceScope'
  ])
  const u = unknownKeys(value, allowed, ctx, '')
  if (!u.ok) return u
  const miss = missingRequired(value, ['projectId', 'origin', 'actingAgent', 'target', 'candidateChange', 'createdAt', 'expiresAt', 'correlationId'], ctx, '')
  if (!miss.ok) return miss
  if (typeof value.projectId !== 'string' || !PROJECT_ID_RE.test(value.projectId)) {
    return refuse('InvalidArgument', ctx, { field: '/projectId', detail: 'invalid projectId' })
  }
  const origin = validateChangeOrigin(value.origin, ctx)
  if (!origin.ok) return origin
  const actingAgent = validateActingAgent(value.actingAgent, ctx, '/actingAgent')
  if (!actingAgent.ok) return actingAgent
  const target = validateTargetList(value.target, ctx, '/target')
  if (!target.ok) return target
  const candidate = checkCandidateBounds(value.candidateChange, ctx, '/candidateChange')
  if (!candidate.ok) return candidate
  const createdAt = validateTimestamp(value.createdAt, '/createdAt', ctx)
  if (!createdAt.ok) return createdAt
  const expiresAt = validateTimestamp(value.expiresAt, '/expiresAt', ctx)
  if (!expiresAt.ok) return expiresAt
  const expiry = checkExpiryWindow(createdAt.value, expiresAt.value, ctx, '')
  if (!expiry.ok) return expiry
  if (typeof value.correlationId !== 'string' || !CORRELATION_RE.test(value.correlationId)) {
    return refuse('InvalidArgument', ctx, { field: '/correlationId', detail: 'invalid correlationId' })
  }
  if (value.requestId !== undefined) {
    if (typeof value.requestId !== 'string' || !REQUEST_ID_RE.test(value.requestId)) {
      return refuse('InvalidArgument', ctx, { field: '/requestId', detail: 'invalid requestId' })
    }
  }
  let fence: AgentFenceReviewBinding | undefined
  if (value.fence !== undefined) {
    const f = validateAgentFenceReviewBinding(value.fence, ctx)
    if (!f.ok) return refuse(f.refusal.name, ctx, { field: f.refusal.field ?? '/fence', detail: f.refusal.detail })
    fence = f.value
  }
  let fenceScope: AgentFenceScopeSnapshot | undefined
  if (value.fenceScope !== undefined) {
    if (!isPlainObject(value.fenceScope) || !Array.isArray(value.fenceScope.files) || !Array.isArray(value.fenceScope.derived)) return refuse('InvalidArgument', ctx, { field: '/fenceScope' })
    fenceScope = value.fenceScope as unknown as AgentFenceScopeSnapshot
  }
  if (fence?.active && fenceScope === undefined) return refuse('MissingField', ctx, { field: '/fenceScope' })
  if (fence && !fence.active && fenceScope !== undefined) return refuse('InvalidArgument', ctx, { field: '/fenceScope', detail: 'inactive fence must omit fenceScope' })
  const out: ReviewStageRequest = {
    ...(fence !== undefined ? { fence } : {}),
    ...(fenceScope !== undefined ? { fenceScope } : {}),
    projectId: value.projectId,
    origin: origin.value,
    actingAgent: actingAgent.value,
    target: target.value,
    candidateChange: candidate.value,
    createdAt: createdAt.value,
    expiresAt: expiresAt.value,
    correlationId: value.correlationId
  }
  if (typeof value.requestId === 'string') out.requestId = value.requestId
  return ok(out)
}

export function validateReviewStageReply(
  value: unknown,
  ctx: CorrelationContext,
  expected?: { correlationId: string; requestId?: string; nowMs?: number }
): Outcome<ReviewStageReply> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected stage reply' })
  if (!Object.prototype.hasOwnProperty.call(value, 'ok')) return refuse('MissingField', ctx, { field: '/ok' })
  if (typeof value.ok !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/ok', detail: 'expected boolean' })
  const missCorr = missingRequired(value, ['correlationId'], ctx, '')
  if (!missCorr.ok) return missCorr
  if (typeof value.correlationId !== 'string' || !CORRELATION_RE.test(value.correlationId)) {
    return refuse('InvalidArgument', ctx, { field: '/correlationId', detail: 'invalid correlationId' })
  }
  if (expected && value.correlationId !== expected.correlationId) {
    return refuse('InvalidArgument', ctx, { field: '/correlationId', detail: 'correlation mismatch' })
  }
  if (value.requestId !== undefined && (typeof value.requestId !== 'string' || !REQUEST_ID_RE.test(value.requestId))) {
    return refuse('InvalidArgument', ctx, { field: '/requestId' })
  }
  if (expected?.requestId !== undefined && value.requestId !== expected.requestId) {
    return refuse('InvalidArgument', ctx, { field: '/requestId', detail: 'requestId mismatch' })
  }
  if (value.ok) {
    const allowed = new Set(['ok', 'status', 'reviewId', 'highlights', 'targets', 'expiresAt', 'correlationId', 'requestId'])
    const u = unknownKeys(value, allowed, ctx, '')
    if (!u.ok) return u
    const miss = missingRequired(value, ['status', 'reviewId', 'highlights', 'targets', 'expiresAt'], ctx, '')
    if (!miss.ok) return miss
    if (value.status !== 'review-required') return refuse('ValueOutOfRange', ctx, { field: '/status' })
    const reviewId = validateReviewId(value.reviewId, ctx)
    if (!reviewId.ok) return reviewId
    const highlights = validateHighlightList(value.highlights, ctx, '/highlights')
    if (!highlights.ok) return highlights
    const targets = validateTargetList(value.targets, ctx, '/targets')
    if (!targets.ok) return targets
    const expiresAt = validateTimestamp(value.expiresAt, '/expiresAt', ctx)
    if (!expiresAt.ok) return expiresAt
    const nowMs = expected?.nowMs ?? Date.now()
    const e = Date.parse(expiresAt.value)
    if (e <= nowMs) return refuse('ValueOutOfRange', ctx, { field: '/expiresAt', detail: 'reply expiry already passed' })
    if (e - nowMs > limitValue('MAX_PENDING_REVIEW_AGE_MS')) {
      return refuse('ValueOutOfRange', ctx, { field: '/expiresAt', detail: 'reply expiry exceeds MAX_PENDING_REVIEW_AGE_MS' })
    }
    const reply: ReviewStageSuccessReply = {
      ok: true,
      status: 'review-required',
      reviewId: reviewId.value,
      highlights: highlights.value,
      targets: targets.value,
      expiresAt: expiresAt.value,
      correlationId: value.correlationId
    }
    if (typeof value.requestId === 'string') reply.requestId = value.requestId
    return ok(reply)
  }
  const allowed = new Set(['ok', 'status', 'refusal', 'correlationId', 'requestId'])
  const u = unknownKeys(value, allowed, ctx, '')
  if (!u.ok) return u
  const miss = missingRequired(value, ['status', 'refusal'], ctx, '')
  if (!miss.ok) return miss
  if (value.status !== 'refused') return refuse('ValueOutOfRange', ctx, { field: '/status' })
  const refusal = value.refusal
  if (!isPlainObject(refusal)) return refuse('InvalidArgument', ctx, { field: '/refusal' })
  const rAllowed = new Set(['name', 'subject', 'field', 'detail', 'correlationId'])
  const ru = unknownKeys(refusal, rAllowed, ctx, '/refusal')
  if (!ru.ok) return ru
  if (!Object.prototype.hasOwnProperty.call(refusal, 'name')) return refuse('MissingField', ctx, { field: '/refusal/name' })
  if (!isRefusalName(refusal.name)) {
    return refuse('ValueOutOfRange', ctx, { field: '/refusal/name', detail: 'unknown refusal name' })
  }
  if (refusal.correlationId !== undefined && refusal.correlationId !== value.correlationId) {
    return refuse('InvalidArgument', ctx, { field: '/refusal/correlationId', detail: 'refusal correlation mismatch' })
  }
  const subject = boundedString(refusal.subject, ctx, '/refusal/subject', 256, true)
  if (refusal.subject !== undefined && !subject.ok) return subject
  const fieldVal = boundedString(refusal.field, ctx, '/refusal/field', 256, true)
  if (refusal.field !== undefined && !fieldVal.ok) return fieldVal
  let detail: string | undefined
  if (refusal.detail !== undefined) {
    const d = boundedString(refusal.detail, ctx, '/refusal/detail', limitValue('MAX_LOG_DETAIL_CHARS'), true)
    if (!d.ok) return d
    detail = redactDetail(d.value, limitValue('MAX_LOG_DETAIL_CHARS'))
  }
  const cleanRefusal: Refusal = {
    name: refusal.name,
    correlationId: value.correlationId,
    ...(subject.ok && refusal.subject !== undefined ? { subject: redactDetail(subject.value, 256) } : {}),
    ...(fieldVal.ok && refusal.field !== undefined ? { field: redactDetail(fieldVal.value, 256) } : {}),
    ...(detail !== undefined ? { detail } : {})
  }
  const reply: ReviewStageRefusalReply = {
    ok: false,
    status: 'refused',
    refusal: cleanRefusal,
    correlationId: value.correlationId
  }
  if (typeof value.requestId === 'string') reply.requestId = value.requestId
  return ok(reply)
}

export function validateReviewComment(value: unknown, ctx: CorrelationContext): Outcome<string | undefined> {
  if (value === undefined) return ok(undefined)
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: '/comment', detail: 'comment must be a string' })
  if (hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field: '/comment', detail: 'comment contains lone surrogate' })
  if (value.length === 0) return ok(undefined)
  if (codePointLength(value) > limitValue('MAX_REVIEW_COMMENT_CHARS')) {
    return refuse('OversizeInput', ctx, { field: '/comment', detail: 'comment exceeds MAX_REVIEW_COMMENT_CHARS' })
  }
  if (/^[\u0000-\u001f\u007f]*$/.test(value)) {
    return refuse('InvalidArgument', ctx, { field: '/comment', detail: 'comment contains control characters only' })
  }
  return ok(value)
}

export function validateReviewFilter(value: unknown, ctx: CorrelationContext): Outcome<ReviewFilter> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/filter', detail: 'expected filter object' })
  const u = unknownKeys(value, FILTER_KEYS, ctx, '/filter')
  if (!u.ok) return u
  const out: ReviewFilter = {}
  for (const key of ['agent', 'tool', 'targetDocument'] as const) {
    if (value[key] !== undefined) {
      const s = boundedString(value[key], ctx, `/filter/${key}`, 128)
      if (!s.ok) return s
      out[key] = s.value
    }
  }
  if (value.subdirectory !== undefined) {
    const p = validateProjectPath(value.subdirectory, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: '/filter/subdirectory', detail: p.refusal.detail ?? 'invalid path' })
    out.subdirectory = p.value
  }
  if (value.origin !== undefined) {
    const o = validateChangeOrigin(value.origin, ctx)
    if (!o.ok) return refuse(o.refusal.name, ctx, { field: '/filter/origin', detail: o.refusal.detail ?? 'invalid origin' })
    out.origin = o.value
  }
  if (value.status !== undefined) {
    if (value.status !== 'pending' && value.status !== 'stale') {
      return refuse('ValueOutOfRange', ctx, { field: '/filter/status' })
    }
    out.status = value.status
  }
  if (value.timeRange !== undefined) {
    const tr = value.timeRange
    if (!isPlainObject(tr)) return refuse('InvalidArgument', ctx, { field: '/filter/timeRange' })
    const tu = unknownKeys(tr, new Set(['from', 'to']), ctx, '/filter/timeRange')
    if (!tu.ok) return tu
    const range: { from?: string; to?: string } = {}
    if (tr.from !== undefined) {
      const f = validateTimestamp(tr.from, '/filter/timeRange/from', ctx)
      if (!f.ok) return f
      range.from = f.value
    }
    if (tr.to !== undefined) {
      const to = validateTimestamp(tr.to, '/filter/timeRange/to', ctx)
      if (!to.ok) return to
      range.to = to.value
    }
    if (range.from && range.to && Date.parse(range.from) > Date.parse(range.to)) {
      return refuse('InvalidArgument', ctx, { field: '/filter/timeRange', detail: 'timeRange from must be <= to' })
    }
    out.timeRange = range
  }
  if (value.metadataSearch !== undefined) {
    if (typeof value.metadataSearch !== 'string') {
      return refuse('InvalidArgument', ctx, { field: '/filter/metadataSearch', detail: 'expected string' })
    }
    if (hasLoneSurrogate(value.metadataSearch)) {
      return refuse('InvalidArgument', ctx, { field: '/filter/metadataSearch' })
    }
    if (codePointLength(value.metadataSearch) > limitValue('MAX_SEARCH_QUERY_CHARS')) {
      return refuse('OversizeInput', ctx, { field: '/filter/metadataSearch', detail: 'metadataSearch exceeds MAX_SEARCH_QUERY_CHARS' })
    }
    if (/[\u0000-\u001f\u007f]/.test(value.metadataSearch)) {
      return refuse('InvalidArgument', ctx, { field: '/filter/metadataSearch' })
    }
    if (/(?:^|\b)(?:source|sourceText|source_text|content|body|text)\s*[:=]/i.test(value.metadataSearch)) {
      return refuse('InvalidArgument', ctx, { subject: 'canonical.reviewPolicy.commentPolicy.metadataSearchAllowList', field: '/filter/metadataSearch', detail: 'metadataSearch may not target non-allowlisted source fields' })
    }
    void METADATA_SEARCH_ALLOW
    out.metadataSearch = value.metadataSearch
  }
  void METADATA_SEARCH_ALLOW
  return ok(out)
}

export function validateReviewBulkSnapshot(value: unknown, ctx: CorrelationContext): Outcome<ReviewBulkSnapshot> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected bulk snapshot' })
  const allowed = new Set(['filter', 'reviewIdSnapshot', 'expectedCount'])
  const u = unknownKeys(value, allowed, ctx, '')
  if (!u.ok) return u
  const miss = missingRequired(value, ['filter', 'reviewIdSnapshot', 'expectedCount'], ctx, '')
  if (!miss.ok) return miss
  const filter = validateReviewFilter(value.filter, ctx)
  if (!filter.ok) return filter
  const ids = value.reviewIdSnapshot
  if (!Array.isArray(ids)) return refuse('InvalidArgument', ctx, { field: '/reviewIdSnapshot' })
  if (ids.length === 0) return refuse('InvalidArgument', ctx, { field: '/reviewIdSnapshot', detail: 'empty snapshot' })
  if (ids.length > limitValue('MAX_PENDING_REVIEWS')) {
    return refuse('OversizeInput', ctx, { field: '/reviewIdSnapshot', detail: 'snapshot exceeds MAX_PENDING_REVIEWS' })
  }
  const seen = new Set<string>()
  const outIds: string[] = []
  for (let i = 0; i < ids.length; i += 1) {
    const id = validateReviewId(ids[i], ctx)
    if (!id.ok) return refuse(id.refusal.name, ctx, { field: `/reviewIdSnapshot/${i}`, detail: id.refusal.detail ?? 'invalid reviewId' })
    if (seen.has(id.value)) return refuse('InvalidArgument', ctx, { field: `/reviewIdSnapshot/${i}`, detail: 'duplicate reviewId' })
    seen.add(id.value)
    outIds.push(id.value)
  }
  if (typeof value.expectedCount !== 'number' || !Number.isInteger(value.expectedCount)) {
    return refuse('InvalidArgument', ctx, { field: '/expectedCount' })
  }
  if (value.expectedCount !== outIds.length) {
    return refuse('InvalidArgument', ctx, { field: '/expectedCount', detail: 'expectedCount does not match snapshot' })
  }
  return ok({ filter: filter.value, reviewIdSnapshot: outIds, expectedCount: value.expectedCount })
}

export function requireReviewActionAuthority(
  caller: TrustedCallerContext,
  action: ReviewAction | ReviewBulkAction,
  actingAgentPrincipalId?: string
): Outcome<true> {
  const ctx: CorrelationContext = {
    correlationId: typeof caller?.correlationId === 'string' && caller.correlationId.length > 0 ? caller.correlationId : 'unknown',
    ...(typeof caller?.requestId === 'string' ? { requestId: caller.requestId } : {})
  }
  if (typeof action !== 'string' || (!ACTIONS.has(action as ReviewAction) && !BULK_ACTIONS.has(action as ReviewBulkAction))) {
    return refuse('ValueOutOfRange', ctx, { field: 'action', detail: 'unknown review action' })
  }
  if (!caller || typeof caller !== 'object' || !Array.isArray(caller.roles)) {
    return refuse('NotAuthorized', ctx, { field: 'caller' })
  }
  const validRoles = new Set(['admin', 'user', 'guest'])
  if (
    caller.roles.length === 0 ||
    new Set(caller.roles).size !== caller.roles.length ||
    caller.roles.some((r) => typeof r !== 'string' || !validRoles.has(r)) ||
    !caller.roles.includes('admin')
  ) {
    return refuse('NotAuthorized', ctx, { field: 'roles', detail: 'invalid foundation role set' })
  }
  if (
    caller.transport !== 'window' ||
    caller.kind !== 'human' ||
    caller.origin !== 'human' ||
    typeof caller.principal !== 'string' ||
    caller.principal.length === 0 ||
    caller.principal.length > 128 ||
    hasLoneSurrogate(caller.principal)
  ) {
    return refuse('NotAuthorized', ctx, { field: 'caller', detail: 'review actions require human window admin session' })
  }
  if (caller.sessionId === undefined || caller.sessionId === '') {
    return refuse('SessionRequired', ctx, { field: 'sessionId', detail: 'live window session required' })
  }
  if (typeof caller.sessionId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(caller.sessionId)) {
    return refuse('NotAuthorized', ctx, { field: 'sessionId', detail: 'malformed session id' })
  }
  if (actingAgentPrincipalId !== undefined && caller.principal === actingAgentPrincipalId) {
    return refuse('NotAuthorized', ctx, { field: 'actingAgent', detail: 'self-approval denied' })
  }
  return ok(true)
}

export function redactReviewCommentForLog(comment: string): string {
  if (typeof comment !== 'string') return ''
  return redactDetail(comment, limitValue('MAX_LOG_DETAIL_CHARS'))
}

export function buildReviewAgentFeedback(input: {
  review: PendingReview
  action: ReviewAction
  comment?: string
  at: string
}): Outcome<ReviewAgentFeedback | null> {
  const ctx: CorrelationContext = {
    correlationId: typeof input?.review?.actingAgent?.correlationId === 'string' && input.review.actingAgent.correlationId.length > 0
      ? input.review.actingAgent.correlationId
      : 'review-feedback'
  }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: 'input' })
    if (!isPlainObject(input.review)) return refuse('MissingField', ctx, { field: 'review' })
    if (!ACTIONS.has(input.action)) return refuse('ValueOutOfRange', ctx, { field: 'action' })
    if (typeof input.at !== 'string') return refuse('InvalidArgument', ctx, { field: 'at' })
    const reviewId = validateReviewId(input.review.reviewId, ctx)
    if (!reviewId.ok) return reviewId
    let comment = input.comment
    if (comment !== undefined) {
      const validated = validateReviewComment(comment, ctx)
      if (!validated.ok) return validated
      comment = validated.value
    }
    const rawTargets = input.review.target
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
      return refuse('InvalidArgument', ctx, { field: 'review.target' })
    }
    const targets = validateTargetList(rawTargets, ctx, '/review/target')
    if (!targets.ok) return targets
    if (input.action !== 'revise' && comment === undefined) return ok(null)
    const feedback: ReviewAgentFeedback = {
      reviewId: reviewId.value,
      action: input.action,
      retryRequested: input.action === 'revise',
      target: targets.value,
      at: input.at
    }
    if (comment !== undefined) feedback.comment = comment
    return ok(feedback)
  } catch {
    return refuse('InvalidArgument', ctx, { field: 'input', detail: 'malformed feedback input' })
  }
}

void PENDING_STORE
void REVIEW_ACTIONS
void REVIEW_POLICY
void MODULE_NAME_RE
