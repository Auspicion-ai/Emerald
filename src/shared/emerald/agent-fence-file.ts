import { promises as fs } from 'node:fs'
import path from 'node:path'
import { limitValue } from './canonical.js'
import { parseJsonStrict } from './canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from './result.js'
import { validateAgentFencePolicySnapshot, type AgentFencePolicySnapshot } from './agent-fence.js'

/**
 * Load an operator-owned `emerald-agent-fence/1` snapshot from a bounded,
 * non-symlink JSON file. Missing file means "no fence policy configured"
 * unless `requireFile` is true. Validation is fail-closed through the shared
 * snapshot validator (digest/approval metadata/schema/bounds).
 */
export async function readAgentFencePolicyFile(
  filePath: string,
  ctx: CorrelationContext,
  opts: { readonly requireFile?: boolean } = {}
): Promise<Outcome<AgentFencePolicySnapshot | null>> {
  if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\0')) {
    return refuse('InvalidArgument', ctx, { field: 'filePath' })
  }
  const resolved = path.resolve(filePath)
  let lst: Awaited<ReturnType<typeof fs.lstat>>
  try {
    lst = await fs.lstat(resolved)
  } catch (err: unknown) {
    const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined
    if (code === 'ENOENT') {
      if (opts.requireFile === true) return refuse('ApprovalRequired', ctx, { field: 'filePath', detail: 'operator agent fence snapshot missing' })
      return ok(null)
    }
    return refuse('InvalidState', ctx, { field: 'filePath', detail: 'agent fence policy file could not be inspected' })
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    return refuse('PathOutsideProject', ctx, { field: 'filePath', detail: 'agent fence policy must be a regular non-symlink file' })
  }
  const maxBytes = limitValue('MAX_FENCE_REQUEST_BYTES')
  if (lst.size > maxBytes) return refuse('OversizeInput', ctx, { field: 'filePath', detail: 'agent fence policy file exceeds bound' })
  let text: string
  try {
    text = await fs.readFile(resolved, 'utf8')
  } catch {
    return refuse('InvalidState', ctx, { field: 'filePath', detail: 'agent fence policy file could not be read' })
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return refuse('OversizeInput', ctx, { field: 'filePath', detail: 'agent fence policy file exceeds bound' })
  let parsed: unknown
  try {
    parsed = parseJsonStrict(text, { maxDepth: limitValue('MAX_BLOCK_DEPTH'), pointer: '' })
  } catch {
    return refuse('SchemaMismatch', ctx, { field: 'filePath', detail: 'agent fence policy file is not valid canonical JSON' })
  }
  return validateAgentFencePolicySnapshot(parsed, ctx)
}

export function createAgentFencePolicyFileProvider(input: {
  readonly filePath: string
  readonly requireFile?: boolean
}): (ctx: CorrelationContext) => Promise<Outcome<AgentFencePolicySnapshot | null>> {
  return (ctx) => readAgentFencePolicyFile(input.filePath, ctx, { ...(input.requireFile !== undefined ? { requireFile: input.requireFile } : {}) })
}
