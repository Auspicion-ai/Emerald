import { limitValue } from '../../shared/emerald/canonical.js'
import type { Outcome } from '../../shared/emerald/result.js'
import type { ClockPort } from '../../shared/emerald/result.js'
import { ok, refuse } from '../../shared/emerald/result.js'
import { authorRefactorPane, type RefactorPaneState } from './pane.js'
import { authorDiffStage, type DiffStageInput } from './diff-stage.js'
import type { ProvidentForest } from './forest.js'
import type { CascadePreview } from './plan.js'
import type { EventBus } from './events.js'

export interface RefactorRenderPipeline {
  pane(id: string): { author(forest: ProvidentForest): unknown }
  stage(id?: string): { author(forest: ProvidentForest): unknown }
}

export interface RefactorClientDeps {
  readonly render: RefactorRenderPipeline
  readonly events?: EventBus
  readonly clock: ClockPort
  readonly logger?: { write(record: unknown): void }
  readonly faults?: { readonly uiRender?: (nodeId: string, space: 'pane' | 'stage') => string | boolean | void }
}

export class EmeraldRefactorClient {
  private readonly deps: RefactorClientDeps
  private preview: CascadePreview | null = null
  private state: RefactorPaneState = { status: 'idle' }
  private lastPane: ProvidentForest | undefined
  private lastDiff: ProvidentForest | undefined

  constructor(deps: RefactorClientDeps) { this.deps = deps }

  getLastPaneForest(): ProvidentForest | undefined { return this.lastPane }
  getLastDiffForest(): ProvidentForest | undefined { return this.lastDiff }
  getState(): RefactorPaneState { return this.state }

  setPreview(preview: CascadePreview | null): Outcome<ProvidentForest> {
    this.preview = preview
    this.state = preview ? { status: 'ready', previewToken: preview.previewToken } : { status: 'idle' }
    const forest = authorRefactorPane(this.preview, this.state)
    return this.authorPane('pane-emerald-refactor', forest)
  }

  cancel(): Outcome<ProvidentForest> {
    this.preview = null
    this.state = { status: 'idle' }
    const forest = authorRefactorPane(null, this.state)
    return this.authorPane('pane-emerald-refactor', forest)
  }

  markStaged(reviewId: string): Outcome<ProvidentForest> {
    this.state = { ...this.state, status: 'staged', reviewId }
    const forest = authorRefactorPane(this.preview, this.state)
    return this.authorPane('pane-emerald-refactor', forest)
  }

  markApplied(): Outcome<ProvidentForest> {
    this.state = { ...this.state, status: 'applied' }
    this.preview = null
    const forest = authorRefactorPane(null, this.state)
    return this.authorPane('pane-emerald-refactor', forest)
  }

  private authorPane(id: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    const ctx = { correlationId: `refactor-render-${Date.now()}` }
    const nodeId = forest[0]?.css?.id ?? id
    const fault = this.deps.faults?.uiRender?.(nodeId, 'pane')
    if (typeof fault === 'string' || fault === true) {
      const reason = typeof fault === 'string' ? fault : 'render-node-addressable'
      const name = reason === 'render-foreign' || reason === 'render-target-unknown' ? 'InvalidState' : 'InvalidArgument'
      const out = refuse(name, ctx, { subject: nodeId, field: 'render', detail: reason })
      try { this.deps.logger?.write({ level: 'warn', subsystem: 'editor-ui', event: 'render', operation: 'render', refusal: name, correlationId: ctx.correlationId, at: this.deps.clock.now(), subject: nodeId, detail: reason }) } catch { /* ignore */ }
      return out
    }
    try {
      this.deps.render.pane(id).author(forest)
      this.lastPane = forest
      return ok(forest)
    } catch {
      const out = refuse('InvalidState', ctx, { subject: nodeId, field: 'render', detail: 'render failed' })
      return out
    }
  }

  renderDiff(input: DiffStageInput): Outcome<ProvidentForest> {
    const forest = authorDiffStage(input)
    try {
      this.deps.render.stage('stage-emerald-diff').author(forest)
      this.lastDiff = forest
      return ok(forest)
    } catch {
      return refuse('InvalidState', { correlationId: 'refactor-render-diff' }, { subject: 'stage-emerald-diff', field: 'render' })
    }
  }
}

void limitValue
