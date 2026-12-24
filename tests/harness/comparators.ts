import { limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, refuse, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  canonicalJsonString,
  checkPayloadBound,
  fail,
  hasLoneSurrogate,
  logRefusal,
  sanitizeMismatchValue,
  sha256Hex,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

export interface GraphCompareResult {
  equal: boolean
  expectedSha256: string
  actualSha256: string
  nodeCount: number
  edgeCount: number
  firstDifference?: { path: string; expected: string; actual: string }
}

export interface ExportCompareResult {
  equal: boolean
  expectedSha256: string
  actualSha256: string
  byteLength: number
  firstDifferenceOffset?: number
}

const GRAPH_KEYS = ['schema', 'documentType', 'file', 'root', 'blocks', 'lines', 'declarations', 'invocations', 'relations'] as const

function validateGraphShape(operation: string, value: unknown, side: 'actual' | 'expected', ctx: any): Outcome<{ graph: Record<string, unknown>; nodeCount: number; edgeCount: number }> {
  if (!isPlainObject(value)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'graph must be an object' })
  const allowed = new Set<string>(GRAPH_KEYS)
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return fail(operation, 'UnknownField', ctx, { field: `/${side}/${key}`, detail: 'unrecognized graph key' })
  }
  for (const key of ['schema', 'documentType', 'file', 'root', 'blocks', 'lines', 'declarations', 'invocations', 'relations'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) return fail(operation, 'MissingField', ctx, { field: `/${side}/${key}`, detail: 'required graph field missing' })
  }
  if (value.schema !== 'emerald-code-graph/1') return fail(operation, 'SchemaMismatch', ctx, { subject: 'emerald-code-graph/1', field: `/${side}/schema`, detail: 'unsupported graph schema' })
  if (value.documentType !== 'source-file') return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/documentType`, detail: 'expected source-file graph' })
  if (!Array.isArray(value.blocks) || !Array.isArray(value.lines) || !Array.isArray(value.declarations) || !Array.isArray(value.invocations) || !Array.isArray(value.relations)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'graph arrays malformed' })
  }
  if (!isPlainObject(value.root) || !isPlainObject(value.file)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'graph root/file malformed' })
  }
  const canonical = checkPayloadBound(operation, value, ctx, `/${side}`, 'MAX_GRAPH_PAYLOAD_BYTES')
  if (!canonical.ok) return canonical as Outcome<never>
  // Duplicate node id detection across all node arrays + root.
  const ids = new Set<string>()
  const addId = (id: unknown, path: string): Outcome<true> => {
    if (typeof id !== 'string' || id.length === 0 || hasLoneSurrogate(id)) return fail(operation, 'SchemaMismatch', ctx, { field: path, detail: 'graph node id malformed' })
    if (ids.has(id)) return fail(operation, 'SchemaMismatch', ctx, { field: path, detail: 'duplicate graph node id' })
    ids.add(id)
    return ok(true)
  }
  const rootId = (value.root as any).id
  const rootCheck = addId(rootId, `/${side}/root/id`)
  if (!rootCheck.ok) return rootCheck as Outcome<never>
  if (rootId !== 'f:root') return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/root/id`, detail: 'file root must be f:root' })
  for (const key of ['blocks', 'lines', 'declarations', 'invocations'] as const) {
    const arr = value[key] as unknown[]
    for (let i = 0; i < arr.length; i += 1) {
      const item = arr[i]
      if (!isPlainObject(item)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/${key}/${i}`, detail: 'graph node must be an object' })
      const checked = addId((item as any).id, `/${side}/${key}/${i}/id`)
      if (!checked.ok) return checked as Outcome<never>
    }
  }
  const validateNodeFields = (item: Record<string, unknown>, required: readonly string[], optional: readonly string[], path: string): Outcome<true> => {
    const allow = new Set([...required, ...optional])
    for (const key of Object.keys(item)) {
      if (!allow.has(key)) return fail(operation, 'UnknownField', ctx, { field: path + '/' + key, detail: 'unrecognized graph node key' })
    }
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(item, key) || item[key] === undefined) return fail(operation, 'MissingField', ctx, { field: path + '/' + key, detail: 'required graph node field missing' })
    }
    if (typeof item.id !== 'string' || item.id.length === 0) return fail(operation, 'SchemaMismatch', ctx, { field: path + '/id', detail: 'node id malformed' })
    return ok(true)
  }
  for (let i = 0; i < (value.blocks as unknown[]).length; i += 1) {
    const item = (value.blocks as unknown[])[i] as Record<string, unknown>
    const c = validateNodeFields(item, ['id', 'parentId', 'blockKind', 'startLine', 'endLine', 'ordinalInParent'], ['name'], `/${side}/blocks/${i}`)
    if (!c.ok) return c as Outcome<never>
    if (typeof item.parentId !== 'string' || typeof item.blockKind !== 'string' || typeof item.startLine !== 'number' || typeof item.endLine !== 'number' || typeof item.ordinalInParent !== 'number') {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/blocks/${i}`, detail: 'malformed block node' })
    }
  }
  for (let i = 0; i < (value.lines as unknown[]).length; i += 1) {
    const item = (value.lines as unknown[])[i] as Record<string, unknown>
    const c = validateNodeFields(item, ['id', 'line', 'text', 'parentBlockId'], [], `/${side}/lines/${i}`)
    if (!c.ok) return c as Outcome<never>
    if (typeof item.line !== 'number' || !Number.isInteger(item.line) || item.line < 1 || typeof item.text !== 'string' || (item.parentBlockId !== null && typeof item.parentBlockId !== 'string')) {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/lines/${i}`, detail: 'malformed line node' })
    }
  }
  for (let i = 0; i < (value.declarations as unknown[]).length; i += 1) {
    const item = (value.declarations as unknown[])[i] as Record<string, unknown>
    const c = validateNodeFields(item, ['id', 'parentLine', 'declarationKind', 'name', 'symbolId', 'scopeBlockId', 'line', 'column', 'endColumn', 'exported'], ['moduleSpecifier', 'importedName', 'importedColumn', 'importedEndColumn'], `/${side}/declarations/${i}`)
    if (!c.ok) return c as Outcome<never>
    if (typeof item.name !== 'string' || typeof item.declarationKind !== 'string' || typeof item.exported !== 'boolean' || typeof item.line !== 'number') {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/declarations/${i}`, detail: 'malformed declaration node' })
    }
  }
  for (let i = 0; i < (value.invocations as unknown[]).length; i += 1) {
    const item = (value.invocations as unknown[])[i] as Record<string, unknown>
    const c = validateNodeFields(item, ['id', 'parentLine', 'invocationKind', 'name', 'scopeBlockId', 'line', 'column', 'endColumn', 'resolution', 'target'], [], `/${side}/invocations/${i}`)
    if (!c.ok) return c as Outcome<never>
    if (typeof item.name !== 'string' || typeof item.invocationKind !== 'string' || !['resolved', 'external', 'unresolved'].includes(item.resolution as string)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/invocations/${i}`, detail: 'malformed invocation node' })
    }
    if (item.target !== null) {
      if (!isPlainObject(item.target) || typeof (item.target as any).nodeId !== 'string' || typeof (item.target as any).symbolId !== 'string') {
        return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/invocations/${i}/target`, detail: 'malformed invocation target' })
      }
    } else if (item.resolution === 'resolved') {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/invocations/${i}/target`, detail: 'resolved invocation requires target' })
    }
  }
  for (let i = 0; i < (value.relations as unknown[]).length; i += 1) {
    const rel = (value.relations as unknown[])[i]
    if (!isPlainObject(rel)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/relations/${i}`, detail: 'relation must be an object' })
    for (const key of Object.keys(rel)) {
      if (!['from', 'to', 'relationType', 'resolution'].includes(key)) return fail(operation, 'UnknownField', ctx, { field: `/${side}/relations/${i}/${key}`, detail: 'unrecognized relation key' })
    }
    for (const key of ['from', 'to', 'relationType', 'resolution']) {
      if (!Object.prototype.hasOwnProperty.call(rel, key) || rel[key] === undefined) return fail(operation, 'MissingField', ctx, { field: `/${side}/relations/${i}/${key}`, detail: 'required relation field missing' })
    }
    for (const refKey of ['from', 'to'] as const) {
      const ref = rel[refKey]
      if (!isPlainObject(ref) || typeof ref.nodeId !== 'string' || (ref.documentId !== null && typeof ref.documentId !== 'string')) {
        return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/relations/${i}/${refKey}`, detail: 'malformed relation endpoint' })
      }
      for (const key of Object.keys(ref)) if (!['documentId', 'nodeId'].includes(key)) return fail(operation, 'UnknownField', ctx, { field: `/${side}/relations/${i}/${refKey}/${key}`, detail: 'unrecognized relation endpoint key' })
    }
    if (typeof rel.relationType !== 'string' || (rel.resolution !== 'local' && rel.resolution !== 'cross-file')) {
      return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/relations/${i}`, detail: 'malformed relation' })
    }
  }
  const nodeCount = 1 + value.blocks.length + value.lines.length + value.declarations.length + value.invocations.length
  if (nodeCount > limitValue('MAX_NODES_PER_GRAPH')) return fail(operation, 'OversizeInput', ctx, { subject: 'MAX_NODES_PER_GRAPH', field: `/${side}`, detail: 'limit MAX_NODES_PER_GRAPH exceeded' })
  if (value.relations.length > limitValue('MAX_EDGES_PER_GRAPH')) return fail(operation, 'OversizeInput', ctx, { subject: 'MAX_EDGES_PER_GRAPH', field: `/${side}/relations`, detail: 'limit MAX_EDGES_PER_GRAPH exceeded' })
  return ok({ graph: value, nodeCount, edgeCount: value.relations.length })
}

function parseCanonicalGraph(operation: string, value: unknown, side: 'actual' | 'expected', ctx: any): Outcome<unknown> {
  const canonical = canonicalJsonStringSafe(value)
  if (!canonical.ok) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'graph is not canonical JSON' })
  try {
    return ok(JSON.parse(canonical.value))
  } catch {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'graph is not valid JSON' })
  }
}

function canonicalJsonStringSafe(value: unknown): Outcome<string> {
  try {
    return ok(canonicalJsonString(value))
  } catch (err) {
    return refuse('InvalidArgument', { correlationId: 'compare-graph' }, { field: 'graph', detail: err instanceof Error && /lone surrogate/i.test(err.message) ? 'lone surrogate in graph' : 'graph is not canonical JSON' })
  }
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1')
}

function firstDifference(actual: unknown, expected: unknown, path = ''): { path: string; expected: string; actual: string } | undefined {
  if (Object.is(actual, expected)) return undefined
  if (Array.isArray(actual) && Array.isArray(expected)) {
    const len = Math.max(actual.length, expected.length)
    for (let i = 0; i < len; i += 1) {
      if (i >= actual.length) return { path: `${path}/${i}`, expected: sanitizeMismatchValue(expected[i]), actual: '<missing>' }
      if (i >= expected.length) return { path: `${path}/${i}`, expected: '<missing>', actual: sanitizeMismatchValue(actual[i]) }
      const diff = firstDifference(actual[i], expected[i], `${path}/${i}`)
      if (diff) return diff
    }
    return undefined
  }
  if (isPlainObject(actual) && isPlainObject(expected)) {
    const keys = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()
    for (const key of keys) {
      const p = `${path}/${escapePointer(key)}`
      const hasA = Object.prototype.hasOwnProperty.call(actual, key)
      const hasE = Object.prototype.hasOwnProperty.call(expected, key)
      if (!hasA) return { path: p, expected: sanitizeMismatchValue(expected[key]), actual: '<missing>' }
      if (!hasE) return { path: p, expected: '<missing>', actual: sanitizeMismatchValue(actual[key]) }
      const diff = firstDifference(actual[key], expected[key], p)
      if (diff) return diff
    }
    return undefined
  }
  return { path: path || '/', expected: sanitizeMismatchValue(expected), actual: sanitizeMismatchValue(actual) }
}

export function compareCanonicalGraph(actual: unknown, expected: unknown, context: HarnessContext): Outcome<GraphCompareResult> {
  const operation = 'compare-graph'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    if (actual === undefined) return fail(operation, 'MissingField', ctx, { field: '/actual', detail: 'actual graph required' })
    if (expected === undefined) return fail(operation, 'MissingField', ctx, { field: '/expected', detail: 'expected graph required' })
    const a = validateGraphShape(operation, actual, 'actual', ctx)
    if (!a.ok) return a
    const e = validateGraphShape(operation, expected, 'expected', ctx)
    if (!e.ok) return e
    const aCanonical = canonicalJsonStringSafe(a.value.graph)
    if (!aCanonical.ok) return fail(operation, 'InvalidArgument', ctx, { field: '/actual', detail: 'graph is not canonical JSON' })
    const eCanonical = canonicalJsonStringSafe(e.value.graph)
    if (!eCanonical.ok) return fail(operation, 'InvalidArgument', ctx, { field: '/expected', detail: 'graph is not canonical JSON' })
    const aSha = sha256Hex(aCanonical.value)
    const eSha = sha256Hex(eCanonical.value)
    const equal = aCanonical.value === eCanonical.value && a.value.nodeCount === e.value.nodeCount && a.value.edgeCount === e.value.edgeCount
    const result: GraphCompareResult = {
      equal,
      expectedSha256: eSha,
      actualSha256: aSha,
      nodeCount: a.value.nodeCount,
      edgeCount: a.value.edgeCount
    }
    if (!equal) {
      const aParsed = parseCanonicalGraph(operation, a.value.graph, 'actual', ctx)
      const eParsed = parseCanonicalGraph(operation, e.value.graph, 'expected', ctx)
      if (!aParsed.ok) return aParsed
      if (!eParsed.ok) return eParsed
      const diff = firstDifference(aParsed.value, eParsed.value) ?? { path: '/', expected: 'canonical graph match', actual: 'canonical graph differs' }
      result.firstDifference = diff
    }
    return ok(result)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'graph comparison failed' })
  }
}

function validateExportSample(operation: string, value: unknown, side: 'actual' | 'expected', ctx: any): Outcome<{ text: string; sha256: string; lineCount: number; revision?: number }> {
  if (!isPlainObject(value)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}`, detail: 'export sample must be an object' })
  const allowed = new Set(['text', 'sha256', 'lineCount', 'revision', 'documentId', 'schema'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return fail(operation, 'UnknownField', ctx, { field: `/${side}/${key}`, detail: 'unrecognized export sample key' })
  }
  for (const key of ['text', 'sha256', 'lineCount'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return fail(operation, 'MissingField', ctx, { field: `/${side}/${key}`, detail: 'required export field missing' })
  }
  if (typeof value.text !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/text`, detail: 'export text must be a string' })
  if (hasLoneSurrogate(value.text)) return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/text`, detail: 'export text contains lone surrogate' })
  if (Buffer.byteLength(value.text, 'utf8') > limitValue('MAX_EXPORT_BYTES')) {
    return fail(operation, 'OversizeInput', ctx, { subject: 'MAX_EXPORT_BYTES', field: `/${side}/text`, detail: 'limit MAX_EXPORT_BYTES exceeded' })
  }
  if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/sha256`, detail: 'sha256 must be 64 lowercase hex characters' })
  }
  if (typeof value.lineCount !== 'number' || !Number.isInteger(value.lineCount) || value.lineCount < 0) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/lineCount`, detail: 'lineCount must be a non-negative integer' })
  }
  const computedLines = lineCountOf(value.text)
  if (value.lineCount !== computedLines) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/lineCount`, detail: 'lineCount does not match export text' })
  }
  if (value.revision !== undefined && (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 0)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/revision`, detail: 'revision must be a non-negative integer' })
  }
  if (value.documentId !== undefined && (typeof value.documentId !== 'string' || value.documentId.length === 0 || value.documentId.length > 128)) {
    return fail(operation, 'InvalidArgument', ctx, { field: `/${side}/documentId`, detail: 'invalid documentId' })
  }
  if (value.schema !== undefined && value.schema !== 'emerald-code-graph/1') {
    return fail(operation, 'SchemaMismatch', ctx, { field: `/${side}/schema`, detail: 'unsupported export schema' })
  }
  const ownSha = sha256Hex(value.text)
  if (ownSha !== value.sha256) {
    return fail<{ text: string; sha256: string; lineCount: number; revision?: number }>(operation, 'ExportMismatch', ctx, { subject: `${side}.sha256`, field: `/${side}/sha256`, detail: 'supplied sha256 does not match export bytes' })
  }
  return ok({
    text: value.text,
    sha256: value.sha256,
    lineCount: value.lineCount,
    ...(typeof value.revision === 'number' ? { revision: value.revision } : {})
  })
}

function lineCountOf(text: string): number {
  if (text.length === 0) return 0
  const parts = text.split('\n')
  return text.endsWith('\n') ? parts.length - 1 : parts.length
}

function firstByteDifference(a: Buffer, b: Buffer): number | undefined {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return i
  }
  return a.length === b.length ? undefined : len
}

export function compareExportBytes(actual: unknown, expected: unknown, context: HarnessContext): Outcome<ExportCompareResult> {
  const operation = 'compare-export'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    if (actual === undefined) return fail(operation, 'MissingField', ctx, { field: '/actual', detail: 'actual export sample required' })
    if (expected === undefined) return fail(operation, 'MissingField', ctx, { field: '/expected', detail: 'expected export sample required' })
    const a = validateExportSample(operation, actual, 'actual', ctx)
    if (!a.ok) return a
    const e = validateExportSample(operation, expected, 'expected', ctx)
    if (!e.ok) return e
    const aBytes = Buffer.from(a.value.text, 'utf8')
    const eBytes = Buffer.from(e.value.text, 'utf8')
    const offset = firstByteDifference(aBytes, eBytes)
    const equal = offset === undefined && a.value.lineCount === e.value.lineCount
    const result: ExportCompareResult = {
      equal,
      expectedSha256: e.value.sha256,
      actualSha256: a.value.sha256,
      byteLength: aBytes.length
    }
    if (offset !== undefined) result.firstDifferenceOffset = offset
    return ok(result)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'export comparison failed' })
  }
}

void logRefusal
