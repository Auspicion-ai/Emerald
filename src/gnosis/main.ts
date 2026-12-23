import fs from 'node:fs'
import { createBridgeRuntime, type BridgeRuntimeConfig } from './process.js'
import { createControlPipeChannel } from './control-pipe.js'

export async function runBridgeMain(config: BridgeRuntimeConfig): Promise<void> {
  const started = await createBridgeRuntime(config as BridgeRuntimeConfig & Record<string, unknown>)
  if (!started.ok) {
    process.stderr.write(`gnosis-bridge: ${started.refusal.name}\n`)
    process.exitCode = 1
    return
  }
  process.stderr.write(`gnosis-bridge: ready ${started.value.port}\n`)
  const inFd = process.env.EMERALD_CONTROL_IN_FD
  const outFd = process.env.EMERALD_CONTROL_OUT_FD
  if (inFd && outFd) {
    const input = fs.createReadStream('', { fd: Number(inFd), autoClose: false })
    const output = fs.createWriteStream('', { fd: Number(outFd), autoClose: false })
    createControlPipeChannel(input, output, started.value.bridge.auth, {
      onLog: (event, refusal) => process.stderr.write(`gnosis-bridge: control ${event} ${refusal ?? ''}\n`)
    })
  }
  const shutdown = (): void => {
    void started.value.bridge.close().then(() => started.value.engineProcess.close()).then(() => process.exit(0))
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}
