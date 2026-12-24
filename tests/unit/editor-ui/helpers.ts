import { createHash } from 'node:crypto'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import type { CodeStorePort, ProjectFsPort } from '../../../src/shared/emerald/ports.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import type {
  ApproveNewSourceDocumentInput,
  ApprovePendingFactInput,
  ApproveStagedBatchInput,
  BatchReceipt,
  CommitBatchInput,
  CommitFileInput,
  CommitReceipt,
  CreateFactInput,
  CreateSourceDocumentInput,
  FactCitation,
  FactView,
  FileDocumentView,
  FileSummary,
  GetFileInput,
  NewSourceDocumentReceipt,
  OpenProjectInput,
  ProjectHandle,
  ProjectSummary
} from '../../../src/shared/emerald/ports.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type IdKind, type IdPort, type InvocationHandle, type Outcome } from '../../../src/shared/emerald/result.js'
import type { LogRecord, LogSink } from '../../../src/shared/emerald/log.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import type { Principal, ToolContext, ToolGate } from '../../../src/mcp/types.js'
import { EmeraldEditorModule, type EditorToolContext, type ImportProfile, type ImportProfileCatalog } from '../../../src/modules/emerald-editor/main.js'
import type { EventBus } from '../../../src/modules/emerald-editor/events.js'

export const FIXED_NOW = '2026-01-01T00:00:00.000Z'

function languageForPath(path: string): string {
  if (path.endsWith('.ts') || path.endsWith('.tsx')) return 'typescript'
  if (path.endsWith('.js') || path.endsWith('.jsx') || path.endsWith('.mjs')) return 'javascript'
  return 'plaintext'
}
export const CORR = 'corr-editor-0001'
export const REQ = 'req-editor-0001'

export function makeClock(start = FIXED_NOW) {
  let current = Date.parse(start)
  return {
    now: () => new Date(current).toISOString(),
    advance(ms: number) { current += ms },
    set(iso: string) { current = Date.parse(iso) }
  }
}

export function makeIds(start = 1) {
  let seq = start
  let hex = start
  return {
    mint(kind: IdKind): string {
      seq += 1
      if (kind === 'review') {
        hex += 1
        return `rev-${hex.toString(16).padStart(32, '0')}`
      }
      if (kind === 'correlation') return `corr-editor-${String(seq).padStart(4, '0')}`
      if (kind === 'request') return `req-editor-${String(seq).padStart(4, '0')}`
      if (kind === 'project') return `prj-${String(seq).padStart(4, '0')}`
      if (kind === 'preview') return `prv-${String(seq).padStart(4, '0')}`
      return `doc-${String(seq).padStart(4, '0')}`
    }
  }
}

export class FakeEvents implements EventBus {
  handlers = new Map<string, Array<(payload: unknown) => unknown>>()
  emitted: Array<{ name: string; data: unknown; opts?: unknown }> = []
  emit(name: string, data: unknown, opts?: { quiet?: boolean }): void {
    this.emitted.push({ name, data, ...(opts ? { opts } : {}) })
    for (const h of this.handlers.get(name) ?? []) {
      try { h(data) } catch { /* ignore */ }
    }
  }
  on(name: string, handler: (payload: unknown) => unknown): () => void {
    const list = this.handlers.get(name) ?? []
    list.push(handler)
    this.handlers.set(name, list)
    return () => {
      const cur = this.handlers.get(name) ?? []
      this.handlers.set(name, cur.filter((h) => h !== handler))
    }
  }
  events(name: string): unknown[] {
    return this.emitted.filter((e) => e.name === name).map((e) => e.data)
  }
}

interface StoredDoc {
  documentId: string
  revision: number
  title: string
  tags: string[]
  graph: SourceFileGraph
  graphHash: string
  contentHash: string
}

interface StoredProject {
  handle: ProjectHandle
  files: Map<string, FileSummary>
}

export class FakeCodeStore implements CodeStorePort {
  docs = new Map<string, StoredDoc>()
  projects = new Map<string, StoredProject>()
  facts: FactView[] = []
  calls: Array<{ op: string; input: unknown }> = []
  docSeq = 0
  flags = {
    failGetUnauthenticated: false,
    failGetDocument: false,
    failCommitConflict: false,
    failManifestOnce: false,
    failManifestAlways: false,
    failApproveStaged: false as false | string,
    failApproveNew: false as false | string,
    failApproveDeletion: false as false | string,
    failApproveFact: false as false | string,
    failCreate: false as false | string,
    failReadFacts: false,
    commitReturnNoReread: false,
    ownsManifest: true,
    failCommitAfterCreateOnce: false
  }
  private corr(input?: { correlationId?: string }): CorrelationContext {
    return { correlationId: input?.correlationId ?? CORR }
  }
  private assertDescriptiveTags(tags: unknown): void {
    if (!Array.isArray(tags)) throw new Error('tags must be array')
    const reserved = ['emerald', 'emerald:doc:', 'emerald:project:', 'emerald:path:', 'emerald:nonce:']
    for (const tag of tags) {
      if (typeof tag !== 'string' || tag.length === 0 || tag.length > 128) throw new Error('bad tag')
      if (reserved.some((p) => tag === p || tag.startsWith(p))) throw new Error(`reserved tag ${tag}`)
    }
  }

  private updateManifestEntry(documentId: string, path: string, language: string, hash: string, revision: number): void {
    if (!this.flags.ownsManifest) return
    for (const project of this.projects.values()) {
      const entry = project.files.get(path)
      if (entry && entry.documentId === documentId) {
        project.files.set(path, { ...entry, contentHash: hash, revision })
        return
      }
      const byDoc = [...project.files.entries()].find(([, f]) => f.documentId === documentId)
      if (byDoc) {
        project.files.set(byDoc[0], { ...byDoc[1], contentHash: hash, revision })
        return
      }
    }
  }

  private graphHash(graph: SourceFileGraph): string {
    const v = validateGraph({ graph, correlationId: CORR })
    if (v.ok) return v.value.graphHash
    return createHash('sha256').update(canonicalJsonString(graph), 'utf8').digest('hex')
  }

  async openProject(input: OpenProjectInput): Promise<Outcome<ProjectHandle>> {
    this.calls.push({ op: 'openProject', input })
    const existing = [...this.projects.values()].find((p) => p.handle.name === input.name)
    if (existing) return ok(existing.handle)
    const projectId = input.projectId ?? `prj-${String(this.projects.size + 1).padStart(4, '0')}`
    if (this.projects.has(projectId)) return refuse('ConflictError', this.corr(input), { subject: projectId })
    const manifestDocumentId = input.projectId ? `doc-manifest-${projectId}` : `doc-manifest-${this.projects.size + 1}`
    const handle: ProjectHandle = {
      projectId,
      wikiId: `wiki-${projectId}`,
      manifestDocumentId,
      revision: 0,
      name: input.name
    }
    this.projects.set(projectId, { handle, files: new Map() })
    return ok(handle)
  }

  async getProject(input: { projectId: string; correlationId: string }): Promise<Outcome<ProjectHandle>> {
    this.calls.push({ op: 'getProject', input })
    const p = this.projects.get(input.projectId)
    if (!p) return refuse('ProjectNotFound', this.corr(input), { subject: input.projectId })
    return ok(p.handle)
  }

  async listProjects(input: { correlationId: string }): Promise<Outcome<readonly ProjectSummary[]>> {
    this.calls.push({ op: 'listProjects', input })
    return ok([...this.projects.values()].map((p) => ({ ...p.handle })))
  }

  async listFiles(input: { wikiId: string; correlationId: string }): Promise<Outcome<readonly FileSummary[]>> {
    this.calls.push({ op: 'listFiles', input })
    const project = [...this.projects.values()].find((p) => p.handle.wikiId === input.wikiId)
    if (!project) return refuse('ProjectNotFound', this.corr(input), { subject: input.wikiId })
    return ok([...project.files.values()].map((f) => ({ ...f })))
  }

  async getFileDocument(input: GetFileInput): Promise<Outcome<FileDocumentView>> {
    this.calls.push({ op: 'getFileDocument', input })
    if (this.flags.failGetUnauthenticated) return refuse('Unauthenticated', this.corr(input), { subject: input.documentId, detail: 'host capability invalid' })
    if (this.flags.failGetDocument) return refuse('EngineUnavailable', this.corr(input), { subject: input.documentId })
    const doc = this.docs.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', this.corr(input), { subject: input.documentId })
    return ok({
      documentId: doc.documentId,
      revision: doc.revision,
      title: doc.title,
      tags: [...doc.tags],
      graph: doc.graph,
      contentHash: doc.contentHash
    })
  }

  async getFileDocuments(input: { documentIds: readonly string[]; correlationId: string }): Promise<Outcome<readonly FileDocumentView[]>> {
    const out: FileDocumentView[] = []
    for (const id of input.documentIds) {
      const res = await this.getFileDocument({ documentId: id, correlationId: input.correlationId })
      if (!res.ok) return res
      out.push(res.value)
    }
    return ok(out)
  }

  async readDocumentNode(input: { documentId: string; nodeId?: string; correlationId: string }): Promise<Outcome<never>> {
    this.calls.push({ op: 'readDocumentNode', input })
    return refuse('DocumentNotFound', this.corr(input), { subject: input.documentId })
  }

  async createSourceDocument(input: CreateSourceDocumentInput): Promise<Outcome<{ documentId: string; revision: number; status: 'created' | 'reconciled' }>> {
    this.calls.push({ op: 'createSourceDocument', input })
    if (this.flags.failCreate) return refuse(this.flags.failCreate as never, this.corr(input), { subject: input.path })
    const project = this.projects.get(input.projectId)
    if (!project || project.handle.wikiId !== input.wikiId) return refuse('ProjectNotFound', this.corr(input), { subject: input.projectId })
    if (this.flags.ownsManifest) {
      const existing = project.files.get(input.path)
      if (existing) {
        const existingDoc = this.docs.get(existing.documentId)
        if (existingDoc && existingDoc.revision === 0) {
          return ok({ documentId: existingDoc.documentId, revision: existingDoc.revision, status: 'reconciled' })
        }
      }
    }
    this.docSeq += 1
    const documentId = `doc-${this.docSeq}`
    this.docs.set(documentId, {
      documentId,
      revision: 0,
      title: input.path,
      tags: ['emerald:doc:source-file'],
      graph: { schema: 'emerald-code-graph/1', documentType: 'source-file', file: { path: input.path, language: 'typescript', contentHash: '0'.repeat(64), finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'x' }, root: { id: 'f:root', value: { kind: 'file', schema: 'emerald-code-graph/1', path: input.path, language: 'typescript', finalNewline: false, lineCount: 0, contentHash: '0'.repeat(64), blockCount: 0, nextLocalId: 1, originalEol: 'lf', adapterVersion: 'x' } }, blocks: [], lines: [], declarations: [], invocations: [], relations: [] } as never,
      graphHash: '',
      contentHash: '0'.repeat(64)
    })
    if (this.flags.ownsManifest) {
      project.files.set(input.path, {
        path: input.path,
        documentId,
        language: languageForPath(input.path),
        contentHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
        revision: 0
      })
    }
    return ok({ documentId, revision: 0, status: 'created' })
  }

  async commitFile(input: CommitFileInput): Promise<Outcome<CommitReceipt>> {
    this.calls.push({ op: 'commitFile', input })
    try { this.assertDescriptiveTags(input.tags) } catch { return refuse('InvalidArgument', this.corr(input), { subject: input.documentId, field: 'tags' }) }
    if (this.flags.failCommitConflict) return refuse('ConflictError', this.corr(input), { subject: input.documentId })
    const doc = this.docs.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', this.corr(input), { subject: input.documentId })
    if (this.flags.failCommitAfterCreateOnce && doc.revision === 0) {
      this.flags.failCommitAfterCreateOnce = false
      return refuse('EngineUnavailable', this.corr(input), { subject: input.documentId, detail: 'commit unavailable after create' })
    }
    if (doc.revision !== input.baseRevision) return refuse('ConflictError', this.corr(input), { subject: input.documentId })
    const expectedCurrentHash = doc.graphHash || this.graphHash(doc.graph)
    if (input.expectedGraphHash !== undefined && input.expectedGraphHash !== expectedCurrentHash && doc.revision > 0) {
      return refuse('ConflictError', this.corr(input), { subject: input.documentId, detail: 'expected graph hash mismatch' })
    }
    const hash = this.graphHash(input.graph)
    doc.revision += 1
    doc.graph = input.graph
    doc.graphHash = hash
    doc.title = input.title
    doc.tags = [...input.tags]
    doc.contentHash = input.graph.file.contentHash
    this.updateManifestEntry(doc.documentId, input.graph.file.path, input.graph.file.language, hash, doc.revision)
    return ok({ documentId: doc.documentId, revision: doc.revision, graphHash: hash })
  }

  async commitBatch(input: CommitBatchInput): Promise<Outcome<BatchReceipt>> {
    this.calls.push({ op: 'commitBatch', input })
    if (this.flags.failManifestAlways) return refuse('ConflictError', this.corr(input), { subject: 'manifest' })
    if (this.flags.failManifestOnce) {
      this.flags.failManifestOnce = false
      return refuse('ConflictError', this.corr(input), { subject: 'manifest' })
    }
    const results: { documentId: string; revision: number; graphHash: string }[] = []
    const tokens: string[] = []
    for (let i = 0; i < input.operations.length; i += 1) {
      const op = input.operations[i]!
      if (op.documentId === this.findManifestByGraph(op.graph)?.handle.manifestDocumentId) {
        const project = this.findManifestByGraph(op.graph)!
        if (project.handle.revision !== op.baseRevision) return refuse('ConflictError', this.corr(input), { subject: op.documentId })
        const graph = op.graph
        if (graph.root.value.kind !== 'project') return refuse('GraphInvalid', this.corr(input), { subject: op.documentId })
        project.handle = { ...project.handle, revision: project.handle.revision + 1 }
        project.files = new Map(graph.root.value.files.map((f) => [f.path, {
          path: f.path,
          documentId: f.documentId,
          language: f.language,
          contentHash: f.contentHash,
          revision: f.revision
        }]))
        const hash = this.graphHash(graph)
        this.docs.set(op.documentId, {
          documentId: op.documentId,
          revision: project.handle.revision,
          title: op.title,
          tags: [...op.tags],
          graph,
          graphHash: hash,
          contentHash: graph.file.contentHash
        })
        results.push({ documentId: op.documentId, revision: project.handle.revision, graphHash: hash })
        tokens.push(String(i + 1))
        continue
      }
      return refuse('DocumentNotFound', this.corr(input), { subject: op.documentId })
    }
    return ok({ results, commitTokens: tokens, cursor: String(results.length), valid: true })
  }

  private findManifestByGraph(graph: SourceFileGraph): StoredProject | undefined {
    if (graph.documentType !== 'project-manifest' || graph.root.value.kind !== 'project') return undefined
    return this.projects.get(graph.root.value.projectId)
  }

  private findProjectForManifestDoc(docId: string): StoredProject | undefined {
    return [...this.projects.values()].find((p) => p.handle.manifestDocumentId === docId)
  }

  async approveNewSourceDocument(input: ApproveNewSourceDocumentInput): Promise<Outcome<NewSourceDocumentReceipt>> {
    this.calls.push({ op: 'approveNewSourceDocument', input })
    try { this.assertDescriptiveTags(input.tags) } catch { return refuse('InvalidArgument', this.corr(input), { subject: input.reviewId, field: 'tags' }) }
    if (this.flags.failApproveNew) return refuse(this.flags.failApproveNew as never, this.corr(input), { subject: input.reviewId })
    const project = this.projects.get(input.projectId)
    if (!project) return refuse('ProjectNotFound', this.corr(input), { subject: input.projectId })
    if (project.files.has(input.path)) return refuse('ConflictError', this.corr(input), { subject: input.reviewId, detail: 'path exists' })
    this.docSeq += 1
    const documentId = `doc-approved-${this.docSeq}`
    const hash = this.graphHash(input.graph)
    this.docs.set(documentId, {
      documentId,
      revision: 1,
      title: input.title,
      tags: [...input.tags],
      graph: input.graph,
      graphHash: hash,
      contentHash: input.graph.file.contentHash
    })
    project.files.set(input.path, {
      path: input.path,
      documentId,
      language: input.language,
      contentHash: hash,
      revision: 1
    })
    project.handle = { ...project.handle, revision: project.handle.revision + 1 }
    return ok({
      documentId,
      revision: 1,
      graphHash: hash,
      manifestDocumentId: project.handle.manifestDocumentId,
      manifestRevision: project.handle.revision,
      status: 'created'
    })
  }

  async approveStagedBatch(input: ApproveStagedBatchInput): Promise<Outcome<BatchReceipt>> {
    this.calls.push({ op: 'approveStagedBatch', input })
    for (const op of input.operations) {
      const opAny = op as any
      if (Array.isArray(opAny.tags)) { try { this.assertDescriptiveTags(opAny.tags) } catch { return refuse('InvalidArgument', this.corr(input), { subject: input.reviewId, field: 'tags' }) } }
    }
    if (this.flags.failApproveStaged) return refuse(this.flags.failApproveStaged as never, this.corr(input), { subject: input.reviewId })
    const prepared: Array<{ doc: StoredDoc; inputOp: ApproveStagedBatchInput['operations'][number]; hash: string }> = []
    for (const op of input.operations) {
      const doc = this.docs.get(op.documentId)
      if (!doc) return refuse('DocumentNotFound', this.corr(input), { subject: op.documentId })
      if (doc.revision !== op.baseRevision) return refuse('ConflictError', this.corr(input), { subject: op.documentId })
      const expected = doc.graphHash || this.graphHash(doc.graph)
      if (op.expectedGraphHash !== expected) return refuse('ConflictError', this.corr(input), { subject: op.documentId })
      prepared.push({ doc, inputOp: op, hash: this.graphHash(op.graph) })
    }
    const results = []
    const tokens: string[] = []
    for (let i = 0; i < prepared.length; i += 1) {
      const { doc, inputOp, hash } = prepared[i]!
      doc.revision += 1
      doc.graph = inputOp.graph
      doc.graphHash = hash
      const opAny = inputOp as any
      doc.title = opAny.title ?? doc.title
      doc.tags = opAny.tags ? [...opAny.tags] : doc.tags
      doc.contentHash = inputOp.graph.file.contentHash
      this.updateManifestEntry(doc.documentId, inputOp.graph.file.path, inputOp.graph.file.language, hash, doc.revision)
      results.push({ documentId: doc.documentId, revision: doc.revision, graphHash: hash })
      tokens.push(String(i + 1))
    }
    return ok({ results, commitTokens: tokens, cursor: String(results.length), valid: true })
  }

  async approveStagedDeletion(input: any): Promise<Outcome<any>> {
    this.calls.push({ op: 'approveStagedDeletion', input })
    if (this.flags.failApproveDeletion) return refuse(this.flags.failApproveDeletion as never, this.corr(input), { subject: input?.reviewId })
    let project: StoredProject | undefined
    for (const p of this.projects.values()) if (p.handle.projectId === input.projectId) { project = p; break }
    if (!project) return refuse('ProjectNotFound', this.corr(input), { subject: input.projectId })
    if (project.handle.revision !== input.manifestBaseRevision) return refuse('ConflictError', this.corr(input), { subject: input.reviewId })
    const entry = project.files.get(input.path)
    const doc = this.docs.get(input.documentId)
    if (!entry || entry.documentId !== input.documentId || !doc) return refuse('ConflictError', this.corr(input), { subject: input.documentId })
    if (doc.revision !== input.expectedRevision || (doc.graphHash || this.graphHash(doc.graph)) !== input.expectedGraphHash) return refuse('ConflictError', this.corr(input), { subject: input.documentId })
    this.docs.delete(input.documentId)
    project.files.delete(input.path)
    project.handle = { ...project.handle, revision: project.handle.revision + 1 }
    return ok({ documentId: input.documentId, projectId: input.projectId, path: input.path, manifestDocumentId: project.handle.manifestDocumentId, manifestRevision: project.handle.revision, status: 'deleted', deleted: true })
  }

  async approvePendingFact(input: ApprovePendingFactInput): Promise<Outcome<FactView>> {
    this.calls.push({ op: 'approvePendingFact', input })
    if (this.flags.failApproveFact) return refuse(this.flags.failApproveFact as never, this.corr(input), { subject: input.reviewId })
    if (this.facts.some((f) => f.documentId === input.documentId && f.factKey === input.factKey)) {
      return refuse('ConflictError', this.corr(input), { subject: input.reviewId })
    }
    const view: FactView = {
      documentId: input.documentId,
      wikiId: input.wikiId,
      factKey: input.factKey,
      value: input.value,
      revision: 1,
      citations: input.citations,
      authorship: 'Agent'
    }
    this.facts.push(view)
    return ok(view)
  }

  async readFacts(input: { wikiId: string; factKey?: string; correlationId: string }): Promise<Outcome<readonly FactView[]>> {
    this.calls.push({ op: 'readFacts', input })
    if (this.flags.failReadFacts) return refuse('EngineUnavailable', this.corr(input))
    return ok(this.facts.filter((f) => f.wikiId === input.wikiId && (input.factKey === undefined || f.factKey === input.factKey)))
  }

  async createFact(input: CreateFactInput): Promise<Outcome<FactView>> {
    this.calls.push({ op: 'createFact', input })
    return refuse('NotAuthorized', this.corr(input))
  }

  async subscribeChanges(): Promise<Outcome<never>> { return refuse('InvalidState', { correlationId: CORR }) }
  async query(): Promise<Outcome<never>> { return refuse('InvalidState', { correlationId: CORR }) }
  async writeDerivedDocument(): Promise<Outcome<never>> { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readDerivedDocuments(): Promise<Outcome<never>> { return refuse('NotAuthorized', { correlationId: CORR }) }
  async deleteDocument(input: { documentId: string }): Promise<Outcome<true>> {
    this.calls.push({ op: 'deleteDocument', input })
    this.docs.delete(input.documentId)
    for (const project of this.projects.values()) {
      for (const [path, entry] of project.files.entries()) {
        if (entry.documentId === input.documentId) project.files.delete(path)
      }
    }
    return ok(true)
  }

  seedProject(projectId: string, name: string): StoredProject {
    const handle: ProjectHandle = {
      projectId,
      wikiId: `wiki-${projectId}`,
      manifestDocumentId: `doc-manifest-${projectId}`,
      revision: 0,
      name
    }
    const project = { handle, files: new Map<string, FileSummary>() }
    this.projects.set(projectId, project)
    return project
  }

  seedDoc(docId: string, title: string, graph: SourceFileGraph, tags: string[] = ['emerald:doc:source-file']): StoredDoc {
    const doc: StoredDoc = {
      documentId: docId,
      revision: 1,
      title,
      tags,
      graph,
      graphHash: this.graphHash(graph),
      contentHash: graph.file.contentHash
    }
    this.docs.set(docId, doc)
    return doc
  }
}

export class FakeProjectFs implements ProjectFsPort {
  roots = new Map<string, Map<string, { text: string; language?: string }>>()
  calls: Array<{ op: string; input: unknown }> = []
  addFile(rootRef: string, path: string, text: string, language = 'typescript'): void {
    const root = this.roots.get(rootRef) ?? new Map()
    root.set(path, { text, language })
    this.roots.set(rootRef, root)
  }
  async scanImportRoot(): Promise<Outcome<never[]>> {
    this.calls.push({ op: 'scanImportRoot', input: {} })
    return ok([])
  }
  async readImportFile(input: { rootRef: string; path: string; correlationId: string; maxBytes?: number }): Promise<Outcome<{ path: string; language: string; bytes: Uint8Array; text: string }>> {
    this.calls.push({ op: 'readImportFile', input })
    if (input.path.includes('..') || input.path.startsWith('/')) {
      return refuse('PathOutsideProject', { correlationId: input.correlationId }, { field: 'path' })
    }
    const root = this.roots.get(input.rootRef)
    if (!root) return refuse('NotAuthorized', { correlationId: input.correlationId }, { field: 'rootRef' })
    const file = root.get(input.path)
    if (!file) return refuse('FileNotFound', { correlationId: input.correlationId }, { subject: input.path })
    const bytes = Buffer.from(file.text, 'utf8')
    if (input.maxBytes !== undefined && bytes.byteLength > input.maxBytes) {
      return refuse('FileTooLarge', { correlationId: input.correlationId }, { subject: input.path })
    }
    return ok({
      path: input.path,
      language: file.language ?? 'typescript',
      bytes: new Uint8Array(bytes),
      text: file.text
    })
  }
}

export function makeProfiles(overrides: Record<string, ImportProfile | 'unavailable' | 'not-approved'> = {}): ImportProfileCatalog & { profiles: Record<string, ImportProfile> } {
  const profiles: Record<string, ImportProfile> = {
    'profile-1': { id: 'profile-1', rootRef: 'root-1', approved: true, allowedExtensions: ['.ts', '.js'] }
  }
  const catalog: ImportProfileCatalog & { profiles: Record<string, ImportProfile> } = {
    available: true,
    profiles,
    resolve(id: string) {
      for (const [key, val] of Object.entries(overrides)) {
        if (key !== id) continue
        if (val === 'unavailable') return undefined
        if (val === 'not-approved') return { id, rootRef: 'root-1', approved: false }
        return val
      }
      return profiles[id]
    }
  }
  return catalog
}

export class FakeDrafts {
  map = new Map<string, string>()
  async get(key: string): Promise<string | undefined> { return this.map.get(key) }
  async set(key: string, value: string): Promise<void> { this.map.set(key, value) }
  async delete(key: string): Promise<void> { this.map.delete(key) }
  async list(): Promise<Array<{ key: string; value: string }>> {
    return [...this.map.entries()].map(([key, value]) => ({ key, value }))
  }
}

export function makeSink(): { records: LogRecord[]; sink: LogSink } {
  const records: LogRecord[] = []
  return { records, sink: { write: (r) => records.push(r) } }
}

export interface TestEditorEnv {
  store: FakeCodeStore
  graph: ReturnType<typeof createCodeGraphPort>
  fs: FakeProjectFs
  profiles: ReturnType<typeof makeProfiles>
  events: FakeEvents
  clock: ReturnType<typeof makeClock>
  ids: ReturnType<typeof makeIds>
  sink: LogRecord[]
  log: LogSink
  drafts: FakeDrafts
  module: EmeraldEditorModule
  makeCtx(overrides?: Partial<EditorToolContext>): EditorToolContext
  parseSource(text: string, path?: string, language?: string): Promise<SourceFileGraph>
}

export function makeEnv(options: {
  reviewRequired?: boolean
  origin?: 'llm' | 'mcp' | 'human'
  limits?: Record<string, number | undefined>
  catalog?: ToolCatalog
  fencePolicyPath?: string
} = {}): TestEditorEnv {
  const clock = makeClock()
  const ids = makeIds()
  const store = new FakeCodeStore()
  const graph = createCodeGraphPort({ clock })
  const fs = new FakeProjectFs()
  const profiles = makeProfiles()
  const events = new FakeEvents()
  const { records, sink } = makeSink()
  const drafts = new FakeDrafts()
  const feedbackDeliveries: unknown[] = []
  const module = new EmeraldEditorModule({
    store,
    graph,
    fs,
    importProfiles: profiles,
    catalog: (options.catalog ?? {
      declare: (input: unknown) => ok(input),
      validate: () => refuse('NotAuthorized', { correlationId: CORR }),
      invoke: async () => refuse('NotAuthorized', { correlationId: CORR })
    }) as never,
    clock,
    ids,
    logger: sink,
    events,
    drafts,
    feedback: { deliver: (f) => { feedbackDeliveries.push(f) } },
    ...(options.limits ? { limits: options.limits } : {}),
    ...(options.fencePolicyPath !== undefined ? { fencePolicyPath: options.fencePolicyPath } : {})
  })
  ;(module as unknown as { feedbackDeliveries?: unknown[] }).feedbackDeliveries = feedbackDeliveries
  const reviewRequired = options.reviewRequired === true
  const origin = options.origin ?? 'human'
  const stageRequired = reviewRequired && (origin === 'llm' || origin === 'mcp')
  const makeCtx = (overrides: Partial<EditorToolContext> = {}): EditorToolContext => {
    const tool = overrides.tool ?? 'emerald.file.save'
    const o = overrides.origin ?? origin
    const policyEnabled = overrides.review?.policyEnabled ?? reviewRequired
    const reviewGated = overrides.review?.reviewGated ?? ['emerald.file.save', 'emerald.file.import'].includes(tool)
    const stage = overrides.review?.stageRequired ?? (policyEnabled && reviewGated && (o === 'llm' || o === 'mcp'))
    return {
      principal: 'principal-window-admin',
      actor: 'window-admin',
      authorship: 'Operator',
      roles: ['admin'],
      kind: 'human',
      transport: 'window',
      sessionId: 'session-admin',
      invocation: { opaque: Symbol('handle') } as unknown as InvocationHandle,
      origin: o,
      review: {
        policyEnabled,
        reviewGated,
        stageRequired: stage,
        actingAgent: {
          principalId: 'principal-agent-1',
          transport: 'http',
          tool,
          correlationId: overrides.correlationId ?? CORR
        }
      },
      correlationId: CORR,
      requestId: REQ,
      tool,
      at: FIXED_NOW,
      ...overrides
    } as EditorToolContext
  }
  const parseSource = async (text: string, path = 'src/a.ts', language = 'typescript'): Promise<SourceFileGraph> => {
    const parsed = await graph.parseFile({ path, language, text, correlationId: CORR }, { clock })
    if (!parsed.ok) throw new Error(`parse failed: ${parsed.refusal.name} ${parsed.refusal.detail ?? ''}`)
    const validated = graph.validateGraph({ graph: parsed.value, correlationId: CORR })
    if (!validated.ok) throw new Error(`validate failed: ${validated.refusal.name}`)
    return validated.value.graph
  }
  return { store, graph, fs, profiles, events, clock, ids, sink: records, log: sink, drafts, module, makeCtx, parseSource }
}

export function makeReviewCtx(overrides: Partial<ToolContext> = {}): EditorToolContext {
  const tool = overrides.tool ?? 'emerald.review.approve'
  return {
    principal: 'principal-window-admin',
    actor: 'window-admin',
    authorship: 'Operator',
    roles: ['admin'],
    kind: 'human',
    transport: 'window',
    sessionId: 'session-admin',
    invocation: { opaque: Symbol('review-handle') } as unknown as InvocationHandle,
    origin: 'human',
    review: {
      policyEnabled: false,
      reviewGated: false,
      stageRequired: false,
      actingAgent: { principalId: 'principal-agent-1', transport: 'http', tool, correlationId: CORR }
    },
    correlationId: CORR,
    requestId: REQ,
    tool,
    at: FIXED_NOW,
    ...overrides
  } as EditorToolContext
}

export function makeStageRequest(overrides: {
  projectId?: string
  tool?: string
  origin?: 'llm' | 'mcp' | 'human'
  actingAgent?: Record<string, unknown>
  target?: unknown[]
  candidateChange?: unknown
  createdAt?: string
  expiresAt?: string
  correlationId?: string
  requestId?: string
  extra?: Record<string, unknown>
} = {}): Record<string, unknown> {
  const tool = overrides.tool ?? 'emerald.file.save'
  const base: Record<string, unknown> = {
    projectId: overrides.projectId ?? 'prj-fixture',
    origin: overrides.origin ?? 'mcp',
    actingAgent: overrides.actingAgent ?? {
      principalId: 'principal-agent-1',
      transport: 'http',
      tool,
      correlationId: overrides.correlationId ?? CORR
    },
    target: overrides.target ?? [{
      documentId: 'doc-1',
      path: 'src/a.ts',
      baseRevision: 1,
      graphHash: 'a'.repeat(64),
      candidateGraphHash: 'b'.repeat(64),
      highlightRanges: [{ startLine: 1, endLine: 2 }],
      priorState: 'existing'
    }],
    candidateChange: overrides.candidateChange ?? { graph: { marker: 'candidate' } },
    createdAt: overrides.createdAt ?? FIXED_NOW,
    expiresAt: overrides.expiresAt ?? '2026-01-01T01:00:00.000Z',
    correlationId: overrides.correlationId ?? CORR,
    ...(overrides.requestId !== undefined ? { requestId: overrides.requestId } : {})
  }
  return { ...base, ...(overrides.extra ?? {}) }
}

export function makePrincipal(overrides: Partial<Principal> = {}): Principal {
  return {
    actorId: 'window-admin',
    transport: 'window',
    roles: ['admin'],
    kind: 'human',
    authorship: 'Operator',
    grantedGroups: ['read', 'emerald-edit', 'emerald-review'],
    aiTier: 'full',
    reviewRequired: false,
    sessionId: 'session-admin',
    ...overrides
  }
}

export function setupCatalog(handles: Map<string, InvocationHandle>, principals: Map<InvocationHandle, Principal | Outcome<Principal>>, logSink: LogSink, clock: ClockPort, ids: IdPort) {
  return new ToolCatalog({
    clock,
    ids,
    log: logSink,
    principalResolver: {
      resolve(handle) {
        const p = principals.get(handle)
        if (!p) return refuse('NotAuthorized', { correlationId: 'resolver' }, { field: 'invocation' })
        if (typeof (p as Outcome<Principal>).ok === 'boolean') return p as Outcome<Principal>
        return ok(p as Principal)
      }
    }
  })
}
