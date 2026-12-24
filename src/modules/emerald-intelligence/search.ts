import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort } from '../../shared/emerald/ports.js'
import { isPlainObject, validateId } from '../../shared/emerald/validate.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import { findNodeInGraph, listProjectFiles, resolveProject } from './evidence.js'
import type { LimitOverrides } from './events.js'

export interface SearchHit {
  readonly documentId: string
  readonly nodeId: string
  readonly path?: string
  readonly line?: number
  readonly score: number
  readonly snippet: string
  readonly citation: { readonly documentId: string; readonly nodeId: string }
}

export interface SemanticSearchResult {
  readonly hits: SearchHit[]
  readonly degraded?: 'vector-unavailable'
  readonly engine: 'gnosis' | 'local-derived'
}

export const SEARCH_MODES = ['hybrid', 'graph', 'flat', 'vector'] as const
export type SearchMode = (typeof SEARCH_MODES)[number]

export interface ValidatedSearchArgs {
  readonly projectId: string
  readonly query: string
  readonly topK: number
  readonly mode: SearchMode
}

const RESERVED_ARG_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier', 'tier',
  'authorship', 'changeOrigin', 'review'
])

function limitFrom(limits: LimitOverrides | undefined, key: string): number {
  const override = limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function cpLength(value: string): number {
  return Array.from(value).length
}

function safeKeySegment(key: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(key) ? key : '<redacted-key>'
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

export function validateSearchArgs(args: unknown, ctx: CorrelationContext, limits?: LimitOverrides): Outcome<ValidatedSearchArgs> {
  if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
  const allowed = new Set(['projectId', 'query', 'topK', 'mode'])
  for (const key of Object.keys(args)) {
    const shown = safeKeySegment(key)
    if (RESERVED_ARG_KEYS.has(key)) {
      return refuse('UnknownField', ctx, { field: `/${shown}`, detail: 'reserved authority/context/provenance key not allowed in business args' })
    }
    if (!allowed.has(key)) return refuse('UnknownField', ctx, { field: `/${shown}`, detail: 'unrecognized key' })
  }
  if (!Object.prototype.hasOwnProperty.call(args, 'projectId') || args.projectId === undefined) {
    return refuse('MissingField', ctx, { field: '/projectId', detail: 'required field missing' })
  }
  if (!Object.prototype.hasOwnProperty.call(args, 'query') || args.query === undefined) {
    return refuse('MissingField', ctx, { field: '/query', detail: 'required field missing' })
  }
  const projectId = validateId('project', args.projectId, ctx)
  if (!projectId.ok) return refuse(projectId.refusal.name, ctx, { field: '/projectId', detail: projectId.refusal.detail })
  if (typeof args.query !== 'string') return refuse('InvalidArgument', ctx, { field: '/query', detail: 'query must be a string' })
  if (hasLoneSurrogate(args.query)) return refuse('InvalidArgument', ctx, { field: '/query', detail: 'query contains lone surrogate' })
  if (args.query.trim().length === 0) return refuse('SearchQueryInvalid', ctx, { field: '/query', detail: 'query must not be empty or whitespace' })
  if (cpLength(args.query) > limitFrom(limits, 'MAX_SEARCH_QUERY_CHARS')) {
    return refuse('OversizeInput', ctx, { field: '/query', detail: 'query exceeds MAX_SEARCH_QUERY_CHARS' })
  }
  let topK = 10
  if (args.topK !== undefined) {
    if (typeof args.topK !== 'number' || !Number.isInteger(args.topK)) {
      return refuse('ValueOutOfRange', ctx, { field: '/topK', detail: 'topK must be an integer' })
    }
    if (args.topK < 1 || args.topK > limitFrom(limits, 'MAX_SEARCH_TOP_K')) {
      return refuse('ValueOutOfRange', ctx, { field: '/topK', detail: 'topK out of range' })
    }
    topK = args.topK
  }
  let mode: SearchMode = 'hybrid'
  if (args.mode !== undefined) {
    if (typeof args.mode !== 'string' || !(SEARCH_MODES as readonly string[]).includes(args.mode)) {
      return refuse('InvalidArgument', ctx, { field: '/mode', detail: 'unknown search mode' })
    }
    mode = args.mode as SearchMode
  }
  try {
    const canonical = canonicalJsonString(args)
    if (Buffer.byteLength(canonical, 'utf8') > limitFrom(limits, 'MAX_TOOL_ARG_BYTES')) {
      return refuse('OversizeInput', ctx, { field: '/', detail: 'arguments exceed MAX_TOOL_ARG_BYTES' })
    }
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/', detail: 'arguments must be canonical JSON' })
  }
  return ok({ projectId: projectId.value, query: args.query, topK, mode })
}

function storeMode(mode: SearchMode): 'keyword' | 'vector' | 'hybrid' {
  if (mode === 'vector') return 'vector'
  if (mode === 'hybrid') return 'hybrid'
  return 'keyword'
}

export interface SearchDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly limits?: LimitOverrides
}

export async function runSemanticSearch(
  deps: SearchDeps,
  input: ValidatedSearchArgs,
  ctx: CorrelationContext
): Promise<Outcome<SemanticSearchResult>> {
  try {
    const project = await resolveProject(deps.store, input.projectId, ctx)
    if (!project.ok) return project
    const files = await listProjectFiles(deps.store, project.value, ctx, deps.limits)
    if (!files.ok) return files
    const fileById = new Map(files.value.map((f) => [f.documentId, f]))
    let queryRes
    try {
      queryRes = await deps.store.query({
        query: input.query,
        mode: storeMode(input.mode),
        topK: input.topK,
        correlationId: ctx.correlationId
      })
    } catch {
      return refuse('EngineError', ctx, { subject: input.projectId, detail: 'query failed' })
    }
    if (!queryRes.ok) {
      return queryRes
    }
    const raw = queryRes.value
    if (!isPlainObject(raw) || !Array.isArray(raw.hits)) {
      return refuse('EngineError', ctx, { subject: input.projectId, detail: 'malformed engine answer' })
    }
    if (raw.hits.length > limitFrom(deps.limits, 'MAX_PROJECT_FILES')) {
      return refuse('OversizeInput', ctx, { subject: 'MAX_PROJECT_FILES', field: '/hits', detail: 'engine returned too many hits' })
    }
    if (raw.degraded !== undefined && raw.degraded !== 'vector-unavailable') {
      return refuse('EngineError', ctx, { subject: input.projectId, detail: 'malformed degraded marker' })
    }
    if (input.mode === 'vector' && raw.degraded === 'vector-unavailable') {
      return refuse('ProviderUnavailable', ctx, { subject: input.mode, field: 'mode', detail: 'vector index unavailable' })
    }
    if (raw.engine !== undefined && raw.engine !== 'gnosis' && raw.engine !== 'local-derived') {
      return refuse('EngineError', ctx, { subject: input.projectId, detail: 'malformed engine identifier' })
    }
    const hits: SearchHit[] = []
    const graphCache = new Map<string, { readonly graph: import('../../code-graph/schema.js').SourceFileGraph }>()
    for (let i = 0; i < raw.hits.length; i += 1) {
      const h = raw.hits[i]
      if (!isPlainObject(h) || typeof h.documentId !== 'string' || h.documentId.length === 0 ||
          typeof h.score !== 'number' || !Number.isFinite(h.score) || h.score < 0 || h.score > 1) {
        return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}`, detail: 'malformed engine hit' })
      }
      const hitAllowed = new Set(['documentId', 'nodeId', 'score', 'snippet', 'citation'])
      for (const key of Object.keys(h)) {
        if (!hitAllowed.has(key)) {
          return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/${key}`, detail: 'unexpected engine hit field' })
        }
      }
      if (h.snippet !== undefined && typeof h.snippet !== 'string') {
        return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/snippet`, detail: 'malformed engine hit' })
      }
      if (h.nodeId !== undefined && (typeof h.nodeId !== 'string' || h.nodeId.length === 0 || h.nodeId.length > 128)) {
        return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/nodeId`, detail: 'malformed engine hit' })
      }
      let citationDoc: unknown = h.documentId
      let citationNode: unknown = h.nodeId
      if (h.citation !== undefined) {
        if (!isPlainObject(h.citation)) {
          return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/citation`, detail: 'malformed engine citation' })
        }
        const allowedCitation = new Set(['documentId', 'nodeId'])
        for (const key of Object.keys(h.citation)) {
          if (!allowedCitation.has(key)) {
            return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/citation/${key}`, detail: 'malformed engine citation' })
          }
        }
        if (typeof h.citation.documentId !== 'string' || h.citation.documentId.length === 0 ||
            typeof h.citation.nodeId !== 'string' || h.citation.nodeId.length === 0) {
          return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/citation`, detail: 'malformed engine citation' })
        }
        citationDoc = h.citation.documentId
        citationNode = h.citation.nodeId
        if (citationDoc !== h.documentId || (h.nodeId !== undefined && citationNode !== h.nodeId)) {
          return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/citation`, detail: 'citation does not match hit' })
        }
      }
      if (typeof citationNode !== 'string' || citationNode.length === 0 || citationNode.length > 128) {
        return refuse('EngineError', ctx, { subject: input.projectId, field: `/hits/${i}/nodeId`, detail: 'hit citation node missing' })
      }
      // Non-project hits are dropped after validating engine shape.
      if (!fileById.has(h.documentId)) continue
      let cached = graphCache.get(h.documentId)
      if (!cached) {
        const docRes = await deps.store.getFileDocument({ documentId: h.documentId, correlationId: ctx.correlationId })
        if (!docRes.ok) return docRes
        if (docRes.value.documentId !== h.documentId) {
          return refuse('EngineError', ctx, { subject: h.documentId, detail: 'document id mismatch' })
        }
        const validated = deps.graph.validateGraph({ graph: docRes.value.graph, correlationId: ctx.correlationId })
        if (!validated.ok) return validated
        cached = { graph: validated.value.graph }
        graphCache.set(h.documentId, cached)
      }
      const graph = cached.graph
      const location = findNodeInGraph(graph, citationNode)
      if (!location) {
        return refuse('EngineError', ctx, { subject: h.documentId, field: `/hits/${i}/citation`, detail: 'hit citation does not resolve in project graph' })
      }
      const lineNode = (graph.lines ?? []).find((l) => l.id === citationNode)
      const bound = lineNode ? limitFrom(deps.limits, 'MAX_LINE_LENGTH_CHARS') : limitFrom(deps.limits, 'MAX_EMBEDDING_INPUT_CHARS')
      // Snippet is always derived from the resolved node value (bounded display string), never trusted from the engine.
      const snippet = Array.from(location.text).slice(0, bound).join('')
      hits.push({
        documentId: h.documentId,
        nodeId: citationNode,
        path: graph.file.path,
        line: location.line,
        score: h.score,
        snippet,
        citation: { documentId: h.documentId, nodeId: citationNode }
      })
    }
    hits.sort((a, b) =>
      b.score - a.score ||
      compareStrings(a.documentId, b.documentId) ||
      compareStrings(a.nodeId, b.nodeId))
    const bounded = hits.slice(0, input.topK)
    const engine: 'gnosis' | 'local-derived' = raw.engine === 'local-derived' ? 'local-derived' : 'gnosis'
    return ok({
      hits: bounded,
      ...(raw.degraded === 'vector-unavailable' ? { degraded: 'vector-unavailable' as const } : {}),
      engine
    })
  } catch {
    return refuse('EngineError', ctx, { subject: input.projectId, detail: 'semantic search failed' })
  }
}
