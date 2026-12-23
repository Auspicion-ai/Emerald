import { CONTRACTS, limitValue, type GnosisBaseNodeKind, type GraphNodeKind, type OntologyNodeType } from './canonical.js'
import { refuse, ok, type CorrelationContext, type Outcome } from './result.js'
import { isPlainObject, validateId } from './validate.js'

export const GRAPH_NODE_KINDS: readonly GraphNodeKind[] = CONTRACTS.codeGraph.nodeKinds as readonly GraphNodeKind[]
export const ONTOLOGY_NODE_TYPES: readonly OntologyNodeType[] = CONTRACTS.codeGraph.gnosisOntology.nodeTypes as readonly OntologyNodeType[]
export const GNOSIS_BASE_NODE_KINDS: readonly GnosisBaseNodeKind[] = ['Content', 'Fact', 'Reference', 'Community']
export const ONTOLOGY_DECLARE_ORDER = ['types', 'properties', 'constraints', 'instances'] as const

export interface OntologyAssignment {
  readonly documentId: string
  readonly nodeId: string
  readonly type: OntologyNodeType
}

export interface CompiledExport {
  readonly text: string
  readonly sha256: string
  readonly lineCount: number
  readonly revision: number
}

export function validateOntologyAssignment(
  value: unknown,
  ctx: CorrelationContext
): Outcome<OntologyAssignment> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/ontologyAssignment' })
  for (const k of Object.keys(value)) {
    if (!['documentId', 'nodeId', 'type'].includes(k)) {
      return refuse('UnknownField', ctx, { field: `/ontologyAssignment/${k}` })
    }
  }
  for (const k of ['documentId', 'nodeId', 'type'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) {
      return refuse('MissingField', ctx, { field: `/ontologyAssignment/${k}` })
    }
  }
  const doc = validateId('document', value.documentId, ctx)
  if (!doc.ok) return refuse(doc.refusal.name, ctx, { field: '/ontologyAssignment/documentId' })
  const node = validateId('node', value.nodeId, ctx)
  if (!node.ok) return refuse(node.refusal.name, ctx, { field: '/ontologyAssignment/nodeId' })
  if (typeof value.type !== 'string' || !(ONTOLOGY_NODE_TYPES as readonly string[]).includes(value.type)) {
    return refuse('ValueOutOfRange', ctx, { field: '/ontologyAssignment/type' })
  }
  return ok({
    documentId: doc.value,
    nodeId: node.value,
    type: value.type as OntologyNodeType
  })
}

export function validateWireNodeKind(
  value: unknown,
  ctx: CorrelationContext
): Outcome<GnosisBaseNodeKind> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: '/kind' })
  if ((ONTOLOGY_NODE_TYPES as readonly string[]).includes(value)) {
    return refuse('ValueOutOfRange', ctx, { field: '/kind', detail: 'ontology type is an annotation, never node.kind' })
  }
  if (!(GNOSIS_BASE_NODE_KINDS as readonly string[]).includes(value)) {
    return refuse('ValueOutOfRange', ctx, { field: '/kind', detail: 'unknown wire node kind' })
  }
  return ok(value as GnosisBaseNodeKind)
}

export function validateWireNode(value: unknown, ctx: CorrelationContext): Outcome<{ id: string; kind: GnosisBaseNodeKind; fact_key?: string; value?: unknown; target?: string | null }> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/node' })
  const allowed = new Set(['id', 'kind', 'value', 'fact_key', 'target'])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/node/${k}`, detail: 'unrecognized wire node field' })
  }
  const miss = ['id', 'kind'].some((k) => !Object.prototype.hasOwnProperty.call(value, k))
  if (miss) return refuse('MissingField', ctx, { field: '/node' })
  const id = validateId('node', value.id, ctx)
  if (!id.ok) return refuse(id.refusal.name, ctx, { field: '/node/id', detail: id.refusal.detail ?? 'invalid node id' })
  const kind = validateWireNodeKind(value.kind, ctx)
  if (!kind.ok) return kind
  const out: { id: string; kind: GnosisBaseNodeKind; fact_key?: string; value?: unknown; target?: string | null } = { id: id.value, kind: kind.value }
  if (value.fact_key !== undefined) {
    if (typeof value.fact_key !== 'string' || value.fact_key.length === 0 || value.fact_key.length > limitValue('MAX_FACT_KEY_CHARS')) {
      return refuse('InvalidArgument', ctx, { field: '/node/fact_key' })
    }
    out.fact_key = value.fact_key
  }
  if (kind.value === 'Fact' && out.fact_key === undefined) {
    return refuse('MissingField', ctx, { field: '/node/fact_key', detail: 'Fact node requires fact_key' })
  }
  if (value.value !== undefined) out.value = value.value
  if (value.target !== undefined) {
    if (value.target !== null && (typeof value.target !== 'string' || value.target.length === 0 || value.target.length > 128)) {
      return refuse('InvalidArgument', ctx, { field: '/node/target' })
    }
    out.target = value.target as string | null
  }
  return ok(out)
}

export function validateWireEdge(
  value: unknown,
  ctx: CorrelationContext
): Outcome<{ from: string; to: string; kind: string; relation_type?: string }> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/edge' })
  const allowed = new Set(['from', 'to', 'kind', 'relation_type'])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/edge/${k}` })
  }
  for (const k of ['from', 'to', 'kind'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) return refuse('MissingField', ctx, { field: `/edge/${k}` })
  }
  const from = validateId('node', value.from, ctx)
  if (!from.ok) return refuse(from.refusal.name, ctx, { field: '/edge/from' })
  const to = validateId('node', value.to, ctx)
  if (!to.ok) return refuse(to.refusal.name, ctx, { field: '/edge/to' })
  const structural = CONTRACTS.codeGraph.structuralEdges as readonly string[]
  const reference = CONTRACTS.codeGraph.referenceEdges as readonly string[]
  if (typeof value.kind !== 'string' || !(structural.includes(value.kind) || reference.includes(value.kind))) {
    return refuse('ValueOutOfRange', ctx, { field: '/edge/kind' })
  }
  const out: { from: string; to: string; kind: string; relation_type?: string } = { from: from.value, to: to.value, kind: value.kind }
  if (value.relation_type !== undefined) {
    if (typeof value.relation_type !== 'string' || value.relation_type.length === 0 || value.relation_type.length > 128) {
      return refuse('InvalidArgument', ctx, { field: '/edge/relation_type' })
    }
    out.relation_type = value.relation_type
  }
  return ok(out)
}

export function validateInvocationResolution(
  value: unknown,
  ctx: CorrelationContext
): Outcome<{ resolution: 'resolved' | 'unresolved' | 'external'; target: string | null }> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/invocation' })
  for (const k of Object.keys(value)) {
    if (k !== 'resolution' && k !== 'target') return refuse('UnknownField', ctx, { field: `/invocation/${k}` })
  }
  const res = value.resolution
  if (res !== 'resolved' && res !== 'unresolved' && res !== 'external') {
    return refuse('ValueOutOfRange', ctx, { field: '/invocation/resolution' })
  }
  if (res === 'unresolved' || res === 'external') {
    if (value.target !== null) {
      return refuse('UnresolvedReference', ctx, { field: '/invocation/target', detail: 'unresolved/external invocation must keep target null' })
    }
    return ok({ resolution: res, target: null })
  }
  if (typeof value.target !== 'string' || value.target.length === 0) {
    return refuse('InvalidArgument', ctx, { field: '/invocation/target' })
  }
  return ok({ resolution: 'resolved', target: value.target })
}

export function validateCompiledExport(value: unknown, ctx: CorrelationContext): Outcome<CompiledExport> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/export' })
  const allowed = new Set(['text', 'sha256', 'lineCount', 'revision'])
  for (const k of Object.keys(value)) {
    if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/export/${k}` })
  }
  for (const k of ['text', 'sha256', 'lineCount', 'revision'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) {
      return refuse('MissingField', ctx, { field: `/export/${k}` })
    }
  }
  if (typeof value.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/export/text' })
  if (Buffer.byteLength(value.text, 'utf8') > limitValue('MAX_EXPORT_BYTES')) {
    return refuse('OversizeInput', ctx, { field: '/export/text', detail: 'export text exceeds MAX_EXPORT_BYTES' })
  }
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) {
    return refuse('InvalidArgument', ctx, { field: '/export/sha256' })
  }
  if (typeof value.lineCount !== 'number' || !Number.isInteger(value.lineCount) || value.lineCount < 0) {
    return refuse('ValueOutOfRange', ctx, { field: '/export/lineCount' })
  }
  if (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 0) {
    return refuse('ValueOutOfRange', ctx, { field: '/export/revision' })
  }
  return ok({ text: value.text, sha256: value.sha256, lineCount: value.lineCount, revision: value.revision })
}

export function validateOntologyDeclareOrder(steps: readonly unknown[], ctx: CorrelationContext): Outcome<readonly string[]> {
  if (!Array.isArray(steps) || steps.length === 0) return refuse('InvalidArgument', ctx, { field: '/steps' })
  const canonical = CONTRACTS.codeGraph.gnosisOntology.declareOrder as readonly string[]
  const short = ONTOLOGY_DECLARE_ORDER as readonly string[]
  const candidates = [short, canonical]
  for (const candidate of candidates) {
    if (steps.length === candidate.length && steps.every((s, i) => s === candidate[i])) return ok([...steps] as string[])
  }
  let invalid = false
  for (let i = 0; i < steps.length; i += 1) {
    if (typeof steps[i] !== 'string') invalid = true
  }
  if (invalid) return refuse('ValueOutOfRange', ctx, { field: '/steps' })
  return refuse('InvalidArgument', ctx, { field: '/steps', detail: 'ontology declare sequence must be complete and in canonical order without duplicates' })
}
