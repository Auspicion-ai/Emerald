import { validateAgentFenceRequestEnvelope, type AgentFenceRequestEnvelope } from '../shared/emerald/agent-fence.js'
import { ok, refuse, type ChangeOrigin, type CorrelationContext, type InvocationHandle, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import type { ToolCatalogPort, ToolOutcome } from './types.js'

export interface AgentScopedToolRequest {
  readonly tool: string
  readonly args: unknown
  readonly invocation: InvocationHandle
  readonly origin: ChangeOrigin
  readonly correlationId?: string
  readonly requestId?: string
  readonly requestFence?: AgentFenceRequestEnvelope
}

const REQUEST_KEYS = new Set(['tool', 'args', 'invocation', 'origin', 'correlationId', 'requestId', 'requestFence'])

/**
 * Closed request wrapper for an Emerald-internal adapter/tool or trusted
 * event bridge. The caller still needs a trusted InvocationHandle; the
 * optional requestFence can only narrow the operator/per-principal fence and
 * is validated before entering the normal tool gate.
 */
export function validateAgentScopedToolRequest(value: unknown, ctx: CorrelationContext): Outcome<AgentScopedToolRequest> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/' })
  for (const key of Object.keys(value)) {
    if (!REQUEST_KEYS.has(key)) return refuse('UnknownField', ctx, { field: `/${key}` })
  }
  if (typeof value.tool !== 'string' || value.tool.length === 0 || value.tool.length > 128) return refuse('InvalidArgument', ctx, { field: '/tool' })
  if (!Object.prototype.hasOwnProperty.call(value, 'args')) return refuse('MissingField', ctx, { field: '/args' })
  if (value.invocation === undefined || value.invocation === null) return refuse('MissingField', ctx, { field: '/invocation' })
  if (value.origin !== 'llm' && value.origin !== 'mcp' && value.origin !== 'human') return refuse('ValueOutOfRange', ctx, { field: '/origin' })
  if (value.correlationId !== undefined && (typeof value.correlationId !== 'string' || value.correlationId.length === 0 || value.correlationId.length > 128)) return refuse('InvalidArgument', ctx, { field: '/correlationId' })
  if (value.requestId !== undefined && (typeof value.requestId !== 'string' || value.requestId.length === 0 || value.requestId.length > 128)) return refuse('InvalidArgument', ctx, { field: '/requestId' })
  let requestFence: AgentFenceRequestEnvelope | undefined
  if (value.requestFence !== undefined) {
    const checked = validateAgentFenceRequestEnvelope(value.requestFence, ctx)
    if (!checked.ok) return checked
    requestFence = checked.value
  }
  return ok({
    tool: value.tool,
    args: value.args,
    invocation: value.invocation as InvocationHandle,
    origin: value.origin as ChangeOrigin,
    ...(typeof value.correlationId === 'string' ? { correlationId: value.correlationId } : {}),
    ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}),
    ...(requestFence !== undefined ? { requestFence } : {})
  })
}

export async function invokeAgentScopedTool(
  catalog: ToolCatalogPort,
  value: unknown,
  ctx: CorrelationContext
): Promise<Outcome<ToolOutcome>> {
  const validated = validateAgentScopedToolRequest(value, ctx)
  if (!validated.ok) return validated
  const r = validated.value
  try {
    return await catalog.invoke({
      tool: r.tool,
      args: r.args,
      invocation: r.invocation,
      origin: r.origin,
      ...(r.correlationId !== undefined ? { correlationId: r.correlationId } : {}),
      ...(r.requestId !== undefined ? { requestId: r.requestId } : {}),
      ...(r.requestFence !== undefined ? { requestFence: r.requestFence } : {})
    })
  } catch {
    return refuse('InternalError', ctx, { subject: r.tool, field: '/', detail: 'scoped tool invocation failed' })
  }
}
