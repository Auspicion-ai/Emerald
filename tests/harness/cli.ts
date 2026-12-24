import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  FIXED_CORRELATION_ID,
  collectReleaseGate,
  compareCanonicalGraph,
  compareExportBytes,
  makeFixtureProject,
  preflightLiveLeg,
  preflightPlaywrightSession,
  resolveCanonicalSelector,
  runBattery,
  runLiveElectronLeg,
  runPlaywrightSession,
  type HarnessContext
} from './index.js'

const ctx: HarnessContext = { correlationId: FIXED_CORRELATION_ID, requestId: 'req-harness-0001' }

function argValue(name: string): string | undefined {
  const idx = process.argv.indexOf(name)
  return idx >= 0 ? process.argv[idx + 1] : undefined
}

async function writeEvidence(value: unknown): Promise<void> {
  const out = argValue('--out')
  const text = JSON.stringify(value, null, 2) + '\n'
  if (!out) {
    process.stdout.write(text)
    return
  }
  const resolved = path.resolve(out)
  const tmpBase = await fs.realpath(os.tmpdir()).catch(() => path.resolve(os.tmpdir()))
  const projectBase = await fs.realpath(process.cwd()).catch(() => path.resolve(process.cwd()))
  if (!(resolved.startsWith(tmpBase + path.sep)) || resolved === projectBase || resolved.startsWith(projectBase + path.sep)) {
    process.stderr.write('output path must be under test-owned temp root\n')
    process.exitCode = 1
    return
  }
  await fs.mkdir(path.dirname(resolved), { recursive: true })
  const parentReal = await fs.realpath(path.dirname(resolved)).catch(() => undefined)
  if (!parentReal || !(parentReal === tmpBase || parentReal.startsWith(tmpBase + path.sep)) || parentReal === projectBase || parentReal.startsWith(projectBase + path.sep)) {
    process.stderr.write('output parent escapes test-owned temp root\n')
    process.exitCode = 1
    return
  }
  await fs.writeFile(path.join(parentReal, path.basename(resolved)), text, 'utf8')
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'oracle'
  if (command === 'oracle') {
    const project = await makeFixtureProject({ fixture: 'minimal-ts' }, ctx)
    if (!project.ok) return writeEvidence({ layer: 'oracle', status: 'fail', refusal: project.refusal })
    const graphs = project.value.files.map((f) => compareCanonicalGraph(f.graph, f.graph, ctx))
    const exports = project.value.files.map((f) => compareExportBytes(f.exportSample, f.exportSample, ctx))
    const okAll = graphs.every((g) => g.ok && g.value.equal) && exports.every((e) => e.ok && e.value.equal)
    return writeEvidence({
      layer: 'oracle',
      status: okAll ? 'pass' : 'fail',
      correlationId: ctx.correlationId,
      graphs: graphs.map((g) => g.ok ? g.value : { refusal: g.refusal }),
      exports: exports.map((e) => e.ok ? e.value : { refusal: e.refusal })
    })
  }
  if (command === 'battery') {
    const batteryId = argValue('--battery') ?? 'ATK-E2E-01'
    const layer = argValue('--layer') ?? 'unit'
    const report = await runBattery({ batteryId, layer }, undefined, ctx)
    return writeEvidence(report.ok ? report.value : { layer, status: 'fail', refusal: report.refusal })
  }
  if (command === 'live-electron') {
    const profileLive = argValue('--profile') ?? await fs.mkdtemp(path.join(os.tmpdir(), 'emerald-live-profile-'))
    const engineLive = argValue('--engine-store') ?? await fs.mkdtemp(path.join(os.tmpdir(), 'emerald-live-engine-'))
    const options = {
      ...(argValue('--display') !== undefined ? { display: argValue('--display') } : {}),
      profilePath: profileLive,
      engineStorePath: engineLive,
      bridgeAuthReady: argValue('--bridge-auth-ready') === 'true'
    }
    const preflight = await preflightLiveLeg(options, ctx)
    if (!preflight.ok) return writeEvidence({ layer: 'live-electron', status: 'fail', refusal: preflight.refusal })
    if (!preflight.value.usable) return writeEvidence({ layer: 'live-electron', status: 'park', preflight: preflight.value, parks: preflight.value.park ? [preflight.value.park] : [], correlationId: ctx.correlationId })
    const report = await runLiveElectronLeg({ batteryId: argValue('--battery') ?? 'ATK-E2E-11', ...options }, undefined, ctx)
    return writeEvidence(report.ok ? report.value : { layer: 'live-electron', status: 'fail', refusal: report.refusal })
  }
  if (command === 'playwright') {
    const profileArg = argValue('--profile') ?? await fs.mkdtemp(path.join(os.tmpdir(), 'emerald-pw-profile-'))
    const engineArg = argValue('--engine-store') ?? await fs.mkdtemp(path.join(os.tmpdir(), 'emerald-pw-engine-'))
    const preflight = await preflightPlaywrightSession({
      ...(argValue('--display') !== undefined ? { display: argValue('--display') } : {}),
      ...(argValue('--wayland') !== undefined ? { waylandDisplay: argValue('--wayland') } : {}),
      ...(argValue('--xvfb') !== undefined ? { xvfbAvailable: argValue('--xvfb') === 'true' } : {}),
      profilePath: profileArg,
      engineStorePath: engineArg,
      bridgeAuthReady: argValue('--bridge-auth-ready') === 'true'
    }, ctx)
    if (!preflight.ok) return writeEvidence({ layer: 'playwright', status: 'fail', refusal: preflight.refusal })
    if (!preflight.value.usable) return writeEvidence({ layer: 'playwright', status: 'park', preflight: preflight.value, parks: preflight.value.park ? [preflight.value.park] : [], correlationId: ctx.correlationId })
    const selector = resolveCanonicalSelector({ nodeTemplate: 'emerald-review-filter-chips' }, ctx)
    // Real assembled Electron session execution is gated on the FR-FOUNDATION-03 live battery fixture;
    // until it lands report an explicit narrow park rather than a pass or a silent skip.
    return writeEvidence({
      layer: 'playwright', status: 'park', correlationId: ctx.correlationId, selector: selector.ok ? selector.value : selector.refusal,
      parks: [{ surface: 'playwright-session', reason: 'electron-unavailable' }],
      detail: 'live Playwright session execution requires the FR-FOUNDATION-03 live battery fixture'
    })
  }
  if (command === 'release-gate') {
    const evidencePath = argValue('--evidence')
    if (!evidencePath) return writeEvidence({ layer: 'docs', status: 'fail', detail: 'release-gate requires --evidence <json file>' })
    const evidenceResolved = path.resolve(evidencePath)
    const tmpBase = await fs.realpath(os.tmpdir()).catch(() => path.resolve(os.tmpdir()))
    const projectBase = await fs.realpath(process.cwd()).catch(() => path.resolve(process.cwd()))
    if (!evidenceResolved.startsWith(tmpBase + path.sep) || evidenceResolved === projectBase || evidenceResolved.startsWith(projectBase + path.sep)) {
      process.stderr.write('evidence path must be under test temp root\n')
      process.exitCode = 1
      return
    }
    let evidenceReal: string
    try { evidenceReal = await fs.realpath(evidenceResolved) } catch { process.stderr.write('evidence file not found\n'); process.exitCode = 1; return }
    if (!evidenceReal.startsWith(tmpBase + path.sep)) { process.stderr.write('evidence path escapes temp root\n'); process.exitCode = 1; return }
    const raw = JSON.parse(await fs.readFile(evidenceReal, 'utf8'))
    const report = collectReleaseGate(raw, ctx)
    return writeEvidence(report.ok ? report.value : { status: 'fail', refusal: report.refusal })
  }
  process.stderr.write(`unknown verify harness command: ${command}\n`)
  process.exitCode = 1
}

main().catch((err) => {
  process.stderr.write(`verify harness failed: ${err instanceof Error ? err.message : 'unknown'}\n`)
  process.exitCode = 1
})
