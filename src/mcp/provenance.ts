import { ok, refuse, type ChangeOrigin, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import type { Principal } from './types.js'

export function validateOriginShape(value: unknown, ctx: CorrelationContext): Outcome<ChangeOrigin> {
  if (value === undefined) return refuse('MissingField', ctx, { field: '/origin', detail: 'origin is required' })
  if (typeof value !== 'string') return refuse('InvalidArgument', ctx, { field: '/origin', detail: 'origin must be a string' })
  if (value !== 'llm' && value !== 'mcp' && value !== 'human') {
    return refuse('ValueOutOfRange', ctx, { field: '/origin', detail: 'unknown origin' })
  }
  return ok(value)
}

export function validateOriginConsistency(principal: Principal, origin: ChangeOrigin, ctx: CorrelationContext, trustedLlmLineage = false): Outcome<true> {
  if (origin === 'human') {
    if (principal.kind !== 'human' || principal.transport !== 'window') {
      return refuse('NotAuthorized', ctx, { field: '/origin', detail: 'origin not permitted for this transport or principal' })
    }
    return ok(true)
  }
  if (origin === 'mcp') {
    if (principal.transport !== 'http' && principal.transport !== 'stdio') {
      return refuse('NotAuthorized', ctx, { field: '/origin', detail: 'origin not permitted for this transport or principal' })
    }
    return ok(true)
  }
  if (trustedLlmLineage === true) return ok(true)
  return refuse('NotAuthorized', ctx, { field: '/origin', detail: 'llm origin requires trusted proposal lineage' })
}
