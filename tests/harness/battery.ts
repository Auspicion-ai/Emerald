import { promises as fs } from 'node:fs'
import type { Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ATTACK_VECTORS, CONTRACTS, limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import { preflightPlaywrightSession } from './playwright.js'
import {
  closedObject,
  fail,
  FIXED_CLOCK_AT,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

import type { AssertionCheck } from './assertions.js'

export type HarnessLayer = 'unit' | 'integration' | 'envelope' | 'oracle' | 'docs' | 'live-electron' | 'playwright'
export type HarnessStatus = 'pass' | 'fail' | 'park' | 'missing'
export interface ParkRecord { readonly surface: string; readonly reason: string }
export interface BatteryCaseResult {
  readonly caseId: string
  readonly layer: HarnessLayer
  readonly status: Exclude<HarnessStatus, 'missing'>
  readonly av: readonly string[]
  readonly checks: readonly AssertionCheck[]
}
export interface BatteryReport {
  readonly batteryId: string
  readonly layer: HarnessLayer
  readonly status: HarnessStatus
  readonly cases: readonly BatteryCaseResult[]
  readonly parks: readonly ParkRecord[]
  readonly correlationId: string
  readonly startedAt: string
  readonly finishedAt: string
}
export interface LiveLegPreflight {
  readonly usable: boolean
  readonly display: string | null
  readonly profileFresh: boolean
  readonly engineStoreFresh: boolean
  readonly loopbackOnly: boolean
  readonly bridgeAuthReady: boolean
  readonly park?: ParkRecord
}
export interface LiveLegReport {
  readonly layer: 'live-electron'
  readonly batteryId: string
  readonly status: HarnessStatus
  readonly preflight: LiveLegPreflight
  readonly cases: readonly BatteryCaseResult[]
  readonly parks: readonly ParkRecord[]
  readonly correlationId: string
}

const LAYERS: readonly HarnessLayer[] = ['unit', 'integration', 'envelope', 'oracle', 'docs', 'live-electron', 'playwright']
const BATTERY_IDS: readonly string[] = (ATTACK_VECTORS.batteries as readonly { id: string }[]).map((b) => b.id)
const AV_IDS: readonly string[] = (ATTACK_VECTORS.vectors as readonly { id: string }[]).map((v) => v.id)

function validLayer(value: unknown): value is HarnessLayer {
  return typeof value === 'string' && (LAYERS as readonly string[]).includes(value)
}

function validateAvList(value: unknown, ctx: CorrelationContext, field: string): Outcome<string[]> {
  if (value === undefined) return ok([])
  if (!Array.isArray(value) || value.length > 32) return fail('battery', 'InvalidArgument', ctx, { field })
  const out: string[] = []
  for (let i = 0; i < value.length; i += 1) {
    const av = value[i]
    if (typeof av !== 'string' || !AV_IDS.includes(av)) return fail('battery', 'SchemaMismatch', ctx, { field: `${field}/${i}`, detail: 'noncanonical attack vector id' })
    out.push(av)
  }
  return ok(out)
}

function parseCase(raw: unknown, layer: HarnessLayer, ctx: CorrelationContext, index: number): Outcome<BatteryCaseResult> {
  if (!isPlainObject(raw)) return fail('battery', 'InvalidArgument', ctx, { field: `/cases/${index}` })
  const closed = closedObject('battery', raw, ['caseId', 'av', 'checks', 'status'], ['caseId'], ctx, `/cases/${index}`)
  if (!closed.ok) return closed as Outcome<never>
  const c = closed.value
  if (typeof c.caseId !== 'string' || c.caseId.length === 0 || c.caseId.length > 128 || hasLoneSurrogate(c.caseId)) return fail('battery', 'InvalidArgument', ctx, { field: `/cases/${index}/caseId` })
  const av = validateAvList(c.av, ctx, `/cases/${index}/av`)
  if (!av.ok) return av as Outcome<never>
  const checks: AssertionCheck[] = []
  if (c.checks !== undefined) {
    if (!Array.isArray(c.checks) || c.checks.length > 128) return fail('battery', 'InvalidArgument', ctx, { field: `/cases/${index}/checks` })
    for (const rawCheck of c.checks) {
      if (!isPlainObject(rawCheck) || typeof rawCheck.check !== 'string' || typeof rawCheck.passed !== 'boolean') return fail('battery', 'InvalidArgument', ctx, { field: `/cases/${index}/checks` })
      checks.push({
        check: rawCheck.check,
        passed: rawCheck.passed,
        expected: typeof rawCheck.expected === 'string' ? sanitizeMismatchValue(rawCheck.expected, 80) : '',
        actual: typeof rawCheck.actual === 'string' ? sanitizeMismatchValue(rawCheck.actual, 80) : ''
      })
    }
  }
  let status: Exclude<HarnessStatus, 'missing'>
  if (c.status !== undefined) {
    if (c.status !== 'pass' && c.status !== 'fail' && c.status !== 'park') return fail('battery', 'ValueOutOfRange', ctx, { field: `/cases/${index}/status` })
    status = c.status
  } else {
    status = checks.some((x) => !x.passed) ? 'fail' : 'pass'
  }
  return ok({ caseId: c.caseId, layer, status, av: av.value, checks })
}

export async function runBattery(input: unknown, env: unknown, context: HarnessContext): Promise<Outcome<BatteryReport>> {
  const operation = 'battery'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input, ['batteryId', 'layer', 'cases'], ['batteryId', 'layer'], ctx)
    if (!closed.ok) return closed
    if (typeof closed.value.batteryId !== 'string' || !BATTERY_IDS.includes(closed.value.batteryId)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/batteryId', detail: 'unknown canonical battery id' })
    }
    if (!validLayer(closed.value.layer)) return fail(operation, 'ValueOutOfRange', ctx, { field: '/layer', detail: 'invalid harness layer' })
    const layer = closed.value.layer
    const rawCases = closed.value.cases ?? (isPlainObject(env) && Array.isArray((env as any).cases) ? (env as any).cases : undefined)
    if (rawCases !== undefined && !Array.isArray(rawCases)) return fail(operation, 'InvalidArgument', ctx, { field: '/cases' })
    const inputCases: unknown[] = rawCases ?? [{ caseId: `${closed.value.batteryId}:${layer}`, av: [], checks: [] }]
    if (inputCases.length > 256) return fail(operation, 'OversizeInput', ctx, { field: '/cases' })
    const cases: BatteryCaseResult[] = []
    for (let i = 0; i < inputCases.length; i += 1) {
      const parsed = parseCase(inputCases[i], layer, ctx, i)
      if (!parsed.ok) return parsed as Outcome<never>
      cases.push(parsed.value)
    }
    const parks: ParkRecord[] = []
    let status: HarnessStatus = cases.some((c) => c.status === 'fail') ? 'fail' : cases.some((c) => c.status === 'park') ? 'park' : 'pass'
    if ((layer === 'live-electron' || layer === 'playwright') && status !== 'fail') {
      const envObj = isPlainObject(env) ? env as Record<string, unknown> : {}
      const preflightKeys = ['display', 'waylandDisplay', 'xvfbAvailable', 'profilePath', 'engineStorePath', 'bridgeEndpoint', 'electronPath', 'electronAvailable', 'bridgeAuthReady'] as const
      const opts: Record<string, unknown> = {}
      for (const key of preflightKeys) if (envObj[key] !== undefined) opts[key] = envObj[key]
      const preflight = layer === 'live-electron' ? await preflightLiveLeg(opts, ctx) : await preflightPlaywrightSession(opts, ctx)
      if (!preflight.ok) return preflight as Outcome<never>
      if (!preflight.value.usable) {
        const park = preflight.value.park ?? { surface: layer === 'playwright' ? 'playwright-session' : 'live-electron', reason: 'display-unavailable' }
        parks.push(park)
        status = 'park'
        for (let i = 0; i < cases.length; i += 1) {
          if (cases[i]!.status === 'pass') cases[i] = { ...cases[i]!, status: 'park' }
        }
      }
    }
    const report: BatteryReport = {
      batteryId: closed.value.batteryId,
      layer,
      status,
      cases,
      parks,
      correlationId: ctx.correlationId,
      startedAt: FIXED_CLOCK_AT,
      finishedAt: FIXED_CLOCK_AT
    }
    return ok(report)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'battery run failed' })
  }
}

function isLoopbackEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

async function checkFreshDir(rawPath: unknown, field: string, ctx: CorrelationContext): Promise<Outcome<{ path: string; fresh: boolean; exists: boolean }>> {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.includes('\0') || hasLoneSurrogate(rawPath)) return fail('preflight-live-leg', 'InvalidArgument', ctx, { field })
  if (Array.from(rawPath).length > limitValue('MAX_PATH_CHARS')) return fail('preflight-live-leg', 'PathInvalid', ctx, { field })
  const resolved = path.resolve(rawPath)
  const allowedBases = [path.resolve(process.cwd()), path.resolve(os.tmpdir())]
  if (!allowedBases.some((b) => resolved === b || resolved.startsWith(b + path.sep))) return fail('preflight-live-leg', 'PathOutsideProject', ctx, { field, detail: 'path outside allowed test roots' })
  try {
    const st: Stats = await fs.stat(resolved)
    if (!st.isDirectory()) return fail('preflight-live-leg', 'InvalidArgument', ctx, { field, detail: 'expected directory' })
  } catch (err: any) {
    if (err && err.code === 'ENOENT') return ok({ path: resolved, fresh: true, exists: false })
    return fail('preflight-live-leg', 'InvalidState', ctx, { field, detail: 'profile/store path could not be inspected' })
  }
  try {
    const real = await fs.realpath(resolved)
    const realBases: string[] = []
    for (const base of allowedBases) {
      try { realBases.push(await fs.realpath(base)) } catch { realBases.push(base) }
    }
    if (!realBases.some((base) => real === base || real.startsWith(base + path.sep))) return fail('preflight-live-leg', 'PathOutsideProject', ctx, { field, detail: 'symlink escapes allowed test roots' })
    const entries = await fs.readdir(resolved)
    return ok({ path: resolved, fresh: entries.length === 0, exists: true })
  } catch {
    return fail('preflight-live-leg', 'InvalidState', ctx, { field, detail: 'profile/store path could not be read' })
  }
}

const LIVE_PREFLIGHT_KEYS = ['display', 'waylandDisplay', 'profilePath', 'engineStorePath', 'bridgeEndpoint', 'electronPath', 'electronAvailable', 'bridgeAuthReady'] as const

async function runLivePreflight(input: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<LiveLegPreflight>> {
  const operation = 'preflight-live-leg'
  const displayRaw = input.display !== undefined ? input.display : input.waylandDisplay !== undefined ? input.waylandDisplay : (typeof process.env.DISPLAY === 'string' && process.env.DISPLAY.length > 0 ? process.env.DISPLAY : process.env.WAYLAND_DISPLAY)
  if (displayRaw !== undefined && displayRaw !== null && (typeof displayRaw !== 'string' || displayRaw.length > 128 || hasLoneSurrogate(displayRaw))) {
    return fail(operation, 'InvalidArgument', ctx, { field: '/display' })
  }
  const display = typeof displayRaw === 'string' && displayRaw.length > 0 ? displayRaw : null
  let profileFresh = false
  if (input.profilePath !== undefined) {
    const p = await checkFreshDir(input.profilePath, '/profilePath', ctx)
    if (!p.ok) return p as Outcome<never>
    profileFresh = p.value.fresh
  }
  let engineStoreFresh = false
  if (input.engineStorePath !== undefined) {
    const e = await checkFreshDir(input.engineStorePath, '/engineStorePath', ctx)
    if (!e.ok) return e as Outcome<never>
    engineStoreFresh = e.value.fresh
  }
  if (input.bridgeEndpoint !== undefined && typeof input.bridgeEndpoint !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/bridgeEndpoint', detail: 'bridge endpoint must be a string' })
  const endpoint = typeof input.bridgeEndpoint === 'string' ? input.bridgeEndpoint : CONTRACTS.foundation.gnosisEndpoint
  const loopbackOnly = isLoopbackEndpoint(endpoint)
  const bridgeAuthReady = input.bridgeAuthReady === true
  let electronAvailable = input.electronAvailable !== false
  if (electronAvailable) {
    if (input.electronPath !== undefined && (typeof input.electronPath !== 'string' || input.electronPath.length === 0 || input.electronPath.includes('\0') || hasLoneSurrogate(input.electronPath))) {
      return fail(operation, 'InvalidArgument', ctx, { field: '/electronPath' })
    }
    const electronEntry = typeof input.electronPath === 'string' ? input.electronPath : path.resolve(process.cwd(), 'node_modules/provident-electron/dist/main/main.mjs')
    try { await fs.access(electronEntry) } catch { electronAvailable = false }
  }
  let park: ParkRecord | undefined
  if (display === null) park = { surface: 'live-electron', reason: 'display-unavailable' }
  else if (!profileFresh) park = { surface: 'live-electron', reason: 'profile-not-fresh' }
  else if (!engineStoreFresh) park = { surface: 'live-electron', reason: 'engine-store-not-fresh' }
  else if (!loopbackOnly) park = { surface: 'live-electron', reason: 'non-loopback-service' }
  else if (!electronAvailable) park = { surface: 'live-electron', reason: 'electron-unavailable' }
  else if (!bridgeAuthReady) park = { surface: 'live-electron', reason: 'bridge-auth-unavailable' }
  const usable = park === undefined
  return ok({
    usable,
    display,
    profileFresh,
    engineStoreFresh,
    loopbackOnly,
    bridgeAuthReady,
    ...(park ? { park } : {})
  })
}

export async function preflightLiveLeg(input: unknown, context: HarnessContext): Promise<Outcome<LiveLegPreflight>> {
  const operation = 'preflight-live-leg'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input ?? {}, LIVE_PREFLIGHT_KEYS, [], ctx)
    if (!closed.ok) return closed
    return await runLivePreflight(closed.value, ctx)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'live leg preflight failed' })
  }
}

export async function runLiveElectronLeg(input: unknown, env: unknown, context: HarnessContext): Promise<Outcome<LiveLegReport>> {
  const operation = 'live-electron-leg'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input ?? {}, ['batteryId', 'layer', ...LIVE_PREFLIGHT_KEYS], ['batteryId'], ctx)
    if (!closed.ok) return closed
    if (typeof closed.value.batteryId !== 'string' || !BATTERY_IDS.includes(closed.value.batteryId)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/batteryId', detail: 'unknown canonical battery id' })
    }
    if (closed.value.layer !== undefined && closed.value.layer !== 'live-electron') return fail(operation, 'InvalidArgument', ctx, { field: '/layer', detail: 'live leg report layer must be live-electron' })
    const preflightResult = await runLivePreflight(closed.value, ctx)
    if (!preflightResult.ok) return preflightResult as Outcome<never>
    const preflight = preflightResult.value
    const parks: ParkRecord[] = preflight.park ? [preflight.park] : []
    if (!preflight.usable) {
      return ok({
        layer: 'live-electron',
        batteryId: closed.value.batteryId,
        status: 'park',
        preflight,
        cases: [{ caseId: closed.value.batteryId, layer: 'live-electron', status: 'park', av: [], checks: [{ check: 'live.preflight', passed: false, field: 'park', expected: 'usable preflight', actual: preflight.park?.reason ?? 'park' }] }],
        parks,
        correlationId: ctx.correlationId
      })
    }
    const execute = isPlainObject(env) && typeof (env as any).execute === 'function' ? (env as any).execute : undefined
    if (!execute) {
      return ok({
        layer: 'live-electron', batteryId: closed.value.batteryId, status: 'fail', preflight, parks,
        cases: [{ caseId: closed.value.batteryId, layer: 'live-electron', status: 'fail', av: [], checks: [{ check: 'live.launchSeam', passed: false, field: 'execute', expected: 'injected live launch seam', actual: 'missing' }] }],
        correlationId: ctx.correlationId
      })
    }
    let launched: unknown
    try {
      launched = await execute({ batteryId: closed.value.batteryId, preflight, correlationId: ctx.correlationId })
    } catch {
      return ok({
        layer: 'live-electron', batteryId: closed.value.batteryId, status: 'fail', preflight, parks,
        cases: [{ caseId: closed.value.batteryId, layer: 'live-electron', status: 'fail', av: [], checks: [{ check: 'live.launch', passed: false, field: 'execute', expected: 'live leg result', actual: 'launch failed' }] }],
        correlationId: ctx.correlationId
      })
    }
    const success = isPlainObject(launched) && ((launched as any).ok === true || (launched as any).status === 'pass')
    const checks: AssertionCheck[] = [{ check: 'live.execute', passed: success, field: 'execute', expected: 'pass', actual: success ? 'pass' : 'fail' }]
    return ok({
      layer: 'live-electron', batteryId: closed.value.batteryId, status: success ? 'pass' : 'fail', preflight, parks,
      cases: [{ caseId: closed.value.batteryId, layer: 'live-electron', status: success ? 'pass' : 'fail', av: [], checks }],
      correlationId: ctx.correlationId
    })
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'live electron leg failed' })
  }
}
