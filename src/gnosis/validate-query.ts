import { limitValue } from '../shared/emerald/canonical.js'
import { canonicalJsonString } from '../shared/emerald/canonical-json.js'
import { refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'

const STRING_FILTERS = ['documentId', 'path', 'language', 'nodeId'] as const
const ARRAY_FILTERS = ['documentIds', 'tags', 'nodeKinds', 'documentTypes', 'excludeDocumentIds'] as const
const FILTER_KEYS = new Set<string>([...STRING_FILTERS, ...ARRAY_FILTERS])
const CITATION_KEYS = new Set(['documentId', 'nodeId', 'wikiId', 'path', 'startLine', 'endLine', 'symbolId'])

export function validateQueryFilters(value: unknown, ctx: CorrelationContext): Outcome<Record<string, unknown> | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: 'filters' })
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (!FILTER_KEYS.has(key)) return refuse('UnknownField', ctx, { field: `filters/${key}`, detail: 'unrecognized query filter' })
    const v = value[key]
    if ((STRING_FILTERS as readonly string[]).includes(key)) {
      if (typeof v !== 'string' || v.length === 0 || v.length > limitValue('MAX_PATH_CHARS')) return refuse('InvalidArgument', ctx, { field: `filters/${key}` })
      out[key] = v
    } else {
      if (!Array.isArray(v) || v.length === 0 || v.length > limitValue('MAX_PROJECT_FILES')) return refuse('InvalidArgument', ctx, { field: `filters/${key}` })
      const list: string[] = []
      for (let i = 0; i < v.length; i += 1) {
        if (typeof v[i] !== 'string' || v[i]!.length === 0 || v[i]!.length > limitValue('MAX_PATH_CHARS')) return refuse('InvalidArgument', ctx, { field: `filters/${key}/${i}` })
        list.push(v[i]!)
      }
      out[key] = list
    }
  }
  try {
    const canon = canonicalJsonString(out)
    if (Buffer.byteLength(canon, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) return refuse('OversizeInput', ctx, { field: 'filters' })
  } catch {
    return refuse('InvalidArgument', ctx, { field: 'filters', detail: 'filters must be canonical JSON values' })
  }
  return { ok: true, value: out }
}

export function normalizeQueryCitation(value: unknown, ctx: CorrelationContext): Outcome<Record<string, unknown> | undefined> {
  if (value === undefined || value === null) return { ok: true, value: undefined }
  if (!isPlainObject(value)) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
  for (const k of Object.keys(value)) {
    if (!CITATION_KEYS.has(k)) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
  }
  if (typeof value.documentId !== 'string' || value.documentId.length === 0 || value.documentId.length > 256) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
  const out: Record<string, unknown> = { documentId: value.documentId }
  for (const key of ['nodeId', 'wikiId', 'path', 'symbolId'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'string' || (value[key] as string).length === 0 || (value[key] as string).length > limitValue('MAX_PATH_CHARS')) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
      out[key] = value[key]
    }
  }
  for (const key of ['startLine', 'endLine'] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'number' || !Number.isInteger(value[key]) || (value[key] as number) < 0) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
      out[key] = value[key]
    }
  }
  return { ok: true, value: out }
}

export function normalizeAttestation(value: unknown, ctx: CorrelationContext): Outcome<unknown> {
  if (value === undefined) return { ok: true, value: undefined }
  try {
    const canon = canonicalJsonString(value)
    if (Buffer.byteLength(canon, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
    return { ok: true, value: JSON.parse(canon) }
  } catch {
    return refuse('EngineError', ctx, { detail: 'malformed engine answer' })
  }
}
