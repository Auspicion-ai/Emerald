import { createHash } from 'node:crypto'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { isPlainObject } from '../../shared/emerald/validate.js'

export interface DebugSettings {
  readonly lineMetrics: boolean
  readonly preciseCoverage: boolean
  readonly profiler: 'sampling' | 'none'
  readonly samplingIntervalUs: number
  readonly reporterHook: boolean
  readonly framework: string
}

export interface RunnerProfile {
  readonly profileId: string
  readonly framework: string
  readonly command: string
  readonly args: string[]
  readonly env: Record<string, string>
  readonly timeoutMs: number
  readonly runnerVersion: string
  readonly debugSettings: DebugSettings
}

export interface RunnerProfileCatalog {
  readonly available?: boolean
  readonly unavailable?: boolean
  isAvailable?(): boolean | Promise<boolean>
  resolve?(profileId: string): RunnerProfile | Outcome<RunnerProfile> | undefined | null | Promise<RunnerProfile | Outcome<RunnerProfile> | undefined | null>
  get?(profileId: string): RunnerProfile | Outcome<RunnerProfile> | undefined | null | Promise<RunnerProfile | Outcome<RunnerProfile> | undefined | null>
  readonly profiles?: Readonly<Record<string, RunnerProfile>> | readonly RunnerProfile[] | Map<string, RunnerProfile>
  readonly frameworks?: readonly string[]
}

export const DEFAULT_FRAMEWORK_ADAPTERS: readonly string[] = ['typescript', 'javascript', 'node-test', 'node', 'tsx', 'vitest', 'jest', 'mocha']

export function isSufficientDebugSettings(s: unknown): s is DebugSettings {
  if (!isPlainObject(s)) return false
  const keys = new Set(['lineMetrics', 'preciseCoverage', 'profiler', 'samplingIntervalUs', 'reporterHook', 'framework'])
  if (Object.keys(s).some((k) => !keys.has(k))) return false
  return s.lineMetrics === true &&
    s.preciseCoverage === true &&
    s.profiler === 'sampling' &&
    s.reporterHook === true &&
    typeof s.samplingIntervalUs === 'number' && Number.isSafeInteger(s.samplingIntervalUs) && s.samplingIntervalUs > 0 &&
    typeof s.framework === 'string' && s.framework.length > 0 && s.framework.length <= 64
}

export function computeDebugSettingsKey(s: DebugSettings): string {
  return createHash('sha256').update(canonicalJsonString(s), 'utf8').digest('hex')
}

export function validateDebugSettings(value: unknown, ctx: CorrelationContext): Outcome<DebugSettings> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/debugSettings', detail: 'expected debugSettings object' })
  const allowed = new Set(['lineMetrics', 'preciseCoverage', 'profiler', 'samplingIntervalUs', 'reporterHook', 'framework'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return refuse('UnknownField', ctx, { field: `/debugSettings/${key}`, detail: 'unrecognized debug setting' })
  }
  for (const key of ['lineMetrics', 'preciseCoverage', 'reporterHook'] as const) {
    if (typeof value[key] !== 'boolean') return refuse('InvalidArgument', ctx, { field: `/debugSettings/${key}`, detail: 'expected boolean' })
  }
  if (value.profiler !== 'sampling' && value.profiler !== 'none') {
    return refuse('ValueOutOfRange', ctx, { field: '/debugSettings/profiler', detail: 'profiler must be sampling or none' })
  }
  if (typeof value.samplingIntervalUs !== 'number') {
    return refuse('InvalidArgument', ctx, { field: '/debugSettings/samplingIntervalUs', detail: 'expected integer microseconds' })
  }
  if (!Number.isSafeInteger(value.samplingIntervalUs) || value.samplingIntervalUs <= 0) {
    return refuse('ValueOutOfRange', ctx, { field: '/debugSettings/samplingIntervalUs', detail: 'samplingIntervalUs must be a positive safe integer' })
  }
  if (typeof value.framework !== 'string' || value.framework.length === 0 || value.framework.length > 64) {
    return refuse('InvalidArgument', ctx, { field: '/debugSettings/framework', detail: 'expected framework string' })
  }
  return ok({
    lineMetrics: value.lineMetrics as boolean,
    preciseCoverage: value.preciseCoverage as boolean,
    profiler: value.profiler as 'sampling' | 'none',
    samplingIntervalUs: value.samplingIntervalUs,
    reporterHook: value.reporterHook as boolean,
    framework: value.framework
  })
}

export function validateRunnerProfile(
  value: unknown,
  ctx: CorrelationContext,
  frameworks: readonly string[] = DEFAULT_FRAMEWORK_ADAPTERS
): Outcome<RunnerProfile> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { subject: 'profile', field: '/profile', detail: 'malformed runner profile' })
  const allowed = new Set(['profileId', 'framework', 'command', 'args', 'env', 'timeoutMs', 'runnerVersion', 'debugSettings'])
  for (const key of Object.keys(value)) {
    if (key === 'mode' && value[key] === 'transform') {
      return refuse('UnsupportedEdit', ctx, { subject: typeof value.profileId === 'string' ? value.profileId : 'profile', field: '/profile/mode', detail: 'source transform mode is unsupported' })
    }
    if (!allowed.has(key)) {
      return refuse('UnknownField', ctx, { subject: typeof value.profileId === 'string' ? value.profileId : 'profile', field: `/profile/${key}`, detail: 'unrecognized profile field' })
    }
  }
  for (const key of ['profileId', 'framework', 'command', 'args', 'env', 'timeoutMs', 'runnerVersion', 'debugSettings']) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
      return refuse('MissingField', ctx, { subject: 'profile', field: `/profile/${key}`, detail: 'required profile field missing' })
    }
  }
  const profileId = value.profileId
  if (typeof profileId !== 'string' || profileId.length === 0 || profileId.length > 128) {
    return refuse('InvalidArgument', ctx, { subject: 'profile', field: '/profile/profileId' })
  }
  const framework = value.framework
  if (typeof framework !== 'string' || framework.length === 0 || framework.length > 64) {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/framework' })
  }
  if (!frameworks.includes(framework)) {
    return refuse('OperationUnsupported', ctx, { subject: profileId, field: '/profile/framework', detail: 'framework adapter not registered' })
  }
  if (typeof value.command !== 'string' || value.command.length === 0 || value.command.length > 512) {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/command' })
  }
  if (!Array.isArray(value.args) || value.args.length > 256 || value.args.some((a) => typeof a !== 'string' || a.length > 4096)) {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/args' })
  }
  if (!isPlainObject(value.env)) return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/env' })
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(value.env)) {
    if (typeof k !== 'string' || k.length === 0 || k.length > 128 || typeof v !== 'string' || v.length > 4096) {
      return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/env' })
    }
    if (/token|secret|password|cookie|authorization|capability/i.test(k) || /^(NODE_OPTIONS|NODE_PATH|LD_PRELOAD|DYLD_|HOME$|TMPDIR$)/i.test(k)) {
      return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/env', detail: 'credential environment variable not allowed' })
    }
    env[k] = v
  }
  if (typeof value.timeoutMs !== 'number') {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/timeoutMs' })
  }
  if (!Number.isSafeInteger(value.timeoutMs) || value.timeoutMs <= 0 || value.timeoutMs > 2147483647) {
    return refuse('ValueOutOfRange', ctx, { subject: profileId, field: '/profile/timeoutMs', detail: 'timeoutMs must be a positive safe integer within timer bounds' })
  }
  if (typeof value.runnerVersion !== 'string' || value.runnerVersion.length === 0 || value.runnerVersion.length > 64) {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/runnerVersion' })
  }
  const settings = validateDebugSettings(value.debugSettings, ctx)
  if (!settings.ok) return settings
  if (settings.value.framework !== framework) {
    return refuse('InvalidArgument', ctx, { subject: profileId, field: '/profile/debugSettings/framework', detail: 'debug framework must match profile framework' })
  }
  return ok({
    profileId,
    framework,
    command: value.command,
    args: [...(value.args as string[])],
    env,
    timeoutMs: value.timeoutMs,
    runnerVersion: value.runnerVersion,
    debugSettings: settings.value
  })
}

export async function resolveRunnerProfile(
  catalog: RunnerProfileCatalog,
  profileId: string,
  ctx: CorrelationContext,
  frameworks: readonly string[] = DEFAULT_FRAMEWORK_ADAPTERS
): Promise<Outcome<RunnerProfile>> {
  try {
    if (catalog.unavailable === true || catalog.available === false) {
      return refuse('ProviderUnavailable', ctx, { subject: 'profile', field: '/profileId', detail: 'runner profile catalog unavailable' })
    }
    if (typeof catalog.isAvailable === 'function' && !(await Promise.resolve(catalog.isAvailable()))) {
      return refuse('ProviderUnavailable', ctx, { subject: 'profile', field: '/profileId', detail: 'runner profile catalog unavailable' })
    }
    let raw: unknown
    const catalogAny = catalog as unknown
    if (typeof catalog.resolve === 'function') raw = await Promise.resolve(catalog.resolve(profileId))
    else if (typeof catalog.get === 'function') raw = await Promise.resolve(catalog.get(profileId))
    else if (catalogAny instanceof Map) raw = catalogAny.get(profileId)
    else if (Array.isArray(catalogAny)) raw = catalogAny.find((p) => (p as RunnerProfile | undefined)?.profileId === profileId)
    else if (catalog.profiles instanceof Map) raw = catalog.profiles.get(profileId)
    else if (Array.isArray(catalog.profiles)) raw = catalog.profiles.find((p) => p.profileId === profileId)
    else if (isPlainObject(catalog.profiles)) raw = (catalog.profiles as Record<string, RunnerProfile>)[profileId]
    if (isPlainObject(raw) && typeof (raw as { ok?: unknown }).ok === 'boolean') {
      const out = raw as unknown as Outcome<RunnerProfile>
      if (!out.ok) return out
      raw = out.value
    }
    if (raw === undefined || raw === null) {
      return refuse('ProviderUnavailable', ctx, { subject: 'profile', field: '/profileId', detail: 'runner profile not found' })
    }
    const allFrameworks = [...new Set([...frameworks, ...(catalog.frameworks ?? [])])]
    const validated = validateRunnerProfile(raw, ctx, allFrameworks)
    if (!validated.ok) return validated
    if (!isSufficientDebugSettings(validated.value.debugSettings)) {
      return refuse('OperationUnsupported', ctx, { subject: profileId, field: '/profile/debugSettings', detail: 'debug settings insufficient for line metrics' })
    }
    return validated
  } catch {
    return refuse('ProviderUnavailable', ctx, { subject: 'profile', field: '/profileId', detail: 'runner profile catalog error' })
  }
}

void limitValue
