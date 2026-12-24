import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { AgentFenceContext } from '../../shared/emerald/agent-fence.js'
import type { ToolContext } from '../../shared/emerald/ports.js'

export function denyActiveFence(ctx: Pick<ToolContext, 'fence'> | { readonly fence?: AgentFenceContext } | undefined, operation: string, corr?: CorrelationContext): Outcome<true> {
  const context = corr ?? { correlationId: (ctx as any)?.correlationId ?? 'unknown' }
  const fence = (ctx as any)?.fence as AgentFenceContext | undefined
  if (fence === undefined) return ok(true)
  if (typeof fence !== 'object' || fence === null || typeof (fence as any).active !== 'boolean') {
    return refuse('AgentFenceDenied', context, { field: 'fence', detail: `active or malformed fence denies Git operation ${operation}` })
  }
  if (fence.active) {
    const pid = typeof (fence as any).policyId === 'string' ? (fence as any).policyId.slice(0, 128) : undefined
    const pd = typeof (fence as any).policyDigest === 'string' ? (fence as any).policyDigest.slice(0, 128) : undefined
    const policy = pid !== undefined || pd !== undefined ? `; policyId=${pid ?? 'unknown'} policyDigest=${pd ?? 'unknown'}` : ''
    return refuse('AgentFenceDenied', context, { field: 'fence', detail: `active agent fence denies Git operation ${operation}${policy}` })
  }
  return ok(true)
}
