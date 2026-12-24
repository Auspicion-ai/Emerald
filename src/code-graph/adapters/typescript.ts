import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { validateId, validateProjectPath } from '../../shared/emerald/validate.js'
import {
  CODE_GRAPH_SCHEMA,
  DECLARATION_KINDS,
  isFileRootPayload,
  type BlockNode,
  type CodeRelation,
  type DeclarationNode,
  type FileMeta,
  type FileRootNode,
  type InvocationNode,
  type LineNode,
  type ParserAdapterInput,
  type ParserPort,
  type SourceFileGraph
} from '../schema.js'
import { validateGraph } from '../validate.js'

const BUILTINS = new Set([
  'console', 'Math', 'JSON', 'Array', 'Object', 'Promise', 'String', 'Number', 'Boolean', 'Date', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'BigInt', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'require', 'globalThis', 'super', 'this', 'process'
])
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'try', 'catch', 'finally', 'else', 'do'])
const INVOCATION_EXCLUDE = new Set([
  ...CONTROL_WORDS, 'function', 'class', 'interface', 'type', 'enum', 'namespace', 'import', 'export',
  'const', 'let', 'var', 'new', 'return', 'typeof', 'instanceof', 'in', 'of', 'throw', 'await', 'async',
  'constructor', 'get', 'set', 'public', 'private', 'protected', 'static', 'readonly', 'abstract', 'declare',
  'extends', 'implements', 'from', 'as', 'default', 'case', 'break', 'continue', 'delete', 'void', 'yield'
])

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

class ParseTimeoutError extends Error {}
class TokenizeError extends Error {
  readonly field: string
  constructor(message: string, field: string) { super(message); this.field = field }
}
interface RawBlock {
  blockKind: string
  name?: string
  startLine: number
  endLine: number
  parentIndex: number | null
  ordinalInParent: number
}
interface RawDecl {
  declarationKind: string
  name: string
  line: number
  column: number
  endColumn: number
  scopeBlockIndex: number | null
  exported: boolean
  moduleSpecifier?: string
  importedName?: string
  importedColumn?: number
  importedEndColumn?: number
}
interface RawInv {
  invocationKind: string
  name: string
  line: number
  column: number
  endColumn: number
  scopeBlockIndex: number | null
}
function splitTopLevelCommas(input: string): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) {
      out.push({ text: input.slice(start, i), offset: start })
      start = i + 1
    }
  }
  out.push({ text: input.slice(start), offset: start })
  return out
}
const REGEX_PREFIX_WORDS = new Set(['return','case','throw','typeof','instanceof','in','of','delete','void','new','yield','await','else','do'])

function cpCol(line: string, utf16Index: number): number {
  return Array.from(line.slice(0, utf16Index)).length + 1
}

function cpLen(value: string): number {
  return Array.from(value).length
}

function tokenizeLines(lines: string[], startMs: number, now: () => number): string[] {
  const codeLines: string[] = []
  let state: 'normal' | 'blockComment' | 'template' | 'string' = 'normal'
  let stringQuote: string | null = null
  let lastSig = ''
  let lastWord = ''
  let tokens = 0
  const checkTime = (): void => {
    tokens += 1
    if (tokens % 256 === 0 && now() - startMs > limitValue('MAX_PARSE_TIMEOUT_MS')) throw new ParseTimeoutError('parse timeout')
  }
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]!
    const out = new Array<string>(line.length).fill(' ')
    let i = 0
    const recordNormal = (ch: string): void => {
      out[i] = ch
      if (!/\s/.test(ch)) {
        if (/[A-Za-z0-9_$]/.test(ch)) {
          // accumulate word; finalized when word ends
          lastSig = ch
        } else {
          if (lastWord !== '') lastWord = ''
          lastSig = ch
        }
      }
    }
    // collect identifier runs helper: at end of each normal char, detect word boundary in original line
    const updateWord = (index: number): void => {
      const ch = line[index]!
      if (/[A-Za-z0-9_$]/.test(ch)) {
        let j = index
        while (j > 0 && /[A-Za-z0-9_$]/.test(line[j - 1]!)) j -= 1
        let k = index + 1
        while (k < line.length && /[A-Za-z0-9_$]/.test(line[k]!)) k += 1
        lastWord = line.slice(j, k)
        lastSig = ch
      }
    }
    let stringContinued = false
    while (i < line.length) {
      checkTime()
      const ch = line[i]!
      if (state === 'blockComment') {
        if (ch === '*' && line[i + 1] === '/') { state = 'normal'; i += 2; continue }
        i += 1; continue
      }
      if (state === 'string') {
        if (ch === '\\') {
          if (i + 1 >= line.length) { stringContinued = true; i += 1; continue }
          i += 2; continue
        }
        if (ch === stringQuote) {
          out[i] = ch
          state = 'normal'
          stringQuote = null
          lastSig = ch
          lastWord = ''
          i += 1
          continue
        }
        i += 1; continue
      }
      if (state === 'template') {
        if (ch === '\\') { i += 2; continue }
        if (ch === '`') { state = 'normal'; i += 1; lastSig = '`'; lastWord = ''; continue }
        i += 1; continue
      }
      // normal state
      if (ch === '/' && line[i + 1] === '/') break
      if (ch === '/' && line[i + 1] === '*') { state = 'blockComment'; i += 2; continue }
      if (ch === '"' || ch === "'") {
        stringQuote = ch
        state = 'string'
        out[i] = ch
        i += 1
        lastSig = ch; lastWord = ''
        continue
      }
      if (ch === '`') { state = 'template'; i += 1; continue }
      if (ch === '/') {
        const regexAllowed = lastSig === '' || /[([{:;,=!?&|+\-*%^~<>]/.test(lastSig) || REGEX_PREFIX_WORDS.has(lastWord)
        if (regexAllowed) {
          i += 1
          let inClass = false
          let closed = false
          while (i < line.length) {
            const c = line[i]!
            if (c === '\\') { i += 2; continue }
            if (c === '[') inClass = true
            else if (c === ']') inClass = false
            else if (c === '/' && !inClass) { i += 1; closed = true; break }
            i += 1
          }
          if (!closed) throw new TokenizeError('unterminated regex literal', `line ${li + 1} column ${i + 1}`)
          while (i < line.length && /[a-z]/i.test(line[i]!)) i += 1
          lastSig = '0'; lastWord = ''
          continue
        }
      }
      if (ch === '}' || ch === ')' || ch === ']') { lastWord = ''; lastSig = ch }
      if (/[A-Za-z0-9_$]/.test(ch)) updateWord(i)
      recordNormal(ch)
      i += 1
      if (i < line.length && /\s/.test(ch)) lastWord = ''
    }
    if (state === 'string' && !stringContinued) {
      throw new TokenizeError('unterminated string literal', `line ${li + 1} column ${line.length + 1}`)
    }
    codeLines.push(out.join(''))
  }
  if (state === 'string') throw new TokenizeError('unterminated string literal', `line ${lines.length} column 1`)
  if (state === 'blockComment') throw new TokenizeError('unterminated block comment', `line ${lines.length} column 1`)
  if (state === 'template') throw new TokenizeError('unterminated template literal', `line ${lines.length} column 1`)
  // Delimiter balance on sanitized code lines
  const stack: { ch: string; line: number; col: number }[] = []
  const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']' }
  for (let li = 0; li < codeLines.length; li += 1) {
    const line = codeLines[li]!
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!
      if (ch === '{' || ch === '(' || ch === '[') stack.push({ ch, line: li + 1, col: cpCol(line, i) })
      else if (ch === '}' || ch === ')' || ch === ']') {
        const top = stack.pop()
        if (!top || pairs[top.ch] !== ch) throw new TokenizeError('unbalanced delimiter', `line ${li + 1} column ${cpCol(line, i)}`)
      }
    }
  }
  if (stack.length > 0) {
    const top = stack[stack.length - 1]!
    throw new TokenizeError('unterminated delimiter', `line ${top.line} column ${top.col}`)
  }
  return codeLines
}

function findBlockStarter(clean: string, topBlockKind: string | null): { blockKind: string; name?: string } | null {
  if (!clean.includes('{')) return null
  let m = /\b(class|interface|enum|namespace)\s+([A-Za-z_$][\w$]*)/.exec(clean)
  if (m) return { blockKind: m[1]!, name: m[2]! }
  m = /\bfunction\s+([A-Za-z_$][\w$]*)/.exec(clean)
  if (m) return { blockKind: 'function', name: m[1]! }
  m = /^\s*(if|for|while|switch|try|catch|finally|else|do)\b/.exec(clean)
  if (m) return { blockKind: 'control', name: m[1]! }
  if (topBlockKind === 'class' || topBlockKind === 'interface' || topBlockKind === 'namespace') {
    m = /^\s*(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*([A-Za-z_$][\w$]*)\s*\(/.exec(clean)
    if (m && !INVOCATION_EXCLUDE.has(m[1]!)) return { blockKind: 'method', name: m[1]! }
  }
  if (/\bconst\b|\blet\b|\bvar\b/.test(clean) && clean.includes('=>')) {
    m = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(clean)
    if (m) return { blockKind: 'function', name: m[1]! }
  }
  // Generic brace block (object/statement); only when not obviously a call/control.
  if (/^\s*(?:export\s+)?(?:const|let|var)?\s*[A-Za-z_$]/.test(clean) || /^\s*\{/.test(clean)) {
    const nm = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(clean)
    return { blockKind: 'statement', ...(nm ? { name: nm[1]! } : {}) }
  }
  return null
}

function buildRawBlocks(lines: string[], codeLines: string[], checkTime: () => void): { blocks: RawBlock[]; lineBlock: (number | null)[] } {
  const blocks: RawBlock[] = []
  const stack: { index: number; openDepth: number; blockKind: string; name?: string; startLine: number; parentIndex: number | null }[] = []
  const lineBlock: (number | null)[] = []
  let depth = 0
  for (let i = 0; i < lines.length; i += 1) {
    checkTime()
    const lineNo = i + 1
    const clean = codeLines[i]!
    const sanitized = codeLines[i]!
    const topKind = stack.length > 0 ? stack[stack.length - 1]!.blockKind : null
    const starter = findBlockStarter(clean, topKind)
    const opens = (sanitized.match(/\{/g) ?? []).length
    const closes = (sanitized.match(/\}/g) ?? []).length
    if (starter && opens > 0) {
      const parentIndex = stack.length > 0 ? stack[stack.length - 1]!.index : null
      const raw: RawBlock = {
        blockKind: starter.blockKind,
        ...(starter.name !== undefined ? { name: starter.name } : {}),
        startLine: lineNo,
        endLine: lineNo,
        parentIndex,
        ordinalInParent: 0
      }
      const idx = blocks.length
      blocks.push(raw)
      stack.push({ index: idx, openDepth: depth, blockKind: starter.blockKind, ...(starter.name !== undefined ? { name: starter.name } : {}), startLine: lineNo, parentIndex })
    }
    depth += opens - closes
    while (stack.length > 0 && depth <= stack[stack.length - 1]!.openDepth) {
      const top = stack.pop()!
      blocks[top.index]!.endLine = lineNo
    }
    lineBlock.push(null)
    void clean
  }
  // Recompute line ownership after all block ranges are final.
  for (let ln = 0; ln < lines.length; ln += 1) {
    checkTime()
    const lineNo = ln + 1
    let owner: number | null = null
    let bestRange = Number.POSITIVE_INFINITY
    let bestDepth = -1
    for (let j = 0; j < blocks.length; j += 1) {
      const b = blocks[j]!
      if (b.startLine <= lineNo && lineNo <= b.endLine) {
        const range = b.endLine - b.startLine
        let depth = 0
        let p = b.parentIndex
        while (p !== null && p >= 0) { depth += 1; p = blocks[p]!.parentIndex }
        if (range < bestRange || (range === bestRange && depth > bestDepth)) {
          owner = j; bestRange = range; bestDepth = depth
        }
      }
    }
    lineBlock[ln] = owner
  }
  // Sort siblings deterministically and assign ordinalInParent
  const byParent = new Map<number | null, number[]>()
  for (let i = 0; i < blocks.length; i += 1) {
    const p = blocks[i]!.parentIndex
    const list = byParent.get(p) ?? []
    list.push(i)
    byParent.set(p, list)
  }
  for (const [, indices] of byParent) {
    indices.sort((a, b) => blocks[a]!.startLine - blocks[b]!.startLine || blocks[a]!.endLine - blocks[b]!.endLine || ((blocks[a]!.name ?? '') < (blocks[b]!.name ?? '') ? -1 : (blocks[a]!.name ?? '') > (blocks[b]!.name ?? '') ? 1 : 0))
    indices.forEach((idx, ordinal) => { blocks[idx]!.ordinalInParent = ordinal })
  }
  return { blocks, lineBlock }
}

function scanDeclarations(originalLines: string[], codeLines: string[], blocks: RawBlock[], lineBlock: (number | null)[], checkTime: () => void): RawDecl[] {
  const decls: RawDecl[] = []
  for (let i = 0; i < codeLines.length; i += 1) {
    checkTime()
    const lineNo = i + 1
    const origLine = originalLines[i]!
    const line = codeLines[i]!
    if (line.trim() === '') continue
    const scope = lineBlock[i] ?? null
    const addAt = (
      declarationKind: string,
      name: string,
      utf16Index: number,
      exported: boolean,
      moduleSpecifier?: string,
      imported?: { name: string; utf16Index: number }
    ): void => {
      if (!DECLARATION_KINDS.includes(declarationKind)) return
      const column = cpCol(origLine, utf16Index)
      if (decls.some((d) => d.line === lineNo && d.name === name && d.declarationKind === declarationKind && d.column === column)) return
      const importedColumn = imported ? cpCol(origLine, imported.utf16Index) : undefined
      decls.push({
        declarationKind,
        name,
        line: lineNo,
        column,
        endColumn: column + cpLen(name),
        scopeBlockIndex: scope,
        exported,
        ...(moduleSpecifier !== undefined ? { moduleSpecifier } : {}),
        ...(imported && importedColumn !== undefined
          ? { importedName: imported.name, importedColumn, importedEndColumn: importedColumn + cpLen(imported.name) }
          : {})
      })
    }
    const exportPrefix = /^\s*export\s+/.test(line)
    let m = /^\s*(?:export\s+)?(?:const|let|var)\s+(.+)$/.exec(line)
    if (m) {
      const kind = /\b(const|let|var)\b/.exec(line)![1]!
      const rest = m[1]!
      const baseOffset = line.indexOf(rest)
      for (const seg of splitTopLevelCommas(rest)) {
        const nm = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(seg.text)
        if (nm) {
          const idx = line.indexOf(nm[1]!, baseOffset + seg.offset)
          addAt(kind, nm[1]!, idx, exportPrefix)
        }
      }
      continue
    }
    m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (m) {
      const idx = line.indexOf(m[1]!, line.indexOf('function') + 8)
      addAt('function', m[1]!, idx, exportPrefix)
      continue
    }
    m = /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (m) {
      const idx = line.indexOf(m[2]!, line.indexOf(m[1]!) + m[1]!.length)
      addAt(m[1]!, m[2]!, idx, exportPrefix)
      continue
    }
    m = /^\s*import\s+(?:type\s+)?(.+?)\s+from\s+['"]/.exec(line)
    if (m) {
      const clause = m[1]!
      const base = line.indexOf(clause)
      const specMatch = /from\s+['"]([^'"]+)['"]/.exec(origLine)
      const moduleSpecifier = specMatch ? specMatch[1] : undefined
      const named = /\{([^}]+)\}/.exec(clause)
      if (named) {
        let searchFrom = base + named.index + 1
        for (const part of named[1]!.split(',')) {
          const aliasMatch = /^\s*([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(part)
          if (aliasMatch) {
            const importedName = aliasMatch[1]!
            const localName = aliasMatch[2]!
            const importedIdx = line.indexOf(importedName, searchFrom)
            const localIdx = line.indexOf(localName, Math.max(importedIdx + importedName.length, searchFrom))
            if (importedIdx >= 0 && localIdx >= 0) {
              addAt('import', localName, localIdx, false, moduleSpecifier, { name: importedName, utf16Index: importedIdx })
              searchFrom = localIdx + localName.length
            }
            continue
          }
          const name = part.trim()
          if (name && /^[A-Za-z_$][\w$]*$/.test(name)) {
            const idx = line.indexOf(name, searchFrom)
            if (idx >= 0) {
              addAt('import', name, idx, false, moduleSpecifier)
              searchFrom = idx + name.length
            }
          }
        }
      } else {
        const def = /^(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)/.exec(clause.trim())
        if (def) {
          const idx = line.indexOf(def[1]!, base)
          addAt('import', def[1]!, idx, false, moduleSpecifier)
        }
      }
      continue
    }
    // Method declaration inside an enclosing class/interface/namespace block
    let encl = scope
    let insideContainer = false
    while (encl !== null && encl >= 0) {
      const kind = blocks[encl]?.blockKind
      if (kind === 'class' || kind === 'interface' || kind === 'namespace') { insideContainer = true; break }
      encl = blocks[encl]?.parentIndex ?? null
    }
    if (insideContainer) {
      m = /^\s*(?:(?:public|private|protected|static|async|readonly|override|get|set|abstract)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^={]+)?\{?\s*$/.exec(line)
      if (m && !INVOCATION_EXCLUDE.has(m[1]!)) {
        const idx = line.indexOf(m[1]!, line.indexOf(m[1]!))
        addAt('method', m[1]!, idx, false)
      }
    }
  }
  return decls
}

function scanInvocations(originalLines: string[], codeLines: string[], blocks: RawBlock[], lineBlock: (number | null)[], decls: RawDecl[], checkTime: () => void): RawInv[] {
  const invs: RawInv[] = []
  const keywordSet = new Set([...INVOCATION_EXCLUDE, ...BUILTINS])
  for (let i = 0; i < codeLines.length; i += 1) {
    checkTime()
    const lineNo = i + 1
    const origLine = originalLines[i]!
    const line = codeLines[i]!
    if (line.trim() === '' || /^\s*import\b/.test(line)) continue
    const scope = lineBlock[i] ?? null
    const declAtLine = decls.filter((d) => d.line === lineNo)
    const skipPos = new Set<number>()
    for (const m of line.matchAll(/\bnew\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1]!
      const idx = m.index! + m[0].indexOf(name)
      if (keywordSet.has(name)) continue
      skipPos.add(idx)
      const col = cpCol(origLine, idx)
      invs.push({ invocationKind: 'construction', name, line: lineNo, column: col, endColumn: col + cpLen(name), scopeBlockIndex: scope })
    }
    for (const m of line.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1]!
      const idx = m.index!
      if (skipPos.has(idx)) continue
      if (keywordSet.has(name)) continue
      if (declAtLine.some((d) => d.column === cpCol(origLine, idx) && d.name === name)) continue
      if (line.slice(0, idx).trim().endsWith('.')) {
        // member call still an invocation; keep
      }
      const col = cpCol(origLine, idx)
      invs.push({ invocationKind: 'call', name, line: lineNo, column: col, endColumn: col + cpLen(name), scopeBlockIndex: scope })
    }
  }
  return invs
}

function blockAncestors(blocks: RawBlock[], idx: number | null): (number | null)[] {
  const out: (number | null)[] = []
  let cur = idx
  while (cur !== null && cur >= 0) {
    out.push(cur)
    cur = blocks[cur]!.parentIndex
  }
  out.push(null)
  return out
}

function parseSource(input: ParserAdapterInput, deps: { clock: { now(): string }; fault?: (point: string, context: { correlationId: string; operation: string }) => boolean }, adapterVersion: string): Outcome<SourceFileGraph> {
  const ctx: CorrelationContext = { correlationId: input.correlationId }
  const startMs = (() => { try { const v = Date.parse(deps.clock.now()); return Number.isFinite(v) ? v : 0 } catch { return 0 } })()
  const now = (): number => { try { const v = Date.parse(deps.clock.now()); return Number.isFinite(v) ? v : startMs } catch { return startMs } }
  try {
    let prev: SourceFileGraph | undefined
    if (input.previousGraph !== undefined) {
      const pv = validateGraph({ graph: input.previousGraph, correlationId: input.correlationId })
      if (!pv.ok) return refuse(pv.refusal.name, ctx, { field: pv.refusal.field, detail: pv.refusal.detail ?? 'invalid previousGraph' })
      prev = pv.value.graph
    }
    if (typeof input.text !== 'string') return refuse('InvalidArgument', ctx, { field: 'text' })
    if (hasLoneSurrogate(input.text)) return refuse('ParseFailed', ctx, { field: 'line 1 column 1', detail: 'invalid Unicode text' })
    if (Buffer.byteLength(input.text, 'utf8') > limitValue('MAX_SOURCE_FILE_BYTES')) {
      return refuse('FileTooLarge', ctx, { field: 'text', detail: 'source exceeds MAX_SOURCE_FILE_BYTES' })
    }
    const originalEol = input.text.includes('\r\n') ? 'crlf' : 'lf'
    const normalized = input.text.replace(/\r\n?/g, '\n')
    const finalNewline = normalized.endsWith('\n')
    const lines = normalized === '' ? [] : (finalNewline ? normalized.slice(0, -1) : normalized).split('\n')
    if (lines.length > limitValue('MAX_SOURCE_FILE_LINES')) {
      return refuse('OversizeInput', ctx, { field: 'lines', detail: 'source exceeds MAX_SOURCE_FILE_LINES' })
    }
    for (let i = 0; i < lines.length; i += 1) {
      if (Array.from(lines[i]!).length > limitValue('MAX_LINE_LENGTH_CHARS')) {
        return refuse('OversizeInput', ctx, { field: `line ${i + 1}`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
      }
    }
    if (deps.fault?.('parser.timeout', { correlationId: input.correlationId, operation: 'parseFile' })) {
      return refuse('ParseTimeout', ctx, { field: 'line 1 column 1', detail: 'parse timeout fault' })
    }
    if (deps.fault?.('parser.tokenize', { correlationId: input.correlationId, operation: 'parseFile' })) {
      return refuse('ParseFailed', ctx, { field: 'line 1 column 1', detail: 'tokenizer fault' })
    }
    const codeLines = tokenizeLines(lines, startMs, now)
    if (now() - startMs > limitValue('MAX_PARSE_TIMEOUT_MS')) {
      return refuse('ParseTimeout', ctx, { field: 'line 1 column 1', detail: 'parse timeout' })
    }
    const checkTime = (): void => { if (now() - startMs > limitValue('MAX_PARSE_TIMEOUT_MS')) throw new ParseTimeoutError('parse timeout') }
    const { blocks, lineBlock } = buildRawBlocks(lines, codeLines, checkTime)
    if (blocks.length > limitValue('MAX_BLOCKS_PER_FILE')) {
      return refuse('OversizeInput', ctx, { field: 'blocks', detail: 'blocks exceeds MAX_BLOCKS_PER_FILE' })
    }
    // depth check
    for (let i = 0; i < blocks.length; i += 1) {
      let depth = 1
      let p = blocks[i]!.parentIndex
      while (p !== null && p >= 0) { depth += 1; p = blocks[p]!.parentIndex }
      if (depth > limitValue('MAX_BLOCK_DEPTH')) {
        return refuse('OversizeInput', ctx, { field: `line ${blocks[i]!.startLine}`, detail: 'block depth exceeds MAX_BLOCK_DEPTH' })
      }
    }
    const rawDecls = scanDeclarations(lines, codeLines, blocks, lineBlock, checkTime)
    for (const raw of rawDecls) {
      const si = raw.scopeBlockIndex
      if (si !== null) {
        const b = blocks[si]!
        if (b.startLine === raw.line && b.name === raw.name &&
            (b.blockKind === raw.declarationKind || (b.blockKind === 'method' && raw.declarationKind === 'method') ||
             (b.blockKind === 'function' && raw.declarationKind === 'function'))) {
          raw.scopeBlockIndex = b.parentIndex
        }
      }
    }
    const rawInvs = scanInvocations(lines, codeLines, blocks, lineBlock, rawDecls, checkTime)

    if (prev && !isFileRootPayload(prev.root.value)) {
      return refuse('SchemaMismatch', ctx, { field: 'previousGraph', detail: 'previousGraph must be a source-file graph' })
    }
    let nextLocalId = prev && isFileRootPayload(prev.root.value) ? prev.root.value.nextLocalId : 1
    const usedOldIds = new Set<string>()
    const allocateId = (prefix: 'b' | 'l' | 'd' | 'i', reuse?: string): string => {
      if (reuse && !usedOldIds.has(reuse)) {
        usedOldIds.add(reuse)
        return reuse
      }
      if (prev) {
        // Ensure we never collide with any old id even if reused tracking missed it
        while (prev.blocks.some((b) => b.id === `${prefix}:${nextLocalId}`) ||
               prev.lines.some((l) => l.id === `${prefix}:${nextLocalId}`) ||
               prev.declarations.some((d) => d.id === `${prefix}:${nextLocalId}`) ||
               prev.invocations.some((i) => i.id === `${prefix}:${nextLocalId}`)) {
          nextLocalId += 1
        }
      }
      const id = `${prefix}:${nextLocalId}`
      nextLocalId += 1
      return id
    }

    // Allocate/reconcile blocks
    const oldBlocks = prev ? [...prev.blocks] : []
    const usedOldBlockIds = new Set<string>()
    const blockIds: string[] = []
    const findOldBlock = (raw: RawBlock): string | undefined => {
      for (const ob of oldBlocks) {
        if (usedOldBlockIds.has(ob.id)) continue
        if (ob.blockKind === raw.blockKind && ob.name === raw.name && ob.startLine === raw.startLine && ob.endLine === raw.endLine &&
            ob.parentId === (raw.parentIndex === null ? 'f:root' : blockIds[raw.parentIndex]!)) return ob.id
      }
      return undefined
    }
    const blockNodes: BlockNode[] = []
    for (let i = 0; i < blocks.length; i += 1) {
      const raw = blocks[i]!
      const reuse = findOldBlock(raw)
      if (reuse) usedOldBlockIds.add(reuse)
      const id = allocateId('b', reuse)
      blockIds.push(id)
      const parentId = raw.parentIndex === null ? 'f:root' : blockIds[raw.parentIndex]!
      blockNodes.push({
        id,
        parentId,
        blockKind: raw.blockKind,
        ...(raw.name !== undefined ? { name: raw.name } : {}),
        startLine: raw.startLine,
        endLine: raw.endLine,
        ordinalInParent: raw.ordinalInParent
      })
    }
    // Recompute lineBlock IDs from block nodes (same parent as raw logic)
    const oldLines = prev ? [...prev.lines] : []
    const usedOldLineIds = new Set<string>()
    const lineIds: string[] = []
    const lineReuse: (string | undefined)[] = new Array(lines.length).fill(undefined)
    // D-30 insertion-stable line identity: order-preserving exact-text alignment.
    // Unchanged lines keep their previous node IDs across insertions/deletions;
    // ambiguous duplicate matches are resolved deterministically (earliest order).
    const oldText = oldLines.map((l) => l.text)
    const newText = lines
    if (oldLines.length > 0 && lines.length > 0) {
      if (oldLines.length * lines.length <= 1_000_000) {
        const n = oldLines.length, m = lines.length
        const dp = new Uint32Array((n + 1) * (m + 1))
        const at = (i: number, j: number): number => i * (m + 1) + j
        for (let i = n - 1; i >= 0; i -= 1) {
          for (let j = m - 1; j >= 0; j -= 1) {
            const diag = dp[at(i + 1, j + 1)]!, down = dp[at(i + 1, j)]!, right = dp[at(i, j + 1)]!
            dp[at(i, j)] = oldText[i] === newText[j] ? diag + 1 : Math.max(down, right)
          }
        }
        let i = 0, j = 0
        while (i < n && j < m) {
          if (oldText[i] === newText[j]) {
            lineReuse[j] = oldLines[i]!.id
            usedOldLineIds.add(oldLines[i]!.id)
            i += 1; j += 1
          } else if (dp[at(i + 1, j)]! >= dp[at(i, j + 1)]!) i += 1
          else j += 1
        }
      } else {
        // Bounded greedy fallback for huge files: earliest unused matching old line.
        let oldCursor = 0
        for (let j = 0; j < lines.length; j += 1) {
          for (let i = oldCursor; i < oldLines.length; i += 1) {
            if (!usedOldLineIds.has(oldLines[i]!.id) && oldLines[i]!.text === lines[j]) {
              lineReuse[j] = oldLines[i]!.id
              usedOldLineIds.add(oldLines[i]!.id)
              oldCursor = i + 1
              break
            }
          }
        }
      }
    }
    const lineNodes: LineNode[] = []
    for (let i = 0; i < lines.length; i += 1) {
      const rawOwner = lineBlock[i] ?? null
      const parentBlockId = rawOwner === null ? null : blockIds[rawOwner]!
      const id = allocateId('l', lineReuse[i])
      lineIds.push(id)
      lineNodes.push({ id, line: i + 1, text: lines[i]!, parentBlockId })
    }
    // Declarations allocate/reconcile
    const oldDecls = prev ? [...prev.declarations] : []
    const usedOldDeclIds = new Set<string>()
    const usedOldSymbols = new Set<string>()
    const declarationNodes: DeclarationNode[] = []
    const declIdByRawIndex: string[] = []
    for (let i = 0; i < rawDecls.length; i += 1) {
      const raw = rawDecls[i]!
      const scopeBlockId = raw.scopeBlockIndex === null ? 'f:root' : blockIds[raw.scopeBlockIndex]!
      const oldMatch = oldDecls.find((d) => !usedOldDeclIds.has(d.id) &&
        d.declarationKind === raw.declarationKind && d.name === raw.name && d.line === raw.line && d.scopeBlockId === scopeBlockId)
      let reuse: string | undefined
      if (oldMatch) { usedOldDeclIds.add(oldMatch.id); reuse = oldMatch.id }
      const id = allocateId('d', reuse)
      let symbolId: string
      const oldSym = oldMatch && !usedOldSymbols.has(oldMatch.symbolId) ? oldMatch.symbolId : undefined
      if (oldSym) { usedOldSymbols.add(oldSym); symbolId = oldSym }
      else {
        const symNum = Number(id.slice(2))
        symbolId = `sym:${symNum}`
        while (usedOldSymbols.has(symbolId)) symbolId = `sym:${++nextLocalId}`
        usedOldSymbols.add(symbolId)
      }
      declIdByRawIndex.push(id)
      declarationNodes.push({
        id,
        parentLine: lineIds[raw.line - 1]!,
        declarationKind: raw.declarationKind,
        name: raw.name,
        symbolId,
        scopeBlockId,
        line: raw.line,
        column: raw.column,
        endColumn: raw.endColumn,
        exported: raw.exported,
        ...(raw.moduleSpecifier !== undefined ? { moduleSpecifier: raw.moduleSpecifier } : {}),
        ...(raw.importedName !== undefined && raw.importedColumn !== undefined && raw.importedEndColumn !== undefined
          ? { importedName: raw.importedName, importedColumn: raw.importedColumn, importedEndColumn: raw.importedEndColumn }
          : {})
      })
    }
    // Invocations allocate/reconcile and resolve
    const oldInvs = prev ? [...prev.invocations] : []
    const usedOldInvIds = new Set<string>()
    const invocationNodes: InvocationNode[] = []
    for (const raw of rawInvs) {
      const scopeBlockId = raw.scopeBlockIndex === null ? 'f:root' : blockIds[raw.scopeBlockIndex]!
      const ancestors = blockAncestors(blocks, raw.scopeBlockIndex)
      const ancestorIds = new Set(ancestors.map((idx) => idx === null ? 'f:root' : blockIds[idx]!))
      const candidates = declarationNodes.filter((d) =>
        d.name === raw.name &&
        ancestorIds.has(d.scopeBlockId) &&
        (d.line < raw.line || (d.line === raw.line && d.column < raw.column))
      )
      let resolution: 'resolved' | 'external' | 'unresolved' = 'unresolved'
      let target: InvocationNode['target'] = null
      if (candidates.length === 1) {
        resolution = 'resolved'
        target = { documentId: null, nodeId: candidates[0]!.id, symbolId: candidates[0]!.symbolId }
      } else if (candidates.length === 0 && BUILTINS.has(raw.name)) {
        resolution = 'external'
      }
      const oldMatch = oldInvs.find((inv) => !usedOldInvIds.has(inv.id) &&
        inv.invocationKind === raw.invocationKind && inv.name === raw.name && inv.line === raw.line && inv.scopeBlockId === scopeBlockId)
      let reuse: string | undefined
      if (oldMatch) { usedOldInvIds.add(oldMatch.id); reuse = oldMatch.id }
      const id = allocateId('i', reuse)
      invocationNodes.push({
        id,
        parentLine: lineIds[raw.line - 1]!,
        invocationKind: raw.invocationKind,
        name: raw.name,
        scopeBlockId,
        line: raw.line,
        column: raw.column,
        endColumn: raw.endColumn,
        resolution,
        target
      })
    }
    // Relations
    const relations: CodeRelation[] = []
    for (const d of declarationNodes) {
      relations.push({
        from: { documentId: null, nodeId: d.scopeBlockId },
        to: { documentId: null, nodeId: d.id },
        relationType: 'declares',
        resolution: 'local'
      })
    }
    for (const d of declarationNodes) {
      if (d.declarationKind === 'import') {
        relations.push({ from: { documentId: null, nodeId: d.id }, to: { documentId: null, nodeId: 'f:root' }, relationType: 'imports', resolution: 'local' })
      }
      if (d.exported) {
        relations.push({ from: { documentId: null, nodeId: d.id }, to: { documentId: null, nodeId: 'f:root' }, relationType: 'exports', resolution: 'local' })
      }
    }
    for (const inv of invocationNodes) {
      if (inv.resolution === 'resolved' && inv.target) {
        relations.push({
          from: { documentId: null, nodeId: inv.id },
          to: { documentId: null, nodeId: inv.target.nodeId },
          relationType: inv.invocationKind === 'construction' ? 'constructs' : 'calls',
          resolution: 'local'
        })
      }
    }
    const contentHash = createHash('sha256').update(input.text, 'utf8').digest('hex')
    const file: FileMeta = {
      path: input.path,
      language: input.language,
      contentHash,
      finalNewline,
      lineCount: lines.length,
      originalEol,
      adapterVersion
    }
    const root: FileRootNode = {
      id: 'f:root',
      value: {
        kind: 'file',
        schema: CODE_GRAPH_SCHEMA,
        path: file.path,
        language: file.language,
        finalNewline,
        lineCount: lines.length,
        contentHash,
        blockCount: blockNodes.length,
        nextLocalId: Math.max(nextLocalId, 1),
        originalEol,
        adapterVersion
      }
    }
    const graph: SourceFileGraph = {
      schema: CODE_GRAPH_SCHEMA,
      documentType: 'source-file',
      file,
      root,
      blocks: blockNodes,
      lines: lineNodes,
      declarations: declarationNodes,
      invocations: invocationNodes,
      relations
    }
    const validated = validateGraph({ graph, correlationId: input.correlationId })
    if (!validated.ok) return validated
    return ok(validated.value.graph)
  } catch (e) {
    if (e instanceof ParseTimeoutError) return refuse('ParseTimeout', ctx, { field: 'line 1 column 1', detail: 'parse timeout' })
    if (e instanceof TokenizeError) return refuse('ParseFailed', ctx, { field: e.field, detail: e.message })
    return refuse('ParseFailed', ctx, { field: 'line 1 column 1', detail: 'parser failed' })
  }
}

export function createTypeScriptAdapter(language = 'typescript', adapterVersion = '1.0.0'): ParserPort {
  return {
    language,
    adapterVersion,
    async parse(input, deps) {
      const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
      if (!input || typeof input !== 'object' || input.language !== language) {
        return refuse('UnsupportedLanguage', ctx, { field: 'language' })
      }
      const path = validateProjectPath(input.path, ctx)
      if (!path.ok) return refuse(path.refusal.name, ctx, { field: path.refusal.field, detail: path.refusal.detail })
      const corr = validateId('correlation', input.correlationId, ctx)
      if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: corr.refusal.field ?? 'correlationId' })
      return parseSource(input, deps, adapterVersion)
    }
  }
}

export const typescriptAdapter = createTypeScriptAdapter('typescript')
export const javascriptAdapter = createTypeScriptAdapter('javascript')
