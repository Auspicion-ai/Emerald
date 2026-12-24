import {
  ID_PATTERNS,
  LAYOUT,
  REVIEW_POLICY,
  TOOL_BY_NAME,
  limitValue
} from '../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../src/shared/emerald/canonical-json.js'
import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  requireReviewActionAuthority,
  validateChangeOrigin,
  validateReviewBulkSnapshot,
  validateReviewComment,
  validateReviewFilter,
  validateReviewId,
  validateReviewStageReply,
  validateReviewStageRequest,
  validateReviewStageResult,
  type ReviewFilter,
  type ReviewStageResult
} from '../../src/shared/emerald/review.js'
import type { ChangeOrigin } from '../../src/shared/emerald/result.js'
import {
  canonicalRefusalName,
  checkPayloadBound,
  closedObject,
  FIXED_CLOCK_AT,
  fail,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  validateHarnessContext,
  type HarnessContext
} from './common.js'
import type { AssertionCheck, AssertionResult } from './assertions.js'

const LAYOUT_NODES = new Set<string>((LAYOUT.nodes as readonly string[]).filter((n) => !n.includes('<')))
const REVIEW_FILTER_NODE_SET = new Set<string>([
  ...(Object.values(REVIEW_POLICY.queuePane.filterNodes as Record<string, string>) as string[]),
  ...(LAYOUT.nodes as readonly string[]).filter((n) => n.startsWith('emerald-review-filter-chip-'))
])
const ACTION_TOOLS = new Set(REVIEW_POLICY.reviewActions.tools as readonly string[])
const BULK_ACTIONS = new Set(REVIEW_POLICY.queuePane.bulkActions as readonly string[])
const REVIEW_EVENTS = new Set(REVIEW_POLICY.events as readonly string[])
const STATUSES = new Set(['pass', 'fail', 'park', 'missing'])
const PENDING_STATUSES = new Set(['pending', 'approved', 'rejected', 'revise-requested', 'stale', 'removed'])

function result(checks: AssertionCheck[]): AssertionResult {
  return { passed: checks.every((c) => c.passed), checks }
}

function check(checks: AssertionCheck[], name: string, passed: boolean, field: string, expected: string, actual: string): void {
  checks.push({ check: name, passed, field, expected, actual })
}

function validateCaller(value: unknown, ctx: CorrelationContext): Outcome<{ transport: 'window' | 'mcp' | 'ui'; kind?: 'human' | 'agent'; roles: readonly ('admin' | 'guest' | 'user')[] }> {
  const closed = closedObject('assert-review-action', value, ['transport', 'kind', 'roles'], ['transport', 'roles'], ctx, '/caller')
  if (!closed.ok) return closed
  const c = closed.value
  if (c.transport !== 'window' && c.transport !== 'mcp' && c.transport !== 'ui') return fail('assert-review-action', 'ValueOutOfRange', ctx, { field: '/caller/transport' })
  if (c.kind !== undefined && c.kind !== 'human' && c.kind !== 'agent') return fail('assert-review-action', 'ValueOutOfRange', ctx, { field: '/caller/kind' })
  if (!Array.isArray(c.roles) || c.roles.length > 3) return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/caller/roles' })
  const roles: Array<'admin' | 'guest' | 'user'> = []
  for (const r of c.roles) {
    if (r !== 'admin' && r !== 'guest' && r !== 'user') return fail('assert-review-action', 'ValueOutOfRange', ctx, { field: '/caller/roles' })
    if (roles.includes(r)) return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/caller/roles', detail: 'duplicate role' })
    roles.push(r)
  }
  return ok({ transport: c.transport as any, ...(typeof c.kind === 'string' ? { kind: c.kind as any } : {}), roles })
}

function validateReviewHighlightList(value: unknown, ctx: CorrelationContext, field: string): Outcome<Array<{ documentId: string; path?: string; ranges: Array<{ startLine: number; endLine: number }> }>> {
  if (!Array.isArray(value)) return fail('assert-review-action', 'InvalidArgument', ctx, { field, detail: 'expected ReviewHighlight[] array' })
  if (value.length > limitValue('MAX_PROJECT_FILES')) return fail('assert-review-action', 'OversizeInput', ctx, { field })
  const out: Array<{ documentId: string; path?: string; ranges: Array<{ startLine: number; endLine: number }> }> = []
  for (let i = 0; i < value.length; i += 1) {
    const h = value[i]
    if (!isPlainObject(h)) return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}`, detail: 'expected per-document ReviewHighlight object' })
    for (const key of Object.keys(h)) {
      if (!['documentId', 'path', 'ranges'].includes(key)) {
        if (key === 'ranges') return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}`, detail: 'divergent highlight shape' })
        return fail('assert-review-action', 'UnknownField', ctx, { field: `${field}/${i}/${key}` })
      }
    }
    if (typeof h.documentId !== 'string' || h.documentId.length === 0 || h.documentId.length > 128) return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}/documentId` })
    if (h.path !== undefined) {
      if (typeof h.path !== 'string' || h.path.length === 0 || h.path.length > limitValue('MAX_PATH_CHARS')) return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}/path` })
    }
    if (!Array.isArray(h.ranges)) return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}/ranges`, detail: 'highlight ranges must be array' })
    const ranges: Array<{ startLine: number; endLine: number }> = []
    for (let j = 0; j < h.ranges.length; j += 1) {
      const r = h.ranges[j]
      if (!isPlainObject(r)) return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}/ranges/${j}` })
      for (const key of Object.keys(r)) if (key !== 'startLine' && key !== 'endLine') return fail('assert-review-action', 'UnknownField', ctx, { field: `${field}/${i}/ranges/${j}/${key}` })
      if (typeof r.startLine !== 'number' || typeof r.endLine !== 'number' || !Number.isInteger(r.startLine) || !Number.isInteger(r.endLine) || r.startLine < 1 || r.endLine < r.startLine) {
        return fail('assert-review-action', 'InvalidArgument', ctx, { field: `${field}/${i}/ranges/${j}`, detail: 'valid start/end lines required' })
      }
      ranges.push({ startLine: r.startLine, endLine: r.endLine })
    }
    out.push({ documentId: h.documentId, ...(typeof h.path === 'string' ? { path: h.path } : {}), ranges })
  }
  return ok(out)
}

function validateStageTransport(value: unknown, ctx: CorrelationContext): Outcome<Record<string, any>> {
  const closed = closedObject('assert-review-action', value, ['requestEvent', 'replyEvent', 'correlationId', 'request', 'reply'], ['requestEvent', 'replyEvent', 'correlationId', 'request', 'reply'], ctx, '/expect/stageTransport')
  if (!closed.ok) return closed
  const t = closed.value
  if (t.requestEvent !== REVIEW_POLICY.reviewEventTypes.stageRequest || t.replyEvent !== REVIEW_POLICY.reviewEventTypes.stageReply) {
    return fail('assert-review-action', 'SchemaMismatch', ctx, { field: '/expect/stageTransport', detail: 'noncanonical staging event names' })
  }
  if (typeof t.correlationId !== 'string' || t.correlationId.length > limitValue('MAX_CORRELATION_ID_CHARS') || !new RegExp(ID_PATTERNS.correlation).test(t.correlationId)) {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/correlationId', detail: 'invalid correlationId' })
  }
  const corrId = t.correlationId as string
  if (!isPlainObject(t.request) || !isPlainObject(t.reply)) return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport', detail: 'request/reply required' })
  const reqRaw = t.request as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(reqRaw, 'correlationId') && reqRaw.correlationId !== corrId) {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/request/correlationId', detail: 'request correlationId mismatch' })
  }
  const reqCopy: Record<string, unknown> = { ...reqRaw, correlationId: corrId }
  if (Object.prototype.hasOwnProperty.call(reqCopy, 'tool')) {
    const topTool = reqCopy.tool
    if (typeof topTool !== 'string' || !isPlainObject(reqCopy.actingAgent) || (reqCopy.actingAgent as any).tool !== topTool) {
      return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/request/tool', detail: 'top-level tool must match actingAgent.tool' })
    }
    delete reqCopy.tool
  }
  if (!Object.prototype.hasOwnProperty.call(reqCopy, 'actingAgent') || typeof (reqCopy as any).actingAgent?.tool !== 'string') {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/request' })
  }
  const reqCheck = validateReviewStageRequest(reqCopy, ctx)
  if (!reqCheck.ok) return fail('assert-review-action', reqCheck.refusal.name, ctx, { field: '/expect/stageTransport/request', detail: reqCheck.refusal.detail })
  if ((reqCheck.value.actingAgent as any).correlationId !== corrId) {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/request/actingAgent/correlationId', detail: 'actingAgent correlation mismatch' })
  }
  const replyRaw = t.reply as Record<string, unknown>
  if (replyRaw.correlationId !== corrId) {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/reply/correlationId', detail: 'reply correlationId mismatch' })
  }
  const reqRequestId = typeof reqCheck.value.requestId === 'string' ? reqCheck.value.requestId : undefined
  if (replyRaw.requestId !== undefined && reqRequestId !== undefined && replyRaw.requestId !== reqRequestId) {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/reply/requestId', detail: 'reply requestId mismatch' })
  }
  if (replyRaw.ok === true) {
    if (Object.prototype.hasOwnProperty.call(replyRaw, 'result')) {
      if (replyRaw.status !== undefined && replyRaw.status !== 'review-required') return fail('assert-review-action', 'ValueOutOfRange', ctx, { field: '/expect/stageTransport/reply/status' })
      const resultCheck = validateReviewStageResult(replyRaw.result, ctx)
      if (!resultCheck.ok) return fail('assert-review-action', resultCheck.refusal.name, ctx, { field: '/expect/stageTransport/reply/result' })
      const flat = {
        ok: true,
        status: 'review-required',
        correlationId: corrId,
        reviewId: resultCheck.value.reviewId,
        highlights: resultCheck.value.highlights,
        targets: resultCheck.value.targets,
        expiresAt: reqCheck.value.expiresAt
      }
      const replyCheck = validateReviewStageReply(flat, ctx, { correlationId: corrId, ...(reqRequestId !== undefined ? { requestId: reqRequestId } : {}), nowMs: Date.parse(reqCheck.value.createdAt) })
      if (!replyCheck.ok) return fail('assert-review-action', replyCheck.refusal.name, ctx, { field: '/expect/stageTransport/reply/result' })
    } else {
      const replyCheck = validateReviewStageReply(replyRaw, ctx, { correlationId: corrId, ...(reqRequestId !== undefined ? { requestId: reqRequestId } : {}), nowMs: Date.parse(reqCheck.value.createdAt) })
      if (!replyCheck.ok) return fail('assert-review-action', replyCheck.refusal.name, ctx, { field: '/expect/stageTransport/reply' })
    }
  } else if (replyRaw.ok === false) {
    if (replyRaw.status !== 'refused') return fail('assert-review-action', 'ValueOutOfRange', ctx, { field: '/expect/stageTransport/reply/status', detail: 'refusal reply requires status refused' })
    const replyCheck = validateReviewStageReply(replyRaw, ctx, { correlationId: corrId, ...(reqRequestId !== undefined ? { requestId: reqRequestId } : {}) })
    if (!replyCheck.ok) return fail('assert-review-action', checkRefusalName(replyCheck.refusal.name, ctx), ctx, { field: '/expect/stageTransport/reply' })
    if (!replyCheck.value.ok) return fail('assert-review-action', 'SchemaMismatch', ctx, { field: '/expect/stageTransport/reply/ok', detail: 'expected refusal reply' })
  } else {
    return fail('assert-review-action', 'InvalidArgument', ctx, { field: '/expect/stageTransport/reply/ok' })
  }
  return ok(t)
}

function checkRefusalName(name: string, ctx: CorrelationContext): any {
  return canonicalRefusalName(name, 'assert-review-action', ctx, '/expect/stageTransport/reply/refusal').ok ? name : 'SchemaMismatch'
}

function outcomeRefusalName(value: any): string | undefined {
  if (!isPlainObject(value)) return undefined
  if (value.ok === false && isPlainObject(value.refusal)) return typeof value.refusal.name === 'string' ? value.refusal.name : undefined
  if (isPlainObject(value.refusal) && typeof value.refusal.name === 'string') return value.refusal.name
  return undefined
}
function outcomeValue(value: any): any {
  if (!isPlainObject(value)) return undefined
  if (value.ok === true && 'value' in value) return value.value
  if (value.ok === true && 'data' in value) return value.data
  if ('result' in value) return value.result
  return value
}

export function assertReviewAction(input: unknown, expectation: unknown, context: HarnessContext): Outcome<AssertionResult> {
  const operation = 'assert-review-action'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const expClosed = closedObject(operation, expectation, ['action', 'origin', 'tool', 'priorState', 'comment', 'caller', 'expect', 'expectRefusal'], ['action', 'origin', 'tool', 'priorState', 'caller', 'expect'], ctx)
    if (!expClosed.ok) return expClosed
    const e = expClosed.value
    if (!['stage', 'approve', 'reject', 'revise'].includes(String(e.action))) return fail(operation, 'ValueOutOfRange', ctx, { field: '/action' })
    const origin = validateChangeOrigin(e.origin, ctx)
    if (!origin.ok) return fail(operation, origin.refusal.name, ctx, { field: '/origin' })
    if (typeof e.tool !== 'string' || !TOOL_BY_NAME.has(e.tool)) return fail(operation, 'SchemaMismatch', ctx, { field: '/tool', detail: 'noncanonical tool name' })
    if (e.action === 'stage') {
      if (!REVIEW_POLICY.gatedTools.includes(e.tool)) return fail(operation, 'SchemaMismatch', ctx, { field: '/tool', detail: 'stage tool must be canonically gated' })
    } else if (!ACTION_TOOLS.has(e.tool) && e.tool !== `emerald.review.${e.action}`) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/tool', detail: 'action tool mismatch' })
    }
    if (e.priorState !== 'existing' && e.priorState !== 'absent') return fail(operation, 'ValueOutOfRange', ctx, { field: '/priorState' })
    if (e.comment !== undefined) {
      const c = validateReviewComment(e.comment, ctx)
      if (!c.ok) return fail(operation, c.refusal.name, ctx, { field: '/comment', detail: c.refusal.detail })
    }
    const caller = validateCaller(e.caller, ctx)
    if (!caller.ok) return caller as Outcome<never>
    let expectRefusal: string | undefined
    if (e.expectRefusal !== undefined) {
      const rn = canonicalRefusalName(e.expectRefusal, operation, ctx, '/expectRefusal')
      if (!rn.ok) return rn
      expectRefusal = rn.value
    }
    const exClosed = closedObject(operation, e.expect, ['result', 'stageResult', 'stageTransport', 'authorityBeforeHash', 'authorityAfterHash', 'pendingStatus', 'highlights', 'events', 'agentPing', 'agentFeedback', 'commentEventRedacted', 'mutationCalls', 'approver', 'staleTombstone'], ['result', 'authorityBeforeHash', 'authorityAfterHash', 'pendingStatus', 'highlights', 'events', 'agentPing', 'agentFeedback'], ctx, '/expect')
    if (!exClosed.ok) return exClosed
    const ex = exClosed.value as Record<string, any>
    if (!['review-required', 'approved', 'rejected', 'revise-requested', 'stale'].includes(String(ex.result))) return fail(operation, 'ValueOutOfRange', ctx, { field: '/expect/result' })
    for (const hashKey of ['authorityBeforeHash', 'authorityAfterHash'] as const) {
      if (typeof ex[hashKey] !== 'string' || ex[hashKey].length === 0 || ex[hashKey].length > 256) return fail(operation, 'InvalidArgument', ctx, { field: `/expect/${hashKey}` })
    }
    if (typeof ex.pendingStatus !== 'string' || !PENDING_STATUSES.has(ex.pendingStatus)) return fail(operation, 'ValueOutOfRange', ctx, { field: '/expect/pendingStatus' })
    const expectedHighlights = validateReviewHighlightList(ex.highlights, ctx, '/expect/highlights')
    if (!expectedHighlights.ok) return expectedHighlights as Outcome<never>
    if (!Array.isArray(ex.events)) return fail(operation, 'InvalidArgument', ctx, { field: '/expect/events' })
    for (let i = 0; i < ex.events.length; i += 1) {
      if (typeof ex.events[i] !== 'string' || !REVIEW_EVENTS.has(ex.events[i])) return fail(operation, 'SchemaMismatch', ctx, { field: `/expect/events/${i}`, detail: 'noncanonical review event' })
    }
    if (typeof ex.agentPing !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/expect/agentPing' })
    if (ex.agentFeedback !== 'none' && !isPlainObject(ex.agentFeedback)) return fail(operation, 'InvalidArgument', ctx, { field: '/expect/agentFeedback' })
    if (isPlainObject(ex.agentFeedback)) {
      const fClosed = closedObject(operation, ex.agentFeedback, ['comment', 'intact', 'retryRequested'], ['comment', 'intact', 'retryRequested'], ctx, '/expect/agentFeedback')
      if (!fClosed.ok) return fClosed as Outcome<never>
      const fc = fClosed.value
      if (typeof fc.comment !== 'string' || Array.from(fc.comment).length > limitValue('MAX_REVIEW_COMMENT_CHARS')) return fail(operation, 'InvalidArgument', ctx, { field: '/expect/agentFeedback/comment' })
      if (fc.intact !== true || typeof fc.retryRequested !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/expect/agentFeedback' })
    }
    if (ex.stageTransport !== undefined) {
      const st = validateStageTransport(ex.stageTransport, ctx)
      if (!st.ok) return st as Outcome<never>
    }
    if (ex.stageResult !== undefined) {
      const sr = validateReviewStageResult(ex.stageResult, ctx)
      if (!sr.ok) return fail(operation, sr.refusal.name, ctx, { field: '/expect/stageResult', detail: sr.refusal.detail })
    }
    if (isPlainObject(caller.value) && e.action !== 'stage' && expectRefusal === undefined) {
      const authority = requireReviewActionAuthority({
        transport: caller.value.transport === 'ui' ? 'ui' : caller.value.transport,
        roles: caller.value.roles as never,
        kind: caller.value.kind ?? (caller.value.roles.length === 0 ? 'agent' : 'human'),
        origin: origin.value as never,
        principal: 'harness-caller',
        ...(caller.value.transport === 'window' ? { sessionId: 'session-harness' } : {})
      } as any, e.action as any)
      if (!authority.ok) return fail(operation, 'SchemaMismatch', ctx, { field: '/caller', detail: 'expectation caller is not authorized for review action' })
    }
    if (ex.mutationCalls !== undefined) {
      const mc = closedObject(operation, ex.mutationCalls, ['createSourceDocument', 'createFact', 'commitBatch', 'deleteDocument', 'approveNewSourceDocument', 'approveStagedBatch', 'approvePendingFact', 'refactorCommitHandlerRegistered'], [], ctx, '/expect/mutationCalls')
      if (!mc.ok) return mc as Outcome<never>
      for (const v of Object.values(mc.value)) if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return fail(operation, 'InvalidArgument', ctx, { field: '/expect/mutationCalls' })
    }
    if (ex.approver !== undefined && ex.approver !== 'editor-ui') return fail(operation, 'ValueOutOfRange', ctx, { field: '/expect/approver' })
    if (ex.staleTombstone !== undefined) {
      const st = closedObject(operation, ex.staleTombstone, ['status', 'candidateCleared', 'retainedUntil', 'lateActionRefusal'], ['status', 'candidateCleared', 'retainedUntil', 'lateActionRefusal'], ctx, '/expect/staleTombstone')
      if (!st.ok) return st as Outcome<never>
      if (st.value.status !== 'stale' || st.value.candidateCleared !== true || st.value.retainedUntil !== 'pruning/withdraw' || st.value.lateActionRefusal !== 'ConflictError') {
        return fail(operation, 'SchemaMismatch', ctx, { field: '/expect/staleTombstone' })
      }
    }

    const inputClosed = closedObject(operation, input, ['outcome', 'result', 'pending', 'events', 'feedback', 'mutationCalls', 'authorityHashBefore', 'authorityHashAfter', 'stageResult', 'stageTransport', 'highlights', 'approver', 'commentEvents', 'log', 'lateActionRefusal', 'agentPing'], [], ctx)
    if (!inputClosed.ok) return inputClosed as Outcome<never>
    const evidence = inputClosed.value as Record<string, any>
    const checks: AssertionCheck[] = []
    const refusalName = outcomeRefusalName(evidence.outcome) ?? outcomeRefusalName(evidence)
    if (expectRefusal !== undefined) {
      check(checks, 'outcome.refusal', refusalName === expectRefusal, 'outcome', expectRefusal, refusalName ?? '<none>')
      if (!Object.prototype.hasOwnProperty.call(evidence, 'pending')) {
        check(checks, 'pending.evidence', false, 'pending', 'pending evidence present', 'missing')
      } else {
        const pv = evidence.pending
        const ps = pv === null ? 'removed' : isPlainObject(pv) ? pv.status : undefined
        check(checks, 'pending.status', ps === ex.pendingStatus, 'pending.status', ex.pendingStatus, typeof ps === 'string' ? ps : '<missing>')
      }
      if (ex.mutationCalls !== undefined) {
        if (!isPlainObject(evidence.mutationCalls)) check(checks, 'mutationCalls.evidence', false, 'mutationCalls', 'mutationCalls evidence object', 'missing')
        for (const [key, expectedCount] of Object.entries(ex.mutationCalls)) {
          const actualCount = isPlainObject(evidence.mutationCalls) ? evidence.mutationCalls[key] : undefined
          check(checks, `mutationCalls.${key}`, actualCount === expectedCount, `mutationCalls.${key}`, String(expectedCount), typeof actualCount === 'number' ? String(actualCount) : '<missing>')
        }
      }
      check(checks, 'authority.beforeMatches', evidence.authorityHashBefore === ex.authorityBeforeHash, 'authorityHashBefore', 'expectation before hash', evidence.authorityHashBefore === ex.authorityBeforeHash ? 'match' : 'differs')
      check(checks, 'authority.afterMatches', evidence.authorityHashAfter === ex.authorityAfterHash, 'authorityHashAfter', 'expectation after hash', evidence.authorityHashAfter === ex.authorityAfterHash ? 'match' : 'differs')
      return ok(result(checks))
    } else {
      check(checks, 'outcome.noRefusal', refusalName === undefined, 'outcome', 'no refusal', refusalName ?? '<none>')
    }
    const value = outcomeValue(evidence.outcome) ?? evidence.result
    const resultStatus = typeof value === 'string' ? value : value?.status
    check(checks, 'result.status', resultStatus === ex.result, 'result.status', ex.result, typeof resultStatus === 'string' ? sanitizeMismatchValue(resultStatus, 64) : '<missing>')
    if (ex.stageResult !== undefined) {
      const actualStage = evidence.stageResult ?? value
      const srCheck = validateReviewStageResult(actualStage, ctx)
      if (!srCheck.ok) {
        check(checks, 'stageResult.valid', false, 'stageResult', 'canonical ReviewStageResult', 'malformed')
      } else {
        check(checks, 'stageResult.valid', true, 'stageResult', 'canonical ReviewStageResult', 'valid')
        const sameStage = canonicalJsonString(srCheck.value) === canonicalJsonString(ex.stageResult)
        check(checks, 'stageResult.equal', sameStage, 'stageResult', 'matches expectation', sameStage ? 'match' : 'differs')
      }
    }
    if (ex.stageTransport !== undefined) {
      if (evidence.stageTransport === undefined) {
        check(checks, 'stageTransport.evidence', false, 'stageTransport', 'correlated bus envelope evidence', 'missing')
      } else {
        const st = validateStageTransport(evidence.stageTransport, ctx)
        if (!st.ok) check(checks, 'stageTransport.valid', false, 'stageTransport', 'canonical correlated bus envelope', 'malformed')
        else {
          let sameCorr = st.value.correlationId === ex.stageTransport.correlationId
          let sameReq = canonicalJsonString(st.value.request) === canonicalJsonString(ex.stageTransport.request)
          let sameReply = canonicalJsonString(st.value.reply) === canonicalJsonString(ex.stageTransport.reply)
          check(checks, 'stageTransport.correlated', sameCorr && sameReq && sameReply, 'stageTransport', 'correlated request/reply match', sameCorr && sameReq && sameReply ? 'match' : 'differs')
        }
      }
    }
    if (!Object.prototype.hasOwnProperty.call(evidence, 'pending')) {
      check(checks, 'pending.evidence', false, 'pending', 'pending evidence present', 'missing')
    }
    const pending = evidence.pending
    const pendingStatus = pending === null || pending === undefined ? 'removed' : (isPlainObject(pending) ? pending.status : undefined)
    check(checks, 'pending.status', pendingStatus === ex.pendingStatus, 'pending.status', ex.pendingStatus, typeof pendingStatus === 'string' ? pendingStatus : '<missing>')
    if (ex.pendingStatus === 'stale' && ex.staleTombstone) {
      const stale = evidence.pending
      check(checks, 'stale.candidateCleared', isPlainObject(stale) && stale.candidateChange === null, 'pending.candidateChange', 'null', isPlainObject(stale) ? (stale.candidateChange === null ? 'null' : 'present') : 'missing')
      check(checks, 'stale.lateRefusal', evidence.lateActionRefusal === 'ConflictError', 'lateActionRefusal', 'ConflictError', typeof evidence.lateActionRefusal === 'string' ? evidence.lateActionRefusal : '<missing>')
    }
    const candidateHighlights = evidence.highlights !== undefined ? evidence.highlights : value?.highlights
    if (candidateHighlights === undefined) {
      check(checks, 'highlights.evidence', false, 'highlights', 'canonical ReviewHighlight[] evidence', 'missing')
    } else {
      const hlCheck = validateReviewHighlightList(candidateHighlights, ctx, 'highlights')
      if (!hlCheck.ok) {
        check(checks, 'highlights.valid', false, 'highlights', 'canonical ReviewHighlight[]', 'malformed or divergent shape')
      } else {
        const sameHl = canonicalJsonString(hlCheck.value) === canonicalJsonString(expectedHighlights.value)
        check(checks, 'highlights.equal', sameHl, 'highlights', 'expected ReviewHighlight[]', sameHl ? 'match' : 'differs')
      }
    }
    if (!Array.isArray(evidence.events)) {
      check(checks, 'events.evidence', false, 'events', 'events evidence array', 'missing')
    } else {
      const eventNames = evidence.events.map((ev: any) => typeof ev === 'string' ? ev : isPlainObject(ev) && typeof ev.name === 'string' ? ev.name : '<malformed>')
      check(checks, 'events.equal', JSON.stringify(eventNames) === JSON.stringify(ex.events), 'events', JSON.stringify(ex.events), JSON.stringify(eventNames))
    }
    const explicitPing = typeof evidence.agentPing === 'boolean' ? evidence.agentPing : (typeof value?.agentPinged === 'boolean' ? value.agentPinged : undefined)
    check(checks, 'agentPing', explicitPing === ex.agentPing, 'agentPing', String(ex.agentPing), explicitPing === undefined ? '<missing>' : String(explicitPing))
    const feedback = evidence.feedback
    if (ex.agentFeedback === 'none') {
      check(checks, 'agentFeedback.none', feedback === null || feedback === undefined, 'feedback', 'none', feedback === undefined || feedback === null ? 'none' : 'present')
    } else {
      const okFeedback = isPlainObject(feedback) &&
        feedback.intact !== false &&
        feedback.comment === ex.agentFeedback.comment &&
        feedback.retryRequested === ex.agentFeedback.retryRequested
      check(checks, 'agentFeedback.intact', okFeedback, 'feedback', 'bounded intact comment/retry', okFeedback ? 'match' : 'differs')
      if (okFeedback && typeof ex.agentFeedback.comment === 'string' && ex.agentFeedback.comment.length > 0) {
        const serializedOther = JSON.stringify([evidence.events, evidence.log, evidence.commentEvents, value])
        const forbiddenInStructured = serializedOther.includes(ex.agentFeedback.comment)
        check(checks, 'agentFeedback.notInStructuredCopy', !forbiddenInStructured, 'log/events', 'marker#feedback absent outside feedback path', forbiddenInStructured ? 'marker#feedback present' : 'absent')
      }
    }
    if (ex.commentEventRedacted === true) {
      const ce = evidence.commentEvents
      if (!Array.isArray(ce)) {
        check(checks, 'commentEvents.evidence', false, 'commentEvents', 'comment event evidence array', 'missing')
      } else {
        const expectedCount = ex.events.filter((n: string) => n === 'emerald.review.comment').length
        check(checks, 'commentEvents.count', ce.length === expectedCount, 'commentEvents.length', String(expectedCount), String(ce.length))
        let payloadOk = true
        for (const item of ce) {
          if (!isPlainObject(item) || typeof item.reviewId !== 'string' || typeof item.action !== 'string' ||
              typeof item.comment !== 'string' || !isPlainObject(item.actingAgent) || !Array.isArray(item.target) || typeof item.at !== 'string') {
            payloadOk = false
            break
          }
        }
        check(checks, 'commentEvents.payload', payloadOk, 'commentEvents', 'canonical {reviewId,action,comment,actingAgent,target,at} payload', payloadOk ? 'valid' : 'malformed')
        const rawComment = typeof e.comment === 'string' && e.comment.length > 0 ? e.comment : undefined
        const markerLeaked = rawComment !== undefined && JSON.stringify(ce).includes(rawComment)
        check(checks, 'commentEvents.redacted', !markerLeaked, 'commentEvents.comment', 'marker#comment absent', markerLeaked ? 'marker#comment present' : 'absent')
      }
    }
    if (ex.mutationCalls !== undefined) {
      if (!isPlainObject(evidence.mutationCalls)) {
        check(checks, 'mutationCalls.evidence', false, 'mutationCalls', 'mutationCalls evidence object', 'missing')
      }
      for (const [key, expectedCount] of Object.entries(ex.mutationCalls)) {
        const actualCount = isPlainObject(evidence.mutationCalls) ? evidence.mutationCalls[key] : undefined
        check(checks, `mutationCalls.${key}`, actualCount === expectedCount, `mutationCalls.${key}`, String(expectedCount), typeof actualCount === 'number' ? String(actualCount) : '<missing>')
      }
    }
    if (ex.approver !== undefined) check(checks, 'approver', evidence.approver === ex.approver, 'approver', String(ex.approver), typeof evidence.approver === 'string' ? evidence.approver : '<missing>')
    check(checks, 'authority.beforeMatches', evidence.authorityHashBefore === ex.authorityBeforeHash, 'authorityHashBefore', 'expectation before hash', evidence.authorityHashBefore === ex.authorityBeforeHash ? 'match' : 'differs')
    check(checks, 'authority.afterMatches', evidence.authorityHashAfter === ex.authorityAfterHash, 'authorityHashAfter', 'expectation after hash', evidence.authorityHashAfter === ex.authorityAfterHash ? 'match' : 'differs')
    return ok(result(checks))
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'review action assertion failed' })
  }
}

export function assertReviewQueue(input: unknown, expectation: unknown, context: HarnessContext): Outcome<AssertionResult> {
  const operation = 'assert-review-queue'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const expClosed = closedObject(operation, expectation, ['filter', 'listSnapshot', 'expectedMatchIds', 'expectedMatchCount', 'expectedFilterChips', 'expectEmptyState', 'bulk'], ['filter', 'listSnapshot', 'expectedMatchIds', 'expectedMatchCount', 'expectedFilterChips'], ctx)
    if (!expClosed.ok) return expClosed
    const e = expClosed.value
    const filterCheck = validateReviewFilter(e.filter, ctx)
    if (!filterCheck.ok) return fail(operation, filterCheck.refusal.name, ctx, { field: '/filter', detail: filterCheck.refusal.detail })
    if (!Array.isArray(e.listSnapshot) || e.listSnapshot.length === 0 || e.listSnapshot.length > limitValue('MAX_PENDING_REVIEWS')) return fail(operation, 'InvalidArgument', ctx, { field: '/listSnapshot' })
    for (let i = 0; i < e.listSnapshot.length; i += 1) {
      const id = validateReviewId(e.listSnapshot[i], ctx)
      if (!id.ok) return fail(operation, id.refusal.name, ctx, { field: `/listSnapshot/${i}` })
    }
    if (!Array.isArray(e.expectedMatchIds)) return fail(operation, 'InvalidArgument', ctx, { field: '/expectedMatchIds' })
    for (let i = 0; i < e.expectedMatchIds.length; i += 1) {
      const id = validateReviewId(e.expectedMatchIds[i], ctx)
      if (!id.ok) return fail(operation, id.refusal.name, ctx, { field: `/expectedMatchIds/${i}` })
    }
    if (typeof e.expectedMatchCount !== 'number' || !Number.isInteger(e.expectedMatchCount) || e.expectedMatchCount < 0) return fail(operation, 'InvalidArgument', ctx, { field: '/expectedMatchCount' })
    if (e.expectedMatchCount !== (e.expectedMatchIds as unknown[]).length) return fail(operation, 'InvalidArgument', ctx, { field: '/expectedMatchCount', detail: 'count must match expectedMatchIds length' })
    if (!Array.isArray(e.expectedFilterChips) || e.expectedFilterChips.length > 32) return fail(operation, 'InvalidArgument', ctx, { field: '/expectedFilterChips' })
    for (const chip of e.expectedFilterChips) {
      if (typeof chip !== 'string' || !REVIEW_FILTER_NODE_SET.has(chip)) return fail(operation, 'SchemaMismatch', ctx, { field: '/expectedFilterChips', detail: 'noncanonical filter chip node' })
    }
    if (e.expectEmptyState !== undefined && typeof e.expectEmptyState !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/expectEmptyState' })
    let bulkExpectation: Record<string, any> | undefined
    if (e.bulk !== undefined) {
      const bClosed = closedObject(operation, e.bulk, ['action', 'filter', 'reviewIdSnapshot', 'expectedCount', 'comment', 'orderingKey', 'projectGroups', 'expect'], ['action', 'filter', 'reviewIdSnapshot', 'expectedCount', 'orderingKey', 'projectGroups', 'expect'], ctx, '/bulk')
      if (!bClosed.ok) return bClosed as Outcome<never>
      const b = bClosed.value as Record<string, any>
      if (typeof b.action !== 'string' || !BULK_ACTIONS.has(b.action)) return fail(operation, 'ValueOutOfRange', ctx, { field: '/bulk/action' })
      if (b.orderingKey !== 'projectId asc, reviewId asc') return fail(operation, 'SchemaMismatch', ctx, { field: '/bulk/orderingKey', detail: 'noncanonical bulk ordering key' })
      const snapCheck = validateReviewBulkSnapshot({ filter: b.filter, reviewIdSnapshot: b.reviewIdSnapshot, expectedCount: b.expectedCount }, ctx)
      if (!snapCheck.ok) return fail(operation, snapCheck.refusal.name, ctx, { field: `/bulk${snapCheck.refusal.field ?? ''}`, detail: snapCheck.refusal.detail })
      if (canonicalJsonString(snapCheck.value.filter) !== canonicalJsonString(filterCheck.value)) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/filter', detail: 'bulk filter must equal active expectation filter' })
      }
      if (JSON.stringify([...snapCheck.value.reviewIdSnapshot].sort()) !== JSON.stringify([...e.expectedMatchIds as string[]].sort()) ||
          snapCheck.value.expectedCount !== e.expectedMatchCount) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/reviewIdSnapshot', detail: 'bulk snapshot/count must match active filtered expectation' })
      }
      if (b.comment !== undefined) {
        const cc = validateReviewComment(b.comment, ctx)
        if (!cc.ok) return fail(operation, cc.refusal.name, ctx, { field: '/bulk/comment' })
      }
      if (!Array.isArray(b.projectGroups)) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups' })
      let prevProject = ''
      const seenGroupReviewIds = new Set<string>()
      for (const group of b.projectGroups) {
        if (!isPlainObject(group) || typeof group.projectId !== 'string' || !Array.isArray(group.reviewIds)) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups' })
        if (group.projectId < prevProject) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups', detail: 'project groups not sorted projectId asc' })
        if (group.projectId === prevProject) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups', detail: 'duplicate project group' })
        prevProject = group.projectId
        let prevId = ''
        for (const rid of group.reviewIds) {
          const idc = validateReviewId(rid, ctx)
          if (!idc.ok) return fail(operation, idc.refusal.name, ctx, { field: '/bulk/projectGroups' })
          if (seenGroupReviewIds.has(String(rid))) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups', detail: 'duplicate reviewId across project groups' })
          seenGroupReviewIds.add(String(rid))
          if (String(rid) < prevId) return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups', detail: 'reviewIds not sorted asc within group' })
          prevId = String(rid)
        }
      }
      if (JSON.stringify([...seenGroupReviewIds].sort()) !== JSON.stringify([...snapCheck.value.reviewIdSnapshot].sort())) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/bulk/projectGroups', detail: 'project groups must partition the snapshot' })
      }
      const expectClosed = closedObject(operation, b.expect, ['outcome', 'committedGroups', 'failedGroup', 'listedReviewIds', 'hiddenReviewIdsUntouched', 'feedback', 'commentEventCount', 'logRedacted', 'approvalCommitterPath'], ['outcome'], ctx, '/bulk/expect')
      if (!expectClosed.ok) return expectClosed as Outcome<never>
      const be = expectClosed.value as Record<string, any>
      if (!['committed', 'ConflictError', 'no-action-disabled'].includes(String(be.outcome))) return fail(operation, 'ValueOutOfRange', ctx, { field: '/bulk/expect/outcome' })
      bulkExpectation = { ...b, expect: be }
    }

    const inputClosed = closedObject(operation, input, ['rows', 'matchIds', 'matchCount', 'chips', 'emptyState', 'bulkResult', 'log'], [], ctx)
    if (!inputClosed.ok) return inputClosed as Outcome<never>
    const evidence = inputClosed.value as Record<string, any>
    const checks: AssertionCheck[] = []
    let matchIds: string[]
    if (Array.isArray(evidence.rows)) {
      const matching = evidence.rows.filter((row: any) => isPlainObject(row) && matchesFilter(row, filterCheck.value))
      matchIds = matching.map((r: any) => String(r.reviewId))
    } else if (Array.isArray(evidence.matchIds)) {
      matchIds = []
      for (let i = 0; i < evidence.matchIds.length; i += 1) {
        const idc = validateReviewId(evidence.matchIds[i], ctx)
        if (!idc.ok) return fail(operation, idc.refusal.name, ctx, { field: `matchIds/${i}` })
        matchIds.push(idc.value)
      }
    } else {
      check(checks, 'filter.matchIds', false, 'matchIds', 'expected match ids', 'missing evidence')
      return ok(result(checks))
    }
    const expectedIds = [...(e.expectedMatchIds as string[])]
    check(checks, 'filter.matchIds', JSON.stringify([...matchIds].sort()) === JSON.stringify([...expectedIds].sort()), 'matchIds', JSON.stringify(expectedIds), JSON.stringify([...matchIds].sort()))
    const matchCount = typeof evidence.matchCount === 'number' ? evidence.matchCount : matchIds.length
    check(checks, 'filter.matchCount', matchCount === e.expectedMatchCount, 'matchCount', String(e.expectedMatchCount), String(matchCount))
    if (Array.isArray(evidence.chips)) {
      for (const chip of evidence.chips) {
        if (typeof chip !== 'string' || !REVIEW_FILTER_NODE_SET.has(chip)) return fail(operation, 'SchemaMismatch', ctx, { field: 'chips', detail: 'noncanonical filter chip node' })
      }
      check(checks, 'filter.chips', JSON.stringify(evidence.chips) === JSON.stringify(e.expectedFilterChips), 'chips', JSON.stringify(e.expectedFilterChips), JSON.stringify(evidence.chips))
    } else {
      check(checks, 'filter.chips', (e.expectedFilterChips as string[]).length === 0, 'chips', 'canonical chips present', 'missing evidence')
    }
    if (e.expectEmptyState === true) {
      check(checks, 'queue.emptyState', evidence.emptyState === 'emerald-review-empty', 'emptyState', 'emerald-review-empty', typeof evidence.emptyState === 'string' ? evidence.emptyState : '<missing>')
    }
    if (bulkExpectation) {
      const br = evidence.bulkResult
      if (!isPlainObject(br)) {
        check(checks, 'bulk.evidence', false, 'bulkResult', 'bulk evidence object', 'missing')
      } else {
        const be = bulkExpectation.expect
        check(checks, 'bulk.outcome', br.outcome === be.outcome, 'bulkResult.outcome', String(be.outcome), typeof br.outcome === 'string' ? br.outcome : '<missing>')
        if (be.outcome === 'committed') {
          if (be.committedGroups !== undefined) check(checks, 'bulk.committedGroups', JSON.stringify(br.committedGroups) === JSON.stringify(be.committedGroups), 'bulkResult.committedGroups', JSON.stringify(be.committedGroups), JSON.stringify(br.committedGroups))
          if (be.approvalCommitterPath !== undefined) check(checks, 'bulk.approverPath', br.approvalCommitterPath === be.approvalCommitterPath, 'bulkResult.approvalCommitterPath', String(be.approvalCommitterPath), typeof br.approvalCommitterPath === 'string' ? br.approvalCommitterPath : '<missing>')
        }
        if (be.outcome === 'ConflictError' || be.outcome === 'no-action-disabled') {
          const committedGroups = Array.isArray(br.committedGroups) ? br.committedGroups : []
          check(checks, 'bulk.noPartialCommit', committedGroups.length === 0, 'bulkResult.committedGroups', '[]', JSON.stringify(committedGroups))
        }
        if (be.failedGroup !== undefined) check(checks, 'bulk.failedGroup', br.failedGroup === be.failedGroup, 'bulkResult.failedGroup', String(be.failedGroup), typeof br.failedGroup === 'string' ? br.failedGroup : '<missing>')
        if (be.listedReviewIds !== undefined) check(checks, 'bulk.listedReviewIds', JSON.stringify(br.listedReviewIds) === JSON.stringify(be.listedReviewIds), 'bulkResult.listedReviewIds', JSON.stringify(be.listedReviewIds), JSON.stringify(br.listedReviewIds))
        if (be.hiddenReviewIdsUntouched !== undefined) {
          const untouched = Array.isArray(br.hiddenReviewIdsUntouched) ? br.hiddenReviewIdsUntouched : []
          check(checks, 'bulk.hiddenUntouched', JSON.stringify(untouched) === JSON.stringify(be.hiddenReviewIdsUntouched), 'bulkResult.hiddenReviewIdsUntouched', JSON.stringify(be.hiddenReviewIdsUntouched), JSON.stringify(untouched))
        }
        if (be.feedback !== undefined) {
          const fb = Array.isArray(br.feedback) ? br.feedback : []
          let okFb = fb.length === be.feedback.length
          for (let i = 0; okFb && i < fb.length; i += 1) {
            const a = fb[i]
            const x = be.feedback[i]
            okFb = isPlainObject(a) && a.reviewId === x.reviewId && a.action === x.action && a.comment === x.comment && a.retryRequested === x.retryRequested
          }
          check(checks, 'bulk.feedback', okFb, 'bulkResult.feedback', 'bounded intact per-item feedback', okFb ? 'match' : 'differs')
        }
        if (be.commentEventCount !== undefined) check(checks, 'bulk.commentEventCount', br.commentEventCount === be.commentEventCount, 'bulkResult.commentEventCount', String(be.commentEventCount), String(br.commentEventCount))
        if (be.logRedacted === true) {
          const marker = typeof bulkExpectation.comment === 'string' && bulkExpectation.comment.length > 0 ? bulkExpectation.comment : undefined
          const logSerialized = JSON.stringify([evidence.log, br.commentEvents, br.log])
          const leaked = marker !== undefined && logSerialized.includes(marker)
          check(checks, 'bulk.logRedacted', !leaked, 'log', 'comment marker absent from log/events', leaked ? 'marker present' : 'absent')
        }
      }
    }
    return ok(result(checks))
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'review queue assertion failed' })
  }
}

function matchesFilter(row: any, filter: ReviewFilter): boolean {
  if (!row || typeof row !== 'object') return false
  const status = row.status
  if (filter.status !== undefined) {
    if (filter.status === 'pending' && status !== 'pending') return false
    if (filter.status === 'stale' && status !== 'stale') return false
  } else if (status !== 'pending') {
    return false
  }
  const agent = row.actingAgent ?? row.agent
  if (filter.agent !== undefined && String(agent?.principalId ?? agent ?? '') !== filter.agent) return false
  if (filter.tool !== undefined && row.tool !== filter.tool && agent?.tool !== filter.tool) return false
  if (filter.origin !== undefined && row.origin !== filter.origin) return false
  if (filter.targetDocument !== undefined && !(Array.isArray(row.target) && row.target.some((t: any) => t?.documentId === filter.targetDocument))) return false
  if (filter.subdirectory !== undefined) {
    const sub = filter.subdirectory.replace(/\/+$/, '')
    if (!Array.isArray(row.target) || !row.target.some((t: any) => typeof t?.path === 'string' && (t.path === sub || t.path.startsWith(sub + '/')))) return false
  }
  if (filter.timeRange !== undefined) {
    const created = Date.parse(row.createdAt)
    if (!Number.isFinite(created)) return false
    if (filter.timeRange.from !== undefined && created < Date.parse(filter.timeRange.from)) return false
    if (filter.timeRange.to !== undefined && created > Date.parse(filter.timeRange.to)) return false
  }
  if (filter.metadataSearch !== undefined) {
    const needle = filter.metadataSearch.toLowerCase()
    const haystack = [
      row.reviewId, row.origin, row.actingAgent?.principalId, row.actingAgent?.tool ?? row.tool,
      ...(Array.isArray(row.target) ? row.target.flatMap((t: any) => [t?.documentId, t?.path]) : []),
      row.status, row.createdAt
    ].filter((v) => typeof v === 'string').join(' ').toLowerCase()
    if (!haystack.includes(needle)) return false
  }
  return true
}

void checkPayloadBound
void hasLoneSurrogate
void STATUSES
