import { createHash } from 'node:crypto'
import {
  GATED_TOOLS,
  ID_PATTERNS,
  LAYOUT,
  LIMITS,
  REVIEW_POLICY,
  TOOL_BY_NAME,
  TOOL_CATALOG,
  limitValue
} from '../../shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../shared/emerald/canonical-json.js'
import { emitInfo, emitRefusal, redactRecord, type LogRecord, type LogSink } from '../../shared/emerald/log.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdPort, type InvocationHandle, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import type {
  CodeGraphPort,
  CodeStorePort,
  CompiledExport,
  FileDocumentView,
  ImportFileBytes,
  ProjectFsPort,
  ProjectHandle,
  ProjectSummary,
  ToolContext
} from '../../shared/emerald/ports.js'
import {
  validateReviewComment,
  validateReviewId,
  validateReviewTarget,
  type PendingReview,
  type ReviewStageRequest,
  type ReviewStageResult,
  type ReviewTarget
} from '../../shared/emerald/review.js'
import { isPlainObject, validateId, validateProjectPath } from '../../shared/emerald/validate.js'
import type { SourceFileGraph, SymbolEntry } from '../../code-graph/schema.js'
import { projectFencedRead, validateFencedSectionEdit, type FenceReadScope } from '../../code-graph/fence.js'
import { evaluateAgentFenceFileScope, inactiveAgentFenceContext, toAgentFenceReviewBinding, validateAgentFencePolicySnapshot, type AgentFenceContext, type AgentFencePolicySnapshot, type AgentFenceScopeSnapshot } from '../../shared/emerald/agent-fence.js'
import { readAgentFencePolicyFile } from '../../shared/emerald/agent-fence-file.js'
import { invokeAgentScopedTool } from '../../mcp/fence-adapter.js'
import { agentFenceSettingsSection, authorAgentFenceSettings } from './settings.js'
import {
  addDraftOperation,
  applyEditOperations,
  decodeDraftRecord,
  discardDraft,
  draftRecordKey,
  encodeDraftRecord,
  makeDraft,
  rebaseDraft,
  validateEditOperations,
  type DraftLimits,
  type EditOperation,
  type EditorDraft,
  type EditorDraftState
} from './draft.js'
import { emitEvent, isLogSink, subscribeEvent, type EventBus, type LimitOverrides, type RefusalLogger } from './events.js'
import { authorExplorerPane, authorSymbolsPane, type ExplorerInput, type SymbolsInput } from './panes.js'
import { authorReviewHighlights, authorEditorStage, type EditorStageInput, type ReviewHighlightInput } from './stage.js'
import { authorReviewPane, type ReviewPaneInput } from './review-pane.js'
import { ReviewStore, ReviewBusEndpoint } from './review-store.js'
import { ReviewActions, type AgentFeedbackSink, type EditorActionContext, type ReviewActionResult, type ReviewBulkResult } from './review-actions.js'
import { buildEditorLines, changedLineRanges, tokenizeGraphLines, formatSaveReceipt, type EditorLine, type SourceView } from './view-model.js'
import type { ReviewListSnapshot } from './review-filter.js'
import type { ToolHandler, ToolRegistration, ToolCatalogPort as McpToolCatalogPort } from '../../mcp/types.js'

export type EditorToolContext = ToolContext & { readonly invocation: InvocationHandle }

export interface ImportProfile {
  readonly id?: string
  readonly rootRef: string
  readonly rootId?: string
  readonly approved?: boolean
  readonly unapproved?: boolean
  readonly allowedExtensions?: readonly string[]
  readonly extensions?: readonly string[]
  readonly language?: string
}

export interface ImportProfileCatalog {
  readonly available?: boolean
  readonly unavailable?: boolean
  isAvailable?(): boolean | Promise<boolean>
  resolve?(importProfileId: string): ImportProfile | Outcome<ImportProfile> | undefined | null | Promise<ImportProfile | Outcome<ImportProfile> | undefined | null>
  get?(importProfileId: string): ImportProfile | Outcome<ImportProfile> | undefined | null | Promise<ImportProfile | Outcome<ImportProfile> | undefined | null>
  readonly profiles?: Readonly<Record<string, ImportProfile>> | readonly ImportProfile[] | Map<string, ImportProfile>
}

export interface DraftStorePort {
  get(key: string): Promise<unknown> | unknown
  set?(key: string, value: string): Promise<unknown> | unknown
  put?(key: string, value: string): Promise<unknown> | unknown
  delete?(key: string): Promise<unknown> | unknown
  remove?(key: string): Promise<unknown> | unknown
}

export interface MainHalfCtx {
  readonly events?: EventBus
  readonly tabs?: {
    open(template: string, opts?: unknown): Promise<unknown> | unknown
    focus(id: string): Promise<unknown> | unknown
    close?(id: string): Promise<unknown> | unknown
  }
  readonly store?: unknown
  readonly render?: unknown
  readonly action?: (name: string, handler: (ctx?: unknown) => unknown) => unknown
  readonly node?: unknown
  readonly graph?: (input: { parent: string; nodes: unknown }) => unknown
}

export interface ImportReceipt {
  readonly documentId: string
  readonly revision: number
  readonly path: string
  readonly exportSha256: string
  readonly manifestSync: 'applied' | 'pending-repair'
}

export interface SaveReceipt {
  readonly documentId: string
  readonly revision: number
  readonly path: string
  readonly contentHash: string
  readonly graphHash: string
  readonly exportSha256: string
  readonly verification: 'matched' | 'mismatch'
  readonly lineCount: number
  readonly committedAt: string
  readonly correlationId: string
}

export interface FileGraphView {
  readonly documentId: string
  readonly revision: number
  readonly path: string
  readonly language: string
  readonly blockCount: number
  readonly lineCount: number
  readonly declarationCount: number
  readonly invocationCount: number
  readonly declarations: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly declarationKind: string
    readonly symbolId: string
    readonly line: number
    readonly column: number
    readonly exported: boolean
  }>
  readonly invocations: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly invocationKind: string
    readonly line: number
    readonly column: number
    readonly resolution: string
    readonly target: { readonly documentId: string | null; readonly nodeId: string; readonly symbolId: string } | null
  }>
  readonly relations: ReadonlyArray<{
    readonly from: { readonly documentId: string | null; readonly nodeId: string }
    readonly to: { readonly documentId: string | null; readonly nodeId: string }
    readonly relationType: string
    readonly resolution: 'local' | 'cross-file'
  }>
  readonly truncated: boolean
  readonly unresolvedDiagnostics: ReadonlyArray<{
    readonly invocationId: string
    readonly name: string
    readonly resolution: 'external' | 'unresolved'
  }>
}

export type SymbolHit = SymbolEntry

export interface EmeraldEditorModuleDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly fs: ProjectFsPort
  readonly importProfiles: ImportProfileCatalog
  readonly catalog: McpToolCatalogPort
  readonly clock: ClockPort
  readonly logger?: RefusalLogger
  readonly log?: RefusalLogger
  readonly ids: IdPort
  readonly reviewStore?: ReviewStore
  readonly reviewBus?: ReviewBusEndpoint
  readonly reviewActions?: ReviewActions
  readonly drafts?: DraftStorePort
  readonly draftStore?: DraftStorePort
  readonly events?: EventBus
  readonly limits?: LimitOverrides
  readonly feedback?: AgentFeedbackSink
  readonly faults?: {
    readonly uiRender?: (nodeId?: string) => string | false | void
    readonly reviewExpire?: (review: PendingReview) => boolean
  }
  readonly fencePolicy?: AgentFencePolicySnapshot | null
  readonly fencePolicyPath?: string
  readonly fencePolicyProvider?: () => Outcome<AgentFencePolicySnapshot | null>
}

const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'origin', 'actingAgent', 'authority',
  'action', 'role', 'roles', 'caller', 'authorship', 'review', 'reviewRequired', 'transport',
  'kind', 'sessionId', 'token', 'cookie', 'capability', 'secret', 'aiTier', 'minAiTier', 'importRoot'
])

const EXT_LANGUAGE: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript'
}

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

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function isCorrelation(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(ID_PATTERNS.correlation).test(value)
}

function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(ID_PATTERNS.request).test(value)
}

function ctxOf(ctx: Partial<EditorToolContext> | undefined): CorrelationContext & { readonly requestId?: string; readonly actor?: string } {
  const correlationId = isCorrelation(ctx?.correlationId) ? ctx!.correlationId : 'editor-tool'
  return {
    correlationId,
    ...(isRequestId(ctx?.requestId) ? { requestId: ctx!.requestId } : {}),
    ...(typeof ctx?.actor === 'string' && ctx.actor.length > 0 ? { actor: ctx.actor } : {})
  }
}

function safeLog(logger: RefusalLogger | undefined): LogSink | undefined {
  if (!logger) return undefined
  return isLogSink(logger) ? logger : undefined
}

function extensionOf(path: string): string {
  const idx = path.lastIndexOf('.')
  return idx >= 0 ? path.slice(idx).toLowerCase() : ''
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

function sortStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
function fenceOf(ctx: unknown): AgentFenceContext {
  const f = (ctx as { fence?: AgentFenceContext } | undefined)?.fence
  return f && f.active ? f : inactiveAgentFenceContext()
}

function projectIdFromDoc(doc: { readonly tags?: readonly string[] } | undefined): string | undefined {
  const tag = doc?.tags?.find((t) => t.startsWith('project:'))
  return tag ? tag.slice('project:'.length) : undefined
}

const RESERVED_TAG_PREFIXES = ['emerald', 'emerald:doc:', 'emerald:project:', 'emerald:path:', 'emerald:nonce:']
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

function descriptiveTags(tags: readonly string[]): string[] {
  const out: string[] = []
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) continue
    if (RESERVED_TAG_PREFIXES.some((p) => tag === p || tag.startsWith(p))) continue
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

function metadataTargets(targets: readonly ReviewTarget[]): unknown[] {
  return targets.map((t) => ({
    documentId: t.documentId,
    ...(t.path !== undefined ? { path: t.path } : {}),
    baseRevision: t.baseRevision,
    graphHash: t.graphHash,
    candidateGraphHash: t.candidateGraphHash,
    highlightRanges: t.highlightRanges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })),
    priorState: t.priorState
  }))
}

export class EmeraldEditorModule {
  private readonly deps: EmeraldEditorModuleDeps
  private readonly logSink: LogSink | undefined
  private readonly events: EventBus | undefined
  private fencePolicyLoad: Outcome<AgentFencePolicySnapshot | null> | undefined
  private fenceSettingsCtx: MainHalfCtx | undefined
  private readonly limits: LimitOverrides
  private readonly reviewStore: ReviewStore
  private readonly reviewBus: ReviewBusEndpoint
  private readonly reviewActions: ReviewActions
  private readonly drafts = new Map<string, EditorDraft>()
  private readonly draftKeys = new Map<string, string>()
  private activeProject: ProjectHandle | undefined
  private mainCtx: MainHalfCtx | undefined
  private declaration: Outcome<unknown> | undefined
  private unsubscribeStageRequest: (() => void) | void = undefined
  private unsubscribeOpenFile: (() => void) | void = undefined
  private unsubscribeDraftStore: (() => void) | void = undefined
  hydration: Promise<Outcome<EditorDraft[]>> | undefined = undefined

  constructor(deps: EmeraldEditorModuleDeps) {
    this.deps = deps
    this.logSink = safeLog(deps.logger ?? deps.log)
    this.limits = deps.limits ?? {}
    this.events = deps.events
    const storeDeps = {
      clock: deps.clock,
      ids: deps.ids,
      ...(deps.limits ? { limits: deps.limits } : {}),
      ...(this.logSink ? { logger: this.logSink } : {}),
      ...(deps.events ? { events: deps.events } : {}),
      ...(deps.faults?.reviewExpire ? { faults: { reviewExpire: deps.faults.reviewExpire } } : {})
    }
    this.reviewStore = deps.reviewStore ?? new ReviewStore(storeDeps)
    this.reviewBus = deps.reviewBus ?? new ReviewBusEndpoint({
      store: this.reviewStore,
      ...(this.logSink ? { logger: this.logSink } : {}),
      events: deps.events ?? (deps.reviewBus as unknown as { deps?: { events?: EventBus } } | undefined)?.deps?.events ?? {},
      clock: deps.clock,
      ids: deps.ids,
      ...(deps.limits ? { limits: deps.limits } : {})
    })
    this.reviewActions = deps.reviewActions ?? new ReviewActions({
      store: this.reviewStore,
      codeStore: deps.store,
      graph: deps.graph,
      ...(this.logSink ? { logger: this.logSink } : {}),
      events: deps.events ?? {},
      clock: deps.clock,
      ids: deps.ids,
      ...(deps.feedback ? { feedback: deps.feedback } : {}),
      ...(deps.limits ? { limits: deps.limits } : {}),
      ...(deps.fencePolicy !== undefined ? { fencePolicy: deps.fencePolicy } : {}),
      fencePolicyProvider: () => this.currentFencePolicy()
    })
  }

  private limit(key: string): number {
    const override = this.limits[key]
    if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
    return limitValue(key)
  }

  private operationEvent(operation: string): string {
    return operation
  }

  private emitRefusalOnce(
    operation: string,
    refusal: Refusal,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): void {
    const sink = this.logSink
    if (!sink) return
    emitRefusal(sink, 'editor-ui', this.operationEvent(operation), operation, refusal, this.deps.clock, {
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      ...(ctx.actor !== undefined ? { actor: ctx.actor } : {})
    })
  }

  private emitIntegrityWarning(
    event: string,
    operation: string,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    subject: string,
    detail: string
  ): void {
    const sink = this.logSink
    if (!sink) return
    try {
      let at = '1970-01-01T00:00:00.000Z'
      try { at = this.deps.clock.now() } catch { /* ignore */ }
      const record: LogRecord = {
        level: 'warn',
        subsystem: 'editor-ui',
        event,
        operation,
        correlationId: ctx.correlationId,
        at,
        ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
        ...(ctx.actor !== undefined ? { actor: ctx.actor } : {}),
        subject,
        detail
      }
      sink.write(redactRecord(record))
    } catch {
      /* integrity logging is contained */
    }
  }

  private async finish<T>(
    operation: string,
    ctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string },
    outcome: Outcome<T>,
    opts: { readonly noFailureLog?: boolean; readonly infoDetail?: string; readonly subject?: string } = {}
  ): Promise<Outcome<T>> {
    if (!outcome.ok) {
      // Downstream fail-closed auth refusals are logged at their owning bridge
      // boundary and never duplicated here.
      if (!opts.noFailureLog && outcome.refusal.name !== 'Unauthenticated') {
        this.emitRefusalOnce(operation, outcome.refusal, ctx)
      }
      return outcome
    }
    if (opts.infoDetail !== undefined && this.logSink) {
      emitInfo(this.logSink, 'editor-ui', operation, operation, ctx, this.deps.clock, {
        ...(opts.subject !== undefined ? { subject: opts.subject } : {}),
        detail: opts.infoDetail
      })
    }
    return outcome
  }

  private fail<T>(
    name: Parameters<typeof refuse>[0],
    ctx: CorrelationContext,
    spec: { readonly subject?: string; readonly field?: string; readonly detail?: string }
  ): Outcome<T> {
    return refuse(name, ctx, spec) as Outcome<T>
  }

  private validateClosedArgs(
    args: unknown,
    allowed: readonly string[],
    required: readonly string[],
    ctx: CorrelationContext
  ): Outcome<Record<string, unknown>> {
    if (!isPlainObject(args)) return this.fail('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
    const allowedSet = new Set(allowed)
    for (const key of Object.keys(args)) {
      if (RESERVED_ARG_KEYS.has(key) && !(key === 'kind' && allowedSet.has('kind'))) {
        return this.fail('UnknownField', ctx, { field: `/${key}`, detail: 'transport/authority key not allowed in business args' })
      }
      if (!allowedSet.has(key)) {
        return this.fail('UnknownField', ctx, { field: `/${key}`, detail: 'unrecognized key' })
      }
    }
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) {
        return this.fail('MissingField', ctx, { field: `/${key}`, detail: 'required field missing' })
      }
    }
    try {
      const canonical = canonicalJsonString(args)
      if (Buffer.byteLength(canonical, 'utf8') > this.limit('MAX_TOOL_ARG_BYTES')) {
        return this.fail('OversizeInput', ctx, { field: '/', detail: 'arguments exceed MAX_TOOL_ARG_BYTES' })
      }
    } catch {
      return this.fail('InvalidArgument', ctx, { field: '/', detail: 'arguments must be canonical JSON' })
    }
    return ok(args)
  }

  private validateDocumentId(value: unknown, ctx: CorrelationContext, field = '/documentId'): Outcome<string> {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || hasLoneSurrogate(value)) {
      return this.fail('InvalidArgument', ctx, { field, detail: 'invalid documentId' })
    }
    const checked = validateId('document', value, ctx)
    if (!checked.ok) return this.fail(checked.refusal.name, ctx, { field, detail: checked.refusal.detail })
    return ok(checked.value)
  }

  private validateProjectId(value: unknown, ctx: CorrelationContext, field = '/projectId'): Outcome<string> {
    const checked = validateId('project', value, ctx)
    if (!checked.ok) return this.fail(checked.refusal.name, ctx, { field, detail: checked.refusal.detail })
    return ok(checked.value)
  }

  // ---------------------------------------------------------------- drafts

  private effectiveDraftStore(): DraftStorePort | undefined {
    const explicit = this.deps.drafts ?? this.deps.draftStore
    if (explicit) return explicit
    const ctxStore = this.mainCtx?.store as DraftStorePort | undefined
    if (ctxStore && typeof (ctxStore as DraftStorePort).get === 'function' &&
        (typeof ctxStore.set === 'function' || typeof ctxStore.put === 'function')) {
      return ctxStore
    }
    return undefined
  }

  private async storeGet(key: string): Promise<unknown> {
    const store = this.effectiveDraftStore()
    if (!store) return undefined
    try {
      const value = await Promise.resolve(store.get(key))
      if (isPlainObject(value) && typeof (value as { ok?: unknown }).ok === 'boolean') {
        const outcome = value as unknown as Outcome<unknown>
        return outcome.ok ? outcome.value : undefined
      }
      return value
    } catch {
      return undefined
    }
  }

  private async storeSet(key: string, value: string): Promise<boolean> {
    const store = this.effectiveDraftStore()
    if (!store) return false
    try {
      const fn = typeof store.set === 'function' ? store.set : store.put
      if (typeof fn !== 'function') return false
      const result = await Promise.resolve(fn.call(store, key, value))
      if (isPlainObject(result) && typeof (result as { ok?: unknown }).ok === 'boolean') {
        return (result as { ok: boolean }).ok === true
      }
      return true
    } catch {
      return false
    }
  }

  private async storeDelete(key: string): Promise<void> {
    const store = this.effectiveDraftStore()
    if (!store) return
    try {
      const fn = typeof store.delete === 'function' ? store.delete : store.remove
      if (typeof fn !== 'function') return
      await Promise.resolve(fn.call(store, key))
    } catch {
      /* durable delete is best-effort; the in-memory draft remains authoritative for display only */
    }
  }

  async hydrateDrafts(): Promise<Outcome<EditorDraft[]>> {
    const ctx: CorrelationContext = { correlationId: 'draft-hydrate' }
    const recovered: EditorDraft[] = []
    // Durable drafts are read from an optional list/pairs seam when available;
    // explicit records are also recovered through hydrateDraftRecord.
    const store = this.effectiveDraftStore()
    if (!store) return ok([])
    const listFn = (store as unknown as { list?: () => Promise<unknown> | unknown }).list
    let rawRecords: unknown[] = []
    if (typeof listFn === 'function') {
      try {
        const listed = await Promise.resolve(listFn.call(store))
        if (Array.isArray(listed)) rawRecords = listed
        else if (isPlainObject(listed) && listed.ok === true && Array.isArray((listed as { value?: unknown }).value)) {
          rawRecords = (listed as { value: unknown[] }).value
        } else if (isPlainObject(listed)) rawRecords = Object.values(listed)
      } catch {
        rawRecords = []
      }
    }
    for (const raw of rawRecords) {
      let record: unknown = raw
      let storedKey: string | undefined
      if (isPlainObject(raw) && typeof raw.value === 'string') {
        record = raw.value
        if (typeof raw.key === 'string' && raw.key.length > 0) storedKey = raw.key
      } else if (isPlainObject(raw) && raw.record !== undefined) {
        record = raw.record
        if (typeof raw.key === 'string' && raw.key.length > 0) storedKey = raw.key
      }
      const decoded = decodeDraftRecord(record, ctx)
      if (!decoded.ok) {
        this.emitRefusalOnce('draft-hydrate', decoded.refusal, ctx)
        continue
      }
      const hydrated = await this.hydrateDraftRecord(decoded.value, ctx, storedKey)
      if (hydrated.ok) recovered.push(hydrated.value)
    }
    return ok(recovered)
  }

  async hydrateDraftRecord(
    record: unknown,
    ctx: CorrelationContext = { correlationId: 'draft-hydrate' },
    storedKey?: string
  ): Promise<Outcome<EditorDraft>> {
    const decoded = decodeDraftRecord(record, ctx)
    if (!decoded.ok) {
      this.emitRefusalOnce('draft-hydrate', decoded.refusal, ctx)
      return decoded
    }
    let draft = decoded.value
    try {
      const current = await this.deps.store.getFileDocument({ documentId: draft.documentId, correlationId: ctx.correlationId })
      if (current.ok) {
        if (current.value.revision !== draft.baseRevision) {
          draft = { ...draft, state: 'conflicted', dirty: true }
        }
      }
    } catch {
      /* keep recovered draft as decoded; conflict is also checked on save */
    }
    this.drafts.set(draft.documentId, draft)
    this.draftKeys.set(draft.documentId, storedKey ?? draftRecordKey(draft.documentId, draft.baseRevision, draft.path))
    return ok(draft)
  }

  getDraft(documentId: string): EditorDraft | undefined {
    return this.drafts.get(documentId)
  }

  async discardDraft(documentId: string): Promise<Outcome<EditorDraft>> {
    const draft = this.drafts.get(documentId)
    if (!draft) return this.fail('DocumentNotFound', { correlationId: 'draft-discard' }, { subject: documentId, field: 'documentId' })
    const cleared = discardDraft(draft)
    const key = this.draftKeys.get(documentId) ?? draftRecordKey(draft.documentId, draft.baseRevision, draft.path)
    await this.storeDelete(key)
    this.drafts.delete(documentId)
    this.draftKeys.delete(documentId)
    return ok(cleared)
  }

  private async persistDraft(draft: EditorDraft): Promise<void> {
    const encoded = encodeDraftRecord(draft)
    if (!encoded.ok) return
    const key = draftRecordKey(draft.documentId, draft.baseRevision, draft.path)
    const oldKey = this.draftKeys.get(draft.documentId)
    if (oldKey && oldKey !== key) await this.storeDelete(oldKey)
    this.drafts.set(draft.documentId, draft)
    this.draftKeys.set(draft.documentId, key)
    await this.storeSet(key, encoded.value)
  }

  private async clearDraft(documentId: string): Promise<void> {
    const key = this.draftKeys.get(documentId)
    if (key) await this.storeDelete(key)
    this.drafts.delete(documentId)
    this.draftKeys.delete(documentId)
  }

  // ---------------------------------------------------------------- tools

  async openProject(args: unknown, ctx: EditorToolContext): Promise<Outcome<ProjectHandle>> {
    const cctx = ctxOf(ctx)
    if (fenceOf(ctx).active) return this.finish('open-project', cctx, this.fail('AgentFenceDenied', cctx, { field: '/project', detail: 'fenced project open is default-denied' }))
    const result = await this.openProjectImpl(args, cctx)
    return this.finish('open-project', cctx, result, { infoDetail: 'project opened', subject: result.ok ? result.value.projectId : undefined })
  }

  private async openProjectImpl(args: unknown, ctx: CorrelationContext): Promise<Outcome<ProjectHandle>> {
    try {
      const closed = this.validateClosedArgs(args, ['name', 'projectId'], ['name'], ctx)
      if (!closed.ok) return closed
      const a = closed.value
      if (typeof a.name !== 'string') return this.fail('InvalidArgument', ctx, { field: '/name', detail: 'expected string' })
      if (a.name.length === 0) return this.fail('ValueOutOfRange', ctx, { field: '/name', detail: 'project name required' })
      if (a.name.length > this.limit('MAX_PROJECT_NAME_CHARS')) {
        return this.fail('ValueOutOfRange', ctx, { field: '/name', detail: 'name exceeds MAX_PROJECT_NAME_CHARS' })
      }
      if (hasLoneSurrogate(a.name)) return this.fail('InvalidArgument', ctx, { field: '/name' })
      let projectId: string | undefined
      if (a.projectId !== undefined) {
        const checked = this.validateProjectId(a.projectId, ctx)
        if (!checked.ok) return checked
        projectId = checked.value
      }
      const result = await this.deps.store.openProject({
        name: a.name,
        ...(projectId !== undefined ? { projectId } : {}),
        correlationId: ctx.correlationId
      })
      if (!result.ok) return result
      this.activeProject = result.value
      emitEvent(this.events, 'emerald.project.changed', {
        projectId: result.value.projectId,
        wikiId: result.value.wikiId,
        manifestDocumentId: result.value.manifestDocumentId,
        revision: result.value.revision,
        name: result.value.name
      }, { quiet: true })
      return result
    } catch {
      return this.fail('InternalError', ctx, { subject: 'project', detail: 'project open failed' })
    }
  }

  async listProjects(args: unknown, ctx: EditorToolContext): Promise<Outcome<readonly ProjectSummary[]>> {
    const cctx = ctxOf(ctx)
    if (fenceOf(ctx).active) return this.finish('list-projects', cctx, this.fail('AgentFenceDenied', cctx, { field: '/project', detail: 'fenced project listing is default-denied' }))
    const result = await this.listProjectsImpl(args, cctx)
    return this.finish('list-projects', cctx, result)
  }

  private async listProjectsImpl(args: unknown, ctx: CorrelationContext): Promise<Outcome<readonly ProjectSummary[]>> {
    try {
      const closed = this.validateClosedArgs(args, [], [], ctx)
      if (!closed.ok) return closed
      return await this.deps.store.listProjects({ correlationId: ctx.correlationId })
    } catch {
      return this.fail('InternalError', ctx, { subject: 'project', detail: 'project list failed' })
    }
  }

  async readGraph(args: unknown, ctx: EditorToolContext): Promise<Outcome<FileGraphView>> {
    const cctx = ctxOf(ctx)
    const result = await this.readGraphImpl(args, cctx, fenceOf(ctx))
    return this.finish('read-graph', cctx, result)
  }

  private summarizeGraph(doc: FileDocumentView, graph: SourceFileGraph): FileGraphView {
    const max = this.limit('MAX_SEARCH_TOP_K')
    const declarations = [...graph.declarations].map((d) => ({
      id: d.id,
      name: d.name,
      declarationKind: d.declarationKind,
      symbolId: d.symbolId,
      line: d.line,
      column: d.column,
      exported: d.exported
    }))
    const invocations = [...graph.invocations].map((inv) => ({
      id: inv.id,
      name: inv.name,
      invocationKind: inv.invocationKind,
      line: inv.line,
      column: inv.column,
      resolution: inv.resolution,
      target: inv.target === null ? null : { documentId: inv.target.documentId, nodeId: inv.target.nodeId, symbolId: inv.target.symbolId }
    }))
    const truncated = declarations.length > max || invocations.length > max || graph.relations.length > max
    const unresolved = graph.invocations
      .filter((inv) => inv.resolution === 'unresolved' || inv.resolution === 'external')
      .slice(0, max)
      .map((inv) => ({
        invocationId: inv.id,
        name: inv.name,
        resolution: inv.resolution as 'external' | 'unresolved'
      }))
    return {
      documentId: doc.documentId,
      revision: doc.revision,
      path: graph.file.path,
      language: graph.file.language,
      blockCount: graph.blocks.length,
      lineCount: graph.lines.length,
      declarationCount: graph.declarations.length,
      invocationCount: graph.invocations.length,
      declarations: declarations.slice(0, max),
      invocations: invocations.slice(0, max),
      relations: graph.relations.slice(0, max).map((r) => ({
        from: { documentId: r.from.documentId, nodeId: r.from.nodeId },
        to: { documentId: r.to.documentId, nodeId: r.to.nodeId },
        relationType: r.relationType,
        resolution: r.resolution
      })),
      truncated,
      unresolvedDiagnostics: unresolved
    }
  }

  private async readGraphImpl(args: unknown, ctx: CorrelationContext, fence: AgentFenceContext = inactiveAgentFenceContext()): Promise<Outcome<FileGraphView>> {
    try {
      const closed = this.validateClosedArgs(args, ['documentId'], ['documentId'], ctx)
      if (!closed.ok) return closed
      const documentId = this.validateDocumentId(closed.value.documentId, ctx)
      if (!documentId.ok) return documentId
      const doc = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: ctx.correlationId })
      if (!doc.ok) return doc
      if (doc.value.graph.documentType !== 'source-file') {
        return this.fail('GraphInvalid', ctx, { subject: documentId.value, field: '/graph/documentType', detail: 'document is not a source-file graph' })
      }
      if (fence.active) {
        const pid = projectIdFromDoc(doc.value) ?? (await this.resolveProjectIdForDocument(documentId.value, ctx)) ?? this.activeProject?.projectId
        if (!pid) return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced agent document project cannot be resolved' })
        const scope = evaluateAgentFenceFileScope(fence, { projectId: pid, path: doc.value.graph.file.path }, ctx)
        if (!scope.ok) return scope as Outcome<never>
        if (!scope.value.active || scope.value.read?.kind !== 'whole') return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced graph read denied' })
      }
      const validated = this.deps.graph.validateGraph({ graph: doc.value.graph, correlationId: ctx.correlationId })
      if (!validated.ok) return validated
      return ok(this.summarizeGraph(doc.value, validated.value.graph))
    } catch {
      return this.fail('InternalError', ctx, { subject: 'document', detail: 'read graph failed' })
    }
  }

  async readSource(args: unknown, ctx: EditorToolContext): Promise<Outcome<SourceView>> {
    const cctx = ctxOf(ctx)
    const result = await this.readSourceImpl(args, cctx, fenceOf(ctx))
    return this.finish('read-source', cctx, result)
  }

  private async readSourceImpl(args: unknown, ctx: CorrelationContext, fence: AgentFenceContext = inactiveAgentFenceContext()): Promise<Outcome<SourceView>> {
    try {
      const closed = this.validateClosedArgs(args, ['documentId', 'startLine', 'endLine'], ['documentId'], ctx)
      if (!closed.ok) return closed
      const a = closed.value
      const documentId = this.validateDocumentId(a.documentId, ctx)
      if (!documentId.ok) return documentId
      const doc = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: ctx.correlationId })
      if (!doc.ok) return doc
      if (doc.value.graph.documentType !== 'source-file') {
        return this.fail('GraphInvalid', ctx, { subject: documentId.value, field: '/graph/documentType' })
      }
      const validated = this.deps.graph.validateGraph({ graph: doc.value.graph, correlationId: ctx.correlationId })
      if (!validated.ok) return validated
      const compiled = this.deps.graph.compileExport({ graph: validated.value.graph, revision: doc.value.revision, correlationId: ctx.correlationId })
      if (!compiled.ok) return compiled
      if (fence.active) {
        const pid = projectIdFromDoc(doc.value) ?? (await this.resolveProjectIdForDocument(documentId.value, ctx)) ?? this.activeProject?.projectId
        if (!pid) return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced agent document project cannot be resolved' })
        const scope = evaluateAgentFenceFileScope(fence, { projectId: pid, path: validated.value.graph.file.path }, ctx)
        if (!scope.ok) return scope as Outcome<never>
        if (!scope.value.active || !scope.value.read) return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced source read denied' })
        const readRule = scope.value.read
        let fscope: FenceReadScope
        if (readRule.kind === 'whole') fscope = { kind: 'whole' }
        else if (readRule.kind === 'line-ranges') fscope = { kind: 'line-ranges', ranges: readRule.ranges }
        else if (readRule.kind === 'declaration-signature') fscope = { kind: 'declaration-signature', declarations: readRule.declarations }
        else fscope = { kind: 'deny' }
        const projected = projectFencedRead({ graph: validated.value.graph, scope: fscope, policyDigest: fence.policyDigest ?? '0'.repeat(64), ...(fence.fenceDigest !== undefined ? { fenceDigest: fence.fenceDigest } : {}), documentId: documentId.value, revision: doc.value.revision, correlationId: ctx.correlationId })
        if (!projected.ok) return projected as Outcome<never>
        const visibleRanges = readRule.kind === 'line-ranges' ? readRule.ranges.map((r) => ({ startLine: r.startLine, endLine: r.endLine })) : undefined
        const lines: EditorLine[] = projected.value.fragments.map((f) => ({ line: f.line, text: f.text, blockId: null, declarationIds: [], invocationIds: [] }))
        const tokens = lines.map(() => [])
        const tokenRows = lines.map((l) => ({ line: l.line, tokens: [] }))
        return ok({
          documentId: doc.value.documentId,
          revision: doc.value.revision,
          path: validated.value.graph.file.path,
          lines,
          tokens,
          tokenRows,
          totalLines: lines.length,
          hasMore: false,
          exportSha256: projected.value.projectionHash,
          fenced: true,
          ...(visibleRanges !== undefined ? { visibleRanges } : {}),
          projectionHash: projected.value.projectionHash,
          ...(fence.policyDigest !== undefined ? { policyDigest: fence.policyDigest } : {})
        })
      }
      const graphLines = buildEditorLines(validated.value.graph)
      const totalLines = graphLines.length
      let startLine = 1
      let endLine: number
      if (a.startLine !== undefined) {
        if (typeof a.startLine !== 'number' || !Number.isInteger(a.startLine)) {
          return this.fail('InvalidArgument', ctx, { field: '/startLine' })
        }
        if (a.startLine < 1) return this.fail('ValueOutOfRange', ctx, { field: '/startLine', detail: 'startLine must be >= 1' })
        startLine = a.startLine
      }
      if (a.endLine !== undefined) {
        if (typeof a.endLine !== 'number' || !Number.isInteger(a.endLine)) {
          return this.fail('InvalidArgument', ctx, { field: '/endLine' })
        }
        endLine = a.endLine
      } else {
        endLine = startLine + this.limit('MAX_EDITOR_VIEWPORT_LINES') - 1
      }
      if (totalLines === 0) {
        if (a.startLine !== undefined && a.startLine > 1) return this.fail('ValueOutOfRange', ctx, { field: '/startLine' })
        if (a.endLine !== undefined && a.endLine > 0) return this.fail('ValueOutOfRange', ctx, { field: '/endLine' })
        return ok({
          documentId: doc.value.documentId,
          revision: doc.value.revision,
          path: validated.value.graph.file.path,
          lines: [],
          tokens: [],
          tokenRows: [],
          totalLines: 0,
          hasMore: false,
          exportSha256: compiled.value.sha256
        })
      }
      if (endLine > totalLines) {
        // An omitted end clamps to total; an explicit end beyond total is out of range.
        if (a.endLine !== undefined) return this.fail('ValueOutOfRange', ctx, { field: '/endLine', detail: 'endLine exceeds totalLines' })
        endLine = totalLines
      }
      if (endLine < startLine) return this.fail('ValueOutOfRange', ctx, { field: '/endLine', detail: 'endLine must be >= startLine' })
      if (endLine - startLine + 1 > this.limit('MAX_EDITOR_VIEWPORT_LINES')) {
        return this.fail('OversizeInput', ctx, { field: '/endLine', detail: 'slice exceeds MAX_EDITOR_VIEWPORT_LINES' })
      }
      const tokensMap = tokenizeGraphLines(validated.value.graph, graphLines.map((l) => l.text))
      const selected = graphLines.filter((l) => l.line >= startLine && l.line <= endLine)
      if (selected.length !== endLine - startLine + 1) {
        return this.fail('ValueOutOfRange', ctx, { field: '/startLine', detail: 'requested line range missing' })
      }
      const tokens = selected.map((l) => [...(tokensMap.get(l.line) ?? [])])
      const tokenRows = selected.map((l) => ({ line: l.line, tokens: [...(tokensMap.get(l.line) ?? [])] }))
      return ok({
        documentId: doc.value.documentId,
        revision: doc.value.revision,
        path: validated.value.graph.file.path,
        lines: selected,
        tokens,
        tokenRows,
        totalLines,
        hasMore: endLine < totalLines,
        exportSha256: compiled.value.sha256
      })
    } catch {
      return this.fail('InternalError', ctx, { subject: 'document', detail: 'read source failed' })
    }
  }

  async exportFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<CompiledExport>> {
    const cctx = ctxOf(ctx)
    const result = await this.exportFileImpl(args, cctx, fenceOf(ctx))
    return this.finish('export-file', cctx, result)
  }

  private async exportFileImpl(args: unknown, ctx: CorrelationContext, fence: AgentFenceContext = inactiveAgentFenceContext()): Promise<Outcome<CompiledExport>> {
    try {
      const closed = this.validateClosedArgs(args, ['documentId'], ['documentId'], ctx)
      if (!closed.ok) return closed
      const documentId = this.validateDocumentId(closed.value.documentId, ctx)
      if (!documentId.ok) return documentId
      const doc = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: ctx.correlationId })
      if (!doc.ok) return doc
      if (fence.active) {
        const pid = projectIdFromDoc(doc.value) ?? (await this.resolveProjectIdForDocument(documentId.value, ctx)) ?? this.activeProject?.projectId
        if (!pid) return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced agent project cannot be resolved' })
        const scope = evaluateAgentFenceFileScope(fence, { projectId: pid, path: doc.value.graph.file.path }, ctx)
        if (!scope.ok) return scope as Outcome<never>
        if (!scope.value.active || scope.value.read?.kind !== 'whole') return this.fail('AgentFenceDenied', ctx, { subject: documentId.value, field: '/documentId', detail: 'fenced export requires whole-file read scope' })
      }
      return this.deps.graph.compileExport({ graph: doc.value.graph, revision: doc.value.revision, correlationId: ctx.correlationId })
    } catch {
      return this.fail('InternalError', ctx, { subject: 'document', detail: 'export failed' })
    }
  }

  async findSymbol(args: unknown, ctx: EditorToolContext): Promise<Outcome<SymbolHit[]>> {
    const cctx = ctxOf(ctx)
    const result = await this.findSymbolImpl(args, cctx, fenceOf(ctx))
    return this.finish('find-symbol', cctx, result)
  }

  private async findSymbolImpl(args: unknown, ctx: CorrelationContext, fence: AgentFenceContext = inactiveAgentFenceContext()): Promise<Outcome<SymbolHit[]>> {
    try {
      if (fence.active) return this.fail('AgentFenceDenied', ctx, { subject: 'symbol', field: '/query', detail: 'fenced symbol search is default-denied' })
      const closed = this.validateClosedArgs(args, ['documentId', 'query', 'kind'], ['query'], ctx)
      if (!closed.ok) return closed
      const a = closed.value
      if (typeof a.query !== 'string') return this.fail('InvalidArgument', ctx, { field: '/query' })
      if (a.query.length === 0) return this.fail('InvalidArgument', ctx, { field: '/query', detail: 'query must be non-empty' })
      if (Array.from(a.query).length > this.limit('MAX_SEARCH_QUERY_CHARS')) {
        return this.fail('OversizeInput', ctx, { field: '/query', detail: 'query exceeds MAX_SEARCH_QUERY_CHARS' })
      }
      if (hasLoneSurrogate(a.query)) return this.fail('InvalidArgument', ctx, { field: '/query' })
      let kind: string | undefined
      if (a.kind !== undefined) {
        if (typeof a.kind !== 'string' || a.kind.length === 0 || a.kind.length > 64) return this.fail('InvalidArgument', ctx, { field: '/kind' })
        kind = a.kind
      }
      const graphs: SourceFileGraph[] = []
      const documentIds: Record<string, string> = {}
      if (a.documentId !== undefined) {
        const documentId = this.validateDocumentId(a.documentId, ctx)
        if (!documentId.ok) return documentId
        const doc = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: ctx.correlationId })
        if (!doc.ok) return doc
        graphs.push(doc.value.graph)
        documentIds[doc.value.graph.file.path] = doc.value.documentId
      } else {
        let project = this.activeProject
        if (!project) {
          const projects = await this.deps.store.listProjects({ correlationId: ctx.correlationId })
          if (!projects.ok) return projects
          project = projects.value[0] ? await this.deps.store.getProject({ projectId: projects.value[0].projectId, correlationId: ctx.correlationId }).then((r) => r.ok ? r.value : undefined) : undefined
        }
        if (project) {
          const files = await this.deps.store.listFiles({ wikiId: project.wikiId, correlationId: ctx.correlationId })
          if (!files.ok) return files
          const docs = await this.deps.store.getFileDocuments({
            documentIds: files.value.map((f) => f.documentId).slice(0, this.limit('MAX_PROJECT_FILES')),
            correlationId: ctx.correlationId
          })
          if (!docs.ok) return docs
          for (const doc of docs.value) {
            graphs.push(doc.graph)
            documentIds[doc.graph.file.path] = doc.documentId
          }
        }
      }
      if (graphs.length === 0) return ok([])
      const index = this.deps.graph.buildSymbolIndex({ graphs, correlationId: ctx.correlationId, documentIds })
      if (!index.ok) return index
      const needle = a.query.toLowerCase()
      const hits: SymbolHit[] = []
      for (const entry of index.value.byDocument.values()) {
        for (const symbol of entry.values()) {
          if (kind !== undefined && symbol.declarationKind !== kind) continue
          if (!symbol.name.toLowerCase().includes(needle)) continue
          hits.push(symbol)
        }
      }
      hits.sort((x, y) => sortStrings(x.documentId, y.documentId) || sortStrings(x.path, y.path) || x.line - y.line || x.column - y.column || sortStrings(x.symbolId, y.symbolId))
      return ok(hits.slice(0, this.limit('MAX_SEARCH_TOP_K')))
    } catch {
      return this.fail('InternalError', ctx, { subject: 'symbol', detail: 'symbol search failed' })
    }
  }

  async capabilities(args: unknown, ctx: EditorToolContext): Promise<Outcome<{ readonly version: string; readonly tools: unknown; readonly limits: unknown; readonly layout: unknown }>> {
    const cctx = ctxOf(ctx)
    try {
      const closed = this.validateClosedArgs(args, [], [], cctx)
      if (!closed.ok) return this.finish('capabilities', cctx, closed)
      const result = ok({
        version: '1',
        tools: TOOL_CATALOG,
        limits: LIMITS,
        layout: LAYOUT
      })
      return this.finish('capabilities', cctx, result)
    } catch {
      return this.finish('capabilities', cctx, this.fail('InternalError', cctx, { subject: 'capabilities', detail: 'capabilities failed' }))
    }
  }

  private validateCanonicalReviewMetadata(tool: string, ctx: EditorToolContext, cctx: CorrelationContext): Outcome<true> {
    const canonical = TOOL_BY_NAME.get(tool)
    if (!canonical || canonical.reviewGated !== true || !GATED_TOOLS.includes(tool)) {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/reviewGated', detail: 'canonical review metadata missing' })
    }
    if (!ctx.review || typeof ctx.review !== 'object') {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/review', detail: 'trusted review metadata missing' })
    }
    if (ctx.review.reviewGated !== true) {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/reviewGated', detail: 'trusted reviewGated metadata conflicts with canonical catalog' })
    }
    if (typeof ctx.review.policyEnabled !== 'boolean' || typeof ctx.review.stageRequired !== 'boolean') {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/review', detail: 'review metadata booleans malformed' })
    }
    return ok(true)
  }

  private validateReviewStagingMetadata(tool: string, ctx: EditorToolContext, cctx: CorrelationContext): Outcome<true> {
    const canonical = TOOL_BY_NAME.get(tool)
    if (!canonical || canonical.reviewGated !== true || !GATED_TOOLS.includes(tool)) {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/reviewGated', detail: 'canonical review metadata missing' })
    }
    if (ctx.review && (ctx.review.reviewGated !== canonical.reviewGated || ctx.review.reviewGated !== true)) {
      return this.fail('SchemaMismatch', cctx, { subject: tool, field: '/reviewGated', detail: 'trusted reviewGated metadata conflicts with canonical catalog' })
    }
    return ok(true)
  }

  private async stageOwnReview(
    tool: 'emerald.file.save' | 'emerald.file.import',
    ctx: EditorToolContext,
    cctx: CorrelationContext,
    input: {
      readonly projectId: string
      readonly targets: readonly ReviewTarget[]
      readonly candidateChange: unknown
    }
  ): Promise<Outcome<ReviewStageResult>> {
    const meta = this.validateReviewStagingMetadata(tool, ctx, cctx)
    if (!meta.ok) return meta
    if (ctx.origin !== 'llm' && ctx.origin !== 'mcp') {
      return this.fail('NotAuthorized', cctx, { subject: tool, field: '/origin', detail: 'only llm/mcp origin is staged' })
    }
    if (ctx.review?.policyEnabled !== true && ctx.review?.stageRequired !== true) {
      return this.fail('InvalidState', cctx, { subject: tool, field: '/review', detail: 'review staging not requested by trusted gate' })
    }
    const checkedTargets: ReviewTarget[] = []
    for (let i = 0; i < input.targets.length; i += 1) {
      const t = validateReviewTarget(input.targets[i], cctx, `/target/${i}`)
      if (!t.ok) return t
      checkedTargets.push(t.value)
    }
    if (checkedTargets.length === 0 || checkedTargets.length > this.limit('MAX_CASCADE_FILES')) {
      return this.fail('OversizeInput', cctx, { subject: 'review-store', field: '/target', detail: 'target bounds invalid' })
    }
    const nowRaw = typeof ctx.at === 'string' && ctx.at.length > 0 ? ctx.at : this.deps.clock.now()
    const nowMs = Date.parse(nowRaw)
    if (!Number.isFinite(nowMs)) return this.fail('InvalidState', cctx, { subject: tool, field: '/at', detail: 'clock unavailable' })
    const createdAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + this.limit('MAX_PENDING_REVIEW_AGE_MS')).toISOString()
    const actingAgent = ctx.review?.actingAgent && typeof ctx.review.actingAgent === 'object'
      ? {
          principalId: ctx.review.actingAgent.principalId,
          transport: ctx.review.actingAgent.transport,
          tool,
          correlationId: cctx.correlationId
        }
      : {
          principalId: ctx.principal,
          transport: ctx.transport,
          tool,
          correlationId: cctx.correlationId
        }
    const stageFence = fenceOf(ctx)
    let fence: ReviewStageRequest['fence']
    let fenceScope: AgentFenceScopeSnapshot | undefined
    if (stageFence.active) {
      const binding = toAgentFenceReviewBinding(stageFence)
      fence = binding
      const files = [
        ...stageFence.policies.flatMap((p) => p.files),
        ...(stageFence.envelope?.files ?? [])
      ]
      fenceScope = { files, derived: [...stageFence.derived] }
    }
    const request: ReviewStageRequest = {
      ...(fence !== undefined ? { fence } : {}),
      ...(fenceScope !== undefined ? { fenceScope } : {}),
      projectId: input.projectId,
      origin: ctx.origin,
      actingAgent,
      target: checkedTargets,
      candidateChange: input.candidateChange,
      createdAt,
      expiresAt,
      correlationId: cctx.correlationId,
      ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {})
    }
    const staged = this.reviewStore.stage(request)
    if (!staged.ok) return staged
    return ok(this.reviewStore.stageResult(staged.value))
  }

  async saveFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<SaveReceipt | ReviewStageResult>> {
    const cctx = ctxOf(ctx)
    const result = await this.saveFileImpl(args, ctx, cctx)
    return this.finish('save-file', cctx, result, { subject: result.ok ? undefined : undefined })
  }

  private async saveFileImpl(
    args: unknown,
    ctx: EditorToolContext,
    cctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<SaveReceipt | ReviewStageResult>> {
    try {
      const reviewMeta = this.validateCanonicalReviewMetadata('emerald.file.save', ctx, cctx)
      if (!reviewMeta.ok) return reviewMeta
      const closed = this.validateClosedArgs(args, ['documentId', 'baseRevision', 'operations'], ['documentId', 'baseRevision', 'operations'], cctx)
      if (!closed.ok) return closed
      const a = closed.value
      const documentId = this.validateDocumentId(a.documentId, cctx)
      if (!documentId.ok) return documentId
      if (typeof a.baseRevision !== 'number' || !Number.isInteger(a.baseRevision) || a.baseRevision < 0) {
        return this.fail('InvalidArgument', cctx, { subject: documentId.value, field: '/baseRevision', detail: 'baseRevision must be a non-negative integer' })
      }
      if (!Array.isArray(a.operations)) return this.fail('InvalidArgument', cctx, { subject: documentId.value, field: '/operations', detail: 'operations must be an array' })
      const validatedOps = validateEditOperations(a.operations, this.draftLimits(), cctx)
      if (!validatedOps.ok) return validatedOps
      const ops = validatedOps.value
      const current = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: cctx.correlationId })
      if (!current.ok) return current
      if (current.value.revision !== a.baseRevision) {
        return this.fail('BufferConflict', cctx, {
          subject: documentId.value,
          field: '/baseRevision',
          detail: 'draft base revision differs from committed document'
        })
      }
      if (current.value.graph.documentType !== 'source-file') {
        return this.fail('GraphInvalid', cctx, { subject: documentId.value, field: '/graph/documentType' })
      }
      const currentValidated = this.deps.graph.validateGraph({ graph: current.value.graph, correlationId: cctx.correlationId })
      if (!currentValidated.ok) return currentValidated
      const saveFence = fenceOf(ctx)
      let saveWriteMode: 'whole' | 'sections' | undefined
      let saveSections: ReadonlyArray<{ readonly start: { readonly nodeId: string; readonly textSha256: string }; readonly end: { readonly nodeId: string; readonly textSha256: string } }> = []
      if (saveFence.active) {
        const pid = projectIdFromDoc(current.value) ?? (await this.resolveProjectIdForDocument(documentId.value, cctx)) ?? this.activeProject?.projectId
        if (!pid) return this.fail('AgentFenceDenied', cctx, { subject: documentId.value, field: '/documentId', detail: 'fenced agent project cannot be resolved' })
        const scope = evaluateAgentFenceFileScope(saveFence, { projectId: pid, path: currentValidated.value.graph.file.path }, cctx)
        if (!scope.ok) return scope as Outcome<never>
        if (!scope.value.active || !scope.value.write || scope.value.write.kind === 'deny') {
          return this.fail('AgentFenceDenied', cctx, { subject: documentId.value, field: '/documentId', detail: 'fenced write denied' })
        }
        if (scope.value.write.kind === 'whole') saveWriteMode = 'whole'
        else { saveWriteMode = 'sections'; saveSections = scope.value.write.sections }
      }
      const currentCompiled = this.deps.graph.compileExport({
        graph: currentValidated.value.graph,
        revision: current.value.revision,
        correlationId: cctx.correlationId
      })
      if (!currentCompiled.ok) return currentCompiled
      const baseLines = buildEditorLines(currentValidated.value.graph).map((l) => l.text)
      const applied = applyEditOperations(baseLines, ops)
      if (!applied.ok) return applied
      const candidateLines = applied.value
      if (candidateLines.length === baseLines.length && candidateLines.every((l, i) => l === baseLines[i])) {
        return this.fail('NoChanges', cctx, { subject: documentId.value, field: '/operations', detail: 'operations produce no change' })
      }
      if (candidateLines.length > this.limit('MAX_EDITOR_BUFFER_LINES')) {
        return this.fail('OversizeInput', cctx, { subject: documentId.value, field: '/operations', detail: 'buffer exceeds MAX_EDITOR_BUFFER_LINES' })
      }
      if (candidateLines.length > this.limit('MAX_SOURCE_FILE_LINES')) {
        return this.fail('OversizeInput', cctx, { subject: documentId.value, field: '/operations', detail: 'buffer exceeds MAX_SOURCE_FILE_LINES' })
      }
      const candidateText = candidateLines.join('\n') + (currentValidated.value.graph.file.finalNewline ? '\n' : '')
      if (Buffer.byteLength(candidateText, 'utf8') > this.limit('MAX_SOURCE_FILE_BYTES')) {
        return this.fail('FileTooLarge', cctx, { subject: documentId.value, field: '/operations', detail: 'candidate exceeds MAX_SOURCE_FILE_BYTES' })
      }
      const parsed = await this.deps.graph.parseFile({
        path: currentValidated.value.graph.file.path,
        language: currentValidated.value.graph.file.language,
        text: candidateText,
        previousGraph: currentValidated.value.graph,
        correlationId: cctx.correlationId
      }, { clock: this.deps.clock })
      if (!parsed.ok) return parsed
      const candidateValidated = this.deps.graph.validateGraph({ graph: parsed.value, correlationId: cctx.correlationId })
      if (!candidateValidated.ok) return candidateValidated
      if (candidateValidated.value.graph.file.path !== currentValidated.value.graph.file.path ||
          candidateValidated.value.graph.file.language !== currentValidated.value.graph.file.language) {
        return this.fail('SchemaMismatch', cctx, { subject: documentId.value, field: '/graph/file', detail: 'candidate path/language changed' })
      }
      const candidateCompiled = this.deps.graph.compileExport({
        graph: candidateValidated.value.graph,
        revision: current.value.revision + 1,
        correlationId: cctx.correlationId
      })
      if (!candidateCompiled.ok) return candidateCompiled
      if (saveFence.active && saveWriteMode === 'sections') {
        const validatedSection = validateFencedSectionEdit({
          baseGraph: currentValidated.value.graph,
          baseRevision: current.value.revision,
          expectedBaseGraphHash: currentValidated.value.graphHash,
          candidateGraph: candidateValidated.value.graph,
          sections: saveSections,
          correlationId: cctx.correlationId
        })
        if (!validatedSection.ok) return validatedSection as Outcome<never>
      }

      // Review Required staging branch (D-19/D-23) before any authority write.
      const saveReviewRequested =
        (ctx.review.policyEnabled === true || ctx.review.stageRequired === true) &&
        (ctx.origin === 'llm' || ctx.origin === 'mcp')
      if (saveReviewRequested) {
        const meta = this.validateReviewStagingMetadata('emerald.file.save', ctx, cctx)
        if (!meta.ok) return meta
        if (ctx.origin === 'llm' || ctx.origin === 'mcp') {
          const ranges = changedLineRanges(ops, baseLines.length)
          const target: ReviewTarget = {
            documentId: documentId.value,
            path: currentValidated.value.graph.file.path,
            baseRevision: current.value.revision,
            graphHash: currentValidated.value.graphHash,
            candidateGraphHash: candidateValidated.value.graphHash,
            highlightRanges: ranges,
            priorState: 'existing'
          }
          const candidateChange: Record<string, unknown> = {
            kind: 'save',
            documentId: documentId.value,
            path: currentValidated.value.graph.file.path,
            language: currentValidated.value.graph.file.language,
            graph: candidateValidated.value.graph,
            title: current.value.title,
            tags: descriptiveTags(current.value.tags),
            baseRevision: current.value.revision,
            operations: ops
          }
          const projectIdForReview = current.value.tags.find((t) => t.startsWith('project:'))?.slice('project:'.length) ??
            (await this.resolveProjectIdForDocument(documentId.value, cctx)) ?? 'prj-review'
          const staged = await this.stageOwnReview('emerald.file.save', ctx, cctx, {
            projectId: projectIdForReview,
            targets: [target],
            candidateChange
          })
          if (!staged.ok) return staged
          return ok(staged.value)
        }
      }

      const commit = await this.deps.store.commitFile({
        documentId: documentId.value,
        baseRevision: current.value.revision,
        graph: candidateValidated.value.graph,
        title: current.value.title,
        tags: descriptiveTags(current.value.tags),
        expectedGraphHash: currentValidated.value.graphHash,
        correlationId: cctx.correlationId
      })
      if (!commit.ok) return commit
      const revision = commit.value.revision
      let verification: 'matched' | 'mismatch' = 'matched'
      let committedSha = candidateCompiled.value.sha256
      let committedLineCount = candidateCompiled.value.lineCount
      try {
        const reread = await this.deps.store.getFileDocument({ documentId: documentId.value, correlationId: cctx.correlationId })
        if (reread.ok) {
          const recompiled = this.deps.graph.compileExport({ graph: reread.value.graph, revision, correlationId: cctx.correlationId })
          if (recompiled.ok) {
            committedSha = recompiled.value.sha256
            committedLineCount = recompiled.value.lineCount
            verification = recompiled.value.sha256 === candidateCompiled.value.sha256 ? 'matched' : 'mismatch'
          } else {
            verification = 'mismatch'
          }
        } else {
          verification = 'mismatch'
        }
      } catch {
        verification = 'mismatch'
      }
      const committedAt = this.deps.clock.now()
      const receipt: SaveReceipt = {
        documentId: documentId.value,
        revision,
        path: currentValidated.value.graph.file.path,
        contentHash: candidateValidated.value.graph.file.contentHash,
        graphHash: commit.value.graphHash,
        exportSha256: committedSha,
        verification,
        lineCount: committedLineCount,
        committedAt,
        correlationId: cctx.correlationId
      }
      if (verification === 'matched') {
        await this.clearDraft(documentId.value)
      } else {
        const existing = this.drafts.get(documentId.value)
        // The candidate lines already include the applied operations; keep them
        // as the mismatch draft base with no retained delta to avoid double-apply.
        const kept: EditorDraft = existing
          ? { ...existing, baseRevision: revision, baseLines: candidateLines, operations: [], state: 'dirty', dirty: true }
          : makeDraft({
              documentId: documentId.value,
              path: currentValidated.value.graph.file.path,
              baseRevision: revision,
              baseLines: candidateLines,
              operations: [],
              state: 'dirty'
            })
        await this.persistDraft(kept)
        this.emitIntegrityWarning(
          'save-file-integrity',
          'save-file',
          cctx,
          documentId.value,
          `expected=${candidateCompiled.value.sha256.slice(0, 12)} observed=${committedSha.slice(0, 12)}`
        )
      }
      emitEvent(this.events, 'emerald.file.changed', {
        documentId: documentId.value,
        revision,
        path: receipt.path,
        graphHash: receipt.graphHash,
        exportSha256: receipt.exportSha256
      }, { quiet: true })
      if (this.logSink) {
        emitInfo(this.logSink, 'editor-ui', 'save-file', 'save-file', cctx, this.deps.clock, {
          subject: documentId.value,
          detail: `revision=${revision} verification=${verification}`
        })
      }
      return ok(receipt)
    } catch {
      return this.fail('InternalError', cctx, { subject: typeof (args as { documentId?: unknown })?.documentId === 'string' ? 'document' : 'save', detail: 'save failed' })
    }
  }

  private draftLimits(): DraftLimits {
    return {
      maxOps: this.limit('MAX_CASCADE_EDITS'),
      maxLineLength: this.limit('MAX_LINE_LENGTH_CHARS'),
      maxBufferLines: this.limit('MAX_EDITOR_BUFFER_LINES'),
      maxSourceLines: this.limit('MAX_SOURCE_FILE_LINES'),
      maxSourceBytes: this.limit('MAX_SOURCE_FILE_BYTES'),
      maxToolArgBytes: this.limit('MAX_TOOL_ARG_BYTES')
    }
  }

  private async resolveImportProfile(
    importProfileId: string,
    ctx: CorrelationContext
  ): Promise<Outcome<ImportProfile>> {
    const catalog = this.deps.importProfiles
    try {
      if (catalog?.unavailable === true || catalog?.available === false) {
        return this.fail('ProviderUnavailable', ctx, { subject: importProfileId, field: '/importProfileId', detail: 'import profile catalog unavailable' })
      }
      if (typeof catalog?.isAvailable === 'function') {
        const available = await Promise.resolve(catalog.isAvailable())
        if (!available) return this.fail('ProviderUnavailable', ctx, { subject: importProfileId, field: '/importProfileId', detail: 'import profile catalog unavailable' })
      }
      let raw: unknown
      const catalogAny = catalog as unknown
      if (typeof catalog?.resolve === 'function') raw = await Promise.resolve(catalog.resolve(importProfileId))
      else if (typeof catalog?.get === 'function') raw = await Promise.resolve(catalog.get(importProfileId))
      else if (catalogAny instanceof Map) raw = catalogAny.get(importProfileId)
      else if (Array.isArray(catalogAny)) raw = catalogAny.find((p) => (p as ImportProfile | undefined)?.id === importProfileId)
      else if (catalog?.profiles instanceof Map) raw = catalog.profiles.get(importProfileId)
      else if (Array.isArray(catalog?.profiles)) raw = catalog.profiles.find((p) => p.id === importProfileId)
      else if (isPlainObject(catalog?.profiles)) raw = (catalog.profiles as Record<string, ImportProfile>)[importProfileId]
      if (raw && isPlainObject(raw) && typeof (raw as { ok?: unknown }).ok === 'boolean') {
        const outcome = raw as unknown as Outcome<ImportProfile>
        if (!outcome.ok) return outcome
        raw = outcome.value
      }
      if (raw === undefined || raw === null) {
        return this.fail('NotAuthorized', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'import profile is not approved' })
      }
      if (!isPlainObject(raw)) return this.fail('InvalidArgument', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'malformed import profile' })
      const profile = raw as unknown as ImportProfile
      if (profile.id !== undefined && profile.id !== importProfileId) {
        return this.fail('InvalidArgument', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'import profile id mismatch' })
      }
      if (typeof profile.rootRef !== 'string' || profile.rootRef.length === 0 || profile.rootRef.length > 256) {
        return this.fail('InvalidArgument', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'import profile root malformed' })
      }
      if (profile.approved === false || profile.unapproved === true) {
        return this.fail('NotAuthorized', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'import profile is not approved' })
      }
      return ok(profile)
    } catch {
      return this.fail('InvalidArgument', ctx, { subject: 'import-profile', field: '/importProfileId', detail: 'import profile catalog malformed' })
    }
  }

  private async resolveProjectIdForDocument(documentId: string, ctx: CorrelationContext): Promise<string | undefined> {
    try {
      if (this.activeProject) return this.activeProject.projectId
      const projects = await this.deps.store.listProjects({ correlationId: ctx.correlationId })
      if (!projects.ok) return undefined
      for (const summary of projects.value) {
        const project = await this.deps.store.getProject({ projectId: summary.projectId, correlationId: ctx.correlationId })
        if (!project.ok) continue
        const files = await this.deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: ctx.correlationId })
        if (files.ok && files.value.some((f) => f.documentId === documentId)) return summary.projectId
      }
    } catch {
      /* fall through to caller fallback */
    }
    return undefined
  }

  private buildManifestGraph(
    project: ProjectHandle,
    files: ReadonlyArray<{ path: string; documentId: string; language: string; contentHash: string; revision: number }>
  ): SourceFileGraph {
    const sorted = [...files].sort((a, b) => sortStrings(a.path, b.path))
    const contentHash = sha256Hex(canonicalJsonString({ projectId: project.projectId, name: project.name, files: sorted }))
    return {
      schema: 'emerald-code-graph/1',
      documentType: 'project-manifest',
      file: {
        path: 'emerald.project.json',
        language: 'json',
        contentHash,
        finalNewline: false,
        lineCount: 0,
        originalEol: 'lf',
        adapterVersion: '1'
      },
      root: {
        id: 'f:root',
        value: {
          kind: 'project',
          schema: 'emerald-code-graph/1',
          projectId: project.projectId,
          name: project.name,
          files: sorted
        }
      },
      blocks: [],
      lines: [],
      declarations: [],
      invocations: [],
      relations: []
    } as SourceFileGraph
  }

  private async compensateCreatedDocument(documentId: string, ctx: CorrelationContext): Promise<boolean> {
    const store = this.deps.store as unknown as { deleteDocument?: (input: unknown) => Promise<unknown> | unknown; deleteSourceDocument?: (input: unknown) => Promise<unknown> | unknown }
    try {
      if (typeof store.deleteSourceDocument === 'function') {
        const out = await Promise.resolve(store.deleteSourceDocument({ documentId, correlationId: ctx.correlationId })) as Outcome<unknown> | undefined
        if (out && typeof out === 'object' && 'ok' in out) return out.ok === true
        return true
      }
      if (typeof store.deleteDocument === 'function') {
        const out = await Promise.resolve(store.deleteDocument({ documentId, correlationId: ctx.correlationId })) as Outcome<unknown> | undefined
        if (out && typeof out === 'object' && 'ok' in out) return out.ok === true
        return true
      }
    } catch {
      return false
    }
    return false
  }

  async importFile(args: unknown, ctx: EditorToolContext): Promise<Outcome<ImportReceipt | ReviewStageResult>> {
    const cctx = ctxOf(ctx)
    const result = await this.importFileImpl(args, ctx, cctx)
    return this.finish('import-file', cctx, result)
  }

  private async importFileImpl(
    args: unknown,
    ctx: EditorToolContext,
    cctx: CorrelationContext & { readonly requestId?: string; readonly actor?: string }
  ): Promise<Outcome<ImportReceipt | ReviewStageResult>> {
    try {
      const reviewMeta = this.validateCanonicalReviewMetadata('emerald.file.import', ctx, cctx)
      if (!reviewMeta.ok) return reviewMeta
      const closed = this.validateClosedArgs(args, ['projectId', 'importProfileId', 'path', 'language'], ['projectId', 'importProfileId', 'path'], cctx)
      if (!closed.ok) return closed
      const a = closed.value
      const projectId = this.validateProjectId(a.projectId, cctx)
      if (!projectId.ok) return projectId
      if (typeof a.importProfileId !== 'string' || a.importProfileId.length === 0 || a.importProfileId.length > 128 || hasLoneSurrogate(a.importProfileId)) {
        return this.fail('InvalidArgument', cctx, { field: '/importProfileId', detail: 'invalid importProfileId' })
      }
      if (typeof a.path !== 'string') return this.fail('InvalidArgument', cctx, { field: '/path' })
      if (a.path.includes('..')) {
        // Path jail: explicit traversal syntax is refused as PathOutsideProject before any read.
        return this.fail('PathOutsideProject', cctx, { field: '/path', detail: 'path escapes approved import root' })
      }
      const pathCheck = validateProjectPath(a.path, cctx)
      if (!pathCheck.ok) return this.fail(pathCheck.refusal.name, cctx, { field: '/path', detail: pathCheck.refusal.detail })
      const importFence = fenceOf(ctx)
      if (importFence.active) {
        const scope = evaluateAgentFenceFileScope(importFence, { projectId: projectId.value, path: pathCheck.value }, cctx)
        if (!scope.ok) return scope as Outcome<never>
        if (!scope.value.active || !scope.value.write || scope.value.write.kind !== 'whole') {
          return this.fail('AgentFenceDenied', cctx, { subject: pathCheck.value, field: '/path', detail: 'fenced import requires whole-file write grant' })
        }
      }
      if (a.language !== undefined && (typeof a.language !== 'string' || a.language.length === 0 || a.language.length > 32)) {
        return this.fail('InvalidArgument', cctx, { field: '/language' })
      }
      const profile = await this.resolveImportProfile(a.importProfileId, cctx)
      if (!profile.ok) return profile
      const ext = extensionOf(pathCheck.value)
      const allowedExtensions = profile.value.allowedExtensions ?? profile.value.extensions
      const language = typeof a.language === 'string' ? a.language : EXT_LANGUAGE[ext]
      if (language === undefined) {
        return this.fail('UnsupportedLanguage', cctx, { subject: pathCheck.value, field: '/path', detail: 'no parser adapter for extension' })
      }
      if (language !== 'typescript' && language !== 'javascript') {
        return this.fail('UnsupportedLanguage', cctx, { subject: pathCheck.value, field: '/language', detail: 'no registered parser adapter for language' })
      }
      if (allowedExtensions && !allowedExtensions.map((e) => e.toLowerCase()).includes(ext)) {
        return this.fail('NotAuthorized', cctx, { subject: a.importProfileId, field: '/path', detail: 'extension not allowed by import profile' })
      }
      const fsRead = await this.deps.fs.readImportFile({
        rootRef: profile.value.rootRef,
        path: pathCheck.value,
        correlationId: cctx.correlationId,
        maxBytes: this.limit('MAX_SOURCE_FILE_BYTES')
      })
      if (!fsRead.ok) return fsRead
      const bytes: ImportFileBytes = fsRead.value
      if (bytes.bytes.byteLength > this.limit('MAX_SOURCE_FILE_BYTES')) {
        return this.fail('FileTooLarge', cctx, { subject: pathCheck.value, field: '/path', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
      }
      const text = normalizeText(typeof bytes.text === 'string' ? bytes.text : '')
      if (Buffer.byteLength(text, 'utf8') > this.limit('MAX_SOURCE_FILE_BYTES')) {
        return this.fail('FileTooLarge', cctx, { subject: pathCheck.value, field: '/path', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
      }
      const parsed = await this.deps.graph.parseFile({
        path: pathCheck.value,
        language,
        text,
        correlationId: cctx.correlationId
      }, { clock: this.deps.clock })
      if (!parsed.ok) return parsed
      const validated = this.deps.graph.validateGraph({ graph: parsed.value, correlationId: cctx.correlationId })
      if (!validated.ok) return validated
      const compiled = this.deps.graph.compileExport({ graph: validated.value.graph, revision: 0, correlationId: cctx.correlationId })
      if (!compiled.ok) return compiled

      const project = await this.deps.store.getProject({ projectId: projectId.value, correlationId: cctx.correlationId })
      if (!project.ok) return project
      const existingFiles = await this.deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: cctx.correlationId })
      if (!existingFiles.ok) return existingFiles
      const existingSamePath = existingFiles.value.find((f) => f.path === pathCheck.value)
      if (existingSamePath) {
        const isOrphan = existingSamePath.revision === 0 && existingSamePath.contentHash === EMPTY_SHA256
        if (!isOrphan) {
          return this.fail('FileAlreadyExists', cctx, { subject: pathCheck.value, field: '/path', detail: 'file already exists in project' })
        }
      }
      const lineCount = Math.max(1, validated.value.graph.lines.length)
      const highlightRanges = [{ startLine: 1, endLine: lineCount }]
      const pendingDocumentId = `pending-${sha256Hex(`${projectId.value}:${pathCheck.value}`).slice(0, 24)}`
      const title = pathCheck.value
      const tags = ['emerald:doc:source-file', `project:${projectId.value}`]

      const importReviewRequested =
        (ctx.review.policyEnabled === true || ctx.review.stageRequired === true) &&
        (ctx.origin === 'llm' || ctx.origin === 'mcp')
      if (importReviewRequested) {
        const meta = this.validateReviewStagingMetadata('emerald.file.import', ctx, cctx)
        if (!meta.ok) return meta
        if (ctx.origin === 'llm' || ctx.origin === 'mcp') {
          const target: ReviewTarget = {
            documentId: pendingDocumentId,
            path: pathCheck.value,
            baseRevision: 0,
            graphHash: '0'.repeat(64),
            candidateGraphHash: validated.value.graphHash,
            highlightRanges,
            priorState: 'absent'
          }
          const candidateChange = {
            kind: 'import',
            projectId: projectId.value,
            path: pathCheck.value,
            language,
            graph: validated.value.graph,
            title,
            tags: descriptiveTags(tags),
            manifestBaseRevision: project.value.revision
          }
          const staged = await this.stageOwnReview('emerald.file.import', ctx, cctx, {
            projectId: projectId.value,
            targets: [target],
            candidateChange
          })
          if (!staged.ok) return staged
          return ok(staged.value)
        }
      }

      const created = await this.deps.store.createSourceDocument({
        wikiId: project.value.wikiId,
        projectId: projectId.value,
        path: pathCheck.value,
        correlationId: cctx.correlationId
      })
      if (!created.ok) return created
      const committed = await this.deps.store.commitFile({
        documentId: created.value.documentId,
        baseRevision: created.value.revision,
        graph: validated.value.graph,
        title,
        tags: descriptiveTags(tags),
        correlationId: cctx.correlationId
      })
      if (!committed.ok) {
        await this.compensateCreatedDocument(created.value.documentId, cctx)
        return committed
      }
      const fileEntry = {
        path: pathCheck.value,
        documentId: created.value.documentId,
        language,
        contentHash: validated.value.graphHash ?? validated.value.graphHash,
        revision: committed.value.revision
      }
      // Real gnosis-store owns manifest updates atomically on createSourceDocument/commitFile.
      // Verify that first; only legacy/non-owning stores fall back to an explicit manifest batch.
      let storeOwnsManifest = false
      try {
        const afterFiles = await this.deps.store.listFiles({ wikiId: project.value.wikiId, correlationId: cctx.correlationId })
        if (afterFiles.ok) {
          const entry = afterFiles.value.find((f) => f.path === pathCheck.value && f.documentId === created.value.documentId)
          if (entry && entry.revision === committed.value.revision) storeOwnsManifest = true
        }
      } catch {
        storeOwnsManifest = false
      }
      let manifestSync: 'applied' | 'pending-repair' = 'applied'
      let manifestOk = storeOwnsManifest
      const manifestEntryContentHash = validated.value.graphHash ?? validated.value.graph.file.contentHash
      fileEntry.contentHash = manifestEntryContentHash
      for (let attempt = 0; !storeOwnsManifest && attempt < 2; attempt += 1) {
        try {
          let freshProject = project.value
          let currentFiles = existingFiles.value.map((f) => ({
            path: f.path,
            documentId: f.documentId,
            language: f.language,
            contentHash: f.contentHash,
            revision: f.revision
          }))
          if (attempt > 0) {
            const rereadProject = await this.deps.store.getProject({ projectId: projectId.value, correlationId: cctx.correlationId })
            if (rereadProject.ok) freshProject = rereadProject.value
            const rereadFiles = await this.deps.store.listFiles({ wikiId: freshProject.wikiId, correlationId: cctx.correlationId })
            if (rereadFiles.ok) currentFiles = rereadFiles.value.map((f) => ({ path: f.path, documentId: f.documentId, language: f.language, contentHash: f.contentHash, revision: f.revision }))
          }
          const merged = [...currentFiles.filter((f) => f.path !== fileEntry.path && f.documentId !== fileEntry.documentId), fileEntry]
          const manifestGraph = this.buildManifestGraph(freshProject, merged)
          const batch = await this.deps.store.commitBatch({
            correlationId: cctx.correlationId,
            operations: [{
              documentId: freshProject.manifestDocumentId,
              baseRevision: freshProject.revision,
              graph: manifestGraph,
              title: freshProject.name,
              tags: descriptiveTags([`project:${freshProject.projectId}`]),
              label: `manifest sync ${pathCheck.value}`
            }]
          })
          if (batch.ok) {
            manifestOk = true
            this.activeProject = { ...freshProject, revision: freshProject.revision + 1 }
            break
          }
          if (batch.refusal.name !== 'ConflictError') break
        } catch {
          break
        }
      }
      if (!manifestOk) {
        manifestSync = 'pending-repair'
        this.emitIntegrityWarning(
          'import-file-integrity',
          'import-file',
          cctx,
          created.value.documentId,
          `manifestSync=pending-repair pathTag=${pathCheck.value}`
        )
      }
      emitEvent(this.events, 'emerald.file.changed', {
        documentId: created.value.documentId,
        revision: committed.value.revision,
        path: pathCheck.value,
        graphHash: committed.value.graphHash,
        exportSha256: compiled.value.sha256
      }, { quiet: true })
      emitEvent(this.events, 'emerald.project.changed', {
        projectId: projectId.value,
        wikiId: project.value.wikiId,
        manifestDocumentId: project.value.manifestDocumentId,
        revision: this.activeProject?.revision ?? project.value.revision,
        name: project.value.name
      }, { quiet: true })
      if (this.logSink) {
        emitInfo(this.logSink, 'editor-ui', 'import-file', 'import-file', cctx, this.deps.clock, {
          subject: created.value.documentId,
          detail: `revision=${committed.value.revision} manifestSync=${manifestSync}`
        })
      }
      return ok({
        documentId: created.value.documentId,
        revision: committed.value.revision,
        path: pathCheck.value,
        exportSha256: compiled.value.sha256,
        manifestSync
      })
    } catch {
      return this.fail('InternalError', cctx, { subject: 'import', detail: 'import failed' })
    }
  }

  // --------------------------------------------------------- review actions

  reviewApprove(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>> {
    return this.reviewActions.approve(args, ctx as EditorActionContext)
  }

  reviewReject(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>> {
    return this.reviewActions.reject(args, ctx as EditorActionContext)
  }

  reviewRevise(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewActionResult>> {
    return this.reviewActions.revise(args, ctx as EditorActionContext)
  }

  reviewBulk(args: unknown, ctx: EditorToolContext): Promise<Outcome<ReviewBulkResult>> {
    return this.reviewActions.bulk(args, ctx as EditorActionContext)
  }

  // --------------------------------------------------------- bus consumers

  async handleSearchOpenFile(payload: unknown): Promise<Outcome<{ readonly documentId: string; readonly line: number }>> {
    const correlationId = this.boundaryCorrelation()
    const ctx: CorrelationContext = { correlationId }
    const fail = (name: Parameters<typeof refuse>[0], field: string, detail: string): Outcome<never> => {
      const out = refuse(name, ctx, { field, detail })
      this.emitRefusalOnce('open-file', out.refusal, ctx)
      return out
    }
    try {
      if (!isPlainObject(payload)) return fail('InvalidArgument', '/', 'expected openFile payload object')
      for (const key of Object.keys(payload)) {
        if (key !== 'documentId' && key !== 'line') return fail('UnknownField', `/${key}`, 'unrecognized key')
      }
      if (!Object.prototype.hasOwnProperty.call(payload, 'documentId') || payload.documentId === undefined) {
        return fail('MissingField', '/documentId', 'required field missing')
      }
      if (!Object.prototype.hasOwnProperty.call(payload, 'line') || payload.line === undefined) {
        return fail('MissingField', '/line', 'required field missing')
      }
      const documentId = this.validateDocumentId(payload.documentId, ctx)
      if (!documentId.ok) return fail(documentId.refusal.name, '/documentId', documentId.refusal.detail ?? 'invalid documentId')
      if (typeof payload.line !== 'number' || !Number.isInteger(payload.line)) return fail('InvalidArgument', '/line', 'line must be an integer')
      if (payload.line < 1) return fail('ValueOutOfRange', '/line', 'line must be >= 1')
      const syntheticCtx = {
        principal: 'window-event',
        actor: 'window-event',
        authorship: 'User' as const,
        roles: ['user'],
        kind: 'human' as const,
        transport: 'window',
        invocation: { opaque: Symbol('event') } as unknown as InvocationHandle,
        origin: 'human' as const,
        review: {
          policyEnabled: false,
          reviewGated: false,
          stageRequired: false,
          actingAgent: { principalId: 'window-event', transport: 'window', tool: 'emerald.file.read_source', correlationId }
        },
        correlationId,
        tool: 'emerald.file.read_source',
        at: this.deps.clock.now()
      } as unknown as EditorToolContext
      const source = await this.readSourceImpl({ documentId: documentId.value }, ctx)
      if (!source.ok) {
        this.emitRefusalOnce('open-file', source.refusal, ctx)
        return source as unknown as Outcome<never>
      }
      if (payload.line > source.value.totalLines && !(source.value.totalLines === 0 && payload.line === 1)) {
        return fail('ValueOutOfRange', '/line', 'line exceeds totalLines')
      }
      const tabs = this.mainCtx?.tabs
      if (tabs && typeof tabs.open === 'function') {
        try {
          const opened = await Promise.resolve(tabs.open('editor', {
            target: `editor-${documentId.value}`,
            label: source.value.path,
            id: `editor-${documentId.value}`
          }))
          const rowId = isPlainObject(opened) && typeof opened.id === 'string'
            ? opened.id
            : `emerald-editor:editor-${documentId.value}`
          if (typeof tabs.focus === 'function') await Promise.resolve(tabs.focus(rowId))
        } catch {
          /* tab failures are foundation-owned; read remains valid */
        }
      }
      void syntheticCtx
      return ok({ documentId: documentId.value, line: payload.line })
    } catch {
      const out = refuse('InternalError', ctx, { detail: 'open-file event failed' })
      this.emitRefusalOnce('open-file', out.refusal, ctx)
      return out
    }
  }

  private boundaryCorrelation(): string {
    try {
      const minted = this.deps.ids.mint('correlation')
      if (isCorrelation(minted)) return minted
    } catch {
      /* fall through */
    }
    return 'corr-open-file-event'
  }

  private buildArgSchemas(): Record<string, Record<string, unknown>> {
    const operationSchema = {
      type: 'array',
      required: true,
      maxItems: this.limit('MAX_CASCADE_EDITS'),
      items: {
        type: 'union',
        discriminator: 'kind',
        variants: {
          replaceLine: {
            kind: { type: 'string', required: true },
            line: { type: 'number', required: true, min: 1 },
            text: { type: 'string', required: true, max: this.limit('MAX_LINE_LENGTH_CHARS') }
          },
          insertLine: {
            kind: { type: 'string', required: true },
            afterLine: { type: 'number', required: true, min: 0 },
            text: { type: 'string', required: true, max: this.limit('MAX_LINE_LENGTH_CHARS') }
          },
          deleteLine: {
            kind: { type: 'string', required: true },
            line: { type: 'number', required: true, min: 1 }
          },
          replaceRange: {
            kind: { type: 'string', required: true },
            startLine: { type: 'number', required: true, min: 1 },
            endLine: { type: 'number', required: true, min: 1 },
            text: { type: 'string', required: true, max: this.limit('MAX_LINE_LENGTH_CHARS') * 64 }
          }
        }
      }
    }
    const filterSchema = {
      type: 'object',
      fields: {
        agent: { type: 'string' },
        tool: { type: 'string' },
        subdirectory: { type: 'string' },
        origin: { type: 'string' },
        targetDocument: { type: 'string' },
        status: { type: 'string' },
        timeRange: {
          type: 'object',
          fields: {
            from: { type: 'string' },
            to: { type: 'string' }
          }
        },
        metadataSearch: { type: 'string', max: this.limit('MAX_SEARCH_QUERY_CHARS') }
      }
    }
    const reviewArgs = {
      reviewId: { type: 'string', required: true, max: 128 },
      comment: { type: 'string', max: this.limit('MAX_REVIEW_COMMENT_CHARS') }
    }
    return {
      'emerald.capabilities': {},
      'emerald.agent.scoped': {
        tool: { type: 'string', required: true, max: 128 },
        argsJson: { type: 'string', required: true, max: this.limit('MAX_TOOL_ARG_BYTES') },
        requestFenceJson: { type: 'string', max: this.limit('MAX_FENCE_REQUEST_BYTES') }
      },
      'emerald.project.open': {
        name: { type: 'string', required: true, max: this.limit('MAX_PROJECT_NAME_CHARS') },
        projectId: { type: 'string' }
      },
      'emerald.project.list': {},
      'emerald.file.read_graph': { documentId: { type: 'string', required: true, max: 128 } },
      'emerald.file.read_source': {
        documentId: { type: 'string', required: true, max: 128 },
        startLine: { type: 'number', min: 1 },
        endLine: { type: 'number', min: 1 }
      },
      'emerald.file.import': {
        projectId: { type: 'string', required: true, max: 128 },
        importProfileId: { type: 'string', required: true, max: 128 },
        path: { type: 'string', required: true, max: this.limit('MAX_PATH_CHARS') },
        language: { type: 'string', max: 32 }
      },
      'emerald.file.save': {
        documentId: { type: 'string', required: true, max: 128 },
        baseRevision: { type: 'number', required: true, min: 0 },
        operations: operationSchema
      },
      'emerald.file.export': { documentId: { type: 'string', required: true, max: 128 } },
      'emerald.symbol.find': {
        documentId: { type: 'string', max: 128 },
        query: { type: 'string', required: true, max: this.limit('MAX_SEARCH_QUERY_CHARS') },
        kind: { type: 'string', max: 64 }
      },
      'emerald.review.approve': reviewArgs,
      'emerald.review.reject': reviewArgs,
      'emerald.review.revise': reviewArgs,
      'emerald.review.bulk': {
        bulkAction: {
          type: 'string',
          required: true,
          enum: [...(REVIEW_POLICY.queuePane.bulkActions as readonly string[])]
        },
        filter: { ...filterSchema, required: true },
        reviewIdSnapshot: { type: 'array', required: true, maxItems: this.limit('MAX_PENDING_REVIEWS'), items: { type: 'string', max: 128 } },
        expectedCount: { type: 'number', required: true, min: 0, max: this.limit('MAX_PENDING_REVIEWS') },
        comment: { type: 'string', max: this.limit('MAX_REVIEW_COMMENT_CHARS') }
      }
    }
  }

  private handlerFor(tool: string): ToolHandler {
    const wrap = (fn: (args: unknown, ctx: EditorToolContext) => Promise<Outcome<unknown>>): ToolHandler =>
      async (args, ctx) => fn(args, ctx as unknown as EditorToolContext)
    switch (tool) {
      case 'emerald.capabilities': return wrap((a, c) => this.capabilities(a, c))
      case 'emerald.agent.scoped': return wrap((a, c) => this.agentScoped(a, c))
      case 'emerald.project.open': return wrap((a, c) => this.openProject(a, c))
      case 'emerald.project.list': return wrap((a, c) => this.listProjects(a, c))
      case 'emerald.file.read_graph': return wrap((a, c) => this.readGraph(a, c))
      case 'emerald.file.read_source': return wrap((a, c) => this.readSource(a, c))
      case 'emerald.file.import': return wrap((a, c) => this.importFile(a, c))
      case 'emerald.file.save': return wrap((a, c) => this.saveFile(a, c))
      case 'emerald.file.export': return wrap((a, c) => this.exportFile(a, c))
      case 'emerald.symbol.find': return wrap((a, c) => this.findSymbol(a, c))
      case 'emerald.review.approve': return wrap((a, c) => this.reviewApprove(a, c))
      case 'emerald.review.reject': return wrap((a, c) => this.reviewReject(a, c))
      case 'emerald.review.revise': return wrap((a, c) => this.reviewRevise(a, c))
      case 'emerald.review.bulk': return wrap((a, c) => this.reviewBulk(a, c))
      default: return async () => refuse('ToolNotFound', { correlationId: 'editor-register' }, { subject: tool, field: 'tool' })
    }
  }

  private currentFencePolicy(): Outcome<AgentFencePolicySnapshot | null> {
    try {
      if (typeof this.deps.fencePolicyProvider === 'function') {
        const supplied = this.deps.fencePolicyProvider()
        if (!supplied.ok) return supplied
        if (supplied.value === null) return ok(null)
        const checked = validateAgentFencePolicySnapshot(supplied.value, { correlationId: 'editor-fence-provider' })
        return checked.ok ? checked : checked
      }
      if (this.deps.fencePolicy !== undefined) return ok(this.deps.fencePolicy)
      if (this.deps.fencePolicyPath !== undefined) {
        if (this.fencePolicyLoad === undefined) return refuse('ApprovalRequired', { correlationId: 'editor-fence-load' }, { field: 'fencePolicy', detail: 'operator agent fence policy not loaded' })
        return this.fencePolicyLoad
      }
      return ok(null)
    } catch {
      return refuse('InternalError', { correlationId: 'editor-fence' }, { field: 'fencePolicy', detail: 'agent fence policy resolution failed' })
    }
  }

  private async reloadAgentFencePolicy(cctx: CorrelationContext): Promise<Outcome<AgentFencePolicySnapshot | null>> {
    if (this.deps.fencePolicyPath === undefined) {
      this.fencePolicyLoad = ok(this.deps.fencePolicy ?? null)
      return this.fencePolicyLoad
    }
    const loaded = await readAgentFencePolicyFile(this.deps.fencePolicyPath, cctx)
    this.fencePolicyLoad = loaded
    return loaded
  }

  private fenceSettingsView() {
    const section = agentFenceSettingsSection()
    const loaded = this.fencePolicyLoad
    let status = 'Not loaded yet'
    let active = false
    let policyId: string | undefined
    let policyVersion: number | undefined
    let policyDigest: string | undefined
    let requireFenceForAgents: boolean | undefined
    if (loaded !== undefined) {
      if (!loaded.ok) status = `Refused: ${loaded.refusal.name}`
      else if (loaded.value === null) status = 'Unconfigured'
      else {
        active = true
        policyId = loaded.value.policies[0]?.policyId
        policyVersion = loaded.value.policies[0]?.policyVersion
        policyDigest = loaded.value.policyDigest
        requireFenceForAgents = loaded.value.requireFenceForAgents
        status = `Loaded ${loaded.value.policies.length} polic${loaded.value.policies.length === 1 ? 'y' : 'ies'}`
      }
    }
    return {
      ...(this.deps.fencePolicyPath !== undefined ? { path: this.deps.fencePolicyPath } : {}),
      status,
      active,
      ...(policyId !== undefined ? { policyId } : {}),
      ...(policyVersion !== undefined ? { policyVersion } : {}),
      ...(policyDigest !== undefined ? { policyDigest } : {}),
      ...(requireFenceForAgents !== undefined ? { requireFenceForAgents } : {}),
      regionId: section.regionId
    }
  }

  private authorFenceSettings(ctx: MainHalfCtx): void {
    if (typeof ctx.graph !== 'function') return
    const view = this.fenceSettingsView()
    try {
      ctx.graph({ parent: agentFenceSettingsSection().regionId, nodes: authorAgentFenceSettings(view) })
    } catch {
      /* settings paint failure must not break module activation */
    }
  }

  private registerFenceSettings(ctx: MainHalfCtx): void {
    const section = agentFenceSettingsSection()
    try {
      if (typeof ctx.action === 'function') {
        ctx.action(section.reloadAction, async () => {
          const loaded = await this.reloadAgentFencePolicy({ correlationId: 'editor-fence-reload' })
          this.authorFenceSettings(ctx)
          if (!loaded.ok) return `Refused: ${loaded.refusal.name}`
          return loaded.value === null ? 'No operator agent fence policy configured' : 'Operator agent fence policy reloaded'
        })
      }
      this.authorFenceSettings(ctx)
      if (this.deps.fencePolicyPath !== undefined && this.fencePolicyLoad === undefined) {
        void this.reloadAgentFencePolicy({ correlationId: 'editor-fence-initial' }).then(() => this.authorFenceSettings(ctx))
      }
    } catch {
      /* settings surface is optional; activation continues fail-closed on policy-dependent approvals */
    }
  }

  async agentScoped(args: unknown, ctx: EditorToolContext): Promise<Outcome<unknown>> {
    const cctx = ctxOf(ctx)
    try {
      const closed = this.validateClosedArgs(args, ['tool', 'argsJson', 'requestFenceJson'], ['tool', 'argsJson'], cctx)
      if (!closed.ok) return closed
      const a = closed.value
      if (typeof a.tool !== 'string' || a.tool.length === 0 || a.tool.length > 128) return this.fail('InvalidArgument', cctx, { field: '/tool' })
      if (a.tool === 'emerald.agent.scoped' || a.tool.startsWith('emerald.review.')) return this.fail('NotAuthorized', cctx, { subject: a.tool, field: '/tool', detail: 'wrapper may not invoke itself or human review tools' })
      if (typeof a.argsJson !== 'string' || Buffer.byteLength(a.argsJson, 'utf8') > this.limit('MAX_TOOL_ARG_BYTES')) return this.fail('InvalidArgument', cctx, { field: '/argsJson' })
      if (a.requestFenceJson !== undefined && (typeof a.requestFenceJson !== 'string' || Buffer.byteLength(a.requestFenceJson, 'utf8') > this.limit('MAX_FENCE_REQUEST_BYTES'))) return this.fail('InvalidArgument', cctx, { field: '/requestFenceJson' })
      let parsedArgs: unknown
      try { parsedArgs = parseJsonStrict(a.argsJson, { maxDepth: this.limit('MAX_BLOCK_DEPTH'), pointer: '' }) } catch { return this.fail('InvalidArgument', cctx, { field: '/argsJson', detail: 'argsJson must be canonical JSON' }) }
      if (!isPlainObject(parsedArgs)) return this.fail('InvalidArgument', cctx, { field: '/argsJson', detail: 'argsJson must encode an object' })
      let requestFence: unknown
      if (typeof a.requestFenceJson === 'string') {
        try { requestFence = parseJsonStrict(a.requestFenceJson, { maxDepth: this.limit('MAX_BLOCK_DEPTH'), pointer: '' }) } catch { return this.fail('InvalidArgument', cctx, { field: '/requestFenceJson', detail: 'requestFenceJson must be canonical JSON' }) }
      }
      const out = await invokeAgentScopedTool(this.deps.catalog as never, {
        tool: a.tool,
        args: parsedArgs,
        invocation: ctx.invocation,
        origin: ctx.origin,
        correlationId: cctx.correlationId,
        ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
        ...(requestFence !== undefined ? { requestFence } : {})
      }, cctx)
      if (!out.ok) return out
      const inner = out.value as { readonly data?: unknown }
      return ok(inner.data)
    } catch {
      return this.fail('InternalError', cctx, { subject: 'agent-scoped', detail: 'scoped tool invocation failed' })
    }
  }

  registerTools(ctx: MainHalfCtx): void {
    this.mainCtx = ctx
    try {
      this.hydration = this.hydrateDrafts()
    } catch {
      this.hydration = Promise.resolve(ok([]))
    }
    const schemas = this.buildArgSchemas()
    const owned = [
      'emerald.capabilities', 'emerald.agent.scoped', 'emerald.project.open', 'emerald.project.list',
      'emerald.file.read_graph', 'emerald.file.read_source', 'emerald.file.import',
      'emerald.file.save', 'emerald.file.export', 'emerald.symbol.find',
      'emerald.review.approve', 'emerald.review.reject', 'emerald.review.revise', 'emerald.review.bulk'
    ]
    const tools: ToolRegistration[] = []
    for (const tool of owned) {
      const row = TOOL_BY_NAME.get(tool)
      if (!row) continue
      tools.push({
        tool,
        internalName: `module:emerald-editor.${tool}`,
        group: row.group as never,
        mutates: row.mutates,
        uiAction: row.uiAction,
        minAiTier: row.minAiTier as never,
        argSchema: schemas[tool] as never,
        handler: this.handlerFor(tool)
      })
    }
    const declared = this.deps.catalog.declare({ module: 'emerald-editor', tools })
    this.declaration = declared
    if (!declared.ok) {
      this.emitRefusalOnce('register-tools', declared.refusal, { correlationId: isCorrelation(declared.refusal.correlationId) ? declared.refusal.correlationId : 'editor-register' })
    }
    const events = ctx.events ?? this.events
    if (events) {
      this.unsubscribeStageRequest = subscribeEvent(events, 'emerald.review.stageRequest', (payload) => this.reviewBus.onStageRequest(payload))
      this.unsubscribeOpenFile = subscribeEvent(events, 'emerald.search.openFile', (payload) => this.handleSearchOpenFile(payload))
    }
    this.registerFenceSettings(ctx)
  }

  declared(): Outcome<unknown> | undefined {
    return this.declaration
  }

  withdraw(): void {
    try {
      if (typeof this.unsubscribeStageRequest === 'function') this.unsubscribeStageRequest()
      if (typeof this.unsubscribeOpenFile === 'function') this.unsubscribeOpenFile()
      this.reviewBus.detach()
      this.reviewStore.withdraw()
      this.drafts.clear()
      this.draftKeys.clear()
      this.activeProject = undefined
    } catch {
      /* withdraw is idempotent and never throws */
    }
  }

  // ---------------------------------------------------------- UI authoring

  authorStage(input: EditorStageInput) {
    return authorEditorStage(input)
  }

  authorExplorer(input: ExplorerInput) {
    return authorExplorerPane(input)
  }

  authorSymbols(input: SymbolsInput) {
    return authorSymbolsPane(input)
  }

  authorReview(input: ReviewPaneInput) {
    return authorReviewPane(input)
  }

  authorHighlights(input: ReviewHighlightInput) {
    return authorReviewHighlights(input)
  }

  reviewList(filter: Parameters<ReviewStore['list']>[0]): ReviewListSnapshot {
    return this.reviewStore.list(filter)
  }
}

void formatSaveReceipt
void validateReviewId
void validateReviewComment
void metadataTargets
void (null as unknown as McpToolCatalogPort)
