import { createHash } from 'node:crypto'
import { limitValue } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId } from '../shared/emerald/validate.js'
import type { CompiledExport, CompileExportInput } from './schema.js'
import { validateGraph } from './validate.js'

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function compileExport(input: unknown): Outcome<CompiledExport> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected CompileExportInput object' })
    const allowed = new Set(['graph', 'revision', 'correlationId', 'fault'])
    for (const k of Object.keys(input)) {
      if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
    }
    for (const k of ['graph', 'correlationId']) {
      if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) {
        return refuse('MissingField', ctx, { field: `/${k}` })
      }
    }
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId', detail: corr.refusal.detail ?? 'invalid correlationId' })
    const gctx: CorrelationContext = { correlationId: corr.value }
    let revision = 0
    if (input.revision !== undefined) {
      if (typeof input.revision !== 'number' || !Number.isInteger(input.revision) || input.revision < 0) {
        return refuse('InvalidArgument', gctx, { field: '/revision' })
      }
      revision = input.revision
    }
    const fault = input.fault
    if (fault !== undefined && typeof fault !== 'function') return refuse('InvalidArgument', gctx, { field: '/fault' })
    const validated = validateGraph({ graph: input.graph, correlationId: corr.value })
    if (!validated.ok) return validated
    if (typeof fault === 'function' && fault('export.compile', { correlationId: corr.value, operation: 'compileExport' })) {
      return refuse('ExportFailed', gctx, { field: '/graph', detail: 'export compile fault injected' })
    }
    const graph = validated.value.graph
    const sortedLines = [...graph.lines].sort((a, b) => a.line - b.line)
    if (sortedLines.length !== graph.file.lineCount) {
      return refuse('GraphInvalid', gctx, { field: '/graph/lines', detail: 'line count mismatch' })
    }
    for (let i = 0; i < sortedLines.length; i += 1) {
      if (sortedLines[i]!.line !== i + 1) {
        return refuse('GraphInvalid', gctx, { field: '/graph/lines', detail: 'lines must be contiguous 1..N' })
      }
    }
    let text = sortedLines.map((l) => l.text).join('\n')
    if (graph.file.finalNewline) text += '\n'
    if (Buffer.byteLength(text, 'utf8') > limitValue('MAX_EXPORT_BYTES')) {
      return refuse('OversizeInput', gctx, { field: 'bytes', detail: 'export exceeds MAX_EXPORT_BYTES' })
    }
    return ok({
      text,
      sha256: sha256Hex(text),
      lineCount: sortedLines.length,
      revision
    })
  } catch {
    return refuse('ExportFailed', ctx, { field: '/graph', detail: 'export compilation failed' })
  }
}

export function verifyCompiledExportDigest(
  compiled: unknown,
  expectedSha256: unknown,
  ctx: CorrelationContext
): Outcome<true> {
  if (!isPlainObject(compiled) || typeof compiled.text !== 'string' || typeof compiled.sha256 !== 'string') {
    return refuse('InvalidArgument', ctx, { field: 'compiled', detail: 'expected compiled export' })
  }
  if (typeof expectedSha256 !== 'string') {
    return refuse('InvalidArgument', ctx, { field: 'expectedSha256' })
  }
  const actual = sha256Hex(compiled.text)
  if (actual !== compiled.sha256 || actual !== expectedSha256) {
    return refuse('ExportMismatch', ctx, { field: 'sha256', detail: 'compiled export digest mismatch' })
  }
  return ok(true)
}
