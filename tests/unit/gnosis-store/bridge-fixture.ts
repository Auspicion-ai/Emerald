import { createHash } from 'node:crypto'
import http from 'node:http'
import { emitRefusal, type LogRecord } from '../../../src/shared/emerald/log.js'
import { BridgeAuthState } from '../../../src/gnosis/auth.js'
import { createGnosisBridge, type BridgeHandle } from '../../../src/gnosis/bridge.js'
import { FakeGnosisEngine } from './fake-engine.js'
import { capabilityToken, clock, controlPublicPem, corr, hostPublicPem, nowMs, policy, policyDigestValue } from './helpers.js'

export interface BridgeTestContext {
  bridge: BridgeHandle
  engine: FakeGnosisEngine
  url: string
  controlUrl: string
  sink: LogRecord[]
  auth: BridgeAuthState
  call: (path: string, body: unknown, opts?: { token?: string; module?: string; roles?: string[]; transport?: string; kind?: string; sessionId?: string; method?: string; rawBody?: string }) => Promise<{ status: number; json: any }>
  controlCall: (body: unknown) => Promise<{ status: number; json: any; nonce?: string; bridgeKid?: string; bridgeSignature?: string }>
  controlCallNew: (body: unknown) => Promise<{ status: number; json: any; nonce?: string; bridgeKid?: string; bridgeSignature?: string }>
  controlSession: () => { call: (body: unknown) => Promise<{ status: number; json: any; nonce?: string }>; close: () => void }
  close: () => Promise<void>
}

export async function makeTestBridge(bridgeOpts: { fencePolicy?: import('../../../src/shared/emerald/agent-fence.js').AgentFencePolicySnapshot | null; fencePolicyProvider?: (ctx: { correlationId: string }) => import('../../../src/shared/emerald/result.js').Outcome<import('../../../src/shared/emerald/agent-fence.js').AgentFencePolicySnapshot | null> } = {}): Promise<BridgeTestContext> {
  const engine = new FakeGnosisEngine()
  const sink: LogRecord[] = []
  const auth = new BridgeAuthState({
    now: () => nowMs,
    audience: policy.audience,
    scope: policy.scope,
    allowedModules: policy.allowedModules,
    policyDigest: policyDigestValue,
    keyIdRef: policy.keyIdRef,
    capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
    controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
  })
  const bridge = createGnosisBridge({
    engine, auth, now: () => nowMs,
    ...(bridgeOpts.fencePolicy !== undefined ? { fencePolicy: bridgeOpts.fencePolicy } : {}),
    ...(bridgeOpts.fencePolicyProvider !== undefined ? { fencePolicyProvider: bridgeOpts.fencePolicyProvider } : {}),
    logger: (event, refusal) => {
      if (refusal) emitRefusal({ write: (r) => sink.push(r) }, 'gnosis-store', event, event, { name: refusal as never, correlationId: 'bridge' }, clock)
    }
  })
  const { url, controlUrl } = await bridge.listen(0)
  const call = async (path: string, body: unknown, opts: { token?: string; module?: string; roles?: string[]; transport?: string; kind?: string; sessionId?: string; method?: string; rawBody?: string } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-provident-correlation': corr }
    headers.authorization = `Bearer ${opts.token ?? capabilityToken({ module: opts.module ?? 'emerald-editor', roles: opts.roles ?? ['admin'], transport: opts.transport ?? 'window', kind: opts.kind ?? 'human', sessionId: opts.sessionId ?? 'session-1' })}`
    headers['x-provident-module'] = opts.module ?? 'emerald-editor'
    const res = await fetch(`${url}${path}`, { method: opts.method ?? 'POST', headers, body: opts.rawBody ?? (opts.method === 'GET' ? undefined : JSON.stringify(body)) })
    let json: unknown = null
    try { json = await res.json() } catch { json = null }
    return { status: res.status, json: json as any }
  }
  let agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  const postControl = (body: unknown, useAgent: http.Agent | false) => new Promise<{ status: number; json: any; nonce?: string; bridgeKid?: string; bridgeSignature?: string }>((resolve) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body)
    const u = new URL(`${controlUrl}/emerald-control`)
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
      agent: useAgent
    }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let json: unknown = null
        try { json = raw.length > 0 ? JSON.parse(raw) : null } catch { json = null }
        const nonce = typeof res.headers['x-provident-control-nonce'] === 'string' ? res.headers['x-provident-control-nonce'] : undefined
        const bridgeKid = typeof res.headers['x-provident-bridge-kid'] === 'string' ? res.headers['x-provident-bridge-kid'] : undefined
        const bridgeSignature = typeof res.headers['x-provident-bridge-signature'] === 'string' ? res.headers['x-provident-bridge-signature'] : undefined
        resolve({ status: res.statusCode ?? 0, json: json as any, ...(nonce ? { nonce } : {}), ...(bridgeKid ? { bridgeKid } : {}), ...(bridgeSignature ? { bridgeSignature } : {}) })
      })
    })
    req.on('error', () => resolve({ status: 0, json: null }))
    req.end(payload)
  })
  const controlCall = async (body: unknown) => {
    const first = await postControl(body, agent)
    if (first.status !== 0) return first
    try { agent.destroy() } catch { /* ignore */ }
    agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    return postControl(body, agent)
  }
  const controlCallNew = (body: unknown) => postControl(body, false)
  const controlSession = () => {
    let sessionAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const call = async (body: unknown) => {
      let res = await postControl(body, sessionAgent)
      if (res.status === 0) { try { sessionAgent.destroy() } catch { /* ignore */ } sessionAgent = new http.Agent({ keepAlive: true, maxSockets: 1 }); res = await postControl(body, sessionAgent) }
      return res
    }
    return { call, close: () => { try { sessionAgent.destroy() } catch { /* ignore */ } } }
  }
  return {
    bridge, engine, url, controlUrl, sink, auth, call, controlCall, controlCallNew, controlSession,
    close: async () => { try { agent.destroy() } catch { /* ignore */ } await bridge.close() }
  }
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
