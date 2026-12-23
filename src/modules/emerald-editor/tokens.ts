export type TokenClass =
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'type'
  | 'function'
  | 'declaration'
  | 'invocation'
  | 'operator'
  | 'punctuation'
  | 'identifier'

export interface TokenSpan {
  readonly start: number
  readonly end: number
  readonly className: TokenClass
  readonly text: string
}

const KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'debugger', 'declare', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof',
  'interface', 'is', 'keyof', 'let', 'namespace', 'new', 'null', 'of', 'override', 'private',
  'protected', 'public', 'readonly', 'return', 'satisfies', 'set', 'static', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'with',
  'yield'
])

const OPERATOR_CHARS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^', '~', '?', ':'])
const PUNCTUATION_CHARS = new Set(['(', ')', '{', '}', '[', ']', ';', ',', '.'])

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57)
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

/**
 * Deterministic line tokenizer/colorizer for display. It never replaces the
 * parser graph; graph declaration/invocation hints (1-based columns) override
 * identifier classification. Spans are contiguous, non-overlapping, and cover
 * the full line; text is never interpreted as markup.
 */
export function tokenizeLine(
  line: string,
  graphHints: { readonly declarations?: readonly number[]; readonly invocations?: readonly number[] } = {}
): TokenSpan[] {
  if (typeof line !== 'string' || line.length === 0) return []
  const declarationCols = new Set((graphHints.declarations ?? []).filter((n) => Number.isInteger(n) && n >= 1))
  const invocationCols = new Set((graphHints.invocations ?? []).filter((n) => Number.isInteger(n) && n >= 1))
  const spans: TokenSpan[] = []
  const push = (start: number, end: number, className: TokenClass): void => {
    if (end <= start) return
    const text = line.slice(start, end)
    // Coalesce adjacent spans of the same class for a compact deterministic forest.
    const prev = spans[spans.length - 1]
    if (prev && prev.className === className && prev.end === start) {
      spans[spans.length - 1] = { start: prev.start, end, className, text: line.slice(prev.start, end) }
      return
    }
    spans.push({ start, end, className, text })
  }
  const len = line.length
  let i = 0
  while (i < len) {
    const ch = line[i]!
    const code = line.charCodeAt(i)
    // Whitespace: emitted as identifier/plain span to keep contiguous coverage.
    if (ch === ' ' || ch === '\t') {
      let j = i + 1
      while (j < len && (line[j] === ' ' || line[j] === '\t')) j += 1
      push(i, j, 'identifier')
      i = j
      continue
    }
    // Line comment
    if (ch === '/' && line[i + 1] === '/') {
      push(i, len, 'comment')
      i = len
      continue
    }
    // Block comment (on one line; unterminated runs to end of line)
    if (ch === '/' && line[i + 1] === '*') {
      let j = i + 2
      while (j < len && !(line[j] === '*' && line[j + 1] === '/')) j += 1
      j = j < len ? j + 2 : len
      push(i, j, 'comment')
      i = j
      continue
    }
    // Strings and template literals
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      let j = i + 1
      let closed = false
      while (j < len) {
        const c = line[j]!
        if (c === '\\') { j += 2; continue }
        if (c === quote) { j += 1; closed = true; break }
        j += 1
      }
      void closed
      push(i, Math.min(j, len), 'string')
      i = Math.min(j, len)
      continue
    }
    // Numbers
    if (isDigit(code) || (ch === '.' && i + 1 < len && isDigit(line.charCodeAt(i + 1)))) {
      let j = i + 1
      while (j < len) {
        const c = line[j]!
        const cc = line.charCodeAt(j)
        if (isIdentPart(cc) || c === '.' || c === '_' || ((c === '+' || c === '-') && (line[j - 1] === 'e' || line[j - 1] === 'E'))) {
          j += 1
        } else break
      }
      push(i, j, 'number')
      i = j
      continue
    }
    // Identifiers / keywords / hint overrides
    if (isIdentStart(code)) {
      let j = i + 1
      while (j < len && isIdentPart(line.charCodeAt(j))) j += 1
      const word = line.slice(i, j)
      const column = i + 1
      let cls: TokenClass
      if (declarationCols.has(column)) cls = 'declaration'
      else if (invocationCols.has(column)) cls = 'invocation'
      else if (KEYWORDS.has(word)) cls = 'keyword'
      else {
        // Look ahead past whitespace for call/type cues.
        let k = j
        while (k < len && (line[k] === ' ' || line[k] === '\t')) k += 1
        if (line[k] === '(') cls = 'function'
        else if (/^[A-Z]/.test(word)) cls = 'type'
        else cls = 'identifier'
      }
      push(i, j, cls)
      i = j
      continue
    }
    // Operators (coalesce runs of operator chars)
    if (OPERATOR_CHARS.has(ch)) {
      let j = i + 1
      while (j < len && OPERATOR_CHARS.has(line[j]!)) j += 1
      push(i, j, 'operator')
      i = j
      continue
    }
    // Punctuation
    if (PUNCTUATION_CHARS.has(ch)) {
      push(i, i + 1, 'punctuation')
      i += 1
      continue
    }
    // Any other single character remains covered as identifier text.
    push(i, i + 1, 'identifier')
    i += 1
  }
  return spans
}

export function tokensCoverLine(line: string, spans: readonly TokenSpan[]): boolean {
  let cursor = 0
  for (const span of spans) {
    if (span.start !== cursor || span.end < span.start || span.end > line.length) return false
    if (span.text !== line.slice(span.start, span.end)) return false
    cursor = span.end
  }
  return cursor === line.length
}
