import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { CanonicalJsonError, canonicalJsonString, parseJsonStrict } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { isPlainObject, validateIsoUtc, validateProjectPath } from '../../shared/emerald/validate.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import {
  computeDebugSettingsKey,
  isSufficientDebugSettings,
  validateDebugSettings,
  type DebugSettings,
  type RunnerProfile
} from './profiles.js'

export interface SnapshotFileMeta {
  readonly path: string
  readonly documentId: string
  readonly lineCount: number
  readonly contentHash: string
  readonly exportSha256: string
}

export interface RawRunnerTest {
  readonly testId: string
  readonly outcome: 'passed' | 'failed' | 'skipped' | 'error'
  readonly durationUs: number
}

export interface RawRunResult {
  readonly runToken: string
  readonly runnerVersion: string
  readonly framework: string
  readonly startedAt: string
  readonly endedAt: string
  readonly exitCode: number
  readonly timedOut: boolean
  readonly crashed: boolean
  readonly tests: readonly RawRunnerTest[]
}

export interface RawCoverageEvent {
  readonly testId: string
  readonly documentId: string
  readonly line: number
  readonly executions: number
  readonly totalTimeUs: number
}

export interface RawLineTrace {
  readonly traceVersion: 1
  readonly complete: boolean
  readonly events: readonly RawCoverageEvent[]
}

export interface TestRunSummary {
  readonly totalTests: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
  readonly errored: number
  readonly totalExecutions: number
  readonly totalLineRows: number
}

export interface TestCaseRow {
  readonly testId: string
  readonly outcome: 'passed' | 'failed' | 'skipped' | 'error'
  readonly durationUs: number
  readonly executions: number
  readonly lineCount: number
}

export interface LineMetricRow {
  readonly testId: string
  readonly documentId: string
  readonly path: string
  readonly line: number
  readonly executions: number
  readonly totalTimeUs: number
  readonly averageTimeUs: number
  readonly outcome: 'passed' | 'failed' | 'error'
}

export interface TestRunRecord {
  readonly schema: 'emerald-test-run/1'
  readonly runId: string
  readonly projectId: string
  readonly wikiId: string
  readonly profileId: string
  readonly runnerVersion: string
  readonly framework: string
  readonly debugSettings: DebugSettings
  readonly debugSettingsKey: string
  readonly startedAt: string
  readonly endedAt: string
  readonly durationUs: number
  readonly status: 'passed' | 'failed' | 'error' | 'aborted'
  readonly summary: TestRunSummary
  readonly tests: TestCaseRow[]
  readonly lines: LineMetricRow[]
  readonly samplingPrecision: { readonly kind: 'cpu-samples'; readonly intervalUs: number; readonly note: string }
}

export interface LatestTestRunView {
  readonly documentId: string
  readonly revision: number
  readonly mostRecent: true
  readonly debugSettingsKey: string
  readonly selection: { readonly endedAt: string; readonly runId: string; readonly profileId: string; readonly documentId: string }
  readonly record: TestRunRecord
}

const PRECISION_NOTE = 'Per-line times are sampled CPU time at samplingIntervalUs granularity, not exact wall-clock time.'

export function roundHalfUpAverage(totalTimeUs: number, executions: number): Outcome<number> {
  const ctx: CorrelationContext = { correlationId: 'test-metrics' }
  if (typeof totalTimeUs !== 'number' || !Number.isInteger(totalTimeUs) || totalTimeUs < 0) {
    return refuse('CoverageDataInvalid', ctx, { field: 'totalTimeUs', detail: 'totalTimeUs must be a non-negative integer' })
  }
  if (typeof executions !== 'number' || !Number.isInteger(executions) || executions < 1) {
    return refuse('CoverageDataInvalid', ctx, { field: 'executions', detail: 'executions must be a positive integer' })
  }
  if (!Number.isSafeInteger(totalTimeUs) || !Number.isSafeInteger(executions)) {
    return refuse('CoverageDataInvalid', ctx, { field: 'totalTimeUs', detail: 'unsafe integer' })
  }
  const num = BigInt(2) * BigInt(totalTimeUs) + BigInt(executions)
  const den = BigInt(2) * BigInt(executions)
  const result = num / den
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    return refuse('CoverageDataInvalid', ctx, { field: 'totalTimeUs', detail: 'average overflow' })
  }
  return ok(Number(result))
}

function nonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function validateRawRun(raw: unknown, snapshot: readonly SnapshotFileMeta[], ctx: CorrelationContext): Outcome<RawRunResult> {
  if (!isPlainObject(raw)) return refuse('CoverageDataInvalid', ctx, { field: '/run', detail: 'raw run result must be an object' })
  const allowed = new Set(['runToken', 'runnerVersion', 'framework', 'startedAt', 'endedAt', 'exitCode', 'timedOut', 'crashed', 'tests'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return refuse('CoverageDataInvalid', ctx, { field: `/run/${key}`, detail: 'unrecognized run field' })
  }
  for (const key of ['runToken', 'runnerVersion', 'framework', 'startedAt', 'endedAt', 'exitCode', 'timedOut', 'crashed', 'tests']) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) {
      return refuse('CoverageDataInvalid', ctx, { field: `/run/${key}`, detail: 'required run field missing' })
    }
  }
  if (typeof raw.runToken !== 'string' || raw.runToken.length === 0 || raw.runToken.length > 128) {
    return refuse('CoverageDataInvalid', ctx, { field: '/run/runToken' })
  }
  if (typeof raw.runnerVersion !== 'string' || raw.runnerVersion.length === 0 || raw.runnerVersion.length > 64) {
    return refuse('CoverageDataInvalid', ctx, { field: '/run/runnerVersion' })
  }
  if (typeof raw.framework !== 'string' || raw.framework.length === 0 || raw.framework.length > 64) {
    return refuse('CoverageDataInvalid', ctx, { field: '/run/framework' })
  }
  const started = validateIsoUtc(raw.startedAt, ctx, '/run/startedAt')
  if (!started.ok) return refuse('CoverageDataInvalid', ctx, { field: '/run/startedAt', detail: started.refusal.detail })
  const ended = validateIsoUtc(raw.endedAt, ctx, '/run/endedAt')
  if (!ended.ok) return refuse('CoverageDataInvalid', ctx, { field: '/run/endedAt', detail: ended.refusal.detail })
  if (Date.parse(ended.value) < Date.parse(started.value)) {
    return refuse('CoverageDataInvalid', ctx, { field: '/run/endedAt', detail: 'endedAt before startedAt' })
  }
  if (typeof raw.exitCode !== 'number' || !Number.isInteger(raw.exitCode)) {
    return refuse('CoverageDataInvalid', ctx, { field: '/run/exitCode' })
  }
  if (typeof raw.timedOut !== 'boolean' || typeof raw.crashed !== 'boolean') {
    return refuse('CoverageDataInvalid', ctx, { field: '/run', detail: 'timedOut/crashed must be boolean' })
  }
  if (raw.timedOut || raw.crashed) {
    return refuse('ProviderError', ctx, { field: '/run', detail: raw.timedOut ? 'test runner timed out' : 'test runner crashed' })
  }
  if (!Array.isArray(raw.tests)) return refuse('CoverageDataInvalid', ctx, { field: '/run/tests' })
  if (raw.tests.length > limitValue('MAX_TEST_EVENTS')) {
    return refuse('OversizeInput', ctx, { field: '/run/tests', detail: 'tests exceed MAX_TEST_EVENTS' })
  }
  const tests: RawRunnerTest[] = []
  const seen = new Set<string>()
  for (let i = 0; i < raw.tests.length; i += 1) {
    const t = raw.tests[i]
    if (!isPlainObject(t)) return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}` })
    const tAllowed = new Set(['testId', 'outcome', 'durationUs'])
    for (const k of Object.keys(t)) {
      if (!tAllowed.has(k)) return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}/${k}` })
    }
    if (typeof t.testId !== 'string' || t.testId.length === 0 || t.testId.length > 512) {
      return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}/testId` })
    }
    if (seen.has(t.testId)) return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}/testId`, detail: 'duplicate testId' })
    seen.add(t.testId)
    if (t.outcome !== 'passed' && t.outcome !== 'failed' && t.outcome !== 'skipped' && t.outcome !== 'error') {
      return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}/outcome` })
    }
    if (!nonNegativeInt(t.durationUs)) {
      return refuse('CoverageDataInvalid', ctx, { field: `/run/tests/${i}/durationUs` })
    }
    tests.push({ testId: t.testId, outcome: t.outcome, durationUs: t.durationUs })
  }
  void snapshot
  return ok({
    runToken: raw.runToken,
    runnerVersion: raw.runnerVersion,
    framework: raw.framework,
    startedAt: started.value,
    endedAt: ended.value,
    exitCode: raw.exitCode,
    timedOut: false,
    crashed: false,
    tests
  })
}

export function validateRawTrace(
  raw: unknown,
  run: RawRunResult,
  snapshot: readonly SnapshotFileMeta[],
  ctx: CorrelationContext
): Outcome<RawCoverageEvent[]> {
  if (!isPlainObject(raw)) return refuse('CoverageDataInvalid', ctx, { field: '/trace', detail: 'raw trace must be an object' })
  const allowed = new Set(['traceVersion', 'complete', 'events'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) return refuse('CoverageDataInvalid', ctx, { field: `/trace/${key}`, detail: 'unrecognized trace field' })
  }
  for (const key of ['traceVersion', 'complete', 'events']) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) {
      return refuse('CoverageDataInvalid', ctx, { field: `/trace/${key}`, detail: 'required trace field missing' })
    }
  }
  if (raw.traceVersion !== 1) return refuse('CoverageDataInvalid', ctx, { field: '/trace/traceVersion', detail: 'traceVersion must be 1' })
  if (raw.complete !== true) return refuse('CoverageDataInvalid', ctx, { field: '/trace/complete', detail: 'trace is truncated or incomplete' })
  if (!Array.isArray(raw.events)) return refuse('CoverageDataInvalid', ctx, { field: '/trace/events' })
  if (raw.events.length > limitValue('MAX_TEST_EVENTS')) {
    return refuse('OversizeInput', ctx, { field: '/trace/events', detail: 'events exceed MAX_TEST_EVENTS' })
  }
  const testOutcome = new Map(run.tests.map((t) => [t.testId, t.outcome]))
  const snapshotById = new Map(snapshot.map((s) => [s.documentId, s]))
  const seen = new Set<string>()
  const events: RawCoverageEvent[] = []
  for (let i = 0; i < raw.events.length; i += 1) {
    const e = raw.events[i]
    const prefix = `/trace/events/${i}`
    if (!isPlainObject(e)) return refuse('CoverageDataInvalid', ctx, { field: prefix })
    const eAllowed = new Set(['testId', 'documentId', 'line', 'executions', 'totalTimeUs'])
    for (const k of Object.keys(e)) {
      if (!eAllowed.has(k)) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/${k}` })
    }
    if (typeof e.testId !== 'string' || e.testId.length === 0 || e.testId.length > 512) {
      return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/testId` })
    }
    if (typeof e.documentId !== 'string' || e.documentId.length === 0 || e.documentId.length > 128) {
      return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/documentId` })
    }
    if (!nonNegativeInt(e.line) || e.line < 1) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/line` })
    if (!nonNegativeInt(e.executions)) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/executions` })
    if (!nonNegativeInt(e.totalTimeUs)) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/totalTimeUs` })
    const outcome = testOutcome.get(e.testId)
    if (outcome === undefined) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/testId`, detail: 'unknown testId' })
    if (outcome === 'skipped') return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/testId`, detail: 'skipped test must emit no line rows' })
    const file = snapshotById.get(e.documentId)
    if (!file) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/documentId`, detail: 'unknown snapshot documentId' })
    if (e.line > file.lineCount) return refuse('CoverageDataInvalid', ctx, { field: `${prefix}/line`, detail: 'line exceeds snapshot file lineCount' })
    const key = `${e.testId}:${e.documentId}:${e.line}`
    if (seen.has(key)) return refuse('CoverageDataInvalid', ctx, { field: prefix, detail: 'duplicate line row' })
    seen.add(key)
    if (e.executions === 0) continue
    events.push({ testId: e.testId, documentId: e.documentId, line: e.line, executions: e.executions, totalTimeUs: e.totalTimeUs })
  }
  if (events.length > limitValue('MAX_TEST_LINE_ROWS')) {
    return refuse('OversizeInput', ctx, { field: '/trace/events', detail: 'line rows exceed MAX_TEST_LINE_ROWS' })
  }
  return ok(events)
}

export function buildTestRunRecord(input: {
  readonly runId: string
  readonly projectId: string
  readonly wikiId: string
  readonly profile: RunnerProfile
  readonly raw: RawRunResult
  readonly events: readonly RawCoverageEvent[]
  readonly snapshot: readonly SnapshotFileMeta[]
  readonly clock: ClockPort
  readonly ctx: CorrelationContext
}): Outcome<TestRunRecord> {
  const { runId, projectId, wikiId, profile, raw, events, snapshot, ctx } = input
  try {
    if (raw.framework !== profile.framework || raw.runnerVersion !== profile.runnerVersion) {
      return refuse('CoverageDataInvalid', ctx, { field: '/run', detail: 'run metadata does not match operator profile' })
    }
    const startedMs = Date.parse(raw.startedAt)
    const endedMs = Date.parse(raw.endedAt)
    if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs) || endedMs < startedMs) {
      return refuse('CoverageDataInvalid', ctx, { field: '/run/endedAt' })
    }
    const durationUs = (endedMs - startedMs) * 1000
    if (!Number.isSafeInteger(durationUs)) return refuse('CoverageDataInvalid', ctx, { field: '/run/endedAt' })
    const snapshotById = new Map(snapshot.map((s) => [s.documentId, s]))
    const testsSorted = [...raw.tests].sort((a, b) => compareStrings(a.testId, b.testId))
    const outcomeById = new Map(testsSorted.map((t) => [t.testId, t.outcome]))
    const lines: LineMetricRow[] = []
    for (const e of events) {
      if (e.executions < 1) continue
      const file = snapshotById.get(e.documentId)
      if (!file) return refuse('CoverageDataInvalid', ctx, { field: '/trace', detail: 'unknown snapshot document' })
      if (e.line < 1 || e.line > file.lineCount) return refuse('CoverageDataInvalid', ctx, { field: '/trace', detail: 'line out of range' })
      const outcome = outcomeById.get(e.testId)
      if (outcome === undefined || outcome === 'skipped') return refuse('CoverageDataInvalid', ctx, { field: '/trace', detail: 'invalid test outcome for line row' })
      const avg = roundHalfUpAverage(e.totalTimeUs, e.executions)
      if (!avg.ok) return refuse(avg.refusal.name, ctx, { field: '/trace', detail: avg.refusal.detail })
      lines.push({
        testId: e.testId,
        documentId: e.documentId,
        path: file.path,
        line: e.line,
        executions: e.executions,
        totalTimeUs: e.totalTimeUs,
        averageTimeUs: avg.value,
        outcome
      })
    }
    lines.sort((a, b) => compareStrings(a.testId, b.testId) || compareStrings(a.path, b.path) || a.line - b.line)
    if (lines.length > limitValue('MAX_TEST_LINE_ROWS')) {
      return refuse('OversizeInput', ctx, { field: '/lines', detail: 'lines exceed MAX_TEST_LINE_ROWS' })
    }
    const tests: TestCaseRow[] = testsSorted.map((t) => {
      const own = lines.filter((l) => l.testId === t.testId)
      return {
        testId: t.testId,
        outcome: t.outcome,
        durationUs: t.durationUs,
        executions: own.reduce((sum, l) => sum + l.executions, 0),
        lineCount: own.length
      }
    })
    const summary: TestRunSummary = {
      totalTests: tests.length,
      passed: tests.filter((t) => t.outcome === 'passed').length,
      failed: tests.filter((t) => t.outcome === 'failed').length,
      skipped: tests.filter((t) => t.outcome === 'skipped').length,
      errored: tests.filter((t) => t.outcome === 'error').length,
      totalExecutions: tests.reduce((sum, t) => sum + t.executions, 0),
      totalLineRows: lines.length
    }
    const status: TestRunRecord['status'] = summary.errored > 0 ? 'error' : summary.failed > 0 ? 'failed' : 'passed'
    const settings = validateDebugSettings(profile.debugSettings, ctx)
    if (!settings.ok) return settings
    return ok({
      schema: 'emerald-test-run/1',
      runId,
      projectId,
      wikiId,
      profileId: profile.profileId,
      runnerVersion: raw.runnerVersion,
      framework: raw.framework,
      debugSettings: settings.value,
      debugSettingsKey: computeDebugSettingsKey(settings.value),
      startedAt: raw.startedAt,
      endedAt: raw.endedAt,
      durationUs,
      status,
      summary,
      tests,
      lines,
      samplingPrecision: {
        kind: 'cpu-samples',
        intervalUs: settings.value.samplingIntervalUs,
        note: PRECISION_NOTE
      }
    })
  } catch {
    return refuse('CoverageDataInvalid', ctx, { detail: 'record construction failed' })
  }
}

function validateRecordShape(value: unknown, ctx: CorrelationContext): Outcome<TestRunRecord> {
  if (!isPlainObject(value)) return refuse('CoverageDataInvalid', ctx, { field: '/record', detail: 'record must be object' })
  const keys = ['schema', 'runId', 'projectId', 'wikiId', 'profileId', 'runnerVersion', 'framework', 'debugSettings', 'debugSettingsKey', 'startedAt', 'endedAt', 'durationUs', 'status', 'summary', 'tests', 'lines', 'samplingPrecision']
  const allowed = new Set(keys)
  for (const key of Object.keys(value)) if (!allowed.has(key)) return refuse('CoverageDataInvalid', ctx, { field: `/record/${key}` })
  if (Object.prototype.hasOwnProperty.call(value, 'schema') && value.schema !== 'emerald-test-run/1') {
    return refuse('SchemaMismatch', ctx, { subject: 'emerald-test-run/1', field: '/schema' })
  }
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(value, key)) return refuse('CoverageDataInvalid', ctx, { field: `/record/${key}` })
  const settings = validateDebugSettings(value.debugSettings, ctx)
  if (!settings.ok) return refuse('CoverageDataInvalid', ctx, { field: '/debugSettings', detail: settings.refusal.detail })
  if (value.debugSettingsKey !== computeDebugSettingsKey(settings.value)) return refuse('CoverageDataInvalid', ctx, { field: '/debugSettingsKey', detail: 'hash mismatch' })
  if (typeof value.runId !== 'string' || value.runId.length === 0 || value.runId.length > 128) return refuse('CoverageDataInvalid', ctx, { field: '/runId' })
  if (typeof value.projectId !== 'string' || value.projectId.length === 0) return refuse('CoverageDataInvalid', ctx, { field: '/projectId' })
  if (typeof value.wikiId !== 'string' || value.wikiId.length === 0) return refuse('CoverageDataInvalid', ctx, { field: '/wikiId' })
  if (typeof value.profileId !== 'string' || value.profileId.length === 0 || value.profileId.length > 128) return refuse('CoverageDataInvalid', ctx, { field: '/profileId' })
  if (typeof value.runnerVersion !== 'string' || typeof value.framework !== 'string') return refuse('CoverageDataInvalid', ctx, { field: '/framework' })
  const started = validateIsoUtc(value.startedAt, ctx, '/startedAt')
  if (!started.ok) return refuse('CoverageDataInvalid', ctx, { field: '/startedAt' })
  const ended = validateIsoUtc(value.endedAt, ctx, '/endedAt')
  if (!ended.ok) return refuse('CoverageDataInvalid', ctx, { field: '/endedAt' })
  if (Date.parse(ended.value) < Date.parse(started.value)) return refuse('CoverageDataInvalid', ctx, { field: '/endedAt' })
  if (!nonNegativeInt(value.durationUs)) return refuse('CoverageDataInvalid', ctx, { field: '/durationUs' })
  if (!['passed', 'failed', 'error', 'aborted'].includes(value.status as string)) return refuse('CoverageDataInvalid', ctx, { field: '/status' })
  if (!Array.isArray(value.tests) || value.tests.length > limitValue('MAX_TEST_EVENTS')) return refuse('CoverageDataInvalid', ctx, { field: '/tests' })
  if (!Array.isArray(value.lines) || value.lines.length > limitValue('MAX_TEST_LINE_ROWS')) return refuse('OversizeInput', ctx, { field: '/lines', detail: 'lines exceed MAX_TEST_LINE_ROWS' })
  const tests: TestCaseRow[] = []
  const outcomeById = new Map<string, string>()
  for (let i = 0; i < value.tests.length; i += 1) {
    const t = value.tests[i]
    if (!isPlainObject(t) || Object.keys(t).some((k) => !new Set(['testId', 'outcome', 'durationUs', 'executions', 'lineCount']).has(k)) || typeof t.testId !== 'string' || t.testId.length === 0 || t.testId.length > 512 ||
        !['passed', 'failed', 'skipped', 'error'].includes(t.outcome as string) ||
        !nonNegativeInt(t.durationUs) || !nonNegativeInt(t.executions) || !nonNegativeInt(t.lineCount)) {
      return refuse('CoverageDataInvalid', ctx, { field: `/tests/${i}` })
    }
    if (outcomeById.has(t.testId)) return refuse('CoverageDataInvalid', ctx, { field: `/tests/${i}/testId`, detail: 'duplicate testId' })
    if (i > 0 && (tests[i - 1]!.testId > t.testId)) return refuse('CoverageDataInvalid', ctx, { field: '/tests', detail: 'tests not sorted' })
    outcomeById.set(t.testId, t.outcome as string)
    tests.push({ testId: t.testId, outcome: t.outcome as TestCaseRow['outcome'], durationUs: t.durationUs, executions: t.executions, lineCount: t.lineCount })
  }
  const lines: LineMetricRow[] = []
  const seenLine = new Set<string>()
  for (let i = 0; i < value.lines.length; i += 1) {
    const l = value.lines[i]
    const lAllowed = new Set(['testId', 'documentId', 'path', 'line', 'executions', 'totalTimeUs', 'averageTimeUs', 'outcome'])
    if (!isPlainObject(l) || Object.keys(l).some((k) => !lAllowed.has(k)) || typeof l.testId !== 'string' || l.testId.length === 0 || l.testId.length > 512 || typeof l.documentId !== 'string' || l.documentId.length === 0 || l.documentId.length > 128 || typeof l.path !== 'string' || l.path.length === 0 || !validateProjectPath(l.path, ctx).ok ||
        !nonNegativeInt(l.line) || l.line < 1 || !nonNegativeInt(l.executions) || l.executions < 1 ||
        !nonNegativeInt(l.totalTimeUs) || !nonNegativeInt(l.averageTimeUs) ||
        !['passed', 'failed', 'error'].includes(l.outcome as string)) {
      return refuse('CoverageDataInvalid', ctx, { field: `/lines/${i}` })
    }
    const testOutcome = outcomeById.get(l.testId)
    if (testOutcome === undefined || testOutcome === 'skipped' || testOutcome !== l.outcome) {
      return refuse('CoverageDataInvalid', ctx, { field: `/lines/${i}/outcome`, detail: 'line outcome does not match test outcome' })
    }
    const avg = roundHalfUpAverage(l.totalTimeUs, l.executions)
    if (!avg.ok || avg.value !== l.averageTimeUs) return refuse('CoverageDataInvalid', ctx, { field: `/lines/${i}/averageTimeUs` })
    const key = `${l.testId}:${l.documentId}:${l.line}`
    if (seenLine.has(key)) return refuse('CoverageDataInvalid', ctx, { field: `/lines/${i}`, detail: 'duplicate line row' })
    seenLine.add(key)
    if (i > 0) {
      const prev = lines[i - 1]!
      if (compareStrings(prev.testId, l.testId) > 0 ||
          (prev.testId === l.testId && compareStrings(prev.path, l.path) > 0) ||
          (prev.testId === l.testId && prev.path === l.path && prev.line > l.line)) {
        return refuse('CoverageDataInvalid', ctx, { field: '/lines', detail: 'lines not sorted' })
      }
    }
    lines.push({
      testId: l.testId, documentId: l.documentId, path: l.path, line: l.line,
      executions: l.executions, totalTimeUs: l.totalTimeUs, averageTimeUs: l.averageTimeUs,
      outcome: l.outcome as LineMetricRow['outcome']
    })
  }
  // Aggregates and summary consistency
  for (const t of tests) {
    const own = lines.filter((l) => l.testId === t.testId)
    if (own.length !== t.lineCount || own.reduce((n, l) => n + l.executions, 0) !== t.executions) {
      return refuse('CoverageDataInvalid', ctx, { field: `/tests/${t.testId}`, detail: 'test aggregates inconsistent' })
    }
  }
  if (!isPlainObject(value.summary)) return refuse('CoverageDataInvalid', ctx, { field: '/summary' })
  const s = value.summary
  const expected = {
    totalTests: tests.length,
    passed: tests.filter((t) => t.outcome === 'passed').length,
    failed: tests.filter((t) => t.outcome === 'failed').length,
    skipped: tests.filter((t) => t.outcome === 'skipped').length,
    errored: tests.filter((t) => t.outcome === 'error').length,
    totalExecutions: tests.reduce((n, t) => n + t.executions, 0),
    totalLineRows: lines.length
  }
  if (Object.keys(s).some((k) => !(k in expected))) return refuse('CoverageDataInvalid', ctx, { field: '/summary', detail: 'summary has extra keys' })
  for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
    if (s[key] !== expected[key]) return refuse('CoverageDataInvalid', ctx, { field: `/summary/${key}`, detail: 'summary inconsistent' })
  }
  const expectedStatus = expected.errored > 0 ? 'error' : expected.failed > 0 ? 'failed' : 'passed'
  if (value.status !== expectedStatus) return refuse('CoverageDataInvalid', ctx, { field: '/status', detail: 'status inconsistent with test outcomes' })
  if (!isPlainObject(value.samplingPrecision) || Object.keys(value.samplingPrecision).some((k) => !['kind', 'intervalUs', 'note'].includes(k)) || value.samplingPrecision.kind !== 'cpu-samples' ||
      value.samplingPrecision.intervalUs !== settings.value.samplingIntervalUs ||
      typeof value.samplingPrecision.note !== 'string' || value.samplingPrecision.note.length === 0) {
    return refuse('CoverageDataInvalid', ctx, { field: '/samplingPrecision' })
  }
  const record: TestRunRecord = {
    schema: 'emerald-test-run/1',
    runId: value.runId, projectId: value.projectId, wikiId: value.wikiId, profileId: value.profileId,
    runnerVersion: value.runnerVersion, framework: value.framework,
    debugSettings: settings.value, debugSettingsKey: value.debugSettingsKey as string,
    startedAt: started.value, endedAt: ended.value, durationUs: value.durationUs,
    status: value.status as TestRunRecord['status'],
    summary: expected, tests, lines,
    samplingPrecision: {
      kind: 'cpu-samples',
      intervalUs: value.samplingPrecision.intervalUs as number,
      note: value.samplingPrecision.note
    }
  }
  return ok(record)
}

export function parseStoredRecord(payload: string, ctx: CorrelationContext): Outcome<TestRunRecord> {
  if (typeof payload !== 'string') return refuse('CoverageDataInvalid', ctx, { field: '/payload', detail: 'stored payload must be string' })
  if (Buffer.byteLength(payload, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
    return refuse('OversizeInput', ctx, { field: '/payload', detail: 'stored payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
  }
  let parsed: unknown
  try {
    parsed = parseJsonStrict(payload, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: '' })
  } catch (err) {
    if (err instanceof CanonicalJsonError && /forbidden|duplicate|lone surrogate/i.test(err.message)) {
      return refuse('InvalidArgument', ctx, { field: '/payload', detail: 'stored payload contains forbidden or duplicate keys' })
    }
    return refuse('CoverageDataInvalid', ctx, { field: '/payload', detail: 'stored payload is not valid canonical JSON' })
  }
  return validateRecordShape(parsed, ctx)
}

export function selectMostRecentRun(
  records: ReadonlyArray<{ readonly documentId: string; readonly revision: number; readonly record: TestRunRecord }>,
  profileId?: string
): Outcome<LatestTestRunView> {
  const ctx: CorrelationContext = { correlationId: 'test-latest' }
  const eligible = records.filter((r) => isSufficientDebugSettings(r.record.debugSettings) && (profileId === undefined || r.record.profileId === profileId))
  if (eligible.length === 0) return refuse('TestRunNotFound', ctx, { subject: 'test-run', detail: 'no matching test run found' })
  eligible.sort((a, b) =>
    (Date.parse(b.record.endedAt) - Date.parse(a.record.endedAt)) ||
    compareStrings(b.record.runId, a.record.runId) ||
    compareStrings(b.documentId, a.documentId))
  const best = eligible[0]!
  return ok({
    documentId: best.documentId,
    revision: best.revision,
    mostRecent: true,
    debugSettingsKey: best.record.debugSettingsKey,
    selection: {
      endedAt: best.record.endedAt,
      runId: best.record.runId,
      profileId: best.record.profileId,
      documentId: best.documentId
    },
    record: best.record
  })
}

void createHash
void canonicalJsonString
