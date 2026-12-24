import type { ToolInvocation, ToolOutcome } from '../../../../src/mcp/index.js'
import type { Outcome } from '../../../../src/shared/emerald/result.js'

export interface ParallelMcpClient {
  readonly endpoint: string
  invoke(invocation: ToolInvocation): Promise<Outcome<ToolOutcome>>
}

export function loopbackMcpEndpoint(base = 'http://127.0.0.1:3787'): string {
  const url = new URL(base)
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') throw new Error('non-loopback MCP endpoint refused')
  return url.toString().replace(/\/$/, '') + '/mcp'
}
