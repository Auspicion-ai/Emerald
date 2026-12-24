import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CONTRACTS, LAYOUT, limitValue } from '../../src/shared/emerald/canonical.js'
import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject, validateProjectPath } from '../../src/shared/emerald/validate.js'
import {
  closedObject,
  fail,
  hasLoneSurrogate,
  sanitizeMismatchValue,
  sha256Hex,
  validateCanonicalPath,
  validateHarnessContext,
  type HarnessContext
} from './common.js'
import { assertRedaction, type AssertionCheck } from './assertions.js'
import { loadFixtureCorpus } from './fixtures.js'
import { recordParity, type ParityRecord } from './parity.js'
import type { HarnessStatus, ParkRecord } from './battery.js'

export type PlaywrightSessionId = 'PWS-01' | 'PWS-02' | 'PWS-03' | 'PWS-04' | 'PWS-05' | 'PWS-06' | 'PWS-07' | 'PWS-08' | 'PWS-09' | 'PWS-10' | 'PWS-11' | 'PWS-12' | 'PWS-13' | 'PWS-14' | 'PWS-15'
export const PLAYWRIGHT_SESSION_IDS: readonly PlaywrightSessionId[] = Array.from({ length: 15 }, (_, i) => `PWS-${String(i + 1).padStart(2, '0')}` as PlaywrightSessionId)
export interface PlaywrightPreflight {
  readonly usable: boolean
  readonly display: string | null
  readonly displayMode: 'x11' | 'wayland' | 'xvfb' | null
  readonly xvfbAvailable: boolean
  readonly profileFresh: boolean
  readonly engineStoreFresh: boolean
  readonly loopbackOnly: boolean
  readonly electronAvailable: boolean
  readonly bridgeAuthReady: boolean
  readonly park?: ParkRecord
}
export interface PlaywrightSessionReport {
  readonly layer: 'playwright'
  readonly sessionId: PlaywrightSessionId
  readonly status: HarnessStatus
  readonly preflight: PlaywrightPreflight
  readonly parity: readonly ParityRecord[]
  readonly checks: readonly AssertionCheck[]
  readonly parks: readonly ParkRecord[]
  readonly correlationId: string
  readonly displayMode: 'x11' | 'wayland' | 'xvfb' | null
  readonly electronVersion: string
  readonly playwrightVersion: string
  readonly foundationVersion: string
  readonly gnosisVersion: string
  readonly artifactPaths: readonly string[]
}
export interface CanonicalSelector { readonly nodeTemplate: string; readonly selector: string; readonly substitutions: Readonly<Record<string, string>> }

const PREFLIGHT_KEYS = ['display', 'waylandDisplay', 'xvfbAvailable', 'profilePath', 'engineStorePath', 'bridgeEndpoint', 'electronPath', 'electronAvailable', 'bridgeAuthReady'] as const
const LAYOUT_NODE_TEMPLATES: readonly string[] = LAYOUT.nodes as readonly string[]

function loopback(endpoint: string): boolean {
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

async function freshPathCheck(rawPath: unknown, field: string, ctx: CorrelationContext): Promise<Outcome<{ fresh: boolean }>> {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.includes('\0') || hasLoneSurrogate(rawPath)) return fail('preflight-playwright', 'InvalidArgument', ctx, { field })
  if (Array.from(rawPath).length > limitValue('MAX_PATH_CHARS')) return fail('preflight-playwright', 'PathInvalid', ctx, { field })
  const resolved = path.resolve(rawPath)
  const bases = [path.resolve(process.cwd()), path.resolve(os.tmpdir())]
  if (!bases.some((b) => resolved === b || resolved.startsWith(b + path.sep))) return fail('preflight-playwright', 'PathOutsideProject', ctx, { field, detail: 'path outside allowed test roots' })
  try {
    const st = await fs.stat(resolved)
    if (!st.isDirectory()) return fail('preflight-playwright', 'InvalidArgument', ctx, { field, detail: 'expected directory' })
  } catch (err: any) {
    if (err && err.code === 'ENOENT') return ok({ fresh: false })
    return fail('preflight-playwright', 'InvalidState', ctx, { field, detail: 'profile/store path could not be inspected' })
  }
  try {
    const real = await fs.realpath(resolved)
    const realBases: string[] = []
    for (const base of bases) {
      try { realBases.push(await fs.realpath(base)) } catch { realBases.push(base) }
    }
    if (!realBases.some((base) => real === base || real.startsWith(base + path.sep))) return fail('preflight-playwright', 'PathOutsideProject', ctx, { field, detail: 'symlink escapes allowed test roots' })
    const entries = await fs.readdir(resolved)
    if (entries.length > 0) return fail('preflight-playwright', 'InvalidState', ctx, { field, detail: 'profile/store root must be fresh and empty' })
    return ok({ fresh: true })
  } catch {
    return fail('preflight-playwright', 'InvalidState', ctx, { field, detail: 'profile/store path could not be read' })
  }
}

async function installedElectronAvailable(input: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<boolean>> {
  if (input.electronAvailable === false) return ok(false)
  if (input.electronPath !== undefined) {
    if (typeof input.electronPath !== 'string' || input.electronPath.length === 0 || input.electronPath.includes('\0') || hasLoneSurrogate(input.electronPath)) {
      return fail('preflight-playwright', 'InvalidArgument', ctx, { field: '/electronPath' })
    }
    try { await fs.access(input.electronPath); return ok(true) } catch { return ok(false) }
  }
  try {
    await fs.access(path.resolve(process.cwd(), 'node_modules/provident-electron/dist/main/main.mjs'))
    return ok(true)
  } catch {
    return ok(false)
  }
}

async function playwrightPreflight(input: Record<string, unknown>, ctx: CorrelationContext): Promise<Outcome<PlaywrightPreflight>> {
  const operation = 'preflight-playwright'
  if (input.xvfbAvailable !== undefined && typeof input.xvfbAvailable !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/xvfbAvailable' })
  const xvfbAvailable = input.xvfbAvailable === true
  const rawDisplay = input.display !== undefined ? input.display : (process.env.DISPLAY ?? undefined)
  if (rawDisplay !== undefined && rawDisplay !== null && (typeof rawDisplay !== 'string' || rawDisplay.length > 128 || hasLoneSurrogate(rawDisplay))) {
    return fail(operation, 'InvalidArgument', ctx, { field: '/display' })
  }
  const rawWayland = input.waylandDisplay !== undefined ? input.waylandDisplay : (process.env.WAYLAND_DISPLAY ?? undefined)
  if (rawWayland !== undefined && rawWayland !== null && (typeof rawWayland !== 'string' || rawWayland.length > 128 || hasLoneSurrogate(rawWayland))) {
    return fail(operation, 'InvalidArgument', ctx, { field: '/waylandDisplay' })
  }
  let displayMode: 'x11' | 'wayland' | 'xvfb' | null = null
  let display: string | null = null
  if (typeof rawDisplay === 'string' && rawDisplay.length > 0) {
    display = rawDisplay
    displayMode = /wayland/i.test(rawDisplay) ? 'wayland' : 'x11'
  } else if (typeof rawWayland === 'string' && rawWayland.length > 0) {
    display = rawWayland
    displayMode = 'wayland'
  } else if (xvfbAvailable) {
    display = ':99'
    displayMode = 'xvfb'
  }
  if (input.profilePath === undefined) return fail(operation, 'MissingField', ctx, { field: '/profilePath', detail: 'fresh temp profile root required' })
  const p = await freshPathCheck(input.profilePath, '/profilePath', ctx)
  if (!p.ok) return p as Outcome<never>
  if (!p.value.fresh) return fail(operation, 'InvalidState', ctx, { field: '/profilePath', detail: 'profile root must exist and be fresh/empty' })
  const profileFresh = true
  if (input.engineStorePath === undefined) return fail(operation, 'MissingField', ctx, { field: '/engineStorePath', detail: 'fresh temp engine store root required' })
  const e = await freshPathCheck(input.engineStorePath, '/engineStorePath', ctx)
  if (!e.ok) return e as Outcome<never>
  if (!e.value.fresh) return fail(operation, 'InvalidState', ctx, { field: '/engineStorePath', detail: 'engine store root must exist and be fresh/empty' })
  const engineStoreFresh = true
  if (input.bridgeEndpoint !== undefined && typeof input.bridgeEndpoint !== 'string') return fail(operation, 'InvalidArgument', ctx, { field: '/bridgeEndpoint', detail: 'bridge endpoint must be a string' })
  const endpoint = typeof input.bridgeEndpoint === 'string' ? input.bridgeEndpoint : CONTRACTS.foundation.gnosisEndpoint
  const loopbackOnly = loopback(endpoint)
  const electronAvailable = await installedElectronAvailable(input, ctx)
  if (!electronAvailable.ok) return electronAvailable as Outcome<never>
  const bridgeAuthReady = input.bridgeAuthReady === true
  let park: ParkRecord | undefined
  if (displayMode === null) park = { surface: 'playwright-session', reason: 'display-unavailable' }
  else if (!electronAvailable.value) park = { surface: 'playwright-session', reason: 'electron-unavailable' }
  else if (!loopbackOnly) park = { surface: 'playwright-session', reason: 'non-loopback-service' }
  else if (!bridgeAuthReady) park = { surface: 'playwright-session', reason: 'bridge-auth-unavailable' }
  return ok({
    usable: park === undefined,
    display,
    displayMode,
    xvfbAvailable,
    profileFresh,
    engineStoreFresh,
    loopbackOnly,
    electronAvailable: electronAvailable.value,
    bridgeAuthReady,
    ...(park ? { park } : {})
  })
}

export async function preflightPlaywrightSession(input: unknown, context: HarnessContext): Promise<Outcome<PlaywrightPreflight>> {
  const operation = 'preflight-playwright'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input ?? {}, PREFLIGHT_KEYS, [], ctx)
    if (!closed.ok) return closed
    return await playwrightPreflight(closed.value, ctx)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'playwright preflight failed' })
  }
}

export function resolveCanonicalSelector(input: unknown, context: HarnessContext): Outcome<CanonicalSelector> {
  const operation = 'playwright-session'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input, ['nodeTemplate', 'substitutions'], ['nodeTemplate'], ctx)
    if (!closed.ok) return closed
    const template = closed.value.nodeTemplate
    if (typeof template !== 'string' || !LAYOUT_NODE_TEMPLATES.includes(template)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/nodeTemplate', detail: 'selector template not in canonical layout' })
    }
    const placeholders = [...template.matchAll(/<([^>]+)>/g)].map((m) => m[1]!)
    const subsRaw = closed.value.substitutions ?? {}
    if (!isPlainObject(subsRaw)) return fail(operation, 'InvalidArgument', ctx, { field: '/substitutions' })
    const used = new Set<string>()
    for (const key of Object.keys(subsRaw)) {
      if (!placeholders.includes(key)) return fail(operation, 'UnknownField', ctx, { field: `/substitutions/${key}`, detail: 'substitution not used by template' })
    }
    const substitutions: Record<string, string> = {}
    for (const name of placeholders) {
      const raw = (subsRaw as Record<string, unknown>)[name]
      if (raw === undefined) return fail(operation, 'MissingField', ctx, { field: `/substitutions/${name}`, detail: 'required placeholder substitution missing' })
      if (typeof raw !== 'string' || raw.length === 0 || raw.length > limitValue('MAX_PATH_CHARS') || hasLoneSurrogate(raw)) {
        return fail(operation, 'InvalidArgument', ctx, { field: `/substitutions/${name}`, detail: 'substitution must be a bounded string' })
      }
      if (name === 'reviewId') {
        if (!/^rev-[a-f0-9]{16,64}$/.test(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/substitutions/reviewId', detail: 'invalid reviewId substitution' })
      } else if (name === 'line') {
        if (!/^[1-9][0-9]{0,8}$/.test(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/substitutions/line', detail: 'line must be a positive integer' })
      } else if (name === 'span') {
        if (!/^[0-9]{1,6}$/.test(raw)) return fail(operation, 'InvalidArgument', ctx, { field: '/substitutions/span', detail: 'span must be a non-negative integer' })
      } else if (name === 'path') {
        const p = validateProjectPath(raw, ctx)
        if (!p.ok) return fail(operation, 'InvalidArgument', ctx, { field: '/substitutions/path', detail: 'invalid project path substitution' })
      } else if (/[\u0000-\u001f\u007f]/.test(raw)) {
        return fail(operation, 'InvalidArgument', ctx, { field: `/substitutions/${name}`, detail: 'control character in substitution' })
      }
      used.add(name)
      substitutions[name] = raw
    }
    let selector = template
    for (const name of placeholders) selector = selector.split(`<${name}>`).join(substitutions[name]!)
    return ok({ nodeTemplate: template, selector, substitutions })
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'selector resolution failed' })
  }
}

function sanitizeArtifact(text: string, markers: readonly string[]): string {
  let out = text
  for (const m of markers) out = out.split(m).join('<redacted>')
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, '<redacted>')
  out = out.replace(/(?:file:\/\/|\/|~\/|[A-Za-z]:[\\/]|\\\\)[^\n\r"'}\]\),;]*/g, '<redacted-path>')
  out = out.replace(/(?:token|secret|password|cookie|capability|authorization)\s*[:=]\s*\S+/gi, '<redacted>')
  return out
}

function parseChecks(raw: unknown, ctx: CorrelationContext): Outcome<AssertionCheck[]> {
  if (raw === undefined) return ok([])
  if (!Array.isArray(raw) || raw.length > 128) return fail('playwright-session', 'InvalidArgument', ctx, { field: 'checks' })
  const out: AssertionCheck[] = []
  for (const c of raw) {
    if (!isPlainObject(c) || typeof c.check !== 'string' || typeof c.passed !== 'boolean') return fail('playwright-session', 'InvalidArgument', ctx, { field: 'checks' })
    out.push({
      check: c.check,
      passed: c.passed,
      expected: typeof c.expected === 'string' ? sanitizeMismatchValue(c.expected, 80) : '',
      actual: typeof c.actual === 'string' ? sanitizeMismatchValue(c.actual, 80) : ''
    })
  }
  return ok(out)
}

export async function runPlaywrightSession(input: unknown, env: unknown, context: HarnessContext): Promise<Outcome<PlaywrightSessionReport>> {
  const operation = 'playwright-session'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input, ['sessionId', ...PREFLIGHT_KEYS, 'artifactRoot'], ['sessionId'], ctx)
    if (!closed.ok) return closed
    const sessionId = closed.value.sessionId
    if (typeof sessionId !== 'string' || !(PLAYWRIGHT_SESSION_IDS as readonly string[]).includes(sessionId)) {
      return fail(operation, 'SchemaMismatch', ctx, { field: '/sessionId', detail: 'unknown Playwright session id' })
    }
    const preflightInput: Record<string, unknown> = {}
    for (const key of PREFLIGHT_KEYS) if ((closed.value as any)[key] !== undefined) preflightInput[key] = (closed.value as any)[key]
    const preflightResult = await playwrightPreflight(preflightInput, ctx)
    if (!preflightResult.ok) return preflightResult as Outcome<never>
    const preflight = preflightResult.value
    const envObj: any = isPlainObject(env) ? env : {}
    const version = (key: string) => typeof envObj[key] === 'string' && envObj[key].length > 0 && envObj[key].length <= 64 && !hasLoneSurrogate(envObj[key]) ? envObj[key] : 'unknown'
    const baseReport = {
      layer: 'playwright' as const,
      sessionId: sessionId as PlaywrightSessionId,
      preflight,
      correlationId: ctx.correlationId,
      displayMode: preflight.displayMode,
      electronVersion: version('electronVersion'),
      playwrightVersion: version('playwrightVersion'),
      foundationVersion: version('foundationVersion'),
      gnosisVersion: version('gnosisVersion')
    }
    if (!preflight.usable) {
      const park = preflight.park ?? { surface: 'playwright-session', reason: 'display-unavailable' }
      return ok({
        ...baseReport,
        status: 'park',
        parity: [],
        checks: [{ check: 'playwright.preflight', passed: false, field: 'park', expected: 'usable preflight', actual: park.reason }],
        parks: [park],
        artifactPaths: []
      })
    }
    const launch = typeof envObj.runSession === 'function' ? envObj.runSession : typeof envObj.launch === 'function' ? envObj.launch : undefined
    if (!launch) {
      return ok({
        ...baseReport,
        status: 'fail',
        parity: [],
        checks: [{ check: 'playwright.launchSeam', passed: false, field: 'runSession', expected: 'injected launch seam', actual: 'missing' }],
        parks: [],
        artifactPaths: []
      })
    }
    let launched: any
    try {
      launched = await launch({ sessionId, preflight, correlationId: ctx.correlationId, tempRoot: closed.value.artifactRoot })
    } catch {
      return ok({
        ...baseReport, status: 'fail', parity: [],
        checks: [{ check: 'playwright.launch', passed: false, field: 'runSession', expected: 'session result', actual: 'launch failed' }],
        parks: [], artifactPaths: []
      })
    }
    if (isPlainObject(launched) && launched.status === 'park') {
      const park: ParkRecord = { surface: 'playwright-session', reason: typeof launched.reason === 'string' && launched.reason.length <= 64 ? launched.reason : 'display-unavailable' }
      return ok({ ...baseReport, status: 'park', parity: [], checks: [{ check: 'playwright.session', passed: false, field: 'park', expected: 'session pass', actual: park.reason }], parks: [park], artifactPaths: [] })
    }
    const checksResult = parseChecks(launched?.checks, ctx)
    if (!checksResult.ok) return checksResult as Outcome<never>
    const checks: AssertionCheck[] = [...checksResult.value]
    if (checks.length === 0) checks.push({ check: 'playwright.pws.checks', passed: false, field: 'checks', expected: 'PWS-specific session checks', actual: 'missing' })
    if (sessionId === 'PWS-07' && !checks.some((c) => /windowAdmin|review-action/i.test(c.check))) {
      checks.push({ check: 'playwright.pws07.reviewAction', passed: false, field: 'checks', expected: 'PWS-07 review action/authority check', actual: 'missing' })
    }
    if (sessionId === 'PWS-08' && !checks.some((c) => /filter|target|time|chip/i.test(c.check))) {
      checks.push({ check: 'playwright.pws08.filters', passed: false, field: 'checks', expected: 'PWS-08 review filter/chip check', actual: 'missing' })
    }
    const launchOk = isPlainObject(launched) && (launched.ok === true || launched.status === 'pass') && !(Array.isArray(launched.consoleErrors) && launched.consoleErrors.length > 0)
    checks.push({ check: 'playwright.session', passed: launchOk, field: 'status', expected: 'pass', actual: launchOk ? 'pass' : 'fail' })
    if (Array.isArray(launched?.consoleErrors) && launched.consoleErrors.length > 0) {
      checks.push({ check: 'playwright.consoleClean', passed: false, field: 'consoleErrors', expected: 'no console errors', actual: 'console error present' })
    }
    if (launched?.dispatchUsed === true || launched?.usedProvidentDispatch === true) {
      checks.push({ check: 'playwright.realClick', passed: false, field: 'dispatch', expected: 'real DOM event path', actual: 'provident.dispatch substitute detected' })
    }
    const parity: ParityRecord[] = []
    if (Array.isArray(launched?.parityInputs)) {
      for (let i = 0; i < launched.parityInputs.length; i += 1) {
        const p = recordParity(launched.parityInputs[i], ctx)
        if (!p.ok) return p as Outcome<never>
        parity.push(p.value)
        checks.push({ check: `playwright.parity.${i}`, passed: p.value.equal, field: `parity/${i}`, expected: 'ui/mcp parity equal', actual: p.value.equal ? 'equal' : 'differs' })
      }
    }
    let markers: string[] = []
    if (envObj.markers !== undefined) {
      if (!Array.isArray(envObj.markers) || envObj.markers.length === 0 || envObj.markers.length > 100) return fail(operation, 'InvalidArgument', ctx, { field: 'markers', detail: 'validated fake marker array required' })
      for (let i = 0; i < envObj.markers.length; i += 1) {
        const m = envObj.markers[i]
        if (typeof m !== 'string' || m.length === 0 || m.length > 256 || hasLoneSurrogate(m)) return fail(operation, 'InvalidArgument', ctx, { field: `markers/${i}`, detail: 'invalid marker' })
        markers.push(m)
      }
    } else {
      const fixtureMarkers = await loadFixtureCorpus<{ marker: string }>('redaction-markers', path.resolve(process.cwd(), 'tests/fixtures/emerald'), ctx)
      if (!fixtureMarkers.ok) return fixtureMarkers as Outcome<never>
      markers = fixtureMarkers.value.entries.map((x) => x.marker)
    }
    const artifacts: Array<{ name: string; content: string }> = []
    if (Array.isArray(launched?.artifacts)) {
      for (let i = 0; i < launched.artifacts.length; i += 1) {
        const a = launched.artifacts[i]
        if (typeof a === 'string') artifacts.push({ name: `artifact-${i}.txt`, content: a })
        else if (isPlainObject(a) && typeof a.content === 'string') artifacts.push({ name: typeof a.name === 'string' ? a.name : `artifact-${i}.txt`, content: a.content })
      }
    }
    const artifactPaths: string[] = []
    const anyFail = checks.some((c) => !c.passed)
    if (artifacts.length > 0 && anyFail) {
      let artifactRoot: string | undefined
      if (typeof closed.value.artifactRoot === 'string') {
        const root = path.resolve(closed.value.artifactRoot)
        const tmpBase = await fs.realpath(os.tmpdir()).catch(() => path.resolve(os.tmpdir()))
        const projectBase = await fs.realpath(process.cwd()).catch(() => path.resolve(process.cwd()))
        if (!(root === tmpBase || root.startsWith(tmpBase + path.sep))) return fail(operation, 'PathOutsideProject', ctx, { field: '/artifactRoot', detail: 'artifact root must be under test temp root' })
        if (root === projectBase || root.startsWith(projectBase + path.sep)) return fail(operation, 'PathOutsideProject', ctx, { field: '/artifactRoot', detail: 'artifact root must not be inside project tree' })
        try {
          const lst = await fs.lstat(root)
          if (lst.isSymbolicLink()) return fail(operation, 'PathOutsideProject', ctx, { field: '/artifactRoot', detail: 'artifact root symlink refused' })
          const real = await fs.realpath(root)
          if (!(real === tmpBase || real.startsWith(tmpBase + path.sep)) || real === projectBase || real.startsWith(projectBase + path.sep)) {
            return fail(operation, 'PathOutsideProject', ctx, { field: '/artifactRoot', detail: 'artifact root escapes test temp root' })
          }
        } catch (err: any) {
          if (err && err.code !== 'ENOENT') return fail(operation, 'InvalidState', ctx, { field: '/artifactRoot', detail: 'artifact root cannot be inspected' })
        }
        artifactRoot = root
      }
      for (let i = 0; i < artifacts.length; i += 1) {
        const raw = artifacts[i]!
        const clean = sanitizeArtifact(raw.content, markers)
        const leakCheck = assertRedaction(clean, markers, ctx)
        const redactionOk = leakCheck.ok && leakCheck.value.passed
        checks.push({ check: `playwright.artifactRedacted.${i}`, passed: redactionOk, field: `artifacts/${i}`, expected: 'marker#artifact absent after sanitization', actual: redactionOk ? 'absent' : 'marker present' })
        if (redactionOk && artifactRoot) {
          try {
            await fs.mkdir(artifactRoot, { recursive: true })
            const name = `artifact-${sha256Hex(raw.name + ':' + clean).slice(0, 16)}.redacted`
            await fs.writeFile(path.join(artifactRoot, name), clean, 'utf8')
            artifactPaths.push(name)
          } catch {
            checks.push({ check: `playwright.artifactWrite.${i}`, passed: false, field: `artifacts/${i}`, expected: 'sanitized artifact write', actual: 'write failed' })
          }
        }
      }
    }
    const status: HarnessStatus = checks.every((c) => c.passed) ? 'pass' : 'fail'
    return ok({
      ...baseReport,
      status,
      parity,
      checks,
      parks: [],
      artifactPaths
    })
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'playwright session failed' })
  }
}

void validateCanonicalPath
