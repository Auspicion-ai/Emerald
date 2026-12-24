import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString, parseJsonStrict } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome, type Authorship } from '../../shared/emerald/result.js'
import type { FactCitation, FactView } from '../../shared/emerald/ports.js'
import { isPlainObject, validateIsoUtc } from '../../shared/emerald/validate.js'
import { compareStrings } from '../../shared/emerald/ordering.js'
import { citationKey, dedupeCitations, type Citation } from './evidence.js'

export type EvidenceKind = 'spec' | 'feature' | 'request' | 'defect'
export const EVIDENCE_KINDS: readonly EvidenceKind[] = ['spec', 'feature', 'request', 'defect']

export interface AttributionRecord {
  readonly id: string
  readonly projectId: string
  readonly evidenceKind: EvidenceKind
  readonly evidence: Citation
  readonly segment: Citation
  readonly score: number
  readonly rationale: string
  readonly citations: Citation[]
  readonly authorship: Authorship
  readonly createdAt: string
}

export interface AttributionProposal {
  readonly factKey: string
  readonly value: string
  readonly citations: Citation[]
  readonly fact: FactView
}

export interface AttributionCandidate {
  readonly citation: Citation
  readonly score: number
  readonly rationale: string
  readonly citations: Citation[]
}

export interface AttributionPort {
  proposeAttributions(input: {
    readonly evidenceText: string
    readonly evidence: Citation
    readonly candidates: ReadonlyArray<{ readonly citation: Citation; readonly text: string }>
    readonly correlationId: string
  }): Promise<Outcome<readonly AttributionCandidate[]>>
  search(input: {
    readonly query: string
    readonly candidates: ReadonlyArray<{ readonly citation: Citation; readonly text: string }>
    readonly topK: number
    readonly correlationId: string
  }): Promise<Outcome<readonly AttributionCandidate[]>>
}

export function isValidEvidenceKind(value: unknown): value is EvidenceKind {
  return typeof value === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(value)
}

function tokenSet(text: string): Set<string> {
  const tokens = text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((t) => t.length > 0)
  const out = new Set<string>()
  for (const token of tokens) out.add(token)
  for (let i = 0; i + 1 < tokens.length; i += 1) out.add(`${tokens[i]}_${tokens[i + 1]}`)
  return out
}

function overlapScore(left: string, right: string): number {
  const a = tokenSet(left)
  const b = tokenSet(right)
  if (a.size === 0 || b.size === 0) return 0
  let common = 0
  for (const token of a) if (b.has(token)) common += 1
  let union = a.size + b.size - common
  if (union <= 0) union = 1
  const score = common / union
  if (!Number.isFinite(score)) return 0
  return Math.min(1, Math.max(0, Math.round(score * 10000) / 10000))
}

export function scoreAttributionDeterministically(evidenceText: string, candidateText: string): { readonly score: number; readonly rationale: string } {
  const score = overlapScore(evidenceText, candidateText)
  return { score, rationale: `lexical overlap ${score.toFixed(4)}` }
}

export function createDeterministicAttributionAdapter(): AttributionPort {
  return {
    async proposeAttributions(input) {
      const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
      try {
        if (!isPlainObject(input) || typeof input.evidenceText !== 'string' || !Array.isArray(input.candidates) || input.candidates.length === 0) {
          return refuse('InvalidArgument', ctx, { field: 'input', detail: 'invalid attribution input' })
        }
        if (input.candidates.length > limitValue('MAX_ATTRIBUTION_CANDIDATES')) {
          return refuse('OversizeInput', ctx, { field: 'candidates', detail: 'candidates exceed MAX_ATTRIBUTION_CANDIDATES' })
        }
        const out: AttributionCandidate[] = []
        for (const candidate of input.candidates) {
          if (!candidate || typeof candidate.text !== 'string') {
            return refuse('InvalidArgument', ctx, { field: 'candidates', detail: 'invalid candidate' })
          }
          const scored = scoreAttributionDeterministically(input.evidenceText, candidate.text)
          const cites = dedupeCitations([
            { documentId: candidate.citation.documentId, nodeId: candidate.citation.nodeId },
            { documentId: input.evidence.documentId, nodeId: input.evidence.nodeId }
          ])
          out.push({
            citation: { documentId: candidate.citation.documentId, nodeId: candidate.citation.nodeId },
            score: scored.score,
            rationale: scored.rationale,
            citations: cites
          })
        }
        return ok(out)
      } catch {
        return refuse('ProviderError', ctx, { subject: 'attribution', detail: 'deterministic attribution failed' })
      }
    },
    async search(input) {
      const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'unknown' }
      try {
        if (!isPlainObject(input) || typeof input.query !== 'string' || !Array.isArray(input.candidates)) {
          return refuse('InvalidArgument', ctx, { field: 'input', detail: 'invalid attribution search input' })
        }
        if (typeof input.topK !== 'number' || !Number.isInteger(input.topK) || input.topK < 1 || input.topK > limitValue('MAX_SEARCH_TOP_K')) {
          return refuse('ValueOutOfRange', ctx, { field: 'topK' })
        }
        if (input.candidates.length > limitValue('MAX_ATTRIBUTION_CANDIDATES')) {
          return refuse('OversizeInput', ctx, { field: 'candidates', detail: 'candidates exceed MAX_ATTRIBUTION_CANDIDATES' })
        }
        const scored: AttributionCandidate[] = input.candidates.map((candidate) => {
          const res = scoreAttributionDeterministically(input.query, candidate.text)
          return {
            citation: { documentId: candidate.citation.documentId, nodeId: candidate.citation.nodeId },
            score: res.score,
            rationale: res.rationale,
            citations: [{ documentId: candidate.citation.documentId, nodeId: candidate.citation.nodeId }]
          }
        })
        scored.sort((a, b) =>
          b.score - a.score ||
          compareStrings(a.citation.documentId, b.citation.documentId) ||
          compareStrings(a.citation.nodeId, b.citation.nodeId))
        return ok(scored.slice(0, input.topK))
      } catch {
        return refuse('ProviderError', ctx, { subject: 'attribution', detail: 'deterministic attribution search failed' })
      }
    }
  }
}

const CANDIDATE_KEYS = new Set(['citation', 'score', 'rationale', 'citations'])
const CITATION_KEYS = new Set(['documentId', 'nodeId'])

function validateCitationObject(value: unknown, ctx: CorrelationContext, field: string): Outcome<Citation> {
  if (!isPlainObject(value)) return refuse('AttributionInvalid', ctx, { field, detail: 'citation must be an object' })
  for (const key of Object.keys(value)) {
    if (!CITATION_KEYS.has(key)) return refuse('ProviderError', ctx, { field: `${field}/${key}`, detail: 'unexpected citation field' })
  }
  if (typeof value.documentId !== 'string' || value.documentId.length === 0 || value.documentId.length > 128 ||
      typeof value.nodeId !== 'string' || value.nodeId.length === 0 || value.nodeId.length > 128) {
    return refuse('AttributionInvalid', ctx, { field, detail: 'invalid citation coordinate' })
  }
  return ok({ documentId: value.documentId, nodeId: value.nodeId })
}

export function validateAttributionCandidates(
  value: unknown,
  allowedCitations: readonly Citation[],
  ctx: CorrelationContext,
  opts: { readonly requireExactOneSegment?: Citation } = {}
): Outcome<AttributionCandidate[]> {
  if (!Array.isArray(value)) return refuse('ProviderError', ctx, { field: '/candidates', detail: 'provider candidates must be an array' })
  if (value.length === 0) return refuse('AttributionInvalid', ctx, { field: '/candidates', detail: 'provider returned no candidates' })
  if (value.length > limitValue('MAX_ATTRIBUTION_CANDIDATES')) {
    return refuse('OversizeInput', ctx, { field: '/candidates', detail: 'candidates exceed MAX_ATTRIBUTION_CANDIDATES' })
  }
  const allowed = new Set(allowedCitations.map(citationKey))
  const out: AttributionCandidate[] = []
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i]
    if (!isPlainObject(raw)) return refuse('ProviderError', ctx, { field: `/candidates/${i}`, detail: 'candidate must be an object' })
    for (const key of Object.keys(raw)) {
      if (!CANDIDATE_KEYS.has(key)) {
        return refuse('ProviderError', ctx, { field: `/candidates/${i}/${key}`, detail: 'provider returned unexpected field' })
      }
    }
    const citation = validateCitationObject(raw.citation, ctx, `/candidates/${i}/citation`)
    if (!citation.ok) return citation
    if (!allowed.has(citationKey(citation.value))) {
      return refuse('AttributionInvalid', ctx, { subject: citation.value.documentId, field: `/candidates/${i}/citation`, detail: 'candidate citation not supplied' })
    }
    if (typeof raw.score !== 'number' || !Number.isFinite(raw.score)) {
      return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/score`, detail: 'score must be finite' })
    }
    if (raw.score < 0 || raw.score > 1) {
      return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/score`, detail: 'score out of range' })
    }
    if (typeof raw.rationale !== 'string' || raw.rationale.trim().length === 0) {
      return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/rationale`, detail: 'rationale must be non-empty' })
    }
    if (Array.from(raw.rationale).length > limitValue('MAX_RATIONALE_CHARS')) {
      return refuse('OversizeInput', ctx, { field: `/candidates/${i}/rationale`, detail: 'rationale exceeds MAX_RATIONALE_CHARS' })
    }
    if (!Array.isArray(raw.citations) || raw.citations.length === 0) {
      return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/citations`, detail: 'citations must be non-empty' })
    }
    if (raw.citations.length > allowedCitations.length) {
      return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/citations`, detail: 'candidate citations exceed supplied citations' })
    }
    const cites: Citation[] = []
    const seen = new Set<string>()
    for (let j = 0; j < raw.citations.length; j += 1) {
      const c = validateCitationObject(raw.citations[j], ctx, `/candidates/${i}/citations/${j}`)
      if (!c.ok) return c
      const key = citationKey(c.value)
      if (!allowed.has(key)) {
        return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/citations/${j}`, detail: 'candidate citation not supplied' })
      }
      if (seen.has(key)) return refuse('AttributionInvalid', ctx, { field: `/candidates/${i}/citations/${j}`, detail: 'duplicate candidate citation' })
      seen.add(key)
      cites.push(c.value)
    }
    out.push({
      citation: citation.value,
      score: raw.score,
      rationale: raw.rationale,
      citations: cites
    })
  }
  if (opts.requireExactOneSegment) {
    const key = citationKey(opts.requireExactOneSegment)
    const matching = out.filter((c) => citationKey(c.citation) === key)
    if (matching.length !== 1) {
      return refuse('AttributionInvalid', ctx, { subject: opts.requireExactOneSegment.documentId, field: '/candidates', detail: 'expected exactly one candidate for selected segment' })
    }
  }
  return ok(out)
}

export function deriveAttributionFactKey(projectId: string, evidence: Citation, segment: Citation): string {
  const evidenceHash = createHash('sha256')
    .update(canonicalJsonString({ kind: 'evidence', documentId: evidence.documentId, nodeId: evidence.nodeId }), 'utf8')
    .digest('hex')
  const segmentDocPrefix = segment.documentId.slice(0, 12)
  let key = `attribution:${projectId}:${evidenceHash.slice(0, 16)}:${segmentDocPrefix}:${segment.nodeId}`
  if (Array.from(key).length > limitValue('MAX_FACT_KEY_CHARS')) {
    const compact = createHash('sha256')
      .update(canonicalJsonString({ projectId, evidence, segment }), 'utf8')
      .digest('hex')
    key = `attribution:${compact.slice(0, 48)}`
  }
  return key
}

export function encodeAttributionRecord(record: AttributionRecord): Outcome<string> {
  try {
    const key = record.id
    const ctx: CorrelationContext = { correlationId: 'attribution-encode' }
    if (typeof key !== 'string' || key.length === 0) return refuse('InvalidArgument', ctx, { field: '/id' })
    const canonical = canonicalJsonString(record)
    if (Buffer.byteLength(canonical, 'utf8') > limitValue('MAX_GRAPH_PAYLOAD_BYTES')) {
      return refuse('OversizeInput', ctx, { field: '/value', detail: 'attribution record exceeds MAX_GRAPH_PAYLOAD_BYTES' })
    }
    return ok(canonical)
  } catch {
    return refuse('InvalidArgument', { correlationId: 'attribution-encode' }, { field: '/value', detail: 'attribution record is not canonical JSON' })
  }
}

const RECORD_KEYS = new Set([
  'schema', 'id', 'projectId', 'evidenceKind', 'evidence', 'segment', 'score', 'rationale', 'citations', 'authorship', 'createdAt'
])

export function decodeAttributionRecord(
  fact: FactView,
  projectId: string,
  ctx: CorrelationContext
): Outcome<AttributionRecord> {
  if (!isPlainObject(fact)) return refuse('AttributionInvalid', ctx, { subject: 'fact', field: '/fact', detail: 'malformed stored fact' })
  if (typeof fact.value !== 'string' || fact.value.length === 0) {
    return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: '/value', detail: 'stored attribution value missing' })
  }
  let parsed: unknown
  try {
    parsed = parseJsonStrict(fact.value, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: '' })
  } catch {
    return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: '/value', detail: 'stored attribution is not valid JSON' })
  }
  if (!isPlainObject(parsed)) {
    return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: '/value', detail: 'stored attribution must be an object' })
  }
  for (const key of Object.keys(parsed)) {
    if (!RECORD_KEYS.has(key)) {
      return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: `/value/${key}`, detail: 'unexpected stored attribution field' })
    }
  }
  if (parsed.schema !== undefined && parsed.schema !== 'emerald-attribution/1') {
    return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: '/value/schema', detail: 'unsupported attribution schema' })
  }
  if (typeof parsed.id !== 'string' || parsed.id.length === 0 || parsed.id.length > 512) {
    return refuse('AttributionInvalid', ctx, { subject: typeof fact.factKey === 'string' ? fact.factKey : 'fact', field: '/value/id' })
  }
  if (typeof parsed.projectId !== 'string' || parsed.projectId !== projectId) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/projectId', detail: 'stored attribution project mismatch' })
  }
  if (!isValidEvidenceKind(parsed.evidenceKind)) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/evidenceKind' })
  }
  const evidence = validateCitationObject(parsed.evidence, ctx, '/value/evidence')
  if (!evidence.ok) return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: evidence.refusal.field, detail: evidence.refusal.detail })
  const segment = validateCitationObject(parsed.segment, ctx, '/value/segment')
  if (!segment.ok) return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: segment.refusal.field, detail: segment.refusal.detail })
  if (typeof parsed.score !== 'number' || !Number.isFinite(parsed.score) || parsed.score < 0 || parsed.score > 1) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/score' })
  }
  if (typeof parsed.rationale !== 'string' || parsed.rationale.trim().length === 0 || Array.from(parsed.rationale).length > limitValue('MAX_RATIONALE_CHARS')) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/rationale' })
  }
  if (!Array.isArray(parsed.citations) || parsed.citations.length === 0) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/citations' })
  }
  const citations: Citation[] = []
  for (let i = 0; i < parsed.citations.length; i += 1) {
    const c = validateCitationObject(parsed.citations[i], ctx, `/value/citations/${i}`)
    if (!c.ok) return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: c.refusal.field, detail: c.refusal.detail })
    citations.push(c.value)
  }
  if (typeof fact.factKey === 'string' && fact.factKey !== parsed.id) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/id', detail: 'stored attribution id does not match factKey' })
  }
  if (parsed.authorship !== 'Agent' && parsed.authorship !== 'Operator' && parsed.authorship !== 'User') {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/authorship', detail: 'invalid authorship' })
  }
  if (typeof fact.authorship === 'string' && fact.authorship !== parsed.authorship && ['Agent', 'Operator', 'User'].includes(fact.authorship)) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/authorship', detail: 'stored authorship mismatch' })
  }
  const createdAtCheck = validateIsoUtc(parsed.createdAt, ctx, '/value/createdAt')
  if (!createdAtCheck.ok) {
    return refuse('AttributionInvalid', ctx, { subject: parsed.id, field: '/value/createdAt', detail: 'invalid createdAt timestamp' })
  }
  return ok({
    id: parsed.id,
    projectId: parsed.projectId,
    evidenceKind: parsed.evidenceKind as EvidenceKind,
    evidence: evidence.value,
    segment: segment.value,
    score: parsed.score,
    rationale: parsed.rationale,
    citations,
    authorship: parsed.authorship,
    createdAt: createdAtCheck.value
  })
}

export function toFactCitations(citations: readonly Citation[]): FactCitation[] {
  return dedupeCitations(citations).map((c) => ({ documentId: c.documentId, nodeId: c.nodeId }))
}
