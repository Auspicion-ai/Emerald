import type { Outcome, Refusal } from '../../shared/emerald/result.js'
import { ok, refuse } from '../../shared/emerald/result.js'
import type { LatestTestRunView } from './metrics.js'
import type { ProvidentForest } from './forest.js'
import { authorTestPane, authorProblemPane } from './panes.js'
import type { ClockPort } from '../../shared/emerald/result.js'

export interface TestsRenderPipeline {
  pane(id: string): { author(forest: ProvidentForest): unknown }
}

export interface TestsClientDeps {
  readonly render: TestsRenderPipeline
  readonly call?: (tool: string, args?: unknown) => Promise<unknown> | unknown
  readonly events?: { on?(name: string, fn: (p: unknown) => unknown): unknown; emit?(name: string, data: unknown, opts?: unknown): unknown }
  readonly clock: ClockPort
  readonly logger?: { write(record: unknown): void }
  readonly faults?: { readonly uiRender?: (nodeId: string, space: 'pane') => string | boolean | void }
}

export function testsRenderRefusalName(reason: unknown): 'InvalidState' | 'InvalidArgument' {
  const text = typeof reason === 'string' ? reason : ''
  if (text === 'render-node-addressable' || /duplicate/i.test(text)) return 'InvalidArgument'
  return 'InvalidState'
}

export class EmeraldTestsClient {
  private readonly deps: TestsClientDeps
  private view: LatestTestRunView | null = null
  private refusal: Refusal | null = null
  private busy = false
  private lastTestsPane: ProvidentForest | undefined
  private lastProblemPane: ProvidentForest | undefined

  constructor(deps: TestsClientDeps) {
    this.deps = deps
    try {
      deps.events?.on?.('emerald.tests.completed', () => { void this.refreshLatest() })
    } catch { /* ignore */ }
  }

  getLastTestsPane(): ProvidentForest | undefined { return this.lastTestsPane }
  getLastProblemPane(): ProvidentForest | undefined { return this.lastProblemPane }
  getView(): LatestTestRunView | null { return this.view }
  getRefusal(): Refusal | null { return this.refusal }

  private authorPane(id: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    const ctx = { correlationId: 'tests-client-render' }
    const nodeId = forest[0]?.css?.id ?? id
    const injected = this.deps.faults?.uiRender?.(nodeId, 'pane')
    if (typeof injected === 'string' || injected === true) {
      const reason = typeof injected === 'string' ? injected : 'render-node-addressable'
      const name = testsRenderRefusalName(reason)
      const out = refuse(name, ctx, { subject: nodeId, field: 'render', detail: reason })
      try {
        this.deps.logger?.write({
          level: 'warn', subsystem: 'test-instrumentation', event: 'tests.render', operation: 'render',
          refusal: name, correlationId: ctx.correlationId, at: this.deps.clock.now(), subject: nodeId, detail: reason
        })
      } catch { /* ignore */ }
      return out
    }
    try {
      const answer = this.deps.render.pane(id).author(forest)
      if (answer && typeof answer === 'object') {
        const a = answer as { status?: unknown; reason?: unknown; ok?: unknown; refusal?: { name?: unknown } }
        if (a.status === 'rejected' || a.status === 'refused' || a.status === 'error' || a.ok === false) {
          const reason = typeof a.reason === 'string' ? a.reason : typeof a.refusal?.name === 'string' ? a.refusal.name : 'render-target-unknown'
          const name = testsRenderRefusalName(reason)
          const out = refuse(name, ctx, { subject: nodeId, field: 'render', detail: reason })
          try {
            this.deps.logger?.write({
              level: 'warn', subsystem: 'test-instrumentation', event: 'tests.render', operation: 'render',
              refusal: name, correlationId: ctx.correlationId, at: this.deps.clock.now(), subject: nodeId, detail: reason
            })
          } catch { /* ignore */ }
          return out
        }
      }
      return ok(forest)
    } catch {
      return refuse('InvalidState', ctx, { subject: nodeId, field: 'render', detail: 'render failed' })
    }
  }

  renderTestsPane(): Outcome<ProvidentForest> {
    const forest = authorTestPane(this.view, this.busy)
    const out = this.authorPane('pane-emerald-tests', forest)
    if (out.ok) this.lastTestsPane = forest
    return out
  }

  renderProblemsPane(): Outcome<ProvidentForest> {
    const forest = authorProblemPane(this.view, this.refusal)
    const out = this.authorPane('pane-emerald-problems', forest)
    if (out.ok) this.lastProblemPane = forest
    return out
  }

  async runTests(projectId: string, profileId: string): Promise<Outcome<LatestTestRunView | null>> {
    this.busy = true
    this.refusal = null
    try {
      const result = await Promise.resolve(this.deps.call?.('emerald.tests.run', { projectId, profileId }))
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        this.refusal = (result as { refusal: Refusal }).refusal
        this.busy = false
        this.renderTestsPane()
        this.renderProblemsPane()
        return { ok: false, refusal: this.refusal }
      }
      return await this.refreshLatest(projectId, profileId)
    } catch {
      this.busy = false
      return refuse('InternalError', { correlationId: 'tests-client-run' }, { detail: 'tests run call failed' })
    } finally {
      this.busy = false
      this.renderTestsPane()
    }
  }

  async refreshLatest(projectId?: string, profileId?: string): Promise<Outcome<LatestTestRunView | null>> {
    if (!this.deps.call) return ok(null)
    try {
      const result = await Promise.resolve(this.deps.call('emerald.tests.latest', { ...(projectId !== undefined ? { projectId } : {}), ...(profileId !== undefined ? { profileId } : {}) }))
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === true) {
        this.view = (result as { value: LatestTestRunView }).value
        this.refusal = null
      } else if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        this.refusal = (result as { refusal: Refusal }).refusal
      }
      this.renderTestsPane()
      this.renderProblemsPane()
      return result && typeof result === 'object' && (result as { ok?: unknown }).ok === true
        ? ok(this.view)
        : result && typeof result === 'object' && (result as { ok?: unknown }).ok === false
          ? { ok: false, refusal: (result as { refusal: Refusal }).refusal }
          : ok(null)
    } catch {
      return refuse('InternalError', { correlationId: 'tests-client-latest' }, { detail: 'latest call failed' })
    }
  }
}

export function createTestsClient(deps: TestsClientDeps): EmeraldTestsClient { return new EmeraldTestsClient(deps) }
