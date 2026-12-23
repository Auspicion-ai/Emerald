import { spawn, type ChildProcess } from 'node:child_process'
import { createGnosisBridge, type BridgeHandle, type GnosisBridgeOptions } from './bridge.js'
import { createHttpGnosisEngine, isLoopbackHttpUrl, type GnosisEngine } from './engine.js'
import { refuse, type Outcome } from '../shared/emerald/result.js'
import { BridgeAuthState, type BridgeAuthOptions } from './auth.js'
import { loadOperatorBridgeSettings } from './settings.js'

export interface SpawnEngineConfig {
  readonly command: string
  readonly args?: readonly string[]
  readonly cwd?: string
  readonly env?: Record<string, string>
  readonly baseUrl?: string
  readonly handshakeTimeoutMs?: number
  readonly handshakePrefix?: string
}

export interface EngineProcessHandle {
  readonly engine: GnosisEngine
  readonly child: ChildProcess
  readonly ready: true
  close(): Promise<void>
}

export interface BridgeRuntimeConfig {
  readonly spawn: SpawnEngineConfig
  readonly auth?: BridgeAuthState
  readonly authOptions?: BridgeAuthOptions
  readonly bindHost?: string
  readonly port?: number
  readonly now?: () => number
  readonly logger?: (event: string, refusal?: string) => void
  readonly operatorSettingsPath?: string
}

const DEFAULT_HANDSHAKE_PREFIX = 'GNOSIS_HANDSHAKE '
const DEFAULT_ENGINE_URL = 'http://127.0.0.1:3790'

const SPAWN_FORBIDDEN_KEYS = ['connect', 'connectUrl', 'adopt', 'adoptUrl', 'engineToken', 'token', 'engineUrl', 'existingEngine', 'engine']

export function spawnGnosisEngine(config: SpawnEngineConfig & Record<string, unknown>): Promise<Outcome<EngineProcessHandle>> {
  return new Promise((resolve) => {
    if (!config || typeof config.command !== 'string' || config.command.length === 0) {
      resolve(refuse('SchemaMismatch', { correlationId: 'spawn' }, { field: 'command', detail: 'engine command required' }))
      return
    }
    for (const key of SPAWN_FORBIDDEN_KEYS) {
      if (Object.prototype.hasOwnProperty.call(config, key)) {
        resolve(refuse('OperationUnsupported', { correlationId: 'spawn' }, { field: `/${key}`, detail: 'connect/adopt mode is forbidden' }))
        return
      }
    }
    if (config.baseUrl !== undefined && !isLoopbackHttpUrl(config.baseUrl)) {
      resolve(refuse('OperationUnsupported', { correlationId: 'spawn' }, { field: '/baseUrl', detail: 'engine endpoint must be loopback HTTP' }))
      return
    }
    let child: ChildProcess
    try {
      child = spawn(config.command, [...(config.args ?? [])], {
        cwd: config.cwd,
        env: { ...process.env, ...(config.env ?? {}) },
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch {
      resolve(refuse('EngineUnavailable', { correlationId: 'spawn' }, { detail: 'engine spawn failed' }))
      return
    }
    const timeoutMs = config.handshakeTimeoutMs ?? 15000
    const prefix = config.handshakePrefix ?? DEFAULT_HANDSHAKE_PREFIX
    let settled = false
    let buffer = ''
    const finish = (out: Outcome<EngineProcessHandle>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!out.ok) {
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        resolve(out)
      } else {
        resolve(out)
      }
    }
    const timer = setTimeout(() => {
      finish(refuse('EngineUnavailable', { correlationId: 'spawn' }, { detail: 'engine handshake timeout' }))
    }, timeoutMs)
    const close = (): Promise<void> => new Promise((resolveClose) => {
      if (child.exitCode !== null || child.signalCode !== null) { resolveClose(); return }
      const killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 5000)
      child.once('exit', () => { clearTimeout(killTimer); resolveClose() })
      try { child.kill('SIGTERM') } catch { clearTimeout(killTimer); resolveClose() }
    })
    child.stderr?.on('data', () => { /* drain engine logs without leaking token/body */ })
    child.stderr?.resume?.()
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return
      buffer += chunk.toString('utf8')
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '')
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith(prefix)) continue
        let token: string | undefined
        try {
          const parsed = JSON.parse(line.slice(prefix.length)) as { token?: unknown }
          if (parsed && typeof parsed.token === 'string' && parsed.token.length > 0) token = parsed.token
        } catch { token = undefined }
        if (!token) {
          finish(refuse('EngineUnavailable', { correlationId: 'spawn' }, { detail: 'engine handshake malformed' }))
          return
        }
        const engine = createHttpGnosisEngine({ baseUrl: config.baseUrl ?? DEFAULT_ENGINE_URL, token })
        finish({ ok: true, value: { engine, child, ready: true, close } })
        return
      }
    })
    child.once('error', () => {
      finish(refuse('EngineUnavailable', { correlationId: 'spawn' }, { detail: 'engine spawn failed' }))
    })
    child.once('exit', () => {
      if (!settled) finish(refuse('EngineUnavailable', { correlationId: 'spawn' }, { detail: 'engine exited before handshake' }))
    })
  })
}

const CONNECT_KEYS = ['connect', 'connectUrl', 'adopt', 'adoptUrl', 'engineToken', 'token', 'engineUrl', 'existingEngine', 'engine']

export async function createBridgeRuntime(config: BridgeRuntimeConfig & Record<string, unknown>): Promise<Outcome<{ bridge: BridgeHandle; engineProcess: EngineProcessHandle; url: string; controlUrl: string; port: number; controlPort: number }>> {
  if (!config || typeof config !== 'object') return refuse('InvalidArgument', { correlationId: 'runtime' }, { detail: 'runtime config required' })
  for (const key of CONNECT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(config, key)) {
      return refuse('OperationUnsupported', { correlationId: 'runtime' }, { field: `/${key}`, detail: 'connect/adopt mode is forbidden' })
    }
  }
  if (!config.spawn || typeof config.spawn !== 'object') return refuse('SchemaMismatch', { correlationId: 'runtime' }, { field: '/spawn', detail: 'spawn config required' })
  const bindHost = config.bindHost ?? '127.0.0.1'
  if (bindHost !== '127.0.0.1' && bindHost !== 'localhost' && bindHost !== '::1') {
    return refuse('InvalidArgument', { correlationId: 'runtime' }, { field: '/bindHost', detail: 'bridge must bind loopback only' })
  }
  const spawnConfig = config.spawn as SpawnEngineConfig & Record<string, unknown>
  for (const key of SPAWN_FORBIDDEN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(spawnConfig, key)) {
      return refuse('OperationUnsupported', { correlationId: 'runtime' }, { field: `/spawn/${key}`, detail: 'connect/adopt mode is forbidden' })
    }
  }
  if (spawnConfig.baseUrl !== undefined && !isLoopbackHttpUrl(spawnConfig.baseUrl)) {
    return refuse('OperationUnsupported', { correlationId: 'runtime' }, { field: '/spawn/baseUrl', detail: 'engine endpoint must be loopback HTTP' })
  }
  let authOptions: BridgeAuthOptions | undefined = config.authOptions
  if (!config.auth) {
    if (!authOptions) {
      if (typeof config.operatorSettingsPath !== 'string' || config.operatorSettingsPath.length === 0) {
        return refuse('SchemaMismatch', { correlationId: 'runtime' }, { field: '/operatorSettingsPath', detail: 'operator capability policy and control keys are required' })
      }
      const loaded = await loadOperatorBridgeSettings(config.operatorSettingsPath)
      if (!loaded.ok) return loaded
      authOptions = loaded.value
    }
  }
  const spawned = await spawnGnosisEngine(config.spawn as SpawnEngineConfig & Record<string, unknown>)
  if (!spawned.ok) return spawned
  const opts: GnosisBridgeOptions = {
    engine: spawned.value.engine,
    ...(config.auth ? { auth: config.auth } : {}),
    ...(authOptions ? { authOptions } : {}),
    ...(config.now ? { now: config.now } : {}),
    ...(config.logger ? { logger: config.logger } : {})
  }
  const bridge = createGnosisBridge(opts)
  let listened: Awaited<ReturnType<BridgeHandle['listen']>>
  try {
    listened = await bridge.listen(config.port ?? 0, config.bindHost ?? '127.0.0.1')
  } catch {
    try { await bridge.close() } catch { /* ignore */ }
    try { await spawned.value.close() } catch { /* ignore */ }
    return refuse('EngineUnavailable', { correlationId: 'runtime' }, { field: '/port', detail: 'bridge listen failed' })
  }
  return {
    ok: true,
    value: {
      bridge,
      engineProcess: spawned.value,
      url: listened.url,
      controlUrl: listened.controlUrl,
      port: listened.port,
      controlPort: listened.controlPort
    }
  }
}
