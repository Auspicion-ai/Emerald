import http from 'node:http'
const port = Number(process.argv[2] || 0)
const token = 'fixture-engine-token-0123456789'
const server = http.createServer((req, res) => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: { code: 'unauthenticated' } }))
    return
  }
  const url = req.url || ''
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.method === 'GET' && url.startsWith('/wikis')) res.end(JSON.stringify({ ok: true, value: [{ id: 'wiki-1', name: 'emerald:prj-1' }] }))
    else if (req.method === 'GET' && url.startsWith('/ontology')) res.end(JSON.stringify({ ok: true, value: { types: [], properties: [], constraints: [] } }))
    else if (req.method === 'POST' && url.startsWith('/ontology')) res.end(JSON.stringify({ ok: true, value: { applied: true } }))
    else res.end(JSON.stringify({ ok: true, value: {} }))
  })
})
server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  process.stdout.write('fake gnosis engine log line\n')
  process.stdout.write(`GNOSIS_HANDSHAKE ${JSON.stringify({ token })}\n`)
})
process.on('SIGTERM', () => server.close(() => process.exit(0)))
