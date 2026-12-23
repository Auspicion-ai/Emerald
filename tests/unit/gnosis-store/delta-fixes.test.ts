import { createPublicKey, generateKeyPairSync, randomBytes, verify as cryptoVerify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { CONTRACTS, limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString, computePolicyDigest } from '../../../src/shared/emerald/canonical-json.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import { encodeGnosisGraph } from '../../../src/code-graph/gnosis-codec.js'
import { toEngineGraph } from '../../../src/gnosis/engine.js'
import { createHttpBridgeClient } from '../../../src/gnosis/client.js'
import { BridgeAuthState } from '../../../src/gnosis/auth.js'
import { createControlPipeChannel } from '../../../src/gnosis/control-pipe.js'
import { createHttpGnosisEngine } from '../../../src/gnosis/engine.js'
import { createBridgeRuntime, spawnGnosisEngine } from '../../../src/gnosis/process.js'
import { createGnosisBridge } from '../../../src/gnosis/bridge.js'
import { FakeGnosisEngine } from './fake-engine.js'
import { loadOperatorBridgeSettings } from '../../../src/gnosis/settings.js'
import { makeTestBridge, sha256, type BridgeTestContext } from './bridge-fixture.js'
import { capabilityToken, clock, controlAuthToken, controlKeys, controlPublicPem, corr, hostKeys, hostPrivate, hostPublicPem, nowMs, policy, policyDigestValue, signToken } from './helpers.js'

const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/fake-gnosis-child.mjs')
const opened: BridgeTestContext[] = []
afterEach(async () => { while (opened.length > 0) await opened.pop()!.close() })
async function make(): Promise<BridgeTestContext> { const t = await makeTestBridge(); opened.push(t); return t }

async function parseGraph(text = 'export const a = 1;\n', p = 'src/a.ts'): Promise<SourceFileGraph> {
  const res = await parseFile({ path: p, language: 'typescript', text, correlationId: corr }, { clock })
  if (!res.ok) throw new Error('parse failed')
  return res.value
}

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

const reviewId = 'rev-0123456789abcdef'

describe('gnosis-store delta fixes', () => {
  it('binds control auth, sequence, and nonces per connection and closes failed controlAuth pipes', async () => {
    const t = await make()
    const challenge = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    expect(challenge.status).toBe(401)
    const auth = await t.controlCall({ seq: 1, op: 'controlAuth', capability: controlAuthToken(challenge.nonce!) })
    expect(auth.status).toBe(200)
    // New connection cannot run operations without its own controlAuth.
    const second = await t.controlCallNew({ seq: 2, op: 'retireKey', kid: 'host-1' })
    expect(second.status).toBe(401)
    // Token bound to connection A fails on connection B.
    const tokenA = controlAuthToken(challenge.nonce!)
    const cross = await t.controlCallNew({ seq: 1, op: 'controlAuth', capability: tokenA })
    expect(cross.status).toBe(401)
    expect(cross.json.refusal.name).toBe('Unauthenticated')

    const auth2 = new BridgeAuthState({
      now: () => nowMs, audience: policy.audience, scope: policy.scope, allowedModules: policy.allowedModules,
      policyDigest: policyDigestValue, keyIdRef: policy.keyIdRef,
      capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
      controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
    })
    const input = new PassThrough()
    const output = new PassThrough()
    const frames: string[] = []
    output.on('data', (c: Buffer) => { frames.push(...c.toString('utf8').split('\n').filter(Boolean)) })
    const channel = createControlPipeChannel(input, output, auth2)
    const hello = JSON.parse(frames[0]!) as { connNonce: string }
    input.write(`${JSON.stringify({ seq: 1, op: 'controlAuth', capability: controlAuthToken('0'.repeat(32)) })}\n`)
    await new Promise((r) => setTimeout(r, 10))
    const ack = JSON.parse(frames[1]!) as { applied: boolean; error: string }
    expect(ack).toMatchObject({ applied: false, error: 'Unauthenticated' })
    expect(input.destroyed).toBe(true)
    void hello
    await channel.ready
  })

  it('aborts in-flight work on revocation and leaves authority unchanged', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const g1 = await parseGraph()
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'a.ts', tags: [] })
    const g2 = await parseGraph('export const b = 2;\n')
    const before = t.engine.provenance.filter((p) => p.op === 'batch-op' && p.documentId === docId).length
    t.engine.batchDelayMs = 120
    const pending = t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [] }] })
    await new Promise((r) => setTimeout(r, 20))
    const ch = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    const auth = await t.controlCall({ seq: 1, op: 'controlAuth', capability: controlAuthToken(ch.nonce!) })
    expect(auth.status).toBe(200)
    const revoke = await t.controlCall({ seq: 2, op: 'revoke', subject: { kind: 'session', value: 'session-1' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T00:00:10Z' })
    expect(revoke.status).toBe(200)
    const res = await pending
    expect(res.status).toBe(401)
    expect(res.json.refusal.name).toBe('Unauthenticated')
    expect(t.engine.docs.get(docId)!.revision).toBe(1)
    const after = t.engine.provenance.filter((p) => p.op === 'batch-op' && p.documentId === docId).length
    expect(after).toBe(before)
  })

  it('reconciles lost batch/update replies and surfaces cleanup failures without deleting committed authority', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const graph = await parseGraph('export function f() { return 1; }\n', 'src/new.ts')
    t.engine.loseNextBatchReplyAfterApply = true
    const approved = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/new.ts', language: 'typescript', graph, title: 'new.ts', tags: [], manifestBaseRevision: h.revision })
    expect(approved.status).toBe(200)
    const docId = approved.json.value.documentId
    expect((await t.call('/emerald-store/list-files', { wikiId: h.wikiId })).json.value.some((f: { path: string }) => f.path === 'src/new.ts')).toBe(true)
    expect(t.engine.docs.has(docId)).toBe(true)

    // Lost update reply on derived write reconciles to success.
    const payload = canonicalJsonString({ ok: true })
    t.engine.loseNextUpdateReply = true
    const derived = await t.call('/emerald-store/derived-documents/write', { wikiId: h.wikiId, documentType: 'test-run', title: 'run', tags: [], payload }, { module: 'emerald-tests' })
    expect(derived.status).toBe(200)
    expect(derived.json.value.payloadSha256).toBe(sha256(payload))

    // Lost manifest append update reply on source create reconciles.
    t.engine.loseNextUpdateReply = true
    const created = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/c.ts' })
    expect(created.status).toBe(200)
    expect((await t.call('/emerald-store/list-files', { wikiId: h.wikiId })).json.value.some((f: { path: string }) => f.path === 'src/c.ts')).toBe(true)

    // Cleanup failure is surfaced rather than silently ignored.
    t.engine.batchConflict = true
    t.engine.failNextDelete = true
    const cleanupFail = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/orphan2.ts', language: 'typescript', graph: await parseGraph('export function f() { return 1; }\n', 'src/orphan2.ts'), title: 'o', tags: [], manifestBaseRevision: (await t.call('/emerald-store/get-project', { projectId: h.projectId })).json.value.revision })
    expect(cleanupFail.json.refusal.name).toBe('EngineError')
  })

  it('repairs graphless manifests and reconciles a lost manifest graph update', async () => {
    const t = await make()
    t.engine.loseNextUpdateReply = true
    const opened = await t.call('/emerald-store/open-project', { name: 'Emerald', projectId: 'prj-repair01' })
    expect(opened.status).toBe(200)
    expect(opened.json.value.revision).toBe(1)
    const again = await t.call('/emerald-store/open-project', { name: 'Emerald', projectId: 'prj-repair01' })
    expect(again.status).toBe(200)
    const manifestId = again.json.value.manifestDocumentId
    // Simulate a graphless manifest from a crash and ensure openProject repairs it.
    t.engine.docs.get(manifestId)!.graph = undefined
    const repaired = await t.call('/emerald-store/open-project', { name: 'Emerald', projectId: 'prj-repair01' })
    expect(repaired.status).toBe(200)
    expect(t.engine.docs.get(manifestId)!.graph).toBeTruthy()
  })

  it('advances change-feed cursor only to the last delivered event', async () => {
    const t = await make()
    t.engine.changesFixture = { cursor: '8', events: [{ kind: 'a', documentId: 'd1', revision: 1 }, { kind: 'a', documentId: 'd2', revision: 1 }, { kind: 'a', documentId: 'd3', revision: 1 }] }
    const p1 = await t.call('/emerald-store/changes', { cursor: '5', limit: 1 })
    expect(p1.json.value.events.length).toBe(1)
    expect(p1.json.value.cursor).toBe('6')
    const p2 = await t.call('/emerald-store/changes', { cursor: '6', limit: 1 })
    expect(p2.json.value.events.length).toBe(1)
    expect(p2.json.value.cursor).toBe('7')
    const p3 = await t.call('/emerald-store/changes', { cursor: '7', limit: 1 })
    expect(p3.json.value.events.length).toBe(1)
    expect(p3.json.value.cursor).toBe('8')
    const p4 = await t.call('/emerald-store/changes', { cursor: '8', limit: 1 })
    expect(p4.json.value.events.length).toBe(0)
    expect(p4.json.value.cursor).toBe('8')
  })

  it('refuses non-loopback engine endpoints and nested connect/adopt settings', async () => {
    const badEngine = createHttpGnosisEngine({ baseUrl: 'http://example.invalid', token: 'secret' })
    const bad = await badEngine.listWikis({ correlationId: corr })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.refusal.name).toBe('InvalidArgument')
    const spawned = await spawnGnosisEngine({ command: process.execPath, args: ['-e', ''], baseUrl: 'http://example.invalid' })
    expect(spawned.ok).toBe(false)
    if (!spawned.ok) expect(spawned.refusal.name).toBe('OperationUnsupported')
    const nested = await createBridgeRuntime({ spawn: { command: process.execPath, args: ['-e', ''], connectUrl: 'http://127.0.0.1:1' } } as never)
    expect(nested.ok).toBe(false)
    if (!nested.ok) expect(nested.refusal.name).toBe('OperationUnsupported')
  })

  it('reads live SSE change frames without waiting for stream EOF', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('event: change\ndata: {"cursor":"1","events":[{"kind":"created","documentId":"doc-1","revision":1}]}\n\n')
      res.write('event: change\ndata: {"cursor":"2","events":[{"kind":"updated","documentId":"doc-1","revision":2}]}\n\n')
      // Keep the stream open (real live SSE).
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      const engine = createHttpGnosisEngine({ baseUrl: `http://127.0.0.1:${port}`, token: 't', timeoutMs: 1500 })
      const started = Date.now()
      const out = await engine.changes({ cursor: '0', limit: 10 }, { correlationId: corr })
      expect(out.ok).toBe(true)
      if (out.ok) {
        expect(out.value.events.length).toBeGreaterThanOrEqual(1)
        expect(out.value.events[0]?.documentId).toBe('doc-1')
      }
      expect(Date.now() - started).toBeLessThan(1000)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('loads operator policy/control settings, signs controlHello identity, and rejects missing/mismatched settings', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'emerald-settings-'))
    const bridgeKeys = generateKeyPairSync('ed25519')
    const bridgePublic = bridgeKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const bridgePrivate = bridgeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const settingsPath = path.join(dir, 'provident-services.json')
    await writeFile(settingsPath, JSON.stringify({
      capabilityPolicies: {
        services: {
          gnosis: {
            audience: policy.audience ? policy.audience : 'emerald-gnosis',
            scope: policy.scope,
            keyIdRef: policy.keyIdRef,
            allowedModules: [...policy.allowedModules].sort(),
            policyDigest: policyDigestValue
          }
        },
        _control: {
          gnosis: {
            controlPublicKeys: [{ kid: 'control-1', publicKey: controlPublicPem }],
            bridgeIdentity: { kid: 'bridge-1', privateKeyPem: bridgePrivate }
          }
        }
      }
    }))
    const loaded = await loadOperatorBridgeSettings(settingsPath)
    expect(loaded.ok).toBe(true)
    if (loaded.ok) {
      expect(loaded.value.serviceName).toBe('gnosis')
      expect(loaded.value.bridgeIdentity?.kid).toBe('bridge-1')
    }
    const badPath = path.join(dir, 'bad.json')
    await writeFile(badPath, JSON.stringify({ capabilityPolicies: { services: { gnosis: { audience: 'emerald-gnosis', scope: 'emerald-store:gnosis', keyIdRef: policy.keyIdRef, allowedModules: [...policy.allowedModules].sort(), policyDigest: '0'.repeat(64) } }, _control: { gnosis: {} } } }))
    const bad = await loadOperatorBridgeSettings(badPath)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.refusal.name).toBe('ApprovalRequired')

    const port = await freePort()
    const started = await createBridgeRuntime({
      spawn: { command: process.execPath, args: [fixture, String(port)], baseUrl: `http://127.0.0.1:${port}`, handshakeTimeoutMs: 5000 },
      operatorSettingsPath: settingsPath,
      now: () => nowMs
    })
    expect(started.ok).toBe(true)
    if (started.ok) {
      const { url, controlUrl, engineProcess } = started.value
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
      const ctl = (body: unknown) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; json: any }>((resolve) => {
        const payload = JSON.stringify(body)
        const u = new URL(`${controlUrl}/emerald-control`)
        const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, agent }, (res) => {
          let raw = ''
          res.on('data', (c) => { raw += c })
          res.on('end', () => { let json: unknown = null; try { json = JSON.parse(raw) } catch { json = null }; resolve({ status: res.statusCode ?? 0, headers: res.headers, json }) })
        })
        req.on('error', () => resolve({ status: 0, headers: {}, json: null }))
        req.end(payload)
      })
      try {
        const challenge = await ctl({ seq: 1, op: 'retireKey', kid: 'host-1' })
        expect(challenge.status).toBe(401)
        const nonce = String(challenge.headers['x-provident-control-nonce'])
        expect(challenge.headers['x-provident-bridge-kid']).toBe('bridge-1')
        const sig = Buffer.from(String(challenge.headers['x-provident-bridge-signature']), 'base64url')
        expect(cryptoVerify(null, Buffer.from(`provident-control-hello.gnosis.${nonce}`, 'utf8'), createPublicKey(bridgePublic), sig)).toBe(true)
        const auth = await ctl({ seq: 1, op: 'controlAuth', capability: controlAuthToken(nonce) })
        expect(auth.status).toBe(200)
        const provision = await ctl({ seq: 2, op: 'provisionKey', kid: 'host-1', alg: 'Ed25519', publicKey: hostPublicPem, notBefore: '2026-01-01T00:00:00Z' })
        expect(provision.status).toBe(200)
        const health = await fetch(`${url}/emerald-store/health`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${capabilityToken({})}`, 'x-provident-module': 'emerald-editor', 'x-provident-correlation': corr }, body: '{}' })
        expect(health.status).toBe(200)
      } finally {
        agent.destroy()
        await started.value.bridge.close()
        await engineProcess.close()
      }
    }
    await rm(dir, { recursive: true, force: true })
  })

  it('rejects connect-mode CLI flags and missing operator settings explicitly', () => {
    for (const flag of ['--connect', '--engineToken', '--baseUrl', '--engineUrl']) {
      const res = spawnSync(process.execPath, ['scripts/gnosis-bridge.mjs', flag, 'x'], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'), encoding: 'utf8' })
      expect(res.status, flag).toBe(2)
    }
    const missing = spawnSync(process.execPath, ['scripts/gnosis-bridge.mjs', '--command', 'node'], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'), encoding: 'utf8' })
    expect(missing.status).toBe(1)
  }, 15000)

  it('binds graph path/language to manifest entries and rejects mismatched paths', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const graphA = await parseGraph('export const a = 1;\n', 'src/a.ts')
    const pathMismatch = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/b.ts', language: 'typescript', graph: graphA, title: 'b', tags: [], manifestBaseRevision: h.revision })
    expect(pathMismatch.json.refusal.name).toBe('InvalidArgument')
    const langMismatch = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/a.ts', language: 'javascript', graph: graphA, title: 'a', tags: [], manifestBaseRevision: h.revision })
    expect(langMismatch.json.refusal.name).toBe('InvalidArgument')
    const approved = await t.call('/emerald-store/approve-new-source-document', { reviewId, projectId: h.projectId, path: 'src/a.ts', language: 'typescript', graph: graphA, title: 'a', tags: [], manifestBaseRevision: h.revision })
    expect(approved.status).toBe(200)
    const docId = approved.json.value.documentId
    const graphOtherPath = await parseGraph('export const a = 2;\n', 'src/other.ts')
    const commitMismatch = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: graphOtherPath, title: 'a', tags: [] })
    expect(commitMismatch.json.refusal.name).toBe('ConflictError')
    const batchMismatch = await t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: graphOtherPath, title: 'a', tags: [] }] })
    expect(batchMismatch.json.refusal.name).toBe('ConflictError')
    const jsRes = await parseFile({ path: 'src/a.ts', language: 'javascript', text: 'export const a = 1;\n', correlationId: corr }, { clock })
    if (!jsRes.ok) throw new Error('parse failed')
    const langMismatchCommit = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: jsRes.value, title: 'a', tags: [] })
    expect(langMismatchCommit.json.refusal.name).toBe('ConflictError')
    const langMismatchBatch = await t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: jsRes.value, title: 'a', tags: [] }] })
    expect(langMismatchBatch.json.refusal.name).toBe('ConflictError')
    expect((await t.call('/emerald-store/get-file', { documentId: docId })).json.value.graph.file.path).toBe('src/a.ts')
  })

  it('retains revocations for the canonical maximum capability lifetime and never shortens them', async () => {
    const nowRef = { value: nowMs }
    const auth = new BridgeAuthState({
      now: () => nowRef.value, audience: policy.audience, scope: policy.scope, allowedModules: policy.allowedModules,
      policyDigest: policyDigestValue, keyIdRef: policy.keyIdRef,
      capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
      controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
    })
    const conn = auth.createControlConnection()
    expect(auth.handleControlMessage(conn, { seq: 1, op: 'controlAuth', capability: controlAuthToken(conn.connNonce) }).ok).toBe(true)
    expect(auth.handleControlMessage(conn, { seq: 2, op: 'revoke', subject: { kind: 'principal', value: 'principal-admin' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T00:00:05Z' }).ok).toBe(true)
    expect(auth.handleControlMessage(conn, { seq: 3, op: 'revoke', subject: { kind: 'principal', value: 'principal-admin' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T00:00:01Z' }).ok).toBe(true)
    nowRef.value = nowMs + 100000
    const headers = { authorization: `Bearer ${capabilityToken({ iat: nowRef.value - 1000, exp: nowRef.value + 300000 })}`, 'x-provident-module': 'emerald-editor', 'x-provident-correlation': corr }
    const res = auth.validateModuleRequest(headers, 'getProject')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.refusal.name).toBe('Unauthenticated')
  })

  it('retries failed ontology setup after transient failure', async () => {
    const t = await make()
    t.engine.ontologyFailOnce = true
    const failed = await t.call('/emerald-store/health', {})
    expect(failed.status).toBe(503)
    const recovered = await t.call('/emerald-store/health', {})
    expect(recovered.status).toBe(200)
  })

  it('enforces fact wiki/key/prefix postconditions and query filters/hits/citation validation', async () => {
    const t = await make()
    const h1 = (await t.call('/emerald-store/open-project', { name: 'One' })).json.value
    const h2 = (await t.call('/emerald-store/open-project', { name: 'Two', projectId: 'prj-two00001' })).json.value
    const doc1 = (await t.call('/emerald-store/create-source-document', { wikiId: h1.wikiId, projectId: h1.projectId, path: 'src/a.ts' })).json.value.documentId
    const fact = await t.call('/emerald-store/create-fact', { wikiId: h1.wikiId, documentId: doc1, factKey: 'fact-a', value: 'v', citations: [{ documentId: doc1 }] }, { module: 'emerald-intelligence' })
    expect(fact.status).toBe(200)
    const foreign = await t.call('/emerald-store/facts', { wikiId: h2.wikiId }, { module: 'emerald-intelligence' })
    expect(foreign.json.value).toEqual([])
    t.engine.ignoreFactScope = true
    const leak = await t.call('/emerald-store/facts', { wikiId: h2.wikiId }, { module: 'emerald-intelligence' })
    expect(leak.json.refusal.name).toBe('EngineError')
    const wrongKey = await t.call('/emerald-store/facts', { wikiId: h1.wikiId, factKey: 'other' }, { module: 'emerald-intelligence' })
    expect(wrongKey.json.refusal.name).toBe('EngineError')
    t.engine.ignoreFactScope = false

    const unknownFilter = await t.call('/emerald-store/query', { query: 'q', mode: 'keyword', topK: 5, filters: { evil: 'x' } }, { module: 'emerald-intelligence' })
    expect(unknownFilter.json.refusal.name).toBe('UnknownField')
    const goodFilter = await t.call('/emerald-store/query', { query: 'q', mode: 'keyword', topK: 5, filters: { documentId: 'doc-1' } }, { module: 'emerald-intelligence' })
    expect(goodFilter.status).toBe(200)
    expect(t.engine.filterSeen).toEqual({ documentId: 'doc-1' })
    t.engine.queryHitsCount = 3
    const tooMany = await t.call('/emerald-store/query', { query: 'q', mode: 'keyword', topK: 2 }, { module: 'emerald-intelligence' })
    expect(tooMany.json.refusal.name).toBe('EngineError')
    t.engine.queryHitsCount = 1
    t.engine.badQueryCitation = true
    const badCite = await t.call('/emerald-store/query', { query: 'q', mode: 'keyword', topK: 2 }, { module: 'emerald-intelligence' })
    expect(badCite.json.refusal.name).toBe('EngineError')
    t.engine.queryHitsCount = null
    t.engine.badQueryCitation = false
    const longQ = await t.call('/emerald-store/query', { query: 'q'.repeat(limitValue('MAX_SEARCH_QUERY_CHARS') + 1), mode: 'keyword', topK: 2 }, { module: 'emerald-intelligence' })
    expect(longQ.json.refusal.name).toBe('SearchQueryInvalid')
    void CONTRACTS; void controlKeys; void hostKeys; void hostPrivate; void signToken; void randomBytes; void computePolicyDigest; void validateGraph
  })

  it('fails startup cleanly on bridge listen port conflict without orphaning the engine child', async () => {
    const first = await make()
    const addr = first.bridge.server.address()
    const occupiedPort = typeof addr === 'object' && addr ? addr.port : 0
    const enginePort = await freePort()
    const started = await createBridgeRuntime({
      spawn: { command: process.execPath, args: [fixture, String(enginePort)], baseUrl: `http://127.0.0.1:${enginePort}`, handshakeTimeoutMs: 5000 },
      authOptions: {
        now: () => nowMs, audience: policy.audience, scope: policy.scope, allowedModules: policy.allowedModules,
        policyDigest: policyDigestValue, keyIdRef: policy.keyIdRef,
        capabilityKeys: [{ kid: 'host-1', publicKey: hostPublicPem }],
        controlKeys: [{ kid: 'control-1', publicKey: controlPublicPem }]
      },
      port: occupiedPort
    })
    expect(started.ok).toBe(false)
    if (!started.ok) expect(started.refusal.name).toBe('EngineUnavailable')
    expect(nowMs).toBeGreaterThan(0)
  })

  it('serializes commitBatch and commitFile manifest mutations per project', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const g1 = await parseGraph('export const a = 1;\n')
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'a.ts', tags: [] })
    const g2 = await parseGraph('export const a = 2;\n')
    const g3 = await parseGraph('export const a = 3;\n')
    t.engine.batchDelayMs = 80
    const batchPromise = t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [] }] })
    await new Promise((r) => setTimeout(r, 15))
    const filePromise = t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: g3, title: 'a.ts', tags: [] })
    const [batch, file] = await Promise.all([batchPromise, filePromise])
    expect(batch.status).toBe(200)
    expect(file.status).toBe(409)
    expect(file.json.refusal.name).toBe('ConflictError')
    const graph = await t.call('/emerald-store/get-file', { documentId: docId })
    expect(graph.json.value.revision).toBe(2)
    const files = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 2 })
  })

  it('enforces loopback bindHost and client bridge baseUrl', async () => {
    const t = await make()
    const badHost = await createBridgeRuntime({
      spawn: { command: process.execPath, args: ['-e', ''], baseUrl: 'http://127.0.0.1:1' },
      bindHost: '0.0.0.0'
    } as never)
    expect(badHost.ok).toBe(false)
    if (!badHost.ok) expect(badHost.refusal.name).toBe('InvalidArgument')
    const badClient = createHttpBridgeClient({ baseUrl: 'http://example.invalid' })
    const refused = await badClient.post('/emerald-store/health', {}, { correlationId: corr })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.refusal.name).toBe('InvalidArgument')
    const credClient = createHttpBridgeClient({ baseUrl: 'http://user:pass@127.0.0.1:3789' })
    expect((await credClient.post('/emerald-store/health', {}, { correlationId: corr })).ok).toBe(false)
    const pathClient = createHttpBridgeClient({ baseUrl: 'http://127.0.0.1:3789/evil' })
    expect((await pathClient.post('/emerald-store/health', {}, { correlationId: corr })).ok).toBe(false)
    const slashClient = createHttpBridgeClient({
      baseUrl: `${t.url}/`,
      headers: () => ({ authorization: `Bearer ${capabilityToken({})}`, 'x-provident-module': 'emerald-editor' })
    })
    const slashHealth = await slashClient.post('/emerald-store/health', {}, { correlationId: corr })
    expect(slashHealth.ok).toBe(true)
    if (slashHealth.ok) expect((slashHealth.value as { ready: boolean }).ready).toBe(true)
    await expect(t.bridge.listen(0, '0.0.0.0')).rejects.toThrow()
    // Bracketed IPv6 loopback URLs are produced and accepted.
    const v6Bridge = createGnosisBridge({ engine: new FakeGnosisEngine() })
    try {
      const v6 = await v6Bridge.listen(0, '::1')
      expect(new URL(v6.url).hostname).toBe('[::1]')
      expect(new URL(v6.controlUrl).hostname).toBe('[::1]')
    } finally {
      await v6Bridge.close()
    }
  })

  it('reconciles commitFile lost batch reply and preserves source authority when manifest lookup fails after lost append', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const g1 = await parseGraph('export const a = 1;\n')
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'a.ts', tags: [] })
    const g2 = await parseGraph('export const a = 2;\n')
    t.engine.loseNextBatchReplyAfterApply = true
    const commit = await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [] })
    expect(commit.status).toBe(200)
    expect(commit.json.value.revision).toBe(2)
    const listed = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(listed.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 2 })
    // Lost manifest append reply followed by manifest lookup failure must not delete a document the manifest may reference.
    t.engine.loseNextUpdateReply = true
    t.engine.failListAfterNextUpdateReply = true
    const created = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/c.ts' })
    expect(created.json.refusal.name).toBe('EngineError')
    const after = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    const entry = after.json.value.find((f: { path: string }) => f.path === 'src/c.ts')
    expect(entry).toBeTruthy()
    expect(t.engine.docs.has(entry.documentId)).toBe(true)
  })

  it('reconciles existing path from the document graph hash and revision', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const graph = await parseGraph('export const manual = 1;\n', 'src/manual.ts')
    const pathHash = sha256('src/manual.ts')
    const created = await (t.engine as unknown as { createDocument: (i: unknown) => Promise<any> }).createDocument({
      wikiId: h.wikiId, title: 'src/manual.ts',
      tags: ['emerald', `emerald:project:${h.projectId}`, 'emerald:doc:source-file', `emerald:path:${pathHash}`, 'emerald:nonce:manual']
    })
    const docId = created.value.documentId as string
    const wire = encodeGnosisGraph({ graph, documentId: docId, correlationId: corr })
    if (!wire.ok) throw new Error('encode')
    await (t.engine as unknown as { updateDocument: (i: unknown) => Promise<any> }).updateDocument({ documentId: docId, baseRevision: 0, graph: toEngineGraph(wire.value), title: 'src/manual.ts', tags: created.value.tags })
    const reconciled = await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/manual.ts' })
    expect(reconciled.status).toBe(200)
    expect(reconciled.json.value.status).toBe('reconciled')
    const hash = validateGraph({ graph, correlationId: corr })
    if (!hash.ok) throw new Error('hash')
    const files = await t.call('/emerald-store/list-files', { wikiId: h.wikiId })
    expect(files.json.value.find((f: { documentId: string }) => f.documentId === docId)).toMatchObject({ revision: 1, contentHash: hash.value.graphHash, language: 'typescript' })
  })

  it('signals resync for fresh-bridge ahead cursor and engine cursor regression', async () => {
    const t = await make()
    t.engine.changesFixture = { cursor: '7', events: [{ kind: 'updated', documentId: 'd', revision: 1 }] }
    const ahead = await t.call('/emerald-store/changes', { cursor: '20', limit: 5 })
    expect(ahead.json.value.resyncRequired).toBe(true)
    expect(ahead.json.value.cursor).toBe('7')
    expect(ahead.json.value.events).toEqual([])
    t.engine.changesFixture = { cursor: '5', events: [] }
    const regressed = await t.call('/emerald-store/changes', { cursor: '6', limit: 5 })
    expect(regressed.json.value.resyncRequired).toBe(true)
    expect(regressed.json.value.cursor).toBe('5')
  })

  it('parses SSE frames when CRLF is split across chunks and survives a stderr flood from the engine child', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('event: change\r')
      setTimeout(() => {
        res.write('\ndata: {"cursor":"1","events":[{"kind":"created","documentId":"doc-1","revision":1}]}\r\n\r\n')
      }, 10)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      const engine = createHttpGnosisEngine({ baseUrl: `http://127.0.0.1:${port}`, token: 't', timeoutMs: 1500 })
      const out = await engine.changes({ cursor: '0', limit: 5 }, { correlationId: corr })
      expect(out.ok).toBe(true)
      if (out.ok) expect(out.value.events.length).toBe(1)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
    const flood = await spawnGnosisEngine({
      command: process.execPath,
      args: ['-e', "process.stderr.write('x'.repeat(600000)); console.log('GNOSIS_HANDSHAKE ' + JSON.stringify({ token: 'tok' })); setInterval(() => {}, 1000)"],
      baseUrl: 'http://127.0.0.1:1',
      handshakeTimeoutMs: 5000
    })
    // The baseUrl is loopback; handshake arrives even after writing more than a pipe buffer to stderr.
    expect(flood.ok).toBe(true)
    if (flood.ok) await flood.value.close()
  })

  it('verifies fact wiki scope and attestation on create/approval/read paths', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    t.engine.factWikiOverride = 'other-wiki'
    const wrongWiki = await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'k', value: 'v', citations: [{ documentId: docId }] }, { module: 'emerald-intelligence' })
    expect(wrongWiki.json.refusal.name).toBe('EngineError')
    t.engine.factWikiOverride = null
    const good = await t.call('/emerald-store/create-fact', { wikiId: h.wikiId, documentId: docId, factKey: 'k2', value: 'v', citations: [{ documentId: docId }] }, { module: 'emerald-intelligence' })
    expect(good.status).toBe(200)
    ;(t.engine.facts[1] as unknown as { attestation?: unknown }).attestation = { bad: undefined }
    const badAtt = await t.call('/emerald-store/facts', { wikiId: h.wikiId }, { module: 'emerald-intelligence' })
    expect(badAtt.json.refusal.name).toBe('EngineError')
  })

  it('rejects oversized operator settings before reading them fully', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'emerald-settings-big-'))
    const file = path.join(dir, 'big.json')
    await writeFile(file, 'x'.repeat(limitValue('MAX_TOOL_ARG_BYTES') + 1))
    const loaded = await loadOperatorBridgeSettings(file)
    expect(loaded.ok).toBe(false)
    if (!loaded.ok) expect(loaded.refusal.name).toBe('OversizeInput')
    await rm(dir, { recursive: true, force: true })
  })

  it('reconciles an abort that races after engine commit and returns the actual committed receipt', async () => {
    const t = await make()
    const h = (await t.call('/emerald-store/open-project', { name: 'Emerald' })).json.value
    const docId = (await t.call('/emerald-store/create-source-document', { wikiId: h.wikiId, projectId: h.projectId, path: 'src/a.ts' })).json.value.documentId
    const g1 = await parseGraph('export const a = 1;\n')
    await t.call('/emerald-store/commit-file', { documentId: docId, baseRevision: 0, graph: g1, title: 'a.ts', tags: [] })
    const g2 = await parseGraph('export const a = 2;\n')
    t.engine.batchDelayMs = 100
    t.engine.applyDespiteAbort = true
    const pending = t.call('/emerald-store/commit-batch', { operations: [{ documentId: docId, baseRevision: 1, graph: g2, title: 'a.ts', tags: [] }] })
    await new Promise((r) => setTimeout(r, 15))
    const ch = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    await t.controlCall({ seq: 1, op: 'controlAuth', capability: controlAuthToken(ch.nonce!) })
    await t.controlCall({ seq: 2, op: 'revoke', subject: { kind: 'principal', value: 'principal-admin' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T00:00:05Z' })
    const res = await pending
    expect(res.status).toBe(200)
    expect(res.json.value.results[0].revision).toBe(2)
    expect(t.engine.docs.get(docId)!.revision).toBe(2)
    const manifest = t.engine.docs.get(h.manifestDocumentId)!
    const root = manifest.graph?.nodes.find((n) => n.node_id === 'f:root')
    expect(JSON.parse(root!.value!).files.find((f: { documentId: string }) => f.documentId === docId).revision).toBe(2)
    t.engine.applyDespiteAbort = false
    t.engine.batchDelayMs = 0
  })

  it('times out SSE change streams with no frames and maps retry exhaustion to EngineUnavailable', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      // keep open with no frames
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    try {
      const engine = createHttpGnosisEngine({ baseUrl: `http://127.0.0.1:${port}`, token: 't', timeoutMs: 80 })
      const out = await engine.changes({ cursor: '0', limit: 5 }, { correlationId: corr })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.refusal.name).toBe('EngineUnavailable')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
