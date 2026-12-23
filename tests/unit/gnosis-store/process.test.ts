import net from 'node:net'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { createBridgeRuntime, spawnGnosisEngine } from '../../../src/gnosis/process.js'
import { capabilityToken, controlAuthToken, controlPublicPem, corr, hostPublicPem, policy, policyDigestValue } from './helpers.js'

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/fake-gnosis-child.mjs')

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

describe('gnosis-store bridge process entry and spawn handshake', () => {
  it('spawns the engine child, reads the stdout handshake token into memory, and uses it on upstream calls', async () => {
    const port = await freePort()
    const spawned = await spawnGnosisEngine({
      command: process.execPath,
      args: [fixture, String(port)],
      baseUrl: `http://127.0.0.1:${port}`,
      handshakeTimeoutMs: 5000
    })
    expect(spawned.ok).toBe(true)
    if (!spawned.ok) return
    try {
      const wikis = await spawned.value.engine.listWikis({ correlationId: corr })
      expect(wikis.ok).toBe(true)
      if (wikis.ok) expect(wikis.value[0]?.name).toBe('emerald:prj-1')
    } finally {
      await spawned.value.close()
    }
  })

  it('refuses malformed/timed-out handshakes and connect/adopt configuration', async () => {
    const timeout = await spawnGnosisEngine({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      handshakeTimeoutMs: 40
    })
    expect(timeout.ok).toBe(false)
    if (!timeout.ok) expect(timeout.refusal.name).toBe('EngineUnavailable')
    const malformed = await spawnGnosisEngine({
      command: process.execPath,
      args: ['-e', "console.log('GNOSIS_HANDSHAKE {bad}')"],
      handshakeTimeoutMs: 2000
    })
    expect(malformed.ok).toBe(false)
    if (!malformed.ok) expect(malformed.refusal.name).toBe('EngineUnavailable')
    for (const key of ['connectUrl', 'adopt', 'engineToken', 'token', 'engineUrl']) {
      const out = await createBridgeRuntime({ spawn: { command: process.execPath, args: ['-e', ''] }, [key]: 'https://example.invalid' } as never)
      expect(out.ok, key).toBe(false)
      if (!out.ok) expect(out.refusal.name, key).toBe('OperationUnsupported')
    }
  })

  it('runs the service runtime with a separate host control surface and authenticated module API', async () => {
    const port = await freePort()
    const started = await createBridgeRuntime({
      spawn: { command: process.execPath, args: [fixture, String(port)], baseUrl: `http://127.0.0.1:${port}`, handshakeTimeoutMs: 5000 },
      authOptions: {
        now: () => Date.parse('2026-01-01T00:00:00.000Z'),
        audience: policy.audience,
        scope: policy.scope,
        allowedModules: policy.allowedModules,
        policyDigest: policyDigestValue,
        keyIdRef: policy.keyIdRef,
        capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
        controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
      }
    })
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const { url, controlUrl, bridge, engineProcess } = started.value
    try {
      // Module API has no control route.
      const moduleControl = await fetch(`${url}/emerald-control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      expect(moduleControl.status).toBe(404)
      // Control surface challenges with a bridge-issued nonce on a persistent connection; controlAuth must reuse it.
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
      const ctl = (body: unknown) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }>((resolve) => {
        const payload = JSON.stringify(body)
        const u = new URL(`${controlUrl}/emerald-control`)
        const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, agent }, (res) => {
          let raw = ''
          res.on('data', (c) => { raw += c })
          res.on('end', () => {
            let json: unknown = null
            try { json = JSON.parse(raw) } catch { json = null }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, json })
          })
        })
        req.on('error', () => resolve({ status: 0, headers: {}, json: null }))
        req.end(payload)
      })
      try {
        const challenge = await ctl({ seq: 1, op: 'retireKey', kid: 'host-1' })
        expect(challenge.status).toBe(401)
        const nonce = challenge.headers['x-provident-control-nonce']
        expect(typeof nonce).toBe('string')
        const auth = await ctl({ seq: 1, op: 'controlAuth', capability: controlAuthToken(String(nonce)) })
        expect(auth.status).toBe(200)
      } finally {
        agent.destroy()
      }
      const health = await fetch(`${url}/emerald-store/health`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${capabilityToken({})}`, 'x-provident-module': 'emerald-editor', 'x-provident-correlation': corr },
        body: '{}'
      })
      expect(health.status).toBe(200)
      const json = await health.json() as { ok: boolean; value: { ready: boolean } }
      expect(json.ok).toBe(true)
      expect(json.value.ready).toBe(true)
      void bridge
      void limitValue
    } finally {
      await bridge.close()
      await engineProcess.close()
    }
  })
})
