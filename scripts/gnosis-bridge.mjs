#!/usr/bin/env node
// Emerald gnosis-store bridge process entry. Operator settings supply the approved capability
// policy snapshot, control bootstrap keys, and bridge control identity. The bridge always spawns
// the gnosis-server child and reads its single stdout handshake token into memory only; connect/adopt
// configuration and endpoint/token overrides are refused OperationUnsupported.
function parseArgs(argv) {
  const out = {}
  const engineArgs = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    if (key === 'engine-arg') {
      if (argv[i + 1] === undefined) continue
      engineArgs.push(argv[++i])
      continue
    }
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true'
    out[key] = value
  }
  out.engineArgs = engineArgs
  return out
}

const FORBIDDEN = ['connect', 'connectUrl', 'adopt', 'adoptUrl', 'engineToken', 'token', 'engineUrl', 'existingEngine', 'baseUrl']
const args = parseArgs(process.argv.slice(2))
for (const key of FORBIDDEN) {
  if (Object.prototype.hasOwnProperty.call(args, key)) {
    process.stderr.write(`gnosis-bridge: OperationUnsupported connect/adopt or secret override flag --${key}\n`)
    process.exit(2)
  }
}
const command = args.command ?? process.env.EMERALD_GNOSIS_COMMAND
if (!command) {
  process.stderr.write('gnosis-bridge: SchemaMismatch missing gnosis-server command\n')
  process.exit(1)
}
const settings = args.settings ?? process.env.EMERALD_OPERATOR_SETTINGS
if (!settings) {
  process.stderr.write('gnosis-bridge: SchemaMismatch missing operator settings file\n')
  process.exit(1)
}

const { register } = await import('tsx/esm/api')
register()
const { runBridgeMain } = await import('../src/gnosis/main.ts')

const config = {
  spawn: {
    command,
    args: args.engineArgs,
    baseUrl: 'http://127.0.0.1:3790',
    ...(args.cwd ? { cwd: args.cwd } : {})
  },
  port: args.port ? Number(args.port) : 3789,
  bindHost: '127.0.0.1',
  operatorSettingsPath: settings
}
await runBridgeMain(config)
