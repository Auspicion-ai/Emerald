import { limitValue } from '../shared/emerald/canonical.js'
import {
  canonicalJsonString,
  parseJsonStrict,
  parseStructuredValue
} from '../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId } from '../shared/emerald/validate.js'
import {
  CODE_GRAPH_SCHEMA,
  ONTOLOGY_BASE_KIND,
  ONTOLOGY_NODE_TYPES,
  REFERENCE_EDGES,
  RELATION_TYPES,
  STRUCTURAL_EDGES,
  type BlockNode,
  type CodeRelation,
  type DeclarationNode,
  type GnosisGraphWire,
  type GnosisWireEdge,
  type GnosisWireNode,
  type InvocationNode,
  type LineNode,
  type ProjectRootPayload,
  type SourceFileGraph
} from './schema.js'
import { validateGraph } from './validate.js'

export function ontologyTypeForNodeId(nodeId: string): string | null {
  if (nodeId === 'f:root') return null
  if (nodeId.startsWith('b:')) return 'Block'
  if (nodeId.startsWith('l:')) return 'Line'
  if (nodeId.startsWith('d:')) return 'Declaration'
  if (nodeId.startsWith('i:')) return 'Invocation'
  return null
}

function nodeValueJson(value: unknown): string {
  return canonicalJsonString(value)
}
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function checkClosed(obj: Record<string, unknown>, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext, prefix: string): Outcome<true> {
  const set = new Set(allowed)
  for (const k of Object.keys(obj)) {
    if (!set.has(k)) return refuse('UnknownField', ctx, { field: `${prefix}/${k}` })
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k) || obj[k] === undefined) {
      return refuse('MissingField', ctx, { field: `${prefix}/${k}` })
    }
  }
  return ok(true)
}

export function encodeGnosisGraph(input: unknown): Outcome<GnosisGraphWire> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected EncodeGraphInput object' })
    const c = checkClosed(input, ['graph', 'documentId', 'correlationId'], ['graph', 'documentId', 'correlationId'], ctx, '')
    if (!c.ok) return c
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId' })
    const gctx: CorrelationContext = { correlationId: corr.value }
    if (typeof input.documentId !== 'string' || input.documentId.length === 0 || input.documentId.length > 128) {
      return refuse('InvalidArgument', gctx, { field: '/documentId' })
    }
    const documentId = input.documentId
    const validated = validateGraph({ graph: input.graph, correlationId: corr.value })
    if (!validated.ok) return validated
    const graph = validated.value.graph
    if (graph.documentType === 'project-manifest') {
      if (graph.root.value.kind !== 'project') return refuse('SchemaMismatch', gctx, { field: '/graph/root/value/kind' })
      const projectRoot = graph.root.value
      const wire: GnosisGraphWire = {
        document_id: documentId,
        nodes: [{
          document_id: documentId,
          node_id: 'f:root',
          kind: ONTOLOGY_BASE_KIND,
          value: nodeValueJson(projectRoot),
          fact_key: null,
          target: null
        }],
        edges: [
          { document_id: documentId, kind: 'DocHead', from: { document_id: documentId, node_id: 'ROOT' }, to: { document_id: documentId, node_id: 'f:root' } },
          { document_id: documentId, kind: 'DocEnd', from: { document_id: documentId, node_id: 'f:root' }, to: { document_id: documentId, node_id: 'END' } }
        ]
      }
      if (Buffer.byteLength(canonicalJsonString(wire), 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
        return refuse('OversizeInput', gctx, { field: '/graph', detail: 'wire payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
      }
      return ok(wire)
    }
    if (graph.documentType !== 'source-file') {
      return refuse('GraphInvalid', gctx, { field: '/graph/documentType' })
    }
    if (graph.root.value.kind !== 'file') return refuse('SchemaMismatch', gctx, { field: '/graph/root/value/kind' })
    for (const rel of graph.relations) {
      if (rel.resolution === 'cross-file' && (rel.from.documentId === documentId || rel.to.documentId === documentId)) {
        return refuse('GraphInvalid', gctx, { field: '/graph/relations', detail: 'cross-file relation cannot target the current document id' })
      }
    }
    const nodeById = new Map<string, { order: number; node: GnosisWireNode }>()
    const structured = (nodeId: string, payload: unknown): GnosisWireNode => ({
      document_id: documentId,
      node_id: nodeId,
      kind: ONTOLOGY_BASE_KIND,
      value: nodeValueJson(payload),
      fact_key: null,
      target: null
    })
    const lineNodes = [...graph.lines].sort((a, b) => a.line - b.line)
    const lineById = new Map(lineNodes.map((l) => [l.id, l]))
    const blocks = [...graph.blocks]
    const declarations = [...graph.declarations]
    const invocations = [...graph.invocations]
    const childBlocks = new Map<string, BlockNode[]>()
    for (const b of blocks) {
      const list = childBlocks.get(b.parentId) ?? []
      list.push(b)
      childBlocks.set(b.parentId, list)
    }
    const linesByParent = new Map<string, LineNode[]>()
    for (const l of lineNodes) {
      const key = l.parentBlockId ?? 'f:root'
      const list = linesByParent.get(key) ?? []
      list.push(l)
      linesByParent.set(key, list)
    }
    const declsByLine = new Map<string, DeclarationNode[]>()
    for (const d of declarations) {
      const list = declsByLine.get(d.parentLine) ?? []
      list.push(d)
      declsByLine.set(d.parentLine, list)
    }
    const invsByLine = new Map<string, InvocationNode[]>()
    for (const inv of invocations) {
      const list = invsByLine.get(inv.parentLine) ?? []
      list.push(inv)
      invsByLine.set(inv.parentLine, list)
    }
    const preOrder: string[] = []
    const docChildEdges: GnosisWireEdge[] = []
    const wireNodes: GnosisWireNode[] = []
    const addNode = (node: GnosisWireNode): void => {
      if (nodeById.has(node.node_id)) throw new Error('duplicate wire node')
      wireNodes.push(node)
      nodeById.set(node.node_id, { order: wireNodes.length - 1, node })
    }
    const addDocChild = (parent: string, child: string): void => {
      docChildEdges.push({
        document_id: documentId,
        kind: 'DocChild',
        from: { document_id: documentId, node_id: parent },
        to: { document_id: documentId, node_id: child }
      })
    }
    const visit = (nodeId: string): void => {
      preOrder.push(nodeId)
      if (nodeId === 'f:root') {
        const kids: { key: string; node: string }[] = []
        for (const b of childBlocks.get('f:root') ?? []) kids.push({ key: String(b.startLine).padStart(8, '0') + ':b:' + b.id, node: b.id })
        for (const l of linesByParent.get('f:root') ?? []) kids.push({ key: String(l.line).padStart(8, '0') + ':l:' + l.id, node: l.id })
        kids.sort((a, b) => cmp(a.key, b.key))
        for (const k of kids) { addDocChild('f:root', k.node); visit(k.node) }
        return
      }
      if (nodeId.startsWith('b:')) {
        const b = blocks.find((x) => x.id === nodeId)!
        const kids: { key: string; node: string }[] = []
        for (const child of childBlocks.get(nodeId) ?? []) kids.push({ key: String(child.startLine).padStart(8, '0') + ':b:' + child.id, node: child.id })
        for (const l of linesByParent.get(nodeId) ?? []) kids.push({ key: String(l.line).padStart(8, '0') + ':l:' + l.id, node: l.id })
        kids.sort((a, b) => cmp(a.key, b.key))
        for (const k of kids) { addDocChild(nodeId, k.node); visit(k.node) }
        void b
        return
      }
      if (nodeId.startsWith('l:')) {
        const ds = [...(declsByLine.get(nodeId) ?? [])].sort((a, b) => a.column - b.column || cmp(a.id, b.id))
        const is = [...(invsByLine.get(nodeId) ?? [])].sort((a, b) => a.column - b.column || cmp(a.id, b.id))
        const kids: { key: string; node: string }[] = []
        for (const d of ds) kids.push({ key: String(d.column).padStart(8, '0') + ':d:' + d.id, node: d.id })
        for (const i of is) kids.push({ key: String(i.column).padStart(8, '0') + ':i:' + i.id, node: i.id })
        kids.sort((a, b) => cmp(a.key, b.key))
        for (const k of kids) { addDocChild(nodeId, k.node); visit(k.node) }
      }
    }
    addNode(structured('f:root', graph.root.value))
    visit('f:root')
    for (const b of blocks) {
      addNode(structured(b.id, {
        kind: 'block',
        blockKind: b.blockKind,
        ...(b.name !== undefined ? { name: b.name } : {}),
        startLine: b.startLine,
        endLine: b.endLine,
        ordinalInParent: b.ordinalInParent
      }))
    }
    for (const l of lineNodes) {
      addNode({ document_id: documentId, node_id: l.id, kind: ONTOLOGY_BASE_KIND, value: l.text, fact_key: null, target: null })
    }
    for (const d of declarations) {
      addNode(structured(d.id, {
        kind: 'declaration',
        declarationKind: d.declarationKind,
        name: d.name,
        symbolId: d.symbolId,
        scopeBlockId: d.scopeBlockId,
        line: d.line,
        column: d.column,
        endColumn: d.endColumn,
        exported: d.exported,
        ...(d.moduleSpecifier !== undefined ? { moduleSpecifier: d.moduleSpecifier } : {}),
        ...(d.importedName !== undefined ? { importedName: d.importedName, importedColumn: d.importedColumn, importedEndColumn: d.importedEndColumn } : {})
      }))
    }
    for (const inv of invocations) {
      addNode(structured(inv.id, {
        kind: 'invocation',
        invocationKind: inv.invocationKind,
        name: inv.name,
        scopeBlockId: inv.scopeBlockId,
        line: inv.line,
        column: inv.column,
        endColumn: inv.endColumn,
        resolution: inv.resolution,
        target: inv.target
      }))
    }
    // Fix traversal references: DocChild/NextSection were generated before all nodes; valid order.
    const edges: GnosisWireEdge[] = []
    edges.push({
      document_id: documentId,
      kind: 'DocHead',
      from: { document_id: documentId, node_id: 'ROOT' },
      to: { document_id: documentId, node_id: preOrder[0]! }
    })
    edges.push(...docChildEdges)
    for (let i = 0; i + 1 < preOrder.length; i += 1) {
      edges.push({
        document_id: documentId,
        kind: 'NextSection',
        from: { document_id: documentId, node_id: preOrder[i]! },
        to: { document_id: documentId, node_id: preOrder[i + 1]! }
      })
    }
    edges.push({
      document_id: documentId,
      kind: 'DocEnd',
      from: { document_id: documentId, node_id: preOrder[preOrder.length - 1]! },
      to: { document_id: documentId, node_id: 'END' }
    })
    const sortedRelations = [...graph.relations].sort((a, b) =>
      cmp(a.relationType, b.relationType) ||
      cmp(a.from.nodeId, b.from.nodeId) ||
      cmp(a.to.documentId ?? '', b.to.documentId ?? '') ||
      cmp(a.to.nodeId, b.to.nodeId)
    )
    for (const rel of sortedRelations) {
      edges.push({
        document_id: documentId,
        kind: 'Relation',
        from: { document_id: rel.from.documentId ?? documentId, node_id: rel.from.nodeId },
        to: { document_id: rel.to.documentId ?? documentId, node_id: rel.to.nodeId },
        relation_type: rel.relationType,
        state: null,
        cross_wiki: false
      })
    }
    if (wireNodes.length > limitValue('MAX_NODES_PER_GRAPH')) {
      return refuse('GraphTooLarge', gctx, { field: '/graph', detail: 'wire node count exceeds MAX_NODES_PER_GRAPH' })
    }
    if (edges.length > limitValue('MAX_EDGES_PER_GRAPH')) {
      return refuse('GraphTooLarge', gctx, { field: '/graph', detail: 'wire edge count exceeds MAX_EDGES_PER_GRAPH' })
    }
    const wire: GnosisGraphWire = { document_id: documentId, nodes: wireNodes, edges }
    if (Buffer.byteLength(canonicalJsonString(wire), 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', gctx, { field: '/graph', detail: 'wire payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    return ok(wire)
  } catch {
    return refuse('GraphInvalid', ctx, { field: '/graph', detail: 'encode failed' })
  }
}

export function decodeGnosisGraph(input: unknown): Outcome<SourceFileGraph> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected DecodeGraphInput object' })
    const c = checkClosed(input, ['documentId', 'graph', 'correlationId'], ['documentId', 'graph', 'correlationId'], ctx, '')
    if (!c.ok) return c
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId' })
    const gctx: CorrelationContext = { correlationId: corr.value }
    if (typeof input.documentId !== 'string' || input.documentId.length === 0 || input.documentId.length > 128) {
      return refuse('InvalidArgument', gctx, { field: '/documentId' })
    }
    const documentId = input.documentId
    if (!isPlainObject(input.graph)) return refuse('InvalidArgument', gctx, { field: '/graph' })
    const wire = input.graph
    const wc = checkClosed(wire, ['document_id', 'nodes', 'edges'], ['document_id', 'nodes', 'edges'], gctx, '/graph')
    if (!wc.ok) return wc
    if (wire.document_id !== documentId) return refuse('GraphInvalid', gctx, { field: '/graph/document_id', detail: 'wire document id mismatch' })
    if (!Array.isArray(wire.nodes) || !Array.isArray(wire.edges)) return refuse('InvalidArgument', gctx, { field: '/graph' })
    if (wire.nodes.length === 0) return refuse('GraphInvalid', gctx, { field: '/graph/nodes', detail: 'wire has no nodes' })
    if (wire.nodes.length > limitValue('MAX_NODES_PER_GRAPH')) {
      return refuse('GraphTooLarge', gctx, { field: '/graph/nodes', detail: 'node count exceeds MAX_NODES_PER_GRAPH' })
    }
    if (wire.edges.length > limitValue('MAX_EDGES_PER_GRAPH')) {
      return refuse('GraphTooLarge', gctx, { field: '/graph/edges', detail: 'edge count exceeds MAX_EDGES_PER_GRAPH' })
    }
    const wireNodes = new Map<string, GnosisWireNode>()
    for (let i = 0; i < wire.nodes.length; i += 1) {
      const raw = wire.nodes[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/nodes/${i}` })
      const nc = checkClosed(raw, ['document_id', 'node_id', 'kind', 'value', 'fact_key', 'target'],
        ['document_id', 'node_id', 'kind', 'value', 'fact_key', 'target'], gctx, `/graph/nodes/${i}`)
      if (!nc.ok) return nc
      if (raw.document_id !== documentId) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}/document_id` })
      if (typeof raw.node_id !== 'string' || !/^(?:f:root|[bldi]:[1-9][0-9]{0,8})$/.test(raw.node_id)) {
        return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}/node_id` })
      }
      if (wireNodes.has(raw.node_id)) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}/node_id`, detail: 'duplicate wire node' })
      if (raw.kind !== 'Content') {
        if (ONTOLOGY_NODE_TYPES.includes(raw.kind as string)) {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}/kind`, detail: 'custom ontology type is never node.kind' })
        }
        return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}/kind`, detail: 'node.kind must be built-in Content' })
      }
      if (typeof raw.value !== 'string') return refuse('InvalidArgument', gctx, { field: `/graph/nodes/${i}/value` })
      if (raw.fact_key !== null || raw.target !== null) {
        return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${i}`, detail: 'fact_key/target must be null' })
      }
      wireNodes.set(raw.node_id, raw as unknown as GnosisWireNode)
    }
    const allowedEdgeKinds = new Set([...STRUCTURAL_EDGES, 'Relation'])
    const edges: GnosisWireEdge[] = []
    for (let i = 0; i < wire.edges.length; i += 1) {
      const raw = wire.edges[i]
      if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/edges/${i}` })
      const ec = checkClosed(raw, ['document_id', 'kind', 'from', 'to', 'relation_type', 'state', 'cross_wiki'],
        ['document_id', 'kind', 'from', 'to'], gctx, `/graph/edges/${i}`)
      if (!ec.ok) return ec
      if (raw.document_id !== documentId) return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/document_id` })
      if (typeof raw.kind !== 'string' || !allowedEdgeKinds.has(raw.kind)) {
        if (ONTOLOGY_NODE_TYPES.includes(raw.kind as string) || REFERENCE_EDGES.includes(raw.kind as string)) {
          return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/kind`, detail: 'custom/ontology/reference edge kind not allowed here' })
        }
        return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/kind`, detail: 'unknown wire edge kind' })
      }
      const validCoord = (v: unknown, side: string): Outcome<{ document_id: string; node_id: string }> => {
        if (!isPlainObject(v)) return refuse('InvalidArgument', gctx, { field: `/graph/edges/${i}/${side}` })
        const cc = checkClosed(v, ['document_id', 'node_id'], ['document_id', 'node_id'], gctx, `/graph/edges/${i}/${side}`)
        if (!cc.ok) return cc
        if (typeof v.document_id !== 'string' || v.document_id.length === 0 || v.document_id.length > 128) {
          return refuse('InvalidArgument', gctx, { field: `/graph/edges/${i}/${side}/document_id` })
        }
        if (typeof v.node_id !== 'string' || v.node_id.length === 0 || v.node_id.length > 128) {
          return refuse('InvalidArgument', gctx, { field: `/graph/edges/${i}/${side}/node_id` })
        }
        return ok({ document_id: v.document_id, node_id: v.node_id })
      }
      const from = validCoord(raw.from, 'from')
      if (!from.ok) return from
      const to = validCoord(raw.to, 'to')
      if (!to.ok) return to
      if (raw.kind === 'Relation') {
        if (typeof raw.relation_type !== 'string' || !RELATION_TYPES.includes(raw.relation_type)) {
          return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/relation_type`, detail: 'invalid relation_type' })
        }
        if (raw.state !== undefined && raw.state !== null) return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/state` })
        if (raw.cross_wiki !== undefined && raw.cross_wiki !== false) return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}/cross_wiki` })
        edges.push({
          document_id: documentId,
          kind: 'Relation',
          from: from.value,
          to: to.value,
          relation_type: raw.relation_type,
          state: null,
          cross_wiki: false
        })
      } else {
        if (raw.relation_type !== undefined || raw.state !== undefined || raw.cross_wiki !== undefined) {
          return refuse('GraphInvalid', gctx, { field: `/graph/edges/${i}`, detail: 'relation fields only allowed on Relation edges' })
        }
        edges.push({ document_id: documentId, kind: raw.kind, from: from.value, to: to.value })
      }
    }
    const heads = edges.filter((e) => e.kind === 'DocHead')
    const ends = edges.filter((e) => e.kind === 'DocEnd')
    if (heads.length !== 1 || ends.length !== 1) {
      return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'exactly one DocHead and one DocEnd required' })
    }
    if (heads[0]!.from.node_id !== 'ROOT' || heads[0]!.from.document_id !== documentId) {
      return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocHead must originate at ROOT sentinel' })
    }
    if (ends[0]!.to.node_id !== 'END' || ends[0]!.to.document_id !== documentId) {
      return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocEnd must target END sentinel' })
    }
    for (const e of edges) {
      if (e.kind === 'DocChild' || e.kind === 'NextSection') {
        if (e.from.document_id !== documentId || e.to.document_id !== documentId) {
          return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'structural edge document id mismatch' })
        }
      }
    }
    const rootNode = wireNodes.get('f:root')
    if (!rootNode) return refuse('GraphInvalid', gctx, { field: '/graph/nodes', detail: 'missing f:root' })
    const parsedRoot = parseStructuredValue(rootNode.value, gctx)
    if (!parsedRoot.ok) return refuse(parsedRoot.refusal.name, gctx, { field: '/graph/nodes/f:root/value', detail: parsedRoot.refusal.detail })
    if (!isPlainObject(parsedRoot.value) || (parsedRoot.value.kind !== 'file' && parsedRoot.value.kind !== 'project')) {
      return refuse('GraphInvalid', gctx, { field: '/graph/nodes/f:root/value', detail: 'invalid root value' })
    }
    if (parsedRoot.value.schema !== CODE_GRAPH_SCHEMA) {
      return refuse('SchemaMismatch', gctx, { subject: CODE_GRAPH_SCHEMA, field: 'schema' })
    }
    if (parsedRoot.value.kind === 'project') {
      if (wireNodes.size !== 1 || edges.length !== 2 || edges.some((e) => e.kind !== 'DocHead' && e.kind !== 'DocEnd')) {
        return refuse('GraphInvalid', gctx, { field: '/graph/nodes', detail: 'project-manifest wire must be single node plus sentinels' })
      }
      if (heads[0]!.to.node_id !== 'f:root' || ends[0]!.from.node_id !== 'f:root') {
        return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'project-manifest sentinels must bracket f:root' })
      }
      const graphRaw = {
        schema: CODE_GRAPH_SCHEMA,
        documentType: 'project-manifest',
        file: { path: 'project-manifest', language: 'project-manifest', contentHash: '0'.repeat(64), finalNewline: false, lineCount: 0, originalEol: 'lf', adapterVersion: 'project-manifest' },
        root: { id: 'f:root', value: parsedRoot.value },
        blocks: [], lines: [], declarations: [], invocations: [], relations: []
      }
      const validated = validateGraph({ graph: graphRaw, correlationId: corr.value })
      if (!validated.ok) return validated
      return ok(validated.value.graph)
    }
    const childParent = new Map<string, string>()
    const nextMap = new Map<string, string>()
    for (const e of edges) {
      if (e.kind === 'DocChild') {
        if (!wireNodes.has(e.from.node_id) || !wireNodes.has(e.to.node_id)) {
          return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocChild endpoint missing' })
        }
        if (e.to.node_id === 'f:root' || e.from.node_id === 'ROOT' || e.from.node_id === 'END' || e.to.node_id === 'END') {
          return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'invalid DocChild endpoint/sentinel' })
        }
        if (childParent.has(e.to.node_id)) {
          return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'node has multiple DocChild parents' })
        }
        childParent.set(e.to.node_id, e.from.node_id)
      } else if (e.kind === 'NextSection') {
        if (!wireNodes.has(e.from.node_id) || !wireNodes.has(e.to.node_id)) {
          return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'NextSection endpoint missing' })
        }
        if (nextMap.has(e.from.node_id)) return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'duplicate NextSection' })
        nextMap.set(e.from.node_id, e.to.node_id)
      }
    }
    const first = heads[0]!.to.node_id
    if (!wireNodes.has(first)) return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocHead target missing' })
    const chain: string[] = []
    const seenChain = new Set<string>()
    let cur: string | undefined = first
    while (cur !== undefined) {
      if (seenChain.has(cur) || !wireNodes.has(cur)) return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'NextSection chain invalid' })
      seenChain.add(cur)
      chain.push(cur)
      cur = nextMap.get(cur)
    }
    if (chain.length !== wireNodes.size) return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'NextSection chain does not cover all nodes' })
    if (chain[0] !== 'f:root' || heads[0]!.to.node_id !== 'f:root') {
      return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocHead must target f:root first node' })
    }
    if (ends[0]!.from.node_id !== chain[chain.length - 1] || ends[0]!.from.document_id !== documentId) {
      return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'DocEnd must originate at last chain node' })
    }
    const parseNodeJson = (nodeId: string): Outcome<Record<string, unknown>> => {
      const node = wireNodes.get(nodeId)!
      const parsed = parseStructuredValue(node.value, gctx)
      if (!parsed.ok) return refuse(parsed.refusal.name, gctx, { field: `/graph/nodes/${nodeId}/value` })
      if (!isPlainObject(parsed.value)) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value` })
      return ok(parsed.value)
    }
    const blocks: BlockNode[] = []
    const lines: LineNode[] = []
    const declarations: DeclarationNode[] = []
    const invocations: InvocationNode[] = []
    let lineNumber = 0
    for (const nodeId of chain) {
      if (nodeId === 'f:root') continue
      const node = wireNodes.get(nodeId)!
      const parent = childParent.get(nodeId)
      if (!parent) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}`, detail: 'node missing DocChild parent' })
      if (nodeId.startsWith('b:')) {
        const v = parseNodeJson(nodeId)
        if (!v.ok) return v
        if (v.value.kind !== 'block' || typeof v.value.blockKind !== 'string' || !Number.isInteger(v.value.startLine) ||
            !Number.isInteger(v.value.endLine) || !Number.isInteger(v.value.ordinalInParent)) {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value` })
        }
        blocks.push({
          id: nodeId,
          parentId: parent,
          blockKind: v.value.blockKind,
          ...(typeof v.value.name === 'string' ? { name: v.value.name } : {}),
          startLine: v.value.startLine as number,
          endLine: v.value.endLine as number,
          ordinalInParent: v.value.ordinalInParent as number
        })
      } else if (nodeId.startsWith('l:')) {
        if (parent !== 'f:root' && !parent.startsWith('b:')) {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}`, detail: 'line parent must be block or root' })
        }
        lineNumber += 1
        lines.push({ id: nodeId, line: lineNumber, text: node.value, parentBlockId: parent === 'f:root' ? null : parent })
      } else if (nodeId.startsWith('d:')) {
        if (!parent.startsWith('l:')) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}`, detail: 'declaration parent must be line' })
        const v = parseNodeJson(nodeId)
        if (!v.ok) return v
        if (v.value.kind !== 'declaration' || typeof v.value.declarationKind !== 'string' || typeof v.value.name !== 'string' ||
            typeof v.value.symbolId !== 'string' || typeof v.value.scopeBlockId !== 'string' || !Number.isInteger(v.value.line) ||
            !Number.isInteger(v.value.column) || !Number.isInteger(v.value.endColumn) || typeof v.value.exported !== 'boolean') {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value` })
        }
        const declValAllowed = new Set(['kind', 'declarationKind', 'name', 'symbolId', 'scopeBlockId', 'line', 'column', 'endColumn', 'exported', 'moduleSpecifier', 'importedName', 'importedColumn', 'importedEndColumn'])
        for (const k of Object.keys(v.value)) {
          if (!declValAllowed.has(k)) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value/${k}` })
        }
        if (v.value.moduleSpecifier !== undefined && typeof v.value.moduleSpecifier !== 'string') {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value/moduleSpecifier` })
        }
        declarations.push({
          id: nodeId,
          parentLine: parent,
          declarationKind: v.value.declarationKind,
          name: v.value.name,
          symbolId: v.value.symbolId,
          scopeBlockId: v.value.scopeBlockId,
          line: v.value.line as number,
          column: v.value.column as number,
          endColumn: v.value.endColumn as number,
          exported: v.value.exported,
          ...(typeof v.value.moduleSpecifier === 'string' ? { moduleSpecifier: v.value.moduleSpecifier } : {}),
          ...(typeof v.value.importedName === 'string' ? { importedName: v.value.importedName, importedColumn: v.value.importedColumn as number, importedEndColumn: v.value.importedEndColumn as number } : {})
        })
      } else if (nodeId.startsWith('i:')) {
        if (!parent.startsWith('l:')) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}`, detail: 'invocation parent must be line' })
        const v = parseNodeJson(nodeId)
        if (!v.ok) return v
        if (v.value.kind !== 'invocation' || typeof v.value.invocationKind !== 'string' || typeof v.value.name !== 'string' ||
            typeof v.value.scopeBlockId !== 'string' || !Number.isInteger(v.value.line) || !Number.isInteger(v.value.column) ||
            !Number.isInteger(v.value.endColumn) || typeof v.value.resolution !== 'string') {
          return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value` })
        }
        const target = v.value.target
        if (target !== null) {
          if (!isPlainObject(target)) return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value/target` })
          const tc = checkClosed(target, ['documentId', 'nodeId', 'symbolId'], ['documentId', 'nodeId', 'symbolId'], gctx, `/graph/nodes/${nodeId}/value/target`)
          if (!tc.ok) return refuse('GraphInvalid', gctx, { field: tc.refusal.field ?? `/graph/nodes/${nodeId}/value/target` })
          if (target.documentId !== null && (typeof target.documentId !== 'string' || target.documentId.length === 0 || target.documentId.length > 128)) {
            return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value/target/documentId` })
          }
          if (typeof target.nodeId !== 'string' || typeof target.symbolId !== 'string') {
            return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}/value/target` })
          }
        }
        invocations.push({
          id: nodeId,
          parentLine: parent,
          invocationKind: v.value.invocationKind,
          name: v.value.name,
          scopeBlockId: v.value.scopeBlockId,
          line: v.value.line as number,
          column: v.value.column as number,
          endColumn: v.value.endColumn as number,
          resolution: v.value.resolution as InvocationNode['resolution'],
          target: target === null ? null : {
            documentId: (target.documentId as string | null) ?? null,
            nodeId: target.nodeId as string,
            symbolId: target.symbolId as string
          }
        })
      } else {
        return refuse('GraphInvalid', gctx, { field: `/graph/nodes/${nodeId}`, detail: 'unknown node id prefix' })
      }
    }
    const relations: CodeRelation[] = []
    for (const e of edges) {
      if (e.kind !== 'Relation') continue
      if (e.from.node_id === 'ROOT' || e.from.node_id === 'END' || e.to.node_id === 'ROOT' || e.to.node_id === 'END') {
        return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'Relation endpoint cannot be a sentinel' })
      }
      if (typeof e.relation_type !== 'string') return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'Relation missing relation_type' })
      const fromDoc = e.from.document_id === documentId ? null : e.from.document_id
      const toDocRaw = e.to.document_id === documentId ? null : e.to.document_id
      const local = fromDoc === null && toDocRaw === null
      if (!local && toDocRaw === null) {
        return refuse('GraphInvalid', gctx, { field: '/graph/edges', detail: 'cross-file relation target missing external document' })
      }
      relations.push({
        from: { documentId: fromDoc, nodeId: e.from.node_id },
        to: { documentId: toDocRaw, nodeId: e.to.node_id },
        relationType: e.relation_type,
        resolution: local ? 'local' : 'cross-file'
      })
    }
    const file = parsedRoot.value
    const graphRaw = {
      schema: CODE_GRAPH_SCHEMA,
      documentType: 'source-file',
      file: {
        path: file.path,
        language: file.language,
        contentHash: file.contentHash,
        finalNewline: file.finalNewline,
        lineCount: file.lineCount,
        originalEol: file.originalEol,
        adapterVersion: file.adapterVersion
      },
      root: { id: 'f:root', value: parsedRoot.value },
      blocks,
      lines,
      declarations,
      invocations,
      relations
    }
    const validated = validateGraph({ graph: graphRaw, correlationId: corr.value })
    if (!validated.ok) return validated
    return ok(validated.value.graph)
  } catch {
    return refuse('GraphInvalid', ctx, { field: '/graph', detail: 'decode failed' })
  }
}
