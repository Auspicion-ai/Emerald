import { redactRecord } from '../../shared/emerald/log.js'
import type { ClockPort, Outcome, Refusal } from '../../shared/emerald/result.js'
import { ok, refuse } from '../../shared/emerald/result.js'
import type { ProvidentForest } from './forest.js'
import { authorAttributionPane, type AttributionPaneState } from './pane.js'
import { authorSearchStage } from './search-stage.js'
import type { AttributionRecord } from './attribution.js'
import type { SemanticSearchResult } from './search.js'
import { emitEvent, type EventBus } from './events.js'

export interface IntelligenceRenderPipeline {
  pane(id: string): { author(forest: ProvidentForest): unknown }
  stage(id?: string): { author(forest: ProvidentForest): unknown }
}

export interface IntelligenceClientDeps {
  readonly render: IntelligenceRenderPipeline
  readonly call?: (tool: string, args?: unknown) => Promise<unknown> | unknown
  readonly events?: EventBus
  readonly clock: ClockPort
  readonly logger?: { write(record: unknown): void }
  readonly faults?: { readonly uiRender?: (nodeId: string, space: 'pane' | 'stage') => string | boolean | void }
}

export function intelligenceRenderRefusalName(reason: unknown): 'InvalidState' | 'InvalidArgument' {
  const text = typeof reason === 'string' ? reason : ''
  if (text === 'render-node-addressable' || text === 'render-duplicate-node-id' || text === 'duplicate node id') return 'InvalidArgument'
  return 'InvalidState'
}

export class EmeraldIntelligenceClient {
  private readonly deps: IntelligenceClientDeps
  private records: AttributionRecord[] | null = null
  private paneState: AttributionPaneState = {}
  private lastPane: ProvidentForest | undefined
  private lastStage: ProvidentForest | undefined
  private lastQuery = ''
  private lastSearch: SemanticSearchResult | null = null
  private lastRefusal: Refusal | null = null

  constructor(deps: IntelligenceClientDeps) { this.deps = deps }

  getLastPaneForest(): ProvidentForest | undefined { return this.lastPane }
  getLastStageForest(): ProvidentForest | undefined { return this.lastStage }
  getRefusal(): Refusal | null { return this.lastRefusal }

  private renderFail(space: 'pane' | 'stage', ctx: { correlationId: string }, nodeId: string, reason: string): Outcome<ProvidentForest> {
    const name = intelligenceRenderRefusalName(reason)
    const out = refuse(name, ctx, { subject: nodeId, field: 'render', detail: reason })
    try {
      this.deps.logger?.write(redactRecord({
        level: 'warn', subsystem: 'ai-tooling', event: space === 'pane' ? 'attribution.render' : 'search.render',
        operation: 'render', refusal: name, correlationId: ctx.correlationId, at: this.deps.clock.now(),
        subject: nodeId, detail: reason
      }))
    } catch { /* ignore */ }
    return out
  }

  private authorPane(id: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    const ctx = { correlationId: 'intelligence-client-render' }
    const nodeId = forest[0]?.css?.id ?? id
    try {
      const injected = this.deps.faults?.uiRender?.(nodeId, 'pane')
      if (typeof injected === 'string' || injected === true) {
        return this.renderFail('pane', ctx, nodeId, typeof injected === 'string' ? injected : 'render-node-addressable')
      }
      const answer = this.deps.render.pane(id).author(forest)
      if (answer && typeof answer === 'object') {
        const a = answer as { status?: unknown; reason?: unknown; ok?: unknown; refusal?: { name?: unknown } }
        if (a.status === 'rejected' || a.status === 'refused' || a.status === 'error' || a.ok === false) {
          const reason = typeof a.reason === 'string' ? a.reason : typeof a.refusal?.name === 'string' ? a.refusal.name : 'render-target-unknown'
          return this.renderFail('pane', ctx, nodeId, reason)
        }
      }
      return ok(forest)
    } catch {
      return this.renderFail('pane', ctx, nodeId, 'render-foreign')
    }
  }

  private authorStage(id: string, forest: ProvidentForest): Outcome<ProvidentForest> {
    const ctx = { correlationId: 'intelligence-client-render' }
    const nodeId = forest[0]?.css?.id ?? id
    try {
      const injected = this.deps.faults?.uiRender?.(nodeId, 'stage')
      if (typeof injected === 'string' || injected === true) {
        return this.renderFail('stage', ctx, nodeId, typeof injected === 'string' ? injected : 'render-node-addressable')
      }
      const answer = this.deps.render.stage(id).author(forest)
      if (answer && typeof answer === 'object') {
        const a = answer as { status?: unknown; reason?: unknown; ok?: unknown; refusal?: { name?: unknown } }
        if (a.status === 'rejected' || a.status === 'refused' || a.status === 'error' || a.ok === false) {
          const reason = typeof a.reason === 'string' ? a.reason : typeof a.refusal?.name === 'string' ? a.refusal.name : 'render-target-unknown'
          return this.renderFail('stage', ctx, nodeId, reason)
        }
      }
      return ok(forest)
    } catch {
      return this.renderFail('stage', ctx, nodeId, 'render-foreign')
    }
  }

  renderAttributionPane(records: readonly AttributionRecord[] | null = this.records, state: AttributionPaneState = this.paneState): Outcome<ProvidentForest> {
    if (records !== this.records) this.records = records === null ? null : [...records]
    this.paneState = state
    const forest = authorAttributionPane(records, state)
    const out = this.authorPane('pane-emerald-attribution', forest)
    if (out.ok) this.lastPane = forest
    return out
  }

  renderSearchStage(result: SemanticSearchResult | null = this.lastSearch, query: string = this.lastQuery, refusal: Refusal | null = this.lastRefusal): Outcome<ProvidentForest> {
    this.lastQuery = query
    this.lastSearch = result
    this.lastRefusal = refusal
    const forest = authorSearchStage({ query, result, refusal })
    const out = this.authorStage('stage-emerald-search', forest)
    if (out.ok) this.lastStage = forest
    return out
  }

  openSearchHit(hit: Pick<SearchHit, 'documentId' | 'line'>): Outcome<{ readonly documentId: string; readonly line: number }> {
    const ctx = { correlationId: 'intelligence-client-open' }
    if (!hit || typeof hit.documentId !== 'string' || hit.documentId.length === 0 || hit.documentId.length > 128 ||
        typeof hit.line !== 'number' || !Number.isInteger(hit.line) || hit.line < 1) {
      return refuse('InvalidArgument', ctx, { field: 'hit', detail: 'invalid search hit' })
    }
    try {
      emitEvent(this.deps.events, 'emerald.search.openFile', { documentId: hit.documentId, line: hit.line }, { quiet: true })
    } catch { /* contained */ }
    return ok({ documentId: hit.documentId, line: hit.line })
  }

  async search(args: { projectId: string; query: string; topK?: number; mode?: string }): Promise<Outcome<SemanticSearchResult | null>> {
    try {
      const result = await Promise.resolve(this.deps.call?.('emerald.search.semantic', args))
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        this.lastRefusal = (result as { refusal: Refusal }).refusal
        this.lastSearch = null
        this.renderSearchStage(null, args.query, this.lastRefusal)
        return { ok: false, refusal: this.lastRefusal }
      }
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === true) {
        this.lastSearch = (result as { value: SemanticSearchResult }).value
        this.lastRefusal = null
        this.renderSearchStage(this.lastSearch, args.query, null)
        return ok(this.lastSearch)
      }
      return ok(null)
    } catch {
      const out = refuse('InternalError', { correlationId: 'intelligence-client-search' }, { detail: 'search call failed' })
      this.lastRefusal = out.refusal
      this.renderSearchStage(null, args.query, out.refusal)
      return out
    }
  }

  async queryAttribution(args: { projectId: string; evidenceKind?: string; evidenceDocumentId?: string; limit?: number }): Promise<Outcome<AttributionRecord[] | null>> {
    try {
      const result = await Promise.resolve(this.deps.call?.('emerald.attribution.query', args))
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        this.lastRefusal = (result as { refusal: Refusal }).refusal
        this.renderAttributionPane(this.records, { refusal: this.lastRefusal })
        return { ok: false, refusal: this.lastRefusal }
      }
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === true) {
        this.records = (result as { value: AttributionRecord[] }).value
        this.lastRefusal = null
        this.renderAttributionPane(this.records, {})
        return ok(this.records)
      }
      return ok(null)
    } catch {
      const out = refuse('InternalError', { correlationId: 'intelligence-client-query' }, { detail: 'attribution query call failed' })
      this.lastRefusal = out.refusal
      return out
    }
  }
}

type SearchHit = SemanticSearchResult['hits'][number]

export function createIntelligenceClient(deps: IntelligenceClientDeps): EmeraldIntelligenceClient {
  return new EmeraldIntelligenceClient(deps)
}
