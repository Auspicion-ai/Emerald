import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { LimitOverrides } from './events-types.js'

export interface GitProcessRequest {
  readonly executable: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly readOnly: boolean
  readonly timeoutMs?: number
  readonly commitAuthor?: { readonly name: string; readonly email: string }
  readonly ctx: CorrelationContext
  readonly limits?: LimitOverrides
}

export interface GitProcessResult {
  readonly stdout: Buffer
  readonly stderrBytes: number
  readonly exitCode: number
}

export interface GitProcessDeps {
  readonly spawnProcess?: typeof spawn
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  readonly killGraceMs?: number
}

const SANDBOX = (() => {
  let dir: string | undefined
  return () => {
    if (dir) return dir
    // Unique private sandbox avoids predictable shared /tmp namespace hijacking.
    dir = mkdtempSync(path.join(os.tmpdir(), 'emerald-git-'))
    const home = path.join(dir, 'home')
    const xdg = path.join(dir, 'xdg')
    const hooks = path.join(dir, 'hooks')
    const emptyConfig = path.join(dir, 'gitconfig')
    const emptyAttrs = path.join(dir, 'attributes')
    for (const d of [home, xdg, hooks]) mkdirSync(d, { mode: 0o700 })
    writeFileSync(emptyConfig, '', { mode: 0o600, flag: 'wx' })
    writeFileSync(emptyAttrs, '', { mode: 0o600, flag: 'wx' })
    return dir
  }
})()

export function gitSandboxPaths(): { root: string; home: string; xdg: string; hooks: string; config: string; attributes: string } {
  const root = SANDBOX()
  return {
    root,
    home: path.join(root, 'home'),
    xdg: path.join(root, 'xdg'),
    hooks: path.join(root, 'hooks'),
    config: path.join(root, 'gitconfig'),
    attributes: path.join(root, 'attributes')
  }
}

export function buildSanitizedEnv(executable: string, readOnly: boolean, base: NodeJS.ProcessEnv = process.env, commitAuthor?: { readonly name: string; readonly email: string }): Record<string, string> {
  const sb = gitSandboxPaths()
  const resolvedExec = path.resolve(executable)
  const env: Record<string, string> = {
    PATH: path.dirname(resolvedExec),
    LC_ALL: 'C',
    LANG: 'C',
    TERM: 'dumb',
    HOME: sb.home,
    XDG_CONFIG_HOME: sb.xdg,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: sb.config,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_SSH_COMMAND: 'false',
    GIT_PAGER: 'cat',
    PAGER: 'cat',
    GIT_EDITOR: 'true',
    EDITOR: 'true',
    GIT_ADVICE: '0'
  }
  if (readOnly) env.GIT_OPTIONAL_LOCKS = '0'
  if (commitAuthor !== undefined) {
    env.GIT_AUTHOR_NAME = commitAuthor.name
    env.GIT_AUTHOR_EMAIL = commitAuthor.email
    env.GIT_COMMITTER_NAME = commitAuthor.name
    env.GIT_COMMITTER_EMAIL = commitAuthor.email
  }
  void base
  return env
}

export function configOverrides(readOnly: boolean, commitAuthor?: { readonly name: string; readonly email: string }): string[] {
  const sb = gitSandboxPaths()
  const pairs: Array<[string, string]> = [
    ['core.hooksPath', sb.hooks],
    ['core.fsmonitor', 'false'],
    ['core.attributesFile', sb.attributes],
    ['core.autocrlf', 'false'],
    ['credential.helper', ''],
    ['protocol.allow', 'never'],
    ['commit.gpgsign', 'false'],
    ['core.editor', 'true'],
    ['core.pager', 'cat'],
    ['status.submoduleSummary', 'false']
  ]
  const out: string[] = []
  for (const [k, v] of pairs) out.push('-c', `${k}=${v}`)
  if (commitAuthor !== undefined) out.push('-c', `user.name=${commitAuthor.name}`, '-c', `user.email=${commitAuthor.email}`)
  if (readOnly) out.push('--no-optional-locks')
  return out
}

function limitOf(limits: LimitOverrides | undefined, key: string): number {
  const v = limits?.[key]
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  return limitValue(key)
}

export class GitProcessRunner {
  private readonly deps: GitProcessDeps
  constructor(deps: GitProcessDeps = {}) { this.deps = deps }

  run(req: GitProcessRequest): Promise<Outcome<GitProcessResult>> {
    return new Promise((resolve) => {
      if (typeof req.executable !== 'string' || !path.isAbsolute(req.executable)) {
        resolve(refuse('ProviderUnavailable', req.ctx, { field: '/process', detail: 'fixed absolute git executable required' }))
        return
      }
      const spawnFn = this.deps.spawnProcess ?? spawn
      const stdoutCap = limitOf(req.limits, 'MAX_GIT_OUTPUT_BYTES')
      const stderrCap = limitOf(req.limits, 'MAX_GIT_STDERR_BYTES')
      const timeoutMs = req.timeoutMs !== undefined && req.timeoutMs > 0 ? req.timeoutMs : limitOf(req.limits, 'MAX_GIT_PROCESS_TIMEOUT_MS')
      let child: ReturnType<typeof spawn>
      try {
        child = spawnFn(req.executable, [...req.args], {
          cwd: req.cwd,
          env: buildSanitizedEnv(req.executable, req.readOnly, process.env, req.commitAuthor),
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true
        })
      } catch {
        resolve(refuse('ProviderUnavailable', req.ctx, { field: '/process', detail: 'git process unavailable' }))
        return
      }
      let settled = false
      let killed = false
      let killedOutcome: Outcome<GitProcessResult> | undefined
      const chunks: Buffer[] = []
      let outBytes = 0
      let errBytes = 0
      let timerHandle: unknown
      let killTimerHandle: unknown
      const clearTimerFn = (h: unknown): void => {
        if (h === undefined) return
        try { if (this.deps.clearTimer) this.deps.clearTimer(h); else clearTimeout(h as ReturnType<typeof setTimeout>) } catch { /* ignore */ }
      }
      const setTimerFn = (fn: () => void, ms: number): unknown => this.deps.setTimer ? this.deps.setTimer(fn, ms) : setTimeout(fn, ms)
      const killGroup = (signal: NodeJS.Signals): void => {
        const pid = child.pid
        if (typeof pid !== 'number') return
        try { process.kill(-pid, signal) } catch { try { child.kill(signal) } catch { /* ignore */ } }
      }
      const finish = (out: Outcome<GitProcessResult>): void => {
        if (settled) return
        settled = true
        clearTimerFn(timerHandle)
        clearTimerFn(killTimerHandle)
        resolve(out)
      }
      const killAndFinish = (out: Outcome<GitProcessResult>): void => {
        if (killed) { finish(out); return }
        killed = true
        killedOutcome = out
        killGroup('SIGTERM')
        const grace = this.deps.killGraceMs ?? 100
        killTimerHandle = setTimerFn(() => {
          killGroup('SIGKILL')
          finish(killedOutcome ?? out)
        }, grace)
      }
      const timeout = (): void => {
        killAndFinish(refuse('ProviderError', req.ctx, { field: '/process', detail: 'git process timed out' }))
      }
      if (timeoutMs > 0) timerHandle = setTimerFn(timeout, timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        if (settled) return
        outBytes += chunk.length
        if (outBytes > stdoutCap) {
          killAndFinish(refuse('OversizeInput', req.ctx, { field: '/stdout', detail: 'MAX_GIT_OUTPUT_BYTES exceeded' }))
          return
        }
        chunks.push(Buffer.from(chunk))
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (settled) return
        errBytes += chunk.length
        if (errBytes > stderrCap) {
          killAndFinish(refuse('OversizeInput', req.ctx, { field: '/stderr', detail: 'MAX_GIT_STDERR_BYTES exceeded' }))
        }
      })
      child.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return
        if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) {
          finish(refuse('ProviderUnavailable', req.ctx, { field: '/process', detail: 'git process unavailable' }))
        } else {
          finish(refuse('ProviderError', req.ctx, { field: '/process', detail: 'git process failed' }))
        }
      })
      child.on('close', (code: number | null) => {
        if (settled) return
        if (killed) { finish(killedOutcome ?? refuse('ProviderError', req.ctx, { field: '/process', detail: 'git process terminated' })); return }
        if (code === 0) {
          finish(ok({ stdout: Buffer.concat(chunks), stderrBytes: errBytes, exitCode: 0 }))
        } else {
          finish(refuse('ProviderError', req.ctx, { field: '/process', detail: 'git process failed' }))
        }
      })
    })
  }
}
