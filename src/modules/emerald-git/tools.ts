import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { isPlainObject } from '../../shared/emerald/validate.js'
import { AGENT_FENCE_RESERVED_ARG_KEYS } from '../../shared/emerald/agent-fence.js'
import {
  GIT_RESERVED_ARG_KEYS,
  validateGitBranchName,
  validateGitCommitSha,
  validateGitProfileId,
  validateGitWorktreePath
} from '../../shared/emerald/git.js'
import type { LimitOverrides } from './events-types.js'

export type GitToolName =
  | 'emerald.git.status' | 'emerald.git.diff' | 'emerald.git.log' | 'emerald.git.branches'
  | 'emerald.git.stage' | 'emerald.git.unstage' | 'emerald.git.commit' | 'emerald.git.checkout'
  | 'emerald.git.export_preview' | 'emerald.git.export_apply'
  | 'emerald.git.import_preview' | 'emerald.git.import_apply'

export const GIT_TOOL_NAMES: readonly GitToolName[] = [
  'emerald.git.status', 'emerald.git.diff', 'emerald.git.log', 'emerald.git.branches',
  'emerald.git.stage', 'emerald.git.unstage', 'emerald.git.commit', 'emerald.git.checkout',
  'emerald.git.export_preview', 'emerald.git.export_apply', 'emerald.git.import_preview', 'emerald.git.import_apply'
]

const GATE_ADDITIONAL_RESERVED = new Set([
  'principal', 'correlationId', 'requestId', 'actor', 'authority', 'roles', 'role', 'caller', 'groups', 'token',
  'cookie', 'session', 'capability', 'origin', 'changeOrigin', 'reviewRequired', 'reviewPolicy', 'reviewId',
  'action', 'comment', 'actingAgent', 'transport', 'kind', 'secret', 'aiTier', 'minAiTier', 'requestEnvelope',
  'scope', 'scopes', 'files', 'readOnly', 'profileIds', 'fence', 'policy', 'anchors', 'sections', 'read', 'write'
])
const RESERVED_ALL = new Set<string>([...GIT_RESERVED_ARG_KEYS, ...AGENT_FENCE_RESERVED_ARG_KEYS, ...GATE_ADDITIONAL_RESERVED])

const ALLOWED: Record<GitToolName, readonly string[]> = {
  'emerald.git.status': ['profileId'],
  'emerald.git.diff': ['profileId', 'target', 'path', 'commitRef'],
  'emerald.git.log': ['profileId', 'limit'],
  'emerald.git.branches': ['profileId'],
  'emerald.git.stage': ['profileId', 'worktreePaths'],
  'emerald.git.unstage': ['profileId', 'worktreePaths'],
  'emerald.git.commit': ['profileId', 'message'],
  'emerald.git.checkout': ['profileId', 'targetKind', 'target', 'createBranch'],
  'emerald.git.export_preview': ['profileId'],
  'emerald.git.export_apply': ['previewToken'],
  'emerald.git.import_preview': ['profileId'],
  'emerald.git.import_apply': ['previewToken']
}
const REQUIRED: Record<GitToolName, readonly string[]> = {
  'emerald.git.status': ['profileId'],
  'emerald.git.diff': ['profileId', 'target'],
  'emerald.git.log': ['profileId'],
  'emerald.git.branches': ['profileId'],
  'emerald.git.stage': ['profileId', 'worktreePaths'],
  'emerald.git.unstage': ['profileId', 'worktreePaths'],
  'emerald.git.commit': ['profileId', 'message'],
  'emerald.git.checkout': ['profileId', 'targetKind', 'target'],
  'emerald.git.export_preview': ['profileId'],
  'emerald.git.export_apply': ['previewToken'],
  'emerald.git.import_preview': ['profileId'],
  'emerald.git.import_apply': ['previewToken']
}
const TOKEN_RE = /^[0-9a-f]{64}$/

function limitOf(limits: LimitOverrides | undefined, key: string): number {
  const v = limits?.[key]
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  return limitValue(key)
}

export function isReservedGitArgKey(key: string): boolean { return RESERVED_ALL.has(key) }
export function reservedGitArgKeys(): readonly string[] { return [...RESERVED_ALL] }

function asString(v: unknown, ctx: CorrelationContext, field: string): Outcome<string> {
  if (typeof v !== 'string' || v.length === 0) return refuse('InvalidArgument', ctx, { field })
  return ok(v)
}

export function validateToolBusinessArgs(tool: GitToolName, args: unknown, ctx: CorrelationContext, limits?: LimitOverrides): Outcome<Record<string, unknown>> {
  if (!isPlainObject(args)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected arguments object' })
  const allowed = ALLOWED[tool]
  if (!allowed) return refuse('SchemaMismatch', ctx, { field: '/tool', detail: 'unknown Git tool' })
  for (const key of Object.keys(args)) {
    if (RESERVED_ALL.has(key) || !allowed.includes(key)) return refuse('UnknownField', ctx, { field: `/${key}`, detail: 'reserved or unrecognized key' })
  }
  for (const key of REQUIRED[tool]) {
    if (!Object.prototype.hasOwnProperty.call(args, key) || args[key] === undefined) return refuse('MissingField', ctx, { field: `/${key}`, detail: 'required field missing' })
  }
  try {
    const canonical = canonicalJsonString(args)
    if (Buffer.byteLength(canonical, 'utf8') > limitOf(limits, 'MAX_TOOL_ARG_BYTES')) return refuse('OversizeInput', ctx, { field: '/', detail: 'MAX_TOOL_ARG_BYTES exceeded' })
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/', detail: 'arguments must be canonical JSON' })
  }
  switch (tool) {
    case 'emerald.git.status':
    case 'emerald.git.branches':
    case 'emerald.git.export_preview':
    case 'emerald.git.import_preview': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId')
      if (!pid.ok) return pid
      return ok({ profileId: pid.value })
    }
    case 'emerald.git.diff': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId'); if (!pid.ok) return pid
      if (args.target !== 'worktree' && args.target !== 'staged' && args.target !== 'commit') return refuse('ValueOutOfRange', ctx, { field: '/target' })
      let path: string | undefined
      if (args.path !== undefined) { const p = validateGitWorktreePath(args.path, ctx, '/path'); if (!p.ok) return p; path = p.value }
      let commitRef: string | undefined
      if (args.target === 'commit') {
        if (args.commitRef === undefined) return refuse('MissingField', ctx, { field: '/commitRef' })
        const s = validateGitCommitSha(args.commitRef, ctx, '/commitRef'); if (!s.ok) return s; commitRef = s.value
      } else if (args.commitRef !== undefined) {
        return refuse('UnknownField', ctx, { field: '/commitRef' })
      }
      return ok({ profileId: pid.value, target: args.target, ...(path !== undefined ? { path } : {}), ...(commitRef !== undefined ? { commitRef } : {}) })
    }
    case 'emerald.git.log': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId'); if (!pid.ok) return pid
      let limit: number | undefined
      if (args.limit !== undefined) {
        if (typeof args.limit !== 'number' || !Number.isInteger(args.limit)) return refuse('InvalidArgument', ctx, { field: '/limit' })
        if (args.limit < 1) return refuse('ValueOutOfRange', ctx, { field: '/limit' })
        if (args.limit > limitOf(limits, 'MAX_GIT_LOG_ENTRIES')) return refuse('OversizeInput', ctx, { field: '/limit', detail: 'MAX_GIT_LOG_ENTRIES exceeded' })
        limit = args.limit
      }
      return ok({ profileId: pid.value, ...(limit !== undefined ? { limit } : {}) })
    }
    case 'emerald.git.stage':
    case 'emerald.git.unstage': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId'); if (!pid.ok) return pid
      const list = args.worktreePaths
      if (!Array.isArray(list)) return refuse('InvalidArgument', ctx, { field: '/worktreePaths' })
      if (list.length === 0) return refuse('InvalidArgument', ctx, { field: '/worktreePaths', detail: 'path list must not be empty' })
      if (list.length > limitOf(limits, 'MAX_GIT_PATHS_PER_OP')) return refuse('OversizeInput', ctx, { field: '/worktreePaths', detail: 'MAX_GIT_PATHS_PER_OP exceeded' })
      const out: string[] = []
      const seen = new Set<string>()
      for (let i = 0; i < list.length; i += 1) {
        const p = validateGitWorktreePath(list[i], ctx, `/worktreePaths/${i}`); if (!p.ok) return p
        if (seen.has(p.value)) return refuse('InvalidArgument', ctx, { field: `/worktreePaths/${i}`, detail: 'duplicate path' })
        seen.add(p.value); out.push(p.value)
      }
      return ok({ profileId: pid.value, worktreePaths: out.sort() })
    }
    case 'emerald.git.commit': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId'); if (!pid.ok) return pid
      const msg = asString(args.message, ctx, '/message'); if (!msg.ok) return msg
      if (msg.value.length > limitOf(limits, 'MAX_GIT_COMMIT_MESSAGE_CHARS')) return refuse('OversizeInput', ctx, { field: '/message', detail: 'MAX_GIT_COMMIT_MESSAGE_CHARS exceeded' })
      if (msg.value.trim().length === 0) return refuse('InvalidArgument', ctx, { field: '/message' })
      return ok({ profileId: pid.value, message: msg.value })
    }
    case 'emerald.git.checkout': {
      const pid = validateGitProfileId(args.profileId, ctx, '/profileId'); if (!pid.ok) return pid
      if (args.targetKind !== 'branch' && args.targetKind !== 'commit') return refuse('ValueOutOfRange', ctx, { field: '/targetKind' })
      const target = asString(args.target, ctx, '/target'); if (!target.ok) return target
      if (args.createBranch !== undefined && typeof args.createBranch !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/createBranch' })
      if (args.targetKind === 'branch') {
        const b = validateGitBranchName(target.value, ctx, '/target'); if (!b.ok) return b
        return ok({ profileId: pid.value, targetKind: 'branch', target: b.value, ...(args.createBranch !== undefined ? { createBranch: args.createBranch } : {}) })
      }
      if (args.createBranch === true) return refuse('InvalidArgument', ctx, { field: '/createBranch', detail: 'createBranch is valid only for branch targets' })
      const s = validateGitCommitSha(target.value, ctx, '/target'); if (!s.ok) return s
      return ok({ profileId: pid.value, targetKind: 'commit', target: s.value })
    }
    case 'emerald.git.export_apply':
    case 'emerald.git.import_apply': {
      if (typeof args.previewToken !== 'string' || !TOKEN_RE.test(args.previewToken)) return refuse('InvalidArgument', ctx, { field: '/previewToken', detail: 'preview token must be 64 lowercase hex' })
      return ok({ previewToken: args.previewToken })
    }
  }
}
