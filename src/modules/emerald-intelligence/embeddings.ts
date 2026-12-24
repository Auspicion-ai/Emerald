import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { EmbeddingPort } from '../../shared/emerald/ports.js'
import { compareStrings } from '../../shared/emerald/ordering.js'

export interface EmbeddingVectorRecord {
  readonly vector: readonly number[]
  readonly providerId: string
  readonly at: string
}

export interface EmbeddingCacheDeps {
  readonly maxEntries?: number
  readonly clock?: { now(): string }
  readonly limits?: { readonly [key: string]: number | undefined }
  readonly fault?: (point: string, ctx: { readonly correlationId: string; readonly operation: string }) => boolean
}

function limitFrom(limits: { readonly [key: string]: number | undefined } | undefined, key: string): number {
  const override = limits?.[key]
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return override
  return limitValue(key)
}

function cpLength(value: string): number {
  return Array.from(value).length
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

function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function validateEmbeddingInputs(
  texts: unknown,
  ctx: CorrelationContext,
  limits?: { readonly [key: string]: number | undefined }
): Outcome<string[]> {
  if (!Array.isArray(texts) || texts.length === 0) {
    return refuse('InvalidArgument', ctx, { field: '/texts', detail: 'expected non-empty string array' })
  }
  if (texts.length > limitFrom(limits, 'MAX_ATTRIBUTION_CANDIDATES')) {
    return refuse('OversizeInput', ctx, { field: '/texts', detail: 'batch exceeds MAX_ATTRIBUTION_CANDIDATES' })
  }
  const maxChars = limitFrom(limits, 'MAX_EMBEDDING_INPUT_CHARS')
  const out: string[] = []
  for (let i = 0; i < texts.length; i += 1) {
    const text = texts[i]
    if (typeof text !== 'string' || text.length === 0) {
      return refuse('InvalidArgument', ctx, { field: `/texts/${i}`, detail: 'expected non-empty string' })
    }
    if (hasLoneSurrogate(text)) {
      return refuse('InvalidArgument', ctx, { field: `/texts/${i}`, detail: 'string contains lone surrogate' })
    }
    if (cpLength(text) > maxChars) {
      return refuse('OversizeInput', ctx, { field: `/texts/${i}`, detail: 'input exceeds MAX_EMBEDDING_INPUT_CHARS' })
    }
    out.push(text)
  }
  return ok(out)
}

export function validateEmbeddingResult(
  value: unknown,
  expectedCount: number,
  ctx: CorrelationContext
): Outcome<{ readonly vectors: readonly (readonly number[])[]; readonly dimension: number; readonly providerId: string }> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return refuse('ProviderError', ctx, { field: '/embeddings', detail: 'malformed embedding result' })
  }
  const v = value as Record<string, unknown>
  const allowed = new Set(['vectors', 'dimension', 'providerId'])
  for (const key of Object.keys(v)) {
    if (!allowed.has(key)) return refuse('ProviderError', ctx, { field: `/embeddings/${key}`, detail: 'unexpected embedding result field' })
  }
  if (typeof v.providerId !== 'string' || v.providerId.length === 0 || v.providerId.length > 128) {
    return refuse('ProviderError', ctx, { field: '/embeddings/providerId', detail: 'invalid provider id' })
  }
  if (typeof v.dimension !== 'number' || !Number.isInteger(v.dimension) || v.dimension < 1) {
    return refuse('ProviderError', ctx, { field: '/embeddings/dimension', detail: 'invalid embedding dimension' })
  }
  if (!Array.isArray(v.vectors) || v.vectors.length !== expectedCount) {
    return refuse('ProviderError', ctx, { field: '/embeddings/vectors', detail: 'embedding count mismatch' })
  }
  const vectors: number[][] = []
  for (let i = 0; i < v.vectors.length; i += 1) {
    const raw = v.vectors[i]
    if (!Array.isArray(raw) || raw.length !== v.dimension) {
      return refuse('ProviderError', ctx, { field: `/embeddings/vectors/${i}`, detail: 'embedding dimension mismatch' })
    }
    let norm = 0
    const vector: number[] = []
    for (let j = 0; j < raw.length; j += 1) {
      const n = raw[j]
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        return refuse('ProviderError', ctx, { field: `/embeddings/vectors/${i}/${j}`, detail: 'non-finite embedding value' })
      }
      norm += n * n
      vector.push(n)
    }
    if (!Number.isFinite(norm) || !(norm > 0)) {
      return refuse('ProviderError', ctx, { field: `/embeddings/vectors/${i}`, detail: 'invalid-norm embedding vector' })
    }
    vectors.push(vector)
  }
  return ok({ vectors, dimension: v.dimension, providerId: v.providerId })
}

export function embeddingCacheKey(text: string, providerId: string): string {
  return `${textHash(text)}|${providerId}`
}

export class IntelligenceEmbeddingService {
  private readonly deps: EmbeddingCacheDeps
  private readonly cache = new Map<string, EmbeddingVectorRecord>()
  private readonly knownProviderIds = new WeakMap<object, string>()

  constructor(deps: EmbeddingCacheDeps = {}) {
    this.deps = deps
  }

  private maxEntries(): number {
    const configured = this.deps.maxEntries
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1) return Math.floor(configured)
    return limitFrom(this.deps.limits, 'MAX_PROJECT_FILES')
  }

  private now(): string {
    try {
      const at = this.deps.clock?.now?.()
      if (typeof at === 'string' && at.length > 0) return at
    } catch { /* ignore */ }
    return '1970-01-01T00:00:00.000Z'
  }

  cacheSize(): number { return this.cache.size }

  clear(): void {
    this.cache.clear()
    // WeakMap entries age out with their provider instances.
  }

  private put(key: string, record: EmbeddingVectorRecord): void {
    if (!this.cache.has(key) && this.cache.size >= this.maxEntries()) {
      const victim = [...this.cache.keys()].sort(compareStrings)[0]
      if (victim !== undefined) this.cache.delete(victim)
    }
    this.cache.set(key, record)
  }

  private lookup(text: string, providerId: string | undefined): { readonly key: string; readonly record: EmbeddingVectorRecord } | undefined {
    if (providerId === undefined) return undefined
    const key = embeddingCacheKey(text, providerId)
    const record = this.cache.get(key)
    return record ? { key, record } : undefined
  }

  async embed(
    provider: EmbeddingPort | undefined,
    input: { readonly texts: readonly string[]; readonly correlationId: string }
  ): Promise<Outcome<{ readonly vectors: readonly (readonly number[])[]; readonly dimension: number; readonly providerId: string }>> {
    const ctx: CorrelationContext = { correlationId: typeof input?.correlationId === 'string' && input.correlationId.length > 0 ? input.correlationId : 'unknown' }
    try {
      const checked = validateEmbeddingInputs(input?.texts, ctx, this.deps.limits)
      if (!checked.ok) return checked
      const texts = checked.value
      const resolved: Array<{ readonly key: string; readonly record: EmbeddingVectorRecord } | undefined> = new Array(texts.length).fill(undefined)
      const missing: Array<{ readonly index: number; readonly text: string }> = []
      const providerKey = provider && typeof provider === 'object' ? provider as object : undefined
      const knownProviderId = providerKey ? this.knownProviderIds.get(providerKey) : undefined
      for (let i = 0; i < texts.length; i += 1) {
        const hit = this.lookup(texts[i]!, knownProviderId)
        if (hit) resolved[i] = hit
        else missing.push({ index: i, text: texts[i]! })
      }
      if (missing.length > 0) {
        if (!provider || typeof provider.embed !== 'function') {
          return refuse('ProviderUnavailable', ctx, { subject: 'embedding', detail: 'embedding provider unavailable' })
        }
        if (this.deps.fault?.('embedding.embed', { correlationId: ctx.correlationId, operation: 'embedding.embed' })) {
          return refuse('ProviderError', ctx, { subject: 'embedding', detail: 'embedding provider fault' })
        }
        let raw: Outcome<{ readonly vectors: readonly (readonly number[])[]; readonly dimension: number; readonly providerId: string }>
        try {
          raw = await provider.embed({ texts: missing.map((m) => m.text), correlationId: ctx.correlationId })
        } catch {
          return refuse('ProviderError', ctx, { subject: 'embedding', detail: 'embedding provider failed' })
        }
        if (!raw.ok) return raw
        const validated = validateEmbeddingResult(raw.value, missing.length, ctx)
        if (!validated.ok) return validated
        if (providerKey) this.knownProviderIds.set(providerKey, validated.value.providerId)
        for (let i = 0; i < missing.length; i += 1) {
          const entry = missing[i]!
          const vector = validated.value.vectors[i]!
          const key = embeddingCacheKey(entry.text, validated.value.providerId)
          const record: EmbeddingVectorRecord = { vector, providerId: validated.value.providerId, at: this.now() }
          this.put(key, record)
          resolved[entry.index] = { key, record }
        }
      }
      const vectors: number[][] = []
      let providerId: string | undefined
      let dimension: number | undefined
      for (const item of resolved) {
        if (!item) return refuse('ProviderError', ctx, { subject: 'embedding', detail: 'embedding cache resolution failed' })
        if (providerId !== undefined && (item.record.providerId !== providerId || item.record.vector.length !== dimension)) {
          return refuse('ProviderError', ctx, { subject: 'embedding', detail: 'mixed embedding provider or dimension' })
        }
        providerId = providerId ?? item.record.providerId
        dimension = dimension ?? item.record.vector.length
        vectors.push([...item.record.vector])
      }
      return ok({ vectors, dimension: dimension ?? 0, providerId: providerId ?? 'unknown' })
    } catch {
      return refuse('ProviderError', ctx, { subject: 'embedding', detail: 'embedding operation failed' })
    }
  }
}
