import { limitValue } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import { validateGraph } from './validate.js'
import { javascriptAdapter, typescriptAdapter } from './adapters/typescript.js'
import type { ParseDeps, ParseFileInput, ParserPort, ParserRegistry, SourceFileGraph } from './schema.js'

export function createParserRegistry(adapters: readonly ParserPort[]): Outcome<ParserRegistry> {
  const ctx: CorrelationContext = { correlationId: 'parser-registry' }
  if (!Array.isArray(adapters)) return refuse('InvalidArgument', ctx, { field: 'adapters', detail: 'expected adapter array' })
  const map = new Map<string, ParserPort>()
  for (let i = 0; i < adapters.length; i += 1) {
    const adapter = adapters[i]
    if (!adapter || typeof adapter !== 'object' || typeof adapter.language !== 'string' || adapter.language.length === 0 ||
        typeof adapter.adapterVersion !== 'string' || adapter.adapterVersion.length === 0 || typeof adapter.parse !== 'function') {
      return refuse('InvalidArgument', ctx, { field: `adapters/${i}`, detail: 'invalid parser adapter' })
    }
    if (map.has(adapter.language)) {
      return refuse('InvalidArgument', ctx, { field: `adapters/${i}/language`, detail: 'duplicate parser language' })
    }
    map.set(adapter.language, adapter)
  }
  const frozen = new Map(map)
  return ok(Object.freeze({ resolve: (language: string): ParserPort | undefined => frozen.get(language) }))
}

let defaultRegistryCache: ParserRegistry | undefined
export function defaultParserRegistry(): ParserRegistry {
  if (!defaultRegistryCache) {
    const result = createParserRegistry([typescriptAdapter, javascriptAdapter])
    if (!result.ok) throw new Error('built-in parser registry invalid')
    defaultRegistryCache = result.value
  }
  return defaultRegistryCache
}

export async function parseFile(
  input: ParseFileInput,
  deps: ParseDeps
): Promise<Outcome<SourceFileGraph>> {
  const ctx: CorrelationContext = input && typeof input === 'object' && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected ParseFileInput object' })
    const allowed = new Set(['path', 'language', 'text', 'previousGraph', 'correlationId'])
    for (const k of Object.keys(input)) {
      if (!allowed.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
    }
    for (const k of ['path', 'language', 'text', 'correlationId']) {
      if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) {
        return refuse('MissingField', ctx, { field: `/${k}` })
      }
    }
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId', detail: corr.refusal.detail ?? 'invalid correlationId' })
    const path = validateProjectPath(input.path, ctx)
    if (!path.ok) return refuse(path.refusal.name, ctx, { field: '/path', detail: path.refusal.detail ?? 'invalid path' })
    if (typeof input.language !== 'string' || input.language.length === 0) {
      return refuse('InvalidArgument', ctx, { field: '/language' })
    }
    if (typeof input.text !== 'string') return refuse('InvalidArgument', ctx, { field: '/text' })
    if (input.previousGraph !== undefined) {
      const prev = validateGraph({ graph: input.previousGraph, correlationId: corr.value })
      if (!prev.ok) return refuse(prev.refusal.name, ctx, { field: prev.refusal.field, detail: prev.refusal.detail ?? 'invalid previousGraph' })
    }
    if (!deps || typeof deps !== 'object' || !deps.clock || typeof deps.clock.now !== 'function') {
      return refuse('InvalidArgument', ctx, { field: 'deps', detail: 'clock dependency required' })
    }
    if (deps.fault !== undefined && typeof deps.fault !== 'function') {
      return refuse('InvalidArgument', ctx, { field: 'deps/fault' })
    }
    if (deps.parsers !== undefined && (deps.parsers === null || typeof deps.parsers !== 'object' || typeof deps.parsers.resolve !== 'function')) {
      return refuse('InvalidArgument', ctx, { field: 'deps/parsers', detail: 'parser registry must expose resolve()' })
    }
    if (Buffer.byteLength(input.text, 'utf8') > limitValue('MAX_SOURCE_FILE_BYTES')) {
      return refuse('FileTooLarge', ctx, { field: '/text', detail: 'source exceeds MAX_SOURCE_FILE_BYTES' })
    }
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(input.text)) {
      return refuse('ParseFailed', ctx, { field: 'line 1 column 1', detail: 'invalid Unicode text' })
    }
    const normalized = input.text.replace(/\r\n?/g, '\n')
    const finalNewline = normalized.endsWith('\n')
    const lines = normalized === '' ? [] : (finalNewline ? normalized.slice(0, -1) : normalized).split('\n')
    if (lines.length > limitValue('MAX_SOURCE_FILE_LINES')) {
      return refuse('OversizeInput', ctx, { field: '/text', detail: 'source exceeds MAX_SOURCE_FILE_LINES' })
    }
    for (let i = 0; i < lines.length; i += 1) {
      if (Array.from(lines[i]!).length > limitValue('MAX_LINE_LENGTH_CHARS')) {
        return refuse('OversizeInput', ctx, { field: `/line ${i + 1}`, detail: 'line exceeds MAX_LINE_LENGTH_CHARS' })
      }
    }
    const registry = deps.parsers ?? defaultParserRegistry()
    const adapter = registry.resolve(input.language)
    if (!adapter) return refuse('UnsupportedLanguage', ctx, { field: 'language', detail: 'unregistered language adapter' })
    const parsed = await adapter.parse(
      {
        path: path.value,
        language: input.language,
        text: input.text,
        ...(input.previousGraph !== undefined ? { previousGraph: input.previousGraph } : {}),
        correlationId: corr.value
      },
      { clock: deps.clock, ...(deps.fault !== undefined ? { fault: deps.fault } : {}) }
    )
    if (!parsed.ok) return parsed
    const validated = validateGraph({ graph: parsed.value, correlationId: corr.value })
    if (!validated.ok) return validated
    return ok(validated.value.graph)
  } catch {
    return refuse('InternalError', ctx, { field: '/', detail: 'unexpected parse failure' })
  }
}
