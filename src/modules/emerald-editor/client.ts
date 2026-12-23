import { limitValue } from '../../shared/emerald/canonical.js'
import { emitRefusal, type LogSink } from '../../shared/emerald/log.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdKind, type IdPort, type Outcome } from '../../shared/emerald/result.js'
import { isPlainObject, validateProjectPath } from '../../shared/emerald/validate.js'
import { validateReviewFilter, type ReviewFilter } from '../../shared/emerald/review.js'
import { addDraftOperation, applyEditOperations, makeDraft, type EditOperation, type EditorDraft } from './draft.js'
import { forestNodeIds, type ProvidentForest, type ProvidentNode } from './forest.js'
import { authorReviewPane, type ReviewPaneInput } from './review-pane.js'
import { authorReviewHighlights, authorEditorStage, type EditorStageInput, type ReviewHighlightInput } from './stage.js'
import { authorExplorerPane, authorSymbolsPane, type ExplorerInput, type SymbolsInput } from './panes.js'
import { buildViewport, type EditorLine } from './view-model.js'
import { isLogSink, type EventBus, type RefusalLogger } from './events.js'
import type { ReviewListSnapshot } from './review-filter.js'

export function mapRenderRefusal(reason: unknown): 'InvalidState' | 'InvalidArgument' {
  const text = typeof reason === 'string' ? reason : ''
  if (text === 'render-node-addressable' || /duplicate/i.test(text)) return 'InvalidArgument'
  if (text === 'render-foreign' || text === 'render-target-unknown') return 'InvalidState'
  return 'InvalidState'
}

export interface RenderSpaceHandle {
  author(forest: ProvidentForest): unknown
}

export interface ClientRenderPipeline {
  pane(id: string): RenderSpaceHandle
  stage(id?: string): RenderSpaceHandle
  mount?(id: string, forest: ProvidentForest): unknown
  withdraw?(id: string): unknown
}

export interface ClientCallApi {
  (tool: string, args?: unknown): Promise<unknown> | unknown
}

export interface ClientTabsApi {
  open?(template: string, opts?: unknown): Promise<unknown> | unknown
  focus?(id: string): Promise<unknown> | unknown
}

export interface ClientNodeApi {
  (descriptor: Record<string, unknown>): unknown
}

export interface EmeraldEditorClientDeps {
  readonly render: ClientRenderPipeline
  readonly tabs?: ClientTabsApi
  readonly call?: ClientCallApi
  readonly events?: EventBus
  readonly action?: (name: string, fn: (value?: unknown) => unknown) => unknown
  readonly node?: ClientNodeApi
  readonly logger?: RefusalLogger
  readonly clock: ClockPort
  readonly ids?: IdPort
  readonly faults?: {
    readonly uiRender?: (nodeId: string, space: 'pane' | 'stage' | 'highlight', id: string) => string | boolean | void
  }
  readonly persistDraft?: (draft: EditorDraft) => unknown | Promise<unknown>
}

export interface ClientDocument {
  readonly documentId: string
  readonly path: string
  readonly revision: number
  readonly language: string
  readonly baseLines: readonly string[]
  readonly draft: EditorDraft
}

const FALLBACK_CLOCK: ClockPort = { now: () => '1970-01-01T00:00:00.000Z' }

function isLog(logger: RefusalLogger | undefined): LogSink | undefined {
  return logger && isLogSink(logger) ? logger : undefined
}

export class EmeraldEditorClient {
  private readonly deps: EmeraldEditorClientDeps
  private readonly sink: LogSink | undefined
  private lastStageForest: ProvidentForest | undefined
  private lastPaneForests = new Map<string, ProvidentForest>()
  private lastReviewPaneForest: ProvidentForest | undefined
  private activeDocument: ClientDocument | undefined
  private viewport = { start: 1, end: limitValue('MAX_EDITOR_VIEWPORT_LINES') }
  private reviewFilter: ReviewFilter = {}
  private reviewSnapshot: ReviewListSnapshot = { rows: [], matchCount: 0, chips: [], zeroMatches: true }
  private pageId = 'stage-emerald-editor'

  constructor(deps: EmeraldEditorClientDeps) {
    this.deps = deps
    this.sink = isLog(deps.logger)
  }

  getLastStageForest(): ProvidentForest | undefined { return this.lastStageForest }
  getLastPaneForest(id: string): ProvidentForest | undefined { return this.lastPaneForests.get(id) }
  getLastReviewPaneForest(): ProvidentForest | undefined { return this.lastReviewPaneForest }
  getActiveDocument(): ClientDocument | undefined { return this.activeDocument }

  private now(): string {
    try { return this.deps.clock.now() } catch { return FALLBACK_CLOCK.now() }
  }

  private operationCorrelation(): string {
    try {
      if (this.deps.ids && typeof this.deps.ids.mint === 'function') {
        return this.deps.ids.mint('correlation')
      }
    } catch {
      /* fall through */
    }
    return 'editor-render'
  }

  private context(correlationId?: string): CorrelationContext {
    return { correlationId: correlationId ?? this.operationCorrelation() }
  }

  private logRenderRefusal(refusal: { readonly name: Parameters<typeof refuse>[0]; readonly correlationId: string; readonly subject?: string; readonly detail?: string }, nodeId: string): void {
    if (!this.sink) return
    emitRefusal(this.sink, 'editor-ui', 'render', 'render', refusal as never, this.deps.clock, { subject: nodeId })
  }

  private authorSpace(space: 'pane' | 'stage', id: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    const ctx = this.context()
    const rootId = forest[0]?.css?.id ?? forestNodeIds(forest)[0] ?? id
    const injected = this.deps.faults?.uiRender?.(rootId, space, id)
    if (typeof injected === 'string' && injected.length > 0) {
      const canonical = mapRenderRefusal(injected)
      const out = refuse(canonical, ctx, { subject: rootId, field: 'render', detail: injected })
      this.logRenderRefusal(out.refusal, rootId)
      return out
    }
    if (injected === true) {
      const canonical = mapRenderRefusal('render-node-addressable')
      const out = refuse(canonical, ctx, { subject: rootId, field: 'render', detail: 'ui.render fault injected' })
      this.logRenderRefusal(out.refusal, rootId)
      return out
    }
    let reason: string | undefined
    let threw = false
    try {
      const handle = space === 'pane' ? this.deps.render.pane(id) : this.deps.render.stage(id || undefined)
      const answer = handle.author(forest)
      if (isPlainObject(answer)) {
        const status = (answer as { status?: unknown }).status
        if (status === 'rejected' || status === 'refused' || status === 'error') {
          const raw = (answer as { reason?: unknown; refusal?: unknown }).reason ?? (answer as { refusal?: { name?: unknown } }).refusal
          reason = typeof raw === 'string' ? raw : isPlainObject(raw) && typeof raw.name === 'string' ? raw.name : 'render-target-unknown'
        }
        if ((answer as { ok?: unknown }).ok === false) {
          const r = (answer as { refusal?: { detail?: unknown; name?: unknown }; reason?: unknown })
          reason = typeof r.reason === 'string' ? r.reason : typeof r.refusal?.name === 'string' ? r.refusal.name : 'render-target-unknown'
        }
      }
    } catch (err) {
      threw = true
      reason = err instanceof Error ? err.message : 'render-target-unknown'
    }
    if (threw || reason !== undefined) {
      const canonical = mapRenderRefusal(reason)
      const out = refuse(canonical, ctx, { subject: rootId, field: 'render', detail: reason ?? 'render failed' })
      this.logRenderRefusal(out.refusal, rootId)
      return out
    }
    if (space === 'stage') {
      this.lastStageForest = forest
      if (typeof this.deps.node === 'function') {
        try {
          this.deps.node({ kind: 'stage', module: 'emerald-editor', template: 'editor', nodeId: rootId, pageId: id || undefined })
        } catch {
          /* descriptor capture is foundation-owned; never throw */
        }
      }
    } else {
      this.lastPaneForests.set(id, forest)
    }
    return ok(forest)
  }

  renderStage(input: EditorStageInput, pageId?: string): Outcome<ProvidentForest> {
    const id = pageId ?? input.pageId ?? this.pageId
    const forest = authorEditorStage({ ...input, pageId: id })
    const result = this.authorSpace('stage', id, forest)
    if (result.ok) this.pageId = id
    return result
  }

  renderPane(paneId: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    return this.authorSpace('pane', paneId, forest)
  }

  renderReviewPane(input: ReviewPaneInput): Outcome<ProvidentForest> {
    const forest = authorReviewPane(input)
    const result = this.authorSpace('pane', 'pane-emerald-review', forest)
    if (result.ok) this.lastReviewPaneForest = forest
    return result
  }

  renderExplorer(input: ExplorerInput): Outcome<ProvidentForest> {
    return this.renderPane('pane-emerald-explorer', authorExplorerPane(input))
  }

  renderSymbols(input: SymbolsInput): Outcome<ProvidentForest> {
    return this.renderPane('pane-emerald-symbols', authorSymbolsPane(input))
  }

  renderHighlights(input: ReviewHighlightInput): Outcome<ProvidentForest> {
    const forest = authorReviewHighlights(input)
    if (forest.length === 0) return ok(forest)
    const id = input.openDocumentId ?? input.documentId ?? 'stage-emerald-editor'
    const rootId = forest[0]?.css?.id ?? 'emerald-review-highlight-1'
    const injected = this.deps.faults?.uiRender?.(rootId, 'highlight', id)
    if (typeof injected === 'string' || injected === true) {
      const reason = typeof injected === 'string' ? injected : 'render-node-addressable'
      const ctx = this.context()
      const out = refuse(mapRenderRefusal(reason), ctx, { subject: rootId, field: 'render', detail: reason })
      this.logRenderRefusal(out.refusal, rootId)
      return out
    }
    return ok(forest)
  }

  openDocument(input: {
    readonly documentId: string
    readonly path: string
    readonly revision: number
    readonly language: string
    readonly baseLines: readonly string[]
  }): Outcome<ClientDocument> {
    const ctx = this.context()
    if (typeof input?.documentId !== 'string' || input.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: '/documentId' })
    const path = validateProjectPath(input.path, ctx)
    if (!path.ok) return path
    if (!Number.isInteger(input.revision) || input.revision < 0) return refuse('InvalidArgument', ctx, { field: '/revision' })
    if (!Array.isArray(input.baseLines)) return refuse('InvalidArgument', ctx, { field: '/baseLines' })
    if (input.baseLines.length > limitValue('MAX_EDITOR_BUFFER_LINES')) {
      return refuse('OversizeInput', ctx, { field: '/baseLines', detail: 'baseLines exceeds MAX_EDITOR_BUFFER_LINES' })
    }
    const draft = makeDraft({
      documentId: input.documentId,
      path: path.value,
      baseRevision: input.revision,
      baseLines: input.baseLines,
      state: 'clean'
    })
    const doc: ClientDocument = {
      documentId: input.documentId,
      path: path.value,
      revision: input.revision,
      language: input.language ?? 'typescript',
      baseLines: [...input.baseLines],
      draft
    }
    this.activeDocument = doc
    this.viewport = { start: 1, end: Math.max(1, Math.min(input.baseLines.length, limitValue('MAX_EDITOR_VIEWPORT_LINES'))) }
    return ok(doc)
  }

  private currentLines(draft?: EditorDraft): string[] {
    if (!draft) return []
    const applied = applyEditOperations(draft.baseLines, draft.operations)
    return applied.ok ? applied.value : [...draft.baseLines]
  }

  private linesToEditorLines(texts: readonly string[]): EditorLine[] {
    return texts.map((text, i) => ({
      line: i + 1,
      text,
      blockId: null,
      declarationIds: [],
      invocationIds: []
    }))
  }

  private reauthorStage(): Outcome<ProvidentForest> {
    const doc = this.activeDocument
    if (!doc) return refuse('InvalidState', this.context(), { field: 'activeDocument', detail: 'no active document' })
    const lines = this.linesToEditorLines(this.currentLines(doc.draft))
    const total = lines.length
    const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
    const start = Math.min(Math.max(1, this.viewport.start), Math.max(1, total))
    const end = Math.min(Math.max(start, this.viewport.end), Math.max(start, Math.min(total, start + cap - 1)))
    const vp = total > 0
      ? buildViewport(lines, undefined, start, end, this.context())
      : ok({ start: 1, end: 0, total: 0, lines: [], hasMore: false })
    if (!vp.ok) return vp
    this.viewport = { start: vp.value.start, end: vp.value.end }
    return this.renderStage({
      pageId: `editor-${doc.documentId}`,
      path: doc.path,
      language: doc.language,
      lines: vp.value.lines,
      dirty: doc.draft.dirty,
      revision: doc.revision,
      cursor: doc.draft.cursor
    })
  }

  scroll(input: { readonly start?: number; readonly end?: number; readonly delta?: number }): Outcome<ProvidentForest> {
    const doc = this.activeDocument
    if (!doc) return refuse('InvalidState', this.context(), { field: 'activeDocument', detail: 'no active document' })
    const total = this.currentLines(doc.draft).length
    const cap = limitValue('MAX_EDITOR_VIEWPORT_LINES')
    let start = this.viewport.start
    let end = this.viewport.end
    if (typeof input?.delta === 'number' && Number.isInteger(input.delta)) {
      start = Math.max(1, start + input.delta)
      end = Math.min(Math.max(start, total), start + cap - 1)
    } else {
      if (typeof input?.start === 'number') start = input.start
      if (typeof input?.end === 'number') end = input.end
      if (end - start + 1 > cap) end = start + cap - 1
    }
    if (total === 0) {
      this.viewport = { start: 1, end: 0 }
      return this.reauthorStage()
    }
    if (!Number.isInteger(start) || start < 1) return refuse('ValueOutOfRange', this.context(), { field: 'start', detail: 'startLine must be >= 1' })
    if (!Number.isInteger(end) || end < start) return refuse('ValueOutOfRange', this.context(), { field: 'end', detail: 'endLine must be >= startLine' })
    if (end > total) return refuse('ValueOutOfRange', this.context(), { field: 'end', detail: 'endLine exceeds totalLines' })
    this.viewport = { start, end }
    return this.reauthorStage()
  }

  onEditLine(payload: unknown): Outcome<ProvidentForest> {
    const ctx = this.context()
    const doc = this.activeDocument
    if (!doc) return refuse('InvalidState', ctx, { field: 'activeDocument', detail: 'no active document' })
    if (!isPlainObject(payload)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected edit event object' })
    for (const key of Object.keys(payload)) {
      if (key !== 'action' && key !== 'line' && key !== 'text') {
        return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized edit event key' })
      }
    }
    if (payload.action !== 'edit-line') return refuse('ValueOutOfRange', ctx, { field: '/action', detail: 'expected edit-line' })
    if (typeof payload.line !== 'number' || !Number.isInteger(payload.line) || payload.line < 1) {
      return refuse('InvalidArgument', ctx, { field: '/line', detail: 'line must be a positive integer' })
    }
    if (typeof payload.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/text' })
    if (Array.from(payload.text).length > limitValue('MAX_LINE_LENGTH_CHARS')) {
      return refuse('OversizeInput', ctx, { field: '/text', detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
    }
    const op: EditOperation = { kind: 'replaceLine', line: payload.line, text: payload.text }
    const updated = addDraftOperation(doc.draft, op, ctx)
    if (!updated.ok) return updated
    this.activeDocument = { ...doc, draft: updated.value }
    if (typeof this.deps.persistDraft === 'function') {
      try {
        void Promise.resolve(this.deps.persistDraft(updated.value)).catch(() => undefined)
      } catch {
        /* durable draft sync is best-effort from the client half */
      }
    }
    return this.reauthorStage()
  }

  setReviewFilter(filter: unknown): Outcome<ReviewFilter> {
    const ctx = this.context()
    const validated = validateReviewFilter(filter, ctx)
    if (!validated.ok) return validated
    this.reviewFilter = validated.value
    return ok(validated.value)
  }

  setReviewSnapshot(snapshot: ReviewListSnapshot): void {
    this.reviewSnapshot = snapshot
    this.renderReviewPane({ snapshot, filter: this.reviewFilter })
  }

  getReviewFilter(): ReviewFilter { return this.reviewFilter }
  getReviewSnapshot(): ReviewListSnapshot { return this.reviewSnapshot }
  getViewport(): { readonly start: number; readonly end: number } { return { ...this.viewport } }

  async callTool(tool: string, args: unknown = {}): Promise<Outcome<unknown>> {
    if (!this.deps.call) return refuse('InvalidState', this.context(), { subject: tool, detail: 'client call transport unavailable' })
    try {
      const result = await Promise.resolve(this.deps.call(tool, args))
      if (isPlainObject(result) && typeof result.ok === 'boolean') return result as unknown as Outcome<unknown>
      return ok(result)
    } catch {
      return refuse('InternalError', this.context(), { subject: tool, detail: 'client tool call failed' })
    }
  }

  voidId(kind: IdKind): string {
    if (this.deps.ids && typeof this.deps.ids.mint === 'function') return this.deps.ids.mint(kind)
    return `${kind}-client`
  }
}

export function createEditorClient(deps: EmeraldEditorClientDeps): EmeraldEditorClient {
  return new EmeraldEditorClient(deps)
}

void authorReviewHighlights
void (null as unknown as ProvidentNode)
