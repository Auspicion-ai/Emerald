import { createHash } from 'node:crypto'
import { limitValue } from '../shared/emerald/canonical.js'
import { canonicalJsonString } from '../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import {
  BLOCK_KINDS,
  CODE_GRAPH_SCHEMA,
  DECLARATION_KINDS,
  DOCUMENT_TYPES,
  INVOCATION_KINDS,
  RELATION_TYPES,
  type BlockNode,
  type CodeRelation,
  type DeclarationNode,
  type FileMeta,
  type FileRootNode,
  type InvocationNode,
  type LineNode,
  type ProjectManifestFile,
  type ProjectRootPayload,
  type SourceFileGraph,
  type ValidatedGraph
} from './schema.js'

const NODE_ID_RE = /^(?:f:root|[bldi]:[1-9][0-9]{0,8})$/
const LOCAL_ID_RE = /^[1-9][0-9]{0,8}$/
const SYMBOL_ID_RE = /^sym:(?:[1-9][0-9]{0,8})$/

function closed(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  ctx: CorrelationContext,
  prefix: string
): Outcome<true> {
  const set = new Set(allowed)
  for (const k of Object.keys(obj)) {
    if (!set.has(k)) return refuse('UnknownField', ctx, { field: `${prefix}/${k}`, detail: 'unrecognized field' })
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k) || obj[k] === undefined) {
      return refuse('MissingField', ctx, { field: `${prefix}/${k}`, detail: 'required field missing' })
    }
  }
  return ok(true)
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v)
}

function localNumber(id: string): number {
  return Number(id.slice(id.indexOf(':') + 1))
}

function sortBlocks(blocks: readonly BlockNode[]): BlockNode[] {
  return [...blocks].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine || localNumber(a.id) - localNumber(b.id))
}

function sortLines(lines: readonly LineNode[]): LineNode[] {
  return [...lines].sort((a, b) => a.line - b.line)
}

function sortDeclarations(decls: readonly DeclarationNode[]): DeclarationNode[] {
  return [...decls].sort((a, b) => a.line - b.line || a.column - b.column || localNumber(a.id) - localNumber(b.id))
}

function sortInvocations(invs: readonly InvocationNode[]): InvocationNode[] {
  return [...invs].sort((a, b) => a.line - b.line || a.column - b.column || localNumber(a.id) - localNumber(b.id))
}

function cmp(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0 }
function sortRelations(rels: readonly CodeRelation[]): CodeRelation[] {
  return [...rels].sort((a, b) =>
    cmp(a.relationType, b.relationType) ||
    cmp(a.from.documentId ?? '', b.from.documentId ?? '') ||
    cmp(a.from.nodeId, b.from.nodeId) ||
    cmp(a.to.documentId ?? '', b.to.documentId ?? '') ||
    cmp(a.to.nodeId, b.to.nodeId)
  )
}

function normalizeRelationRef(v: unknown, ctx: CorrelationContext, field: string): Outcome<{ documentId: string | null; nodeId: string }> {
  if (!isPlainObject(v)) return refuse('InvalidArgument', ctx, { field, detail: 'expected node ref object' })
  const c = closed(v, ['documentId', 'nodeId'], ['documentId', 'nodeId'], ctx, field)
  if (!c.ok) return c
  if (v.documentId !== null && (typeof v.documentId !== 'string' || v.documentId.length === 0 || v.documentId.length > 128)) {
    return refuse('InvalidArgument', ctx, { field: `${field}/documentId` })
  }
  if (typeof v.nodeId !== 'string' || !NODE_ID_RE.test(v.nodeId)) {
    return refuse('InvalidArgument', ctx, { field: `${field}/nodeId` })
  }
  return ok({ documentId: v.documentId as string | null, nodeId: v.nodeId })
}

export function validateGraph(input: unknown): Outcome<ValidatedGraph> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected ValidateGraphInput object' })
  const c = closed(input, ['graph', 'correlationId', 'fault'], ['graph', 'correlationId'], ctx, '')
  if (!c.ok) return c
  if (input.fault !== undefined && typeof input.fault !== 'function') return refuse('InvalidArgument', ctx, { field: '/fault' })
  const corr = validateId('correlation', input.correlationId, ctx)
  if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId', detail: corr.refusal.detail ?? 'invalid correlationId' })
  const graphRaw = input.graph
  if (!isPlainObject(graphRaw)) return refuse('InvalidArgument', ctx, { field: '/graph', detail: 'expected graph object' })
  const gctx: CorrelationContext = { correlationId: input.correlationId as string }
  if (typeof input.fault === 'function' && input.fault('graph.validate', { correlationId: corr.value, operation: 'validateGraph' })) {
    return refuse('GraphInvalid', gctx, { field: '/graph', detail: 'graph validate fault injected' })
  }
  const graphKeys = ['schema', 'documentType', 'file', 'root', 'blocks', 'lines', 'declarations', 'invocations', 'relations']
  const gc = closed(graphRaw, graphKeys, graphKeys, gctx, '/graph')
  if (!gc.ok) return gc
  if (graphRaw.schema !== CODE_GRAPH_SCHEMA) {
    return refuse('SchemaMismatch', gctx, { subject: 'emerald-code-graph/1', field: 'schema', detail: 'unsupported graph schema' })
  }
  if (typeof graphRaw.documentType !== 'string' || !DOCUMENT_TYPES.includes(graphRaw.documentType as never)) {
    return refuse('GraphInvalid', gctx, { field: '/graph/documentType' })
  }
  if (graphRaw.documentType === 'project-manifest') {
    return validateProjectManifestGraph(graphRaw, gctx)
  }
  if (!isPlainObject(graphRaw.file)) return refuse('InvalidArgument', gctx, { field: '/graph/file' })
  const fileRaw = graphRaw.file
  const fc = closed(fileRaw, ['path', 'language', 'contentHash', 'finalNewline', 'lineCount', 'originalEol', 'adapterVersion'],
    ['path', 'language', 'contentHash', 'finalNewline', 'lineCount', 'originalEol', 'adapterVersion'], gctx, '/graph/file')
  if (!fc.ok) return fc
  const pathCheck = validateProjectPath(fileRaw.path, gctx)
  if (!pathCheck.ok) return refuse(pathCheck.refusal.name, gctx, { field: '/graph/file/path', detail: pathCheck.refusal.detail ?? 'invalid path' })
  if (typeof fileRaw.language !== 'string' || fileRaw.language.length === 0 || fileRaw.language.length > 32) {
    return refuse('InvalidArgument', gctx, { field: '/graph/file/language' })
  }
  if (typeof fileRaw.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(fileRaw.contentHash)) {
    return refuse('InvalidArgument', gctx, { field: '/graph/file/contentHash' })
  }
  if (typeof fileRaw.finalNewline !== 'boolean') return refuse('InvalidArgument', gctx, { field: '/graph/file/finalNewline' })
  if (!isInt(fileRaw.lineCount) || fileRaw.lineCount < 0) return refuse('InvalidArgument', gctx, { field: '/graph/file/lineCount' })
  if (fileRaw.originalEol !== 'lf' && fileRaw.originalEol !== 'crlf') return refuse('GraphInvalid', gctx, { field: '/graph/file/originalEol' })
  if (typeof fileRaw.adapterVersion !== 'string' || fileRaw.adapterVersion.length === 0 || fileRaw.adapterVersion.length > 64) {
    return refuse('InvalidArgument', gctx, { field: '/graph/file/adapterVersion' })
  }
  if (!isPlainObject(graphRaw.root)) return refuse('InvalidArgument', gctx, { field: '/graph/root' })
  const rootRaw = graphRaw.root
  const rootClosed = closed(rootRaw, ['id', 'value'], ['id', 'value'], gctx, '/graph/root')
  if (!rootClosed.ok) return rootClosed
  if (rootRaw.id !== 'f:root') return refuse('GraphInvalid', gctx, { field: '/graph/root/id', detail: 'root id must be f:root' })
  if (!isPlainObject(rootRaw.value)) return refuse('InvalidArgument', gctx, { field: '/graph/root/value' })
  const rootVal = rootRaw.value
  const rootKeys = ['kind', 'schema', 'path', 'language', 'finalNewline', 'lineCount', 'contentHash', 'blockCount', 'nextLocalId', 'originalEol', 'adapterVersion']
  const rc = closed(rootVal, rootKeys, rootKeys, gctx, '/graph/root/value')
  if (!rc.ok) return rc
  if (rootVal.kind !== 'file' || rootVal.schema !== CODE_GRAPH_SCHEMA) {
    return refuse(rootVal.schema !== CODE_GRAPH_SCHEMA ? 'SchemaMismatch' : 'GraphInvalid', gctx, { field: '/graph/root/value/schema' })
  }
  if (rootVal.path !== fileRaw.path || rootVal.language !== fileRaw.language || rootVal.contentHash !== fileRaw.contentHash ||
      rootVal.finalNewline !== fileRaw.finalNewline || rootVal.originalEol !== fileRaw.originalEol || rootVal.adapterVersion !== fileRaw.adapterVersion) {
    return refuse('GraphInvalid', gctx, { field: '/graph/root/value', detail: 'root metadata must match file metadata' })
  }
  if (!isInt(rootVal.lineCount) || rootVal.lineCount < 0) return refuse('InvalidArgument', gctx, { field: '/graph/root/value/lineCount' })
  if (!isInt(rootVal.blockCount) || rootVal.blockCount < 0) return refuse('InvalidArgument', gctx, { field: '/graph/root/value/blockCount' })
  if (!isInt(rootVal.nextLocalId) || rootVal.nextLocalId < 1) return refuse('InvalidArgument', gctx, { field: '/graph/root/value/nextLocalId' })
  if (!Array.isArray(graphRaw.blocks) || !Array.isArray(graphRaw.lines) || !Array.isArray(graphRaw.declarations) ||
      !Array.isArray(graphRaw.invocations) || !Array.isArray(graphRaw.relations)) {
    return refuse('InvalidArgument', gctx, { field: '/graph', detail: 'graph arrays are required' })
  }
  if (graphRaw.lines.length > limitValue('MAX_SOURCE_FILE_LINES')) {
    return refuse('OversizeInput', gctx, { field: '/graph/lines', detail: 'lines exceeds MAX_SOURCE_FILE_LINES' })
  }
  if (graphRaw.blocks.length > limitValue('MAX_BLOCKS_PER_FILE')) {
    return refuse('OversizeInput', gctx, { field: '/graph/blocks', detail: 'blocks exceeds MAX_BLOCKS_PER_FILE' })
  }
  if (rootVal.lineCount !== graphRaw.lines.length || fileRaw.lineCount !== graphRaw.lines.length) {
    return refuse('GraphInvalid', gctx, { field: '/graph/root/value/lineCount', detail: 'lineCount does not match lines' })
  }
  if (fileRaw.finalNewline === true && graphRaw.lines.length === 0) {
    return refuse('GraphInvalid', gctx, { field: '/graph/file/finalNewline', detail: 'finalNewline true requires at least one line' })
  }
  if (rootVal.blockCount !== graphRaw.blocks.length) {
    return refuse('GraphInvalid', gctx, { field: '/graph/root/value/blockCount', detail: 'blockCount does not match blocks' })
  }
  if (graphRaw.relations.length > limitValue('MAX_EDGES_PER_GRAPH')) {
    return refuse('GraphTooLarge', gctx, { field: '/graph/relations', detail: 'relations exceeds MAX_EDGES_PER_GRAPH' })
  }
  const totalNodes = 1 + graphRaw.blocks.length + graphRaw.lines.length + graphRaw.declarations.length + graphRaw.invocations.length
  if (totalNodes > limitValue('MAX_NODES_PER_GRAPH')) {
    return refuse('GraphTooLarge', gctx, { field: '/graph', detail: 'node count exceeds MAX_NODES_PER_GRAPH' })
  }

  const ids = new Set<string>(['f:root'])
  let maxLocal = 0
  const checkNodeId = (raw: unknown, kind: 'b' | 'l' | 'd' | 'i', field: string): Outcome<string> => {
    if (typeof raw !== 'string') return refuse('InvalidArgument', gctx, { field })
    const m = new RegExp(`^${kind}:([1-9][0-9]{0,8})$`).exec(raw)
    if (!m) return refuse('GraphInvalid', gctx, { field, detail: 'invalid node id' })
    if (ids.has(raw)) return refuse('GraphInvalid', gctx, { field, detail: 'duplicate node id' })
    const local = Number(m[1])
    if (!LOCAL_ID_RE.test(m[1]!)) return refuse('GraphInvalid', gctx, { field })
    ids.add(raw)
    maxLocal = Math.max(maxLocal, local)
    return ok(raw)
  }

  // Lines
  const lines: LineNode[] = []
  const lineById = new Map<string, LineNode>()
  for (let i = 0; i < graphRaw.lines.length; i += 1) {
    const raw = graphRaw.lines[i]
    if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/lines/${i}` })
    const lc = closed(raw, ['id', 'line', 'text', 'parentBlockId'], ['id', 'line', 'text', 'parentBlockId'], gctx, `/graph/lines/${i}`)
    if (!lc.ok) return lc
    const id = checkNodeId(raw.id, 'l', `/graph/lines/${i}/id`)
    if (!id.ok) return id
    if (!isInt(raw.line) || raw.line < 1) return refuse('InvalidArgument', gctx, { field: `/graph/lines/${i}/line` })
    if (typeof raw.text !== 'string') return refuse('InvalidArgument', gctx, { field: `/graph/lines/${i}/text` })
    if (raw.text.includes('\n') || raw.text.includes('\r')) {
      return refuse('GraphInvalid', gctx, { field: `/graph/lines/${i}/text`, detail: 'line text must not contain newline' })
    }
    if (Array.from(raw.text).length > limitValue('MAX_LINE_LENGTH_CHARS')) {
      return refuse('OversizeInput', gctx, { field: `/graph/lines/${i}/text`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
    }
    if (raw.parentBlockId !== null && typeof raw.parentBlockId !== 'string') {
      return refuse('InvalidArgument', gctx, { field: `/graph/lines/${i}/parentBlockId` })
    }
    const node: LineNode = { id: id.value, line: raw.line, text: raw.text, parentBlockId: (raw.parentBlockId as string | null) }
    lines.push(node)
    lineById.set(node.id, node)
  }
  lines.sort((a, b) => a.line - b.line)
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.line !== i + 1) return refuse('GraphInvalid', gctx, { field: '/graph/lines', detail: 'line numbers must be contiguous 1..N' })
  }
  const totalLineBytes = lines.reduce((sum, l) => sum + Buffer.byteLength(l.text, 'utf8'), 0)
  if (totalLineBytes > limitValue('MAX_SOURCE_FILE_BYTES')) {
    return refuse('OversizeInput', gctx, { field: '/graph/lines', detail: 'source bytes exceed MAX_SOURCE_FILE_BYTES' })
  }

  // Blocks
  const blocks: BlockNode[] = []
  const blockById = new Map<string, BlockNode>()
  for (let i = 0; i < graphRaw.blocks.length; i += 1) {
    const raw = graphRaw.blocks[i]
    if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/blocks/${i}` })
    const bc = closed(raw, ['id', 'parentId', 'blockKind', 'name', 'startLine', 'endLine', 'ordinalInParent'],
      ['id', 'parentId', 'blockKind', 'startLine', 'endLine', 'ordinalInParent'], gctx, `/graph/blocks/${i}`)
    if (!bc.ok) return bc
    const id = checkNodeId(raw.id, 'b', `/graph/blocks/${i}/id`)
    if (!id.ok) return id
    if (typeof raw.parentId !== 'string') return refuse('InvalidArgument', gctx, { field: `/graph/blocks/${i}/parentId` })
    if (typeof raw.blockKind !== 'string' || !BLOCK_KINDS.includes(raw.blockKind)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${i}/blockKind` })
    }
    if (raw.name !== undefined && (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 128)) {
      return refuse('InvalidArgument', gctx, { field: `/graph/blocks/${i}/name` })
    }
    if (lines.length === 0 || !isInt(raw.startLine) || !isInt(raw.endLine) || raw.startLine < 1 || raw.endLine < raw.startLine || raw.endLine > lines.length) {
      return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${i}`, detail: 'invalid block range' })
    }
    if (!isInt(raw.ordinalInParent) || raw.ordinalInParent < 0) {
      return refuse('InvalidArgument', gctx, { field: `/graph/blocks/${i}/ordinalInParent` })
    }
    const node: BlockNode = {
      id: id.value,
      parentId: raw.parentId,
      blockKind: raw.blockKind,
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      startLine: raw.startLine,
      endLine: raw.endLine,
      ordinalInParent: raw.ordinalInParent
    }
    blocks.push(node)
    blockById.set(node.id, node)
  }
  // Validate block parents/ranges/overlap/depth
  const childrenByParent = new Map<string, BlockNode[]>()
  for (const b of blocks) {
    if (b.parentId !== 'f:root' && !blockById.has(b.parentId)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${b.id}/parentId`, detail: 'missing or cyclic block parent' })
    }
    if (b.parentId === b.id) return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${b.id}/parentId`, detail: 'self-parent block' })
    const list = childrenByParent.get(b.parentId) ?? []
    list.push(b)
    childrenByParent.set(b.parentId, list)
  }
  const depthOf = (b: BlockNode, seen: Set<string>): number => {
    if (b.parentId === 'f:root') return 1
    if (seen.has(b.id)) return Number.POSITIVE_INFINITY
    seen.add(b.id)
    const parent = blockById.get(b.parentId)
    if (!parent) return Number.POSITIVE_INFINITY
    return 1 + depthOf(parent, seen)
  }
  for (const b of blocks) {
    const depth = depthOf(b, new Set())
    if (!Number.isFinite(depth) || depth > limitValue('MAX_BLOCK_DEPTH')) {
      return refuse('OversizeInput', gctx, { field: `/graph/blocks/${b.id}`, detail: 'block depth exceeds MAX_BLOCK_DEPTH' })
    }
    if (b.parentId !== 'f:root') {
      const parent = blockById.get(b.parentId)!
      if (b.startLine < parent.startLine || b.endLine > parent.endLine) {
        return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${b.id}`, detail: 'child block range outside parent' })
      }
    }
  }
  for (const [, siblings] of childrenByParent) {
    const sorted = sortBlocks(siblings)
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]!.startLine <= sorted[i - 1]!.endLine) {
        return refuse('GraphInvalid', gctx, { field: `/graph/blocks/${sorted[i]!.id}`, detail: 'overlapping sibling blocks' })
      }
    }
    const ordinals = siblings.map((b) => b.ordinalInParent).sort((a, b) => a - b)
    for (let i = 0; i < ordinals.length; i += 1) {
      if (ordinals[i] !== i) return refuse('GraphInvalid', gctx, { field: '/graph/blocks', detail: 'sibling ordinalInParent must be sequential' })
    }
  }
  // Lines ownership: innermost containing block or null
  for (const l of lines) {
    const containing = blocks
      .filter((b) => b.startLine <= l.line && l.line <= b.endLine)
      .sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine) || localNumber(b.id) - localNumber(a.id))
    const innermost = containing[0]?.id ?? null
    if (l.parentBlockId !== innermost) {
      return refuse('GraphInvalid', gctx, { field: `/graph/lines/${l.line}/parentBlockId`, detail: 'line parent must be innermost containing block or null' })
    }
  }

  const ancestorIds = (blockId: string | null): Set<string> => {
    const out = new Set<string>()
    let cur = blockId
    while (cur !== null) {
      out.add(cur)
      if (cur === 'f:root') break
      const b = blockById.get(cur)
      cur = b ? b.parentId : null
    }
    out.add('f:root')
    return out
  }

  // Declarations
  const declarations: DeclarationNode[] = []
  const symbolIds = new Set<string>()
  const declById = new Map<string, DeclarationNode>()
  for (let i = 0; i < graphRaw.declarations.length; i += 1) {
    const raw = graphRaw.declarations[i]
    if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}` })
    const dc = closed(raw,
      ['id', 'parentLine', 'declarationKind', 'name', 'symbolId', 'scopeBlockId', 'line', 'column', 'endColumn', 'exported', 'moduleSpecifier', 'importedName', 'importedColumn', 'importedEndColumn'],
      ['id', 'parentLine', 'declarationKind', 'name', 'symbolId', 'scopeBlockId', 'line', 'column', 'endColumn', 'exported'],
      gctx, `/graph/declarations/${i}`)
    if (!dc.ok) return dc
    const id = checkNodeId(raw.id, 'd', `/graph/declarations/${i}/id`)
    if (!id.ok) return id
    if (typeof raw.parentLine !== 'string' || !lineById.has(raw.parentLine)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/parentLine`, detail: 'missing declaration parent line' })
    }
    if (typeof raw.declarationKind !== 'string' || !DECLARATION_KINDS.includes(raw.declarationKind)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/declarationKind` })
    }
    if (raw.moduleSpecifier !== undefined) {
      if (raw.declarationKind !== 'import') return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/moduleSpecifier`, detail: 'moduleSpecifier only allowed on import declarations' })
      if (typeof raw.moduleSpecifier !== 'string' || raw.moduleSpecifier.length === 0 || raw.moduleSpecifier.length > limitValue('MAX_PATH_CHARS') || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(raw.moduleSpecifier)) {
        return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/moduleSpecifier` })
      }
    }
    if (raw.declarationKind === 'import' && typeof raw.moduleSpecifier !== 'string') {
      return refuse('MissingField', gctx, { field: `/graph/declarations/${i}/moduleSpecifier`, detail: 'import declaration requires moduleSpecifier' })
    }
    if (raw.importedName !== undefined) {
      if (raw.declarationKind !== 'import') return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/importedName`, detail: 'importedName only allowed on import declarations' })
      if (typeof raw.importedName !== 'string' || raw.importedName.length === 0 || raw.importedName.length > 128) {
        return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/importedName` })
      }
      if (!isInt(raw.importedColumn) || raw.importedColumn < 1 || !isInt(raw.importedEndColumn) || raw.importedEndColumn < raw.importedColumn + 1) {
        return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/importedColumn` })
      }
    }
    if (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 128) {
      return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/name` })
    }
    if (typeof raw.symbolId !== 'string' || !SYMBOL_ID_RE.test(raw.symbolId)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/symbolId` })
    }
    if (symbolIds.has(raw.symbolId)) return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/symbolId`, detail: 'duplicate symbol id' })
    symbolIds.add(raw.symbolId)
    maxLocal = Math.max(maxLocal, Number(raw.symbolId.slice(4)))
    if (typeof raw.scopeBlockId !== 'string' || (raw.scopeBlockId !== 'f:root' && !blockById.has(raw.scopeBlockId))) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/scopeBlockId` })
    }
    if (!isInt(raw.line) || !isInt(raw.column) || !isInt(raw.endColumn)) {
      return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/line` })
    }
    const parentLine = lineById.get(raw.parentLine)!
    if (parentLine.line !== raw.line) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/line`, detail: 'declaration line mismatch' })
    }
    if (!ancestorIds(parentLine.parentBlockId).has(raw.scopeBlockId)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/scopeBlockId`, detail: 'declaration scope not enclosing line' })
    }
    const lineLen = Array.from(parentLine.text).length
    if (raw.column < 1 || raw.endColumn < raw.column || raw.endColumn > lineLen + 1) {
      return refuse('GraphInvalid', gctx, { field: `/graph/declarations/${i}/column`, detail: 'invalid declaration column range' })
    }
    if (typeof raw.exported !== 'boolean') return refuse('InvalidArgument', gctx, { field: `/graph/declarations/${i}/exported` })
    const node: DeclarationNode = {
      id: id.value,
      parentLine: raw.parentLine,
      declarationKind: raw.declarationKind,
      name: raw.name,
      symbolId: raw.symbolId,
      scopeBlockId: raw.scopeBlockId,
      line: raw.line,
      column: raw.column,
      endColumn: raw.endColumn,
      exported: raw.exported,
      ...(typeof raw.moduleSpecifier === 'string' ? { moduleSpecifier: raw.moduleSpecifier } : {}),
      ...(typeof raw.importedName === 'string' ? { importedName: raw.importedName, importedColumn: raw.importedColumn as number, importedEndColumn: raw.importedEndColumn as number } : {})
    }
    declarations.push(node)
    declById.set(node.id, node)
  }

  // Invocations
  const invocations: InvocationNode[] = []
  for (let i = 0; i < graphRaw.invocations.length; i += 1) {
    const raw = graphRaw.invocations[i]
    if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}` })
    const ic = closed(raw,
      ['id', 'parentLine', 'invocationKind', 'name', 'scopeBlockId', 'line', 'column', 'endColumn', 'resolution', 'target'],
      ['id', 'parentLine', 'invocationKind', 'name', 'scopeBlockId', 'line', 'column', 'endColumn', 'resolution', 'target'],
      gctx, `/graph/invocations/${i}`)
    if (!ic.ok) return ic
    const id = checkNodeId(raw.id, 'i', `/graph/invocations/${i}/id`)
    if (!id.ok) return id
    if (typeof raw.parentLine !== 'string' || !lineById.has(raw.parentLine)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/parentLine` })
    }
    if (typeof raw.invocationKind !== 'string' || !INVOCATION_KINDS.includes(raw.invocationKind)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/invocationKind` })
    }
    if (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 128) {
      return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/name` })
    }
    if (typeof raw.scopeBlockId !== 'string' || (raw.scopeBlockId !== 'f:root' && !blockById.has(raw.scopeBlockId))) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/scopeBlockId` })
    }
    if (!isInt(raw.line) || !isInt(raw.column) || !isInt(raw.endColumn)) {
      return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/line` })
    }
    const parentLine = lineById.get(raw.parentLine)!
    if (parentLine.line !== raw.line) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/line`, detail: 'invocation line mismatch' })
    }
    if (!ancestorIds(parentLine.parentBlockId).has(raw.scopeBlockId)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/scopeBlockId`, detail: 'invocation scope not enclosing line' })
    }
    const lineLen = Array.from(parentLine.text).length
    if (raw.column < 1 || raw.endColumn < raw.column || raw.endColumn > lineLen + 1) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/column` })
    }
    if (raw.resolution !== 'resolved' && raw.resolution !== 'external' && raw.resolution !== 'unresolved') {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/resolution` })
    }
    let target: InvocationNode['target'] = null
    if (raw.target !== null) {
      if (!isPlainObject(raw.target)) return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/target` })
      const tc = closed(raw.target, ['documentId', 'nodeId', 'symbolId'], ['documentId', 'nodeId', 'symbolId'], gctx, `/graph/invocations/${i}/target`)
      if (!tc.ok) return tc
      if (raw.target.documentId !== null && (typeof raw.target.documentId !== 'string' || raw.target.documentId.length === 0 || raw.target.documentId.length > 128)) {
        return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/target/documentId` })
      }
      if (typeof raw.target.nodeId !== 'string' || !NODE_ID_RE.test(raw.target.nodeId)) {
        return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/target/nodeId` })
      }
      if (typeof raw.target.symbolId !== 'string' || !SYMBOL_ID_RE.test(raw.target.symbolId)) {
        return refuse('InvalidArgument', gctx, { field: `/graph/invocations/${i}/target/symbolId` })
      }
      if (raw.target.documentId === null) {
        if (!ids.has(raw.target.nodeId)) {
          return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/target/nodeId`, detail: 'missing target node' })
        }
        const targetNode = declById.get(raw.target.nodeId)
        if (!targetNode || targetNode.symbolId !== raw.target.symbolId) {
          return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/target/symbolId`, detail: 'target symbol mismatch' })
        }
      }
      target = { documentId: raw.target.documentId as string | null, nodeId: raw.target.nodeId, symbolId: raw.target.symbolId }
    }
    if ((raw.resolution === 'unresolved' || raw.resolution === 'external') && target !== null) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/target`, detail: 'unresolved/external invocation requires target null' })
    }
    if (raw.resolution === 'resolved' && target === null) {
      return refuse('GraphInvalid', gctx, { field: `/graph/invocations/${i}/target`, detail: 'resolved invocation requires target' })
    }
    invocations.push({
      id: id.value,
      parentLine: raw.parentLine,
      invocationKind: raw.invocationKind,
      name: raw.name,
      scopeBlockId: raw.scopeBlockId,
      line: raw.line,
      column: raw.column,
      endColumn: raw.endColumn,
      resolution: raw.resolution,
      target
    })
  }

  // Relations
  const relations: CodeRelation[] = []
  for (let i = 0; i < graphRaw.relations.length; i += 1) {
    const raw = graphRaw.relations[i]
    if (!isPlainObject(raw)) return refuse('InvalidArgument', gctx, { field: `/graph/relations/${i}` })
    const relc = closed(raw, ['from', 'to', 'relationType', 'resolution'], ['from', 'to', 'relationType', 'resolution'], gctx, `/graph/relations/${i}`)
    if (!relc.ok) return relc
    const from = normalizeRelationRef(raw.from, gctx, `/graph/relations/${i}/from`)
    if (!from.ok) return from
    const to = normalizeRelationRef(raw.to, gctx, `/graph/relations/${i}/to`)
    if (!to.ok) return to
    if (typeof raw.relationType !== 'string' || !RELATION_TYPES.includes(raw.relationType)) {
      return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}/relationType` })
    }
    if (raw.resolution !== 'local' && raw.resolution !== 'cross-file') {
      return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}/resolution` })
    }
    if (raw.resolution === 'local') {
      if (from.value.documentId !== null || to.value.documentId !== null) {
        return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}`, detail: 'local relation must not carry documentId' })
      }
      if (!ids.has(from.value.nodeId) || !ids.has(to.value.nodeId)) {
        return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}`, detail: 'relation endpoint does not exist' })
      }
    } else {
      if (from.value.documentId !== null) {
        return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}/from/documentId`, detail: 'cross-file relation source must be local (documentId null)' })
      }
      if (to.value.documentId === null || to.value.documentId.length === 0) {
        return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}/to/documentId`, detail: 'cross-file relation requires target documentId' })
      }
      if (!ids.has(from.value.nodeId)) {
        return refuse('GraphInvalid', gctx, { field: `/graph/relations/${i}/from/nodeId`, detail: 'relation source does not exist' })
      }
    }
    relations.push({ from: from.value, to: to.value, relationType: raw.relationType, resolution: raw.resolution })
  }

  if (maxLocal >= rootVal.nextLocalId) {
    return refuse('GraphInvalid', gctx, { field: '/graph/root/value/nextLocalId', detail: 'nextLocalId must exceed existing local ids' })
  }

  const file: FileMeta = {
    path: fileRaw.path as string,
    language: fileRaw.language as string,
    contentHash: fileRaw.contentHash as string,
    finalNewline: fileRaw.finalNewline as boolean,
    lineCount: fileRaw.lineCount as number,
    originalEol: fileRaw.originalEol as FileMeta['originalEol'],
    adapterVersion: fileRaw.adapterVersion as string
  }
  const root: FileRootNode = {
    id: 'f:root',
    value: {
      kind: 'file',
      schema: CODE_GRAPH_SCHEMA,
      path: file.path,
      language: file.language,
      finalNewline: file.finalNewline,
      lineCount: file.lineCount,
      contentHash: file.contentHash,
      blockCount: blocks.length,
      nextLocalId: rootVal.nextLocalId,
      originalEol: file.originalEol,
      adapterVersion: file.adapterVersion
    }
  }
  const normalized: SourceFileGraph = {
    schema: CODE_GRAPH_SCHEMA,
    documentType: graphRaw.documentType as SourceFileGraph['documentType'],
    file,
    root,
    blocks: sortBlocks(blocks),
    lines: sortLines(lines),
    declarations: sortDeclarations(declarations),
    invocations: sortInvocations(invocations),
    relations: sortRelations(relations)
  }
  let graphHash: string
  try {
    const canonical = canonicalJsonString(normalized)
    if (Buffer.byteLength(canonical, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', gctx, { field: '/graph', detail: 'graph payload exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    graphHash = createHash('sha256').update(canonical, 'utf8').digest('hex')
  } catch {
    return refuse('InvalidArgument', gctx, { field: '/graph', detail: 'graph contains non-canonical JSON value' })
  }
  return ok({ graph: normalized, graphHash, nodeCount: totalNodes, edgeCount: relations.length })
}


function validateProjectManifestGraph(graphRaw: Record<string, unknown>, ctx: CorrelationContext): Outcome<ValidatedGraph> {
  if (!isPlainObject(graphRaw.file)) return refuse('InvalidArgument', ctx, { field: '/graph/file', detail: 'project-manifest requires file metadata object' })
  const fileRaw = graphRaw.file
  const fileKeys = ['path', 'language', 'contentHash', 'finalNewline', 'lineCount', 'originalEol', 'adapterVersion']
  const fclose = closed(fileRaw, fileKeys, fileKeys, ctx, '/graph/file')
  if (!fclose.ok) return fclose
  const fpath = validateProjectPath(fileRaw.path, ctx)
  if (!fpath.ok) return refuse(fpath.refusal.name, ctx, { field: '/graph/file/path' })
  if (typeof fileRaw.language !== 'string' || fileRaw.language.length === 0 || fileRaw.language.length > 32) {
    return refuse('InvalidArgument', ctx, { field: '/graph/file/language' })
  }
  if (typeof fileRaw.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(fileRaw.contentHash)) {
    return refuse('InvalidArgument', ctx, { field: '/graph/file/contentHash' })
  }
  if (fileRaw.finalNewline !== false) return refuse('GraphInvalid', ctx, { field: '/graph/file/finalNewline', detail: 'project-manifest cannot set finalNewline' })
  if (fileRaw.lineCount !== 0) return refuse('GraphInvalid', ctx, { field: '/graph/file/lineCount', detail: 'project-manifest lineCount must be 0' })
  if (fileRaw.originalEol !== 'lf' && fileRaw.originalEol !== 'crlf') {
    return refuse('GraphInvalid', ctx, { field: '/graph/file/originalEol' })
  }
  if (typeof fileRaw.adapterVersion !== 'string' || fileRaw.adapterVersion.length === 0 || fileRaw.adapterVersion.length > 64) {
    return refuse('InvalidArgument', ctx, { field: '/graph/file/adapterVersion' })
  }
  if (!isPlainObject(graphRaw.root)) return refuse('InvalidArgument', ctx, { field: '/graph/root' })
  const rootRaw = graphRaw.root
  const rc = closed(rootRaw, ['id', 'value'], ['id', 'value'], ctx, '/graph/root')
  if (!rc.ok) return rc
  if (rootRaw.id !== 'f:root') return refuse('GraphInvalid', ctx, { field: '/graph/root/id' })
  if (!isPlainObject(rootRaw.value)) return refuse('InvalidArgument', ctx, { field: '/graph/root/value' })
  const v = rootRaw.value
  const keys = ['kind', 'schema', 'projectId', 'name', 'files']
  const vc = closed(v, keys, keys, ctx, '/graph/root/value')
  if (!vc.ok) return vc
  if (v.schema !== CODE_GRAPH_SCHEMA) return refuse('SchemaMismatch', ctx, { subject: CODE_GRAPH_SCHEMA, field: 'schema' })
  if (v.kind !== 'project') return refuse('GraphInvalid', ctx, { field: '/graph/root/value/kind' })
  const pid = validateId('project', v.projectId, ctx)
  if (!pid.ok) return refuse(pid.refusal.name, ctx, { field: '/graph/root/value/projectId' })
  if (typeof v.name !== 'string' || v.name.length === 0 || v.name.length > limitValue('MAX_PROJECT_NAME_CHARS')) {
    return refuse('InvalidArgument', ctx, { field: '/graph/root/value/name' })
  }
  if (!Array.isArray(v.files)) return refuse('InvalidArgument', ctx, { field: '/graph/root/value/files' })
  if (v.files.length > limitValue('MAX_PROJECT_FILES')) {
    return refuse('OversizeInput', ctx, { field: '/graph/root/value/files', detail: 'project files exceed MAX_PROJECT_FILES' })
  }
  const files: ProjectManifestFile[] = []
  const seenPaths = new Set<string>()
  const seenDocs = new Set<string>()
  for (let i = 0; i < v.files.length; i += 1) {
    const f = v.files[i]
    if (!isPlainObject(f)) return refuse('InvalidArgument', ctx, { field: `/graph/root/value/files/${i}` })
    const fc = closed(f, ['path', 'documentId', 'language', 'contentHash', 'revision'],
      ['path', 'documentId', 'language', 'contentHash', 'revision'], ctx, `/graph/root/value/files/${i}`)
    if (!fc.ok) return fc
    const p = validateProjectPath(f.path, ctx)
    if (!p.ok) return refuse(p.refusal.name, ctx, { field: `/graph/root/value/files/${i}/path` })
    if (seenPaths.has(p.value)) return refuse('GraphInvalid', ctx, { field: `/graph/root/value/files/${i}/path`, detail: 'duplicate manifest file path' })
    seenPaths.add(p.value)
    const did = validateId('document', f.documentId, ctx)
    if (!did.ok) return refuse(did.refusal.name, ctx, { field: `/graph/root/value/files/${i}/documentId` })
    if (seenDocs.has(did.value)) return refuse('GraphInvalid', ctx, { field: `/graph/root/value/files/${i}/documentId`, detail: 'duplicate manifest documentId' })
    seenDocs.add(did.value)
    if (typeof f.language !== 'string' || f.language.length === 0 || f.language.length > 32) {
      return refuse('InvalidArgument', ctx, { field: `/graph/root/value/files/${i}/language` })
    }
    if (typeof f.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(f.contentHash)) {
      return refuse('InvalidArgument', ctx, { field: `/graph/root/value/files/${i}/contentHash` })
    }
    if (!isInt(f.revision) || f.revision < 0) return refuse('InvalidArgument', ctx, { field: `/graph/root/value/files/${i}/revision` })
    files.push({ path: p.value, documentId: did.value, language: f.language, contentHash: f.contentHash, revision: f.revision })
  }
  for (const key of ['blocks', 'lines', 'declarations', 'invocations', 'relations'] as const) {
    if (!Array.isArray(graphRaw[key])) return refuse('InvalidArgument', ctx, { field: `/graph/${key}` })
    if ((graphRaw[key] as unknown[]).length !== 0) return refuse('GraphInvalid', ctx, { field: `/graph/${key}`, detail: 'project-manifest graph must be single-node' })
  }
  const rootValue: ProjectRootPayload = { kind: 'project', schema: CODE_GRAPH_SCHEMA, projectId: pid.value, name: v.name, files }
  const graph: SourceFileGraph = {
    schema: CODE_GRAPH_SCHEMA,
    documentType: 'project-manifest',
    file: {
      path: fpath.value,
      language: fileRaw.language,
      contentHash: fileRaw.contentHash,
      finalNewline: false,
      lineCount: 0,
      originalEol: fileRaw.originalEol,
      adapterVersion: fileRaw.adapterVersion
    },
    root: { id: 'f:root', value: rootValue },
    blocks: [], lines: [], declarations: [], invocations: [], relations: []
  }
  let canonical: string
  try { canonical = canonicalJsonString(graph) } catch { return refuse('InvalidArgument', ctx, { field: '/graph', detail: 'project-manifest is not canonical JSON' }) }
  if (Buffer.byteLength(canonical, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
    return refuse('OversizeInput', ctx, { field: '/graph', detail: 'project-manifest exceeds MAX_GRAPH_PAYLOAD_BYTES' })
  }
  const hash = createHash('sha256').update(canonical, 'utf8').digest('hex')
  return ok({ graph, graphHash: hash, nodeCount: 1, edgeCount: 0 })
}

export { sortBlocks, sortLines, sortDeclarations, sortInvocations, sortRelations, NODE_ID_RE, SYMBOL_ID_RE }
