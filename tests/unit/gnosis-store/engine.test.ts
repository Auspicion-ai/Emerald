import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { createHttpGnosisEngine } from '../../../src/gnosis/engine.js'
import { corr } from './helpers.js'

interface Captured { method: string; url: string; auth: string | undefined; correlation: string | undefined; body: unknown }

async function makeServer() {
  const captured: Captured[] = []
  let mode = 'ok'
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const url = req.url ?? ''
      let body: unknown = null
      if (raw.length > 0) { try { body = JSON.parse(raw) } catch { body = raw } }
      captured.push({ method: req.method ?? '', url, auth: req.headers.authorization, correlation: typeof req.headers['x-provident-correlation'] === 'string' ? req.headers['x-provident-correlation'] : undefined, body })
      if (url.startsWith('/changes')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write('event: change\ndata: {"cursor":"6","events":[{"kind":"updated","documentId":"doc-1","revision":2}]}\n\n')
        res.write('event: unknown-frame\ndata: {"ignored":true}\n\n')
        res.write('event: change\ndata: {"cursor":"7","events":[{"kind":"created","documentId":"doc-2","revision":1}]}\n\n')
        res.end()
        return
      }
      if (mode === 'redirect') { res.writeHead(302, { location: 'http://example.invalid' }); res.end(); return }
      if (mode === '401') { res.writeHead(401, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'unauthenticated' } })); return }
      if (mode === 'conflict') { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'conflict' } })); return }
      if (mode === 'unavailable') { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'engine_unavailable' } })); return }
      if (mode === 'vector') { res.writeHead(503, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'vector_index_unavailable' } })); return }
      if (mode === 'malformed') { res.writeHead(200); res.end('not json'); return }
      if (mode === 'oversize') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, value: 'x'.repeat(2000) })); return }
      if (mode === 'slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"value":[]}') }, 3000); return }
      if (url === '/documents/missing') { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'not_found' } })); return }
      if (url.startsWith('/wikis/missing/facts')) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'not_found' } })); return }
      if (url.startsWith('/wikis/w/facts/missing')) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: { code: 'not_found' } })); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      if (url.startsWith('/wikis') && req.method === 'GET') res.end(JSON.stringify({ ok: true, value: [{ id: 'w', name: 'emerald:prj-abc' }] }))
      else if (url.startsWith('/documents') && req.method === 'GET') res.end(JSON.stringify({ ok: true, value: [] }))
      else res.end(JSON.stringify({ ok: true, value: { applied: true } }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    captured,
    baseUrl: `http://127.0.0.1:${port}`,
    setMode(m: string) { mode = m },
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}

describe('gnosis-store HTTP engine adapter', () => {
  it('sends bearer auth and provenance, maps errors contextually, bounds responses, and refuses redirects', async () => {
    const s = await makeServer()
    try {
      const engine = createHttpGnosisEngine({ baseUrl: s.baseUrl, token: 'engine-secret-token', timeoutMs: 2500, maxResponseBytes: 1000 })
      const wikis = await engine.listWikis({ correlationId: corr })
      expect(wikis.ok).toBe(true)
      expect(s.captured[0]!.auth).toBe('Bearer engine-secret-token')
      expect(s.captured[0]!.correlation).toBe(corr)
      // provenance on create/update and batch
      await engine.createDocument({ wikiId: 'w', title: 't', tags: ['x'], caller: 'principal-admin', authorship: 'Operator' }, { correlationId: corr })
      const createBody = s.captured[s.captured.length - 1]!.body as Record<string, unknown>
      expect(createBody).toMatchObject({ wikiId: 'w', title: 't', tags: ['x'], caller: 'principal-admin', authorship: 'Operator' })
      await engine.updateDocument({ documentId: 'd1', baseRevision: 0, graph: { nodes: [], edges: [] }, title: 't', tags: [], caller: 'principal-admin', authorship: 'Operator' }, { correlationId: corr })
      const updateBody = s.captured[s.captured.length - 1]!.body as Record<string, unknown>
      expect(updateBody).toMatchObject({ base_revision: 0, caller: 'principal-admin', authorship: 'Operator' })
      await engine.batch({ operations: [], atomic: true, dryRun: false, caller: 'principal-admin', authorship: 'Operator' }, { correlationId: corr })
      const batchBody = s.captured[s.captured.length - 1]!.body as { payload: Record<string, unknown> }
      expect(batchBody.payload).toMatchObject({ caller: 'principal-admin', authorship: 'Operator', atomic: true, dryRun: false })

      // 404 context mapping
      const missingDoc = await engine.getDocument('missing', { correlationId: corr })
      expect(!missingDoc.ok && missingDoc.refusal.name).toBe('DocumentNotFound')
      const missingFacts = await engine.readFacts('missing', { limit: 5 }, { correlationId: corr })
      expect(!missingFacts.ok && missingFacts.refusal.name).toBe('WikiNotFound')
      const missingFact = await engine.readFacts('w', { factKey: 'missing', limit: 5 }, { correlationId: corr })
      expect(!missingFact.ok && missingFact.refusal.name).toBe('DocumentNotFound')

      s.setMode('401')
      const unauth = await engine.listWikis({ correlationId: corr })
      expect(!unauth.ok && unauth.refusal.name).toBe('Unauthenticated')
      s.setMode('conflict')
      const conflict = await engine.listWikis({ correlationId: corr })
      expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
      s.setMode('unavailable')
      const unavailable = await engine.listWikis({ correlationId: corr })
      expect(!unavailable.ok && unavailable.refusal.name).toBe('EngineUnavailable')
      s.setMode('vector')
      const vector = await engine.query({ query: 'q', mode: 'vector', topK: 3 }, { correlationId: corr })
      expect(!vector.ok && vector.refusal.name).toBe('ProviderUnavailable')
      s.setMode('malformed')
      const malformed = await engine.listWikis({ correlationId: corr })
      expect(!malformed.ok && malformed.refusal.name).toBe('EngineError')
      s.setMode('redirect')
      const redirect = await engine.listWikis({ correlationId: corr })
      expect(!redirect.ok && redirect.refusal.name).toBe('EngineError')
      s.setMode('oversize')
      const oversize = await engine.listWikis({ correlationId: corr })
      expect(!oversize.ok && oversize.refusal.name).toBe('EngineError')
      s.setMode('slow')
      const timeout = await engine.listWikis({ correlationId: corr })
      expect(!timeout.ok && timeout.refusal.name).toBe('EngineUnavailable')
      // Trailing-slash loopback origin is normalized; path/credentials origins are refused.
      s.setMode('ok')
      const slashEngine = createHttpGnosisEngine({ baseUrl: `${s.baseUrl}/`, token: 'engine-secret-token' })
      expect((await slashEngine.listWikis({ correlationId: corr })).ok).toBe(true)
      const pathEngine = createHttpGnosisEngine({ baseUrl: `${s.baseUrl}/evil`, token: 'engine-secret-token' })
      const pathRes = await pathEngine.listWikis({ correlationId: corr })
      expect(!pathRes.ok && pathRes.refusal.name).toBe('InvalidArgument')
      const credEngine = createHttpGnosisEngine({ baseUrl: s.baseUrl.replace('http://', 'http://user:pass@'), token: 'engine-secret-token' })
      const credRes = await credEngine.listWikis({ correlationId: corr })
      expect(!credRes.ok && credRes.refusal.name).toBe('InvalidArgument')
    } finally {
      await s.close()
    }
  })

  it('reads SSE /changes frames with the bearer header and ignores unknown frames', async () => {
    const s = await makeServer()
    try {
      const engine = createHttpGnosisEngine({ baseUrl: s.baseUrl, token: 'engine-secret-token' })
      const out = await engine.changes({ cursor: '5', limit: 10 }, { correlationId: corr })
      expect(out.ok).toBe(true)
      if (out.ok) {
        expect(out.value.cursor).toBe('7')
        expect(out.value.events).toEqual([
          { kind: 'updated', documentId: 'doc-1', revision: 2 },
          { kind: 'created', documentId: 'doc-2', revision: 1 }
        ])
        expect(out.value.unknownFrames).toBe(1)
      }
      const cap = s.captured[s.captured.length - 1]!
      expect(cap.auth).toBe('Bearer engine-secret-token')
      expect(cap.url).toContain('since=5')
    } finally {
      await s.close()
    }
  })
})
