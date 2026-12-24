import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import type {
  GitBranchEntry,
  GitBranchesInput,
  GitBranchesResult,
  GitCheckoutInput,
  GitCheckoutResult,
  GitCommitInput,
  GitCommitResult,
  GitDiffFile,
  GitDiffInput,
  GitDiffResult,
  GitListFilesInput,
  GitListFilesResult,
  GitLogEntry,
  GitLogInput,
  GitLogResult,
  GitPort,
  GitReadFileInput,
  GitReadFileResult,
  GitStageInput,
  GitStageResult,
  GitStatusEntry,
  GitStatusInput,
  GitStatusResult,
  GitUnstageInput,
  GitUnstageResult,
  GitWriteFileInput,
  GitWriteFileResult
} from '../../src/shared/emerald/git.js'

export interface FakeGitWorktreeFile {
  readonly text: string
  readonly binary?: boolean
  readonly size?: number
  readonly sha256?: string
}

export interface FakeGitPortOptions {
  readonly statusEntries?: GitStatusEntry[]
  readonly branch?: string | null
  readonly detached?: boolean
  readonly headCommit?: string
  readonly listTruncated?: boolean
  readonly diffs?: Partial<Record<GitDiffInput['mode'], GitDiffFile[]>>
  readonly diffTruncated?: boolean
  readonly logs?: GitLogEntry[]
  readonly branches?: GitBranchEntry[]
}

export interface FakeGitCall {
  readonly op: string
  readonly input: any
}

function sha256Hex(v: string | Uint8Array): string { return createHash('sha256').update(v).digest('hex') }

export class FakeGitPort implements GitPort {
  readonly calls: FakeGitCall[] = []
  readonly files = new Map<string, FakeGitWorktreeFile>()
  readonly writes: Array<{ path: string; text: string; guard: any }> = []
  statusEntries: GitStatusEntry[]
  branch: string | null
  detached: boolean
  headCommit?: string
  listTruncated: boolean
  diffs: Partial<Record<GitDiffInput['mode'], GitDiffFile[]>>
  diffTruncated: boolean
  logs: GitLogEntry[]
  branchEntries: GitBranchEntry[]
  failAt: Map<string, Parameters<typeof refuse>[0]> = new Map()
  postReadShaOverride: Map<string, string> = new Map()
  onWrite?: (path: string, text: string) => void

  constructor(opts: FakeGitPortOptions = {}) {
    this.statusEntries = opts.statusEntries ?? []
    this.branch = opts.branch === undefined ? 'main' : opts.branch
    this.detached = opts.detached ?? false
    this.headCommit = opts.headCommit ?? 'a'.repeat(40)
    this.listTruncated = opts.listTruncated ?? false
    this.diffs = opts.diffs ?? {}
    this.diffTruncated = opts.diffTruncated ?? false
    this.logs = opts.logs ?? []
    this.branchEntries = opts.branches ?? [{ name: 'main', current: true, commit: 'a'.repeat(40) }]
  }

  setFile(path: string, text: string, opts: { binary?: boolean; size?: number } = {}): void {
    this.files.set(path, { text, ...(opts.binary !== undefined ? { binary: opts.binary } : {}), ...(opts.size !== undefined ? { size: opts.size } : {}) })
  }

  private ctxOf(input: any): CorrelationContext { return { correlationId: typeof input?.correlationId === 'string' ? input.correlationId : 'unknown' } }
  private failIf(op: string, input: any): Outcome<never> | undefined {
    const name = this.failAt.get(op)
    if (name) return refuse(name, this.ctxOf(input), { subject: input?.profileId, field: `/${op}`, detail: 'injected fake failure' })
    return undefined
  }

  async status(input: GitStatusInput): Promise<Outcome<GitStatusResult>> {
    this.calls.push({ op: 'status', input })
    const f = this.failIf('status', input); if (f) return f
    return ok({ profileId: input.profileId, branch: this.branch, detached: this.detached, clean: this.statusEntries.length === 0, ...(this.headCommit !== undefined ? { headCommit: this.headCommit } : {}), entries: this.statusEntries.map((e) => ({ ...e })), truncated: false })
  }
  async diff(input: GitDiffInput): Promise<Outcome<GitDiffResult>> {
    this.calls.push({ op: 'diff', input })
    const f = this.failIf('diff', input); if (f) return f
    const files = (this.diffs[input.mode] ?? []).map((f) => ({ ...f }))
    const totalLines = files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0)
    return ok({ profileId: input.profileId, mode: input.mode, files, totalFiles: files.length, totalLines, truncated: this.diffTruncated })
  }
  async log(input: GitLogInput): Promise<Outcome<GitLogResult>> {
    this.calls.push({ op: 'log', input })
    const f = this.failIf('log', input); if (f) return f
    const limit = input.limit ?? this.logs.length
    return ok({ profileId: input.profileId, entries: this.logs.slice(0, limit).map((e) => ({ ...e, parents: [...e.parents] })), truncated: this.logs.length > limit })
  }
  async branches(input: GitBranchesInput): Promise<Outcome<GitBranchesResult>> {
    this.calls.push({ op: 'branches', input })
    const f = this.failIf('branches', input); if (f) return f
    const current = this.detached ? null : this.branch
    return ok({ profileId: input.profileId, branches: this.branchEntries.map((b) => ({ ...b })), current, detached: this.detached, truncated: false })
  }
  async hasDirtyWorktree(input: { readonly profileId: string; readonly correlationId: string }): Promise<Outcome<boolean>> {
    this.calls.push({ op: 'hasDirtyWorktree', input })
    const f = this.failIf('hasDirtyWorktree', input); if (f) return f
    return ok(this.statusEntries.length > 0)
  }
  async stage(input: GitStageInput): Promise<Outcome<GitStageResult>> {
    this.calls.push({ op: 'stage', input })
    const f = this.failIf('stage', input); if (f) return f
    return ok({ profileId: input.profileId, stagedPaths: [...input.paths].sort(), clean: true })
  }
  async unstage(input: GitUnstageInput): Promise<Outcome<GitUnstageResult>> {
    this.calls.push({ op: 'unstage', input })
    const f = this.failIf('unstage', input); if (f) return f
    return ok({ profileId: input.profileId, unstagedPaths: [...input.paths].sort(), clean: true })
  }
  async commit(input: GitCommitInput): Promise<Outcome<GitCommitResult>> {
    this.calls.push({ op: 'commit', input })
    const f = this.failIf('commit', input); if (f) return f
    return ok({ profileId: input.profileId, commit: 'b'.repeat(40), branch: this.branch, filesCommitted: this.statusEntries.length })
  }
  async checkout(input: GitCheckoutInput): Promise<Outcome<GitCheckoutResult>> {
    this.calls.push({ op: 'checkout', input })
    const f = this.failIf('checkout', input); if (f) return f
    if (input.target.kind === 'branch') return ok({ profileId: input.profileId, branch: input.target.branch, detached: false, headCommit: 'c'.repeat(40) })
    return ok({ profileId: input.profileId, branch: null, detached: true, headCommit: input.target.commit })
  }
  async listFiles(input: GitListFilesInput): Promise<Outcome<GitListFilesResult>> {
    this.calls.push({ op: 'listFiles', input })
    const f = this.failIf('listFiles', input); if (f) return f
    const files = [...this.files.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([path, v]) => ({
      path,
      size: v.size ?? Buffer.byteLength(v.text, 'utf8'),
      ...(v.sha256 !== undefined ? { sha256: v.sha256 } : {})
    }))
    return ok({ profileId: input.profileId, files, truncated: this.listTruncated })
  }
  async readFile(input: GitReadFileInput): Promise<Outcome<GitReadFileResult>> {
    this.calls.push({ op: 'readFile', input })
    const f = this.failIf('readFile', input); if (f) return f
    const file = this.files.get(input.path)
    if (!file) return refuse('FileNotFound', this.ctxOf(input), { subject: input.profileId, field: '/path' })
    const bytes = Buffer.from(file.text, 'utf8')
    const sha = this.postReadShaOverride.get(input.path) ?? file.sha256 ?? sha256Hex(bytes)
    return ok({
      profileId: input.profileId,
      path: input.path,
      bytes: new Uint8Array(bytes),
      ...(file.binary ? {} : { text: file.text }),
      binary: file.binary === true,
      sha256: sha,
      size: file.size ?? bytes.length
    })
  }
  async writeFile(input: GitWriteFileInput): Promise<Outcome<GitWriteFileResult>> {
    this.calls.push({ op: 'writeFile', input })
    const f = this.failIf('writeFile', input); if (f) return f
    const existing = this.files.get(input.path)
    if (input.guard.kind === 'absent' && existing) return refuse('ConflictError', this.ctxOf(input), { subject: input.profileId, field: '/guard', detail: 'target exists for absent guard' })
    if (input.guard.kind === 'sha256') {
      if (!existing) return refuse('ConflictError', this.ctxOf(input), { subject: input.profileId, field: '/guard', detail: 'target missing for sha256 guard' })
      const cur = existing.sha256 ?? sha256Hex(Buffer.from(existing.text, 'utf8'))
      if (cur !== input.guard.sha256) return refuse('ConflictError', this.ctxOf(input), { subject: input.profileId, field: '/guard', detail: 'target digest changed' })
    }
    this.writes.push({ path: input.path, text: input.text, guard: input.guard })
    if (this.onWrite) this.onWrite(input.path, input.text)
    const bytes = Buffer.from(input.text, 'utf8')
    this.files.set(input.path, { text: input.text })
    return ok({ profileId: input.profileId, path: input.path, sha256: sha256Hex(bytes), size: bytes.length, written: true })
  }
}

export interface FakeSpawnResponse {
  readonly stdout?: string
  readonly stderr?: string
  readonly exitCode?: number | null
  readonly errorCode?: string
  readonly hang?: boolean
}

export function makeFakeGitSpawn(responses: FakeSpawnResponse[] | ((args: string[]) => FakeSpawnResponse)) {
  const calls: Array<{ executable: string; args: string[]; opts: any }> = []
  let index = 0
  const fn = (executable: string, args: string[], opts: any) => {
    calls.push({ executable, args: [...args], opts })
    const response = typeof responses === 'function' ? responses(args) : (responses[index++] ?? { exitCode: 0 })
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.pid = 99999
    child.kill = () => true
    setImmediate(() => {
      if (response.errorCode) {
        const err: any = new Error(response.errorCode)
        err.code = response.errorCode
        child.emit('error', err)
        return
      }
      if (response.hang) return
      if (response.stdout) child.stdout.emit('data', Buffer.from(response.stdout, 'utf8'))
      if (response.stderr) child.stderr.emit('data', Buffer.from(response.stderr, 'utf8'))
      child.emit('close', response.exitCode === undefined ? 0 : response.exitCode)
    })
    return child
  }
  return { spawnProcess: fn as any, calls }
}
