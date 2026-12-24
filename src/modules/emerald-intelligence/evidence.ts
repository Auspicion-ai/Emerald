import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, FileSummary, ProjectHandle } from '../../shared/emerald/ports.js'
import type { SourceFileGraph } from '../../code-graph/schema.js'
import { validateProjectPath } from '../../shared/emerald/validate.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import type { LimitOverrides } from './events.js'

export interface Citation {
  readonly documentId: string
  readonly nodeId: string
}

export interface ResolvedNode {
  readonly citation: Citation
  readonly documentId: string
  readonly nodeId: string
  readonly line?: number
  readonly text: string
  readonly isSource: boolean
  readonly path?: string
  readonly baseRevision: number
  readonly graphHash: string
  readonly candidateGraphHash: string
  readonly documentRevision: number
  readonly fileLineCount?: number
}

export interface NodeLocation {
  readonly line?: number
  readonly text: string
}

export interface EvidenceDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly limits?: LimitOverrides
}

function limitFrom(limits: LimitOverrides | undefined, key: string): number {
  const override = limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function citationKey(citation: Citation): string {
  return `${citation.documentId}\u0000${citation.nodeId}`
}

export function dedupeCitations(citations: readonly Citation[]): Citation[] {
  const seen = new Set<string>()
  const out: Citation[] = []
  for (const citation of citations) {
    const key = citationKey(citation)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ documentId: citation.documentId, nodeId: citation.nodeId })
  }
  return out
}

export function findNodeInGraph(graph: SourceFileGraph, nodeId: string): NodeLocation | undefined {
  if (!graph || typeof graph !== 'object' || typeof nodeId !== 'string' || nodeId.length === 0) return undefined
  if (graph.root && (graph.root as { id?: string }).id === nodeId) {
    const value = graph.root.value as { path?: string; language?: string } | undefined
    return { line: 1, text: typeof value?.path === 'string' ? value.path : nodeId }
  }
  for (const block of graph.blocks ?? []) {
    if (block.id === nodeId) return { line: block.startLine, text: block.name ?? block.blockKind }
  }
  for (const line of graph.lines ?? []) {
    if (line.id === nodeId) return { line: line.line, text: line.text }
  }
  for (const decl of graph.declarations ?? []) {
    if (decl.id === nodeId) return { line: decl.line, text: decl.name }
  }
  for (const inv of graph.invocations ?? []) {
    if (inv.id === nodeId) return { line: inv.line, text: inv.name }
  }
  return undefined
}

export async function resolveProject(
  store: CodeStorePort,
  projectId: string,
  ctx: CorrelationContext
): Promise<Outcome<ProjectHandle>> {
  try {
    const res = await store.getProject({ projectId, correlationId: ctx.correlationId })
    if (!res.ok) return res
    if (!res.value || res.value.projectId !== projectId) {
      return refuse('SchemaMismatch', ctx, { subject: projectId, field: '/projectId', detail: 'project handle mismatch' })
    }
    return res
  } catch {
    return refuse('EngineError', ctx, { subject: projectId, detail: 'project lookup failed' })
  }
}

export async function listProjectFiles(
  store: CodeStorePort,
  project: ProjectHandle,
  ctx: CorrelationContext,
  limits?: LimitOverrides
): Promise<Outcome<readonly FileSummary[]>> {
  try {
    const res = await store.listFiles({ wikiId: project.wikiId, correlationId: ctx.correlationId })
    if (!res.ok) return res
    if (!Array.isArray(res.value)) return refuse('EngineError', ctx, { subject: project.projectId, detail: 'malformed project file list' })
    const maxFiles = limitFrom(limits, 'MAX_PROJECT_FILES')
    if (res.value.length > maxFiles) {
      return refuse('OversizeInput', ctx, { subject: 'MAX_PROJECT_FILES', field: '/files', detail: 'project files exceed MAX_PROJECT_FILES' })
    }
    const seen = new Set<string>()
    const out: FileSummary[] = []
    for (const file of res.value) {
      if (!file || typeof file.path !== 'string' || typeof file.documentId !== 'string') {
        return refuse('EngineError', ctx, { subject: project.projectId, detail: 'malformed project file summary' })
      }
      if (seen.has(file.documentId)) continue
      seen.add(file.documentId)
      out.push({ ...file })
    }
    out.sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.documentId, b.documentId))
    return ok(out)
  } catch {
    return refuse('EngineError', ctx, { subject: project.projectId, detail: 'project list failed' })
  }
}

export interface ResolveCitationOptions {
  readonly requireProjectSource?: boolean
  readonly missingName?: 'FileNotFound' | 'DocumentNotFound' | 'InvalidArgument'
  readonly unresolvedName?: 'InvalidArgument' | 'AttributionInvalid'
  readonly fieldPrefix?: string
}

export async function resolveCitation(
  deps: EvidenceDeps,
  project: ProjectHandle,
  files: readonly FileSummary[],
  raw: { readonly documentId: unknown; readonly nodeId?: unknown },
  ctx: CorrelationContext,
  options: ResolveCitationOptions = {}
): Promise<Outcome<ResolvedNode>> {
  const prefix = options.fieldPrefix ?? ''
  const documentId = raw?.documentId
  if (typeof documentId !== 'string' || documentId.length === 0 || documentId.length > 128) {
    return refuse('InvalidArgument', ctx, { field: `${prefix}/documentId`, detail: 'invalid documentId' })
  }
  const rawNodeId = raw?.nodeId
  let requestedNodeId: string | undefined
  if (rawNodeId !== undefined) {
    if (typeof rawNodeId !== 'string' || rawNodeId.length === 0 || rawNodeId.length > 128) {
      return refuse('InvalidArgument', ctx, { field: `${prefix}/nodeId`, detail: 'invalid nodeId' })
    }
    requestedNodeId = rawNodeId
  }
  const summary = files.find((f) => f.documentId === documentId)
  const missingName = options.missingName ?? 'DocumentNotFound'
  const unresolvedName = options.unresolvedName ?? 'InvalidArgument'

  if (summary) {
    let docRes
    try {
      docRes = await deps.store.getFileDocument({ documentId, correlationId: ctx.correlationId })
    } catch {
      return refuse('EngineError', ctx, { subject: documentId, detail: 'document read failed' })
    }
    if (!docRes.ok) return docRes
    const doc = docRes.value
    if (!doc || doc.documentId !== documentId) {
      return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'file document mismatch' })
    }
    if (doc.graph?.documentType !== 'source-file') {
      return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'project document is not a source-file graph' })
    }
    const validated = deps.graph.validateGraph({ graph: doc.graph, correlationId: ctx.correlationId })
    if (!validated.ok) return validated
    const graph = validated.value.graph
    let nodeId = requestedNodeId ?? 'f:root'
    const location = findNodeInGraph(graph, nodeId)
    if (!location) {
      return refuse(unresolvedName, ctx, { subject: documentId, field: `${prefix}/nodeId`, detail: 'node not found in source graph' })
    }
    if (rawNodeId === undefined && typeof (graph.root.value as { path?: string }).path === 'string') {
      nodeId = 'f:root'
    }
    return ok({
      citation: { documentId, nodeId },
      documentId,
      nodeId,
      line: location.line,
      text: location.text,
      isSource: true,
      path: graph.file.path,
      baseRevision: doc.revision,
      graphHash: validated.value.graphHash,
      candidateGraphHash: validated.value.graphHash,
      documentRevision: doc.revision,
      fileLineCount: graph.file.lineCount
    })
  }

  if (options.requireProjectSource === true) {
    return refuse(missingName, ctx, { subject: documentId, field: `${prefix}/documentId`, detail: 'document is not a project source file' })
  }

  let nodeRes
  try {
    nodeRes = await deps.store.readDocumentNode({
      documentId,
      ...(requestedNodeId !== undefined ? { nodeId: requestedNodeId } : {}),
      wikiId: project.wikiId,
      correlationId: ctx.correlationId
    })
  } catch {
    return refuse('EngineError', ctx, { subject: documentId, detail: 'evidence read failed' })
  }
  if (!nodeRes.ok) return nodeRes
  const docNode = nodeRes.value
  if (!docNode || docNode.documentId !== documentId) {
    return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'evidence document mismatch' })
  }
  const tags = Array.isArray(docNode.tags) ? docNode.tags : []
  if (tags.includes('emerald:doc:source-file')) {
    return refuse(missingName, ctx, { subject: documentId, field: `${prefix}/documentId`, detail: 'source document not in project manifest' })
  }
  if (requestedNodeId !== undefined && docNode.nodeId !== requestedNodeId) {
    return refuse(unresolvedName, ctx, { subject: documentId, field: `${prefix}/nodeId`, detail: 'evidence node not found' })
  }
  if (typeof docNode.nodeId !== 'string' || docNode.nodeId.length === 0) {
    return refuse('SchemaMismatch', ctx, { subject: documentId, detail: 'evidence node id missing' })
  }
  const value = typeof docNode.value === 'string' ? docNode.value : ''
  const pathCheck = validateProjectPath(docNode.title, ctx)
  const baseRevision = typeof docNode.revision === 'number' && Number.isInteger(docNode.revision) && docNode.revision >= 0 ? docNode.revision : 0
  const hash = sha256(canonicalJsonStringSafe({
    documentId,
    revision: baseRevision,
    nodeId: docNode.nodeId,
    value
  }))
  return ok({
    citation: { documentId, nodeId: docNode.nodeId },
    documentId,
    nodeId: docNode.nodeId,
    text: value,
    isSource: false,
    ...(pathCheck.ok ? { path: pathCheck.value } : {}),
    baseRevision,
    graphHash: hash,
    candidateGraphHash: hash,
    documentRevision: baseRevision
  })
}

function canonicalJsonStringSafe(value: unknown): string {
  try {
    return canonicalJsonString(value)
  } catch {
    try { return JSON.stringify(value) } catch { return '{}' }
  }
}
