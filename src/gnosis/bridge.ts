import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import { CONTRACTS, isRefusalName, limitValue } from '../shared/emerald/canonical.js'
import { canonicalJsonString, parseStructuredValue } from '../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome, type RefusalName } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import { decodeGnosisGraph, encodeGnosisGraph } from '../code-graph/gnosis-codec.js'
import { resolveLanguageForProjectPath } from '../code-graph/worktree-sync.js'
import { GIT_ABSENT_GRAPH_HASH } from '../shared/emerald/git.js'
import { validateGraph } from '../code-graph/validate.js'
import { projectFencedRead, validateFencedSectionEdit } from '../code-graph/fence.js'
import { evaluateAgentFenceDerivedScope, evaluateAgentFenceFileScope, evaluateAgentFenceWholeProjectRead, inactiveAgentFenceContext, resolveAgentFenceContext, type AgentFenceContext, type AgentFencePolicySnapshot } from '../shared/emerald/agent-fence.js'
import type { SourceFileGraph } from '../code-graph/schema.js'
import { BridgeAuthState, type BridgeAuthOptions, type ControlConnection, type ModuleAuthContext } from './auth.js'
import { fromEngineGraph, toEngineGraph, type EngineChangeBatch, type EngineDocument, type EngineFactView, type EngineGraph, type GnosisEngine } from './engine.js'
import { normalizeAttestation, normalizeQueryCitation, validateQueryFilters } from './validate-query.js'

export interface GnosisBridgeOptions {
  readonly engine: GnosisEngine
  readonly auth?: BridgeAuthState
  readonly authOptions?: BridgeAuthOptions
  readonly now?: () => number
  readonly logger?: (event: string, refusal?: string) => void
  readonly maxRate?: number
  readonly fencePolicy?: AgentFencePolicySnapshot | null
  readonly fencePolicyProvider?: (ctx: CorrelationContext) => Outcome<AgentFencePolicySnapshot | null>
}

export interface BridgeHandle {
  readonly server: http.Server
  readonly controlServer: http.Server
  readonly auth: BridgeAuthState
  readonly engine: GnosisEngine
  listen(port?: number, host?: string): Promise<{ port: number; url: string; controlPort: number; controlUrl: string }>
  close(): Promise<void>
}

const ROUTES = [
  '/emerald-store/health',
  '/emerald-store/open-project',
  '/emerald-store/get-project',
  '/emerald-store/list-projects',
  '/emerald-store/list-files',
  '/emerald-store/get-file',
  '/emerald-store/get-fenced-file',
  '/emerald-store/get-files',
  '/emerald-store/read-document-node',
  '/emerald-store/create-source-document',
  '/emerald-store/delete-source-document',
  '/emerald-store/commit-file',
  '/emerald-store/commit-batch',
  '/emerald-store/approve-new-source-document',
  '/emerald-store/approve-staged-batch',
  '/emerald-store/approve-staged-deletion',
  '/emerald-store/approve-pending-fact',
  '/emerald-store/changes',
  '/emerald-store/query',
  '/emerald-store/facts',
  '/emerald-store/create-fact',
  '/emerald-store/derived-documents/write',
  '/emerald-store/derived-documents/read'
] as const
type BridgeRoute = (typeof ROUTES)[number]

const ROUTE_OPERATION: Record<BridgeRoute, string> = {
  '/emerald-store/health': 'openProject',
  '/emerald-store/open-project': 'openProject',
  '/emerald-store/get-project': 'getProject',
  '/emerald-store/list-projects': 'listProjects',
  '/emerald-store/list-files': 'listFiles',
  '/emerald-store/get-file': 'getFileDocument',
  '/emerald-store/get-fenced-file': 'getFencedFileDocument',
  '/emerald-store/get-files': 'getFileDocuments',
  '/emerald-store/read-document-node': 'readDocumentNode',
  '/emerald-store/create-source-document': 'createSourceDocument',
  '/emerald-store/delete-source-document': 'deleteSourceDocument',
  '/emerald-store/commit-file': 'commitFile',
  '/emerald-store/commit-batch': 'commitBatch',
  '/emerald-store/approve-new-source-document': 'approveNewSourceDocument',
  '/emerald-store/approve-staged-batch': 'approveStagedBatch',
  '/emerald-store/approve-staged-deletion': 'approveStagedDeletion',
  '/emerald-store/approve-pending-fact': 'approvePendingFact',
  '/emerald-store/changes': 'subscribeChanges',
  '/emerald-store/query': 'query',
  '/emerald-store/facts': 'readFacts',
  '/emerald-store/create-fact': 'createFact',
  '/emerald-store/derived-documents/write': 'writeDerivedDocument',
  '/emerald-store/derived-documents/read': 'readDerivedDocuments'
}

const RESERVED_TAGS = ['emerald', 'emerald:doc:', 'emerald:project:', 'emerald:path:', 'emerald:nonce:', 'emerald:scope:']
const FORBIDDEN_BODY_KEYS = new Set([
  'caller', 'actor', 'authorship', 'principal', 'authority', 'role', 'roles', 'origin', 'actingAgent',
  'action', 'comment', 'filter', 'reviewRequired', 'previewToken', 'requestId', 'correlationId',
  'aiTier', 'tier', 'minAiTier', 'capability', 'token', 'cookie', 'secret',
  'fence', 'agentFence', 'requestFence', 'fencePolicy', 'fenceScope', 'readScope', 'writeScope', 'derivedScope'
])
const MANIFEST_TAG = 'emerald:doc:project-manifest'
const SOURCE_TAG = 'emerald:doc:source-file'
const DERIVED_TAG = 'emerald:doc:test-run'
const PAGE_SIZE = 100
const ONTOLOGY_TYPES = ['Block', 'Line', 'Declaration', 'Invocation'] as const
const ONTOLOGY_PROPERTIES = ['block_kind', 'start_line', 'end_line', 'ordinal_in_parent', 'declaration_kind', 'symbol_id', 'line', 'column', 'end_column', 'exported', 'invocation_kind', 'resolution'] as const
const ONTOLOGY_CONSTRAINTS = ['block_kind_enum', 'line_ordinal_non_negative', 'declaration_kind_enum', 'invocation_kind_enum'] as const
const AUTHORSHIPS = new Set(['Agent', 'Operator', 'User'])

function mergeTags(existing: readonly string[], descriptive: readonly string[]): string[] {
  const derived = existing.filter((t) => RESERVED_TAGS.some((p) => t === p || t.startsWith(p)))
  return [...new Set([...derived, ...descriptive])]
}
const hashHex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const prov = (ctx: ModuleAuthContext): { caller: string; authorship: ModuleAuthContext['authorship'] } => ({ caller: ctx.principal, authorship: ctx.authorship })
const cleanCtx = (ctx: ModuleAuthContext): CorrelationContext => ({ correlationId: ctx.correlationId, ...(ctx.requestId ? { requestId: ctx.requestId } : {}) })

function languageForPath(path: string): string {
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript'
  if (path.endsWith('.js') || path.endsWith('.jsx') || path.endsWith('.mjs')) return 'javascript'
  if (path.endsWith('.json')) return 'json'
  if (path.endsWith('.md')) return 'markdown'
  if (path.endsWith('.css')) return 'css'
  if (path.endsWith('.html')) return 'html'
  return 'plaintext'
}

function closed(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  ctx: CorrelationContext,
  prefix = ''
): Outcome<true> {
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_BODY_KEYS.has(k)) return refuse('UnknownField', ctx, { field: `${prefix}/${k}`, detail: 'identity/transport/review override field not allowed' })
    if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `${prefix}/${k}`, detail: 'unrecognized field' })
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k) || obj[k] === undefined) {
      return refuse('MissingField', ctx, { field: `${prefix}/${k}`, detail: 'required field missing' })
    }
  }
  return ok(true)
}

function validateReviewId(value: unknown, ctx: CorrelationContext): Outcome<string> {
  if (typeof value !== 'string' || !/^rev-[a-f0-9]{16,64}$/.test(value)) {
    return refuse('InvalidArgument', ctx, { field: 'reviewId', detail: 'invalid reviewId format' })
  }
  return ok(value)
}

function reviewIdOrPath(v: unknown): string { return typeof v === 'string' && /^rev-[a-f0-9]{16,64}$/.test(v) ? v : 'review' }

function isReservedTag(tag: string): boolean { return tag === 'emerald' || tag.startsWith('emerald:') }

function validateTags(value: unknown, ctx: CorrelationContext, field = 'tags'): Outcome<string[]> {
  if (value === undefined) return ok([])
  if (!Array.isArray(value)) return refuse('InvalidArgument', ctx, { field })
  const out: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const tag = value[i]
    if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) return refuse('InvalidArgument', ctx, { field: `${field}/${i}` })
    if (isReservedTag(tag)) {
      return refuse('InvalidArgument', ctx, { field, detail: 'descriptive tags may not use reserved authority tags' })
    }
    out.push(tag)
  }
  return ok(out)
}

function validateCitations(value: unknown, ctx: CorrelationContext): Outcome<readonly { wikiId?: string; documentId: string; nodeId?: string }[]> {
  if (!Array.isArray(value) || value.length === 0) return refuse('InvalidArgument', ctx, { field: 'citations', detail: 'at least one citation required' })
  if (value.length > limitValue('MAX_PROJECT_FILES')) return refuse('OversizeInput', ctx, { field: 'citations', detail: 'too many citations' })
  const out: { wikiId?: string; documentId: string; nodeId?: string }[] = []
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i]
    if (!isPlainObject(c)) return refuse('InvalidArgument', ctx, { field: `citations/${i}` })
    const cc = closed(c, ['wikiId', 'documentId', 'nodeId'], ['documentId'], ctx, `citations/${i}`)
    if (!cc.ok) return cc
    if (typeof c.documentId !== 'string' || c.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: `citations/${i}/documentId` })
    if (c.wikiId !== undefined && (typeof c.wikiId !== 'string' || c.wikiId.length === 0)) return refuse('InvalidArgument', ctx, { field: `citations/${i}/wikiId` })
    if (c.nodeId !== undefined && (typeof c.nodeId !== 'string' || c.nodeId.length === 0)) return refuse('InvalidArgument', ctx, { field: `citations/${i}/nodeId` })
    out.push({ documentId: c.documentId, ...(typeof c.wikiId === 'string' ? { wikiId: c.wikiId } : {}), ...(typeof c.nodeId === 'string' ? { nodeId: c.nodeId } : {}) })
  }
  return ok(out)
}

function validateGraphEncode(graph: unknown, ctx: CorrelationContext): Outcome<{ graph: SourceFileGraph; graphHash: string }> {
  const v = validateGraph({ graph, correlationId: ctx.correlationId })
  if (!v.ok) return refuse(v.refusal.name, ctx, { field: v.refusal.field, detail: v.refusal.detail })
  if (v.value.graph.documentType !== 'source-file') {
    return refuse('SchemaMismatch', ctx, { field: 'documentType', detail: 'expected source-file graph' })
  }
  return ok({ graph: v.value.graph, graphHash: v.value.graphHash })
}

function normalizeCitationList(citations: readonly { wikiId?: string; documentId?: string; nodeId?: string }[]): { wikiId?: string; documentId: string; nodeId?: string }[] {
  return citations.map((c) => ({
    documentId: c.documentId ?? '',
    ...(c.wikiId !== undefined ? { wikiId: c.wikiId } : {}),
    ...(c.nodeId !== undefined ? { nodeId: c.nodeId } : {})
  })).sort((a, b) => cmp(a.documentId, b.documentId) || cmp(a.nodeId ?? '', b.nodeId ?? '') || cmp(a.wikiId ?? '', b.wikiId ?? ''))
}

function validateFactView(value: unknown, ctx: CorrelationContext): Outcome<EngineFactView> {
  if (!isPlainObject(value) || typeof value.factKey !== 'string' || value.factKey.length === 0 ||
      typeof value.value !== 'string' || typeof value.documentId !== 'string' || value.documentId.length === 0 ||
      typeof value.authorship !== 'string' || !AUTHORSHIPS.has(value.authorship) ||
      typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 0 ||
      !Array.isArray(value.citations)) {
    return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  }
  if (value.wikiId !== undefined && typeof value.wikiId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  if (value.nodeId !== undefined && typeof value.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  if (value.updatedAt !== undefined && typeof value.updatedAt !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  const citations: { wikiId?: string; documentId: string; nodeId?: string }[] = []
  for (const c of value.citations) {
    if (!isPlainObject(c) || typeof c.documentId !== 'string' || c.documentId.length === 0) return refuse('EngineError', ctx, { detail: 'malformed fact citation' })
    if (c.wikiId !== undefined && typeof c.wikiId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact citation' })
    if (c.nodeId !== undefined && typeof c.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed fact citation' })
    citations.push({ documentId: c.documentId, ...(typeof c.wikiId === 'string' ? { wikiId: c.wikiId } : {}), ...(typeof c.nodeId === 'string' ? { nodeId: c.nodeId } : {}) })
  }
  const att = normalizeAttestation(value.attestation, ctx)
  if (!att.ok) return refuse('EngineError', ctx, { detail: 'malformed fact view' })
  const out: EngineFactView = {
    documentId: value.documentId,
    ...(typeof value.wikiId === 'string' ? { wikiId: value.wikiId } : {}),
    ...(typeof value.nodeId === 'string' ? { nodeId: value.nodeId } : {}),
    factKey: value.factKey,
    value: value.value,
    revision: value.revision,
    citations,
    authorship: value.authorship,
    ...(typeof value.updatedAt === 'string' ? { updatedAt: value.updatedAt } : {}),
    ...(att.value !== undefined ? { attestation: att.value } : {})
  }
  return ok(out)
}

class ProjectLocks {
  private readonly locks = new Map<string, Promise<unknown>>()
  async with<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((resolve) => { release = resolve })
    const chained = previous.then(() => next)
    this.locks.set(key, chained)
    await previous
    try {
      return await fn()
    } finally {
      release()
      if (this.locks.get(key) === chained) this.locks.delete(key)
    }
  }
  async withMany<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)].sort()
    const run = (index: number): Promise<T> => {
      if (index >= unique.length) return fn()
      return this.with(unique[index]!, () => run(index + 1))
    }
    return run(0)
  }
}

export function createGnosisBridge(opts: GnosisBridgeOptions): BridgeHandle {
  const auth = opts.auth ?? new BridgeAuthState({ ...(opts.authOptions ?? {}), ...(opts.now ? { now: opts.now } : {}) })
  const locks = new ProjectLocks()
  const logger = opts.logger ?? (() => {})
  const logRefusal = (method: string, refusalName: string): void => {
    try { logger(method, refusalName) } catch { /* logging must not throw */ }
  }
  const activeRequests = new Map<symbol, { controller: AbortController; principal: string; sessionId?: string; module: string; jti: string }>()
  const unsubscribeRevocation = auth.onRevoke((subject) => {
    for (const active of activeRequests.values()) {
      const match = subject.kind === 'principal' ? active.principal === subject.value
        : subject.kind === 'session' ? active.sessionId === subject.value
          : subject.kind === 'module' ? active.module === subject.value
            : active.jti === subject.value
      if (match) active.controller.abort()
    }
  })
  let ontologyInFlight: Promise<Outcome<true>> | null = null

  const changeRing: { cursor: number; kind: string; documentId: string; revision: number }[] = []
  let changeLatest = 0
  let changeTail = 0

  async function setupOntology(ctx: CorrelationContext): Promise<Outcome<true>> {
    if (ontologyInFlight) return ontologyInFlight
    const run = async (): Promise<Outcome<true>> => {
      const ont = await opts.engine.getOntology(ctx)
      if (!ont.ok) return refuse(ont.refusal.name, ctx, { field: 'ontology', detail: 'ontology query failed' })
      for (const typeName of ONTOLOGY_TYPES) {
        const res = await opts.engine.ontologyPost('/ontology/types', { name: typeName, kind: 'object', properties: [] }, ctx)
        if (!res.ok) return refuse(res.refusal.name, ctx, { field: 'ontology', subject: typeName, detail: res.refusal.detail })
      }
      for (const prop of ONTOLOGY_PROPERTIES) {
        const res = await opts.engine.ontologyPost('/ontology/properties', { name: prop, type: 'string' }, ctx)
        if (!res.ok) return refuse(res.refusal.name, ctx, { field: 'ontology', subject: prop, detail: res.refusal.detail })
      }
      for (const constraint of ONTOLOGY_CONSTRAINTS) {
        const res = await opts.engine.ontologyPost('/ontology/constraints', { name: constraint, kind: 'domain' }, ctx)
        if (!res.ok) return refuse(res.refusal.name, ctx, { field: 'ontology', subject: constraint, detail: res.refusal.detail })
      }
      return ok(true)
    }
    const promise = run()
    ontologyInFlight = promise
    void promise.then(() => { if (ontologyInFlight === promise) ontologyInFlight = null })
    return promise
  }

  async function refreshOntologyInstances(documentId: string, graph: SourceFileGraph, ctx: CorrelationContext): Promise<void> {
    if (graph.documentType !== 'source-file') return
    const instances: Record<string, unknown>[] = []
    for (const block of graph.blocks) instances.push({ type: 'Block', id: `${documentId}:${block.id}`, properties: { block_kind: block.blockKind, start_line: String(block.startLine), end_line: String(block.endLine), ordinal_in_parent: String(block.ordinalInParent) } })
    for (const line of graph.lines) instances.push({ type: 'Line', id: `${documentId}:${line.id}`, properties: { line: String(line.line) } })
    for (const decl of graph.declarations) instances.push({ type: 'Declaration', id: `${documentId}:${decl.id}`, properties: { declaration_kind: decl.declarationKind, symbol_id: decl.symbolId, line: String(decl.line), column: String(decl.column), end_column: String(decl.endColumn), exported: String(decl.exported) } })
    for (const inv of graph.invocations) instances.push({ type: 'Invocation', id: `${documentId}:${inv.id}`, properties: { invocation_kind: inv.invocationKind, line: String(inv.line), column: String(inv.column), end_column: String(inv.endColumn), resolution: inv.resolution } })
    for (let i = 0; i < instances.length; i += 100) {
      const chunk = instances.slice(i, i + 100)
      try {
        await opts.engine.ontologyPost('/ontology/instances', { documentId, instances: chunk }, ctx)
      } catch { /* derived annotation failure must never change source authority */ }
    }
  }

  async function listAllDocuments(filter: { wikiId: string; tags?: readonly string[] }, ctx: CorrelationContext): Promise<Outcome<EngineDocument[]>> {
    const out: EngineDocument[] = []
    for (let offset = 0, page = 0; page < 1000; page += 1, offset += PAGE_SIZE) {
      const res = await opts.engine.listDocuments({ wikiId: filter.wikiId, ...(filter.tags && filter.tags.length > 0 ? { tags: filter.tags } : {}), limit: PAGE_SIZE, offset }, ctx)
      if (!res.ok) return res
      if (!Array.isArray(res.value)) return refuse('EngineError', ctx, { detail: 'engine document list malformed' })
      for (const d of res.value) {
        if (!isPlainObject(d) || typeof d.documentId !== 'string' || typeof d.revision !== 'number' || !Array.isArray(d.tags)) {
          return refuse('EngineError', ctx, { detail: 'engine document malformed' })
        }
        out.push(d as unknown as EngineDocument)
      }
      if (res.value.length < PAGE_SIZE) return ok(out)
    }
    return ok(out)
  }

  async function findWikiByName(name: string, ctx: CorrelationContext): Promise<Outcome<{ id: string; name: string } | null>> {
    const wikis = await opts.engine.listWikis(ctx)
    if (!wikis.ok) return wikis
    if (!Array.isArray(wikis.value)) return refuse('EngineError', ctx, { detail: 'engine wiki list malformed' })
    const found = wikis.value.find((w) => w.name === name)
    return ok(found ? { id: found.id, name: found.name } : null)
  }

  async function manifestForWiki(wikiId: string, ctx: CorrelationContext): Promise<Outcome<{ doc: EngineDocument; graph: SourceFileGraph; manifest: { projectId: string; name: string; files: readonly { path: string; documentId: string; language: string; contentHash: string; revision: number }[] } }>> {
    const listed = await listAllDocuments({ wikiId, tags: [MANIFEST_TAG] }, ctx)
    if (!listed.ok) return listed
    const docs = listed.value
    if (docs.length === 0) return refuse('ProjectNotFound', ctx, { detail: 'project manifest not found' })
    if (docs.length > 1) return refuse('SchemaMismatch', ctx, { detail: 'duplicate project manifests' })
    const doc = docs[0]!
    if (!doc.tags.includes(MANIFEST_TAG)) return refuse('SchemaMismatch', ctx, { subject: doc.documentId, detail: 'manifest tag missing' })
    if (!doc.graph) return refuse('GraphInvalid', ctx, { subject: doc.documentId, detail: 'manifest graph missing' })
    const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, doc.graph), correlationId: ctx.correlationId })
    if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { subject: doc.documentId, detail: decoded.refusal.detail })
    if (decoded.value.documentType !== 'project-manifest') return refuse('SchemaMismatch', ctx, { subject: doc.documentId, detail: 'manifest document type mismatch' })
    const rootVal = decoded.value.root.value
    if (rootVal.kind !== 'project') return refuse('SchemaMismatch', ctx, { subject: doc.documentId, field: 'root', detail: 'manifest root is not project' })
    if (!doc.tags.includes(`emerald:project:${rootVal.projectId}`)) return refuse('SchemaMismatch', ctx, { subject: doc.documentId, detail: 'manifest project tag mismatch' })
    return ok({ doc, graph: decoded.value, manifest: { projectId: rootVal.projectId, name: rootVal.name, files: rootVal.files } })
  }

  function manifestGraphFor(graph: SourceFileGraph, manifest: { projectId: string; name: string; files: readonly unknown[] }): SourceFileGraph {
    return {
      ...graph,
      file: { ...graph.file, contentHash: hashHex(canonicalJsonString({ kind: 'project', schema: 'emerald-code-graph/1', projectId: manifest.projectId, name: manifest.name, files: manifest.files })) },
      root: { id: 'f:root' as const, value: { kind: 'project' as const, schema: 'emerald-code-graph/1' as const, projectId: manifest.projectId, name: manifest.name, files: manifest.files as never } }
    }
  }

  function manifestGraphForNew(projectId: string, name: string, files: readonly unknown[] = []): SourceFileGraph {
    return {
      schema: 'emerald-code-graph/1',
      documentType: 'project-manifest',
      file: { path: 'project-manifest', language: 'project-manifest', contentHash: hashHex(canonicalJsonString({ kind: 'project', schema: 'emerald-code-graph/1', projectId, name, files })), finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'project-manifest' },
      root: { id: 'f:root', value: { kind: 'project', schema: 'emerald-code-graph/1', projectId, name, files: files as never } },
      blocks: [], lines: [], declarations: [], invocations: [], relations: []
    }
  }

  async function repairManifestUnlocked(
    wikiId: string,
    ctx: ModuleAuthContext
  ): Promise<Outcome<{ doc: EngineDocument; graph: SourceFileGraph; manifest: { projectId: string; name: string; files: readonly { path: string; documentId: string; language: string; contentHash: string; revision: number }[] }; repaired: boolean }>> {
    const m = await manifestForWiki(wikiId, ctx)
    if (!m.ok) return m
    const sourceDocs = await listAllDocuments({ wikiId, tags: [SOURCE_TAG] }, ctx)
    if (!sourceDocs.ok) return sourceDocs
    const files: { path: string; documentId: string; language: string; contentHash: string; revision: number }[] = m.value.manifest.files.map((f) => ({ ...f }))
    const byDoc = new Set(files.map((f) => f.documentId))
    const byPath = new Set(files.map((f) => f.path))
    let repaired = false
    const docs = [...sourceDocs.value].sort((a, b) => cmp(a.documentId, b.documentId))
    for (const doc of docs) {
      if (byDoc.has(doc.documentId)) continue
      // Graphless revision-0 documents are uncommitted failed creates; clean up best-effort.
      if (!doc.graph) {
        if (doc.revision === 0) {
          const del = await opts.engine.deleteDocument(doc.documentId, cleanCtx(ctx))
          if (!del.ok && del.refusal.name !== 'DocumentNotFound') return del
        }
        continue
      }
      const view = await readSourceView(doc.documentId, ctx)
      if (!view.ok) return view
      const hv = validateGraph({ graph: view.value.graph, correlationId: ctx.correlationId })
      if (!hv.ok) return refuse(hv.refusal.name, ctx, { subject: doc.documentId, detail: hv.refusal.detail })
      const entryPath = view.value.graph.file.path
      if (byPath.has(entryPath)) {
        // Deterministic single mapping per path: keep the already-mapped document.
        continue
      }
      files.push({
        path: entryPath,
        documentId: doc.documentId,
        language: view.value.graph.file.language,
        contentHash: hv.value.graphHash,
        revision: doc.revision
      })
      byDoc.add(doc.documentId)
      byPath.add(entryPath)
      repaired = true
    }
    if (!repaired) return ok({ doc: m.value.doc, graph: m.value.graph, manifest: m.value.manifest, repaired: false })
    const nextGraph = manifestGraphFor(m.value.graph, { projectId: m.value.manifest.projectId, name: m.value.manifest.name, files })
    const enc = encodeGnosisGraph({ graph: nextGraph, documentId: m.value.doc.documentId, correlationId: ctx.correlationId })
    if (!enc.ok) return refuse(enc.refusal.name, ctx, { detail: enc.refusal.detail })
    const updated = await opts.engine.updateDocument({
      documentId: m.value.doc.documentId,
      baseRevision: m.value.doc.revision,
      graph: toEngineGraph(enc.value),
      title: m.value.doc.title,
      tags: [...m.value.doc.tags],
      ...prov(ctx)
    }, ctx)
    if (!updated.ok) return updated
    return ok({
      doc: updated.value,
      graph: nextGraph,
      manifest: { projectId: m.value.manifest.projectId, name: m.value.manifest.name, files },
      repaired: true
    })
  }

  async function initializeManifestGraph(
    wikiId: string,
    doc: EngineDocument,
    projectId: string,
    name: string,
    ctx: ModuleAuthContext,
    isNew: boolean
  ): Promise<Outcome<{ doc: EngineDocument; graph: SourceFileGraph }>> {
    const manifestGraph = manifestGraphForNew(projectId, name)
    const enc = encodeGnosisGraph({ graph: manifestGraph, documentId: doc.documentId, correlationId: ctx.correlationId })
    if (!enc.ok) return refuse(enc.refusal.name, ctx, { detail: enc.refusal.detail })
    const updated = await opts.engine.updateDocument({ documentId: doc.documentId, baseRevision: doc.revision, graph: toEngineGraph(enc.value), title: doc.title, tags: [...doc.tags], ...prov(ctx) }, ctx)
    if (!updated.ok) {
      // A lost update reply may have applied the graph; reconcile before any cleanup.
      const check = await opts.engine.getDocument(doc.documentId, cleanCtx(ctx))
      if (check.ok && check.value.graph) {
        const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, check.value.graph), correlationId: ctx.correlationId })
        if (decoded.ok && decoded.value.documentType === 'project-manifest' && decoded.value.root.value.kind === 'project' && decoded.value.root.value.projectId === projectId) {
          return ok({ doc: check.value, graph: decoded.value })
        }
      }
      if (isNew) {
        const current = check.ok ? check.value : null
        if (current && !current.graph && current.revision === 0) {
          const del = await opts.engine.deleteDocument(doc.documentId, cleanCtx(ctx))
          if (!del.ok && del.refusal.name !== 'DocumentNotFound') {
            return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'manifest cleanup failed' })
          }
        }
      }
      return updated
    }
    const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, toEngineGraph(enc.value)), correlationId: ctx.correlationId })
    if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { detail: decoded.refusal.detail })
    return ok({ doc: updated.value, graph: decoded.value })
  }

  async function ensureManifest(wikiId: string, projectId: string, name: string, ctx: ModuleAuthContext): Promise<Outcome<{ doc: EngineDocument; graph: SourceFileGraph }>> {
    const listed = await listAllDocuments({ wikiId, tags: [MANIFEST_TAG] }, ctx)
    if (!listed.ok) return listed
    if (listed.value.length > 1) return refuse('SchemaMismatch', ctx, { detail: 'duplicate project manifests' })
    if (listed.value.length === 1) {
      const existingDoc = listed.value[0]!
      if (!existingDoc.graph) {
        // Repair a graphless manifest left by a lost/failed graph install; this is retryable.
        return await initializeManifestGraph(wikiId, existingDoc, projectId, name, ctx, false)
      }
      const existing = await manifestForWiki(wikiId, ctx)
      if (!existing.ok) return existing
      if (existing.value.manifest.projectId !== projectId) return refuse('SchemaMismatch', ctx, { subject: projectId, detail: 'wiki manifest belongs to another project' })
      return ok({ doc: existing.value.doc, graph: existing.value.graph })
    }
    const nonce = randomBytes(8).toString('hex')
    const projectTag = `emerald:project:${projectId}`
    const nonceTag = `emerald:nonce:${nonce}`
    const tags = ['emerald', projectTag, MANIFEST_TAG, nonceTag]
    const created = await opts.engine.createDocument({ wikiId, title: `Emerald project ${projectId}`, tags, ...prov(ctx) }, ctx)
    let doc: EngineDocument
    if (!created.ok) {
      if (created.refusal.name === 'ConflictError') return created
      const reconcile = await listAllDocuments({ wikiId, tags: [MANIFEST_TAG, projectTag, nonceTag] }, ctx)
      if (!reconcile.ok) return reconcile
      if (reconcile.value.length !== 1) return refuse('EngineError', ctx, { subject: hashHex(projectId), detail: 'create-unconfirmed' })
      doc = reconcile.value[0]!
      if (doc.graph) {
        const m = await manifestForWiki(wikiId, ctx)
        if (m.ok && m.value.manifest.projectId === projectId) return ok({ doc: m.value.doc, graph: m.value.graph })
      }
    } else {
      doc = created.value
    }
    return await initializeManifestGraph(wikiId, doc, projectId, name, ctx, true)
  }

  async function appendOrUpdateManifestEntry(
    wikiId: string,
    entry: { path: string; documentId: string; language: string; contentHash: string; revision: number },
    ctx: ModuleAuthContext
  ): Promise<Outcome<{ doc: EngineDocument; graph: SourceFileGraph }>> {
    const m = await manifestForWiki(wikiId, ctx)
    if (!m.ok) return m
    const files = [...m.value.manifest.files]
    const idx = files.findIndex((f) => f.documentId === entry.documentId)
    if (idx >= 0) {
      if (files[idx]!.path !== entry.path) return refuse('ConflictError', ctx, { subject: entry.documentId, field: 'path', detail: 'manifest path differs from document path' })
      files[idx] = { ...files[idx]!, ...entry }
    } else {
      if (files.some((f) => f.path === entry.path)) {
        return refuse('ConflictError', ctx, { subject: entry.documentId, field: 'path', detail: 'manifest already contains path' })
      }
      files.push(entry)
    }
    const graph = manifestGraphFor(m.value.graph, { projectId: m.value.manifest.projectId, name: m.value.manifest.name, files })
    const enc = encodeGnosisGraph({ graph, documentId: m.value.doc.documentId, correlationId: ctx.correlationId })
    if (!enc.ok) return refuse(enc.refusal.name, ctx, { detail: enc.refusal.detail })
    const updated = await opts.engine.updateDocument({
      documentId: m.value.doc.documentId,
      baseRevision: m.value.doc.revision,
      graph: toEngineGraph(enc.value),
      title: m.value.doc.title,
      tags: [...m.value.doc.tags],
      ...prov(ctx)
    }, ctx)
    if (!updated.ok) {
      // Reconcile a lost update reply before reporting failure.
      const check = await manifestForWiki(wikiId, cleanCtx(ctx))
      if (check.ok) {
        const found = check.value.manifest.files.find((f) => f.documentId === entry.documentId)
        if (found && found.path === entry.path && found.contentHash === entry.contentHash && found.revision === entry.revision) {
          const decoded = decodeGnosisGraph({ documentId: check.value.doc.documentId, graph: fromEngineGraph(check.value.doc.documentId, toEngineGraph(enc.value)), correlationId: ctx.correlationId })
          if (decoded.ok) return ok({ doc: check.value.doc, graph: decoded.value })
        }
      }
      return updated
    }
    const decoded = decodeGnosisGraph({ documentId: m.value.doc.documentId, graph: fromEngineGraph(m.value.doc.documentId, toEngineGraph(enc.value)), correlationId: ctx.correlationId })
    if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { detail: decoded.refusal.detail })
    return ok({ doc: updated.value, graph: decoded.value })
  }

  function bridgeFence(ctx: ModuleAuthContext): Outcome<AgentFenceContext> {
    if (ctx.kind !== 'agent') return ok(inactiveAgentFenceContext())
    let snapshot: AgentFencePolicySnapshot | null = opts.fencePolicy ?? null
    if (typeof opts.fencePolicyProvider === 'function') {
      try {
        const supplied = opts.fencePolicyProvider(cleanCtx(ctx))
        if (!supplied.ok) return supplied
        snapshot = supplied.value
      } catch {
        return refuse('InternalError', ctx, { field: 'fencePolicy', detail: 'agent fence policy provider failed' })
      }
    }
    if (snapshot === null) return ok(inactiveAgentFenceContext())
    return resolveAgentFenceContext({
      snapshot,
      identity: { principalId: ctx.principal, kind: 'agent', module: ctx.module, transport: ctx.transport },
      tool: '',
      origin: 'mcp'
    }, cleanCtx(ctx))
  }

  async function fenceProjectId(wikiId: string, ctx: ModuleAuthContext): Promise<Outcome<string>> {
    const m = await manifestForWiki(wikiId, cleanCtx(ctx))
    if (!m.ok) return m
    return ok(m.value.manifest.projectId)
  }

  async function checkFenceReadFile(fence: AgentFenceContext, projectId: string, path: string, ctx: ModuleAuthContext): Promise<Outcome<'whole' | 'projected'>> {
    const scope = evaluateAgentFenceFileScope(fence, { projectId, path }, cleanCtx(ctx))
    if (!scope.ok) return scope as Outcome<never>
    if (!scope.value.active || !scope.value.read || scope.value.read.kind === 'deny') return refuse('AgentFenceDenied', ctx, { field: 'documentId', detail: 'fenced read denied' })
    return ok(scope.value.read.kind === 'whole' ? 'whole' : 'projected')
  }

  async function checkFenceWriteFile(fence: AgentFenceContext, projectId: string, path: string, baseGraph: SourceFileGraph | undefined, candidateGraph: SourceFileGraph | undefined, ctx: ModuleAuthContext): Promise<Outcome<true>> {
    const scope = evaluateAgentFenceFileScope(fence, { projectId, path }, cleanCtx(ctx))
    if (!scope.ok) return scope as Outcome<never>
    if (!scope.value.active || !scope.value.write || scope.value.write.kind === 'deny') return refuse('AgentFenceDenied', ctx, { field: 'documentId', detail: 'fenced write denied' })
    if (scope.value.write.kind === 'whole') return ok(true)
    if (!baseGraph || !candidateGraph) return refuse('AgentFenceDenied', ctx, { field: 'graph', detail: 'section fence requires base and candidate graph' })
    const checked = validateFencedSectionEdit({
      baseGraph,
      candidateGraph,
      sections: scope.value.write.sections,
      correlationId: ctx.correlationId
    })
    if (!checked.ok) return checked as Outcome<never>
    return ok(true)
  }

  async function routeOpenProject(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    if (fence.value.active) return refuse('AgentFenceDenied', ctx, { field: 'project', detail: 'fenced project open denied' })
    const c = closed(body, ['projectId', 'name'], ['name'], ctx)
    if (!c.ok) return c
    if (typeof body.name !== 'string' || body.name.length === 0) return refuse('InvalidArgument', ctx, { field: 'name' })
    if (body.name.length > limitValue('MAX_PROJECT_NAME_CHARS')) return refuse('OversizeInput', ctx, { field: 'name', detail: 'name exceeds MAX_PROJECT_NAME_CHARS' })
    let projectId = body.projectId
    if (projectId === undefined) projectId = `prj-${randomBytes(4).toString('hex')}`
    if (typeof projectId !== 'string') return refuse('InvalidArgument', ctx, { field: 'projectId' })
    const pid = validateId('project', projectId, ctx)
    if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: 'projectId' })
    return await locks.with(pid.value, async () => {
      const ontology = await setupOntology(ctx)
      if (!ontology.ok) return ontology
      const wikiName = `emerald:${pid.value}`
      const wikiRes = await findWikiByName(wikiName, ctx)
      if (!wikiRes.ok) return wikiRes
      let wiki = wikiRes.value
      if (!wiki) {
        const created = await opts.engine.createWiki(wikiName, ctx)
        if (!created.ok) {
          if (created.refusal.name !== 'ConflictError') return created
          const again = await findWikiByName(wikiName, ctx)
          if (!again.ok) return again
          if (!again.value) return created
          wiki = again.value
        } else {
          wiki = { id: created.value.id, name: created.value.name }
        }
      }
      const manifest = await ensureManifest(wiki.id, pid.value, body.name as string, ctx)
      if (!manifest.ok) return manifest
      const repaired = await repairManifestUnlocked(wiki.id, ctx)
      if (!repaired.ok) return repaired
      return ok({
        projectId: pid.value,
        wikiId: wiki.id,
        manifestDocumentId: manifest.value.doc.documentId,
        revision: repaired.value.doc.revision,
        name: body.name
      })
    })
  }

  async function routeGetProject(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['projectId'], ['projectId'], ctx)
    if (!c.ok) return c
    if (typeof body.projectId !== 'string') return refuse('InvalidArgument', ctx, { field: 'projectId' })
    const pid = validateId('project', body.projectId, ctx)
    if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: 'projectId' })
    const wikiRes = await findWikiByName(`emerald:${pid.value}`, ctx)
    if (!wikiRes.ok) return wikiRes
    if (!wikiRes.value) return refuse('ProjectNotFound', ctx, { subject: pid.value })
    const wikiId = wikiRes.value.id
    return await locks.with(pid.value, async () => {
      const manifest = await manifestForWiki(wikiId, ctx)
      if (!manifest.ok) return refuse(manifest.refusal.name === 'ProjectNotFound' ? 'ProjectNotFound' : manifest.refusal.name, ctx, { subject: pid.value })
      if (manifest.value.manifest.projectId !== pid.value) return refuse('SchemaMismatch', ctx, { subject: pid.value, detail: 'manifest project mismatch' })
      const repaired = await repairManifestUnlocked(wikiId, ctx)
      if (!repaired.ok) return repaired
      return ok({
        projectId: pid.value,
        wikiId,
        manifestDocumentId: manifest.value.doc.documentId,
        revision: repaired.value.doc.revision,
        name: repaired.value.manifest.name
      })
    })
  }

  async function routeListProjects(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    if (fence.value.active) return refuse('AgentFenceDenied', ctx, { field: 'project', detail: 'fenced project listing denied' })
    const c = closed(body, [], [], ctx)
    if (!c.ok) return c
    const wikis = await opts.engine.listWikis(ctx)
    if (!wikis.ok) return wikis
    if (!Array.isArray(wikis.value)) return refuse('EngineError', ctx, { detail: 'engine wiki list malformed' })
    const summaries: { projectId: string; name: string; wikiId: string; manifestDocumentId: string; revision: number }[] = []
    for (const wiki of [...wikis.value].sort((a, b) => cmp(a.name, b.name))) {
      if (!wiki.name.startsWith('emerald:')) continue
      const manifest = await manifestForWiki(wiki.id, ctx)
      if (!manifest.ok) {
        if (manifest.refusal.name === 'ProjectNotFound') return refuse('SchemaMismatch', ctx, { subject: wiki.id, detail: 'project wiki has no manifest' })
        return manifest
      }
      const p = manifest.value.manifest.projectId
      if (`emerald:${p}` !== wiki.name) return refuse('SchemaMismatch', ctx, { subject: wiki.id, detail: 'manifest project does not match wiki name' })
      summaries.push({
        projectId: p,
        name: manifest.value.manifest.name,
        wikiId: wiki.id,
        manifestDocumentId: manifest.value.doc.documentId,
        revision: manifest.value.doc.revision
      })
    }
    summaries.sort((a, b) => cmp(a.projectId, b.projectId))
    return ok(summaries)
  }

  async function routeListFiles(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['wikiId'], ['wikiId'], ctx)
    if (!c.ok) return c
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    const wikiId = body.wikiId
    const initial = await manifestForWiki(wikiId, ctx)
    if (!initial.ok) return initial
    return await locks.with(initial.value.manifest.projectId, async () => {
      const m = await manifestForWiki(wikiId, ctx)
      if (!m.ok) return m
      const repaired = await repairManifestUnlocked(wikiId, ctx)
      if (!repaired.ok) return repaired
      const fence = bridgeFence(ctx)
      if (!fence.ok) return fence
      const files = repaired.value.manifest.files
      if (fence.value.active) {
        const out = []
        for (const f of files) {
          const scope = evaluateAgentFenceFileScope(fence.value, { projectId: m.value.manifest.projectId, path: f.path }, cleanCtx(ctx))
          if (!scope.ok) return scope as Outcome<never>
          if (scope.value.active && scope.value.read && scope.value.read.kind !== 'deny') out.push(f)
        }
        return ok(out.map((f) => ({ path: f.path, documentId: f.documentId, language: f.language, contentHash: f.contentHash, revision: f.revision })))
      }
      return ok(files.map((f) => ({
        path: f.path,
        documentId: f.documentId,
        language: f.language,
        contentHash: f.contentHash,
        revision: f.revision
      })))
    })
  }

  async function readSourceView(documentId: string, ctx: CorrelationContext): Promise<Outcome<{ documentId: string; wikiId: string; revision: number; title: string; tags: string[]; graph: SourceFileGraph; contentHash: string }>> {
    const docRes = await opts.engine.getDocument(documentId, ctx)
    if (!docRes.ok) return docRes
    const doc = docRes.value
    if (!Array.isArray(doc.tags) || !doc.tags.includes(SOURCE_TAG)) {
      return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'document is not a source-file document' })
    }
    if (!doc.graph) return refuse('GraphInvalid', ctx, { subject: documentId, detail: 'source graph missing' })
    const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, doc.graph), correlationId: ctx.correlationId })
    if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { subject: documentId, detail: decoded.refusal.detail })
    if (decoded.value.documentType !== 'source-file') return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'document is not a source-file graph' })
    return ok({
      documentId: doc.documentId,
      wikiId: doc.wikiId,
      revision: doc.revision,
      title: doc.title,
      tags: [...doc.tags],
      graph: decoded.value,
      contentHash: decoded.value.file.contentHash
    })
  }

  async function readSourceTarget(documentId: string, ctx: CorrelationContext): Promise<Outcome<{ documentId: string; wikiId: string; revision: number; title: string; tags: string[]; graph?: SourceFileGraph; contentHash?: string }>> {
    const docRes = await opts.engine.getDocument(documentId, ctx)
    if (!docRes.ok) return docRes
    const doc = docRes.value
    if (!Array.isArray(doc.tags) || !doc.tags.includes(SOURCE_TAG)) {
      return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'document is not a source-file document' })
    }
    if (!doc.graph) {
      return ok({ documentId: doc.documentId, wikiId: doc.wikiId, revision: doc.revision, title: doc.title, tags: [...doc.tags] })
    }
    const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, doc.graph), correlationId: ctx.correlationId })
    if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { subject: documentId, detail: decoded.refusal.detail })
    if (decoded.value.documentType !== 'source-file') return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'document is not a source-file graph' })
    return ok({
      documentId: doc.documentId,
      wikiId: doc.wikiId,
      revision: doc.revision,
      title: doc.title,
      tags: [...doc.tags],
      graph: decoded.value,
      contentHash: decoded.value.file.contentHash
    })
  }

  async function routeGetFile(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentId'], ['documentId'], ctx)
    if (!c.ok) return c
    if (typeof body.documentId !== 'string' || body.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const view = await readSourceView(body.documentId, ctx)
    if (!view.ok) return view
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    if (fence.value.active) {
      const pid = await fenceProjectId(view.value.wikiId, ctx)
      if (!pid.ok) return pid
      const mode = await checkFenceReadFile(fence.value, pid.value, view.value.graph.file.path, ctx)
      if (!mode.ok) return mode
      if (mode.value !== 'whole') return refuse('AgentFenceDenied', ctx, { subject: body.documentId, field: 'documentId', detail: 'projected read route required' })
    }
    const { wikiId: _wikiId, ...rest } = view.value
    void _wikiId
    return ok(rest)
  }

  async function routeGetFencedFile(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentId'], ['documentId'], ctx)
    if (!c.ok) return c
    if (typeof body.documentId !== 'string' || body.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const view = await readSourceView(body.documentId, ctx)
    if (!view.ok) return view
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    if (!fence.value.active) return refuse('AgentFenceDenied', ctx, { field: 'documentId', detail: 'fenced projection route requires active fence' })
    const pid = await fenceProjectId(view.value.wikiId, ctx)
    if (!pid.ok) return pid
    const scope = evaluateAgentFenceFileScope(fence.value, { projectId: pid.value, path: view.value.graph.file.path }, cleanCtx(ctx))
    if (!scope.ok) return scope as Outcome<never>
    if (!scope.value.active || !scope.value.read || scope.value.read.kind === 'deny') return refuse('AgentFenceDenied', ctx, { subject: body.documentId, field: 'documentId', detail: 'fenced read denied' })
    const readRule = scope.value.read
    const fscope = readRule.kind === 'whole' ? { kind: 'whole' as const }
      : readRule.kind === 'line-ranges' ? { kind: 'line-ranges' as const, ranges: readRule.ranges }
        : readRule.kind === 'declaration-signature' ? { kind: 'declaration-signature' as const, declarations: readRule.declarations }
          : { kind: 'deny' as const }
    const projected = projectFencedRead({
      graph: view.value.graph,
      scope: fscope,
      policyDigest: fence.value.policyDigest ?? '0'.repeat(64),
      ...(fence.value.fenceDigest !== undefined ? { fenceDigest: fence.value.fenceDigest } : {}),
      documentId: view.value.documentId,
      revision: view.value.revision,
      correlationId: ctx.correlationId
    })
    if (!projected.ok) return projected as Outcome<never>
    return ok(projected.value)
  }

  async function routeGetFiles(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentIds'], ['documentIds'], ctx)
    if (!c.ok) return c
    if (!Array.isArray(body.documentIds)) return refuse('InvalidArgument', ctx, { field: 'documentIds' })
    if (body.documentIds.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentIds', detail: 'at least one documentId required' })
    if (body.documentIds.length > limitValue('MAX_PROJECT_FILES')) return refuse('OversizeInput', ctx, { field: 'documentIds', detail: 'documentIds exceeds MAX_PROJECT_FILES' })
    const out: unknown[] = []
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    for (const id of body.documentIds) {
      if (typeof id !== 'string' || id.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentIds' })
      const view = await readSourceView(id, ctx)
      if (!view.ok) return view
      if (fence.value.active) {
        const pid = await fenceProjectId(view.value.wikiId, ctx)
        if (!pid.ok) return pid
        const mode = await checkFenceReadFile(fence.value, pid.value, view.value.graph.file.path, ctx)
        if (!mode.ok) return mode
        if (mode.value !== 'whole') return refuse('AgentFenceDenied', ctx, { subject: id, field: 'documentIds', detail: 'bulk fenced projection unsupported' })
      }
      const { wikiId: _wikiId, ...rest } = view.value
      void _wikiId
      out.push(rest)
    }
    return ok(out)
  }

  async function routeReadDocumentNode(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentId', 'nodeId', 'wikiId'], ['documentId'], ctx)
    if (!c.ok) return c
    if (typeof body.documentId !== 'string' || body.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    if (body.nodeId !== undefined && (typeof body.nodeId !== 'string' || body.nodeId.length === 0)) return refuse('InvalidArgument', ctx, { field: 'nodeId' })
    if (body.wikiId !== undefined && (typeof body.wikiId !== 'string' || body.wikiId.length === 0)) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    const docRes = await opts.engine.getDocument(body.documentId, ctx)
    if (!docRes.ok) return docRes
    const doc = docRes.value
    if (typeof body.wikiId === 'string' && doc.wikiId !== body.wikiId) {
      return refuse('DocumentNotFound', ctx, { subject: doc.documentId, field: 'wikiId', detail: 'document outside target wiki' })
    }
    const fence = bridgeFence(ctx)
    if (!fence.ok) return fence
    if (fence.value.active) {
      if (!doc.tags.includes(SOURCE_TAG)) return refuse('AgentFenceDenied', ctx, { subject: doc.documentId, field: 'documentId', detail: 'fenced document-node read denied' })
      const pid = await fenceProjectId(doc.wikiId, ctx)
      if (!pid.ok) return pid
      if (!doc.graph) return refuse('AgentFenceDenied', ctx, { subject: doc.documentId, field: 'documentId', detail: 'fenced document-node read denied' })
      const decoded = decodeGnosisGraph({ documentId: doc.documentId, graph: fromEngineGraph(doc.documentId, doc.graph), correlationId: ctx.correlationId })
      if (!decoded.ok) return refuse(decoded.refusal.name, ctx, { subject: doc.documentId, detail: decoded.refusal.detail })
      const mode = await checkFenceReadFile(fence.value, pid.value, decoded.value.file.path, ctx)
      if (!mode.ok) return mode
      if (mode.value !== 'whole') return refuse('AgentFenceDenied', ctx, { subject: doc.documentId, field: 'documentId', detail: 'fenced document-node read denied' })
    }
    if (!doc.graph || !Array.isArray(doc.graph.nodes) || !Array.isArray(doc.graph.edges)) return refuse('GraphInvalid', ctx, { subject: doc.documentId, detail: 'document graph missing' })
    const nodes = doc.graph.nodes
    const wanted = (body.nodeId as string | undefined) ?? (nodes.some((n) => n.node_id === 'f:root') ? 'f:root' : nodes[0]?.node_id)
    if (!wanted) return refuse('InvalidArgument', ctx, { subject: doc.documentId, field: 'nodeId', detail: 'document has no nodes' })
    const node = nodes.find((n) => n.node_id === wanted)
    if (!node) return refuse('InvalidArgument', ctx, { subject: doc.documentId, field: 'nodeId', detail: 'node not found' })
    if (!['Content', 'Fact', 'Reference', 'Community'].includes(node.kind)) return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'invalid node kind' })
    return ok({
      documentId: doc.documentId,
      revision: doc.revision,
      title: doc.title,
      tags: [...doc.tags],
      nodeId: node.node_id,
      kind: node.kind,
      value: node.value,
      factKey: node.fact_key,
      target: node.target
    })
  }

  async function routeCreateSourceDocument(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['wikiId', 'projectId', 'path'], ['wikiId', 'projectId', 'path'], ctx)
    if (!c.ok) return c
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0 || typeof body.projectId !== 'string' || typeof body.path !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    const pid = validateId('project', body.projectId, ctx)
    if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: 'projectId' })
    const pathCheck = validateProjectPath(body.path, ctx)
    if (!pathCheck.ok) return refuse(pathCheck.refusal.name, ctx, { field: 'path', detail: pathCheck.refusal.detail })
    const createFence = bridgeFence(ctx)
    if (!createFence.ok) return createFence
    if (createFence.value.active) {
      const scope = evaluateAgentFenceFileScope(createFence.value, { projectId: pid.value, path: pathCheck.value }, cleanCtx(ctx))
      if (!scope.ok) return scope as Outcome<never>
      if (!scope.value.active || !scope.value.write || scope.value.write.kind !== 'whole') return refuse('AgentFenceDenied', ctx, { field: 'path', detail: 'fenced create requires whole-file write grant' })
    }
    const pathHash = hashHex(pathCheck.value)
    const projectTag = `emerald:project:${pid.value}`
    const pathTag = `emerald:path:${pathHash}`
    return await locks.with(pid.value, async () => {
      const manifest = await manifestForWiki(body.wikiId as string, ctx)
      if (!manifest.ok) return manifest
      if (manifest.value.manifest.projectId !== pid.value) return refuse('SchemaMismatch', ctx, { subject: body.wikiId as string, detail: 'wiki does not belong to project' })
      const existing = await listAllDocuments({ wikiId: body.wikiId as string, tags: [projectTag, SOURCE_TAG, pathTag] }, ctx)
      if (!existing.ok) return existing
      if (existing.value.length > 1) return refuse('EngineError', ctx, { subject: pathHash, detail: 'ambiguous path reconciliation' })
      if (existing.value.length === 1) {
        const doc = existing.value[0]!
        const manifestEntry = manifest.value.manifest.files.find((f) => f.documentId === doc.documentId)
        if (!manifestEntry) {
          let entry = { path: pathCheck.value, documentId: doc.documentId, language: languageForPath(pathCheck.value), contentHash: hashHex(''), revision: doc.revision }
          if (doc.graph) {
            const view = await readSourceView(doc.documentId, ctx)
            if (!view.ok) return view
            if (view.value.graph.file.path !== pathCheck.value) return refuse('ConflictError', ctx, { subject: doc.documentId, field: 'path', detail: 'existing document path differs' })
            const hv = validateGraph({ graph: view.value.graph, correlationId: ctx.correlationId })
            if (!hv.ok) return refuse(hv.refusal.name, ctx, { subject: doc.documentId, detail: hv.refusal.detail })
            entry = { path: view.value.graph.file.path, documentId: doc.documentId, language: view.value.graph.file.language, contentHash: hv.value.graphHash, revision: view.value.revision }
          }
          const appended = await appendOrUpdateManifestEntry(body.wikiId as string, entry, ctx)
          if (!appended.ok) return appended
        }
        return ok({ documentId: doc.documentId, revision: doc.revision, status: 'reconciled' })
      }
      const nonce = randomBytes(8).toString('hex')
      const nonceTag = `emerald:nonce:${nonce}`
      const tags = ['emerald', projectTag, SOURCE_TAG, pathTag, nonceTag]
      const created = await opts.engine.createDocument({ wikiId: body.wikiId as string, title: pathCheck.value, tags, ...prov(ctx) }, ctx)
      let doc: EngineDocument
      if (!created.ok) {
        if (created.refusal.name === 'ConflictError') return created
        const reconcile = await listAllDocuments({ wikiId: body.wikiId as string, tags: [projectTag, SOURCE_TAG, nonceTag] }, ctx)
        if (!reconcile.ok) return reconcile
        if (reconcile.value.length !== 1) return refuse('EngineError', ctx, { subject: hashHex(nonce), detail: 'create-unconfirmed' })
        doc = reconcile.value[0]!
      } else {
        doc = created.value
      }
      const appended = await appendOrUpdateManifestEntry(body.wikiId as string, { path: pathCheck.value, documentId: doc.documentId, language: languageForPath(pathCheck.value), contentHash: hashHex(''), revision: doc.revision }, ctx)
      if (!appended.ok) {
        const checkManifest = await manifestForWiki(body.wikiId as string, cleanCtx(ctx))
        if (!checkManifest.ok) {
          return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'manifest reconciliation failed' })
        }
        if (checkManifest.value.manifest.files.some((f) => f.path === pathCheck.value && f.documentId === doc.documentId)) {
          return ok({ documentId: doc.documentId, revision: doc.revision, status: 'created' })
        }
        const checkDoc = await opts.engine.getDocument(doc.documentId, cleanCtx(ctx))
        if (!checkDoc.ok) {
          if (checkDoc.refusal.name === 'DocumentNotFound') return appended
          return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'orphan reconciliation failed' })
        }
        if (!checkDoc.value.graph && checkDoc.value.revision === 0) {
          const del = await opts.engine.deleteDocument(doc.documentId, cleanCtx(ctx))
          if (!del.ok && del.refusal.name !== 'DocumentNotFound') {
            return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'orphan cleanup failed' })
          }
          return appended
        }
        return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'source create outcome ambiguous' })
      }
      return ok({ documentId: doc.documentId, revision: doc.revision, status: 'created' })
    })
  }

  async function routeDeleteSourceDocument(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentId'], ['documentId'], ctx)
    if (!c.ok) return c
    if (typeof body.documentId !== 'string' || body.documentId.length === 0) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    const documentId = body.documentId
    const first = await readSourceTarget(documentId, ctx)
    if (!first.ok) return first
    if (!first.value.wikiId) return refuse('EngineError', ctx, { subject: documentId, detail: 'target wiki missing' })
    const manifestLookup = await manifestForWiki(first.value.wikiId, ctx)
    if (!manifestLookup.ok) return manifestLookup
    const pid = manifestLookup.value.manifest.projectId
    const deleteFence = bridgeFence(ctx)
    if (!deleteFence.ok) return deleteFence
    if (deleteFence.value.active) {
      const entry = manifestLookup.value.manifest.files.find((f) => f.documentId === documentId)
      if (!entry) return refuse('AgentFenceDenied', ctx, { subject: documentId, field: 'documentId', detail: 'fenced delete target not in manifest' })
      const scope = evaluateAgentFenceFileScope(deleteFence.value, { projectId: pid, path: entry.path }, cleanCtx(ctx))
      if (!scope.ok) return scope as Outcome<never>
      if (!scope.value.active || !scope.value.write || scope.value.write.kind !== 'whole') return refuse('AgentFenceDenied', ctx, { subject: documentId, field: 'documentId', detail: 'fenced delete requires whole-file write grant' })
    }
    return await locks.with(pid, async () => {
      const current = await readSourceTarget(documentId, ctx)
      if (!current.ok) return current
      if (current.value.revision !== 0 || current.value.graph !== undefined) {
        return refuse('ConflictError', ctx, { subject: documentId, field: 'documentId', detail: 'only uncommitted orphan source documents may be removed' })
      }
      const manifest = await manifestForWiki(first.value.wikiId as string, ctx)
      if (!manifest.ok) return manifest
      const existsInManifest = manifest.value.manifest.files.some((f) => f.documentId === documentId)
      if (existsInManifest) {
        const oldGraph = manifest.value.graph
        const oldDoc = manifest.value.doc
        const files = manifest.value.manifest.files.filter((f) => f.documentId !== documentId)
        const nextGraph = manifestGraphFor(oldGraph, { projectId: manifest.value.manifest.projectId, name: manifest.value.manifest.name, files })
        const enc = encodeGnosisGraph({ graph: nextGraph, documentId: oldDoc.documentId, correlationId: ctx.correlationId })
        if (!enc.ok) return refuse(enc.refusal.name, ctx, { detail: enc.refusal.detail })
        const p = prov(ctx)
        const updated = await opts.engine.updateDocument({
          documentId: oldDoc.documentId,
          baseRevision: oldDoc.revision,
          graph: toEngineGraph(enc.value),
          title: oldDoc.title,
          tags: [...oldDoc.tags],
          ...p
        }, ctx)
        if (!updated.ok) return updated
        const del = await opts.engine.deleteDocument(documentId, cleanCtx(ctx))
        if (!del.ok && del.refusal.name !== 'DocumentNotFound') {
          // Best-effort rollback of the manifest removal.
          const rollbackEnc = encodeGnosisGraph({ graph: oldGraph, documentId: oldDoc.documentId, correlationId: ctx.correlationId })
          if (rollbackEnc.ok) {
            await opts.engine.updateDocument({
              documentId: oldDoc.documentId,
              baseRevision: updated.value.revision,
              graph: toEngineGraph(rollbackEnc.value),
              title: oldDoc.title,
              tags: [...oldDoc.tags],
              ...p
            }, cleanCtx(ctx))
          }
          return refuse('EngineError', ctx, { subject: documentId, detail: 'orphan cleanup failed' })
        }
        return ok(true)
      }
      const del = await opts.engine.deleteDocument(documentId, cleanCtx(ctx))
      if (!del.ok && del.refusal.name !== 'DocumentNotFound') return del
      return ok(true)
    })
  }

  async function routeCommitFile(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'expectedGraphHash'], ['documentId', 'baseRevision', 'graph', 'title', 'tags'], ctx)
    if (!c.ok) return c
    if (typeof body.documentId !== 'string' || body.documentId.length === 0 || typeof body.baseRevision !== 'number' || !Number.isInteger(body.baseRevision) || body.baseRevision < 0) {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (typeof body.title !== 'string') return refuse('InvalidArgument', ctx, { field: 'title' })
    if (body.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title', detail: 'title exceeds MAX_TITLE_CHARS' })
    const tags = validateTags(body.tags, ctx)
    if (!tags.ok) return tags
    const validated = validateGraphEncode(body.graph, ctx)
    if (!validated.ok) return validated
    if (body.expectedGraphHash !== undefined && (typeof body.expectedGraphHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.expectedGraphHash))) {
      return refuse('InvalidArgument', ctx, { field: 'expectedGraphHash' })
    }
    const documentId = body.documentId
    const baseRevision = body.baseRevision as number
    const title = body.title as string
    const expectedGraphHash = body.expectedGraphHash as string | undefined
    const first = await readSourceTarget(documentId, ctx)
    if (!first.ok) return first
    const manifestLookup = await manifestForWiki(first.value.wikiId, ctx)
    if (!manifestLookup.ok) return manifestLookup
    const pid = manifestLookup.value.manifest.projectId
    return await locks.with(pid, async () => {
      const current = await readSourceTarget(documentId, ctx)
      if (!current.ok) return current
      if (expectedGraphHash !== undefined) {
        if (current.value.revision !== baseRevision) {
          return refuse('ConflictError', ctx, { subject: documentId, field: 'baseRevision', detail: 'base revision mismatch' })
        }
        if (!current.value.graph) return refuse('ConflictError', ctx, { subject: documentId, field: 'expectedGraphHash', detail: 'target graph missing' })
        const curVal = validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
        if (!curVal.ok || curVal.value.graphHash !== expectedGraphHash) {
          return refuse('ConflictError', ctx, { subject: documentId, field: 'expectedGraphHash', detail: 'graph hash mismatch' })
        }
      }
      const wire = encodeGnosisGraph({ graph: validated.value.graph, documentId, correlationId: ctx.correlationId })
      if (!wire.ok) return refuse(wire.refusal.name, ctx, { subject: documentId, detail: wire.refusal.detail })
      const engineGraph = toEngineGraph(wire.value)
      if (Buffer.byteLength(canonicalJsonString(engineGraph), 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
        return refuse('OversizeInput', ctx, { subject: documentId, field: 'graph', detail: 'graph exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      const mergedTags = mergeTags(current.value.tags, tags.value)
      const manifest = await manifestForWiki(current.value.wikiId, ctx)
      if (!manifest.ok) return manifest
      const files = [...manifest.value.manifest.files]
      const entryPath = validated.value.graph.file.path
      const commitFence = bridgeFence(ctx)
      if (!commitFence.ok) return commitFence
      if (commitFence.value.active) {
        if (!current.value.graph) return refuse('AgentFenceDenied', ctx, { subject: documentId, field: 'graph', detail: 'fenced commit target graph missing' })
        const checked = await checkFenceWriteFile(commitFence.value, pid, entryPath, current.value.graph, validated.value.graph, ctx)
        if (!checked.ok) return checked as Outcome<never>
      }
      const existingIdx = files.findIndex((f) => f.documentId === documentId)
      if (existingIdx >= 0 && files[existingIdx]!.path !== entryPath) {
        return refuse('ConflictError', ctx, { subject: documentId, field: 'path', detail: 'graph path differs from manifest path' })
      }
      if (existingIdx >= 0 && files[existingIdx]!.language !== validated.value.graph.file.language) {
        return refuse('ConflictError', ctx, { subject: documentId, field: 'language', detail: 'graph language differs from manifest language' })
      }
      if (existingIdx < 0 && files.some((f) => f.path === entryPath)) {
        return refuse('ConflictError', ctx, { subject: documentId, field: 'path', detail: 'manifest path already bound to another document' })
      }
      const newEntry = { path: entryPath, documentId, language: validated.value.graph.file.language, contentHash: validated.value.graphHash, revision: baseRevision + 1 }
      if (existingIdx >= 0) files[existingIdx] = newEntry
      else files.push(newEntry)
      const manifestGraph = manifestGraphFor(manifest.value.graph, { projectId: manifest.value.manifest.projectId, name: manifest.value.manifest.name, files })
      const manifestWire = encodeGnosisGraph({ graph: manifestGraph, documentId: manifest.value.doc.documentId, correlationId: ctx.correlationId })
      if (!manifestWire.ok) return refuse(manifestWire.refusal.name, ctx, { detail: manifestWire.refusal.detail })
      const p = prov(ctx)
      const batchRes = await opts.engine.batch({
        operations: [
          { method: 'updateDocument', args: { documentId, base_revision: baseRevision, graph: engineGraph, title, tags: mergedTags, ...p } },
          { method: 'updateDocument', args: { documentId: manifest.value.doc.documentId, base_revision: manifest.value.doc.revision, graph: toEngineGraph(manifestWire.value), title: manifest.value.doc.title, tags: [...manifest.value.doc.tags], ...p } }
        ],
        atomic: true,
        dryRun: false,
        caller: ctx.principal,
        authorship: ctx.authorship
      }, ctx)
      const reconcileCommit = async (): Promise<Outcome<{ documentId: string; revision: number; graphHash: string; commitToken?: string }> | null> => {
        const rc = cleanCtx(ctx)
        const checkDoc = await readSourceTarget(documentId, rc)
        if (!checkDoc.ok || !checkDoc.value.graph || checkDoc.value.revision !== baseRevision + 1) return null
        const hv = validateGraph({ graph: checkDoc.value.graph, correlationId: ctx.correlationId })
        if (!hv.ok || hv.value.graphHash !== validated.value.graphHash) return null
        const checkManifest = await manifestForWiki(current.value.wikiId, rc)
        if (!checkManifest.ok) return null
        const entry = checkManifest.value.manifest.files.find((f) => f.documentId === documentId)
        if (!entry || entry.contentHash !== validated.value.graphHash || entry.revision !== baseRevision + 1) return null
        return ok({ documentId, revision: baseRevision + 1, graphHash: validated.value.graphHash })
      }
      if (!batchRes.ok) {
        if (batchRes.refusal.name === 'EngineUnavailable' || batchRes.refusal.name === 'EngineError') {
          const rec = await reconcileCommit()
          if (rec) return rec
        }
        return batchRes
      }
      const r = batchRes.value
      if (r.failedOp !== undefined || !r.applied) {
        return refuse('ConflictError', ctx, { subject: documentId, detail: 'commit conflict' })
      }
      if (!Array.isArray(r.results) || r.results.length !== 2) {
        const rec = await reconcileCommit()
        if (rec) return rec
        return refuse('EngineError', ctx, { subject: documentId, detail: 'malformed batch receipt' })
      }
      const docResult = r.results[0]!
      if (docResult.revision !== baseRevision + 1) {
        const rec = await reconcileCommit()
        if (rec) return rec
        return refuse('EngineError', ctx, { subject: documentId, detail: 'unexpected commit revision' })
      }
      if (docResult.documentId !== documentId) return refuse('EngineError', ctx, { subject: documentId, detail: 'unexpected commit document' })
      if (r.results[1]!.documentId !== manifest.value.doc.documentId || r.results[1]!.revision !== manifest.value.doc.revision + 1) {
        const rec = await reconcileCommit()
        if (rec) return rec
        return refuse('EngineError', ctx, { subject: documentId, detail: 'unexpected manifest revision' })
      }
      if (docResult.token !== undefined && (typeof docResult.token !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(docResult.token))) {
        return refuse('EngineError', ctx, { subject: documentId, detail: 'malformed commit token' })
      }
      void refreshOntologyInstances(documentId, validated.value.graph, ctx)
      return ok({
        documentId,
        revision: docResult.revision,
        graphHash: validated.value.graphHash,
        ...(typeof docResult.token === 'string' && docResult.token.length > 0 ? { commitToken: docResult.token } : {})
      })
    })
  }

  function mapBatchFailure(r: { error?: string; failedOp?: number }, ops: readonly { documentId: string; label?: string }[], ctx: ModuleAuthContext): Outcome<never> {
    const idx = r.failedOp ?? -1
    const failed = idx >= 0 ? ops[idx] : undefined
    const raw = (r.error ?? '').toLowerCase()
    let name: RefusalName = 'ConflictError'
    if (raw.includes('invalid') || raw.includes('validation')) name = 'InvalidArgument'
    else if (raw.includes('oversize') || raw.includes('too large')) name = 'OversizeInput'
    else if (raw.includes('notfound') || raw.includes('not found') || raw.includes('404')) name = 'DocumentNotFound'
    else if (raw.includes('unavailable') || raw.includes('503')) name = 'EngineUnavailable'
    else if (raw === 'documentnotfound') name = 'DocumentNotFound'
    else if (isRefusalName(r.error ?? '')) name = r.error as RefusalName
    return refuse(name, ctx, {
      ...(failed ? { subject: failed.documentId } : {}),
      ...(idx >= 0 ? { field: `operations/${idx}` } : {}),
      detail: failed?.label ? `batch operation failed: ${failed.label}` : 'batch operation failed'
    })
  }

  async function finalizeBatchManifests(
    ops: readonly { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string }[],
    targetWikis: Map<string, string>,
    ctx: ModuleAuthContext,
    warnings: Set<string>
  ): Promise<void> {
    const rc = cleanCtx(ctx)
    const groups = new Map<string, { wikiId: string; entries: { path: string; documentId: string; language: string; contentHash: string; revision: number }[] }>()
    for (const op of ops) {
      const wikiId = targetWikis.get(op.documentId)
      if (!wikiId) continue
      try {
        const m = await manifestForWiki(wikiId, rc)
        if (!m.ok) { warnings.add('post-commit-side-effect'); continue }
        const pid = m.value.manifest.projectId
        const existing = m.value.manifest.files.find((f) => f.documentId === op.documentId)
        const entry = { path: existing ? existing.path : op.graph.file.path, documentId: op.documentId, language: op.graph.file.language, contentHash: op.graphHash, revision: op.baseRevision + 1 }
        const group = groups.get(pid) ?? { wikiId, entries: [] }
        group.entries.push(entry)
        groups.set(pid, group)
      } catch { warnings.add('post-commit-side-effect') }
    }
    for (const group of groups.values()) {
      try {
        const m = await manifestForWiki(group.wikiId, rc)
        if (!m.ok) { warnings.add('post-commit-side-effect'); continue }
        const files = [...m.value.manifest.files]
        for (const entry of group.entries) {
          const idx = files.findIndex((f) => f.documentId === entry.documentId)
          if (idx >= 0) files[idx] = { ...files[idx]!, ...entry }
          else files.push(entry)
        }
        const graph = manifestGraphFor(m.value.graph, { projectId: m.value.manifest.projectId, name: m.value.manifest.name, files })
        const enc = encodeGnosisGraph({ graph, documentId: m.value.doc.documentId, correlationId: ctx.correlationId })
        if (!enc.ok) { warnings.add('post-commit-side-effect'); continue }
        const upd = await opts.engine.updateDocument({ documentId: m.value.doc.documentId, baseRevision: m.value.doc.revision, graph: toEngineGraph(enc.value), title: m.value.doc.title, tags: [...m.value.doc.tags], ...prov(ctx) }, rc)
        if (!upd.ok) {
          const check = await manifestForWiki(group.wikiId, rc)
          const reconciled = check.ok && group.entries.every((entry) => {
            const found = check.value.manifest.files.find((f) => f.documentId === entry.documentId)
            return found !== undefined && found.path === entry.path && found.contentHash === entry.contentHash && found.revision === entry.revision
          })
          if (!reconciled) warnings.add('post-commit-side-effect')
        }
      } catch { warnings.add('post-commit-side-effect') }
    }
  }

  async function reconcileBatchResults(
    ops: readonly { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string }[],
    ctx: ModuleAuthContext
  ): Promise<Outcome<{ results: { documentId: string; revision: number; graphHash: string }[] }>> {
    const rc = cleanCtx(ctx)
    const results: { documentId: string; revision: number; graphHash: string }[] = []
    for (const op of ops) {
      const cur = await readSourceTarget(op.documentId, rc)
      if (!cur.ok || !cur.value.graph || cur.value.revision !== op.baseRevision + 1) return refuse('EngineUnavailable', ctx, { subject: op.documentId, detail: 'batch outcome unconfirmed' })
      const hv = validateGraph({ graph: cur.value.graph, correlationId: ctx.correlationId })
      if (!hv.ok || hv.value.graphHash !== op.graphHash) return refuse('EngineUnavailable', ctx, { subject: op.documentId, detail: 'batch outcome unconfirmed' })
      results.push({ documentId: op.documentId, revision: op.baseRevision + 1, graphHash: op.graphHash })
    }
    return ok({ results })
  }

  async function executeBatch(
    ops: readonly { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string; title: string; tags: readonly string[]; label?: string }[],
    dryRun: boolean,
    ctx: ModuleAuthContext
  ): Promise<Outcome<{ results: { documentId: string; revision: number; graphHash: string }[]; commitTokens: string[]; cursor: string; valid: true; warnings?: string[] }>> {
    const p = prov(ctx)
    const engineOps: { method: string; args: Record<string, unknown> }[] = []
    const targetWikis = new Map<string, string>()
    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]!
      const current = await readSourceTarget(op.documentId, ctx)
      if (!current.ok) return current
      targetWikis.set(op.documentId, current.value.wikiId)
      const m = await manifestForWiki(current.value.wikiId, ctx)
      if (!m.ok) return m
      const existing = m.value.manifest.files.find((f) => f.documentId === op.documentId)
      if (existing && existing.path !== op.graph.file.path) {
        return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/graph/path`, detail: 'graph path differs from manifest path' })
      }
      if (existing && existing.language !== op.graph.file.language) {
        return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/graph/language`, detail: 'graph language differs from manifest language' })
      }
      if (!existing && m.value.manifest.files.some((f) => f.path === op.graph.file.path)) {
        return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/graph/path`, detail: 'manifest path already bound to another document' })
      }
      const batchFence = bridgeFence(ctx)
      if (!batchFence.ok) return batchFence
      if (batchFence.value.active) {
        const checked = await checkFenceWriteFile(batchFence.value, m.value.manifest.projectId, op.graph.file.path, current.value.graph, op.graph, ctx)
        if (!checked.ok) return checked as Outcome<never>
      }
      const wire = encodeGnosisGraph({ graph: op.graph, documentId: op.documentId, correlationId: ctx.correlationId })
      if (!wire.ok) return refuse(wire.refusal.name, ctx, { subject: op.documentId, detail: wire.refusal.detail })
      const graph = toEngineGraph(wire.value)
      if (Buffer.byteLength(canonicalJsonString(graph), 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
        return refuse('OversizeInput', ctx, { subject: op.documentId, field: 'graph', detail: 'batch payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      engineOps.push({
        method: 'updateDocument',
        args: {
          documentId: op.documentId,
          base_revision: op.baseRevision,
          graph,
          title: op.title,
          tags: mergeTags(current.value.tags, op.tags),
          ...p
        }
      })
    }
    const requestBytes = Buffer.byteLength(canonicalJsonString({ schemaVersion: 1, idFormat: 'opaque-string-v1', payload: { operations: engineOps, atomic: true, dryRun } }), 'utf8')
    if (requestBytes > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', ctx, { field: 'operations', detail: 'batch request exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    const result = await opts.engine.batch({ operations: engineOps, atomic: true, dryRun, caller: ctx.principal, authorship: ctx.authorship }, ctx)
    const warnings = new Set<string>()
    let results: { documentId: string; revision: number; graphHash: string }[]
    let commitTokens: string[] = []
    let cursor = ''
    if (!result.ok) {
      if (!dryRun && (result.refusal.name === 'EngineUnavailable' || result.refusal.name === 'EngineError')) {
        const reconciled = await reconcileBatchResults(ops, ctx)
        if (!reconciled.ok) return result
        results = reconciled.value.results
        await finalizeBatchManifests(ops, targetWikis, ctx, warnings)
        for (const op of ops) void refreshOntologyInstances(op.documentId, op.graph, ctx)
        return ok({ results, commitTokens: [], cursor: '', valid: true as const, ...(warnings.size > 0 ? { warnings: [...warnings] } : {}) })
      }
      return result
    }
    const r = result.value
    if (r.failedOp !== undefined) return mapBatchFailure(r, ops, ctx)
    if (!r.applied && !dryRun) return refuse('ConflictError', ctx, { detail: 'batch not applied' })
    if (!Array.isArray(r.results) || r.results.length !== ops.length) return refuse('EngineError', ctx, { detail: 'malformed batch receipt' })
    results = []
    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]!
      const x = r.results[i]!
      if (!isPlainObject(x) || typeof x.revision !== 'number' || x.revision !== op.baseRevision + 1) {
        return refuse('EngineError', ctx, { subject: op.documentId, detail: 'malformed batch result revision' })
      }
      if (x.documentId !== undefined && x.documentId !== op.documentId) return refuse('EngineError', ctx, { subject: op.documentId, detail: 'malformed batch result document' })
      if (!dryRun && x.token !== undefined && (typeof x.token !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(x.token))) return refuse('EngineError', ctx, { subject: op.documentId, detail: 'malformed batch commit token' })
      results.push({ documentId: op.documentId, revision: x.revision, graphHash: op.graphHash })
      if (!dryRun && typeof x.token === 'string' && x.token.length > 0) commitTokens.push(x.token)
    }
    for (const w of r.warnings ?? []) warnings.add(w)
    cursor = typeof r.cursor === 'string' && (r.cursor.length === 0 || /^(0|[1-9][0-9]{0,15})$/.test(r.cursor)) ? r.cursor : ''
    if (!dryRun) {
      await finalizeBatchManifests(ops, targetWikis, ctx, warnings)
      for (const op of ops) void refreshOntologyInstances(op.documentId, op.graph, ctx)
    }
    return ok({
      results,
      commitTokens: dryRun ? [] : commitTokens,
      cursor,
      valid: true as const,
      ...(warnings.size > 0 ? { warnings: [...warnings] } : {})
    })
  }

  async function resolveProjectKeys(ops: readonly { documentId: string }[], ctx: ModuleAuthContext): Promise<Outcome<string[]>> {
    const keys: string[] = []
    for (const op of ops) {
      const doc = await opts.engine.getDocument(op.documentId, ctx)
      if (!doc.ok) return doc
      if (!Array.isArray(doc.value.tags) || !doc.value.tags.includes(SOURCE_TAG)) return refuse('SchemaMismatch', ctx, { subject: op.documentId, detail: 'target is not a source-file document' })
      if (!doc.value.wikiId) return refuse('EngineError', ctx, { subject: op.documentId, detail: 'target wiki missing' })
      const m = await manifestForWiki(doc.value.wikiId, ctx)
      if (!m.ok) return m
      keys.push(m.value.manifest.projectId)
    }
    return ok(keys)
  }

  async function routeCommitBatch(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['operations', 'dryRun'], ['operations'], ctx)
    if (!c.ok) return c
    if (!Array.isArray(body.operations) || body.operations.length === 0) return refuse('InvalidArgument', ctx, { field: 'operations' })
    if (body.operations.length > limitValue('MAX_CASCADE_FILES')) return refuse('CascadeLimitExceeded', ctx, { field: 'operations', detail: 'operations exceeds MAX_CASCADE_FILES' })
    if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') return refuse('InvalidArgument', ctx, { field: 'dryRun' })
    const seen = new Set<string>()
    const ops: { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string; title: string; tags: string[]; label?: string }[] = []
    for (let i = 0; i < body.operations.length; i += 1) {
      const raw = body.operations[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', ctx, { field: `operations/${i}` })
      const oc = closed(raw, ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'label'], ['documentId', 'baseRevision', 'graph', 'title', 'tags'], ctx, `operations/${i}`)
      if (!oc.ok) return oc
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0 || seen.has(raw.documentId)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/documentId`, detail: 'missing or duplicate documentId' })
      seen.add(raw.documentId)
      if (typeof raw.baseRevision !== 'number' || !Number.isInteger(raw.baseRevision) || raw.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/baseRevision` })
      if (typeof raw.title !== 'string') return refuse('InvalidArgument', ctx, { field: `operations/${i}/title` })
      if (raw.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: `operations/${i}/title` })
      if (raw.label !== undefined && (typeof raw.label !== 'string' || raw.label.length === 0 || raw.label.length > 128)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/label` })
      const tags = validateTags(raw.tags, ctx, `operations/${i}/tags`)
      if (!tags.ok) return tags
      const val = validateGraphEncode(raw.graph, ctx)
      if (!val.ok) return val
      ops.push({ documentId: raw.documentId, baseRevision: raw.baseRevision, graph: val.value.graph, graphHash: val.value.graphHash, title: raw.title, tags: tags.value, ...(typeof raw.label === 'string' ? { label: raw.label } : {}) })
    }
    const projectKeys = await resolveProjectKeys(ops, ctx)
    if (!projectKeys.ok) return projectKeys
    return await locks.withMany(projectKeys.value, () => executeBatch(ops, body.dryRun === true, ctx))
  }

  async function routeApproveNewSourceDocument(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['reviewId', 'projectId', 'path', 'language', 'graph', 'title', 'tags', 'manifestBaseRevision'], ['reviewId', 'projectId', 'path', 'language', 'graph', 'title', 'tags', 'manifestBaseRevision'], ctx)
    if (!c.ok) return c
    const rid = validateReviewId(body.reviewId, ctx)
    if (!rid.ok) return rid
    if (typeof body.projectId !== 'string' || typeof body.path !== 'string' || typeof body.language !== 'string' || typeof body.title !== 'string') return refuse('InvalidArgument', ctx, { field: 'body' })
    if (body.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title' })
    if (typeof body.manifestBaseRevision !== 'number' || !Number.isInteger(body.manifestBaseRevision) || body.manifestBaseRevision < 0) return refuse('InvalidArgument', ctx, { field: 'manifestBaseRevision' })
    const pid = validateId('project', body.projectId, ctx)
    if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: 'projectId' })
    const pathCheck = validateProjectPath(body.path, ctx)
    if (!pathCheck.ok) return refuse(pathCheck.refusal.name, ctx, { field: 'path' })
    const tags = validateTags(body.tags, ctx, '/tags')
    if (!tags.ok) return tags
    const val = validateGraphEncode(body.graph, ctx)
    if (!val.ok) return val
    if (typeof body.language !== 'string' || body.language.length === 0) return refuse('InvalidArgument', ctx, { field: '/language' })
    if (!resolveLanguageForProjectPath(pathCheck.value)) return refuse('UnsupportedLanguage', ctx, { field: '/language', detail: 'path has no registered language' })
    if (body.language !== 'typescript' && body.language !== 'javascript') return refuse('UnsupportedLanguage', ctx, { field: '/language', detail: 'unregistered language' })
    if (val.value.graph.file.path !== pathCheck.value) return refuse('InvalidArgument', ctx, { field: 'graph/path', detail: 'graph path must match approval path' })
    if (val.value.graph.file.language !== body.language) return refuse('InvalidArgument', ctx, { field: '/language', detail: 'graph language must match approval language' })
    return await locks.with(pid.value, async () => {
      const wikiRes = await findWikiByName(`emerald:${pid.value}`, ctx)
      if (!wikiRes.ok) return wikiRes
      if (!wikiRes.value) return refuse('ProjectNotFound', ctx, { subject: pid.value })
      const wikiId = wikiRes.value.id
      const manifest = await manifestForWiki(wikiId, ctx)
      if (!manifest.ok) return manifest
      if (manifest.value.manifest.projectId !== pid.value) return refuse('SchemaMismatch', ctx, { subject: pid.value })
      const mDoc = manifest.value.doc
      const pathHash = hashHex(pathCheck.value)
      const projectTag = `emerald:project:${pid.value}`
      const pathTag = `emerald:path:${pathHash}`
      const pathMatches = manifest.value.manifest.files.filter((f) => f.path === pathCheck.value)
      if (pathMatches.length > 1) return refuse('ConflictError', ctx, { subject: reviewIdOrPath(body.reviewId), field: 'path', detail: 'duplicate manifest path binding' })
      const existingEntry = pathMatches[0]
      if (existingEntry) {
        const docMatches = manifest.value.manifest.files.filter((f) => f.documentId === existingEntry.documentId)
        if (docMatches.length !== 1 || docMatches[0]!.path !== existingEntry.path) return refuse('ConflictError', ctx, { subject: existingEntry.documentId, field: 'path', detail: 'ambiguous manifest documentId binding' })
        const docRes = await readSourceView(existingEntry.documentId, ctx)
        if (!docRes.ok) return refuse('ConflictError', ctx, { subject: existingEntry.documentId, field: 'path', detail: 'existing path unreadable' })
        if (!docRes.value.tags.includes(pathTag) || !docRes.value.tags.includes(projectTag)) {
          return refuse('ConflictError', ctx, { subject: existingEntry.documentId, field: 'path', detail: 'existing path bound to another document' })
        }
        const curHash = validateGraph({ graph: docRes.value.graph, correlationId: ctx.correlationId })
        if (!curHash.ok || curHash.value.graphHash !== val.value.graphHash) {
          return refuse('ConflictError', ctx, { subject: existingEntry.documentId, field: 'path', detail: 'existing path differs from approved graph' })
        }
        return ok({
          documentId: existingEntry.documentId,
          revision: docRes.value.revision,
          graphHash: val.value.graphHash,
          manifestDocumentId: mDoc.documentId,
          manifestRevision: mDoc.revision,
          status: 'reconciled'
        })
      }
      if (mDoc.revision !== body.manifestBaseRevision) {
        return refuse('ConflictError', ctx, { subject: body.reviewId as string, field: 'manifestBaseRevision', detail: 'stale manifest revision' })
      }
      const nonce = randomBytes(8).toString('hex')
      const nonceTag = `emerald:nonce:${nonce}`
      const docTags = ['emerald', projectTag, SOURCE_TAG, pathTag, nonceTag, ...tags.value]
      const docTitle = body.title as string
      const orphanMatches = await listAllDocuments({ wikiId, tags: [projectTag, SOURCE_TAG, pathTag] }, ctx)
      if (!orphanMatches.ok) return orphanMatches
      if (orphanMatches.value.length > 1) return refuse('EngineError', ctx, { subject: pathHash, detail: 'ambiguous path reconciliation' })
      let newDoc: EngineDocument
      if (orphanMatches.value.length === 1) {
        const orphan = orphanMatches.value[0]!
        if (orphan.revision !== 0 || orphan.graph) return refuse('ConflictError', ctx, { subject: pathHash, field: 'path', detail: 'path bound to a committed orphan document' })
        newDoc = orphan
      } else {
        const created = await opts.engine.createDocument({ wikiId, title: docTitle, tags: docTags, ...prov(ctx) }, ctx)
        if (!created.ok) {
          if (created.refusal.name === 'ConflictError') return created
          const reconcile = await listAllDocuments({ wikiId, tags: [projectTag, SOURCE_TAG, nonceTag] }, ctx)
          if (!reconcile.ok) return reconcile
          if (reconcile.value.length !== 1) return refuse('EngineError', ctx, { subject: hashHex(nonce), detail: 'create-unconfirmed' })
          newDoc = reconcile.value[0]!
        } else {
          newDoc = created.value
        }
      }
      const reconcileOrCleanup = async (): Promise<Outcome<unknown> | null> => {
        const rc = cleanCtx(ctx)
        const checkManifest = await manifestForWiki(wikiId, rc)
        if (checkManifest.ok) {
          const entry = checkManifest.value.manifest.files.find((f) => f.path === pathCheck.value && f.documentId === newDoc.documentId)
          if (entry) {
            const docView = await readSourceView(newDoc.documentId, rc)
            if (docView.ok && docView.value.revision === 1) {
              const hv = validateGraph({ graph: docView.value.graph, correlationId: ctx.correlationId })
              if (hv.ok && hv.value.graphHash === val.value.graphHash) {
                return ok({
                  documentId: newDoc.documentId,
                  revision: 1,
                  graphHash: val.value.graphHash,
                  manifestDocumentId: checkManifest.value.doc.documentId,
                  manifestRevision: checkManifest.value.doc.revision,
                  status: 'created'
                })
              }
            }
          }
        }
        const docCheck = await opts.engine.getDocument(newDoc.documentId, rc)
        if (!docCheck.ok) {
          if (docCheck.refusal.name === 'DocumentNotFound') return null
          return refuse('EngineError', ctx, { subject: body.reviewId as string, detail: 'orphan reconciliation failed' })
        }
        if (docCheck.value.revision === 0 && !docCheck.value.graph) {
          const del = await opts.engine.deleteDocument(newDoc.documentId, rc)
          if (!del.ok && del.refusal.name !== 'DocumentNotFound') {
            return refuse('EngineError', ctx, { subject: body.reviewId as string, detail: 'orphan cleanup failed' })
          }
          return null
        }
        // A committed document not referenced by the manifest is ambiguous: never delete it blindly.
        return refuse('EngineError', ctx, { subject: body.reviewId as string, detail: 'approval outcome ambiguous' })
      }
      const newFiles = [...manifest.value.manifest.files, { path: pathCheck.value, documentId: newDoc.documentId, language: body.language as string, contentHash: val.value.graphHash, revision: 1 }]
      const manifestGraph = manifestGraphFor(manifest.value.graph, { projectId: pid.value, name: manifest.value.manifest.name, files: newFiles })
      const newWire = encodeGnosisGraph({ graph: val.value.graph, documentId: newDoc.documentId, correlationId: ctx.correlationId })
      if (!newWire.ok) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return newWire
      }
      const manifestWire = encodeGnosisGraph({ graph: manifestGraph, documentId: mDoc.documentId, correlationId: ctx.correlationId })
      if (!manifestWire.ok) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return manifestWire
      }
      const p = prov(ctx)
      const docArgs = { documentId: newDoc.documentId, base_revision: 0, graph: toEngineGraph(newWire.value), title: body.title, tags: docTags, ...p }
      const manifestArgs = { documentId: mDoc.documentId, base_revision: body.manifestBaseRevision, graph: toEngineGraph(manifestWire.value), title: mDoc.title, tags: [...mDoc.tags], ...p }
      const bodyBytes = Buffer.byteLength(canonicalJsonString({ operations: [{ method: 'updateDocument', args: docArgs }, { method: 'updateDocument', args: manifestArgs }] }), 'utf8')
      if (bodyBytes > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return refuse('OversizeInput', ctx, { field: 'graph', detail: 'approval payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      const batchRes = await opts.engine.batch({
        operations: [
          { method: 'updateDocument', args: docArgs },
          { method: 'updateDocument', args: manifestArgs }
        ],
        atomic: true,
        dryRun: false,
        caller: ctx.principal,
        authorship: ctx.authorship
      }, ctx)
      if (!batchRes.ok) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return batchRes.refusal.name === 'ConflictError' ? refuse('ConflictError', ctx, { subject: body.reviewId as string, detail: 'approval batch conflict' }) : batchRes
      }
      const r = batchRes.value
      if (r.failedOp !== undefined || !r.applied) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return refuse('ConflictError', ctx, { subject: body.reviewId as string, detail: 'approval batch conflict' })
      }
      if (!Array.isArray(r.results) || r.results.length !== 2 ||
          r.results[0]?.documentId !== newDoc.documentId || r.results[0]?.revision !== 1 ||
          r.results[1]?.documentId !== mDoc.documentId || r.results[1]?.revision !== body.manifestBaseRevision + 1) {
        const rec = await reconcileOrCleanup()
        if (rec) return rec
        return refuse('EngineError', ctx, { subject: body.reviewId as string, detail: 'malformed approval receipt' })
      }
      void refreshOntologyInstances(newDoc.documentId, val.value.graph, ctx)
      return ok({
        documentId: newDoc.documentId,
        revision: 1,
        graphHash: val.value.graphHash,
        manifestDocumentId: mDoc.documentId,
        manifestRevision: body.manifestBaseRevision + 1,
        status: 'created'
      })
    })
  }

  async function routeApproveStagedBatch(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['reviewId', 'operations', 'candidateKind'], ['reviewId', 'operations'], ctx)
    if (!c.ok) return c
    const rid = validateReviewId(body.reviewId, ctx)
    if (!rid.ok) return rid
    if (body.candidateKind !== undefined && body.candidateKind !== 'refactor-cascade' && body.candidateKind !== 'git-import-modify') {
      return refuse('InvalidArgument', ctx, { field: 'candidateKind' })
    }
    if (!Array.isArray(body.operations) || body.operations.length === 0) return refuse('InvalidArgument', ctx, { field: 'operations' })
    if (body.operations.length > limitValue('MAX_CASCADE_FILES')) return refuse('CascadeLimitExceeded', ctx, { field: 'operations', detail: 'operations exceeds MAX_CASCADE_FILES' })
    if (body.candidateKind === 'git-import-modify') {
      return await routeApproveGitModifyBatch(rid.value, body.operations as unknown[], ctx)
    }
    const seen = new Set<string>()
    const parsedOps: { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string; title: string; tags: string[]; expectedGraphHash: string; label?: string }[] = []
    for (let i = 0; i < body.operations.length; i += 1) {
      const raw = body.operations[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', ctx, { field: `operations/${i}` })
      const oc = closed(raw, ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'expectedGraphHash', 'label'], ['documentId', 'baseRevision', 'graph', 'title', 'tags', 'expectedGraphHash'], ctx, `operations/${i}`)
      if (!oc.ok) return oc
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0 || seen.has(raw.documentId)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/documentId`, detail: 'missing or duplicate documentId' })
      seen.add(raw.documentId)
      if (typeof raw.expectedGraphHash !== 'string' || !/^[0-9a-f]{64}$/.test(raw.expectedGraphHash)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/expectedGraphHash` })
      if (typeof raw.baseRevision !== 'number' || !Number.isInteger(raw.baseRevision) || raw.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/baseRevision` })
      if (typeof raw.title !== 'string') return refuse('InvalidArgument', ctx, { field: `operations/${i}/title` })
      if (raw.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: `operations/${i}/title` })
      if (raw.label !== undefined && (typeof raw.label !== 'string' || raw.label.length === 0 || raw.label.length > 128)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/label` })
      const tags = validateTags(raw.tags, ctx, `operations/${i}/tags`)
      if (!tags.ok) return tags
      const val = validateGraphEncode(raw.graph, ctx)
      if (!val.ok) return val
      parsedOps.push({ documentId: raw.documentId, baseRevision: raw.baseRevision, graph: val.value.graph, graphHash: val.value.graphHash, title: raw.title, tags: tags.value, expectedGraphHash: raw.expectedGraphHash, ...(typeof raw.label === 'string' ? { label: raw.label } : {}) })
    }
    const projectKeys: string[] = []
    for (const op of parsedOps) {
      const docRes = await opts.engine.getDocument(op.documentId, ctx)
      if (!docRes.ok) return docRes
      if (!Array.isArray(docRes.value.tags) || !docRes.value.tags.includes(SOURCE_TAG)) return refuse('SchemaMismatch', ctx, { subject: op.documentId, detail: 'target is not a source-file document' })
      if (!docRes.value.wikiId) return refuse('EngineError', ctx, { subject: op.documentId, detail: 'target wiki missing' })
      const m = await manifestForWiki(docRes.value.wikiId, ctx)
      if (!m.ok) return m
      projectKeys.push(m.value.manifest.projectId)
    }
    return await locks.withMany(projectKeys, async () => {
      for (let i = 0; i < parsedOps.length; i += 1) {
        const op = parsedOps[i]!
        const current = await readSourceTarget(op.documentId, ctx)
        if (!current.ok) return current
        if (current.value.revision !== op.baseRevision) {
          return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/baseRevision`, detail: 'candidate base revision mismatch' })
        }
        if (!current.value.graph) return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/expectedGraphHash`, detail: 'candidate base graph missing' })
        const curVal = validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
        if (!curVal.ok || curVal.value.graphHash !== op.expectedGraphHash) {
          return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/expectedGraphHash`, detail: 'candidate graph hash mismatch' })
        }
      }
      return executeBatch(parsedOps, false, ctx)
    })
  }

  async function routeApproveGitModifyBatch(reviewId: string, rawOperations: readonly unknown[], ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    if (rawOperations.length === 0) return refuse('InvalidArgument', ctx, { field: 'operations' })
    if (rawOperations.length > limitValue('MAX_CASCADE_FILES')) return refuse('CascadeLimitExceeded', ctx, { field: 'operations', detail: 'operations exceeds MAX_CASCADE_FILES' })
    const seen = new Set<string>()
    const parsed: { projectId: string; path: string; documentId: string; baseRevision: number; graph: SourceFileGraph; candidateGraphHash: string; expectedGraphHash: string; rawGraph: unknown }[] = []
    let projectId: string | undefined
    for (let i = 0; i < rawOperations.length; i += 1) {
      const raw = rawOperations[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', ctx, { field: `operations/${i}` })
      const oc = closed(raw, ['projectId', 'path', 'documentId', 'baseRevision', 'graph', 'expectedGraphHash', 'candidateGraphHash'], ['projectId', 'path', 'documentId', 'baseRevision', 'graph', 'expectedGraphHash', 'candidateGraphHash'], ctx, `operations/${i}`)
      if (!oc.ok) return oc
      const pid = validateId('project', raw.projectId, ctx)
      if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: `operations/${i}/projectId` })
      if (projectId !== undefined && projectId !== pid.value) return refuse('InvalidArgument', ctx, { field: 'projectId', detail: 'mixed projectId values' })
      projectId = pid.value
      const pathCheck = validateProjectPath(raw.path, ctx)
      if (!pathCheck.ok) return refuse(pathCheck.refusal.name, ctx, { field: `operations/${i}/path` })
      if (typeof raw.documentId !== 'string' || raw.documentId.length === 0 || seen.has(raw.documentId)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/documentId` })
      seen.add(raw.documentId)
      if (typeof raw.baseRevision !== 'number' || !Number.isInteger(raw.baseRevision) || raw.baseRevision < 0) return refuse('InvalidArgument', ctx, { field: `operations/${i}/baseRevision` })
      for (const k of ['expectedGraphHash', 'candidateGraphHash'] as const) {
        if (typeof raw[k] !== 'string' || !/^[0-9a-f]{64}$/.test(raw[k] as string)) return refuse('InvalidArgument', ctx, { field: `operations/${i}/${k}` })
      }
      const val = validateGraphEncode(raw.graph, ctx)
      if (!val.ok) return val
      if (val.value.graph.file.path !== pathCheck.value) return refuse('InvalidArgument', ctx, { field: `operations/${i}/graph/path`, detail: 'graph path must match operation path' })
      if (val.value.graphHash !== raw.candidateGraphHash) return refuse('ConflictError', ctx, { subject: raw.documentId, field: `operations/${i}/candidateGraphHash`, detail: 'candidate graph hash mismatch' })
      parsed.push({ projectId: pid.value, path: pathCheck.value, documentId: raw.documentId, baseRevision: raw.baseRevision, graph: val.value.graph, candidateGraphHash: raw.candidateGraphHash as string, expectedGraphHash: raw.expectedGraphHash as string, rawGraph: raw.graph })
    }
    if (projectId === undefined) return refuse('InvalidArgument', ctx, { field: 'projectId' })
    return await locks.with(projectId, async () => {
      const wikiRes = await findWikiByName(`emerald:${projectId}`, ctx)
      if (!wikiRes.ok) return wikiRes
      if (!wikiRes.value) return refuse('ProjectNotFound', ctx, { subject: projectId })
      const manifest = await manifestForWiki(wikiRes.value.id, ctx)
      if (!manifest.ok) return manifest
      if (manifest.value.manifest.projectId !== projectId) return refuse('ConflictError', ctx, { subject: projectId, detail: 'manifest project mismatch' })
      const ops: { documentId: string; baseRevision: number; graph: SourceFileGraph; graphHash: string; title: string; tags: string[]; expectedGraphHash: string }[] = []
      for (let i = 0; i < parsed.length; i += 1) {
        const op = parsed[i]!
        const pathMatches = manifest.value.manifest.files.filter((f) => f.path === op.path)
        const docMatches = manifest.value.manifest.files.filter((f) => f.documentId === op.documentId)
        if (pathMatches.length !== 1 || docMatches.length !== 1 || pathMatches[0]!.documentId !== op.documentId || docMatches[0]!.path !== op.path) {
          return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/documentId`, detail: 'manifest path/documentId binding missing or ambiguous' })
        }
        const current = await readSourceTarget(op.documentId, ctx)
        if (!current.ok) return current
        if (current.value.revision !== op.baseRevision) return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/baseRevision`, detail: 'candidate base revision mismatch' })
        if (!current.value.graph) return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/expectedGraphHash`, detail: 'candidate base graph missing' })
        const curVal = validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
        if (!curVal.ok || curVal.value.graphHash !== op.expectedGraphHash) return refuse('ConflictError', ctx, { subject: op.documentId, field: `operations/${i}/expectedGraphHash`, detail: 'candidate graph hash mismatch' })
        const descriptiveTags = current.value.tags.filter((tag) => !isReservedTag(tag))
        ops.push({ documentId: op.documentId, baseRevision: op.baseRevision, graph: op.graph, graphHash: op.candidateGraphHash, title: current.value.title, tags: descriptiveTags, expectedGraphHash: op.expectedGraphHash })
      }
      return executeBatch(ops, false, ctx)
    })
  }

  async function routeApproveStagedDeletion(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const c = closed(body, ['reviewId', 'projectId', 'path', 'documentId', 'manifestBaseRevision', 'expectedRevision', 'expectedGraphHash', 'expectedCandidateGraphHash'],
      ['reviewId', 'projectId', 'path', 'documentId', 'manifestBaseRevision', 'expectedRevision', 'expectedGraphHash', 'expectedCandidateGraphHash'], ctx)
    if (!c.ok) return c
    const rid = validateReviewId(body.reviewId, ctx)
    if (!rid.ok) return rid
    const pid = validateId('project', body.projectId, ctx)
    if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: 'projectId' })
    const pathCheck = validateProjectPath(body.path, ctx)
    if (!pathCheck.ok) return refuse(pathCheck.refusal.name, ctx, { field: 'path' })
    if (typeof body.documentId !== 'string' || body.documentId.length === 0 || body.documentId.length > 128) return refuse('InvalidArgument', ctx, { field: 'documentId' })
    for (const k of ['manifestBaseRevision', 'expectedRevision'] as const) {
      if (typeof body[k] !== 'number' || !Number.isInteger(body[k]) || (body[k] as number) < 0) return refuse('InvalidArgument', ctx, { field: k })
    }
    if (typeof body.expectedGraphHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.expectedGraphHash)) return refuse('InvalidArgument', ctx, { field: 'expectedGraphHash' })
    if (typeof body.expectedCandidateGraphHash !== 'string') return refuse('InvalidArgument', ctx, { field: '/expectedCandidateGraphHash' })
    if (body.expectedCandidateGraphHash !== GIT_ABSENT_GRAPH_HASH) return refuse('InvalidArgument', ctx, { field: '/expectedCandidateGraphHash', detail: 'expectedCandidateGraphHash must equal canonical absent sentinel' })
    const reviewId = rid.value
    const projectId = pid.value
    const path = pathCheck.value
    const documentId = body.documentId
    const manifestBaseRevision = body.manifestBaseRevision as number
    const expectedRevision = body.expectedRevision as number
    const expectedGraphHash = body.expectedGraphHash as string
    return await locks.with(projectId, async () => {
      const wikiRes = await findWikiByName(`emerald:${projectId}`, ctx)
      if (!wikiRes.ok) return wikiRes
      if (!wikiRes.value) return refuse('ProjectNotFound', ctx, { subject: projectId })
      const wikiId = wikiRes.value.id
      const manifest = await manifestForWiki(wikiId, ctx)
      if (!manifest.ok) return manifest
      if (manifest.value.manifest.projectId !== projectId) return refuse('ConflictError', ctx, { subject: reviewId, detail: 'manifest project mismatch' })
      const mDoc = manifest.value.doc
      if (mDoc.revision !== manifestBaseRevision) return refuse('ConflictError', ctx, { subject: reviewId, field: 'manifestBaseRevision', detail: 'stale manifest base revision' })
      const pathMatches = manifest.value.manifest.files.filter((f) => f.path === path)
      const docMatches = manifest.value.manifest.files.filter((f) => f.documentId === documentId)
      if (pathMatches.length !== 1 || docMatches.length !== 1 || pathMatches[0]!.documentId !== documentId || docMatches[0]!.path !== path) {
        return refuse('ConflictError', ctx, { subject: documentId, field: 'documentId', detail: 'manifest path/documentId binding missing or ambiguous' })
      }
      const docRes = await opts.engine.getDocument(documentId, ctx)
      if (!docRes.ok) return docRes
      if (!Array.isArray(docRes.value.tags) || !docRes.value.tags.includes(SOURCE_TAG)) return refuse('ConflictError', ctx, { subject: documentId, detail: 'document is not a committed source file' })
      if (!docRes.value.tags.includes(`emerald:project:${projectId}`) || !docRes.value.tags.includes(`emerald:path:${hashHex(path)}`)) {
        return refuse('ConflictError', ctx, { subject: documentId, detail: 'document tags do not bind project/path' })
      }
      if (docRes.value.revision !== expectedRevision) return refuse('ConflictError', ctx, { subject: documentId, field: 'expectedRevision', detail: 'document revision mismatch' })
      const current = await readSourceView(documentId, ctx)
      if (!current.ok) return current
      const curVal = validateGraph({ graph: current.value.graph, correlationId: ctx.correlationId })
      if (!curVal.ok) return curVal
      if (curVal.value.graphHash !== expectedGraphHash) return refuse('ConflictError', ctx, { subject: documentId, field: 'expectedGraphHash', detail: 'document graph hash mismatch' })
      if (typeof opts.engine.status !== 'function') return refuse('OperationUnsupported', ctx, { subject: projectId, field: 'status', detail: 'atomic batch delete capability unavailable' })
      let probe: Outcome<{ readonly capabilities?: { readonly batchDeleteDocument?: boolean } }>
      try { probe = await opts.engine.status(cleanCtx(ctx)) } catch { probe = refuse('EngineUnavailable', ctx, { detail: 'engine status unavailable' }) }
      if (!probe.ok || probe.value?.capabilities?.batchDeleteDocument !== true) {
        return refuse('OperationUnsupported', ctx, { subject: projectId, field: 'status', detail: 'atomic batch delete unsupported' })
      }
      const remainingFiles = manifest.value.manifest.files.filter((f) => !(f.path === path && f.documentId === documentId))
      const nextManifestGraph = manifestGraphFor(manifest.value.graph, { projectId, name: manifest.value.manifest.name, files: remainingFiles })
      const wire = encodeGnosisGraph({ graph: nextManifestGraph, documentId: mDoc.documentId, correlationId: ctx.correlationId })
      if (!wire.ok) return refuse(wire.refusal.name, ctx, { subject: reviewId, detail: wire.refusal.detail })
      const p = prov(ctx)
      const updateArgs = { documentId: mDoc.documentId, base_revision: manifestBaseRevision, graph: toEngineGraph(wire.value), title: mDoc.title, tags: [...mDoc.tags], ...p }
      const deleteArgs = { documentId }
      const requestBytes = Buffer.byteLength(canonicalJsonString({ schemaVersion: 1, idFormat: 'opaque-string-v1', payload: { operations: [{ method: 'updateDocument', args: updateArgs }, { method: 'deleteDocument', args: deleteArgs }], atomic: true, dryRun: false } }), 'utf8')
      if (requestBytes > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuse('OversizeInput', ctx, { field: 'operations', detail: 'deletion batch exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      let batchRes: Outcome<{ applied: boolean; results: readonly { documentId: string; revision: number; graphHash?: string; status?: string }[]; failedOp?: number; error?: string }>
      try {
        batchRes = await opts.engine.batch({ operations: [{ method: 'updateDocument', args: updateArgs }, { method: 'deleteDocument', args: deleteArgs }], atomic: true, dryRun: false, caller: ctx.principal, authorship: ctx.authorship }, ctx)
      } catch {
        batchRes = refuse('EngineUnavailable', ctx, { subject: reviewId, detail: 'deletion batch reply lost' })
      }
      if (batchRes.ok) {
        const r = batchRes.value
        if (r.failedOp !== undefined || r.applied !== true) return refuse('ConflictError', ctx, { subject: reviewId, detail: 'deletion batch not applied' })
        if (!Array.isArray(r.results) || r.results.length !== 2 || r.results[0]?.documentId !== mDoc.documentId || r.results[0]?.revision !== manifestBaseRevision + 1 || r.results[1]?.documentId !== documentId) {
          return refuse('EngineError', ctx, { subject: reviewId, detail: 'malformed deletion batch receipt' })
        }
        return ok({ documentId, projectId, path, manifestDocumentId: mDoc.documentId, manifestRevision: manifestBaseRevision + 1, status: 'deleted', deleted: true })
      }
      if (batchRes.refusal.name === 'ConflictError') return refuse('ConflictError', ctx, { subject: reviewId, detail: 'deletion batch conflict' })
      if (batchRes.refusal.name === 'EngineUnavailable' || batchRes.refusal.name === 'EngineError') {
        const rc = cleanCtx(ctx)
        const checkManifest = await manifestForWiki(wikiId, rc)
        const checkDoc = await opts.engine.getDocument(documentId, rc)
        const docAbsent = !checkDoc.ok && checkDoc.refusal.name === 'DocumentNotFound'
        const docPresent = checkDoc.ok && checkDoc.value.revision === expectedRevision
        if (checkManifest.ok) {
          const mNow = checkManifest.value
          const entryStill = mNow.manifest.files.some((f) => f.path === path && f.documentId === documentId)
          if (mNow.doc.revision === manifestBaseRevision + 1 && !entryStill && docAbsent) {
            return ok({ documentId, projectId, path, manifestDocumentId: mDoc.documentId, manifestRevision: manifestBaseRevision + 1, status: 'reconciled', deleted: true })
          }
          if (mNow.doc.revision === manifestBaseRevision && entryStill && docPresent) {
            return refuse('EngineError', ctx, { subject: reviewId, detail: 'deletion approval unconfirmed' })
          }
        }
        return refuse('EngineError', ctx, { subject: reviewId, detail: 'deletion approval outcome ambiguous' })
      }
      return batchRes
    })
  }

  async function verifyCitations(citations: readonly { wikiId?: string; documentId: string; nodeId?: string }[], wikiId: string, ctx: ModuleAuthContext): Promise<Outcome<true>> {
    for (let i = 0; i < citations.length; i += 1) {
      const cite = citations[i]!
      if (cite.wikiId !== undefined && cite.wikiId !== wikiId) {
        return refuse('InvalidArgument', ctx, { field: `citations/${i}/wikiId`, detail: 'citation outside target wiki' })
      }
      const docRes = await opts.engine.getDocument(cite.documentId, ctx)
      if (!docRes.ok) {
        if (docRes.refusal.name === 'DocumentNotFound') return refuse('InvalidArgument', ctx, { field: `citations/${i}`, detail: 'cited document missing' })
        return refuse(docRes.refusal.name, ctx, { field: `citations/${i}`, detail: 'citation lookup failed' })
      }
      if (cite.wikiId === undefined && docRes.value.wikiId && docRes.value.wikiId !== wikiId) {
        return refuse('InvalidArgument', ctx, { field: `citations/${i}`, detail: 'cited document outside target wiki' })
      }
      if (cite.nodeId !== undefined) {
        const node = docRes.value.graph?.nodes.find((n) => n.node_id === cite.nodeId)
        if (!node) return refuse('InvalidArgument', ctx, { field: `citations/${i}/nodeId`, detail: 'cited node missing' })
      }
    }
    return ok(true)
  }

  async function createFactInternal(body: Record<string, unknown>, ctx: ModuleAuthContext, requireReview: boolean): Promise<Outcome<unknown>> {
    const allowed = requireReview
      ? ['reviewId', 'wikiId', 'documentId', 'factKey', 'value', 'citations', 'homeDocumentId']
      : ['wikiId', 'documentId', 'factKey', 'value', 'citations', 'homeDocumentId']
    const required = requireReview
      ? ['reviewId', 'wikiId', 'documentId', 'factKey', 'value', 'citations']
      : ['wikiId', 'documentId', 'factKey', 'value', 'citations']
    const c = closed(body, allowed, required, ctx)
    if (!c.ok) return c
    if (requireReview) {
      const rid = validateReviewId(body.reviewId, ctx)
      if (!rid.ok) return rid
    }
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0 || typeof body.documentId !== 'string' || body.documentId.length === 0 || typeof body.factKey !== 'string' || typeof body.value !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (body.factKey.length === 0) return refuse('InvalidArgument', ctx, { field: 'factKey', detail: 'factKey must be non-empty' })
    if (body.factKey.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'factKey', detail: 'factKey exceeds MAX_FACT_KEY_CHARS' })
    if (body.value.length === 0) return refuse('InvalidArgument', ctx, { field: 'value' })
    if (body.homeDocumentId !== undefined && (typeof body.homeDocumentId !== 'string' || body.homeDocumentId.length === 0)) return refuse('InvalidArgument', ctx, { field: 'homeDocumentId' })
    const citations = validateCitations(body.citations, ctx)
    if (!citations.ok) return citations
    const verified = await verifyCitations(citations.value, body.wikiId, ctx)
    if (!verified.ok) return verified
    const payload: Record<string, unknown> = {
      wikiId: body.wikiId,
      documentId: body.documentId,
      factKey: body.factKey,
      value: body.value,
      citations: citations.value,
      caller: ctx.principal,
      authorship: ctx.authorship
    }
    if (typeof body.homeDocumentId === 'string') payload.homeDocumentId = body.homeDocumentId
    const res = await opts.engine.createFact(payload, ctx)
    if (!res.ok) {
      if (requireReview && (res.refusal.name === 'EngineError' || res.refusal.name === 'EngineUnavailable' || res.refusal.name === 'ProviderUnavailable')) {
        const read = await opts.engine.readFacts(body.wikiId, { factKey: body.factKey, limit: 10 }, cleanCtx(ctx))
        if (read.ok && Array.isArray(read.value) && read.value.length === 1) {
          const matched = validateFactView(read.value[0], ctx)
          if (!matched.ok) return refuse('EngineError', ctx, { subject: body.factKey as string, detail: 'fact approval unconfirmed' })
          const f = matched.value
          const same = f.documentId === body.documentId && f.wikiId === body.wikiId && f.factKey === body.factKey && f.value === body.value &&
            JSON.stringify(normalizeCitationList(f.citations)) === JSON.stringify(normalizeCitationList(citations.value))
          if (!same) return refuse('EngineError', ctx, { subject: body.factKey as string, detail: 'fact approval mismatch' })
          return ok(f)
        }
        return refuse('EngineError', ctx, { subject: body.factKey as string, detail: 'fact approval unconfirmed' })
      }
      return res
    }
    const view = validateFactView(res.value, ctx)
    if (!view.ok) return view
    const expectedDoc = body.documentId
    const expectedKey = body.factKey
    const expectedValue = body.value
    const expectedCitations = JSON.stringify(normalizeCitationList(citations.value))
    const f = view.value
    if (f.documentId !== expectedDoc || f.wikiId !== (body.wikiId as string) || f.factKey !== expectedKey || f.value !== expectedValue ||
        JSON.stringify(normalizeCitationList(f.citations)) !== expectedCitations) {
      return refuse('EngineError', ctx, { subject: expectedKey, detail: 'fact create postcondition mismatch' })
    }
    return ok(f)
  }

  async function routeReadFacts(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const factsFence = bridgeFence(ctx)
    if (!factsFence.ok) return factsFence
    if (factsFence.value.active) {
      const allowed = evaluateAgentFenceDerivedScope(factsFence.value, { kind: 'fact', access: 'read' }, cleanCtx(ctx))
      if (!allowed.ok) return allowed as Outcome<never>
      if (!allowed.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'facts', detail: 'fenced fact read denied' })
    }
    const c = closed(body, ['wikiId', 'factKey', 'prefix', 'limit', 'offset'], ['wikiId'], ctx)
    if (!c.ok) return c
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0) return refuse('InvalidArgument', ctx, { field: 'wikiId' })
    if (body.factKey !== undefined && body.prefix !== undefined) return refuse('InvalidArgument', ctx, { field: 'prefix', detail: 'factKey and prefix are mutually exclusive' })
    if (body.factKey !== undefined) {
      if (typeof body.factKey !== 'string' || body.factKey.length === 0) return refuse('InvalidArgument', ctx, { field: 'factKey' })
      if (body.factKey.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'factKey' })
    }
    if (body.prefix !== undefined) {
      if (typeof body.prefix !== 'string' || body.prefix.length === 0) return refuse('InvalidArgument', ctx, { field: 'prefix' })
      if (body.prefix.length > limitValue('MAX_FACT_KEY_CHARS')) return refuse('OversizeInput', ctx, { field: 'prefix' })
    }
    const limit = body.limit === undefined ? limitValue('MAX_SEARCH_TOP_K') : body.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limitValue('MAX_SEARCH_TOP_K')) {
      return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    }
    if (body.offset !== undefined && (typeof body.offset !== 'number' || !Number.isInteger(body.offset) || body.offset < 0 || body.offset > limitValue('MAX_PROJECT_FILES'))) {
      return refuse('ValueOutOfRange', ctx, { field: 'offset' })
    }
    const res = await opts.engine.readFacts(body.wikiId, { ...(typeof body.factKey === 'string' ? { factKey: body.factKey } : {}), ...(typeof body.prefix === 'string' ? { prefix: body.prefix } : {}), limit, ...(typeof body.offset === 'number' ? { offset: body.offset } : {}) }, ctx)
    if (!res.ok) return res
    if (!Array.isArray(res.value)) return refuse('EngineError', ctx, { detail: 'malformed fact list' })
    if (res.value.length > limit) return refuse('EngineError', ctx, { detail: 'fact list exceeds limit' })
    const out: unknown[] = []
    for (const f of res.value) {
      const v = validateFactView(f, ctx)
      if (!v.ok) return v
      if (v.value.wikiId !== body.wikiId) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact scope mismatch' })
      if (typeof body.factKey === 'string' && v.value.factKey !== body.factKey) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact key mismatch' })
      if (typeof body.prefix === 'string' && !v.value.factKey.startsWith(body.prefix)) return refuse('EngineError', ctx, { subject: v.value.factKey, detail: 'fact prefix mismatch' })
      out.push(v.value)
    }
    return ok(out)
  }

  async function routeQuery(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const queryFence = bridgeFence(ctx)
    if (!queryFence.ok) return queryFence
    if (queryFence.value.active) return refuse('AgentFenceDenied', ctx, { field: 'query', detail: 'fenced query is default-denied' })
    const c = closed(body, ['query', 'mode', 'topK', 'filters'], ['query', 'mode', 'topK'], ctx)
    if (!c.ok) return c
    if (typeof body.query !== 'string' || body.query.length === 0 || body.query.length > limitValue('MAX_SEARCH_QUERY_CHARS')) {
      return refuse('SearchQueryInvalid', ctx, { field: 'query' })
    }
    if (body.mode !== 'keyword' && body.mode !== 'vector' && body.mode !== 'hybrid') return refuse('ValueOutOfRange', ctx, { field: 'mode' })
    if (typeof body.topK !== 'number' || !Number.isInteger(body.topK) || body.topK < 1 || body.topK > limitValue('MAX_SEARCH_TOP_K')) {
      return refuse('ValueOutOfRange', ctx, { field: 'topK' })
    }
    const filters = validateQueryFilters(body.filters, ctx)
    if (!filters.ok) return filters
    const res = await opts.engine.query({ query: body.query, mode: body.mode, topK: body.topK, ...(filters.value !== undefined ? { filters: filters.value } : {}) }, ctx)
    if (!res.ok) {
      if (res.refusal.name === 'ProviderUnavailable' && body.mode !== 'vector') return refuse('EngineError', ctx, { detail: 'engine query failed' })
      return res
    }
    if (!isPlainObject(res.value) || !Array.isArray(res.value.hits)) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
    if (res.value.hits.length > body.topK) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
    if (res.value.degraded !== undefined && res.value.degraded !== 'vector-unavailable') return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
    if (body.mode === 'vector' && res.value.degraded === 'vector-unavailable') {
      return refuse('ProviderUnavailable', ctx, { field: 'mode', detail: 'vector index unavailable' })
    }
    const hits: { documentId: string; nodeId?: string; score: number; snippet?: string; citation?: unknown }[] = []
    for (const h of res.value.hits) {
      if (!isPlainObject(h) || typeof h.documentId !== 'string' || h.documentId.length === 0 || typeof h.score !== 'number' || !Number.isFinite(h.score)) {
        return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
      }
      if (h.nodeId !== undefined && typeof h.nodeId !== 'string') return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
      if (h.snippet !== undefined && typeof h.snippet !== 'string') return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
      const citation = normalizeQueryCitation(h.citation, ctx)
      if (!citation.ok) return citation
      hits.push({
        documentId: h.documentId,
        score: h.score,
        ...(typeof h.nodeId === 'string' ? { nodeId: h.nodeId } : {}),
        ...(typeof h.snippet === 'string' ? { snippet: h.snippet } : {}),
        ...(citation.value !== undefined ? { citation: citation.value } : {})
      })
    }
    return ok({ hits, ...(res.value.degraded === 'vector-unavailable' ? { degraded: 'vector-unavailable' } : {}), engine: 'gnosis' })
  }

  async function routeWriteDerived(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const writeDerivedFence = bridgeFence(ctx)
    if (!writeDerivedFence.ok) return writeDerivedFence
    const c = closed(body, ['wikiId', 'documentType', 'title', 'tags', 'payload'], ['wikiId', 'documentType', 'title', 'tags', 'payload'], ctx)
    if (!c.ok) return c
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0 || body.documentType !== 'test-run' || typeof body.title !== 'string' || typeof body.payload !== 'string') {
      return refuse('InvalidArgument', ctx, { field: 'body' })
    }
    if (body.title.length > limitValue('MAX_TITLE_CHARS')) return refuse('OversizeInput', ctx, { field: 'title' })
    const tags = validateTags(body.tags, ctx)
    if (!tags.ok) return tags
    if (Buffer.byteLength(body.payload, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuse('OversizeInput', ctx, { field: 'payload' })
    const parsedPayload = parseStructuredValue(body.payload, ctx)
    if (!parsedPayload.ok) return refuse(parsedPayload.refusal.name, ctx, { field: 'payload' })
    if (canonicalJsonString(parsedPayload.value) !== body.payload) return refuse('InvalidArgument', ctx, { field: 'payload', detail: 'payload must be canonical JSON' })
    const manifest = await manifestForWiki(body.wikiId, ctx)
    if (!manifest.ok) return manifest
    const pid = manifest.value.manifest.projectId
    let derivedScopeTag: string | undefined
    if (writeDerivedFence.value.active) {
      const payloadObj = parsedPayload.value as { profileId?: unknown }
      const profileId = typeof payloadObj.profileId === 'string' ? payloadObj.profileId : undefined
      const allowed = evaluateAgentFenceDerivedScope(writeDerivedFence.value, { kind: 'derived-document', access: 'write', documentType: 'test-run', ...(profileId ? { profileId } : {}) }, cleanCtx(ctx))
      if (!allowed.ok) return allowed as Outcome<never>
      if (!allowed.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'derived', detail: 'fenced derived write denied' })
      const whole = evaluateAgentFenceWholeProjectRead(writeDerivedFence.value, pid, cleanCtx(ctx))
      if (!whole.ok) return whole as Outcome<never>
      if (!whole.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'derived', detail: 'fenced test-run requires whole-project read scope' })
      derivedScopeTag = `emerald:scope:${writeDerivedFence.value.fenceDigest ?? 'none'}`
    }
    return await locks.with(pid, async () => {
      const payloadText = body.payload as string
      const titleText = body.title as string
      const payloadValue = canonicalJsonString({ kind: 'derived', documentType: 'test-run', payload: payloadText })
      const graphBytes = Buffer.byteLength(payloadValue, 'utf8')
      if (graphBytes > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuse('OversizeInput', ctx, { field: 'payload' })
      const projectTag = `emerald:project:${pid}`
      const nonce = randomBytes(8).toString('hex')
      const nonceTag = `emerald:nonce:${nonce}`
      const docTags = ['emerald', projectTag, DERIVED_TAG, nonceTag, ...(derivedScopeTag ? [derivedScopeTag] : []), ...tags.value]
      const created = await opts.engine.createDocument({ wikiId: body.wikiId as string, title: body.title as string, tags: docTags, ...prov(ctx) }, ctx)
      let doc: EngineDocument
      let reconciled = false
      if (!created.ok) {
        if (created.refusal.name === 'ConflictError') return created
        const matches = await listAllDocuments({ wikiId: body.wikiId as string, tags: [projectTag, DERIVED_TAG, nonceTag] }, ctx)
        if (!matches.ok) return matches
        if (matches.value.length !== 1) return refuse('EngineError', ctx, { subject: hashHex(nonce), detail: 'create-unconfirmed' })
        doc = matches.value[0]!
        reconciled = true
      } else {
        doc = created.value
      }
      if (reconciled) {
        const root = doc.graph?.nodes.find((n) => n.node_id === 'f:root')
        if (root && root.value === payloadValue) {
          return ok({ documentId: doc.documentId, revision: doc.revision, status: 'reconciled', payloadSha256: hashHex(payloadText), title: titleText, tags: docTags })
        }
      }
      const graph: EngineGraph = {
        nodes: [{ document_id: doc.documentId, node_id: 'f:root', kind: 'Content', value: payloadValue, fact_key: null, target: null }],
        edges: [
          { source: [doc.documentId, 'ROOT'], target: [doc.documentId, 'f:root'], kind: 'DocHead', state: null, cross_wiki: false, relation_type: null },
          { source: [doc.documentId, 'f:root'], target: [doc.documentId, 'END'], kind: 'DocEnd', state: null, cross_wiki: false, relation_type: null }
        ]
      }
      const updated = await opts.engine.updateDocument({ documentId: doc.documentId, baseRevision: doc.revision, graph, title: titleText, tags: docTags, ...prov(ctx) }, ctx)
      if (!updated.ok) {
        const rc = cleanCtx(ctx)
        const check = await opts.engine.getDocument(doc.documentId, rc)
        if (check.ok && check.value.graph) {
          const root = check.value.graph.nodes.find((n) => n.node_id === 'f:root')
          if (root && root.value === payloadValue && check.value.revision === doc.revision + 1) {
            return ok({ documentId: doc.documentId, revision: check.value.revision, status: reconciled ? 'reconciled' : 'created', payloadSha256: hashHex(payloadText), title: titleText, tags: docTags })
          }
          return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'derived outcome ambiguous' })
        }
        if (check.ok && check.value.revision === 0 && !check.value.graph) {
          const del = await opts.engine.deleteDocument(doc.documentId, rc)
          if (!del.ok && del.refusal.name !== 'DocumentNotFound') {
            return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'derived orphan cleanup failed' })
          }
        }
        return updated
      }
      if (updated.value.revision !== doc.revision + 1) return refuse('EngineError', ctx, { subject: doc.documentId, detail: 'unexpected derived revision' })
      return ok({
        documentId: doc.documentId,
        revision: updated.value.revision,
        status: reconciled ? 'reconciled' : 'created',
        payloadSha256: hashHex(payloadText),
        title: titleText,
        tags: docTags
      })
    })
  }

  async function routeReadDerived(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const readDerivedFence = bridgeFence(ctx)
    if (!readDerivedFence.ok) return readDerivedFence
    const c = closed(body, ['wikiId', 'documentType', 'tags', 'limit', 'offset'], ['wikiId', 'documentType'], ctx)
    if (!c.ok) return c
    if (typeof body.wikiId !== 'string' || body.wikiId.length === 0 || body.documentType !== 'test-run') return refuse('InvalidArgument', ctx, { field: 'body' })
    if (body.limit !== undefined && (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > limitValue('MAX_SEARCH_TOP_K'))) {
      return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    }
    const limit = typeof body.limit === 'number' ? body.limit : limitValue('MAX_SEARCH_TOP_K')
    if (body.offset !== undefined && (typeof body.offset !== 'number' || !Number.isInteger(body.offset) || body.offset < 0)) {
      return refuse('InvalidArgument', ctx, { field: 'offset' })
    }
    const offset = typeof body.offset === 'number' ? body.offset : 0
    let filterTags: string[] = []
    if (body.tags !== undefined) {
      if (!Array.isArray(body.tags)) return refuse('InvalidArgument', ctx, { field: 'tags' })
      const checked = validateTags(body.tags, ctx)
      if (!checked.ok) return checked
      filterTags = checked.value
    }
    const manifest = await manifestForWiki(body.wikiId, ctx)
    if (!manifest.ok) return manifest
    const projectTag = `emerald:project:${manifest.value.manifest.projectId}`
    let requiredScopeTag: string | undefined
    if (readDerivedFence.value.active) {
      const profileTag = filterTags.find((t) => t.startsWith('profile:'))
      const profileId = profileTag ? profileTag.slice('profile:'.length) : undefined
      const allowed = evaluateAgentFenceDerivedScope(readDerivedFence.value, { kind: 'derived-document', access: 'read', documentType: 'test-run', ...(profileId ? { profileId } : {}) }, cleanCtx(ctx))
      if (!allowed.ok) return allowed as Outcome<never>
      if (!allowed.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'derived', detail: 'fenced derived read denied' })
      const whole = evaluateAgentFenceWholeProjectRead(readDerivedFence.value, manifest.value.manifest.projectId, cleanCtx(ctx))
      if (!whole.ok) return whole as Outcome<never>
      if (!whole.value.allowed) return refuse('AgentFenceDenied', ctx, { field: 'derived', detail: 'fenced test-run requires whole-project read scope' })
      requiredScopeTag = `emerald:scope:${readDerivedFence.value.fenceDigest ?? 'none'}`
    }
    const listed = await listAllDocuments({ wikiId: body.wikiId, tags: [projectTag, DERIVED_TAG, ...filterTags] }, ctx)
    if (!listed.ok) return listed
    const docs = listed.value.filter((d) => d.tags.includes(projectTag) && d.tags.includes(DERIVED_TAG) && filterTags.every((t) => d.tags.includes(t)) && (requiredScopeTag === undefined || d.tags.includes(requiredScopeTag)))
    docs.sort((a, b) => {
      const ta = a.updatedAt ?? ''
      const tb = b.updatedAt ?? ''
      return cmp(tb, ta) || cmp(b.documentId, a.documentId)
    })
    const page = docs.slice(offset, offset + limit)
    const items: unknown[] = []
    for (const doc of page) {
      const root = doc.graph?.nodes.find((n) => n.node_id === 'f:root')
      if (!root || typeof root.value !== 'string') return refuse('GraphInvalid', ctx, { subject: doc.documentId, detail: 'derived payload missing' })
      const parsed = parseStructuredValue(root.value, ctx)
      if (!parsed.ok) return refuse(parsed.refusal.name, ctx, { subject: doc.documentId, detail: 'derived payload invalid' })
      const val = parsed.value as { kind?: unknown; documentType?: unknown; payload?: unknown }
      if (val.kind !== 'derived' || val.documentType !== 'test-run' || typeof val.payload !== 'string') {
        return refuse('GraphInvalid', ctx, { subject: doc.documentId })
      }
      const inner = parseStructuredValue(val.payload, ctx)
      if (!inner.ok) return refuse('GraphInvalid', ctx, { subject: doc.documentId, detail: 'derived test-run payload invalid' })
      items.push({ documentId: doc.documentId, revision: doc.revision, title: doc.title, tags: [...doc.tags], payload: canonicalJsonString(inner.value) })
    }
    return ok({ items, hasMore: offset + limit < docs.length })
  }

  async function routeChanges(body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    const changesFence = bridgeFence(ctx)
    if (!changesFence.ok) return changesFence
    if (changesFence.value.active) return refuse('AgentFenceDenied', ctx, { field: 'changes', detail: 'fenced change feed is default-denied' })
    const c = closed(body, ['cursor', 'limit'], [], ctx)
    if (!c.ok) return c
    if (body.cursor !== undefined && (typeof body.cursor !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(body.cursor))) return refuse('InvalidArgument', ctx, { field: 'cursor' })
    const limit = body.limit === undefined ? limitValue('MAX_CHANGE_BATCH_EVENTS') : body.limit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limitValue('MAX_CHANGE_BATCH_EVENTS')) {
      return refuse('ValueOutOfRange', ctx, { field: 'limit' })
    }
    const requested = body.cursor === undefined ? 0 : Number(body.cursor)
    const hadState = changeLatest > 0 || changeRing.length > 0
    if (requested < changeTail) {
      return ok({ cursor: String(changeLatest), events: [], resyncRequired: true })
    }
    if (hadState && requested > changeLatest) {
      return ok({ cursor: String(changeLatest), events: [], resyncRequired: true })
    }
    const res = await opts.engine.changes({ ...(typeof body.cursor === 'string' ? { cursor: body.cursor } : {}), limit }, ctx)
    if (!res.ok) return res
    const batch: EngineChangeBatch = res.value
    if (!isPlainObject(batch) || typeof batch.cursor !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(batch.cursor) || !Array.isArray(batch.events)) {
      return refuse('EngineError', ctx, { detail: 'malformed change feed' })
    }
    const engineLatest = Number(batch.cursor)
    if (engineLatest < requested) {
      changeLatest = engineLatest
      return ok({ cursor: String(engineLatest), events: [], resyncRequired: true })
    }
    const normalized: { kind: string; documentId: string; revision: number; cursor?: string }[] = []
    for (const e of batch.events) {
      if (!isPlainObject(e) || typeof e.kind !== 'string' || e.kind.length === 0 || typeof e.documentId !== 'string' || e.documentId.length === 0 || typeof e.revision !== 'number' || !Number.isInteger(e.revision) || e.revision < 0) {
        return refuse('EngineError', ctx, { detail: 'malformed change event' })
      }
      normalized.push({ kind: e.kind, documentId: e.documentId, revision: e.revision, ...(typeof e.cursor === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(e.cursor) ? { cursor: e.cursor } : {}) })
    }
    if (normalized.length > 0) {
      const firstCursor = normalized[0]!.cursor !== undefined ? Number(normalized[0]!.cursor) : requested + 1
      if (firstCursor > requested + 1) return ok({ cursor: String(engineLatest), events: [], resyncRequired: true })
      const maxNew = Math.max(0, engineLatest - requested)
      for (let i = 0; i < normalized.length && i < maxNew; i += 1) {
        const cursor = normalized[i]!.cursor !== undefined ? Number(normalized[i]!.cursor) : requested + i + 1
        if (cursor <= changeLatest && changeRing.some((e) => e.cursor === cursor)) continue
        changeRing.push({ cursor, kind: normalized[i]!.kind, documentId: normalized[i]!.documentId, revision: normalized[i]!.revision })
        if (cursor > changeLatest) changeLatest = cursor
      }
      if (maxNew === 0) {
        // Engine returned events already covered by the latest cursor; no new events.
      }
    } else if (engineLatest > requested + 1) {
      changeLatest = Math.max(changeLatest, engineLatest)
      return ok({ cursor: String(changeLatest), events: [], resyncRequired: true })
    }
    if (engineLatest > changeLatest) changeLatest = engineLatest
    const cap = limitValue('MAX_CHANGE_BUFFER_EVENTS')
    while (changeRing.length > cap) changeRing.shift()
    changeTail = changeRing.length > 0 ? changeRing[0]!.cursor - 1 : changeLatest
    if (requested < changeTail) return ok({ cursor: String(changeLatest), events: [], resyncRequired: true })
    const pending = changeRing.filter((e) => e.cursor > requested)
    const chosen = pending.slice(0, limit)
    const events = chosen.map((e) => ({ kind: e.kind, documentId: e.documentId, revision: e.revision }))
    const cursor = chosen.length > 0 ? String(chosen[chosen.length - 1]!.cursor) : String(changeLatest)
    return ok({ cursor, events })
  }

  async function dispatch(route: BridgeRoute, body: Record<string, unknown>, ctx: ModuleAuthContext): Promise<Outcome<unknown>> {
    switch (route) {
      case '/emerald-store/health': {
        const c = closed(body, [], [], ctx)
        if (!c.ok) return c
        const ont = await setupOntology(ctx)
        if (!ont.ok) return ont
        return ok({ ready: true })
      }
      case '/emerald-store/open-project': return routeOpenProject(body, ctx)
      case '/emerald-store/get-project': return routeGetProject(body, ctx)
      case '/emerald-store/list-projects': return routeListProjects(body, ctx)
      case '/emerald-store/list-files': return routeListFiles(body, ctx)
      case '/emerald-store/get-file': return routeGetFile(body, ctx)
      case '/emerald-store/get-fenced-file': return routeGetFencedFile(body, ctx)
      case '/emerald-store/get-files': return routeGetFiles(body, ctx)
      case '/emerald-store/read-document-node': return routeReadDocumentNode(body, ctx)
      case '/emerald-store/create-source-document': return routeCreateSourceDocument(body, ctx)
      case '/emerald-store/delete-source-document': return routeDeleteSourceDocument(body, ctx)
      case '/emerald-store/commit-file': return routeCommitFile(body, ctx)
      case '/emerald-store/commit-batch': return routeCommitBatch(body, ctx)
      case '/emerald-store/approve-new-source-document': return routeApproveNewSourceDocument(body, ctx)
      case '/emerald-store/approve-staged-batch': return routeApproveStagedBatch(body, ctx)
      case '/emerald-store/approve-staged-deletion': return routeApproveStagedDeletion(body, ctx)
      case '/emerald-store/approve-pending-fact': return createFactInternal(body, ctx, true)
      case '/emerald-store/create-fact': return createFactInternal(body, ctx, false)
      case '/emerald-store/facts': return routeReadFacts(body, ctx)
      case '/emerald-store/query': return routeQuery(body, ctx)
      case '/emerald-store/derived-documents/write': return routeWriteDerived(body, ctx)
      case '/emerald-store/derived-documents/read': return routeReadDerived(body, ctx)
      case '/emerald-store/changes': return routeChanges(body, ctx)
    }
  }

  function statusForRefusal(name: string): number {
    if (name === 'Unauthenticated') return 401
    if (name === 'ApprovalRequired' || name === 'NotAuthorized') return 403
    if (name === 'ConflictError') return 409
    if (name === 'OversizeInput' || name === 'GraphTooLarge') return 413
    if (name === 'RateLimited') return 429
    if (name === 'EngineUnavailable' || name === 'ProviderUnavailable') return 503
    if (name === 'EngineError' || name === 'InternalError') return 502
    return 400
  }

  const server = http.createServer((req, res) => {
    const method = req.method ?? ''
    const urlPath = (req.url ?? '').split('?')[0] ?? ''
    const send = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (method !== 'POST') { send(405, { ok: false, refusal: { name: 'OperationUnsupported', correlationId: 'unknown' } }); return }
    if (!(ROUTES as readonly string[]).includes(urlPath)) {
      send(404, { ok: false, refusal: { name: 'OperationUnsupported', correlationId: 'unknown' } })
      return
    }
    const route = urlPath as BridgeRoute
    const operation = ROUTE_OPERATION[route]
    const ctxBase: CorrelationContext = { correlationId: typeof req.headers['x-provident-correlation'] === 'string' ? req.headers['x-provident-correlation'] : 'unknown' }
    const chunks: Buffer[] = []
    let bytes = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > limitValue('MAX_TOOL_ARG_BYTES')) { tooLarge = true; return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        if (tooLarge) {
          const out = refuse('OversizeInput', ctxBase, { field: 'body', detail: 'module request body exceeds MAX_TOOL_ARG_BYTES' })
          logRefusal(operation, out.refusal.name)
          send(413, { ok: false, refusal: out.refusal })
          return
        }
        const authResult = auth.validateModuleRequest(req.headers as Record<string, string | undefined>, operation)
        if (!authResult.ok) {
          logRefusal(operation, authResult.refusal.name)
          send(statusForRefusal(authResult.refusal.name), { ok: false, refusal: authResult.refusal })
          return
        }
        let body: unknown
        const raw = Buffer.concat(chunks).toString('utf8')
        if (raw.length === 0) body = {}
        else {
          try { body = JSON.parse(raw) } catch {
            const out = refuse('InvalidArgument', authResult.value, { field: 'body', detail: 'malformed JSON body' })
            logRefusal(operation, out.refusal.name)
            send(400, { ok: false, refusal: out.refusal })
            return
          }
        }
        if (!isPlainObject(body)) {
          const out = refuse('InvalidArgument', authResult.value, { field: 'body', detail: 'expected JSON object body' })
          logRefusal(operation, out.refusal.name)
          send(400, { ok: false, refusal: out.refusal })
          return
        }
        const controller = new AbortController()
        const activeKey = Symbol('request')
        activeRequests.set(activeKey, {
          controller,
          principal: authResult.value.principal,
          ...(authResult.value.sessionId ? { sessionId: authResult.value.sessionId } : {}),
          module: authResult.value.module,
          jti: authResult.value.jti
        })
        const requestCtx: ModuleAuthContext = { ...authResult.value, signal: controller.signal }
        void dispatch(route, body, requestCtx).then((out) => {
          if (out.ok) {
            send(200, { ok: true, value: out.value })
            return
          }
          if (controller.signal.aborted) {
            const aborted = refuse('Unauthenticated', requestCtx, { detail: 'request aborted by revocation' })
            logRefusal(operation, aborted.refusal.name)
            send(401, { ok: false, refusal: aborted.refusal })
            return
          }
          logRefusal(operation, out.refusal.name)
          send(statusForRefusal(out.refusal.name), { ok: false, refusal: out.refusal })
        }).catch(() => {
          const out = controller.signal.aborted
            ? refuse('Unauthenticated', requestCtx, { detail: 'request aborted by revocation' })
            : refuse('InternalError', requestCtx, { detail: 'bridge internal failure' })
          logRefusal(operation, out.refusal.name)
          send(controller.signal.aborted ? 401 : 500, { ok: false, refusal: out.refusal })
        }).finally(() => { activeRequests.delete(activeKey) })
      } catch {
        const out = refuse('InternalError', ctxBase, { detail: 'bridge request failed' })
        logRefusal(operation, out.refusal.name)
        send(500, { ok: false, refusal: out.refusal })
      }
    })
  })

  const controlConnections = new WeakMap<object, ControlConnection>()
  const controlServer = http.createServer((req, res) => {
    const method = req.method ?? ''
    let conn = controlConnections.get(req.socket)
    if (!conn) {
      conn = auth.createControlConnection()
      controlConnections.set(req.socket, conn)
    }
    const connection = conn
    const urlPath = (req.url ?? '').split('?')[0] ?? ''
    const send = (status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void => {
      res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
      res.end(JSON.stringify(payload))
    }
    if (urlPath !== '/emerald-control') {
      send(404, { ok: false, refusal: { name: 'OperationUnsupported', correlationId: 'control' } })
      return
    }
    if (method !== 'POST') { send(405, { ok: false, refusal: { name: 'OperationUnsupported', correlationId: 'control' } }); return }
    const chunks: Buffer[] = []
    let bytes = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > limitValue('MAX_CONTROL_MESSAGE_BYTES')) { tooLarge = true; return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge || bytes > limitValue('MAX_CONTROL_MESSAGE_BYTES')) {
        send(413, { ok: false, refusal: { name: 'OversizeInput', correlationId: 'control', field: '/control' } })
        return
      }
      const rawText = Buffer.concat(chunks).toString('utf8')
      const out = auth.handleControlMessage(connection, rawText)
      if (out.ok) send(200, { ok: true, value: out.value })
      else {
        logRefusal('control', out.refusal.name)
        const headers: Record<string, string> = {}
        let wasControlAuth = false
        try {
          const parsed = JSON.parse(rawText) as { op?: unknown }
          wasControlAuth = parsed?.op === 'controlAuth'
        } catch { wasControlAuth = false }
        if (out.refusal.name === 'Unauthenticated') {
          const hello = auth.signControlHello(connection.connNonce)
          headers['x-provident-control-nonce'] = hello.connNonce
          if ('bridgeKid' in hello) {
            headers['x-provident-bridge-kid'] = hello.bridgeKid
            headers['x-provident-bridge-signature'] = hello.bridgeSignature
          }
        }
        send(statusForRefusal(out.refusal.name), { ok: false, refusal: out.refusal }, headers)
        if (wasControlAuth && out.refusal.name === 'Unauthenticated') {
          res.on('finish', () => { try { req.socket.destroy() } catch { /* ignore */ } })
        }
      }
    })
  })

  return {
    server,
    controlServer,
    auth,
    engine: opts.engine,
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
          reject(new Error('bridge must bind loopback only'))
          return
        }
        let settled = false
        const fail = (err: unknown): void => {
          if (settled) return
          settled = true
          try { server.close() } catch { /* ignore */ }
          try { controlServer.close() } catch { /* ignore */ }
          reject(err)
        }
        server.once('error', fail)
        controlServer.once('error', fail)
        const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
        server.listen(port, host, () => {
          controlServer.listen(0, host, () => {
            if (settled) return
            settled = true
            const addr = server.address()
            const ctlAddr = controlServer.address()
            const actualPort = typeof addr === 'object' && addr ? addr.port : port
            const controlPort = typeof ctlAddr === 'object' && ctlAddr ? ctlAddr.port : 0
            resolve({ port: actualPort, url: `http://${urlHost}:${actualPort}`, controlPort, controlUrl: `http://${urlHost}:${controlPort}` })
          })
        })
      })
    },
    close() {
      unsubscribeRevocation()
      return Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => controlServer.close(() => resolve()))
      ]).then(() => undefined)
    }
  }
}
