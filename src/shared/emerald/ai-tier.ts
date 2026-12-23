import { AI_TIER_ORDER_CANONICAL } from './canonical.js'
import { refuse, type CorrelationContext, type Outcome } from './result.js'

export type AiTier = 'none' | 'non-generative' | 'non-code' | 'full'

export const AI_TIER_ORDER: readonly AiTier[] = AI_TIER_ORDER_CANONICAL as readonly AiTier[]
export const AI_TIER_ORDER_CONST = AI_TIER_ORDER

export function validateAiTier(value: unknown, ctx: CorrelationContext): Outcome<AiTier> {
  if (typeof value !== 'string') {
    return refuse('InvalidArgument', ctx, { field: 'aiTier', detail: 'AI tier must be a string' })
  }
  if (!(AI_TIER_ORDER as readonly string[]).includes(value)) {
    return refuse('ValueOutOfRange', ctx, { field: 'aiTier', detail: 'unknown AI tier' })
  }
  return { ok: true, value: value as AiTier }
}

export function requireAiTier(
  configured: unknown,
  required: AiTier | null | undefined,
  ctx: CorrelationContext,
  subject?: string
): Outcome<true> {
  const validated = validateAiTier(configured, ctx)
  if (!validated.ok) return validated
  if (required === null || required === undefined) return { ok: true, value: true }
  if (!AI_TIER_ORDER.includes(required)) {
    return refuse('ValueOutOfRange', ctx, { field: 'minAiTier', detail: 'unknown required AI tier' })
  }
  const have = AI_TIER_ORDER.indexOf(validated.value)
  const need = AI_TIER_ORDER.indexOf(required)
  if (have < need) {
    return refuse('AiTierDenied', ctx, { subject, field: 'minAiTier', detail: 'configured AI tier below tool minAiTier' })
  }
  return { ok: true, value: true }
}
