import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import http from 'node:http'
import { describe, expect, it, afterEach } from 'vitest'
import { CONTRACTS, limitValue } from '../../../src/shared/emerald/canonical.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { computePolicyDigest } from '../../../src/shared/emerald/canonical-json.js'
import { emitRefusal, type LogRecord } from '../../../src/shared/emerald/log.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { validateGraph } from '../../../src/code-graph/validate.js'
import type { SourceFileGraph } from '../../../src/code-graph/schema.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'
import { BridgeAuthState } from '../../../src/gnosis/auth.js'
import { createGnosisBridge, type BridgeHandle } from '../../../src/gnosis/bridge.js'
import { createHttpBridgeClient, GnosisCodeStore } from '../../../src/gnosis/client.js'
import { FakeGnosisEngine } from './fake-engine.js'

const clock = { now: () => '2026-01-01T00:00:00.000Z' }
const nowMs = Date.parse(clock.now())
const corr = 'corr-00000001'

const hostKeys = generateKeyPairSync('ed25519')
const hostPrivate = hostKeys.privateKey
const hostPublicPem = hostKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const host2Keys = generateKeyPairSync('ed25519')
const host2PublicPem = host2Keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const controlKeys = generateKeyPairSync('ed25519')
const controlPublicPem = controlKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

const vector = CONTRACTS.capabilityValidation.sharedTestVectors
const policy = { ...vector.policy, allowedModules: [...vector.policy.allowedModules] }
const policyDigest = computePolicyDigest(policy, { correlationId: corr })
if (!policyDigest.ok) throw new Error('policy digest failed')
const policyDigestValue = policyDigest.ok ? policyDigest.value : ''

function signToken(header: Record<string, unknown>, payload: Record<string, unknown>, privateKey: typeof hostPrivate): string {
  const h = Buffer.from(canonicalJsonString(header), 'utf8').toString('base64url')
  const p = Buffer.from(canonicalJsonString(payload), 'utf8').toString('base64url')
  const sig = sign(null, Buffer.from(`${h}.${p}`, 'utf8'), privateKey).toString('base64url')
  return `${h}.${p}.${sig}`
}

function capabilityPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    aud: 'emerald-gnosis',
    scope: 'emerald-store:gnosis',
    sub: 'principal-admin',
    module: 'emerald-editor',
    roles: ['admin'],
    kind: 'human',
    transport: 'window',
    sessionId: 'session-1',
    iat: nowMs,
    exp: nowMs + 300000,
    jti: randomBytes(16).toString('hex'),
    kid: 'host-1',
    ...overrides
  }
}

function capabilityToken(overrides: Record<string, unknown> = {}, key: typeof hostPrivate = hostPrivate): string {
  const payload = capabilityPayload(overrides)
  return signToken({ alg: 'Ed25519', kid: payload.kid }, payload, key)
}

async function parseGraph(text: string, path = 'src/a.ts'): Promise<SourceFileGraph> {
  const res = await parseFile({ path, language: 'typescript', text, correlationId: corr }, { clock })
  if (!res.ok) throw new Error('parse failed')
  return res.value
}

interface BridgeTestContext {
  bridge: BridgeHandle
  engine: FakeGnosisEngine
  url: string
  controlUrl: string
  sink: LogRecord[]
  auth: BridgeAuthState
  call: (path: string, body: unknown, opts?: { token?: string; module?: string; roles?: string[]; transport?: string; kind?: string; sessionId?: string; control?: boolean }) => Promise<{ status: number; json: any }>
  controlCall: (body: unknown) => Promise<{ status: number; json: any; nonce?: string }>
  controlCallNew: (body: unknown) => Promise<{ status: number; json: any; nonce?: string }>
  controlSession: () => { call: (body: unknown) => Promise<{ status: number; json: any; nonce?: string }>; close: () => void }
  close: () => Promise<void>
}

const opened: BridgeTestContext[] = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.close()
})

async function makeBridge(): Promise<BridgeTestContext> {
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
  const bridge = createGnosisBridge({ engine, auth, now: () => nowMs, logger: (event, refusal) => {
    if (refusal) emitRefusal({ write: (r) => sink.push(r) }, 'gnosis-store', event, event, { name: refusal as never, correlationId: 'bridge' }, clock)
  } })
  const { url, controlUrl } = await bridge.listen(0)
  const call = async (path: string, body: unknown, opts: { token?: string; module?: string; roles?: string[]; transport?: string; kind?: string; sessionId?: string; control?: boolean } = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-provident-correlation': corr }
    if (opts.control) {
      if (opts.token) headers['x-provident-control-nonce'] = opts.token
    } else {
      headers.authorization = `Bearer ${opts.token ?? capabilityToken({ module: opts.module ?? 'emerald-editor', roles: opts.roles ?? ['admin'], transport: opts.transport ?? 'window', kind: opts.kind ?? 'human', sessionId: opts.sessionId ?? 'session-1' })}`
      headers['x-provident-module'] = opts.module ?? 'emerald-editor'
    }
    const res = await fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
    let json: unknown = null
    try { json = await res.json() } catch { json = null }
    return { status: res.status, json: json as any }
  }
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
  const postControl = (body: unknown, useAgent: http.Agent | false) => new Promise<{ status: number; json: any; nonce?: string }>((resolve) => {
    const payload = typeof body === 'string' ? body : JSON.stringify(body)
    const u = new URL(`${controlUrl}/emerald-control`)
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, agent: useAgent }, (res) => {
      let raw = ''
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let json: unknown = null
        try { json = raw.length > 0 ? JSON.parse(raw) : null } catch { json = null }
        const nonce = typeof res.headers['x-provident-control-nonce'] === 'string' ? res.headers['x-provident-control-nonce'] : undefined
        resolve({ status: res.statusCode ?? 0, json: json as any, ...(nonce ? { nonce } : {}) })
      })
    })
    req.on('error', () => resolve({ status: 0, json: null }))
    req.end(payload)
  })
  const controlCall = (body: unknown) => postControl(body, agent)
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
  const ctx: BridgeTestContext = {
    bridge, engine, url, controlUrl, sink, auth, call, controlCall, controlCallNew, controlSession,
    async close() { try { agent.destroy() } catch { /* ignore */ } await bridge.close() }
  }
  opened.push(ctx)
  return ctx
}

describe('gnosis-store bridge and client', () => {
  it('boots project, commits files, batches, reads and enforces conflicts', async () => {
    const t = await makeBridge()
    const health = await t.call('/emerald-store/health', {})
    expect(health.status).toBe(200)
    expect(health.json.value.ready).toBe(true)
    expect(t.engine.ontologyCalls.some((c) => c.path === '/ontology/types' && (c.body as { name: string }).name === 'Block')).toBe(true)
    const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
    expect(open.status).toBe(200)
    const handle = open.json.value
    expect(handle.projectId).toMatch(/^prj-/)
    expect(handle.revision).toBe(1)
    const get = await t.call('/emerald-store/get-project', { projectId: handle.projectId })
    expect(get.json.value.manifestDocumentId).toBe(handle.manifestDocumentId)
    const projects = await t.call('/emerald-store/list-projects', {})
    expect(projects.json.value.map((p: { projectId: string }) => p.projectId)).toEqual([handle.projectId])
    const files = await t.call('/emerald-store/list-files', { wikiId: handle.wikiId })
    expect(files.json.value).toEqual([])

    const created = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/a.ts' })
    expect(created.status).toBe(200)
    const reconciled = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/a.ts' })
    expect(reconciled.json.value.status).toBe('reconciled')
    expect(reconciled.json.value.documentId).toBe(created.json.value.documentId)

    const graph = await parseGraph('export const a = 1;\n')
    const commit = await t.call('/emerald-store/commit-file', {
      documentId: created.json.value.documentId,
      baseRevision: 0,
      graph,
      title: 'a.ts',
      tags: ['desc']
    })
    expect(commit.status).toBe(200)
    expect(commit.json.value.revision).toBe(1)
    const file = await t.call('/emerald-store/get-file', { documentId: created.json.value.documentId })
    expect(file.status).toBe(200)
    expect(file.json.value.graph.declarations[0].name).toBe('a')
    const bulk = await t.call('/emerald-store/get-files', { documentIds: [created.json.value.documentId] })
    expect(bulk.json.value.length).toBe(1)
    const node = await t.call('/emerald-store/read-document-node', { documentId: created.json.value.documentId })
    expect(node.json.value.nodeId).toBe('f:root')

    const staleCommit = await t.call('/emerald-store/commit-file', {
      documentId: created.json.value.documentId,
      baseRevision: 0,
      graph,
      title: 'a.ts',
      tags: []
    })
    expect(staleCommit.status).toBe(409)
    expect(staleCommit.json.refusal.name).toBe('ConflictError')
    const hash = validateGraph({ graph, correlationId: corr })
    if (!hash.ok) throw new Error('validate failed')
    const expectedMismatch = await t.call('/emerald-store/commit-file', {
      documentId: created.json.value.documentId,
      baseRevision: 1,
      graph,
      title: 'a.ts',
      tags: [],
      expectedGraphHash: '0'.repeat(64)
    })
    expect(expectedMismatch.json.refusal.name).toBe('ConflictError')

    const dry = await t.call('/emerald-store/commit-batch', {
      operations: [{ documentId: created.json.value.documentId, baseRevision: 1, graph, title: 'a.ts', tags: [] }],
      dryRun: true
    })
    expect(dry.status).toBe(200)
    expect(dry.json.value.commitTokens).toEqual([])
    const batch = await t.call('/emerald-store/commit-batch', {
      operations: [{ documentId: created.json.value.documentId, baseRevision: 1, graph, title: 'a.ts', tags: [] }]
    })
    expect(batch.status).toBe(200)
    expect(batch.json.value.results[0].revision).toBe(2)
    const tooManyOps = await t.call('/emerald-store/commit-batch', {
      operations: Array.from({ length: limitValue('MAX_CASCADE_FILES') + 1 }, (_, i) => ({ documentId: `d${i}`, baseRevision: 0, graph, title: 't', tags: [] }))
    })
    expect(tooManyOps.status).toBe(400)
    expect(tooManyOps.json.refusal.name).toBe('CascadeLimitExceeded')
  })

  it('supports review approval flows and rejects stale or conflicting approvals', async () => {
    const t = await makeBridge()
    const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
    const handle = open.json.value
    const graph = await parseGraph('export function newFile() { return 1; }\n', 'src/new.ts')
    const manifestRev = handle.revision
    const approve = await t.call('/emerald-store/approve-new-source-document', {
      reviewId: 'rev-0123456789abcdef',
      projectId: handle.projectId,
      path: 'src/new.ts',
      language: 'typescript',
      graph,
      title: 'new.ts',
      tags: [],
      manifestBaseRevision: manifestRev
    })
    expect(approve.status).toBe(200)
    expect(approve.json.value).toMatchObject({ revision: 1, manifestRevision: manifestRev + 1, status: 'created' })
    const files = await t.call('/emerald-store/list-files', { wikiId: handle.wikiId })
    expect(files.json.value.some((f: { path: string }) => f.path === 'src/new.ts')).toBe(true)
    const otherGraph = await parseGraph('export function other() { return 2; }\n', 'src/other.ts')
    const staleManifest = await t.call('/emerald-store/approve-new-source-document', {
      reviewId: 'rev-0123456789abcdef',
      projectId: handle.projectId,
      path: 'src/other.ts',
      language: 'typescript',
      graph: otherGraph,
      title: 'other.ts',
      tags: [],
      manifestBaseRevision: manifestRev
    })
    expect(staleManifest.json.refusal.name).toBe('ConflictError')
    const dupPath = await t.call('/emerald-store/approve-new-source-document', {
      reviewId: 'rev-0123456789abcdef',
      projectId: handle.projectId,
      path: 'src/new.ts',
      language: 'typescript',
      graph,
      title: 'new.ts',
      tags: [],
      manifestBaseRevision: manifestRev + 1
    })
    expect(dupPath.status).toBe(200)
    expect(dupPath.json.value.status).toBe('reconciled')

    const docId = approve.json.value.documentId
    const currentHash = validateGraph({ graph, correlationId: corr })
    if (!currentHash.ok) throw new Error('validate failed')
    const nextGraph = await parseGraph('export const b = 2;\n', 'src/new.ts')
    const nextHash = validateGraph({ graph: nextGraph, correlationId: corr })
    if (!nextHash.ok) throw new Error('validate failed')
    const staleBatch = await t.call('/emerald-store/approve-staged-batch', {
      reviewId: 'rev-0123456789abcdef',
      operations: [{ documentId: docId, baseRevision: 1, graph: nextGraph, title: 'new.ts', tags: [], expectedGraphHash: '0'.repeat(64) }]
    })
    expect(staleBatch.json.refusal.name).toBe('ConflictError')
    const freshBatch = await t.call('/emerald-store/approve-staged-batch', {
      reviewId: 'rev-0123456789abcdef',
      operations: [{ documentId: docId, baseRevision: 1, graph: nextGraph, title: 'new.ts', tags: [], expectedGraphHash: currentHash.value.graphHash }]
    })
    expect(freshBatch.status).toBe(200)
    expect(freshBatch.json.value.results[0].revision).toBe(2)
    t.engine.batchConflict = true
    const conflictBatch = await t.call('/emerald-store/approve-staged-batch', {
      reviewId: 'rev-0123456789abcdef',
      operations: [{ documentId: docId, baseRevision: 2, graph: nextGraph, title: 'new.ts', tags: [], expectedGraphHash: nextHash.value.graphHash }]
    })
    expect(conflictBatch.json.refusal.name).toBe('ConflictError')
  })

  it('supports facts, pending fact approval, query, derived documents, and changes', async () => {
    const t = await makeBridge()
    const open = await t.call('/emerald-store/open-project', { name: 'Emerald' })
    const handle = open.json.value
    const created = await t.call('/emerald-store/create-source-document', { wikiId: handle.wikiId, projectId: handle.projectId, path: 'src/a.ts' })
    const docId = created.json.value.documentId
    const factBody = {
      wikiId: handle.wikiId,
      documentId: docId,
      factKey: 'fact-1',
      value: 'value-1',
      citations: [{ documentId: docId }]
    }
    const fact = await t.call('/emerald-store/create-fact', factBody, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(fact.status).toBe(200)
    expect(fact.json.value.factKey).toBe('fact-1')
    const dup = await t.call('/emerald-store/create-fact', factBody, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(dup.json.refusal.name).toBe('ConflictError')
    const badCite = await t.call('/emerald-store/create-fact', { ...factBody, factKey: 'fact-2', citations: [{ documentId: 'missing' }] }, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(badCite.json.refusal.name).toBe('InvalidArgument')
    const badNode = await t.call('/emerald-store/create-fact', { ...factBody, factKey: 'fact-2b', citations: [{ documentId: docId, nodeId: 'b:999' }] }, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(badNode.json.refusal.name).toBe('InvalidArgument')
    const facts = await t.call('/emerald-store/facts', { wikiId: handle.wikiId, prefix: 'fact-' }, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(facts.json.value.length).toBe(1)
    const pendingFact = await t.call('/emerald-store/approve-pending-fact', {
      reviewId: 'rev-0123456789abcdef',
      ...factBody,
      factKey: 'fact-3'
    }, { roles: ['admin'] })
    expect(pendingFact.status).toBe(200)
    expect(pendingFact.json.value.factKey).toBe('fact-3')
    const query = await t.call('/emerald-store/query', { query: 'find', mode: 'hybrid', topK: 5 }, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(query.json.value.hits.length).toBe(1)
    const vec = await t.call('/emerald-store/query', { query: 'vector-unavailable', mode: 'vector', topK: 5 }, { module: 'emerald-intelligence', roles: ['admin'] })
    expect(vec.status).toBe(503)
    expect(vec.json.refusal.name).toBe('ProviderUnavailable')

    const payload = canonicalJsonString({ tests: [{ id: 't1', count: 1 }] })
    const derived = await t.call('/emerald-store/derived-documents/write', {
      wikiId: handle.wikiId,
      documentType: 'test-run',
      title: 'run-1',
      tags: ['debug'],
      payload
    }, { module: 'emerald-tests', roles: ['admin'] })
    expect(derived.status).toBe(200)
    expect(derived.json.value.payloadSha256).toMatch(/^[0-9a-f]{64}$/)
    const read = await t.call('/emerald-store/derived-documents/read', { wikiId: handle.wikiId, documentType: 'test-run', tags: ['debug'] }, { module: 'emerald-tests', roles: ['admin'] })
    expect(read.json.value.items.length).toBe(1)
    expect(read.json.value.items[0].payload).toBe(payload)
    const badTag = await t.call('/emerald-store/derived-documents/write', { wikiId: handle.wikiId, documentType: 'test-run', title: 'x', tags: ['emerald:project:x'], payload }, { module: 'emerald-tests', roles: ['admin'] })
    expect(badTag.json.refusal.name).toBe('InvalidArgument')
    t.engine.changesFixture = { cursor: '5', events: [{ kind: 'updated', documentId: docId, revision: 1 }] }
    const changes = await t.call('/emerald-store/changes', { cursor: '4', limit: 10 })
    expect(changes.json.value.events.length).toBe(1)
  })

  it('enforces bridge auth negatives, route authority matrix, body overrides and logging', async () => {
    const t = await makeBridge()
    const missing = await fetch(`${t.url}/emerald-store/health`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(missing.status).toBe(401)
    const goodTok = capabilityToken({})
    const badSig = await t.call('/emerald-store/health', {}, { token: goodTok.slice(0, -1) + (goodTok.endsWith('A') ? 'B' : 'A') })
    expect(badSig.status).toBe(401)
    const wrongAud = await t.call('/emerald-store/health', {}, { token: capabilityToken({ aud: 'wrong' }) })
    expect(wrongAud.status).toBe(401)
    const wrongMod = await t.call('/emerald-store/health', {}, { token: capabilityToken({ module: 'emerald-editor' }), module: 'emerald-intelligence' })
    expect(wrongMod.status).toBe(401)
    const guestMutation = await t.call('/emerald-store/commit-file', { documentId: 'doc-1', baseRevision: 0, graph: {}, title: 'x', tags: [] }, { roles: ['guest'] })
    expect(guestMutation.status).toBe(401)
    const reviewWrongRole = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'rev-0123456789abcdef', operations: [] }, { roles: ['user'] })
    expect(reviewWrongRole.status).toBe(401)
    const unknownField = await t.call('/emerald-store/list-projects', { caller: 'operator' })
    expect(unknownField.status).toBe(400)
    expect(unknownField.json.refusal.name).toBe('UnknownField')
    const reviewMeta = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'rev-0123456789abcdef', operations: [], comment: 'hi' })
    expect(reviewMeta.json.refusal.name).toBe('UnknownField')
    const badReviewId = await t.call('/emerald-store/approve-staged-batch', { reviewId: 'bad', operations: [] })
    expect(badReviewId.json.refusal.name).toBe('InvalidArgument')
    expect(t.sink.some((r) => r.subsystem === 'gnosis-store' && r.refusal === 'Unauthenticated')).toBe(true)
    expect(t.sink.every((r) => !JSON.stringify(r).includes('Bearer'))).toBe(true)
    const getMethod = await fetch(`${t.url}/emerald-store/health`, { method: 'GET' })
    expect(getMethod.status).toBe(405)
  })

  it('handles authenticated control channel, key rotation, revocation and policy update', async () => {
    const t = await makeBridge()
    const before = await t.controlCall({ seq: 1, op: 'retireKey', kid: 'host-1' })
    expect(before.status).toBe(401)
    expect(before.nonce).toBeTruthy()
    const controlAuthToken = signToken(
      { alg: 'Ed25519', kid: 'control-1' },
      { v: 1, typ: 'control', aud: 'provident-control', scope: 'service-control', sub: 'host', connNonce: before.nonce!, iat: nowMs, exp: nowMs + 300000, jti: randomBytes(16).toString('hex'), kid: 'control-1' },
      controlKeys.privateKey
    )
    const auth = await t.controlCall({ seq: 1, op: 'controlAuth', capability: controlAuthToken })
    expect(auth.status).toBe(200)
    expect(auth.json.value).toEqual({ seq: 1, applied: true })
    const provision = await t.controlCall({ seq: 2, op: 'provisionKey', kid: 'host-2', alg: 'Ed25519', publicKey: host2PublicPem, notBefore: '2026-01-01T00:00:00Z' })
    expect(provision.json.value).toEqual({ seq: 2, applied: true })
    const newKeyHealth = await t.call('/emerald-store/health', {}, { token: capabilityToken({ kid: 'host-2' }, host2Keys.privateKey) })
    expect(newKeyHealth.status).toBe(200)
    const retire = await t.controlCall({ seq: 3, op: 'retireKey', kid: 'host-2' })
    expect(retire.json.value).toEqual({ seq: 3, applied: true })
    const retiredHealth = await t.call('/emerald-store/health', {}, { token: capabilityToken({ kid: 'host-2' }, host2Keys.privateKey) })
    expect(retiredHealth.status).toBe(401)
    const revoke = await t.controlCall({ seq: 4, op: 'revoke', subject: { kind: 'principal', value: 'principal-admin' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T01:00:00Z' })
    expect(revoke.json.value).toEqual({ seq: 4, applied: true })
    const revoked = await t.call('/emerald-store/health', {}, { token: capabilityToken({ kid: 'host-1' }) })
    expect(revoked.status).toBe(401)
    const dup = await t.controlCall({ seq: 4, op: 'revoke', subject: { kind: 'principal', value: 'principal-admin' }, at: '2026-01-01T00:00:00Z', retainUntil: '2026-01-01T01:00:00Z' })
    expect(dup.json.value).toEqual({ seq: 4, applied: true })
    const mismatchDup = await t.controlCall({ seq: 4, op: 'retireKey', kid: 'host-1' })
    expect(mismatchDup.status).toBe(400)
    const digest = computePolicyDigest({ ...policy, allowedModules: [...policy.allowedModules].sort() }, { correlationId: corr })
    if (!digest.ok) throw new Error('digest failed')
    const policyUpdate = await t.controlCall({ seq: 5, op: 'policyUpdate', policyDigest: digest.value, audience: policy.audience, scope: policy.scope, allowedModules: [...policy.allowedModules].sort(), keyIdRef: policy.keyIdRef })
    expect(policyUpdate.status).toBe(200)
    const badPolicy = await t.controlCall({ seq: 5, op: 'policyUpdate', policyDigest: '0'.repeat(64), audience: policy.audience, scope: policy.scope, allowedModules: [...policy.allowedModules].sort(), keyIdRef: policy.keyIdRef })
    expect(badPolicy.json.refusal.name).toBe('ApprovalRequired')
    // A fresh connection is unauthenticated and cannot run control ops without controlAuth.
    const freshUnauth = await t.controlCallNew({ seq: 1, op: 'provisionKey', kid: 'host-9', alg: 'Ed25519', publicKey: host2PublicPem, notBefore: '2026-01-01T00:00:00Z' })
    expect(freshUnauth.status).toBe(401)
    // Reconnect: challenge nonce on a new connection, authenticate there, then replay the same token on another connection.
    const session = t.controlSession()
    try {
      const challenge2 = await session.call({ seq: 1, op: 'retireKey', kid: 'host-1' })
      expect(challenge2.status).toBe(401)
      const replayToken = signToken(
        { alg: 'Ed25519', kid: 'control-1' },
        { v: 1, typ: 'control', aud: 'provident-control', scope: 'service-control', sub: 'host', connNonce: challenge2.nonce!, iat: nowMs, exp: nowMs + 300000, jti: randomBytes(16).toString('hex'), kid: 'control-1' },
        controlKeys.privateKey
      )
      const auth2 = await session.call({ seq: 1, op: 'controlAuth', capability: replayToken })
      expect(auth2.status).toBe(200)
      const replay = await t.controlCallNew({ seq: 1, op: 'controlAuth', capability: replayToken })
      expect(replay.status).toBe(401)
      const replayOp = await session.call({ seq: 2, op: 'retireKey', kid: 'host-1' })
      expect(replayOp.status).toBe(200)
    } finally {
      session.close()
    }
    const oversized = await t.controlCall('x'.repeat(limitValue('MAX_CONTROL_MESSAGE_BYTES') + 1))
    expect(oversized.status).toBe(413)
  })

  it('drives the bridge through GnosisCodeStore with validation before transport', async () => {
    const t = await makeBridge()
    const sinkRecords: LogRecord[] = []
    const sink = { write: (r: LogRecord) => { sinkRecords.push(r) } }
    const client = createHttpBridgeClient({ baseUrl: t.url, headers: () => ({
      authorization: `Bearer ${capabilityToken({ module: 'emerald-editor' })}`,
      'x-provident-module': 'emerald-editor'
    }) })
    // For intelligence operations use a dedicated client module
    const intelClient = createHttpBridgeClient({ baseUrl: t.url, headers: () => ({
      authorization: `Bearer ${capabilityToken({ module: 'emerald-intelligence' })}`,
      'x-provident-module': 'emerald-intelligence'
    }) })
    const store = new GnosisCodeStore({ bridge: client, clock, sink })
    const open = await store.openProject({ name: 'Emerald', correlationId: corr })
    expect(open.ok).toBe(true)
    if (!open.ok) return
    const wikiId = open.value.wikiId
    const files = await store.listFiles({ wikiId, correlationId: corr })
    expect(files).toEqual({ ok: true, value: [] })
    const graph = await parseGraph('export const z = 3;\n', 'src/z.ts')
    const created = await store.createSourceDocument({ wikiId, projectId: open.value.projectId, path: 'src/z.ts', correlationId: corr })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const commit = await store.commitFile({ documentId: created.value.documentId, baseRevision: 0, graph, title: 'z.ts', tags: [], correlationId: corr })
    expect(commit.ok).toBe(true)
    const badBatch = await store.commitBatch({ operations: Array.from({ length: limitValue('MAX_CASCADE_FILES') + 1 }, (_, i) => ({ documentId: `d${i}`, baseRevision: 0, graph, title: 't', tags: [] })), correlationId: corr })
    expect(badBatch.ok).toBe(false)
    if (!badBatch.ok) expect(badBatch.refusal.name).toBe('CascadeLimitExceeded')
    const intelStore = new GnosisCodeStore({ bridge: intelClient, clock, sink })
    const fact = await intelStore.createFact({ wikiId, documentId: created.value.documentId, factKey: 'k', value: 'v', citations: [{ documentId: created.value.documentId }], authorship: 'Operator', correlationId: corr })
    expect(fact.ok).toBe(true)
    const badFact = await intelStore.createFact({ wikiId, documentId: created.value.documentId, factKey: 'k2', value: 'v', citations: [], authorship: 'Operator', correlationId: corr })
    expect(badFact.ok).toBe(false)
    if (!badFact.ok) expect(badFact.refusal.name).toBe('InvalidArgument')
    const missingDoc = await store.commitFile({ documentId: 'doc-missing', baseRevision: 0, graph, title: 'z.ts', tags: [], correlationId: corr })
    expect(missingDoc.ok).toBe(false)
    expect(sinkRecords.length).toBeGreaterThan(0)
    void emitRefusal
    void validateGraph
  })
})
