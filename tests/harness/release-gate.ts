import { ok, type CorrelationContext, type Outcome } from '../../src/shared/emerald/result.js'
import { isPlainObject } from '../../src/shared/emerald/validate.js'
import {
  closedObject,
  fail,
  hasLoneSurrogate,
  validateHarnessContext,
  type HarnessContext
} from './common.js'

import type { HarnessLayer, HarnessStatus, ParkRecord } from './battery.js'
export type { HarnessLayer, HarnessStatus, ParkRecord }
export interface LayerEvidence {
  readonly layer: HarnessLayer
  readonly status: HarnessStatus
  readonly reportSha256: string
  readonly parks?: readonly ParkRecord[]
}
export interface ReleaseGateInput {
  readonly layers: readonly LayerEvidence[]
  readonly oracle: { readonly status: HarnessStatus; readonly exportEqual: boolean; readonly graphEqual: boolean; readonly sha256: string }
  readonly docs: { readonly generateClean: boolean; readonly lintErrors: number; readonly pendingDecisionMarkers: number; readonly sha256: string }
}
export interface ReleaseGateReport {
  readonly layers: Record<HarnessLayer, HarnessStatus>
  readonly appGreen: boolean
  readonly releaseReady: boolean
  readonly missing: readonly HarnessLayer[]
  readonly parks: readonly { readonly layer: HarnessLayer; readonly surface: string; readonly reason: string }[]
  readonly failures: readonly string[]
  readonly correlationId: string
}

export const REQUIRED_LAYERS: readonly HarnessLayer[] = [
  'unit', 'integration', 'envelope', 'oracle', 'docs', 'live-electron', 'playwright'
]
const LAYERS = new Set<string>(REQUIRED_LAYERS)
const STATUSES = new Set<string>(['pass', 'fail', 'park', 'missing'])

function validateParks(operation: string, value: unknown, ctx: CorrelationContext, field: string): Outcome<ParkRecord[]> {
  if (!Array.isArray(value) || value.length > 32) return fail(operation, 'OversizeInput', ctx, { field, detail: 'parks must be a bounded array' })
  const out: ParkRecord[] = []
  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i]
    const closed = closedObject(operation, raw, ['surface', 'reason'], ['surface', 'reason'], ctx, `${field}/${i}`)
    if (!closed.ok) return closed as Outcome<never>
    const p = closed.value
    if (typeof p.surface !== 'string' || p.surface.length === 0 || p.surface.length > 128 || hasLoneSurrogate(p.surface) ||
        typeof p.reason !== 'string' || p.reason.length === 0 || p.reason.length > 128 || hasLoneSurrogate(p.reason)) {
      return fail(operation, 'InvalidArgument', ctx, { field: `${field}/${i}`, detail: 'invalid park record' })
    }
    out.push({ surface: p.surface, reason: p.reason })
  }
  return ok(out)
}

export function collectReleaseGate(input: unknown, context: HarnessContext): Outcome<ReleaseGateReport> {
  const operation = 'release-gate'
  const ctxCheck = validateHarnessContext(operation, context)
  if (!ctxCheck.ok) return ctxCheck
  const ctx = ctxCheck.value
  try {
    const closed = closedObject(operation, input, ['layers', 'oracle', 'docs'], ['layers', 'oracle', 'docs'], ctx)
    if (!closed.ok) return closed
    if (!Array.isArray(closed.value.layers) || closed.value.layers.length === 0) {
      return fail(operation, 'MissingField', ctx, { field: '/layers', detail: 'at least one layer evidence item required' })
    }
    if (closed.value.layers.length > 32) return fail(operation, 'OversizeInput', ctx, { field: '/layers', detail: 'too many layer evidence items' })
    const layerStatus = new Map<HarnessLayer, HarnessStatus>()
    const parks: Array<{ layer: HarnessLayer; surface: string; reason: string }> = []
    const failures: string[] = []
    for (let i = 0; i < closed.value.layers.length; i += 1) {
      const raw = closed.value.layers[i]
      const lc = closedObject(operation, raw, ['layer', 'status', 'reportSha256', 'parks'], ['layer', 'status', 'reportSha256'], ctx, `/layers/${i}`)
      if (!lc.ok) return lc as Outcome<never>
      const ev = lc.value
      if (typeof ev.layer !== 'string' || !LAYERS.has(ev.layer)) return fail(operation, 'InvalidArgument', ctx, { field: `/layers/${i}/layer`, detail: 'unknown or aliased harness layer' })
      if (typeof ev.status !== 'string' || !STATUSES.has(ev.status)) return fail(operation, 'InvalidArgument', ctx, { field: `/layers/${i}/status`, detail: 'unknown harness status' })
      if (typeof ev.reportSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(ev.reportSha256)) return fail(operation, 'InvalidArgument', ctx, { field: `/layers/${i}/reportSha256`, detail: 'reportSha256 must be 64 lowercase hex characters' })
      const layer = ev.layer as HarnessLayer
      if (layerStatus.has(layer)) return fail(operation, 'InvalidArgument', ctx, { field: `/layers/${i}/layer`, detail: 'duplicate layer evidence' })
      const status = ev.status as HarnessStatus
      layerStatus.set(layer, status)
      let layerParks: ParkRecord[] = []
      if (ev.parks !== undefined) {
        const parsedParks = validateParks(operation, ev.parks, ctx, `/layers/${i}/parks`)
        if (!parsedParks.ok) return parsedParks as Outcome<never>
        layerParks = parsedParks.value
        for (const p of layerParks) parks.push({ layer, surface: p.surface, reason: p.reason })
      }
      if (status === 'pass' && layerParks.length > 0) return fail(operation, 'InvalidArgument', ctx, { field: `/layers/${i}/parks`, detail: 'pass evidence must not carry parks' })
      if (status === 'park' && layerParks.length === 0) return fail(operation, 'MissingField', ctx, { field: `/layers/${i}/parks`, detail: 'park status requires a park record' })
      if (status !== 'pass') failures.push(`layer:${layer}=${status}`)
    }
    const oracleClosed = closedObject(operation, closed.value.oracle, ['status', 'exportEqual', 'graphEqual', 'sha256'], ['status', 'exportEqual', 'graphEqual', 'sha256'], ctx, '/oracle')
    if (!oracleClosed.ok) return oracleClosed
    const o = oracleClosed.value
    if (typeof o.status !== 'string' || !STATUSES.has(o.status)) return fail(operation, 'InvalidArgument', ctx, { field: '/oracle/status', detail: 'unknown oracle status' })
    if (typeof o.exportEqual !== 'boolean' || typeof o.graphEqual !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/oracle', detail: 'oracle equality flags must be boolean' })
    if (typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o.sha256)) return fail(operation, 'InvalidArgument', ctx, { field: '/oracle/sha256', detail: 'sha256 must be 64 lowercase hex characters' })
    if (o.status !== 'pass') failures.push(`oracle.status=${o.status}`)
    if (o.exportEqual !== true) failures.push('oracle.exportEqual=false')
    if (o.graphEqual !== true) failures.push('oracle.graphEqual=false')
    const docsClosed = closedObject(operation, closed.value.docs, ['generateClean', 'lintErrors', 'pendingDecisionMarkers', 'sha256'], ['generateClean', 'lintErrors', 'pendingDecisionMarkers', 'sha256'], ctx, '/docs')
    if (!docsClosed.ok) return docsClosed
    const d = docsClosed.value
    if (typeof d.generateClean !== 'boolean') return fail(operation, 'InvalidArgument', ctx, { field: '/docs/generateClean', detail: 'expected boolean' })
    if (typeof d.lintErrors !== 'number' || !Number.isInteger(d.lintErrors) || d.lintErrors < 0) return fail(operation, 'InvalidArgument', ctx, { field: '/docs/lintErrors', detail: 'expected non-negative integer' })
    if (typeof d.pendingDecisionMarkers !== 'number' || !Number.isInteger(d.pendingDecisionMarkers) || d.pendingDecisionMarkers < 0) return fail(operation, 'InvalidArgument', ctx, { field: '/docs/pendingDecisionMarkers', detail: 'expected non-negative integer' })
    if (typeof d.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(d.sha256)) return fail(operation, 'InvalidArgument', ctx, { field: '/docs/sha256', detail: 'sha256 must be 64 lowercase hex characters' })
    if (d.generateClean !== true) failures.push('docs.generateClean=false')
    if (d.lintErrors !== 0) failures.push(`docs.lintErrors=${d.lintErrors}`)
    if (d.pendingDecisionMarkers !== 0) failures.push(`docs.pendingDecisionMarkers=${d.pendingDecisionMarkers}`)
    const layers = {} as Record<HarnessLayer, HarnessStatus>
    const missing: HarnessLayer[] = []
    for (const layer of REQUIRED_LAYERS) {
      const status = layerStatus.get(layer) ?? 'missing'
      layers[layer] = status
      if (!layerStatus.has(layer)) {
        missing.push(layer)
        failures.push(`layer:${layer}=missing`)
      }
    }
    const allLayersPass = REQUIRED_LAYERS.every((l) => layers[l] === 'pass')
    const clean = allLayersPass && o.status === 'pass' && o.exportEqual === true && o.graphEqual === true &&
      d.generateClean === true && d.lintErrors === 0 && d.pendingDecisionMarkers === 0
    const appGreen = clean && layers['live-electron'] === 'pass' && layers.playwright === 'pass'
    const report: ReleaseGateReport = {
      layers,
      appGreen,
      releaseReady: clean,
      missing,
      parks,
      failures,
      correlationId: ctx.correlationId
    }
    return ok(report)
  } catch {
    return fail(operation, 'InternalError', ctx, { detail: 'release gate collection failed' })
  }
}

void isPlainObject
