import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { RawLineTrace, RawRunResult, SnapshotFileMeta } from './metrics.js'
import type { RunnerProfile } from './profiles.js'

export interface TestRunInput {
  readonly profile: RunnerProfile
  readonly sandboxDir: string
  readonly files: readonly SnapshotFileMeta[]
  readonly correlationId: string
}
export interface TestRunnerPort {
  runTests(input: TestRunInput): Promise<Outcome<RawRunResult>>
  collectLineTrace(input: { readonly runToken: string; readonly correlationId: string }): Promise<Outcome<RawLineTrace>>
  discardRun?(runToken: string): void
}

export interface TestRunnerDeps {
  readonly clock?: ClockPort
  readonly sandboxAvailable?: boolean | (() => boolean)
  readonly spawnImpl?: typeof nodeSpawn
  readonly limits?: Readonly<Record<string, number | undefined>>
}

const ALLOWED_ENV_KEYS = ['PATH', 'LANG', 'LC_ALL', 'TZ']
const SAFE_ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

function limitFrom(limits: Readonly<Record<string, number | undefined>> | undefined, key: string): number {
  const v = limits?.[key]
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v
  return limitValue(key)
}

/**
 * Constrained TestRunnerPort implementation skeleton: argv-only spawn with
 * shell:false, allowlisted environment, bounded stdout/stderr, timeout process
 * kill, and fail-closed sandbox availability. Live V8 coverage/sampling
 * collection is supplied by a language/framework adapter that speaks the
 * reporter JSON protocol on stdout; this module never logs raw child output.
 */
export function createTestRunnerPort(deps: TestRunnerDeps = {}): TestRunnerPort {
  const spawnImpl = deps.spawnImpl ?? nodeSpawn
  const runs = new Map<string, { profile: RunnerProfile; trace?: RawLineTrace; run: RawRunResult }>()

  const sandboxAvailable = (): boolean => {
    try {
      if (typeof deps.sandboxAvailable === 'function') return deps.sandboxAvailable() === true
      if (typeof deps.sandboxAvailable === 'boolean') return deps.sandboxAvailable
      return false
    } catch {
      return false
    }
  }

  return {
    async runTests(input: TestRunInput): Promise<Outcome<RawRunResult>> {
      const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'test-runner' }
      try {
        if (!sandboxAvailable()) {
          return refuse('OperationUnsupported', ctx, { subject: input?.profile?.profileId ?? 'profile', detail: 'OS sandbox unavailable' })
        }
        const profile = input.profile
        const env: Record<string, string> = {}
        for (const key of ALLOWED_ENV_KEYS) {
          const val = process.env[key]
          if (typeof val === 'string') env[key] = val
        }
        env.HOME = input.sandboxDir
        env.TMPDIR = input.sandboxDir
        for (const [k, v] of Object.entries(profile.env)) {
          if (SAFE_ENV_KEY.test(k) && !/token|secret|password|cookie|authorization|capability/i.test(k) && !/^(NODE_OPTIONS|NODE_PATH|LD_PRELOAD|DYLD_)/i.test(k)) env[k] = v
        }
        const startedAt = deps.clock?.now?.() ?? new Date().toISOString()
        const maxOut = limitFrom(deps.limits, 'MAX_GRAPH_PAYLOAD_BYTES')
        const raw = await new Promise<Outcome<{ stdout: string; exitCode: number; timedOut: boolean; crashed: boolean }>>((resolve) => {
          let settled = false
          let outBytes = 0
          let errBytes = 0
          let timedOut = false
          let crashed = false
          let stdout = ''
          let child: ReturnType<typeof nodeSpawn>
          const killTree = (): void => {
            try {
              const pid = (child as any)?.pid
              if (typeof pid === 'number' && pid > 0 && process.platform !== 'win32') process.kill(-pid, 'SIGKILL')
              else if (typeof (child as any)?.kill === 'function') (child as any).kill('SIGKILL')
            } catch { try { (child as any)?.kill?.('SIGKILL') } catch { /* ignore */ } }
          }
          try {
            child = spawnImpl(profile.command, profile.args, {
              cwd: input.sandboxDir,
              env,
              shell: false,
              detached: process.platform !== 'win32',
              stdio: ['ignore', 'pipe', 'pipe']
            })
          } catch {
            resolve(refuse('ProviderUnavailable', ctx, { subject: profile.profileId, detail: 'runner spawn unavailable' }))
            return
          }
          const finish = (outcome: Outcome<{ stdout: string; exitCode: number; timedOut: boolean; crashed: boolean }>): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve(outcome)
          }
          const timer = setTimeout(() => {
            timedOut = true
            killTree()
            finish(refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'test runner timed out' }))
          }, profile.timeoutMs)
          child.stdout?.on('data', (chunk: Buffer | string) => {
            outBytes += Buffer.byteLength(chunk)
            if (outBytes > maxOut) {
              killTree()
              finish(refuse('OversizeInput', ctx, { subject: profile.profileId, field: 'stdout', detail: 'runner stdout exceeds MAX_GRAPH_PAYLOAD_BYTES' }))
              return
            }
            stdout += chunk.toString()
          })
          child.stderr?.on('data', (chunk: Buffer | string) => {
            errBytes += Buffer.byteLength(chunk)
            if (errBytes > maxOut) {
              killTree()
              finish(refuse('OversizeInput', ctx, { subject: profile.profileId, field: 'stderr', detail: 'runner stderr exceeds MAX_GRAPH_PAYLOAD_BYTES' }))
            }
          })
          child.on('error', () => {
            crashed = true
            finish(refuse('ProviderUnavailable', ctx, { subject: profile.profileId, detail: 'test runner spawn failed' }))
          })
          child.on('close', (code) => {
            if (settled) return
            finish(ok({ stdout, exitCode: typeof code === 'number' ? code : -1, timedOut, crashed }))
          })
        })
        if (!raw.ok) return raw
        // Reporter protocol: stdout is one canonical JSON object with tests/trace metadata.
        let parsed: any
        try { parsed = JSON.parse(raw.value.stdout) } catch { return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner report' }) }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.tests)) {
          return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner report' })
        }
        if (parsed.tests.length > limitFrom(deps.limits, 'MAX_TEST_EVENTS')) {
          return refuse('OversizeInput', ctx, { subject: profile.profileId, field: 'tests', detail: 'events exceed MAX_TEST_EVENTS' })
        }
        if (parsed.runnerVersion !== undefined && typeof parsed.runnerVersion !== 'string') return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner metadata' })
        if (parsed.framework !== undefined && typeof parsed.framework !== 'string') return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner metadata' })
        if (parsed.startedAt !== undefined && typeof parsed.startedAt !== 'string') return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner metadata' })
        if (parsed.endedAt !== undefined && typeof parsed.endedAt !== 'string') return refuse('ProviderError', ctx, { subject: profile.profileId, detail: 'malformed runner metadata' })
        if (parsed.trace !== undefined) {
          if (!parsed.trace || typeof parsed.trace !== 'object' || !Array.isArray(parsed.trace.events)) {
            return refuse('CoverageDataInvalid', ctx, { subject: profile.profileId, field: 'trace', detail: 'malformed trace envelope' })
          }
          if (parsed.trace.events.length > limitFrom(deps.limits, 'MAX_TEST_EVENTS')) {
            return refuse('OversizeInput', ctx, { subject: profile.profileId, field: 'trace/events', detail: 'events exceed MAX_TEST_EVENTS' })
          }
        }
        const endedAt = deps.clock?.now?.() ?? new Date().toISOString()
        const runToken = randomBytes(16).toString('hex')
        const result: RawRunResult = {
          runToken,
          runnerVersion: typeof parsed.runnerVersion === 'string' ? parsed.runnerVersion : profile.runnerVersion,
          framework: typeof parsed.framework === 'string' ? parsed.framework : profile.framework,
          startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : startedAt,
          endedAt: typeof parsed.endedAt === 'string' ? parsed.endedAt : endedAt,
          exitCode: raw.value.exitCode,
          timedOut: raw.value.timedOut,
          crashed: raw.value.crashed,
          tests: parsed.tests
        }
        const trace = parsed.trace !== undefined ? parsed.trace as RawLineTrace : undefined
        if (runs.size >= limitValue('MAX_ACTIVE_PREVIEWS')) {
          const oldest = runs.keys().next().value
          if (oldest !== undefined) runs.delete(oldest)
        }
        runs.set(runToken, { profile, run: result, ...(trace !== undefined ? { trace } : {}) })
        return ok(result)
      } catch {
        return refuse('ProviderError', ctx, { subject: input?.profile?.profileId ?? 'profile', detail: 'test runner failed' })
      }
    },
    async collectLineTrace(input: { readonly runToken: string; readonly correlationId: string }): Promise<Outcome<RawLineTrace>> {
      const ctx: CorrelationContext = { correlationId: input?.correlationId ?? 'test-collect' }
      try {
        const entry = runs.get(input?.runToken)
        if (!entry) return refuse('ProviderError', ctx, { subject: input?.runToken ?? 'runToken', detail: 'unknown run token' })
        runs.delete(input.runToken)
        if (!entry.trace) return refuse('CoverageDataInvalid', ctx, { subject: input.runToken, detail: 'trace missing from runner reporter protocol' })
        return ok(entry.trace)
      } catch {
        return refuse('CoverageDataInvalid', ctx, { subject: input?.runToken ?? 'runToken', detail: 'trace collection failed' })
      }
    },
    discardRun(runToken: string): void {
      try { runs.delete(runToken) } catch { /* ignore */ }
    }
  }
}
