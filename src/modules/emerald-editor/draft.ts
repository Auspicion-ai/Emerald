import { ID_PATTERNS, limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../../shared/emerald/validate.js'

/**
 * Closed line-level edit operation vocabulary. Operations are applied in order
 * to a copy of the base lines; the draft base array is never mutated.
 */
export type EditOperation =
  | { readonly kind: 'replaceLine'; readonly line: number; readonly text: string }
  | { readonly kind: 'insertLine'; readonly afterLine: number; readonly text: string }
  | { readonly kind: 'deleteLine'; readonly line: number }
  | { readonly kind: 'replaceRange'; readonly startLine: number; readonly endLine: number; readonly text: string }

export type EditorDraftState = 'clean' | 'dirty' | 'saving' | 'conflicted'

export interface EditorDraft {
  readonly documentId: string
  readonly path: string
  readonly baseRevision: number
  readonly baseLines: string[]
  readonly operations: EditOperation[]
  readonly cursor: { readonly line: number; readonly column: number }
  readonly state: EditorDraftState
  readonly dirty: boolean
}

export interface DraftLimits {
  readonly maxOps?: number
  readonly maxLineLength?: number
  readonly maxBufferLines?: number
  readonly maxSourceLines?: number
  readonly maxSourceBytes?: number
  readonly maxToolArgBytes?: number
}

function limitFrom(limits: DraftLimits | undefined, key: string, override: keyof DraftLimits): number {
  const value = limits?.[override]
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  return limitValue(key)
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

function codePointLength(value: string): number {
  return Array.from(value).length
}

function validateLineText(
  value: unknown,
  ctx: CorrelationContext,
  field: string,
  maxChars: number
): Outcome<string> {
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field, detail: 'line text must be a string' })
  if (hasLoneSurrogate(value)) return refuse('InvalidArgument', ctx, { field, detail: 'line text contains lone surrogate' })
  if (value.includes('\n') || value.includes('\r')) {
    return refuse('InvalidArgument', ctx, { field, detail: 'line text must not contain newline characters' })
  }
  if (codePointLength(value) > maxChars) {
    return refuse('OversizeInput', ctx, { field, detail: 'line text exceeds MAX_LINE_LENGTH_CHARS' })
  }
  return ok(value)
}

function validatePositiveLineInteger(value: unknown, ctx: CorrelationContext, field: string): Outcome<number> {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return refuse('InvalidArgument', ctx, { field, detail: 'line number must be an integer' })
  }
  if (value < 1) return refuse('ValueOutOfRange', ctx, { field, detail: 'line number must be >= 1' })
  return ok(value)
}

const RESERVED_KEYS = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'origin', 'actingAgent', 'authority',
  'action', 'role', 'roles', 'caller', 'authorship', 'review', 'reviewRequired', 'transport',
  'kind', 'sessionId', 'token', 'cookie', 'capability', 'secret', 'aiTier', 'minAiTier'
])

/**
 * Validate a closed EditOperation array. Does not depend on base line count;
 * line-index bounds against the current document are enforced by
 * applyEditOperations before any draft mutation.
 */
export function validateEditOperations(
  ops: unknown,
  limits: DraftLimits | undefined,
  ctx: CorrelationContext
): Outcome<EditOperation[]> {
  const maxOps = limitFrom(limits, 'MAX_CASCADE_EDITS', 'maxOps')
  const maxLineChars = limitFrom(limits, 'MAX_LINE_LENGTH_CHARS', 'maxLineLength')
  if (!Array.isArray(ops)) return refuse('InvalidArgument', ctx, { field: '/operations', detail: 'operations must be an array' })
  if (ops.length > maxOps) {
    return refuse('OversizeInput', ctx, { field: '/operations', detail: 'operations exceeds MAX_CASCADE_EDITS' })
  }
  const out: EditOperation[] = []
  for (let i = 0; i < ops.length; i += 1) {
    const raw = ops[i]
    const prefix = `/operations/${i}`
    if (!isPlainObject(raw)) return refuse('InvalidArgument', ctx, { field: prefix, detail: 'expected edit operation object' })
    for (const key of Object.keys(raw)) {
      if (key !== 'kind' && RESERVED_KEYS.has(key)) {
        return refuse('UnknownField', ctx, { field: `${prefix}/${key}`, detail: 'transport/authority key not allowed in business args' })
      }
    }
    const kind = raw.kind
    if (kind === undefined) return refuse('MissingField', ctx, { field: `${prefix}/kind`, detail: 'required field missing' })
    if (typeof kind !== 'string') return refuse('InvalidArgument', ctx, { field: `${prefix}/kind`, detail: 'expected string' })
    let allowed: string[]
    if (kind === 'replaceLine') allowed = ['kind', 'line', 'text']
    else if (kind === 'insertLine') allowed = ['kind', 'afterLine', 'text']
    else if (kind === 'deleteLine') allowed = ['kind', 'line']
    else if (kind === 'replaceRange') allowed = ['kind', 'startLine', 'endLine', 'text']
    else return refuse('ValueOutOfRange', ctx, { field: `${prefix}/kind`, detail: 'unknown edit operation kind' })
    const allowedSet = new Set(allowed)
    for (const key of Object.keys(raw)) {
      if (!allowedSet.has(key)) return refuse('UnknownField', ctx, { field: `${prefix}/${key}`, detail: 'unrecognized key' })
    }
    if (kind === 'replaceLine') {
      if (raw.line === undefined) return refuse('MissingField', ctx, { field: `${prefix}/line` })
      if (raw.text === undefined) return refuse('MissingField', ctx, { field: `${prefix}/text` })
      const line = validatePositiveLineInteger(raw.line, ctx, `${prefix}/line`)
      if (!line.ok) return line
      const text = validateLineText(raw.text, ctx, `${prefix}/text`, maxLineChars)
      if (!text.ok) return text
      out.push({ kind: 'replaceLine', line: line.value, text: text.value })
    } else if (kind === 'insertLine') {
      if (raw.afterLine === undefined) return refuse('MissingField', ctx, { field: `${prefix}/afterLine` })
      if (raw.text === undefined) return refuse('MissingField', ctx, { field: `${prefix}/text` })
      if (typeof raw.afterLine !== 'number' || !Number.isInteger(raw.afterLine)) {
        return refuse('InvalidArgument', ctx, { field: `${prefix}/afterLine`, detail: 'afterLine must be an integer' })
      }
      if (raw.afterLine < 0) return refuse('ValueOutOfRange', ctx, { field: `${prefix}/afterLine`, detail: 'afterLine must be >= 0' })
      const text = validateLineText(raw.text, ctx, `${prefix}/text`, maxLineChars)
      if (!text.ok) return text
      out.push({ kind: 'insertLine', afterLine: raw.afterLine, text: text.value })
    } else if (kind === 'deleteLine') {
      if (raw.line === undefined) return refuse('MissingField', ctx, { field: `${prefix}/line` })
      const line = validatePositiveLineInteger(raw.line, ctx, `${prefix}/line`)
      if (!line.ok) return line
      out.push({ kind: 'deleteLine', line: line.value })
    } else {
      if (raw.startLine === undefined) return refuse('MissingField', ctx, { field: `${prefix}/startLine` })
      if (raw.endLine === undefined) return refuse('MissingField', ctx, { field: `${prefix}/endLine` })
      if (raw.text === undefined) return refuse('MissingField', ctx, { field: `${prefix}/text` })
      const start = validatePositiveLineInteger(raw.startLine, ctx, `${prefix}/startLine`)
      if (!start.ok) return start
      const end = validatePositiveLineInteger(raw.endLine, ctx, `${prefix}/endLine`)
      if (!end.ok) return end
      if (end.value < start.value) {
        return refuse('InvalidArgument', ctx, { field: `${prefix}/endLine`, detail: 'endLine must be >= startLine' })
      }
      if (typeof raw.text !== 'string') return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text must be a string' })
      if (hasLoneSurrogate(raw.text)) return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text contains lone surrogate' })
      if (raw.text.includes('\r')) return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text contains CR' })
      for (const segment of raw.text.split('\n')) {
        if (codePointLength(segment) > maxLineChars) {
          return refuse('OversizeInput', ctx, { field: `${prefix}/text`, detail: 'line text exceeds MAX_LINE_LENGTH_CHARS' })
        }
      }
      out.push({ kind: 'replaceRange', startLine: start.value, endLine: end.value, text: raw.text })
    }
  }
  return ok(out)
}

const DEFAULT_CTX: CorrelationContext = { correlationId: 'edit-ops' }

/**
 * Apply validated EditOperations to a copy of baseLines. Every refusal leaves
 * the base array untouched and returns no lines.
 */
export function applyEditOperations(
  baseLines: readonly string[],
  ops: readonly EditOperation[]
): Outcome<string[]> {
  const ctx = DEFAULT_CTX
  if (!Array.isArray(baseLines)) return refuse('InvalidArgument', ctx, { field: '/baseLines', detail: 'base lines must be an array' })
  if (!Array.isArray(ops)) return refuse('InvalidArgument', ctx, { field: '/operations', detail: 'operations must be an array' })
  if (ops.length > limitValue('MAX_CASCADE_EDITS')) {
    return refuse('OversizeInput', ctx, { field: '/operations', detail: 'operations exceeds MAX_CASCADE_EDITS' })
  }
  const maxLineChars = limitValue('MAX_LINE_LENGTH_CHARS')
  const maxBufferLines = limitValue('MAX_EDITOR_BUFFER_LINES')
  const maxSourceLines = limitValue('MAX_SOURCE_FILE_LINES')
  const lines = [...baseLines]
  for (const line of lines) {
    if (typeof line !== 'string' || line.includes('\n') || line.includes('\r') || hasLoneSurrogate(line)) {
      return refuse('InvalidArgument', ctx, { field: '/baseLines', detail: 'base line malformed' })
    }
  }
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i] as EditOperation
    const prefix = `/operations/${i}`
    if (!isPlainObject(op) || typeof (op as { kind?: unknown }).kind !== 'string') {
      return refuse('InvalidArgument', ctx, { field: prefix, detail: 'malformed edit operation' })
    }
    if (op.kind === 'replaceLine') {
      if (!Number.isInteger(op.line) || op.line < 1 || op.line > lines.length) {
        return refuse('ValueOutOfRange', ctx, { field: `${prefix}/line`, detail: 'line out of range' })
      }
      if (typeof op.text !== 'string' || op.text.includes('\n') || op.text.includes('\r') || hasLoneSurrogate(op.text)) {
        return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text malformed' })
      }
      if (codePointLength(op.text) > maxLineChars) {
        return refuse('OversizeInput', ctx, { field: `${prefix}/text`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
      }
      lines[op.line - 1] = op.text
    } else if (op.kind === 'insertLine') {
      if (!Number.isInteger(op.afterLine) || op.afterLine < 0 || op.afterLine > lines.length) {
        return refuse('ValueOutOfRange', ctx, { field: `${prefix}/afterLine`, detail: 'afterLine out of range' })
      }
      if (typeof op.text !== 'string' || op.text.includes('\n') || op.text.includes('\r') || hasLoneSurrogate(op.text)) {
        return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text malformed' })
      }
      if (codePointLength(op.text) > maxLineChars) {
        return refuse('OversizeInput', ctx, { field: `${prefix}/text`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
      }
      lines.splice(op.afterLine, 0, op.text)
    } else if (op.kind === 'deleteLine') {
      if (!Number.isInteger(op.line) || op.line < 1 || op.line > lines.length) {
        return refuse('ValueOutOfRange', ctx, { field: `${prefix}/line`, detail: 'line out of range' })
      }
      lines.splice(op.line - 1, 1)
    } else if (op.kind === 'replaceRange') {
      if (!Number.isInteger(op.startLine) || !Number.isInteger(op.endLine) ||
          op.startLine < 1 || op.endLine < op.startLine || op.endLine > lines.length) {
        return refuse('ValueOutOfRange', ctx, { field: `${prefix}/endLine`, detail: 'range out of bounds' })
      }
      if (typeof op.text !== 'string') return refuse('InvalidArgument', ctx, { field: `${prefix}/text` })
      // A replaceRange text may be multi-line; each line must satisfy the line bound.
      if (hasLoneSurrogate(op.text)) return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line contains lone surrogate' })
      const replacement = op.text.length === 0 ? [] : op.text.split('\n')
      for (const r of replacement) {
        if (r.includes('\r')) return refuse('InvalidArgument', ctx, { field: `${prefix}/text`, detail: 'line text contains CR' })
        if (codePointLength(r) > maxLineChars) {
          return refuse('OversizeInput', ctx, { field: `${prefix}/text`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
        }
      }
      lines.splice(op.startLine - 1, op.endLine - op.startLine + 1, ...replacement)
    } else {
      return refuse('ValueOutOfRange', ctx, { field: `${prefix}/kind`, detail: 'unknown edit operation kind' })
    }
    if (lines.length > maxBufferLines) {
      return refuse('OversizeInput', ctx, { field: `${prefix}`, detail: 'buffer exceeds MAX_EDITOR_BUFFER_LINES' })
    }
    if (lines.length > maxSourceLines) {
      return refuse('OversizeInput', ctx, { field: `${prefix}`, detail: 'buffer exceeds MAX_SOURCE_FILE_LINES' })
    }
  }
  return ok(lines)
}

export function draftRecordKey(documentId: string, baseRevision: number, path: string): string {
  return `${documentId}/${baseRevision}/${path}`
}

export function nextDraftKey(draft: Pick<EditorDraft, 'documentId' | 'baseRevision' | 'path'>): string {
  return draftRecordKey(draft.documentId, draft.baseRevision, draft.path)
}

export function makeDraft(input: {
  readonly documentId: string
  readonly path: string
  readonly baseRevision: number
  readonly baseLines: readonly string[]
  readonly operations?: readonly EditOperation[]
  readonly cursor?: { readonly line: number; readonly column: number }
  readonly state?: EditorDraftState
}): EditorDraft {
  const operations = [...(input.operations ?? [])]
  const state = input.state ?? (operations.length > 0 ? 'dirty' : 'clean')
  return {
    documentId: input.documentId,
    path: input.path,
    baseRevision: input.baseRevision,
    baseLines: [...input.baseLines],
    operations,
    cursor: input.cursor ? { line: input.cursor.line, column: input.cursor.column } : { line: 1, column: 1 },
    state,
    dirty: state === 'dirty' || state === 'conflicted' || state === 'saving' ? true : operations.length > 0
  }
}

export function encodeDraftRecord(draft: EditorDraft, ctx: CorrelationContext = DEFAULT_CTX): Outcome<string> {
  const validated = validateDraftRecord(draft, ctx)
  if (!validated.ok) return validated
  try {
    return ok(canonicalJsonString(validated.value))
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/draft', detail: 'draft is not canonical JSON' })
  }
}

export function decodeDraftRecord(raw: unknown, ctx: CorrelationContext = DEFAULT_CTX): Outcome<EditorDraft> {
  let value: unknown = raw
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > limitValue('MAX_TOOL_ARG_BYTES')) {
      return refuse('OversizeInput', ctx, { field: '/draft', detail: 'draft record exceeds MAX_TOOL_ARG_BYTES' })
    }
    try {
      value = parseJsonStrict(raw, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: '' })
    } catch {
      return refuse('InvalidArgument', ctx, { field: '/draft', detail: 'draft record is not valid JSON' })
    }
  }
  return validateDraftRecord(value, ctx)
}

/** Closed validation for durable EditorDraft records; never grants authority. */
export function validateDraftRecord(value: unknown, ctx: CorrelationContext = DEFAULT_CTX): Outcome<EditorDraft> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/draft', detail: 'expected draft record object' })
  const allowed = new Set(['documentId', 'path', 'baseRevision', 'baseLines', 'operations', 'cursor', 'state', 'dirty'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return refuse('UnknownField', ctx, { field: `/draft/${key}`, detail: 'unrecognized draft key' })
  }
  if (RESERVED_KEYS.has(Object.keys(value).find((k) => RESERVED_KEYS.has(k)) ?? '')) {
    return refuse('UnknownField', ctx, { field: '/draft', detail: 'transport/authority key not allowed in draft' })
  }
  const documentId = validateId('document', value.documentId, ctx)
  if (!documentId.ok) return refuse(documentId.refusal.name, ctx, { field: '/draft/documentId', detail: documentId.refusal.detail })
  const path = validateProjectPath(value.path, ctx)
  if (!path.ok) return refuse(path.refusal.name, ctx, { field: '/draft/path', detail: path.refusal.detail })
  if (typeof value.baseRevision !== 'number' || !Number.isInteger(value.baseRevision) || value.baseRevision < 0) {
    return refuse('InvalidArgument', ctx, { field: '/draft/baseRevision' })
  }
  const baseLines = value.baseLines
  if (!Array.isArray(baseLines)) return refuse('InvalidArgument', ctx, { field: '/draft/baseLines' })
  if (baseLines.length > limitValue('MAX_EDITOR_BUFFER_LINES')) {
    return refuse('OversizeInput', ctx, { field: '/draft/baseLines', detail: 'baseLines exceeds MAX_EDITOR_BUFFER_LINES' })
  }
  const maxLineChars = limitValue('MAX_LINE_LENGTH_CHARS')
  for (let i = 0; i < baseLines.length; i += 1) {
    const line = baseLines[i]
    if (typeof line !== 'string' || line.includes('\n') || line.includes('\r') || hasLoneSurrogate(line)) {
      return refuse('InvalidArgument', ctx, { field: `/draft/baseLines/${i}` })
    }
    if (codePointLength(line) > maxLineChars) {
      return refuse('OversizeInput', ctx, { field: `/draft/baseLines/${i}`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
    }
  }
  const operations = validateEditOperations(value.operations, undefined, ctx)
  if (!operations.ok) {
    return refuse(operations.refusal.name, ctx, {
      field: (operations.refusal.field ?? '/draft/operations').replace(/^\/operations/, '/draft/operations'),
      detail: operations.refusal.detail
    })
  }
  if (!isPlainObject(value.cursor)) return refuse('InvalidArgument', ctx, { field: '/draft/cursor' })
  const cursorLine = value.cursor.line
  const cursorColumn = value.cursor.column
  if (typeof cursorLine !== 'number' || !Number.isInteger(cursorLine) || cursorLine < 1 ||
      typeof cursorColumn !== 'number' || !Number.isInteger(cursorColumn) || cursorColumn < 1) {
    return refuse('InvalidArgument', ctx, { field: '/draft/cursor' })
  }
  const states: EditorDraftState[] = ['clean', 'dirty', 'saving', 'conflicted']
  if (typeof value.state !== 'string' || !states.includes(value.state as EditorDraftState)) {
    return refuse('ValueOutOfRange', ctx, { field: '/draft/state' })
  }
  if (typeof value.dirty !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/draft/dirty' })
  return ok({
    documentId: documentId.value,
    path: path.value,
    baseRevision: value.baseRevision,
    baseLines: [...baseLines] as string[],
    operations: operations.value,
    cursor: { line: cursorLine, column: cursorColumn },
    state: value.state as EditorDraftState,
    dirty: value.dirty
  })
}

export function addDraftOperation(
  draft: EditorDraft,
  op: EditOperation,
  ctx: CorrelationContext = DEFAULT_CTX
): Outcome<EditorDraft> {
  const validated = validateEditOperations([...draft.operations, op], undefined, ctx)
  if (!validated.ok) return validated
  // Ensure the buffer remains applicable to the current base lines before mutating the draft.
  const applied = applyEditOperations(draft.baseLines, validated.value)
  if (!applied.ok) return applied
  return ok({
    ...draft,
    operations: validated.value,
    state: 'dirty',
    dirty: true
  })
}

export function discardDraft(draft: EditorDraft): EditorDraft {
  return { ...draft, operations: [], state: 'clean', dirty: false }
}

export function rebaseDraft(draft: EditorDraft, baseRevision: number, baseLines: readonly string[]): EditorDraft {
  return { ...draft, baseRevision, baseLines: [...baseLines], state: draft.operations.length > 0 ? 'dirty' : 'clean', dirty: draft.operations.length > 0 }
}

export function resolveDraftConflict(draft: EditorDraft, baseRevision: number, baseLines: readonly string[]): EditorDraft {
  return rebaseDraft(draft, baseRevision, baseLines)
}

void ID_PATTERNS
