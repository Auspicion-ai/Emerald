import type { CodeStorePort, FactView, ProjectHandle, FileDocumentView, FileSummary, DocumentNodeView, StoreQueryResult, CreateFactInput, ReadFactsInput, ApprovePendingFactInput, EmbeddingPort, ToolContext } from '../../../src/shared/emerald/ports.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { ok, refuse, type InvocationHandle, type Outcome } from '../../../src/shared/emerald/result.js'
import type { ToolContext as McpToolContext } from '../../../src/mcp/types.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { EmeraldIntelligenceModule } from '../../../src/modules/emerald-intelligence/main.js'
import type { AttributionPort, AttributionCandidate } from '../../../src/modules/emerald-intelligence/attribution.js'
import { makeClock, makeIds, makeSink, FakeEvents, CORR, REQ, FIXED_NOW } from '../editor-ui/helpers.js'

export { CORR, REQ, FIXED_NOW, makeClock, makeIds, makeSink, FakeEvents }

export interface StoredSourceDoc {
  documentId: string
  revision: number
  title: string
  tags: string[]
  graph: SourceFileGraph
  contentHash: string
}

export interface StoredEvidenceDoc {
  documentId: string
  wikiId: string
  revision: number
  title: string
  tags: string[]
  nodes: Map<string, { nodeId: string; kind: 'Content' | 'Fact' | 'Reference' | 'Community'; value: string | null; factKey?: string | null; target?: [string, string] | null }>
  defaultNodeId: string
}

export class FakeIntelligenceStore implements CodeStorePort {
  projects = new Map<string, ProjectHandle>()
  docs = new Map<string, StoredSourceDoc>()
  evidence = new Map<string, StoredEvidenceDoc>()
  facts: FactView[] = []
  calls: Array<{ op: string; input: unknown }> = []
  flags = {
    corruptCreateFact: undefined as undefined | 'value' | 'citations' | 'authorship' | 'wikiId' | 'documentId',
    failUnauthenticated: false,
    failQuery: false as false | string,
    failReadFacts: false as false | string,
    failCreateFact: false as false | string,
    failApprovePendingFact: false as false | string,
    failReadDocumentNode: false as false | string,
    failGetProject: false as false | string
  }
  queryHandler: ((input: any) => Outcome<StoreQueryResult>) | undefined
  createFactCounter = 0

  async openProject(input: { projectId?: string; name: string; correlationId: string }) {
    this.calls.push({ op: 'openProject', input })
    const projectId = input.projectId ?? 'prj-0001'
    const handle: ProjectHandle = { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: `doc-manifest-${projectId}`, revision: 0, name: input.name }
    this.projects.set(projectId, handle)
    return ok(handle)
  }

  async getProject(input: { projectId: string; correlationId: string }) {
    this.calls.push({ op: 'getProject', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    if (this.flags.failGetProject) return refuse(this.flags.failGetProject as never, { correlationId: input.correlationId }, { subject: input.projectId })
    const p = this.projects.get(input.projectId)
    return p ? ok(p) : refuse('ProjectNotFound', { correlationId: input.correlationId }, { subject: input.projectId })
  }

  async listProjects() { return ok([...this.projects.values()]) }

  async listFiles(input: { wikiId: string; correlationId: string }) {
    this.calls.push({ op: 'listFiles', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    const project = [...this.projects.values()].find((p) => p.wikiId === input.wikiId)
    if (!project) return refuse('ProjectNotFound', { correlationId: input.correlationId }, { subject: input.wikiId })
    const files: FileSummary[] = [...this.docs.values()].map((d) => ({
      path: d.graph.file.path,
      documentId: d.documentId,
      language: d.graph.file.language,
      contentHash: d.graph.file.contentHash,
      revision: d.revision
    })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    return ok(files)
  }

  async getFileDocument(input: { documentId: string; correlationId: string }) {
    this.calls.push({ op: 'getFileDocument', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: input.documentId, detail: 'host capability invalid' })
    const doc = this.docs.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: input.documentId })
    return ok({ documentId: doc.documentId, revision: doc.revision, title: doc.title, tags: [...doc.tags], graph: doc.graph, contentHash: doc.contentHash } as FileDocumentView)
  }

  async getFileDocuments(input: { documentIds: readonly string[]; correlationId: string }) {
    this.calls.push({ op: 'getFileDocuments', input })
    const out: FileDocumentView[] = []
    for (const id of input.documentIds) {
      const r = await this.getFileDocument({ documentId: id, correlationId: input.correlationId })
      if (!r.ok) return r
      out.push(r.value)
    }
    return ok(out)
  }

  async readDocumentNode(input: { documentId: string; nodeId?: string; wikiId?: string; correlationId: string }) {
    this.calls.push({ op: 'readDocumentNode', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: input.documentId, detail: 'host capability invalid' })
    if (this.flags.failReadDocumentNode) return refuse(this.flags.failReadDocumentNode as never, { correlationId: input.correlationId }, { subject: input.documentId })
    const doc = this.evidence.get(input.documentId)
    if (!doc) return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: input.documentId })
    if (input.wikiId !== undefined && doc.wikiId !== input.wikiId) {
      return refuse('DocumentNotFound', { correlationId: input.correlationId }, { subject: input.documentId, field: 'wikiId', detail: 'document outside target wiki' })
    }
    const wanted = input.nodeId ?? doc.defaultNodeId
    const node = doc.nodes.get(wanted)
    if (!node) return refuse('InvalidArgument', { correlationId: input.correlationId }, { subject: input.documentId, field: 'nodeId', detail: 'node not found' })
    const view: DocumentNodeView = {
      documentId: doc.documentId,
      revision: doc.revision,
      title: doc.title,
      tags: [...doc.tags],
      nodeId: node.nodeId,
      kind: node.kind,
      value: node.value,
      factKey: node.factKey ?? null,
      target: node.target ?? null
    }
    return ok(view)
  }

  async query(input: any) {
    this.calls.push({ op: 'query', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    if (this.flags.failQuery) return refuse(this.flags.failQuery as never, { correlationId: input.correlationId }, { subject: input.mode })
    if (this.queryHandler) return this.queryHandler(input)
    return ok({ hits: [], engine: 'gnosis' })
  }

  async readFacts(input: ReadFactsInput) {
    this.calls.push({ op: 'readFacts', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    if (this.flags.failReadFacts) return refuse(this.flags.failReadFacts as never, { correlationId: input.correlationId }, { subject: input.factKey ?? input.prefix ?? 'facts' })
    let list = this.facts.filter((f) => f.wikiId === undefined || f.wikiId === input.wikiId)
    if (input.factKey !== undefined) list = list.filter((f) => f.factKey === input.factKey)
    if (input.prefix !== undefined) list = list.filter((f) => f.factKey.startsWith(input.prefix!))
    const limit = input.limit ?? 50
    const offset = input.offset ?? 0
    return ok(list.slice(offset, offset + limit))
  }

  async createFact(input: CreateFactInput) {
    this.calls.push({ op: 'createFact', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    if (this.flags.failCreateFact) return refuse(this.flags.failCreateFact as never, { correlationId: input.correlationId }, { subject: input.factKey })
    if (this.facts.some((f) => f.factKey === input.factKey && (f.wikiId === undefined || f.wikiId === input.wikiId))) {
      return refuse('ConflictError', { correlationId: input.correlationId }, { subject: input.factKey })
    }
    this.createFactCounter += 1
    const corruption = this.flags.corruptCreateFact
    const fact: FactView = {
      documentId: corruption === 'documentId' ? 'doc-wrong' : input.documentId,
      wikiId: corruption === 'wikiId' ? 'wiki-wrong' : input.wikiId,
      nodeId: `fact-node-${this.createFactCounter}`,
      factKey: input.factKey,
      value: corruption === 'value' ? `${input.value}-tampered` : input.value,
      revision: 1,
      citations: corruption === 'citations' ? [{ documentId: 'doc-b', nodeId: 'l:1' }] : input.citations.map((c) => ({ ...c })),
      authorship: corruption === 'authorship' ? (input.authorship === 'Agent' ? 'Operator' : 'Agent') : input.authorship,
      updatedAt: FIXED_NOW
    }
    this.facts.push(fact)
    return ok(fact)
  }

  async approvePendingFact(input: ApprovePendingFactInput) {
    this.calls.push({ op: 'approvePendingFact', input })
    if (this.flags.failUnauthenticated) return refuse('Unauthenticated', { correlationId: input.correlationId }, { subject: 'bridge', detail: 'host capability invalid' })
    if (this.flags.failApprovePendingFact) return refuse(this.flags.failApprovePendingFact as never, { correlationId: input.correlationId }, { subject: input.factKey })
    if (this.facts.some((f) => f.factKey === input.factKey && (f.wikiId === undefined || f.wikiId === input.wikiId))) {
      return refuse('ConflictError', { correlationId: input.correlationId }, { subject: input.factKey })
    }
    const fact: FactView = {
      documentId: input.documentId,
      wikiId: input.wikiId,
      nodeId: `fact-node-${this.facts.length + 1}`,
      factKey: input.factKey,
      value: input.value,
      revision: 1,
      citations: input.citations.map((c) => ({ ...c })),
      authorship: 'Operator',
      updatedAt: FIXED_NOW
    }
    this.facts.push(fact)
    return ok(fact)
  }

  async createSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async deleteSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async commitFile() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async commitBatch() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveNewSourceDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveStagedBatch() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async approveStagedDeletion() { return refuse('OperationUnsupported', { correlationId: CORR }, { subject: 'approveStagedDeletion', field: '/operation' }) }
  async subscribeChanges() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async writeDerivedDocument() { return refuse('NotAuthorized', { correlationId: CORR }) }
  async readDerivedDocuments() { return refuse('NotAuthorized', { correlationId: CORR }) }

  seedProject(projectId = 'prj-0001') {
    const handle: ProjectHandle = { projectId, wikiId: `wiki-${projectId}`, manifestDocumentId: `doc-manifest-${projectId}`, revision: 0, name: 'Intelligence Test' }
    this.projects.set(projectId, handle)
    return handle
  }

  seedSource(docId: string, graph: SourceFileGraph, revision = 1, title?: string) {
    const v = validateGraph({ graph, correlationId: CORR })
    if (!v.ok) throw new Error(`invalid seed graph: ${v.refusal.name}`)
    this.docs.set(docId, {
      documentId: docId,
      revision,
      title: title ?? graph.file.path,
      tags: ['emerald:doc:source-file'],
      graph,
      contentHash: graph.file.contentHash
    })
    return v.value
  }

  seedEvidence(docId: string, input: { title?: string; tags?: string[]; revision?: number; wikiId?: string; nodes: Array<{ nodeId: string; value: string | null; kind?: 'Content' | 'Fact' | 'Reference' | 'Community' }>; defaultNodeId?: string }) {
    const nodes = new Map<string, { nodeId: string; kind: 'Content' | 'Fact' | 'Reference' | 'Community'; value: string | null }>()
    for (const n of input.nodes) nodes.set(n.nodeId, { nodeId: n.nodeId, kind: n.kind ?? 'Content', value: n.value })
    const doc: StoredEvidenceDoc = {
      documentId: docId,
      wikiId: input.wikiId ?? 'wiki-prj-0001',
      revision: input.revision ?? 1,
      title: input.title ?? docId,
      tags: input.tags ?? ['emerald:doc:evidence'],
      nodes,
      defaultNodeId: input.defaultNodeId ?? input.nodes[0]?.nodeId ?? 'n1'
    }
    this.evidence.set(docId, doc)
    return doc
  }

  seedFact(fact: Partial<FactView> & { factKey: string; value: string; documentId?: string }): FactView {
    const full: FactView = {
      documentId: fact.documentId ?? 'doc-fact',
      wikiId: fact.wikiId ?? 'wiki-prj-0001',
      nodeId: fact.nodeId ?? `fact-${this.facts.length + 1}`,
      factKey: fact.factKey,
      value: fact.value,
      revision: fact.revision ?? 1,
      citations: fact.citations ?? [{ documentId: 'doc-a', nodeId: 'l:2' }],
      authorship: fact.authorship ?? 'Agent',
      ...(fact.updatedAt !== undefined ? { updatedAt: fact.updatedAt } : {})
    }
    this.facts.push(full)
    return full
  }
}

export interface FakeEmbeddingConfig {
  vector?: number[]
  dimension?: number
  providerId?: string
  calls?: number
  fail?: Outcome<{ vectors: readonly (readonly number[])[]; dimension: number; providerId: string }>
}

export class FakeEmbeddingPort implements EmbeddingPort {
  config: FakeEmbeddingConfig
  calls: Array<{ texts: readonly string[]; correlationId: string }> = []
  constructor(config: FakeEmbeddingConfig = {}) { this.config = config }
  async embed(input: { texts: readonly string[]; correlationId: string }) {
    this.calls.push({ texts: [...input.texts], correlationId: input.correlationId })
    if (this.config.fail) return this.config.fail
    const dimension = this.config.dimension ?? 2
    const vector = this.config.vector ?? Array.from({ length: dimension }, (_, i) => i + 1)
    return ok({
      vectors: input.texts.map(() => [...vector]),
      dimension,
      providerId: this.config.providerId ?? 'local-provider'
    })
  }
}

export class FakeAttributionPort implements AttributionPort {
  candidateResult: Outcome<readonly AttributionCandidate[]> | undefined
  searchResult: Outcome<readonly AttributionCandidate[]> | undefined
  calls: Array<{ op: string; input: unknown }> = []
  async proposeAttributions(input: any) {
    this.calls.push({ op: 'proposeAttributions', input })
    if (this.candidateResult) return this.candidateResult
    const candidate = input.candidates[0]
    return ok([{
      citation: { ...candidate.citation },
      score: 0.7,
      rationale: 'fixture provider',
      citations: [
        { ...candidate.citation },
        { documentId: input.evidence.documentId, nodeId: input.evidence.nodeId }
      ]
    }])
  }
  async search(input: any) {
    this.calls.push({ op: 'search', input })
    if (this.searchResult) return this.searchResult
    return ok([])
  }
}

export interface AiTestEnv {
  clock: ReturnType<typeof makeClock>
  ids: ReturnType<typeof makeIds>
  events: FakeEvents
  sink: ReturnType<typeof makeSink>['sink']
  records: ReturnType<typeof makeSink>['records']
  store: FakeIntelligenceStore
  graph: ReturnType<typeof createCodeGraphPort>
  module: EmeraldIntelligenceModule
  embedding: FakeEmbeddingPort
  attribution: FakeAttributionPort
  parseSource(text: string, path?: string): Promise<SourceFileGraph>
}

export async function makeAiEnv(options: {
  evidenceNodes?: Array<{ nodeId: string; value: string | null }>
  withEvidence?: boolean
  attribution?: FakeAttributionPort
  embedding?: FakeEmbeddingPort
  limits?: Record<string, number | undefined>
  reviewRequired?: boolean
} = {}): Promise<AiTestEnv> {
  const clock = makeClock()
  const ids = makeIds()
  const events = new FakeEvents()
  const { sink, records } = makeSink()
  const store = new FakeIntelligenceStore()
  store.seedProject()
  const graph = createCodeGraphPort({ clock })
  const parseSource = async (text: string, path = 'src/a.ts') => {
    const r = await graph.parseFile({ path, language: 'typescript', text, correlationId: CORR }, { clock })
    if (!r.ok) throw new Error(`parse failed: ${r.refusal.name} ${r.refusal.field ?? ''}`)
    return r.value
  }
  const graphA = await parseSource('export const a = 1;\nexport function f() { return a; }\n', 'src/a.ts')
  const graphB = await parseSource('export const b = 2;\n', 'src/b.ts')
  store.seedSource('doc-a', graphA, 1)
  store.seedSource('doc-b', graphB, 1)
  if (options.withEvidence !== false) {
    store.seedEvidence('doc-spec', {
      title: 'specs/feature.md',
      nodes: options.evidenceNodes ?? [
        { nodeId: 'n1', value: 'feature spec: parse graph token overlap alpha beta' },
        { nodeId: 'n2', value: 'second evidence node gamma delta' }
      ]
    })
  }
  const embedding = options.embedding ?? new FakeEmbeddingPort()
  const attribution = options.attribution ?? new FakeAttributionPort()
  const module = new EmeraldIntelligenceModule({
    store,
    graph,
    catalog: { declare: (input: unknown) => ok(input), validate: () => refuse('NotAuthorized', { correlationId: CORR }), invoke: async () => refuse('NotAuthorized', { correlationId: CORR }) } as never,
    events,
    clock,
    ids,
    logger: sink,
    embeddings: embedding,
    attribution,
    ...(options.reviewRequired !== undefined ? { reviewRequired: options.reviewRequired } : {}),
    ...(options.limits ? { limits: options.limits } : {})
  })
  return { clock, ids, events, sink, records, store, graph, module, embedding, attribution, parseSource }
}

export function makeAgentHandle(label = 'agent'): InvocationHandle {
  return { opaque: Symbol(label) } as unknown as InvocationHandle
}

let intelligenceCtxSeq = 0
export function makeIntelligenceCtx(overrides: {
  tool?: string
  origin?: 'llm' | 'mcp' | 'human'
  reviewRequired?: boolean
  reviewGated?: boolean
  stageRequired?: boolean
  actor?: string
  principal?: string
  transport?: string
  kind?: 'human' | 'agent'
  roles?: readonly string[]
  correlationId?: string
  requestId?: string
  reviewActingAgent?: { principalId: string; transport: string; tool: string; correlationId: string }
} = {}): McpToolContext & ToolContext {
  intelligenceCtxSeq += 1
  const defaultCorrelationId = `corr-ai-${String(intelligenceCtxSeq).padStart(4, '0')}`
  const tool = overrides.tool ?? 'emerald.attribution.propose'
  const origin = overrides.origin ?? 'llm'
  const policyEnabled = overrides.reviewRequired === true
  const reviewGated = overrides.reviewGated ?? (tool === 'emerald.attribution.propose' || tool === 'emerald.fact.compile')
  const stageRequired = overrides.stageRequired ?? (policyEnabled && reviewGated && (origin === 'llm' || origin === 'mcp'))
  const actor = overrides.actor ?? 'agent-http'
  const transport = overrides.transport ?? 'http'
  const kind = overrides.kind ?? 'agent'
  const roles = overrides.roles ?? (kind === 'agent' ? [] : ['user'])
  return {
    principal: overrides.principal ?? actor,
    actor,
    authorship: kind === 'human' ? 'User' : 'Agent',
    roles: [...roles],
    kind,
    transport,
    ...(kind === 'human' && transport === 'window' ? { sessionId: 'session-admin' } : {}),
    invocation: makeAgentHandle(actor),
    origin,
    review: {
      policyEnabled,
      reviewGated,
      stageRequired,
      explicitHumanStaging: tool === 'emerald.git.import_apply',
      allowSameHumanApproval: true,
      appliesToActions: ['approve', 'approve-all'] as const,
      actingAgent: overrides.reviewActingAgent ?? {
        principalId: actor,
        transport,
        tool,
        correlationId: overrides.correlationId ?? defaultCorrelationId
      }
    },
    correlationId: overrides.correlationId ?? defaultCorrelationId,
    requestId: overrides.requestId ?? REQ,
    tool,
    at: FIXED_NOW
  } as McpToolContext & ToolContext
}

export const PROPOSE_ARGS = {
  projectId: 'prj-0001',
  evidence: { kind: 'spec', documentId: 'doc-spec', nodeId: 'n1' },
  segment: { documentId: 'doc-a', nodeId: 'l:2' },
  rationale: 'spec references exported constant a'
}

export const COMPILE_ARGS = {
  projectId: 'prj-0001',
  factKey: 'fact-compile-1',
  value: 'compiled fact value',
  citations: [
    { documentId: 'doc-a', nodeId: 'l:2' },
    { documentId: 'doc-spec', nodeId: 'n1' }
  ]
}

export const EXPECTED_FACT_RECORD = {
  schema: 'emerald-attribution/1'
}
