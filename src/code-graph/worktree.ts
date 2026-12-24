import path from 'node:path'
import { limitValue } from '../shared/emerald/canonical.js'
import { createHash } from 'node:crypto'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import type { CompiledExport, ParseDeps, SourceFileGraph } from './schema.js'
import { parseFile } from './parser-registry.js'
import { validateGraph } from './validate.js'
import { compileExport } from './export.js'

const LANGUAGE_BY_EXT: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript'
}

export type WorktreeEolClass = 'lf' | 'crlf' | 'cr' | 'mixed'
export interface WorktreeTextComparison {
  readonly classification: 'unchanged' | 'content-modified' | 'final-newline-only'
  readonly worktreeEol: WorktreeEolClass
  readonly worktreeFinalNewline: boolean
  readonly compiledFinalNewline: boolean
}
export interface CompareWorktreeTextInput {
  readonly compiled: CompiledExport
  readonly worktreeText: string
  readonly correlationId: string
}
export function resolveLanguageForProjectPath(value: string): string | undefined {
  if (typeof value !== 'string') return undefined
  return LANGUAGE_BY_EXT[path.extname(value).toLowerCase()]
}

function classifyEol(text: string): WorktreeEolClass {
  let crlf = 0; let cr = 0; let lf = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\r') {
      if (text[i + 1] === '\n') { crlf += 1; i += 1 } else cr += 1
    } else if (text[i] === '\n') lf += 1
  }
  const kinds = (crlf > 0 ? 1 : 0) + (cr > 0 ? 1 : 0) + (lf > 0 ? 1 : 0)
  if (kinds > 1) return 'mixed'
  if (crlf > 0) return 'crlf'
  if (cr > 0) return 'cr'
  return 'lf'
}

export function compareWorktreeText(input: unknown): Outcome<WorktreeTextComparison> {
  const ctx: CorrelationContext = isPlainObject(input) && typeof input.correlationId === 'string' ? { correlationId: input.correlationId } : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected CompareWorktreeTextInput object' })
    const allowed = new Set(['compiled', 'worktreeText', 'correlationId'])
    for (const k of Object.keys(input)) if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
    for (const k of ['compiled', 'worktreeText', 'correlationId']) if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
    const corr = validateId('correlation', input.correlationId, ctx); if (!corr.ok) return corr
    const c = input.compiled
    if (!isPlainObject(c)) return refuse('InvalidArgument', ctx, { field: '/compiled' })
    const ckeys = new Set(['text', 'sha256', 'lineCount', 'revision'])
    for (const k of Object.keys(c)) if (!ckeys.has(k)) return refuse('UnknownField', ctx, { field: `/compiled/${k}` })
    if (typeof c.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/compiled/text' })
    if (c.text.includes('\r')) return refuse('ValueOutOfRange', ctx, { field: '/compiled/text', detail: 'compiled text must be canonical LF' })
    if (typeof c.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(c.sha256)) return refuse('InvalidArgument', ctx, { field: '/compiled/sha256' })
    if (typeof c.lineCount !== 'number' || !Number.isInteger(c.lineCount) || c.lineCount < 0) return refuse('InvalidArgument', ctx, { field: '/compiled/lineCount' })
    if (typeof c.revision !== 'number' || !Number.isInteger(c.revision) || c.revision < 0) return refuse('InvalidArgument', ctx, { field: '/compiled/revision' })
    if (typeof input.worktreeText !== 'string') return refuse('InvalidArgument', ctx, { field: '/worktreeText' })
    const normalized = input.worktreeText.replace(/\r\n?/g, '\n')
    const worktreeEol = classifyEol(input.worktreeText)
    const worktreeFinalNewline = normalized.length > 0 && normalized.endsWith('\n')
    const compiledFinalNewline = c.text.length > 0 && c.text.endsWith('\n')
    const sameNormalized = normalized === c.text
    if (sameNormalized && worktreeFinalNewline === compiledFinalNewline) {
      return ok({ classification: 'unchanged', worktreeEol, worktreeFinalNewline, compiledFinalNewline })
    }
    const stripFinal = (s: string): string => s.endsWith('\n') ? s.slice(0, -1) : s
    const sameLines = stripFinal(normalized) === stripFinal(c.text)
    const classification = sameLines ? 'final-newline-only' : 'content-modified'
    return ok({ classification, worktreeEol, worktreeFinalNewline, compiledFinalNewline })
  } catch {
    return refuse('InternalError', ctx, { field: '/', detail: 'comparison failed' })
  }
}

export interface ComposeWorktreeCandidateInput {
  readonly path: string
  readonly text: string
  readonly language?: string
  readonly previousGraph?: SourceFileGraph
  readonly revision?: number
  readonly correlationId: string
}
export interface WorktreeCandidate {
  readonly path: string
  readonly candidateKind: 'add' | 'modify'
  readonly graph: SourceFileGraph
  readonly compiled: CompiledExport
  readonly originalEol: WorktreeEolClass
  readonly finalNewline: boolean
  readonly contentHash: string
}

export async function composeWorktreeCandidate(input: unknown, deps: ParseDeps): Promise<Outcome<WorktreeCandidate>> {
  const ctx: CorrelationContext = isPlainObject(input) && typeof input.correlationId === 'string' ? { correlationId: input.correlationId } : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected ComposeWorktreeCandidateInput object' })
    const allowed = new Set(['path', 'text', 'language', 'previousGraph', 'revision', 'correlationId'])
    for (const k of Object.keys(input)) if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
    for (const k of ['path', 'text', 'correlationId']) if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}` })
    const corr = validateId('correlation', input.correlationId, ctx); if (!corr.ok) return corr
    const p = validateProjectPath(input.path, ctx); if (!p.ok) return refuse(p.refusal.name, ctx, { field: '/path', detail: p.refusal.detail })
    if (typeof input.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/text' })
    let language: string | undefined
    if (input.language !== undefined) {
      if (typeof input.language !== 'string' || input.language.length === 0) return refuse('InvalidArgument', ctx, { field: '/language' })
      language = input.language
    } else {
      language = resolveLanguageForProjectPath(p.value)
    }
    if (!language) return refuse('UnsupportedLanguage', ctx, { field: '/language', detail: 'no language for extension' })
    let revision = 0
    if (input.revision !== undefined) {
      if (typeof input.revision !== 'number' || !Number.isInteger(input.revision) || input.revision < 0) return refuse('InvalidArgument', ctx, { field: '/revision' })
      revision = input.revision
    }
    let previousGraph: SourceFileGraph | undefined
    if (input.previousGraph !== undefined) {
      const vg = validateGraph({ graph: input.previousGraph, correlationId: corr.value })
      if (!vg.ok) return vg
      if (vg.value.graph.documentType !== 'source-file' || vg.value.graph.root.value.kind !== 'file') return refuse('SchemaMismatch', ctx, { field: '/previousGraph', detail: 'previousGraph must be source-file file graph' })
      if (vg.value.graph.file.path !== p.value) return refuse('InvalidArgument', ctx, { field: '/previousGraph/file/path' })
      if (vg.value.graph.file.language !== language) return refuse('InvalidArgument', ctx, { field: '/previousGraph/file/language' })
      previousGraph = vg.value.graph
    }
    const parsed = await parseFile({ path: p.value, language, text: input.text, correlationId: corr.value, ...(previousGraph ? { previousGraph } : {}) }, deps)
    if (!parsed.ok) return parsed
    const validated = validateGraph({ graph: parsed.value, correlationId: corr.value })
    if (!validated.ok) return validated
    const compiled = compileExport({ graph: validated.value.graph, revision, correlationId: corr.value })
    if (!compiled.ok) return compiled
    const graph = validated.value.graph
    return ok({
      path: p.value,
      candidateKind: previousGraph ? 'modify' : 'add',
      graph,
      compiled: compiled.value,
      originalEol: classifyEol(input.text),
      finalNewline: graph.file.finalNewline,
      contentHash: graph.file.contentHash
    })
  } catch {
    return refuse('InternalError', ctx, { field: '/', detail: 'candidate composition failed' })
  }
}
