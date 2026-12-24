import { createHash } from 'node:crypto'
import {
  AI_TIER_ORDER_CANONICAL,
  GATED_TOOLS,
  REVIEW_POLICY,
  TOOL_BY_NAME,
  TOOL_CATALOG,
  isRefusalName,
  limitValue
} from '../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../src/shared/emerald/canonical-json.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import { emitRefusal, type LogRecord } from '../../src/shared/emerald/log.js'
import {
  mapAuthorship,
  ok,
  refuse,
  type Authorship,
  type ClockPort,
  type CorrelationContext,
  type IdPort,
  type InvocationHandle,
  type Outcome
} from '../../src/shared/emerald/result.js'
import type { CodeStorePort } from '../../src/shared/emerald/ports.js'
import type {
  BatchOperation,
  BatchReceipt,
  ChangeBatch,
  CommitBatchInput,
  CommitFileInput,
  CommitReceipt,
  CreateFactInput,
  CreateSourceDocumentInput,
  DerivedDocumentView,
  DocumentNodeView,
  FactView,
  FileDocumentView,
  FileSummary,
  ListFilesInput,
  OpenProjectInput,
  ProjectHandle,
  ProjectSummary,
  ReadDerivedDocumentsInput,
  ReadFactsInput,
  StoreQueryInput,
  StoreQueryResult,
  SubscribeInput,
  WriteDerivedDocumentInput,
  ApproveNewSourceDocumentInput,
  ApproveStagedBatchInput,
  ApprovePendingFactInput
} from '../../src/shared/emerald/ports.js'
import type {
  AiTier,
  CatalogEntry,
  DeclaredModule,
  ModuleToolDeclaration,
  Principal,
  ToolCatalogPort,
  ToolGate,
  ToolInvocation,
  ToolOutcome
} from '../../src/mcp/index.js'
import {
  canonicalRefusalName,
  closedObject,
  fail,
  FIXED_CLOCK_AT,
  hasLoneSurrogate,
  sha256Hex,
  validateCanonicalPath,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export interface StoreSnapshot {
  readonly documents: Record<string, { readonly revision: number; readonly graphHash: string }>
  readonly cursor: string
}

export interface FakeCodeStore extends CodeStorePort {
  snapshot(): StoreSnapshot
  revisionOf(documentId: string): number | null
  records(): readonly LogRecord[]
  injectFailure(operation: string, statusOrRefusal: string | number, once?: boolean): void
  callCounts(): Record<string, number>
}

interface StoredDoc {
  documentId: string
  revision: number
  title: string
  tags: string[]
  graph: any
  graphHash: string
  contentHash: string
  language: string
  path: string
}

interface StoredDerived {
  documentId: string
  revision: number
  title: string
  tags: string[]
  payload: string
  createdAt: string
}

interface FailureRule {
  operation: string
  refusal: string
  once: boolean
}

const STATUS_TO_REFUSAL: Record<string, string> = {
  '401': 'Unauthenticated',
  '409': 'ConflictError',
  '422': 'ValidationError',
  '503': 'EngineUnavailable'
}

function minimalGraph(path: string, language = 'typescript'): any {
  const contentHash = sha256Hex('')
  return {
    schema: 'emerald-code-graph/1',
    documentType: 'source-file',
    file: { path, language, contentHash, finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'harness' },
    root: { id: 'f:root', value: { kind: 'file', schema: 'emerald-code-graph/1', path, language, finalNewline: false, lineCount: 0, contentHash, blockCount: 0, nextLocalId: 1, originalEol: 'lf', adapterVersion: 'harness' } },
    blocks: [],
    lines: [],
    declarations: [],
    invocations: [],
    relations: []
  }
}

function basicGraphCheck(value: unknown, ctx: CorrelationContext): Outcome<any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('InvalidArgument', ctx, { field: 'graph', detail: 'graph must be an object' })
  const g = value as any
  if (g.schema !== 'emerald-code-graph/1' || g.documentType !== 'source-file') return refuse('SchemaMismatch', ctx, { field: 'graph', detail: 'unsupported graph schema' })
  if (!Array.isArray(g.blocks) || !Array.isArray(g.lines) || !Array.isArray(g.declarations) || !Array.isArray(g.invocations) || !Array.isArray(g.relations) || !g.root || !g.file) {
    return refuse('SchemaMismatch', ctx, { field: 'graph', detail: 'malformed source graph' })
  }
  return ok(g)
}

function graphHashOf(graph: unknown): string {
  try {
    return sha256Hex(canonicalJsonString(graph))
  } catch {
    return sha256Hex('{}')
  }
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function makeFakeCodeStore(seedInput: unknown, context: HarnessContext): Outcome<FakeCodeStore> {
  const operation = 'fake-store'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const closed = closedObject(operation, seedInput ?? {}, ['projects', 'documents', 'facts', 'derived', 'failures', 'queryAnswers', 'auxiliary'], [], ctx)
  if (!closed.ok) return closed
  const seed = closed.value
  const records: LogRecord[] = []
  const sink = { write: (r: LogRecord) => { records.push(r) } }
  const projects = new Map<string, ProjectHandle>()
  const docs = new Map<string, StoredDoc>()
  const facts: FactView[] = []
  const derived: StoredDerived[] = []
  const changes: Array<{ kind: string; documentId: string; revision: number; cursor: string }> = []
  const failures: FailureRule[] = []
  const counts: Record<string, number> = {}
  let cursorSeq = 0
  let derivedSeq = 0
  let queryAnswers: StoreQueryResult = { hits: [], engine: 'gnosis' }

  const refuseOp = (op: string, name: Parameters<typeof refuse>[0], spec: { subject?: string; field?: string; detail?: string } = {}): Outcome<never> => {
    const out = refuse(name, ctx, { ...spec, detail: spec.detail ?? 'fake store operation refused' })
    emitRefusal(sink, 'oracle-harness', op, op, out.refusal, { now: () => FIXED_CLOCK_AT })
    return out as Outcome<never>
  }
  const maybeFail = (op: string): Outcome<never> | null => {
    counts[op] = (counts[op] ?? 0) + 1
    const idx = failures.findIndex((f) => f.operation === op)
    if (idx < 0) return null
    const rule = failures[idx]!
    if (rule.once) failures.splice(idx, 1)
    return refuseOp(op, rule.refusal as never, { subject: op })
  }
  const pushChange = (documentId: string, revision: number, kind = 'updated'): string => {
    cursorSeq += 1
    const cursor = String(cursorSeq)
    changes.push({ kind, documentId, revision, cursor })
    while (changes.length > limitValue('MAX_CHANGE_BUFFER_EVENTS')) changes.shift()
    return cursor
  }

  if (seed.projects !== undefined) {
    if (!Array.isArray(seed.projects)) return fail(operation, 'InvalidArgument', ctx, { field: '/projects', detail: 'projects must be an array' })
    for (const raw of seed.projects as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/projects', detail: 'project entry malformed' })
      const p = raw as any
      if (typeof p.projectId !== 'string' || typeof p.name !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/projects', detail: 'project entry requires projectId/name' })
      const handle: ProjectHandle = {
        projectId: p.projectId,
        wikiId: typeof p.wikiId === 'string' ? p.wikiId : `wiki-${p.projectId}`,
        manifestDocumentId: typeof p.manifestDocumentId === 'string' ? p.manifestDocumentId : `doc-manifest-${p.projectId}`,
        revision: typeof p.revision === 'number' ? p.revision : 0,
        name: p.name
      }
      projects.set(handle.projectId, handle)
    }
  }
  if (seed.documents !== undefined) {
    if (!Array.isArray(seed.documents)) return fail(operation, 'InvalidArgument', ctx, { field: '/documents', detail: 'documents must be an array' })
    for (const raw of seed.documents as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/documents', detail: 'document entry malformed' })
      const d = raw as any
      if (typeof d.documentId !== 'string' || d.documentId.length === 0) return fail(operation, 'InvalidArgument', ctx, { field: '/documents', detail: 'documentId required' })
      if (docs.has(d.documentId)) return fail(operation, 'InvalidArgument', ctx, { field: '/documents', detail: 'duplicate documentId' })
      const path = typeof d.path === 'string' ? d.path : (typeof d.graph?.file?.path === 'string' ? d.graph.file.path : `${d.documentId}.ts`)
      const pathCheck = validateCanonicalPath(path, ctx, '/documents/path')
      if (!pathCheck.ok) return pathCheck as Outcome<never>
      const graph = d.graph !== undefined ? copy(d.graph) : minimalGraph(path, typeof d.language === 'string' ? d.language : 'typescript')
      const gCheck = basicGraphCheck(graph, ctx)
      if (!gCheck.ok) return gCheck as Outcome<never>
      const revision = typeof d.revision === 'number' && Number.isInteger(d.revision) && d.revision >= 0 ? d.revision : 1
      docs.set(d.documentId, {
        documentId: d.documentId,
        revision,
        title: typeof d.title === 'string' ? d.title : path,
        tags: Array.isArray(d.tags) ? d.tags.filter((t: unknown): t is string => typeof t === 'string') : ['emerald:doc:source-file'],
        graph,
        graphHash: graphHashOf(graph),
        contentHash: typeof d.contentHash === 'string' ? d.contentHash : sha256Hex(''),
        language: graph.file?.language ?? 'typescript',
        path: graph.file?.path ?? path
      })
    }
  }
  if (seed.facts !== undefined) {
    if (!Array.isArray(seed.facts)) return fail(operation, 'InvalidArgument', ctx, { field: '/facts', detail: 'facts must be an array' })
    for (const raw of seed.facts as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/facts', detail: 'fact entry malformed' })
      const f = raw as any
      if (typeof f.factKey !== 'string' || typeof f.value !== 'string' || typeof f.documentId !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/facts', detail: 'fact entry requires documentId/factKey/value' })
      facts.push({
        documentId: f.documentId,
        ...(typeof f.wikiId === 'string' ? { wikiId: f.wikiId } : {}),
        ...(typeof f.nodeId === 'string' ? { nodeId: f.nodeId } : {}),
        factKey: f.factKey,
        value: f.value,
        revision: typeof f.revision === 'number' ? f.revision : 1,
        citations: Array.isArray(f.citations) ? f.citations : [],
        authorship: ['Agent', 'Operator', 'User'].includes(f.authorship) ? f.authorship : 'Agent',
        ...(typeof f.updatedAt === 'string' ? { updatedAt: f.updatedAt } : {})
      })
    }
  }
  if (seed.derived !== undefined) {
    if (!Array.isArray(seed.derived)) return fail(operation, 'InvalidArgument', ctx, { field: '/derived', detail: 'derived must be an array' })
    for (const raw of seed.derived as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/derived', detail: 'derived entry malformed' })
      const d = raw as any
      if (typeof d.documentId !== 'string' || typeof d.payload !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/derived', detail: 'derived entry requires documentId/payload' })
      derivedSeq += 1
      derived.push({
        documentId: d.documentId,
        revision: typeof d.revision === 'number' ? d.revision : 1,
        title: typeof d.title === 'string' ? d.title : d.documentId,
        tags: Array.isArray(d.tags) ? d.tags : [],
        payload: d.payload,
        createdAt: typeof d.createdAt === 'string' ? d.createdAt : FIXED_CLOCK_AT
      })
    }
  }
  if (seed.failures !== undefined) {
    if (!Array.isArray(seed.failures)) return fail(operation, 'InvalidArgument', ctx, { field: '/failures', detail: 'failures must be an array' })
    for (const raw of seed.failures as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/failures', detail: 'failure entry malformed' })
      const f = raw as any
      if (typeof f.operation !== 'string' || f.operation.length === 0 || (typeof f.status !== 'number' && typeof f.status !== 'string' && typeof f.refusal !== 'string')) {
        return fail(operation, 'InvalidArgument', ctx, { field: '/failures', detail: 'failure requires operation and refusal/status' })
      }
      const mapped = typeof f.status === 'number'
        ? STATUS_TO_REFUSAL[String(f.status)]
        : typeof f.status === 'string' && STATUS_TO_REFUSAL[f.status]
          ? STATUS_TO_REFUSAL[f.status]
          : typeof f.refusal === 'string' ? f.refusal : undefined
      if (!mapped) return fail(operation, 'SchemaMismatch', ctx, { field: '/failures', detail: 'unknown failure status/refusal' })
      const checked = canonicalRefusalName(mapped, operation, ctx, '/failures/refusal')
      if (!checked.ok) return checked as Outcome<never>
      failures.push({ operation: f.operation, refusal: checked.value, once: f.once === true })
    }
  }
  if (seed.queryAnswers !== undefined) {
    if (!seed.queryAnswers || typeof seed.queryAnswers !== 'object' || Array.isArray(seed.queryAnswers)) {
      return fail(operation, 'InvalidArgument', ctx, { field: '/queryAnswers', detail: 'queryAnswers must be an object' })
    }
    queryAnswers = copy(seed.queryAnswers) as StoreQueryResult
  }
  void seed.auxiliary

  const store: FakeCodeStore = {
    snapshot() {
      const documents: Record<string, { revision: number; graphHash: string }> = {}
      for (const [id, doc] of docs) documents[id] = { revision: doc.revision, graphHash: doc.graphHash }
      return { documents, cursor: String(cursorSeq) }
    },
    revisionOf(documentId: string) {
      return docs.get(documentId)?.revision ?? null
    },
    records() {
      return [...records]
    },
    injectFailure(op: string, statusOrRefusal: string | number, once = true) {
      if (typeof op !== 'string' || op.length === 0 || op.length > 64) return
      const mapped = typeof statusOrRefusal === 'number'
        ? STATUS_TO_REFUSAL[String(statusOrRefusal)]
        : STATUS_TO_REFUSAL[statusOrRefusal] ?? statusOrRefusal
      if (typeof mapped !== 'string' || !isRefusalName(mapped)) return
      failures.push({ operation: op, refusal: mapped, once })
    },
    callCounts() { return { ...counts } },

    async openProject(input: OpenProjectInput) {
      const failure = maybeFail('openProject')
      if (failure) return failure
      const c = closedObject(operation, input, ['projectId', 'name', 'correlationId'], ['name', 'correlationId'], ctx)
      if (!c.ok) return c
      if (typeof input.name !== 'string' || input.name.length === 0 || input.name.length > limitValue('MAX_PROJECT_NAME_CHARS')) return refuseOp('openProject', 'InvalidArgument', { field: 'name' })
      const projectId = typeof input.projectId === 'string' ? input.projectId : `prj-${String(projects.size + 1).padStart(4, '0')}`
      if (projects.has(projectId)) return refuseOp('openProject', 'ConflictError', { subject: projectId })
      const handle: ProjectHandle = { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: `doc-manifest-${projectId}`, revision: 0, name: input.name }
      projects.set(projectId, handle)
      return ok(handle)
    },
    async getProject(input) {
      const failure = maybeFail('getProject')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.projectId !== 'string') return refuseOp('getProject', 'InvalidArgument', { field: 'projectId' })
      const p = projects.get(input.projectId)
      return p ? ok(copy(p)) : refuseOp('getProject', 'ProjectNotFound', { subject: input.projectId })
    },
    async listProjects(input) {
      const failure = maybeFail('listProjects')
      if (failure) return failure
      void input
      const out: ProjectSummary[] = [...projects.values()].map((p) => ({ ...p }))
      return ok(out)
    },
    async listFiles(input: ListFilesInput) {
      const failure = maybeFail('listFiles')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string') return refuseOp('listFiles', 'InvalidArgument', { field: 'wikiId' })
      const project = [...projects.values()].find((p) => p.wikiId === input.wikiId)
      if (!project) return refuseOp('listFiles', 'ProjectNotFound', { subject: input.wikiId })
      const files: FileSummary[] = [...docs.values()].map((d) => ({
        path: d.path,
        documentId: d.documentId,
        language: d.language,
        contentHash: d.contentHash,
        revision: d.revision
      })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
      return ok(files)
    },
    async getFileDocument(input) {
      const failure = maybeFail('getFileDocument')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.documentId !== 'string') return refuseOp('getFileDocument', 'InvalidArgument', { field: 'documentId' })
      const doc = docs.get(input.documentId)
      if (!doc) return refuseOp('getFileDocument', 'DocumentNotFound', { subject: input.documentId })
      const view: FileDocumentView = {
        documentId: doc.documentId,
        revision: doc.revision,
        title: doc.title,
        tags: [...doc.tags],
        graph: copy(doc.graph),
        contentHash: doc.contentHash
      }
      return ok(view)
    },
    async getFileDocuments(input) {
      const failure = maybeFail('getFileDocuments')
      if (failure) return failure
      if (!input || !Array.isArray(input.documentIds)) return refuseOp('getFileDocuments', 'InvalidArgument', { field: 'documentIds' })
      const out: FileDocumentView[] = []
      for (const id of input.documentIds) {
        const doc = docs.get(id)
        if (!doc) return refuseOp('getFileDocuments', 'DocumentNotFound', { subject: id })
        out.push({ documentId: doc.documentId, revision: doc.revision, title: doc.title, tags: [...doc.tags], graph: copy(doc.graph), contentHash: doc.contentHash })
      }
      return ok(out)
    },
    async readDocumentNode(input) {
      const failure = maybeFail('readDocumentNode')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.documentId !== 'string') return refuseOp('readDocumentNode', 'InvalidArgument', { field: 'documentId' })
      const doc = docs.get(input.documentId)
      if (!doc) return refuseOp('readDocumentNode', 'DocumentNotFound', { subject: input.documentId })
      const wanted = typeof input.nodeId === 'string' ? input.nodeId : 'f:root'
      let value: string | null = null
      if (wanted === 'f:root') value = doc.path
      else {
        const line = (doc.graph.lines ?? []).find((l: any) => l.id === wanted)
        if (line) value = line.text
        else {
          const decl = (doc.graph.declarations ?? []).find((d: any) => d.id === wanted)
          const inv = (doc.graph.invocations ?? []).find((i: any) => i.id === wanted)
          if (decl) value = decl.name
          else if (inv) value = inv.name
          else return refuseOp('readDocumentNode', 'InvalidArgument', { subject: input.documentId, field: 'nodeId' })
        }
      }
      const view: DocumentNodeView = {
        documentId: doc.documentId,
        revision: doc.revision,
        title: doc.title,
        tags: [...doc.tags],
        nodeId: wanted,
        kind: 'Content',
        value,
        factKey: null,
        target: null
      }
      return ok(view)
    },
    async createSourceDocument(input: CreateSourceDocumentInput) {
      const failure = maybeFail('createSourceDocument')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string' || typeof input.projectId !== 'string') return refuseOp('createSourceDocument', 'InvalidArgument', { field: 'body' })
      const pathCheck = validateCanonicalPath(input.path, ctx, 'path')
      if (!pathCheck.ok) return pathCheck as Outcome<never>
      const project = projects.get(input.projectId)
      if (!project || project.wikiId !== input.wikiId) return refuseOp('createSourceDocument', 'ProjectNotFound', { subject: input.projectId })
      const existing = [...docs.values()].find((d) => d.path === pathCheck.value)
      if (existing) return ok({ documentId: existing.documentId, revision: existing.revision, status: existing.revision === 0 ? 'reconciled' as const : 'reconciled' as const })
      derivedSeq += 1
      const documentId = `doc-src-${derivedSeq}`
      const graph = minimalGraph(pathCheck.value)
      docs.set(documentId, {
        documentId, revision: 0, title: pathCheck.value, tags: ['emerald:doc:source-file'], graph,
        graphHash: graphHashOf(graph), contentHash: sha256Hex(''), language: 'typescript', path: pathCheck.value
      })
      pushChange(documentId, 0, 'created')
      return ok({ documentId, revision: 0, status: 'created' as const })
    },
    async deleteSourceDocument(input) {
      const failure = maybeFail('deleteSourceDocument')
      if (failure) return failure
      if (!input || typeof input.documentId !== 'string') return refuseOp('deleteSourceDocument', 'InvalidArgument', { field: 'documentId' })
      if (!docs.delete(input.documentId)) return refuseOp('deleteSourceDocument', 'DocumentNotFound', { subject: input.documentId })
      return ok(true as const)
    },
    async commitFile(input: CommitFileInput) {
      const failure = maybeFail('commitFile')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.documentId !== 'string' || typeof input.baseRevision !== 'number' || !Number.isInteger(input.baseRevision)) return refuseOp('commitFile', 'InvalidArgument', { field: 'body' })
      const doc = docs.get(input.documentId)
      if (!doc) return refuseOp('commitFile', 'DocumentNotFound', { subject: input.documentId })
      if (doc.revision !== input.baseRevision) return refuseOp('commitFile', 'ConflictError', { subject: input.documentId })
      const graphCheck = basicGraphCheck(input.graph, ctx)
      if (!graphCheck.ok) return refuseOp('commitFile', 'SchemaMismatch', { subject: input.documentId })
      const newHash = graphHashOf(graphCheck.value)
      if (input.expectedGraphHash !== undefined && input.expectedGraphHash !== doc.graphHash) return refuseOp('commitFile', 'ConflictError', { subject: input.documentId })
      doc.revision += 1
      doc.graph = copy(graphCheck.value)
      doc.graphHash = newHash
      doc.title = typeof input.title === 'string' ? input.title : doc.title
      doc.tags = Array.isArray(input.tags) ? input.tags.filter((t): t is string => typeof t === 'string') : doc.tags
      doc.path = doc.graph.file?.path ?? doc.path
      doc.language = doc.graph.file?.language ?? doc.language
      doc.contentHash = doc.graph.file?.contentHash ?? sha256Hex('')
      const cursor = pushChange(doc.documentId, doc.revision, 'committed')
      void cursor
      const receipt: CommitReceipt = { documentId: doc.documentId, revision: doc.revision, graphHash: doc.graphHash }
      return ok(receipt)
    },
    async commitBatch(input: CommitBatchInput) {
      const failure = maybeFail('commitBatch')
      if (failure) return failure
      if (!input || !Array.isArray(input.operations) || input.operations.length === 0) return refuseOp('commitBatch', 'InvalidArgument', { field: 'operations' })
      if (input.operations.length > limitValue('MAX_CASCADE_FILES')) return refuseOp('commitBatch', 'OversizeInput', { field: 'operations' })
      const planned: Array<{ op: BatchOperation; doc: StoredDoc; graph: any; hash: string }> = []
      const seen = new Set<string>()
      for (const op of input.operations) {
        if (!op || typeof op !== 'object' || typeof op.documentId !== 'string' || typeof op.baseRevision !== 'number') return refuseOp('commitBatch', 'InvalidArgument', { field: 'operations' })
        if (seen.has(op.documentId)) return refuseOp('commitBatch', 'InvalidArgument', { field: 'operations', detail: 'duplicate batch document' })
        seen.add(op.documentId)
        const doc = docs.get(op.documentId)
        if (!doc) return refuseOp('commitBatch', 'DocumentNotFound', { subject: op.documentId })
        if (doc.revision !== op.baseRevision) return refuseOp('commitBatch', 'ConflictError', { subject: op.documentId })
        const graphCheck = basicGraphCheck(op.graph, ctx)
        if (!graphCheck.ok) return refuseOp('commitBatch', 'SchemaMismatch', { subject: op.documentId })
        planned.push({ op, doc, graph: copy(graphCheck.value), hash: graphHashOf(graphCheck.value) })
      }
      const results: Array<{ documentId: string; revision: number; graphHash: string }> = []
      if (input.dryRun !== true) {
        for (const item of planned) {
          item.doc.revision += 1
          item.doc.graph = copy(item.graph)
          item.doc.graphHash = item.hash
          item.doc.title = typeof item.op.title === 'string' ? item.op.title : item.doc.title
          item.doc.tags = Array.isArray(item.op.tags) ? item.op.tags.filter((t): t is string => typeof t === 'string') : item.doc.tags
          item.doc.path = item.graph.file?.path ?? item.doc.path
          item.doc.contentHash = item.graph.file?.contentHash ?? item.doc.contentHash
          pushChange(item.doc.documentId, item.doc.revision, 'committed')
        }
      }
      for (const item of planned) {
        results.push({ documentId: item.doc.documentId, revision: item.doc.revision, graphHash: item.hash })
      }
      const receipt: BatchReceipt = {
        results,
        commitTokens: results.map((_, i) => String(i + 1)),
        cursor: String(cursorSeq),
        valid: true
      }
      return ok(receipt)
    },
    async approveNewSourceDocument(input: ApproveNewSourceDocumentInput) {
      const failure = maybeFail('approveNewSourceDocument')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.projectId !== 'string' || typeof input.path !== 'string') return refuseOp('approveNewSourceDocument', 'InvalidArgument', { field: 'body' })
      const pathCheck = validateCanonicalPath(input.path, ctx, 'path')
      if (!pathCheck.ok) return pathCheck as Outcome<never>
      const project = projects.get(input.projectId)
      if (!project) return refuseOp('approveNewSourceDocument', 'ProjectNotFound', { subject: input.projectId })
      const graphCheck = basicGraphCheck(input.graph, ctx)
      if (!graphCheck.ok) return refuseOp('approveNewSourceDocument', 'SchemaMismatch', { subject: input.path })
      derivedSeq += 1
      const documentId = `doc-new-${derivedSeq}`
      const graph = copy(graphCheck.value)
      docs.set(documentId, {
        documentId, revision: 1, title: input.title, tags: [...input.tags], graph,
        graphHash: graphHashOf(graph), contentHash: graph.file.contentHash, language: graph.file.language, path: pathCheck.value
      })
      pushChange(documentId, 1, 'created')
      return ok({ documentId, revision: 1, graphHash: graphHashOf(graph), manifestDocumentId: project.manifestDocumentId, manifestRevision: project.revision + 1, status: 'created' as const })
    },
    async approveStagedBatch(input: ApproveStagedBatchInput) {
      const failure = maybeFail('approveStagedBatch')
      if (failure) return failure
      if (!input || !Array.isArray(input.operations) || input.operations.length === 0) return refuseOp('approveStagedBatch', 'InvalidArgument', { field: 'operations' })
      const receipt = await store.commitBatch({ operations: input.operations.map((op) => ({ ...op })), correlationId: input.correlationId ?? ctx.correlationId })
      if (!receipt.ok) return receipt
      return ok(receipt.value)
    },
    async approveStagedDeletion(input: any) {
      return refuse('OperationUnsupported', { correlationId: input?.correlationId ?? 'unknown' }, { subject: 'approveStagedDeletion', field: '/operation' })
    },
    async approvePendingFact(input: ApprovePendingFactInput) {
      const failure = maybeFail('approvePendingFact')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string' || typeof input.documentId !== 'string' || typeof input.factKey !== 'string' || typeof input.value !== 'string' || !Array.isArray(input.citations)) {
        return refuseOp('approvePendingFact', 'InvalidArgument', { field: 'body' })
      }
      if (facts.some((f) => f.factKey === input.factKey && (f.wikiId === undefined || f.wikiId === input.wikiId))) {
        return refuseOp('approvePendingFact', 'ConflictError', { subject: input.factKey })
      }
      const fact: FactView = {
        documentId: input.documentId,
        wikiId: input.wikiId,
        nodeId: `fact-node-${facts.length + 1}`,
        factKey: input.factKey,
        value: input.value,
        revision: 1,
        citations: input.citations.map((c) => ({ ...c })),
        authorship: 'Operator',
        updatedAt: FIXED_CLOCK_AT
      }
      facts.push(fact)
      return ok(copy(fact))
    },
    async subscribeChanges(input: SubscribeInput) {
      const failure = maybeFail('subscribeChanges')
      if (failure) return failure
      if (!input || typeof input !== 'object') return refuseOp('subscribeChanges', 'InvalidArgument', { field: 'body' })
      const limit = input.limit === undefined ? limitValue('MAX_CHANGE_BATCH_EVENTS') : input.limit
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limitValue('MAX_CHANGE_BATCH_EVENTS')) return refuseOp('subscribeChanges', 'ValueOutOfRange', { field: 'limit' })
      if (input.cursor === undefined) {
        return ok({ cursor: String(cursorSeq), events: [] })
      }
      if (typeof input.cursor !== 'string' || !/^[0-9]{1,12}$/.test(input.cursor)) return refuseOp('subscribeChanges', 'InvalidArgument', { field: 'cursor' })
      const since = Number(input.cursor)
      if (since > cursorSeq) {
        return ok({ cursor: String(cursorSeq), events: [], resyncRequired: true })
      }
      const oldest = changes.length > 0 ? Number(changes[0]!.cursor) - 1 : cursorSeq
      if (since < oldest) {
        return ok({ cursor: String(cursorSeq), events: [], resyncRequired: true })
      }
      const events = changes.filter((c) => Number(c.cursor) > since).slice(0, limit).map((c) => ({ kind: c.kind, documentId: c.documentId, revision: c.revision }))
      const nextCursor = events.length > 0 ? String(since + events.length) : String(cursorSeq)
      return ok({ cursor: nextCursor, events })
    },
    async query(input: StoreQueryInput) {
      const failure = maybeFail('query')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.query !== 'string' || (input.mode !== 'keyword' && input.mode !== 'vector' && input.mode !== 'hybrid') || typeof input.topK !== 'number' || !Number.isInteger(input.topK) || input.topK < 1 || input.topK > limitValue('MAX_SEARCH_TOP_K')) {
        return refuseOp('query', 'InvalidArgument', { field: 'body' })
      }
      return ok(copy(queryAnswers))
    },
    async readFacts(input: ReadFactsInput) {
      const failure = maybeFail('readFacts')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string') return refuseOp('readFacts', 'InvalidArgument', { field: 'wikiId' })
      let list = facts.filter((f) => f.wikiId === undefined || f.wikiId === input.wikiId)
      if (typeof input.factKey === 'string') list = list.filter((f) => f.factKey === input.factKey)
      if (typeof input.prefix === 'string') list = list.filter((f) => f.factKey.startsWith(input.prefix!))
      const limit = input.limit === undefined ? limitValue('MAX_SEARCH_TOP_K') : input.limit
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limitValue('MAX_SEARCH_TOP_K')) return refuseOp('readFacts', 'ValueOutOfRange', { field: 'limit' })
      const offset = input.offset === undefined ? 0 : input.offset
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) return refuseOp('readFacts', 'ValueOutOfRange', { field: 'offset' })
      return ok(copy(list.slice(offset, offset + limit)))
    },
    async createFact(input: CreateFactInput) {
      const failure = maybeFail('createFact')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string' || typeof input.documentId !== 'string' || typeof input.factKey !== 'string' || typeof input.value !== 'string' || !Array.isArray(input.citations) || input.citations.length === 0) {
        return refuseOp('createFact', 'InvalidArgument', { field: 'body' })
      }
      if (!['Agent', 'Operator', 'User'].includes(input.authorship)) return refuseOp('createFact', 'InvalidArgument', { field: 'authorship' })
      if (facts.some((f) => f.factKey === input.factKey && (f.wikiId === undefined || f.wikiId === input.wikiId))) {
        return refuseOp('createFact', 'ConflictError', { subject: input.factKey })
      }
      const fact: FactView = {
        documentId: input.documentId,
        wikiId: input.wikiId,
        nodeId: `fact-node-${facts.length + 1}`,
        factKey: input.factKey,
        value: input.value,
        revision: 1,
        citations: input.citations.map((c) => ({ ...c })),
        authorship: input.authorship,
        updatedAt: FIXED_CLOCK_AT
      }
      facts.push(fact)
      return ok(copy(fact))
    },
    async writeDerivedDocument(input: WriteDerivedDocumentInput) {
      const failure = maybeFail('writeDerivedDocument')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string' || input.documentType !== 'test-run' || typeof input.title !== 'string' || typeof input.payload !== 'string' || !Array.isArray(input.tags)) {
        return refuseOp('writeDerivedDocument', 'InvalidArgument', { field: 'body' })
      }
      if (Buffer.byteLength(input.payload, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuseOp('writeDerivedDocument', 'OversizeInput', { field: 'payload' })
      derivedSeq += 1
      const documentId = `doc-derived-${derivedSeq}`
      const tags = ['emerald', 'emerald:doc:test-run', ...input.tags.filter((t): t is string => typeof t === 'string')]
      const record: StoredDerived = { documentId, revision: 1, title: input.title, tags, payload: input.payload, createdAt: FIXED_CLOCK_AT }
      derived.unshift(record)
      return ok({ documentId, revision: 1, status: 'created' as const, payloadSha256: sha256Hex(input.payload), title: input.title, tags })
    },
    async readDerivedDocuments(input: ReadDerivedDocumentsInput) {
      const failure = maybeFail('readDerivedDocuments')
      if (failure) return failure
      if (!input || typeof input !== 'object' || typeof input.wikiId !== 'string' || input.documentType !== 'test-run') return refuseOp('readDerivedDocuments', 'InvalidArgument', { field: 'body' })
      const limit = input.limit ?? limitValue('MAX_SEARCH_TOP_K')
      const offset = input.offset ?? 0
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > limitValue('MAX_SEARCH_TOP_K')) return refuseOp('readDerivedDocuments', 'ValueOutOfRange', { field: 'limit' })
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) return refuseOp('readDerivedDocuments', 'ValueOutOfRange', { field: 'offset' })
      let list = derived
      if (Array.isArray(input.tags) && input.tags.length > 0) list = list.filter((d) => input.tags!.every((t) => d.tags.includes(t)))
      const items: DerivedDocumentView[] = list.slice(offset, offset + limit).map((d) => ({ documentId: d.documentId, revision: d.revision, title: d.title, tags: [...d.tags], payload: d.payload }))
      return ok({ items, hasMore: offset + items.length < list.length })
    }
  }
  return ok(store)
}

export interface FakeProviders {
  readonly embedding: {
    embed(input: { readonly texts: readonly string[]; readonly correlationId: string }): Promise<Outcome<{ readonly vectors: readonly (readonly number[])[]; readonly dimension: number; readonly providerId: string }>>
  }
  readonly attribution: {
    proposeAttributions(input: any): Promise<Outcome<any>>
    search(input: any): Promise<Outcome<any>>
  }
  readonly testRunner: {
    runTests(input: any): Promise<Outcome<any>>
    collectLineTrace(input: any): Promise<Outcome<any>>
  }
  callCounts(): Record<string, number>
}

export function makeFakeProviders(seedInput: unknown, context: HarnessContext): Outcome<FakeProviders> {
  const operation = 'fake-provider'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const closed = closedObject(operation, seedInput ?? {}, ['embedding', 'attribution', 'testRunner'], [], ctx)
  if (!closed.ok) return closed
  const seed = closed.value as any
  const counts: Record<string, number> = {}
  const count = (key: string): void => { counts[key] = (counts[key] ?? 0) + 1 }
  const embSeed = seed.embedding && typeof seed.embedding === 'object' ? seed.embedding : {}
  const attrSeed = seed.attribution && typeof seed.attribution === 'object' ? seed.attribution : {}
  const runnerSeed = seed.testRunner && typeof seed.testRunner === 'object' ? seed.testRunner : {}
  const dimension = typeof embSeed.dimension === 'number' && Number.isInteger(embSeed.dimension) && embSeed.dimension > 0 ? embSeed.dimension : 2
  const vector = (dim: number) => Array.from({ length: dim }, (_, i) => (i + 1) / dim)
  const providers: FakeProviders = {
    embedding: {
      async embed(input) {
        count('embedding.embed')
        if (!input || !Array.isArray(input.texts) || input.texts.length === 0 || input.texts.some((t) => typeof t !== 'string' || t.length === 0)) {
          return refuse('InvalidArgument', ctx, { field: 'texts' })
        }
        if (input.texts.some((t) => t.length > limitValue('MAX_EMBEDDING_INPUT_CHARS'))) return refuse('OversizeInput', ctx, { field: 'texts' })
        const mode = embSeed.mode ?? 'ok'
        if (mode === 'unavailable') return refuse('ProviderUnavailable', ctx, { subject: 'embedding' })
        if (mode === 'bad-dimension' || mode === 'nan' || mode === 'zero-norm' || mode === 'malformed') return refuse('ProviderError', ctx, { subject: 'embedding' })
        if (mode !== 'ok') return refuse('InvalidArgument', ctx, { field: 'seed.embedding.mode' })
        return ok({ vectors: input.texts.map(() => vector(dimension)), dimension, providerId: typeof embSeed.providerId === 'string' ? embSeed.providerId : 'fake-embedding' })
      }
    },
    attribution: {
      async proposeAttributions(input) {
        count('attribution.proposeAttributions')
        if (!input || typeof input.evidenceText !== 'string' || !Array.isArray(input.candidates)) return refuse('InvalidArgument', ctx, { field: 'input' })
        for (const c of input.candidates) {
          if (!c || typeof c !== 'object' || Array.isArray(c)) return refuse('AttributionInvalid', ctx, { field: 'candidates' })
          for (const key of Object.keys(c)) {
            if (key === 'authority' || key === 'roles' || key === 'tool') return refuse('UnknownField', ctx, { field: `candidates/${key}` })
            if (key !== 'citation' && key !== 'text') return refuse('AttributionInvalid', ctx, { field: `candidates/${key}` })
          }
          if (!c.citation || typeof c.citation.documentId !== 'string' || typeof c.citation.nodeId !== 'string') return refuse('AttributionInvalid', ctx, { field: 'candidates/citation' })
        }
        const mode = attrSeed.mode ?? 'ok'
        if (mode === 'unavailable') return refuse('ProviderUnavailable', ctx, { subject: 'attribution' })
        if (mode === 'missing-citation') return refuse('AttributionInvalid', ctx, { field: 'candidates' })
        if (mode === 'out-of-range') return refuse('AttributionInvalid', ctx, { field: 'score' })
        if (mode === 'authority-field') return refuse('AttributionInvalid', ctx, { field: 'authority' })
        if (mode === 'malformed') return refuse('ProviderError', ctx, { subject: 'attribution' })
        if (mode !== 'ok') return refuse('InvalidArgument', ctx, { field: 'seed.attribution.mode' })
        const score = typeof attrSeed.score === 'number' ? attrSeed.score : 0.7
        if (!Number.isFinite(score) || score < 0 || score > 1) return refuse('ProviderError', ctx, { subject: 'attribution', field: 'score' })
        const rationale = typeof attrSeed.rationale === 'string' && attrSeed.rationale.trim().length > 0 ? attrSeed.rationale : 'deterministic fake provider'
        const candidate = input.candidates[0]
        const citation = candidate?.citation ?? { documentId: 'doc-1', nodeId: 'l:1' }
        const evidence = input.evidence ?? citation
        return ok([{
          citation: { ...citation },
          score,
          rationale,
          citations: [{ ...citation }, { ...evidence }]
        }])
      },
      async search(input) {
        count('attribution.search')
        if (!input || typeof input.query !== 'string' || !Array.isArray(input.candidates)) return refuse('InvalidArgument', ctx, { field: 'input' })
        if ((attrSeed.mode ?? 'ok') === 'unavailable') return refuse('ProviderUnavailable', ctx, { subject: 'attribution' })
        if ((attrSeed.mode ?? 'ok') === 'malformed') return refuse('ProviderError', ctx, { subject: 'attribution' })
        return ok(input.candidates.slice(0, typeof input.topK === 'number' ? input.topK : input.candidates.length).map((c: any, i: number) => ({
          citation: { ...c.citation },
          score: Math.max(0, 1 - i * 0.1),
          rationale: 'deterministic fake provider',
          citations: [{ ...c.citation }]
        })))
      }
    },
    testRunner: {
      async runTests(input) {
        count('testRunner.runTests')
        if (!input || typeof input !== 'object' || Array.isArray(input)) return refuse('InvalidArgument', ctx, { field: 'input' })
        const raw = input as Record<string, unknown>
        if (raw.rewriteSource === true) return refuse('UnsupportedEdit', ctx, { field: 'rewriteSource', detail: 'source rewrite forbidden' })
        if (raw.transformSource === true) return refuse('OperationUnsupported', ctx, { field: 'transformSource', detail: 'source transform forbidden' })
        for (const key of Object.keys(raw)) {
          if (!['projectId', 'profileId', 'snapshotRef', 'correlationId'].includes(key)) return refuse('UnknownField', ctx, { field: key })
        }
        if (typeof raw.projectId !== 'string' || typeof raw.profileId !== 'string' || typeof raw.snapshotRef !== 'string') return refuse('InvalidArgument', ctx, { field: 'input' })
        const mode = runnerSeed.mode ?? 'ok'
        if (mode === 'unavailable') return refuse('ProviderUnavailable', ctx, { subject: 'test-runner' })
        if (mode === 'timeout' || mode === 'crash' || mode === 'malformed') return refuse('ProviderError', ctx, { subject: 'test-runner' })
        if (mode !== 'ok' && mode !== 'tamper') return refuse('InvalidArgument', ctx, { field: 'seed.testRunner.mode' })
        return ok({
          runToken: typeof runnerSeed.runToken === 'string' ? runnerSeed.runToken : 'run-token-harness',
          exitCode: 0,
          tests: Array.isArray(runnerSeed.tests) ? runnerSeed.tests : [{ testId: 'test-1', outcome: 'passed', durationUs: 1000 }],
          stdoutSha256: typeof runnerSeed.stdoutSha256 === 'string' ? runnerSeed.stdoutSha256 : undefined
        })
      },
      async collectLineTrace(input) {
        count('testRunner.collectLineTrace')
        if (!input || typeof input !== 'object' || typeof input.runToken !== 'string') return refuse('InvalidArgument', ctx, { field: 'runToken' })
        const mode = runnerSeed.mode ?? 'ok'
        if (mode === 'unavailable') return refuse('ProviderUnavailable', ctx, { subject: 'test-runner' })
        if (mode === 'tamper') return refuse('CoverageDataInvalid', ctx, { subject: input.runToken })
        if (mode === 'timeout' || mode === 'crash' || mode === 'malformed') return refuse('ProviderError', ctx, { subject: 'test-runner' })
        return ok({
          runToken: input.runToken,
          lines: Array.isArray(runnerSeed.lines) ? runnerSeed.lines : [{ testId: 'test-1', line: 1, count: 1, totalMs: 1, avgMs: 1 }]
        })
      }
    },
    callCounts() { return { ...counts } }
  }
  return ok(providers)
}

export interface FakeToolCatalog extends ToolCatalogPort {
  operatorTier(): AiTier
  decisions(): ReadonlyArray<{ principal: string; tool: string; aiTier: AiTier; reviewGated: boolean; decision: 'allow' | string }>
  principalHandle(label: string): InvocationHandle
}

const RESERVED_ARG_KEYS = new Set([
  'origin', 'changeOrigin', 'actingAgent', 'review', 'reviewRequired', 'authority', 'roles', 'role', 'caller',
  'principal', 'groups', 'grantedGroups', 'actor', 'authorship', 'token', 'cookie', 'session', 'sessionId',
  'capability', 'secret', 'aiTier', 'minAiTier', 'tier', 'correlationId', 'requestId', 'action', 'transport', 'kind'
])

function principalFromSeed(raw: any, defaultTier: AiTier = 'full'): Outcome<Principal> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refuse('InvalidArgument', { correlationId: 'fake-catalog' }, { field: 'principal' })
  const kind = raw.kind ?? 'human'
  const transport = raw.transport ?? 'window'
  const roles = Array.isArray(raw.roles) ? raw.roles : ['user']
  const defaultGroups = ['read', 'dispatch', 'graph', 'code', 'module', 'data', 'emerald-edit', 'emerald-refactor', 'emerald-intelligence', 'emerald-tests']
  if (kind === 'human' && transport === 'window' && Array.isArray(roles) && roles.includes('admin')) defaultGroups.push('emerald-review')
  const tier = raw.aiTier !== undefined ? raw.aiTier : defaultTier
  if (typeof tier !== 'string' || !(AI_TIER_ORDER_CANONICAL as readonly string[]).includes(tier)) return refuse('ValueOutOfRange', { correlationId: 'fake-catalog' }, { field: 'principal.aiTier' })
  const base: any = {
    actorId: typeof raw.actorId === 'string' ? raw.actorId : 'principal-user',
    transport,
    roles,
    kind,
    authorship: raw.authorship,
    grantedGroups: Array.isArray(raw.grantedGroups) ? raw.grantedGroups : defaultGroups,
    aiTier: tier,
    reviewRequired: raw.reviewRequired === true,
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {})
  }
  if (!base.authorship) {
    const mapped = mapAuthorship({ kind: base.kind, roles: base.roles, transport: base.transport })
    if (!mapped.ok) return refuse('NotAuthorized', { correlationId: 'fake-catalog' }, { field: 'principal', detail: 'invalid principal mapping' })
    base.authorship = mapped.value
  }
  return ok(base as Principal)
}

export function makeFakeToolCatalog(seedInput: unknown, context: HarnessContext): Outcome<FakeToolCatalog> {
  const operation = 'fake-provider'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  const closed = closedObject(operation, seedInput ?? {}, ['operatorTier', 'principals', 'reviewGatedOverrides', 'missingReviewGated', 'actingAgents'], [], ctx)
  if (!closed.ok) return closed
  const seed = closed.value as any
  const tier = typeof seed.operatorTier === 'string' && (AI_TIER_ORDER_CANONICAL as readonly string[]).includes(seed.operatorTier) ? seed.operatorTier as AiTier : 'full'
  if (seed.operatorTier !== undefined && !(AI_TIER_ORDER_CANONICAL as readonly string[]).includes(seed.operatorTier)) {
    return fail(operation, 'ValueOutOfRange', ctx, { field: '/operatorTier', detail: 'unknown AI tier' })
  }
  const handles = new Map<string, InvocationHandle>()
  const principals = new Map<unknown, Principal>()
  if (seed.principals !== undefined) {
    if (!seed.principals || typeof seed.principals !== 'object' || Array.isArray(seed.principals)) return fail(operation, 'InvalidArgument', ctx, { field: '/principals', detail: 'principals map required' })
    for (const [label, raw] of Object.entries(seed.principals as Record<string, unknown>)) {
      const p = principalFromSeed(raw, tier)
      if (!p.ok) return fail(operation, 'InvalidArgument', ctx, { field: `/principals/${label}`, detail: 'invalid principal seed' })
      const handle = { opaque: Symbol(label) } as unknown as InvocationHandle
      handles.set(label, handle)
      principals.set(handle, p.value)
    }
  }
  const overrides = seed.reviewGatedOverrides && typeof seed.reviewGatedOverrides === 'object' ? seed.reviewGatedOverrides as Record<string, unknown> : {}
  const missing = Array.isArray(seed.missingReviewGated) ? new Set<string>(seed.missingReviewGated.filter((x: unknown): x is string => typeof x === 'string')) : new Set<string>()
  const decisions: Array<{ principal: string; tool: string; aiTier: AiTier; reviewGated: boolean; decision: 'allow' | string }> = []
  const declared: CatalogEntry[] = []

  const catalog: FakeToolCatalog = {
    operatorTier() { return tier },
    decisions() { return [...decisions] },
    principalHandle(label: string) {
      let h = handles.get(label)
      if (!h) {
        h = { opaque: Symbol(label) } as unknown as InvocationHandle
        handles.set(label, h)
        const p = principalFromSeed({ actorId: `principal-${label}`, roles: [], kind: 'agent', transport: 'http' }, tier)
        if (p.ok) principals.set(h, p.value)
      }
      return h
    },
    declare(input: ModuleToolDeclaration) {
      if (!input || typeof input !== 'object') return refuse('InvalidArgument', ctx, { field: '/' })
      const entries: CatalogEntry[] = []
      for (const raw of Array.isArray((input as any).tools) ? (input as any).tools as any[] : []) {
        const tool = raw?.tool
        const row = typeof tool === 'string' ? TOOL_BY_NAME.get(tool) : undefined
        if (!row) return refuse('SchemaMismatch', ctx, { subject: typeof tool === 'string' ? tool : 'tool', field: 'tools' })
        const reviewGated = overrides[tool] !== undefined ? overrides[tool] !== row.reviewGated : false
        if (overrides[tool] !== undefined && overrides[tool] !== row.reviewGated) {
          return refuse('SchemaMismatch', ctx, { subject: tool, field: 'reviewGated', detail: 'reviewGated conflicts with canonical metadata' })
        }
        if (missing.has(tool)) return refuse('SchemaMismatch', ctx, { subject: tool, field: 'reviewGated', detail: 'missing reviewGated metadata' })
        void reviewGated
        const isReview = (REVIEW_POLICY.reviewActions.tools as readonly string[]).includes(tool)
        entries.push({
          tool,
          internalName: typeof raw.internalName === 'string' ? raw.internalName : `module:harness.${tool}`,
          module: (input as any).module ?? 'emerald-editor',
          group: (isReview ? REVIEW_POLICY.reviewActions.group : row.group) as any,
          mutates: row.mutates,
          uiAction: row.uiAction,
          minAiTier: (isReview ? null : row.minAiTier) as any,
          reviewGated: isReview ? false : row.reviewGated,
          explicitHumanStaging: ((REVIEW_POLICY as any).explicitHumanStaging?.tools as readonly string[] | undefined)?.includes(tool as string) === true,
          mcpExposed: !isReview,
          allowedTransports: isReview ? [...(REVIEW_POLICY.reviewActions.allowedTransports as readonly string[])] : ['stdio', 'http', 'window'],
          allowedRoles: isReview ? [...(REVIEW_POLICY.reviewActions.allowedRoles as readonly string[])] : ['guest', 'user', 'admin'],
          selfApprovalDenied: isReview,
          argSchema: {},
          handler: async () => ok({})
        } as CatalogEntry)
      }
      declared.push(...entries)
      return ok({ module: (input as any).module ?? 'emerald-editor', entries, mcpEntries: entries } as unknown as DeclaredModule)
    },
    validate(input: ToolInvocation) {
      const toolName = input && typeof (input as any).tool === 'string' ? (input as any).tool : 'invalid-tool'
      const deny = (name: Parameters<typeof refuse>[0], spec: { subject?: string; field?: string; detail?: string } = {}): Outcome<never> => {
        const out = refuse(name, ctx, { subject: spec.subject ?? toolName, field: spec.field, detail: spec.detail })
        const principal = principals.get((input as any)?.invocation as unknown)
        decisions.push({ principal: principal?.actorId ?? 'unknown', tool: toolName, aiTier: principal?.aiTier ?? tier, reviewGated: (REVIEW_POLICY.reviewActions.tools as readonly string[]).includes(toolName) ? false : TOOL_BY_NAME.get(toolName)?.reviewGated === true, decision: name })
        return out as Outcome<never>
      }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return deny('InvalidArgument', { field: '/', detail: 'expected invocation object' })
      if (typeof input.tool !== 'string' || !TOOL_BY_NAME.has(input.tool)) return deny('ToolNotFound', { subject: toolName, field: 'tool', detail: 'unknown canonical tool' })
      const row = TOOL_BY_NAME.get(input.tool)!
      const override = overrides[input.tool]
      if (override !== undefined && override !== row.reviewGated) return deny('SchemaMismatch', { subject: input.tool, field: 'reviewGated', detail: 'reviewGated conflict' })
      if (missing.has(input.tool)) return deny('SchemaMismatch', { subject: input.tool, field: 'reviewGated', detail: 'missing reviewGated metadata' })
      let principal = principals.get(input.invocation as unknown)
      if (!principal && input.invocation && typeof input.invocation === 'object' && (input.invocation as any).label) {
        principal = principals.get(handles.get(String((input.invocation as any).label)) as unknown)
      }
      if (!principal) return deny('NotAuthorized', { field: 'invocation', detail: 'unknown invocation handle' })
      if (input.origin !== 'llm' && input.origin !== 'mcp' && input.origin !== 'human') return deny('ValueOutOfRange', { field: 'origin' })
      const isReviewTool = (REVIEW_POLICY.reviewActions.tools as readonly string[]).includes(input.tool)
      if (isReviewTool) {
        if (principal.kind !== 'human' || principal.transport !== 'window' || !Array.isArray(principal.roles) || !principal.roles.includes('admin') || input.origin !== 'human') {
          return deny('NotAuthorized', { subject: input.tool, field: 'roles', detail: 'review action requires human window admin session' })
        }
        if (typeof principal.sessionId !== 'string' || principal.sessionId.length === 0) return deny('SessionRequired', { subject: input.tool, field: 'sessionId', detail: 'live window session required' })
        const actingAgents = isPlainObject(seed.actingAgents) ? seed.actingAgents as Record<string, unknown> : {}
        const inputArgs: unknown = (input as any).args
        const reviewId = isPlainObject(inputArgs) && typeof inputArgs.reviewId === 'string' ? inputArgs.reviewId : undefined
        if (reviewId !== undefined && typeof actingAgents[reviewId] === 'string' && actingAgents[reviewId] === principal.actorId) {
          return deny('NotAuthorized', { subject: input.tool, field: 'actingAgent', detail: 'self-approval denied' })
        }
      }
      const effectiveGroup = isReviewTool ? REVIEW_POLICY.reviewActions.group : row.group
      if (!Array.isArray(principal.grantedGroups) || !principal.grantedGroups.includes(effectiveGroup as never)) return deny('ToolGroupDisabled', { subject: input.tool, field: 'group' })
      if (principal.roles.includes('guest') && row.mutates) return deny('NotAuthorized', { subject: input.tool, field: 'roles', detail: 'guest role cannot invoke mutating tool' })
      const minTier = isReviewTool ? null : row.minAiTier
      if (minTier !== null) {
        if (typeof principal.aiTier !== 'string' || !(AI_TIER_ORDER_CANONICAL as readonly string[]).includes(principal.aiTier)) return deny('SchemaMismatch', { subject: input.tool, field: 'aiTier', detail: 'invalid operator tier metadata' })
        const need = AI_TIER_ORDER_CANONICAL.indexOf(minTier)
        const have = AI_TIER_ORDER_CANONICAL.indexOf(principal.aiTier)
        if (have < need) return deny('AiTierDenied', { subject: input.tool, field: 'minAiTier' })
      }
      const args = (input as any).args
      if (!args || typeof args !== 'object' || Array.isArray(args)) return deny('InvalidArgument', { field: 'args' })
      for (const key of Object.keys(args)) {
        if (RESERVED_ARG_KEYS.has(key)) return deny('UnknownField', { subject: input.tool, field: `/${key}`, detail: 'reserved authority/context key not allowed in business args' })
      }
      let bytes: number
      try {
        bytes = Buffer.byteLength(canonicalJsonString(args), 'utf8')
      } catch {
        return deny('InvalidArgument', { field: 'args', detail: 'args must be canonical JSON' })
      }
      if (bytes > limitValue('MAX_TOOL_ARG_BYTES')) return deny('OversizeInput', { field: 'args', detail: 'args exceed MAX_TOOL_ARG_BYTES' })
      const stageRequired = principal.reviewRequired === true && row.reviewGated === true && (input.origin === 'llm' || input.origin === 'mcp')
      const gate: ToolGate = {
        tool: input.tool,
        entry: declared.find((e) => e.tool === input.tool) ?? ({ tool: input.tool, reviewGated: row.reviewGated } as any),
        principal: principal as never,
        actor: principal.actorId,
        authorship: principal.authorship as Authorship,
        roles: principal.roles as never,
        kind: principal.kind,
        transport: principal.transport as never,
        ...(principal.sessionId !== undefined ? { sessionId: principal.sessionId } : {}),
        invocation: input.invocation as InvocationHandle,
        origin: input.origin as never,
        review: {
          policyEnabled: principal.reviewRequired === true,
          reviewGated: isReviewTool ? false : row.reviewGated,
          stageRequired: isReviewTool ? false : stageRequired,
          actingAgent: { principalId: principal.actorId, transport: principal.transport, tool: input.tool, correlationId: input.correlationId ?? ctx.correlationId },
          explicitHumanStaging: ((REVIEW_POLICY as any).explicitHumanStaging?.tools as readonly string[] | undefined)?.includes(input.tool) === true,
          allowSameHumanApproval: (REVIEW_POLICY as any).explicitHumanStaging?.allowSameHumanApproval === true,
          appliesToActions: ['approve', 'approve-all'] as const
        },
        correlationId: input.correlationId ?? ctx.correlationId,
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
        normalizedArgs: args
      }
      decisions.push({ principal: principal.actorId, tool: input.tool, aiTier: principal.aiTier ?? tier, reviewGated: isReviewTool ? false : row.reviewGated, decision: 'allow' })
      return ok(gate)
    },
    async invoke(input: ToolInvocation) {
      const gate = catalog.validate(input)
      if (!gate.ok) return gate
      const row = TOOL_BY_NAME.get(gate.value.tool)!
      const outcome: ToolOutcome = {
        tool: gate.value.tool,
        data: { args: gate.value.normalizedArgs },
        mutates: row.mutates,
        correlationId: gate.value.correlationId,
        ...(gate.value.requestId !== undefined ? { requestId: gate.value.requestId } : {}),
        at: FIXED_CLOCK_AT
      }
      return ok(outcome)
    }
  }
  return ok(catalog)
}

void TOOL_CATALOG
void GATED_TOOLS
void createHash
void hasLoneSurrogate
