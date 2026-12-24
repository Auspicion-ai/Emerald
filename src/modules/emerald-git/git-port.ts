import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { validateId } from '../../shared/emerald/validate.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import {
  validateGitBranchName,
  validateGitCommitSha,
  validateGitProfileId,
  validateGitWorktreePath,
  validateGitWriteFileInput,
  type GitBranchEntry,
  type GitBranchesInput,
  type GitBranchesResult,
  type GitCheckoutInput,
  type GitCheckoutResult,
  type GitCommitInput,
  type GitCommitResult,
  type GitDiffFile,
  type GitDiffHunk,
  type GitDiffInput,
  type GitDiffLine,
  type GitDiffResult,
  type GitListFilesInput,
  type GitListFilesResult,
  type GitLogEntry,
  type GitLogInput,
  type GitLogResult,
  type GitOpInput,
  type GitPort,
  type GitProfileCatalog,
  type GitProfileRootResolver,
  type GitReadFileInput,
  type GitReadFileResult,
  type GitStageInput,
  type GitStageResult,
  type GitStatusCode,
  type GitStatusEntry,
  type GitStatusInput,
  type GitStatusResult,
  type GitUnstageInput,
  type GitUnstageResult,
  type GitWriteFileInput,
  type GitWriteFileResult
} from '../../shared/emerald/git.js'
import { GitProcessRunner, configOverrides, type GitProcessRequest, type GitProcessResult } from './git-process.js'

export const DEFAULT_GIT_COMMIT_AUTHOR: { readonly name: string; readonly email: string } = { name: 'Emerald Git', email: 'emerald-git@localhost' }
import type { AdmissionScanner } from './admission.js'
import { PathJail, isDirectoryInManagedScope, isPathInManagedScope, validateManagedPath } from './path-jail.js'
import { runWithProfileLease, type ProfileLockManager } from './locks.js'
import { resolveProfileForOperation, type ResolvedGitProfile } from './profiles.js'
import type { LimitOverrides } from './events-types.js'

export interface GitChildProcessAdapterDeps {
  readonly executable: string
  readonly jail: PathJail
  readonly admission: AdmissionScanner
  readonly locks: ProfileLockManager
  readonly profiles: GitProfileCatalog
  readonly rootResolver: GitProfileRootResolver
  readonly clock: ClockPort
  readonly process?: GitProcessRunner
  readonly limits?: LimitOverrides
  readonly timeoutMs?: number
}

function sha256Hex(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex') }

function closedFields(value: unknown, allowed: readonly string[], required: readonly string[], ctx: CorrelationContext): Outcome<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected request object' })
  const obj = value as Record<string, unknown>
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) return refuse('UnknownField', ctx, { field: `/${k}`, detail: 'unrecognized field' })
  for (const k of required) if (!Object.prototype.hasOwnProperty.call(obj, k) || obj[k] === undefined) return refuse('MissingField', ctx, { field: `/${k}`, detail: 'required field missing' })
  if (typeof obj.correlationId !== 'string') return refuse('InvalidArgument', ctx, { field: '/correlationId' })
  const corr = validateId('correlation', obj.correlationId, ctx)
  if (!corr.ok) return refuse('InvalidArgument', ctx, { field: '/correlationId', detail: 'invalid correlationId' })
  if (obj.requestId !== undefined) {
    if (typeof obj.requestId !== 'string') return refuse('InvalidArgument', ctx, { field: '/requestId' })
    const req = validateId('request', obj.requestId, ctx)
    if (!req.ok) return refuse('InvalidArgument', ctx, { field: '/requestId', detail: 'invalid requestId' })
  }
  if (obj.actor !== undefined) {
    if (typeof obj.actor !== 'string' || obj.actor.length === 0 || obj.actor.length > 128) return refuse('InvalidArgument', ctx, { field: '/actor' })
  }
  return ok(obj)
}

function statusCode(ch: string): GitStatusCode {
  switch (ch) {
    case '.': return 'unmodified'
    case 'A': return 'added'
    case 'M': return 'modified'
    case 'D': return 'deleted'
    case 'R': return 'renamed'
    case 'C': return 'added'
    case 'T': return 'type-changed'
    case 'U': return 'conflicted'
    case '?': return 'untracked'
    case '!': return 'ignored'
    default: return 'modified'
  }
}

export class GitChildProcessAdapter implements GitPort {
  private readonly deps: GitChildProcessAdapterDeps
  private readonly runner: GitProcessRunner

  constructor(deps: GitChildProcessAdapterDeps) {
    this.deps = deps
    this.runner = deps.process ?? new GitProcessRunner()
  }

  private limit(key: string): number {
    const v = this.deps.limits?.[key]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
    return limitValue(key)
  }

  private ctxOf(input: any): CorrelationContext {
    return {
      correlationId: typeof input?.correlationId === 'string' ? input.correlationId : 'unknown',
      ...(typeof input?.requestId === 'string' ? { requestId: input.requestId } : {}),
      ...(typeof input?.actor === 'string' ? { actor: input.actor } : {})
    }
  }

  private async resolve(input: GitOpInput, ctx: CorrelationContext): Promise<Outcome<ResolvedGitProfile>> {
    const pid = validateGitProfileId(input?.profileId, ctx)
    if (!pid.ok) return pid
    return resolveProfileForOperation(this.deps.profiles, this.deps.rootResolver, pid.value, ctx)
  }

  private async withOp<T>(
    input: GitOpInput,
    mode: 'shared' | 'exclusive',
    ctx: CorrelationContext,
    fn: (profile: ResolvedGitProfile) => Promise<Outcome<T>>
  ): Promise<Outcome<T>> {
    try {
      const prof = await this.resolve(input, ctx)
      if (!prof.ok) return prof
      if (mode === 'exclusive' && prof.value.record.readOnly) return refuse('ReadOnlyProject', ctx, { subject: prof.value.record.profileId, field: '/profileId', detail: 'profile is read-only' })
      const run = async (): Promise<Outcome<T>> => {
        return await fn(prof.value)
      }
      return await runWithProfileLease(this.deps.locks, prof.value.record.profileId, mode, ctx, run)
    } catch {
      return refuse('InternalError', ctx, { field: '/operation', detail: 'git adapter operation failed' })
    }
  }

  private async runGit(profile: ResolvedGitProfile, ctx: CorrelationContext, subcommand: readonly string[], readOnly: boolean, extra: readonly string[] = []): Promise<Outcome<GitProcessResult>> {
    const scanned = await this.deps.admission.scan({ profile, ctx })
    if (!scanned.ok) return scanned as unknown as Outcome<GitProcessResult>
    const root = (await import('./profiles.js')).gitRootPath(profile.root)
    if (!root) return refuse('GitProfileNotFound', ctx, { subject: profile.record.profileId, detail: 'opaque root handle untrusted' })
    const commitIdentity = subcommand[0] === 'commit' ? (profile.record.commitAuthor ?? DEFAULT_GIT_COMMIT_AUTHOR) : profile.record.commitAuthor
    const req: GitProcessRequest = {
      executable: this.deps.executable,
      args: ['--no-pager', ...configOverrides(readOnly, commitIdentity), ...subcommand],
      cwd: root,
      readOnly,
      ...(commitIdentity !== undefined ? { commitAuthor: commitIdentity } : {}),
      ...(this.deps.timeoutMs !== undefined ? { timeoutMs: this.deps.timeoutMs } : {}),
      ctx: { correlationId: ctx.correlationId, ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}) },
      ...(this.deps.limits ? { limits: this.deps.limits } : {})
    }
    void extra
    return await this.runner.run(req)
  }

  private requireProfileReadOnly(profile: ResolvedGitProfile, ctx: CorrelationContext): Outcome<true> {
    if (profile.record.readOnly) return refuse('ReadOnlyProject', ctx, { subject: profile.record.profileId, field: '/profileId', detail: 'profile is read-only' })
    return ok(true)
  }

  private filterManaged(profile: ResolvedGitProfile, p: string): boolean { return isPathInManagedScope(profile.record, p) }

  async status(input: GitStatusInput): Promise<Outcome<GitStatusResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'includeUntracked', 'correlationId', 'requestId', 'actor'], ['profileId', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    if (input.includeUntracked !== undefined && typeof input.includeUntracked !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/includeUntracked' })
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const run = await this.runGit(profile, ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], true)
      if (!run.ok) return run
      try {
        const text = run.value.stdout.toString('utf8')
        let branch: string | null = null
        let detached = false
        let headCommit: string | undefined
        const entries: GitStatusEntry[] = []
        let truncated = false
        const max = this.limit('MAX_GIT_FILES')
        for (const rawLine of text.split(/\r?\n/)) {
          if (rawLine.length === 0) continue
          if (rawLine.startsWith('# branch.oid ')) {
            const v = rawLine.slice('# branch.oid '.length).trim()
            if (/^[0-9a-f]{7,64}$/.test(v)) headCommit = v
            continue
          }
          if (rawLine.startsWith('# branch.head ')) {
            const v = rawLine.slice('# branch.head '.length).trim()
            if (v === '(detached)') { detached = true; branch = null } else branch = v
            continue
          }
          if (rawLine.startsWith('#')) continue
          let entry: GitStatusEntry | undefined
          if (rawLine.startsWith('? ')) {
            if (input.includeUntracked === false) continue
            entry = { path: rawLine.slice(2), indexStatus: 'untracked', worktreeStatus: 'untracked', conflict: false }
          } else if (rawLine.startsWith('! ')) {
            continue
          } else if (rawLine.startsWith('1 ')) {
            const parts = rawLine.split(' ')
            const xy = parts[1] ?? '..'
            const p = parts.slice(8).join(' ')
            entry = { path: p, indexStatus: statusCode(xy[0] ?? '.'), worktreeStatus: statusCode(xy[1] ?? '.'), conflict: false }
          } else if (rawLine.startsWith('2 ')) {
            const parts = rawLine.split(' ')
            const xy = parts[1] ?? '..'
            const rest = parts.slice(9).join(' ')
            const [p, orig] = rest.split('\t')
            entry = { path: p ?? '', indexStatus: statusCode(xy[0] ?? '.'), worktreeStatus: statusCode(xy[1] ?? '.'), conflict: false }
            void orig
          } else if (rawLine.startsWith('u ')) {
            const parts = rawLine.split(' ')
            const p = parts.slice(10).join(' ')
            entry = { path: p, indexStatus: 'conflicted', worktreeStatus: 'conflicted', conflict: true }
          } else {
            continue
          }
          if (!entry) continue
          if (entry.path.split('/').some((s) => s.toLowerCase() === '.git')) continue
          if (!this.filterManaged(profile, entry.path)) continue
          if (entries.length >= max) { truncated = true; break }
          entries.push(entry)
        }
        return ok({
          profileId: profile.record.profileId,
          branch,
          detached,
          clean: entries.length === 0,
          ...(headCommit !== undefined ? { headCommit } : {}),
          entries,
          truncated
        })
      } catch {
        return refuse('ProviderError', ctx, { subject: profile.record.profileId, field: '/stdout', detail: 'malformed git status output' })
      }
    })
  }

  async diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'mode', 'commit', 'paths', 'correlationId', 'requestId', 'actor'], ['profileId', 'mode', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    if (input.mode !== 'worktree' && input.mode !== 'staged' && input.mode !== 'commit') return refuse('ValueOutOfRange', ctx, { field: '/mode' })
    if (input.commit !== undefined && input.mode !== 'commit') return refuse('UnknownField', ctx, { field: '/commit' })
    if (input.mode === 'commit') {
      const sha = validateGitCommitSha(input.commit, ctx, '/commit')
      if (!sha.ok) return sha
    }
    if (input.paths !== undefined) {
      if (!Array.isArray(input.paths)) return refuse('InvalidArgument', ctx, { field: '/paths' })
      if (input.paths.length > this.limit('MAX_GIT_PATHS_PER_OP')) return refuse('OversizeInput', ctx, { field: '/paths', detail: 'MAX_GIT_PATHS_PER_OP exceeded' })
      for (let i = 0; i < input.paths.length; i += 1) { const p = validateGitWorktreePath(input.paths[i], ctx, `/paths/${i}`); if (!p.ok) return p }
    }
    return this.withOp(input, 'shared', ctx, async (profile) => {
      if (input.paths) {
        for (let i = 0; i < input.paths.length; i += 1) {
          const mp = validateManagedPath(profile.record, input.paths[i], ctx, `/paths/${i}`)
          if (!mp.ok) return mp as unknown as Outcome<GitDiffResult>
        }
      }
      let sub: string[]
      if (input.mode === 'worktree') sub = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3']
      else if (input.mode === 'staged') sub = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3']
      else sub = ['show', '--format=', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--end-of-options', input.commit!]
      if (input.paths && input.paths.length > 0) sub.push('--', ...[...input.paths].sort())
      const run = await this.runGit(profile, ctx, sub, true)
      if (!run.ok) return run
      try {
        return ok(this.parseDiff(profile, input.mode, run.value.stdout.toString('utf8')))
      } catch {
        return refuse('ProviderError', ctx, { subject: profile.record.profileId, field: '/stdout', detail: 'malformed git diff output' })
      }
    })
  }

  private parseDiff(profile: ResolvedGitProfile, mode: GitDiffInput['mode'], text: string): GitDiffResult {
    const maxFiles = this.limit('MAX_GIT_DIFF_FILES')
    const maxLines = this.limit('MAX_GIT_DIFF_LINES')
    const files: GitDiffFile[] = []
    let current: { path: string; previousPath?: string; status: GitStatusCode; binary: boolean; hunks: Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: GitDiffLine[] }>; headerHunk?: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: GitDiffLine[] } } | undefined
    let totalFiles = 0
    let totalLines = 0
    let truncated = false
    const flush = (): void => {
      if (!current) return
      if (!current.path.split('/').some((s) => s.toLowerCase() === '.git') && this.filterManaged(profile, current.path)) {
        files.push({ path: current.path, ...(current.previousPath ? { previousPath: current.previousPath } : {}), status: current.status, binary: current.binary, hunks: current.hunks })
      }
      current = undefined
    }
    const lines = text.split(/\r?\n/)
    for (const line of lines) {
      if (line.startsWith('diff --git ')) {
        flush()
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
        if (!m) continue
        totalFiles += 1
        if (totalFiles > maxFiles) { truncated = true; break }
        current = { path: m[2]!, status: 'modified', binary: false, hunks: [] }
        continue
      }
      if (!current) continue
      if (line.startsWith('new file mode')) { current.status = 'added'; continue }
      if (line.startsWith('deleted file mode')) { current.status = 'deleted'; continue }
      if (line.startsWith('rename from ')) { current.previousPath = line.slice('rename from '.length); current.status = 'renamed'; continue }
      if (line.startsWith('rename to ')) { current.path = line.slice('rename to '.length); current.status = 'renamed'; continue }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') { current.binary = true; continue }
      const hm = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (hm) {
        const h = {
          oldStart: Number(hm[1]), oldLines: hm[2] === undefined ? 1 : Number(hm[2]),
          newStart: Number(hm[3]), newLines: hm[4] === undefined ? 1 : Number(hm[4]),
          lines: []
        }
        current.headerHunk = h
        current.hunks.push(h)
        continue
      }
      if (current.hunks.length === 0 && (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('similarity index ') || line.startsWith('old mode ') || line.startsWith('new mode '))) continue
      const hunk = current.hunks[current.hunks.length - 1]
      if (!hunk) continue
      if (totalLines >= maxLines) { truncated = true; break }
      let kind: GitDiffLine['kind'] | undefined
      let body = line
      if (line.startsWith('+')) { kind = 'add'; body = line.slice(1) }
      else if (line.startsWith('-')) { kind = 'remove'; body = line.slice(1) }
      else if (line.startsWith(' ')) { kind = 'context'; body = line.slice(1) }
      else if (line.length === 0) continue
      else if (line.startsWith('\\')) continue
      if (!kind) continue
      totalLines += 1
      hunk.lines.push({ kind, text: body.slice(0, limitValue('MAX_LINE_LENGTH_CHARS')) })
    }
    flush()
    return { profileId: profile.record.profileId, mode, files, totalFiles, totalLines, truncated }
  }

  async log(input: GitLogInput): Promise<Outcome<GitLogResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'limit', 'ref', 'correlationId', 'requestId', 'actor'], ['profileId', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    let limit = this.limit('MAX_GIT_LOG_ENTRIES')
    if (input.limit !== undefined) {
      if (typeof input.limit !== 'number' || !Number.isInteger(input.limit)) return refuse('InvalidArgument', ctx, { field: '/limit' })
      if (input.limit < 1) return refuse('ValueOutOfRange', ctx, { field: '/limit' })
      if (input.limit > this.limit('MAX_GIT_LOG_ENTRIES')) return refuse('OversizeInput', ctx, { field: '/limit', detail: 'MAX_GIT_LOG_ENTRIES exceeded' })
      limit = input.limit
    }
    if (input.ref !== undefined) {
      if (typeof input.ref !== 'string' || input.ref.startsWith('-') || !/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/.test(input.ref)) return refuse('InvalidArgument', ctx, { field: '/ref' })
    }
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const sub = ['log', '-z', `-n`, String(limit + 1), '--format=%H%x1f%s%x1f%an%x1f%aI%x1f%P', ...(input.ref ? ['--end-of-options', input.ref] : [])]
      const run = await this.runGit(profile, ctx, sub, true)
      if (!run.ok) return run
      try {
        const text = run.value.stdout.toString('utf8')
        const records = text.split('\0').filter((r) => r.trim().length > 0)
        const truncated = records.length > limit
        const entries: GitLogEntry[] = []
        for (const rec of records.slice(0, limit)) {
          const parts = rec.trim().split('\x1f')
          if (parts.length < 5) return refuse('ProviderError', ctx, { subject: profile.record.profileId, field: '/stdout', detail: 'malformed git log output' })
          const commit = parts[0]!
          if (!/^[0-9a-f]{7,64}$/.test(commit)) return refuse('ProviderError', ctx, { subject: profile.record.profileId, field: '/stdout', detail: 'malformed git log output' })
          const parents = parts[4]!.length > 0 ? parts[4]!.split(/\s+/).filter((s) => /^[0-9a-f]{7,64}$/.test(s)) : []
          entries.push({ commit, subject: parts[1]!.slice(0, 512), authorName: parts[2]!.slice(0, 128), authoredAt: parts[3]!, parents })
        }
        return ok({ profileId: profile.record.profileId, entries, truncated })
      } catch {
        return refuse('ProviderError', ctx, { subject: profile.record.profileId, field: '/stdout', detail: 'malformed git log output' })
      }
    })
  }

  async branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'correlationId', 'requestId', 'actor'], ['profileId', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const run = await this.runGit(profile, ctx, ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(HEAD)', 'refs/heads'], true)
      if (!run.ok) return run
      try {
        const text = run.value.stdout.toString('utf8')
        const rows = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
        const truncated = rows.length > this.limit('MAX_GIT_BRANCHES')
        const branches: GitBranchEntry[] = []
        let current: string | null = null
        for (const row of rows.slice(0, this.limit('MAX_GIT_BRANCHES'))) {
          const parts = row.split('\t')
          if (parts.length < 2) return refuse('ProviderError', ctx, { subject: profile.record.profileId, detail: 'malformed git branch output' })
          const name = parts[0]!
          const commit = parts[1]!
          const isCurrent = (parts[2] ?? '').trim() === '*'
          const bv = validateGitBranchName(name, ctx, '/branches')
          if (!bv.ok) return bv
          if (!/^[0-9a-f]{7,64}$/.test(commit)) return refuse('ProviderError', ctx, { subject: profile.record.profileId, detail: 'malformed git branch output' })
          if (isCurrent) current = name
          branches.push({ name, current: isCurrent, commit })
        }
        return ok({ profileId: profile.record.profileId, branches, current, detached: current === null, truncated })
      } catch {
        return refuse('ProviderError', ctx, { subject: profile.record.profileId, detail: 'malformed git branch output' })
      }
    })
  }

  private validatePathList(input: GitStageInput | GitUnstageInput, ctx: CorrelationContext): Outcome<string[]> {
    if (!Array.isArray(input.paths) || input.paths.length === 0) return refuse('InvalidArgument', ctx, { field: '/paths' })
    if (input.paths.length > this.limit('MAX_GIT_PATHS_PER_OP')) return refuse('OversizeInput', ctx, { field: '/paths', detail: 'MAX_GIT_PATHS_PER_OP exceeded' })
    const out: string[] = []
    const seen = new Set<string>()
    for (let i = 0; i < input.paths.length; i += 1) {
      const p = validateGitWorktreePath(input.paths[i], ctx, `/paths/${i}`)
      if (!p.ok) return p
      if (seen.has(p.value)) return refuse('InvalidArgument', ctx, { field: `/paths/${i}`, detail: 'duplicate path' })
      seen.add(p.value); out.push(p.value)
    }
    return ok(out)
  }

  async stage(input: GitStageInput): Promise<Outcome<GitStageResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'paths', 'correlationId', 'requestId', 'actor'], ['profileId', 'paths', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    const paths = this.validatePathList(input, ctx); if (!paths.ok) return paths
    return this.withOp(input, 'exclusive', ctx, async (profile) => {
      const ro = this.requireProfileReadOnly(profile, ctx); if (!ro.ok) return ro
      for (const p of paths.value) { const v = validateManagedPath(profile.record, p, ctx); if (!v.ok) return v }
      const sorted = [...paths.value].sort()
      const run = await this.runGit(profile, ctx, ['add', '--', ...sorted], false)
      if (!run.ok) return run
      return ok({ profileId: profile.record.profileId, stagedPaths: sorted, clean: true })
    })
  }

  async unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'paths', 'correlationId', 'requestId', 'actor'], ['profileId', 'paths', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    const paths = this.validatePathList(input, ctx); if (!paths.ok) return paths
    return this.withOp(input, 'exclusive', ctx, async (profile) => {
      const ro = this.requireProfileReadOnly(profile, ctx); if (!ro.ok) return ro
      for (const p of paths.value) { const v = validateManagedPath(profile.record, p, ctx); if (!v.ok) return v }
      const sorted = [...paths.value].sort()
      const run = await this.runGit(profile, ctx, ['restore', '--staged', '--', ...sorted], false)
      if (!run.ok) return run
      return ok({ profileId: profile.record.profileId, unstagedPaths: sorted, clean: true })
    })
  }

  async commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'message', 'correlationId', 'requestId', 'actor'], ['profileId', 'message', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    if (typeof input.message !== 'string' || input.message.length === 0) return refuse('InvalidArgument', ctx, { field: '/message' })
    if (input.message.length > this.limit('MAX_GIT_COMMIT_MESSAGE_CHARS')) return refuse('OversizeInput', ctx, { field: '/message', detail: 'MAX_GIT_COMMIT_MESSAGE_CHARS exceeded' })
    return this.withOp(input, 'exclusive', ctx, async (profile) => {
      const ro = this.requireProfileReadOnly(profile, ctx); if (!ro.ok) return ro
      const run = await this.runGit(profile, ctx, ['commit', '--no-verify', '-m', input.message], false)
      if (!run.ok) return run
      const head = await this.runGit(profile, ctx, ['rev-parse', 'HEAD'], true)
      if (!head.ok) return head
      const sha = head.value.stdout.toString('utf8').trim()
      if (!/^[0-9a-f]{7,64}$/.test(sha)) return refuse('ProviderError', ctx, { subject: profile.record.profileId, detail: 'malformed git commit output' })
      const branchRun = await this.runGit(profile, ctx, ['symbolic-ref', '--short', '-q', 'HEAD'], true)
      const branch = branchRun.ok ? branchRun.value.stdout.toString('utf8').trim() || null : null
      const outText = run.value.stdout.toString('utf8')
      const filesMatch = /(\d+)\s+files?\s+changed/.exec(outText)
      const filesCommitted = filesMatch ? Number(filesMatch[1]) : 0
      return ok({ profileId: profile.record.profileId, commit: sha, branch, filesCommitted })
    })
  }

  async checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'target', 'correlationId', 'requestId', 'actor'], ['profileId', 'target', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    if (!input.target || typeof input.target !== 'object' || Array.isArray(input.target)) return refuse('InvalidArgument', ctx, { field: '/target' })
    const t = input.target as any
    if (t.kind === 'branch') {
      const tc = closedFields(t, ['kind', 'branch', 'create'], ['kind', 'branch', 'create'], ctx); if (!tc.ok) return tc as Outcome<never>
      const b = validateGitBranchName(t.branch, ctx, '/target/branch'); if (!b.ok) return b
      if (typeof t.create !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/target/create' })
    } else if (t.kind === 'commit') {
      const tc = closedFields(t, ['kind', 'commit'], ['kind', 'commit'], ctx); if (!tc.ok) return tc as Outcome<never>
      const s = validateGitCommitSha(t.commit, ctx, '/target/commit'); if (!s.ok) return s
    } else {
      return refuse('ValueOutOfRange', ctx, { field: '/target/kind' })
    }
    return this.withOp<GitCheckoutResult>(input, 'exclusive', ctx, async (profile) => {
      const ro = this.requireProfileReadOnly(profile, ctx); if (!ro.ok) return ro
      if (input.target.kind === 'branch') {
        const args = input.target.create ? ['checkout', '-b', input.target.branch, '--end-of-options'] : ['checkout', '--end-of-options', input.target.branch]
        const run = await this.runGit(profile, ctx, args, false)
        if (!run.ok) return run
      } else {
        const run = await this.runGit(profile, ctx, ['checkout', '--detach', '--end-of-options', input.target.commit], false)
        if (!run.ok) return run
      }
      const head = await this.runGit(profile, ctx, ['rev-parse', 'HEAD'], true)
      if (!head.ok) return head
      const sha = head.value.stdout.toString('utf8').trim()
      if (!/^[0-9a-f]{7,64}$/.test(sha)) return refuse('ProviderError', ctx, { subject: profile.record.profileId, detail: 'malformed git checkout output' })
      if (input.target.kind === 'commit') return ok({ profileId: profile.record.profileId, branch: null, detached: true, headCommit: sha })
      const branchRun = await this.runGit(profile, ctx, ['symbolic-ref', '--short', '-q', 'HEAD'], true)
      const branch = branchRun.ok ? branchRun.value.stdout.toString('utf8').trim() || input.target.branch : input.target.branch
      return ok({ profileId: profile.record.profileId, branch, detached: false, headCommit: sha })
    })
  }

  async hasDirtyWorktree(input: GitOpInput): Promise<Outcome<boolean>> {
    const ctx = this.ctxOf(input)
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const run = await this.runGit(profile, ctx, ['status', '--porcelain=v2', '--branch', '--untracked-files=all'], true)
      if (!run.ok) return run as unknown as Outcome<never>
      const text = run.value.stdout.toString('utf8')
      let dirty = false
      for (const rawLine of text.split(/\r?\n/)) {
        if (rawLine.length === 0 || rawLine.startsWith('#') || rawLine.startsWith('! ')) continue
        dirty = true; break
      }
      return ok(dirty)
    })
  }

  async listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'includeIgnored', 'correlationId', 'requestId', 'actor'], ['profileId', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    if (input.includeIgnored !== undefined && typeof input.includeIgnored !== 'boolean') return refuse('InvalidArgument', ctx, { field: '/includeIgnored' })
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const adm = await this.deps.admission.scan({ profile, ctx }); if (!adm.ok) return adm as unknown as Outcome<never>
      const listed = await this.deps.jail.listFiles(profile.root, profile.record.profileId, ctx, {
        includeFile: (p) => isPathInManagedScope(profile.record, p),
        includeDir: (p) => isDirectoryInManagedScope(profile.record, p)
      })
      if (!listed.ok) return listed as unknown as Outcome<never>
      // Managed-scope filtering is applied by the adapter; worktree snapshot complete within MAX_GIT_FILES.
      const files = listed.value.files.filter((f) => this.filterManaged(profile, f.path))
      if (files.length > this.limit('MAX_GIT_FILES')) return refuse('OversizeInput', ctx, { subject: profile.record.profileId, field: '/files', detail: 'MAX_GIT_FILES exceeded' })
      return ok({ profileId: profile.record.profileId, files, truncated: listed.value.truncated })
    })
  }

  async readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>> {
    const ctx = this.ctxOf(input)
    const c = closedFields(input, ['profileId', 'path', 'correlationId', 'requestId', 'actor'], ['profileId', 'path', 'correlationId'], ctx)
    if (!c.ok) return c as Outcome<never>
    const p = validateGitWorktreePath(input.path, ctx, '/path'); if (!p.ok) return p
    return this.withOp(input, 'shared', ctx, async (profile) => {
      const v = validateManagedPath(profile.record, p.value, ctx); if (!v.ok) return v
      const adm = await this.deps.admission.scan({ profile, ctx }); if (!adm.ok) return adm as unknown as Outcome<never>
      return this.deps.jail.readFile(profile.root, profile.record.profileId, p.value, ctx) as Promise<Outcome<GitReadFileResult>>
    })
  }

  async writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>> {
    const ctx = this.ctxOf(input)
    const v = validateGitWriteFileInput(input, ctx)
    if (!v.ok) return v as Outcome<never>
    return this.withOp(input, 'exclusive', ctx, async (profile) => {
      const ro = this.requireProfileReadOnly(profile, ctx); if (!ro.ok) return ro
      const mp = validateManagedPath(profile.record, v.value.path, ctx); if (!mp.ok) return mp
      const adm = await this.deps.admission.scan({ profile, ctx }); if (!adm.ok) return adm as unknown as Outcome<never>
      const written = await this.deps.jail.guardedWrite(profile.root, profile.record.profileId, mp.value, v.value.text, v.value.guard, ctx)
      if (!written.ok) return written as unknown as Outcome<never>
      // Provider-level post-write digest verification. Callers performing multi-file export
      // accounting distinguish post-write refusals via the internal __written marker.
      const readBack = await this.deps.jail.readFile(profile.root, profile.record.profileId, mp.value, ctx)
      if (!readBack.ok) {
        const out: any = { ...readBack, __written: true }
        return out as Outcome<never>
      }
      if (readBack.value.sha256 !== written.value.sha256) {
        const out: any = refuse('ExportMismatch', ctx, { subject: profile.record.profileId, field: '/path', detail: 'post-write digest mismatch' })
        out.__written = true
        return out as Outcome<never>
      }
      return ok({ profileId: profile.record.profileId, path: mp.value, sha256: written.value.sha256, size: written.value.size, written: true })
    })
  }
}

void sha256Hex
