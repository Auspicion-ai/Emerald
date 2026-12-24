import { createHash } from 'node:crypto'
import {
  APPLIES_TO_ORIGINS,
  GATED_TOOLS,
  ID_PATTERNS,
  TOOL_BY_NAME,
  limitValue
} from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { emitRefusal, type LogSink } from '../../shared/emerald/log.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdPort, type Outcome } from '../../shared/emerald/result.js'
import {
  buildReviewHighlights,
  validateReviewBulkSnapshot,
  validateReviewId,
  validateReviewStageReply,
  validateReviewStageRequest,
  validateGitReviewStageRequest,
  validateReviewStageDelivery,
  validateReviewStageResult,
  type PendingReview,
  type ReviewBulkSnapshot,
  type ReviewFilter,
  type ReviewStageReply,
  type ReviewStageRequest,
  type ReviewStageResult,
  type ReviewStageDelivery,
  type ReviewTarget
} from '../../shared/emerald/review.js'
import { isPlainObject } from '../../shared/emerald/validate.js'
import { emitEvent, isLogSink, subscribeEvent, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'
import { buildReviewListSnapshot, matchesReviewFilter, normalizeReviewFilter, type ReviewListSnapshot } from './review-filter.js'

export interface ReviewStoreFaults {
  readonly reviewExpire?: (review: PendingReview) => boolean
}

export interface ReviewStoreDeps {
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly limits?: LimitOverrides
  readonly logger?: RefusalLogger
  readonly events?: EventBus
  readonly faults?: ReviewStoreFaults
}

function limit(deps: { readonly limits?: LimitOverrides }, key: string): number {
  const override = deps.limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function safeLog(sink: RefusalLogger | undefined): LogSink | undefined {
  if (sink === undefined || sink === null) return undefined
  if (isLogSink(sink)) return sink
  return undefined
}

function isReviewId(value: string): boolean {
  return new RegExp(ID_PATTERNS.review).test(value)
}

function isCorrelation(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(ID_PATTERNS.correlation).test(value)
}

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(ID_PATTERNS.request).test(value)
}

function deepCloneFreeze<T>(value: T): T {
  const clone = JSON.parse(JSON.stringify(value)) as T
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return
    Object.freeze(v)
    if (Array.isArray(v)) for (const item of v) walk(item)
    else for (const key of Object.keys(v as Record<string, unknown>)) walk((v as Record<string, unknown>)[key])
  }
  walk(clone)
  return clone
}

export function normalizeStageRequestInput(
  value: unknown,
  clock: ClockPort,
  maxAgeMs: number
): { readonly input: unknown; readonly legacy: boolean } {
  if (!isPlainObject(value)) return { input: value, legacy: false }
  const hasTopTool = Object.prototype.hasOwnProperty.call(value, 'tool')
  const hasCreatedAt = Object.prototype.hasOwnProperty.call(value, 'createdAt') && value.createdAt !== undefined
  const hasExpiresAt = Object.prototype.hasOwnProperty.call(value, 'expiresAt') && value.expiresAt !== undefined
  const hasRefactorKind = value.kind === 'refactor-cascade'
  const legacy = hasTopTool || !hasCreatedAt || !hasExpiresAt
  if (!legacy && !hasRefactorKind) return { input: value, legacy: false }
  const copy: Record<string, unknown> = { ...value }
  if (hasRefactorKind) delete copy.kind
  if (hasTopTool) {
    const topTool = copy.tool
    delete copy.tool
    if (isPlainObject(copy.actingAgent)) {
      const agent: Record<string, unknown> = { ...copy.actingAgent }
      if (agent.tool === undefined && typeof topTool === 'string') agent.tool = topTool
      copy.actingAgent = agent
    } else if (typeof topTool === 'string') {
      copy.actingAgent = { tool: topTool }
    }
  }
  let nowMs: number
  try {
    nowMs = Date.parse(clock.now())
    if (!Number.isFinite(nowMs)) nowMs = Date.parse('1970-01-01T00:00:00.000Z')
  } catch {
    nowMs = Date.parse('1970-01-01T00:00:00.000Z')
  }
  if (!hasCreatedAt) copy.createdAt = new Date(nowMs).toISOString()
  if (!hasExpiresAt) copy.expiresAt = new Date(nowMs + maxAgeMs).toISOString()
  return { input: copy, legacy }
}

export class ReviewStore {
  private readonly deps: ReviewStoreDeps
  private readonly records = new Map<string, PendingReview>()
  private readonly deliveries = new Map<string, ReviewStageDelivery>()
  private readonly stageDedupe = new Map<string, { readonly payloadHash: string; readonly reviewId: string }>()

  constructor(deps: ReviewStoreDeps) {
    this.deps = deps
  }

  private context(correlationId = 'review-store'): CorrelationContext {
    return { correlationId }
  }

  private deleteRecord(reviewId: string): void {
    this.records.delete(reviewId)
    this.deliveries.delete(reviewId)
    for (const [k, v] of this.stageDedupe) if (v.reviewId === reviewId) this.stageDedupe.delete(k)
  }

  private cleanupStageDedupe(): void {
    for (const [k, v] of this.stageDedupe) {
      const r = this.records.get(v.reviewId)
      if (!r || r.status !== 'pending') this.stageDedupe.delete(k)
    }
  }

  private emitLifecycle(name: string, payload: unknown): void {
    emitEvent(this.deps.events, name, payload, { quiet: true })
  }

  private mintReviewId(): Outcome<string> {
    const ctx = this.context()
    for (let attempt = 0; attempt < 16; attempt += 1) {
      let candidate: string
      try {
        candidate = this.deps.ids.mint('review')
      } catch {
        candidate = ''
      }
      if (typeof candidate !== 'string' || !isReviewId(candidate)) {
        // Fall back to deterministic CSPRNG-shaped id derived from the sealed
        // id attempt; still checked against the canonical review pattern.
        const seed = `${String(candidate)}:${attempt}:${this.safeNow()}`
        candidate = `rev-${createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32)}`
      }
      if (isReviewId(candidate) && !this.records.has(candidate)) return ok(candidate)
    }
    return refuse('SchemaMismatch', ctx, { subject: 'canonical.reviewPolicy.pendingStore.reviewIdPattern', field: '/reviewId', detail: 'unable to mint canonical reviewId' })
  }

  private safeNow(): string {
    try {
      const now = this.deps.clock.now()
      if (typeof now === 'string' && now.length > 0) return now
    } catch {
      /* fall through */
    }
    return '1970-01-01T00:00:00.000Z'
  }

  private stageMetadata(review: PendingReview): Record<string, unknown> {
    return {
      reviewId: review.reviewId,
      projectId: review.projectId,
      origin: review.origin,
      actingAgent: {
        principalId: review.actingAgent.principalId,
        transport: review.actingAgent.transport,
        tool: review.actingAgent.tool,
        correlationId: review.actingAgent.correlationId
      },
      targets: review.target.map((t) => ({
        documentId: t.documentId,
        ...(t.path !== undefined ? { path: t.path } : {}),
        baseRevision: t.baseRevision,
        graphHash: t.graphHash,
        candidateGraphHash: t.candidateGraphHash,
        highlightRanges: t.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })),
        priorState: t.priorState
      })),
      createdAt: review.createdAt,
      expiresAt: review.expiresAt,
      status: review.status
    }
  }

  private validateCandidateShape(tool: string, candidate: unknown, ctx: CorrelationContext): Outcome<true> {
    if (!isPlainObject(candidate)) {
      return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange', detail: 'candidateChange must be a plain object' })
    }
    const kind = candidate.kind
    if (kind !== undefined && typeof kind !== 'string') {
      return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'candidate kind must be a string' })
    }
    if (tool === 'emerald.file.save') {
      if (kind !== undefined && kind !== 'save') {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'save candidate kind mismatch' })
      }
    } else if (tool === 'emerald.file.import') {
      if (kind !== undefined && kind !== 'import') {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'import candidate kind mismatch' })
      }
    } else if (tool === 'emerald.fact.compile' || tool === 'emerald.attribution.propose') {
      if (kind !== undefined && kind !== 'pending-fact' && kind !== 'fact') {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'fact candidate kind mismatch' })
      }
      if (typeof candidate.factKey !== 'string' || candidate.factKey.length === 0 || candidate.factKey.length > limit(this.deps, 'MAX_FACT_KEY_CHARS')) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/factKey', detail: 'fact candidate requires bounded factKey' })
      }
      if (typeof candidate.wikiId !== 'string' || candidate.wikiId.length === 0 || candidate.wikiId.length > 128) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/wikiId', detail: 'fact candidate requires wikiId' })
      }
      if (typeof candidate.documentId !== 'string' || candidate.documentId.length === 0 || candidate.documentId.length > 128) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/documentId', detail: 'fact candidate requires documentId' })
      }
      if (typeof candidate.value !== 'string' || candidate.value.length === 0) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/value', detail: 'fact candidate requires non-empty value' })
      }
      if (!Array.isArray(candidate.citations) || candidate.citations.length === 0 || candidate.citations.length > limitValue('MAX_PROJECT_FILES')) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/citations', detail: 'fact candidate requires bounded citations' })
      }
      for (let i = 0; i < candidate.citations.length; i += 1) {
        const cite = candidate.citations[i]
        if (!isPlainObject(cite)) {
          return refuse('InvalidArgument', ctx, { subject: tool, field: `/candidateChange/citations/${i}`, detail: 'citation must be an object' })
        }
        for (const key of Object.keys(cite)) {
          if (key !== 'documentId' && key !== 'nodeId') {
            return refuse('UnknownField', ctx, { subject: tool, field: `/candidateChange/citations/${i}/${key}`, detail: 'unrecognized citation key' })
          }
        }
        if (typeof cite.documentId !== 'string' || cite.documentId.length === 0 || cite.documentId.length > 128) {
          return refuse('InvalidArgument', ctx, { subject: tool, field: `/candidateChange/citations/${i}/documentId` })
        }
        if (cite.nodeId !== undefined && (typeof cite.nodeId !== 'string' || cite.nodeId.length === 0 || cite.nodeId.length > 128)) {
          return refuse('InvalidArgument', ctx, { subject: tool, field: `/candidateChange/citations/${i}/nodeId` })
        }
      }
      if (candidate.homeDocumentId !== undefined && (typeof candidate.homeDocumentId !== 'string' || candidate.homeDocumentId.length === 0 || candidate.homeDocumentId.length > 128)) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/homeDocumentId' })
      }
      if (candidate.authorship !== undefined && !['Agent', 'Operator', 'User'].includes(candidate.authorship as string)) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/authorship' })
      }
    } else if (tool === 'emerald.refactor.apply') {
      if (kind !== undefined && kind !== 'staged-batch' && kind !== 'refactor-batch' && kind !== 'refactor' && kind !== 'refactor-cascade') {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'refactor candidate kind mismatch' })
      }
      const rawOps = kind === 'refactor-cascade' && Array.isArray(candidate.files) ? candidate.files : candidate.operations
      if (!Array.isArray(rawOps) || rawOps.length === 0) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: kind === 'refactor-cascade' ? '/candidateChange/files' : '/candidateChange/operations', detail: 'refactor candidate requires operations' })
      }
      if (rawOps.length > Math.min(limit(this.deps, 'MAX_CASCADE_FILES'), limitValue('MAX_CASCADE_FILES'))) {
        return refuse('OversizeInput', ctx, { subject: tool, field: kind === 'refactor-cascade' ? '/candidateChange/files' : '/candidateChange/operations', detail: 'operations exceed MAX_CASCADE_FILES' })
      }
      for (let i = 0; i < rawOps.length; i += 1) {
        const op = rawOps[i]
        if (!isPlainObject(op)) {
          return refuse('InvalidArgument', ctx, { subject: tool, field: `/candidateChange/${kind === 'refactor-cascade' ? 'files' : 'operations'}/${i}`, detail: 'operation must be an object' })
        }
      }
    } else if (kind === 'staged-batch' || kind === 'refactor-batch' || kind === 'refactor' || kind === 'fact' || kind === 'pending-fact' || kind === 'save' || kind === 'import') {
      return refuse('InvalidArgument', ctx, { subject: tool, field: '/candidateChange/kind', detail: 'candidate kind not allowed for gated tool' })
    }
    return ok(true)
  }

  private validateTargetSemantics(targets: readonly ReviewTarget[], ctx: CorrelationContext): Outcome<true> {
    const maxSourceLines = limit(this.deps, 'MAX_SOURCE_FILE_LINES')
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i]!
      for (let j = 0; j < target.highlightRanges.length; j += 1) {
        const range = target.highlightRanges[j]!
        if (range.endLine > maxSourceLines) {
          return refuse('ValueOutOfRange', ctx, {
            field: `/target/${i}/highlightRanges/${j}/endLine`,
            detail: 'highlight range exceeds MAX_SOURCE_FILE_LINES'
          })
        }
      }
    }
    return ok(true)
  }

  stage(request: unknown, delivery?: unknown): Outcome<PendingReview> {
    const raw = isPlainObject(request) ? request : {}
    const correlationId = isCorrelation(raw.correlationId) ? raw.correlationId : 'review-stage'
    const ctx: CorrelationContext = {
      correlationId,
      ...(isRequestId(raw.requestId) ? { requestId: raw.requestId as string } : {})
    }
    try {
      if (isPlainObject(request) && typeof request.tool === 'string' && isPlainObject(request.actingAgent) &&
          typeof request.actingAgent.tool === 'string' && request.tool !== request.actingAgent.tool) {
        return refuse('InvalidArgument', ctx, { subject: ctx.requestId ?? request.tool, field: '/tool', detail: 'tool does not match actingAgent.tool' })
      }
      const normalized = normalizeStageRequestInput(request, this.deps.clock, limit(this.deps, 'MAX_PENDING_REVIEW_AGE_MS'))
      const validated = validateReviewStageRequest(normalized.input, ctx)
      if (!validated.ok) return validated
      const req: ReviewStageRequest = validated.value
      const tool = req.actingAgent.tool
      const explicitGit = tool === 'emerald.git.import_apply'
      if (!(APPLIES_TO_ORIGINS as readonly string[]).includes(req.origin) && !(req.origin === 'human' && explicitGit)) {
        return refuse('InvalidArgument', ctx, { subject: req.requestId ?? tool, field: '/origin', detail: 'review staging accepts llm/mcp origins only except explicit human Git import' })
      }
      const canonical = TOOL_BY_NAME.get(tool)
      if (!GATED_TOOLS.includes(tool) || !canonical || canonical.reviewGated !== true) {
        return refuse('InvalidArgument', ctx, { subject: tool, field: '/actingAgent/tool', detail: 'tool is not canonically review-gated' })
      }
      let verifiedDelivery: ReviewStageDelivery | undefined
      if (explicitGit) {
        if (req.fence?.active) return refuse('AgentFenceDenied', ctx, { subject: tool, field: '/fence', detail: 'fenced agents are default-denied Git tools' })
        if (delivery === undefined) return refuse('NotAuthorized', ctx, { subject: tool, field: '/delivery', detail: 'trusted delivery provenance required for Git staging' })
        const dv = validateReviewStageDelivery(delivery, ctx)
        if (!dv.ok) return dv
        verifiedDelivery = dv.value
        if (verifiedDelivery.producerModule !== 'emerald-git' || verifiedDelivery.principalId !== req.actingAgent.principalId || verifiedDelivery.transport !== req.actingAgent.transport || verifiedDelivery.origin !== req.origin) {
          return refuse('InvalidArgument', ctx, { subject: tool, field: '/delivery', detail: 'delivery provenance does not match stage request' })
        }
        if (req.origin === 'human' && (verifiedDelivery.principalKind !== 'human' || verifiedDelivery.transport !== 'window' || !verifiedDelivery.roles.includes('admin') || typeof verifiedDelivery.sessionId !== 'string' || verifiedDelivery.sessionId.length === 0)) {
          return refuse('NotAuthorized', ctx, { subject: tool, field: '/delivery', detail: 'human Git staging requires trusted human window admin delivery' })
        }
        const gitReq = validateGitReviewStageRequest(req, ctx)
        if (!gitReq.ok) return refuse(gitReq.refusal.name, ctx, { subject: tool, field: gitReq.refusal.field, detail: gitReq.refusal.detail })
      }
      const maxTargets = Math.min(limit(this.deps, 'MAX_CASCADE_FILES'), limitValue('MAX_CASCADE_FILES'))
      if (req.target.length > maxTargets) {
        return refuse('OversizeInput', ctx, { subject: 'review-store', field: '/target', detail: 'target exceeds MAX_CASCADE_FILES' })
      }
      const targetCheck = this.validateTargetSemantics(req.target, ctx)
      if (!targetCheck.ok) return targetCheck
      if (!explicitGit) {
        const candidateShape = this.validateCandidateShape(tool, req.candidateChange, ctx)
        if (!candidateShape.ok) return candidateShape
      }
      let candidateSize: number
      try {
        candidateSize = Buffer.byteLength(canonicalJsonString(req.candidateChange), 'utf8')
      } catch {
        return refuse('InvalidArgument', ctx, { field: '/candidateChange', detail: 'candidateChange is not canonical JSON' })
      }
      if (candidateSize > limit(this.deps, 'MAX_GRAPH_PAYLOAD_BYTES')) {
        return refuse('OversizeInput', ctx, { subject: 'review-store', field: '/candidateChange', detail: 'candidate payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      // Idempotent staging keyed by (tool, correlationId, requestId, canonical payload hash):
      // identical retry returns the prior staged review; differing payload is refused with zero staging.
      if (explicitGit && req.requestId !== undefined) {
        let payloadHash: string
        try { payloadHash = createHash('sha256').update(canonicalJsonString(req), 'utf8').digest('hex') } catch {
          return refuse('InvalidArgument', ctx, { field: '/', detail: 'stage request is not canonical JSON' })
        }
        const dedupeKey = `${tool}|${req.correlationId}|${req.requestId}`
        const prior = this.stageDedupe.get(dedupeKey)
        if (prior) {
          if (prior.payloadHash !== payloadHash) {
            return refuse('InvalidArgument', ctx, { subject: req.requestId, field: '/requestId', detail: 'idempotency key reused with differing canonical payload' })
          }
          const priorReview = this.records.get(prior.reviewId)
          if (priorReview && priorReview.status === 'pending') return ok(priorReview)
          this.stageDedupe.delete(dedupeKey)
        }
      }
      // The store mints createdAt/expiresAt from the trusted clock; caller timestamps are never lifecycle authority.
      const nowMs = Date.parse(this.safeNow())
      if (!Number.isFinite(nowMs)) return refuse('InvalidState', ctx, { subject: 'review-store', field: '/expiresAt', detail: 'clock unavailable' })
      const createdAt = new Date(nowMs).toISOString()
      const maxAge = limit(this.deps, 'MAX_PENDING_REVIEW_AGE_MS')
      const expiresAt = new Date(nowMs + maxAge).toISOString()
      // Expiry sweep and deterministic oldest-stale pruning before capacity/bound checks.
      const expired = this.expireDue(ctx)
      if (!expired.ok) return expired
      const maxPending = limit(this.deps, 'MAX_PENDING_REVIEWS')
      const removeOldestStale = (): void => {
        const stale = [...this.records.values()].filter((r) => r.status === 'stale')
          .sort((a, b) => compareStrings(a.createdAt, b.createdAt) || compareStrings(a.reviewId, b.reviewId))
        while (stale.length > 0 && this.records.size >= maxPending) {
          const victim = stale.shift()!
          this.deleteRecord(victim.reviewId)
        }
      }
      removeOldestStale()
      if (this.pendingCount() >= maxPending) {
        return refuse('OversizeInput', ctx, {
          subject: 'review-store',
          field: '/pendingReviews',
          detail: 'queue full at MAX_PENDING_REVIEWS'
        })
      }
      const reviewId = this.mintReviewId()
      if (!reviewId.ok) return reviewId
      const review: PendingReview = {
        reviewId: reviewId.value,
        projectId: req.projectId,
        origin: req.origin,
        actingAgent: deepCloneFreeze({ ...req.actingAgent }),
        target: deepCloneFreeze(req.target.map((t) => ({
          documentId: t.documentId,
          ...(t.path !== undefined ? { path: t.path } : {}),
          baseRevision: t.baseRevision,
          graphHash: t.graphHash,
          candidateGraphHash: t.candidateGraphHash,
          highlightRanges: t.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })),
          priorState: t.priorState,
          ...(t.changeKind !== undefined ? { changeKind: t.changeKind } : {}),
          ...(t.manifestBaseRevision !== undefined ? { manifestBaseRevision: t.manifestBaseRevision } : {})
        }))),
        candidateChange: deepCloneFreeze(req.candidateChange),
        createdAt,
        expiresAt,
        status: 'pending',
        ...(req.fence !== undefined ? { fence: deepCloneFreeze(req.fence) } : {})
      }
      this.records.set(review.reviewId, review)
      if (verifiedDelivery !== undefined) this.deliveries.set(review.reviewId, verifiedDelivery)
      if (explicitGit && req.requestId !== undefined) {
        try {
          const payloadHash = createHash('sha256').update(canonicalJsonString(req), 'utf8').digest('hex')
          this.stageDedupe.set(`${tool}|${req.correlationId}|${req.requestId}`, { payloadHash, reviewId: review.reviewId })
        } catch { /* canonical hash already validated above */ }
      }
      this.emitLifecycle('emerald.review.staged', this.stageMetadata(review))
      return ok(review)
    } catch {
      return refuse('InternalError', ctx, { subject: 'review-store', field: '/', detail: 'review staging failed' })
    }
  }

  stageResult(review: PendingReview): ReviewStageResult {
    const built = buildReviewHighlights(review.target, { correlationId: 'review-stage' })
    const highlights = built.ok ? built.value : []
    return {
      status: 'review-required',
      reviewId: review.reviewId,
      highlights,
      targets: review.target.map((t) => ({ ...t }))
    }
  }

  pendingCount(): number {
    let n = 0
    for (const r of this.records.values()) if (r.status === 'pending') n += 1
    return n
  }

  size(): number {
    return this.records.size
  }

  list(filter: ReviewFilter = {}): ReviewListSnapshot {
    const ctx = this.context()
    this.expireDue(ctx)
    return buildReviewListSnapshot([...this.records.values()], filter ?? {})
  }

  listChecked(filter: unknown, ctx: CorrelationContext): Outcome<ReviewListSnapshot> {
    const normalized = normalizeReviewFilter(filter, ctx)
    if (!normalized.ok) return normalized
    return ok(this.list(normalized.value))
  }

  getDelivery(reviewId: string): ReviewStageDelivery | undefined { return this.deliveries.get(reviewId) }

  get(reviewId: string, ctx: CorrelationContext = this.context()): Outcome<PendingReview> {
    const id = validateReviewId(reviewId, ctx)
    if (!id.ok) return id
    const review = this.records.get(id.value)
    if (!review) {
      return refuse('ConflictError', ctx, { subject: id.value, field: 'reviewId', detail: 'review not found' })
    }
    return ok(review)
  }

  expireDue(ctx: CorrelationContext = this.context()): Outcome<{ readonly transitioned: string[]; readonly clearedCandidates: number; readonly retainedTombstones: number }> {
    let nowMs: number
    try {
      nowMs = Date.parse(this.safeNow())
    } catch {
      return refuse('InvalidState', ctx, { subject: 'review-store', detail: 'clock unavailable' })
    }
    const due: PendingReview[] = []
    for (const review of this.records.values()) {
      if (review.status !== 'pending') continue
      let faultExpire = false
      try {
        faultExpire = this.deps.faults?.reviewExpire?.(review) === true
      } catch {
        faultExpire = false
      }
      const expired = Date.parse(review.expiresAt) <= nowMs
      if (expired || faultExpire) due.push(review)
    }
    due.sort((a, b) => compareStrings(a.reviewId, b.reviewId))
    const transitioned: string[] = []
    let clearedCandidates = 0
    for (const review of due) {
      if (review.candidateChange !== null) clearedCandidates += 1
      this.records.set(review.reviewId, { ...review, status: 'stale', candidateChange: null })
      transitioned.push(review.reviewId)
    }
    let retainedTombstones = 0
    for (const r of this.records.values()) if (r.status === 'stale') retainedTombstones += 1
    this.cleanupStageDedupe()
    return ok({ transitioned, clearedCandidates, retainedTombstones })
  }

  pruneStale(): Outcome<{ readonly pruned: string[] }> {
    const stale = [...this.records.values()]
      .filter((r) => r.status === 'stale')
      .sort((a, b) => compareStrings(a.createdAt, b.createdAt) || compareStrings(a.reviewId, b.reviewId))
    const pruned: string[] = []
    for (const review of stale) {
      this.deleteRecord(review.reviewId)
      pruned.push(review.reviewId)
    }
    return ok({ pruned })
  }

  markStale(reviewId: string, _reason: 'expired' | 'conflict' | 'late-action', ctx: CorrelationContext = this.context()): Outcome<PendingReview> {
    const id = validateReviewId(reviewId, ctx)
    if (!id.ok) return id
    const review = this.records.get(id.value)
    if (!review || review.status !== 'pending') {
      return refuse('ConflictError', ctx, { subject: id.value, field: 'status', detail: 'late action on non-pending review' })
    }
    const stale: PendingReview = { ...review, status: 'stale', candidateChange: null }
    this.records.set(id.value, stale)
    return ok(stale)
  }

  revalidateSnapshot(
    snapshot: ReviewBulkSnapshot,
    ctx: CorrelationContext = this.context()
  ): Outcome<PendingReview[]> {
    const validated = validateReviewBulkSnapshot(snapshot, ctx)
    if (!validated.ok) return validated
    const snap = validated.value
    if (snap.reviewIdSnapshot.length > limit(this.deps, 'MAX_PENDING_REVIEWS')) {
      return refuse('OversizeInput', ctx, { subject: 'review-store', field: '/reviewIdSnapshot', detail: 'snapshot exceeds MAX_PENDING_REVIEWS' })
    }
    const expired = this.expireDue(ctx)
    if (!expired.ok) return expired
    // Bulk actions operate strictly on the active filtered pending set.
    const pending = [...this.records.values()].filter((r) => r.status === 'pending' && snap.filter.status !== 'stale' &&
      matchesReviewFilter(r, { ...snap.filter, status: 'pending' }))
    pending.sort((a, b) => compareStrings(a.reviewId, b.reviewId))
    const currentIds = pending.map((r) => r.reviewId)
    const snapshotIds = [...snap.reviewIdSnapshot].sort(compareStrings)
    if (currentIds.length !== snapshotIds.length || currentIds.some((id, i) => id !== snapshotIds[i])) {
      return refuse('ConflictError', ctx, { subject: 'review-store', field: '/reviewIdSnapshot', detail: 'bulk snapshot no longer matches active filtered pending set' })
    }
    return ok(pending)
  }

  remove(reviewId: string): void {
    this.deleteRecord(reviewId)
  }

  withdraw(): void {
    this.records.clear()
    this.deliveries.clear()
    this.stageDedupe.clear()
  }
}

export interface ReviewBusEndpointDeps {
  readonly store: ReviewStore
  readonly logger?: RefusalLogger
  readonly events: EventBus
  readonly clock: ClockPort
  readonly ids: IdPort
  readonly limits?: LimitOverrides
}

export class ReviewBusEndpoint {
  private readonly deps: ReviewBusEndpointDeps
  private unsubscribe?: (() => void) | void

  constructor(deps: ReviewBusEndpointDeps) {
    this.deps = deps
  }

  attach(events: EventBus = this.deps.events): void {
    this.unsubscribe = subscribeEvent(events, 'emerald.review.stageRequest', (payload: unknown, delivery?: unknown) => this.onStageRequest(payload, delivery))
  }

  detach(): void {
    try {
      if (typeof this.unsubscribe === 'function') this.unsubscribe()
    } catch {
      /* ignore */
    }
    this.unsubscribe = undefined
  }

  private boundaryCorrelation(): string {
    try {
      const minted = this.deps.ids.mint('correlation')
      if (isCorrelation(minted)) return minted
    } catch {
      /* fall through */
    }
    return 'corr-malformed-request'
  }

  private emitReply(reply: ReviewStageReply): void {
    emitEvent(this.deps.events, 'emerald.review.stageReply', reply, { quiet: true })
  }

  private limit(key: string): number {
    const override = this.deps.limits?.[key]
    if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
    return limitValue(key)
  }

  async onStageRequest(payload: unknown, delivery?: unknown): Promise<Outcome<ReviewStageReply>> {
    const raw = isPlainObject(payload) ? payload : {}
    const reqId = isRequestId(raw.requestId) ? raw.requestId : undefined
    const corr = isCorrelation(raw.correlationId) ? raw.correlationId : this.boundaryCorrelation()
    const ctx: CorrelationContext = { correlationId: corr, ...(reqId !== undefined ? { requestId: reqId } : {}) }
    const sink = safeLog(this.deps.logger)
    const normalized = normalizeStageRequestInput(payload, this.deps.clock, this.limit('MAX_PENDING_REVIEW_AGE_MS'))
    const legacy = normalized.legacy
    const log = (name: Parameters<typeof refuse>[0], field: string | undefined, subject: string | undefined, detail: string | undefined): Outcome<never> => {
      const refusal = refuse(name, ctx, {
        ...(subject !== undefined ? { subject } : {}),
        ...(field !== undefined ? { field } : {}),
        ...(detail !== undefined ? { detail } : {})
      })
      if (sink) {
        emitRefusal(sink, 'editor-ui', 'review-stage', 'review-stage', refusal.refusal, this.deps.clock, {
          ...(reqId !== undefined ? { requestId: reqId } : {}),
          ...(subject !== undefined ? { subject } : {})
        })
      }
      const reply: ReviewStageReply | Record<string, unknown> = legacy
        ? {
            ok: false,
            refusal: refusal.refusal,
            correlationId: corr,
            ...(reqId !== undefined ? { requestId: reqId } : {})
          }
        : {
            ok: false,
            status: 'refused',
            refusal: refusal.refusal,
            correlationId: corr,
            ...(reqId !== undefined ? { requestId: reqId } : {})
          }
      this.emitReply(reply as ReviewStageReply)
      return refusal as Outcome<never>
    }
    try {
      if (isPlainObject(payload) && typeof payload.tool === 'string' && isPlainObject(payload.actingAgent) &&
          typeof payload.actingAgent.tool === 'string' && payload.tool !== payload.actingAgent.tool) {
        return log('InvalidArgument', '/tool', reqId ?? payload.tool, 'tool does not match actingAgent.tool')
      }
      const validated = validateReviewStageRequest(normalized.input, ctx)
      if (!validated.ok) {
        return log(validated.refusal.name, validated.refusal.field, reqId ?? 'review-stage', validated.refusal.detail)
      }
      const req = validated.value
      const tool = req.actingAgent.tool
      const explicitGit = tool === 'emerald.git.import_apply'
      if (!(APPLIES_TO_ORIGINS as readonly string[]).includes(req.origin) && !(req.origin === 'human' && explicitGit)) {
        return log('InvalidArgument', '/origin', req.requestId ?? tool, 'review staging accepts llm/mcp origins only except explicit human Git import')
      }
      const canonical = TOOL_BY_NAME.get(tool)
      if (!GATED_TOOLS.includes(tool) || !canonical || canonical.reviewGated !== true) {
        return log('InvalidArgument', '/actingAgent/tool', tool, 'tool is not canonically review-gated')
      }
      if (req.target.length > Math.min(this.limit('MAX_CASCADE_FILES'), limitValue('MAX_CASCADE_FILES'))) {
        return log('OversizeInput', '/target', req.requestId ?? 'review-store', 'target exceeds MAX_CASCADE_FILES')
      }
      const maxSourceLines = this.limit('MAX_SOURCE_FILE_LINES')
      for (let i = 0; i < req.target.length; i += 1) {
        const target = req.target[i]!
        for (let j = 0; j < target.highlightRanges.length; j += 1) {
          if (target.highlightRanges[j]!.endLine > maxSourceLines) {
            return log('ValueOutOfRange', `/target/${i}/highlightRanges/${j}/endLine`, req.requestId ?? 'review-store', 'highlight range exceeds MAX_SOURCE_FILE_LINES')
          }
        }
      }
      let size: number
      try {
        size = Buffer.byteLength(canonicalJsonString(req.candidateChange), 'utf8')
      } catch {
        return log('InvalidArgument', '/candidateChange', req.requestId ?? 'review-store', 'candidateChange is not canonical JSON')
      }
      if (size > this.limit('MAX_GRAPH_PAYLOAD_BYTES')) {
        return log('OversizeInput', '/candidateChange', req.requestId ?? 'review-store', 'candidate payload exceeds MAX_GRAPH_PAYLOAD_BYTES')
      }
      const staged = this.deps.store.stage(req, delivery)
      if (!staged.ok) {
        return log(staged.refusal.name, staged.refusal.field, staged.refusal.subject ?? reqId ?? 'review-store', staged.refusal.detail)
      }
      const review = staged.value
      const result = this.deps.store.stageResult(review)
      if (legacy) {
        const checkedResult = validateReviewStageResult(result, ctx)
        if (!checkedResult.ok) {
          this.deps.store.remove(review.reviewId)
          return log('InternalError', checkedResult.refusal.field, req.requestId ?? 'review-store', 'malformed stage result')
        }
        const legacyReply = {
          ok: true,
          requestId: req.requestId,
          correlationId: req.correlationId,
          result: checkedResult.value
        }
        this.emitReply(legacyReply as unknown as ReviewStageReply)
        return ok(legacyReply as unknown as ReviewStageReply)
      }
      const reply: ReviewStageReply = {
        ok: true,
        status: 'review-required',
        reviewId: result.reviewId,
        highlights: result.highlights,
        targets: result.targets,
        expiresAt: review.expiresAt,
        correlationId: req.correlationId,
        ...(req.requestId !== undefined ? { requestId: req.requestId } : {})
      }
      const checked = validateReviewStageReply(reply, ctx, {
        correlationId: req.correlationId,
        ...(req.requestId !== undefined ? { requestId: req.requestId } : {}),
        nowMs: Date.parse(this.deps.clock.now())
      })
      if (!checked.ok) {
        // Defensive: a malformed success reply must fail closed without staging authority.
        this.deps.store.remove(review.reviewId)
        return log('InternalError', checked.refusal.field, req.requestId ?? 'review-store', 'malformed stage reply')
      }
      this.emitReply(reply)
      return ok(reply)
    } catch {
      return log('InternalError', '/', reqId ?? 'review-stage', 'stage request handling failed')
    }
  }
}
