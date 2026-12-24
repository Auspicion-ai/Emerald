#!/usr/bin/env node
// Deterministic design-corpus lint for Emerald. No network, no code generation beyond reading canonical JSON.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'

const FREEZE = process.argv.includes('--freeze')
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const STRATA = join(ROOT, 'strata')
const CANON = join(STRATA, 'canonical')
const GEN = join(CANON, 'generated')

const errors = []
const warnings = []
const err = (msg) => errors.push(msg)
const warn = (msg) => warnings.push(msg)

const json = (name) => {
  const p = join(CANON, name)
  if (!existsSync(p)) { err(`canonical missing: ${name}`); return null }
  try { return JSON.parse(readFileSync(p, 'utf8')) } catch (e) { err(`canonical invalid JSON ${name}: ${e.message}`); return null }
}

const contracts = json('contracts.json')
const refusals = json('refusals.json')
const limits = json('limits.json')
const layout = json('layout.json')
const faults = json('faults.json')
const tokens = json('tokens.json')
const attack = json('attack-vectors.json')
if (!contracts || !refusals || !limits || !layout || !faults || !tokens || !attack) finish()

function finish() {
  for (const w of warnings) console.warn(`warn: ${w}`)
  for (const e of errors) console.error(`error: ${e}`)
  console.log(`docs-lint: ${errors.length} error(s), ${warnings.length} warning(s)`)
  process.exit(errors.length ? 1 : 0)
}

// --- canonical uniqueness and shape ---
function unique(rows, key, label) {
  const seen = new Set()
  for (const row of rows) {
    const v = row[key]
    if (typeof v !== 'string' || v === '') { err(`${label}: missing ${key}`); continue }
    if (seen.has(v)) err(`${label}: duplicate ${key} ${v}`)
    seen.add(v)
  }
  return seen
}
const refusalNames = unique(refusals.refusals, 'name', 'refusals')
const limitKeys = new Set(limits.limits.map((l) => l.key))
for (const l of limits.limits) {
  if (l.key !== undefined && !/^[A-Z][A-Z0-9_]+$/.test(l.key)) err(`limits: bad key ${l.key}`)
  if (!(typeof l.value === 'number' && Number.isFinite(l.value) && l.value > 0)) err(`limits: ${l.key} must have positive finite value`)
}
const avIds = unique(attack.vectors, 'id', 'attack-vectors')
for (const id of avIds) if (!/^AV-[0-9]{2}$/.test(id)) err(`attack-vectors: bad id ${id}`)
const batteryIds = unique(attack.batteries, 'id', 'batteries')
for (const id of batteryIds) if (!/^ATK-E2E-[0-9]{2}$/.test(id)) err(`batteries: bad id ${id}`)
unique(faults.faults, 'id', 'faults')
unique(layout.panes, 'id', 'panes')
unique(layout.stageTemplates, 'key', 'stageTemplates')
unique(contracts.toolCatalog, 'name', 'toolCatalog')
const toolNames = new Set(contracts.toolCatalog.map((t) => t.name))
for (const a of layout.uiActions) if (!toolNames.has(a.tool)) err(`layout: uiAction ${a.action} names unknown tool ${a.tool}`)
for (const t of contracts.toolCatalog) if (t.uiAction && !layout.uiActions.some((a) => a.action === t.uiAction && a.tool === t.name)) err(`contracts: tool ${t.name} uiAction ${t.uiAction} absent or mismatched in layout`)

// --- reviewPolicy canonical cross-checks ---
if (contracts.reviewPolicy) {
  const rp = contracts.reviewPolicy
  if (rp.queuePane && !layout.panes.some((p) => p.id === rp.queuePane.id)) err(`reviewPolicy queuePane ${rp.queuePane.id} absent from layout.panes`)
  for (const tool of rp.gatedTools ?? []) {
    const row = contracts.toolCatalog.find((t) => t.name === tool)
    if (!row) err(`reviewPolicy gatedTool ${tool} absent from toolCatalog`)
    else if (!row.mutates) err(`reviewPolicy gatedTool ${tool} is not mutates:true`)
  }
  for (const tool of rp.reviewActions?.tools ?? []) if (!toolNames.has(tool)) err(`reviewPolicy review tool ${tool} absent from toolCatalog`)
  for (const limit of rp.pendingStore?.limits ?? []) if (!limitKeys.has(limit)) err(`reviewPolicy pendingStore limit ${limit} absent from limits`)
  if (rp.commentPolicy && !limitKeys.has(rp.commentPolicy.maxCharsKey)) err(`reviewPolicy comment limit ${rp.commentPolicy.maxCharsKey} absent from limits`)
}
// --- service authorization matrix / authorship table checks ---
if (contracts.serviceAuthorization) {
  const storeOps = new Set((contracts.providerPorts.find((p) => p.port === 'CodeStorePort')?.operations) ?? [])
  const sa = contracts.serviceAuthorization
  const mut = new Set(sa.mutatingOperations ?? [])
  const ro = new Set(sa.readOnlyOperations ?? [])
  for (const op of [...mut, ...ro]) if (!storeOps.has(op)) err(`serviceAuthorization operation ${op} absent from CodeStorePort`)
  for (const op of mut) if (ro.has(op)) err(`serviceAuthorization operation ${op} both mutating and read-only`)
  for (const [mod, ops] of Object.entries(sa.moduleOperations ?? {})) {
    if (!sa.allowedModules?.includes(mod)) err(`serviceAuthorization moduleOperations names non-allowlisted module ${mod}`)
    for (const op of ops) if (!mut.has(op) && !ro.has(op)) err(`serviceAuthorization ${mod} grants unclassified operation ${op}`)
  }
}
if (!Array.isArray(contracts.authorshipMapping) || contracts.authorshipMapping.length === 0) err('contracts: authorshipMapping missing')
// control-surface bodies must use MAX_CONTROL_MESSAGE_BYTES, never MAX_TOOL_ARG_BYTES
for (const f of [...walk(join(STRATA, 'L1')), ...walk(join(STRATA, 'L2'))]) {
  const txt = readFileSync(f, 'utf8')
  for (const line of txt.split('\n')) {
    if (/(control[- ](body|message)|control surface|control-surface)/i.test(line) && /MAX_TOOL_ARG_BYTES/.test(line) &&
        !/module route bodies remain|module route body/i.test(line)) {
      err(`${relative(ROOT, f)}: control-surface bound references MAX_TOOL_ARG_BYTES instead of MAX_CONTROL_MESSAGE_BYTES`)
    }
  }
}
if (Array.isArray(contracts.authorshipMapping)) {
  const rowLines = contracts.authorshipMapping.map((r) => `${r.kind}/${Array.isArray(r.roles) ? (r.roles.length ? r.roles.join('|') : '[]') : r.effectiveRole}/${r.transport}->${r.authorship}`)
  const uniqRows = [...new Set(rowLines)]
  for (const f of ['strata/L2/shared-contracts/interface.md', 'strata/L2/shared-contracts/L3/design.md']) {
    const txt = readFileSync(join(ROOT, f), 'utf8')
    for (const row of uniqRows) {
      if (!txt.includes(row)) err(`${f}: mapAuthorship comment missing canonical row ${row}`)
    }
  }
}
if (contracts.hostCapability?.mode !== 'host-capability') err('contracts: hostCapability mode must be host-capability')
if (contracts.hostCapability?.manifestRequestMember !== 'capabilities.services[].capability') err('contracts: hostCapability manifestRequestMember must be capabilities.services[].capability')
if (!String(contracts.hostCapability?.manifestRequestSchema ?? '').includes('{audience:string 1..128, scope:string 1..128, keyIdRef:string 1..128}')) err('contracts: hostCapability manifestRequestSchema missing closed capability request fields')
if (Array.isArray(contracts.authorshipMapping)) {
  const allowedRoles = new Set(['admin', 'user', 'guest'])
  for (const row of contracts.authorshipMapping) {
    if (!Array.isArray(row.roles)) err(`authorshipMapping: ${row.kind} row roles must be an array`)
    else {
      if (row.kind === 'agent' && row.roles.length !== 0) err('authorshipMapping: agent row roles must be empty')
      if (row.kind === 'human' && row.roles.length === 0) err('authorshipMapping: human row roles must be non-empty')
      for (const r of row.roles) if (!allowedRoles.has(r)) err(`authorshipMapping: invalid role ${r}`)
      if (new Set(row.roles).size !== row.roles.length) err('authorshipMapping: duplicate role in row')
    }
  }
}
// --- canonical shared capability/policy test vector self-check ---
{
  const tv = contracts.capabilityValidation?.sharedTestVectors
  if (!tv) err('contracts: capabilityValidation.sharedTestVectors missing')
  else {
    const canon = (o) => Array.isArray(o) ? `[${o.map(canon).join(',')}]` : (o && typeof o === 'object') ? `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}` : JSON.stringify(o)
    const hc = canon(tv.header), pc = canon(tv.payload), pol = canon(tv.policy)
    if (hc !== tv.headerCanonicalJson) err('sharedTestVectors: header canonical JSON mismatch')
    if (pc !== tv.payloadCanonicalJson) err('sharedTestVectors: payload canonical JSON mismatch')
    if (pol !== tv.policyCanonicalJson) err('sharedTestVectors: policy canonical JSON mismatch')
    const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url')
    if (b64(hc) !== tv.headerBase64url) err('sharedTestVectors: header base64url mismatch')
    if (b64(pc) !== tv.payloadBase64url) err('sharedTestVectors: payload base64url mismatch')
    if (`${tv.headerBase64url}.${tv.payloadBase64url}` !== tv.signingInput) err('sharedTestVectors: signingInput mismatch')
    if (`${tv.signingInput}.${tv.signatureBase64url}` !== tv.token) err('sharedTestVectors: token mismatch')
    if (createHash('sha256').update(pol, 'utf8').digest('hex') !== tv.policyDigest) err('sharedTestVectors: policyDigest mismatch')
    try {
      const key = createPublicKey(tv.verificationPublicKeyPem)
      const ok = cryptoVerify(null, Buffer.from(tv.signingInput, 'utf8'), key, Buffer.from(tv.signatureBase64url, 'base64url'))
      if (!ok) err('sharedTestVectors: Ed25519 signature verification failed')
    } catch (e) { err(`sharedTestVectors: public key/signature invalid: ${e.message}`) }
  }
}
for (const f of [...walk(join(STRATA, 'L1')), ...walk(join(STRATA, 'L2'))]) {
  const docText = readFileSync(f, 'utf8')
  if (/clock invalid time predicates|exp past beyond 30s|exp past or `exp-iat` >300s|beyond the 30s tolerance|abs\(now-iat\) <= 30s/i.test(docText)) {
    err(`${relative(ROOT, f)}: stale time-predicate wording; cite canonical capabilityValidation.timePredicates`)
  }
}
const docTypes = contracts.codeGraph?.documentTypes ?? []
if (new Set(docTypes).size !== docTypes.length) err('contracts: duplicate codeGraph.documentTypes')

// --- canonical views exist and are fresh (read-only generator check) ---
for (const name of ['contracts', 'refusals', 'limits', 'layout', 'faults', 'tokens', 'attack-vectors']) {
  if (!existsSync(join(GEN, `${name}.md`))) err(`generated view missing: ${name}.md (run docs-generate)`)
}
try {
  execFileSync(process.execPath, [join(STRATA, 'tools', 'docs-generate.mjs'), '--check'], { encoding: 'utf8', stdio: 'pipe' })
} catch (e) {
  err(`generated canonical views or injected blocks are stale: run docs-generate (${String(e.stdout || e.stderr || e.message).trim().slice(0, 500)})`)
}

// --- canonical provider operations must appear in the shared-contracts public surface ---
const sharedText = existsSync(join(STRATA, 'L2', 'shared-contracts', 'interface.md')) ? readFileSync(join(STRATA, 'L2', 'shared-contracts', 'interface.md'), 'utf8') : ''
const sharedDesign = existsSync(join(STRATA, 'L2', 'shared-contracts', 'L3', 'design.md')) ? readFileSync(join(STRATA, 'L2', 'shared-contracts', 'L3', 'design.md'), 'utf8') : ''
const sharedStoreDesign = sharedDesign
for (const p of contracts.providerPorts) {
  for (const op of p.operations) {
    if (!sharedText.includes(`${op}(`)) err(`shared-contracts interface does not declare canonical port operation ${p.port}.${op}`)
    if (p.port === 'CodeStorePort' && !sharedStoreDesign.includes(`${op}(`)) err(`shared-contracts L3 design does not declare CodeStorePort.${op}`)
  }
}

// --- required corpus files ---
const L1_FILES = [
  'implementation-plan.md', 'module-map.md', 'e2e-test-plan.md',
  'attack-surface-analysis.md', 'oracle-and-exceptions.md', 'L3-authoring-guide.md',
]
for (const f of L1_FILES) if (!existsSync(join(STRATA, 'L1', f))) err(`L1 missing: ${f}`)
const subdivisions = [
  ['shared-contracts', 'SC'], ['gnosis-store', 'GS'], ['code-graph', 'CG'], ['editor-ui', 'EU'],
  ['refactor-cascade', 'RC'], ['ai-tooling', 'AI'], ['test-instrumentation', 'TI'],
  ['mcp-contract', 'MC'], ['oracle-harness', 'OH'], ['git-management', 'GM'],
]
const blockBegin = '<!-- BEGIN GENERATED CANONICAL REFERENCE -->'
const blockEnd = '<!-- END GENERATED CANONICAL REFERENCE -->'

function walk(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) out.push(...walk(p))
    else if (name.endsWith('.md')) out.push(p)
  }
  return out
}

// Generated reference block must be present on every L1/L2/L3 document, exactly once.
for (const dir of [join(STRATA, 'L1'), join(STRATA, 'L2')]) {
  for (const f of walk(dir)) {
    const text = readFileSync(f, 'utf8')
    const b = text.split(blockBegin).length - 1
    const e = text.split(blockEnd).length - 1
    if (b !== 1 || e !== 1) err(`${relative(ROOT, f)}: generated reference block count ${b}/${e}`)
  }
}

// --- per-subdivision required docs, case IDs, AV references ---
const forbiddenWildcard = /\b(?:any|anything|wildcard)\b/i
const allIt = new Map()
const allUt = new Map()

for (const [sub, prefix] of subdivisions) {
  const base = join(STRATA, 'L2', sub)
  const required = ['interface.md', 'detailed-plan.md', 'integration-cases.md', 'L3/design.md', 'L3/unit-tests.md', 'L3/attack-surface.md']
  for (const rel of required) if (!existsSync(join(base, rel))) err(`L2/${sub} missing: ${rel}`)

  const itPath = join(base, 'integration-cases.md')
  if (existsSync(itPath)) {
    const text = readFileSync(itPath, 'utf8')
    const ids = [...text.matchAll(new RegExp(`\\b${prefix}-IT-[0-9]{2}\\b`, 'g'))].map((m) => m[0])
    const uniq = [...new Set(ids)].sort()
    if (uniq.length === 0) err(`L2/${sub}/integration-cases.md: no ${prefix}-IT-nn cases found`)
    for (const id of uniq) {
      if (allIt.has(id)) err(`duplicate integration case ${id} in ${sub} and ${allIt.get(id)}`)
      allIt.set(id, sub)
    }
    // Every row that looks like a case row must have an AV reference or explicit N/A, and an expected outcome.
    for (const line of text.split('\n')) {
      if (!line.trim().startsWith('|')) continue
      if (!line.includes(`${prefix}-IT-`)) continue
      const cells = line.split('|').slice(1, -1).map((c) => c.trim())
      if (cells.length < 7) err(`L2/${sub}/integration-cases.md: case row has fewer than 7 columns: ${line.slice(0, 90)}`)
      if (cells[2] === '' || cells[3] === '') err(`L2/${sub}/integration-cases.md: case row missing steps or expected outcome: ${cells[0]}`)
      if (cells[4] === '') err(`L2/${sub}/integration-cases.md: case row missing log assertion cell: ${cells[0]}`)
      if (cells[5] === '') err(`L2/${sub}/integration-cases.md: case row missing AV/Parity cell: ${cells[0]}`)
      const avs = [...line.matchAll(/\bAV-[0-9]{2}\b/g)].map((m) => m[0])
      for (const av of avs) if (!avIds.has(av)) err(`L2/${sub}/integration-cases.md: unknown vector ${av}`)
      if (!/N\/A/.test(line) && avs.length === 0) warn(`L2/${sub}/integration-cases.md: case row cites no AV vector: ${cells[0]}`)
    }
  }

  const utPath = join(base, 'L3', 'unit-tests.md')
  if (existsSync(utPath)) {
    const text = readFileSync(utPath, 'utf8')
    const ids = [...text.matchAll(new RegExp(`\\b${prefix}-UT-[0-9]{2}\\b`, 'g'))].map((m) => m[0])
    const uniq = [...new Set(ids)].sort()
    if (uniq.length === 0) err(`L2/${sub}/L3/unit-tests.md: no ${prefix}-UT-nn cases found`)
    for (const id of uniq) {
      if (allUt.has(id)) err(`duplicate unit case ${id} in ${sub} and ${allUt.get(id)}`)
      allUt.set(id, sub)
    }
    if (!/integration-test review/i.test(text)) err(`L2/${sub}/L3/unit-tests.md: missing Integration-test review section`)
    for (const line of text.split('\n')) {
      if (!line.trim().startsWith('|') || !line.includes(`${prefix}-UT-`)) continue
      const avs = [...line.matchAll(/\bAV-[0-9]{2}\b/g)].map((m) => m[0])
      for (const av of avs) if (!avIds.has(av)) err(`L2/${sub}/L3/unit-tests.md: unknown vector ${av}`)
    }
  }

  const asPath = join(base, 'L3', 'attack-surface.md')
  if (existsSync(asPath)) {
    const text = readFileSync(asPath, 'utf8')
    const avs = [...new Set([...text.matchAll(/\bAV-[0-9]{2}\b/g)].map((m) => m[0]))]
    if (avs.length === 0) err(`L2/${sub}/L3/attack-surface.md: maps no global AV vectors`)
    for (const av of avs) if (!avIds.has(av)) err(`L2/${sub}/L3/attack-surface.md: unknown vector ${av}`)
    const bats = [...new Set([...text.matchAll(/\bATK-E2E-[0-9]{2}\b/g)].map((m) => m[0]))]
    for (const b of bats) if (!batteryIds.has(b)) err(`L2/${sub}/L3/attack-surface.md: unknown battery ${b}`)
    if (!/REVIEW ONLY|accepted exception|No accepted exception/i.test(text)) warn(`L2/${sub}/L3/attack-surface.md: no accepted-exception statement`)
  }

  const designPath = join(base, 'L3', 'design.md')
  if (existsSync(designPath)) {
    const text = readFileSync(designPath, 'utf8')
    for (const needle of ['Outcome<', 'Validation order', 'log', 'AV-']) {
      if (!text.includes(needle)) warn(`L2/${sub}/L3/design.md: missing expected marker ${needle}`)
    }
  }
}

// --- unknown case IDs cited anywhere in L2 (recommendations for missing cases are allowed to name unregistered IDs) ---
for (const f of walk(join(STRATA, 'L2'))) {
  const lines = readFileSync(f, 'utf8').split('\n')
  for (const line of lines) {
    if (/Missing L2 recommendation|\badd\s+`?[A-Z]{2}-(?:IT|UT)-|recommend/i.test(line)) continue
    for (const m of line.matchAll(/\b([A-Z]{2})-(IT|UT)-([0-9]{2})\b/g)) {
      const id = m[0]
      const table = m[2] === 'IT' ? allIt : allUt
      if (!table.has(id)) err(`${relative(ROOT, f)}: references unregistered case ${id}`)
    }
  }
}

// --- retired tokens must not appear as live mechanisms ---
for (const t of tokens.retiredTokens) {
  for (const f of [...walk(join(STRATA, 'L1')), ...walk(join(STRATA, 'L2'))]) {
    const text = readFileSync(f, 'utf8')
    if (text.includes(t.token) && !/retired|forbidden|never|must not/i.test(text)) {
      warn(`${relative(ROOT, f)}: mentions retired token ${t.token} without a refusal context`)
    }
  }
}

// --- decision markers / contract contradictions ---
const pendingHits = []
for (const f of [...walk(join(STRATA, 'L1')), ...walk(join(STRATA, 'L2'))]) {
  if (relative(ROOT, f).includes('reviews/pass1-')) continue
  const text = readFileSync(f, 'utf8')
  for (const line of text.split('\n')) {
    if (/Pending architectural decision D-[0-9]{2}|Pending decision:? D-[0-9]{2}|Pending D-[0-9]{2}|pending ruling on D-[0-9]{2}/i.test(line)) {
      pendingHits.push(`${relative(ROOT, f)}: ${line.trim().slice(0, 110)}`)
    }
  }
}
for (const hit of pendingHits) {
  if (FREEZE) err(`pending decision marker present (freeze gate not met): ${hit}`)
  else warn(`pending decision marker present (freeze gate not met): ${hit}`)
}

// --- tool names, wildcard limits, and unregistered case abbreviations ---
const eventNames = new Set(contracts.events)
for (const f of [...walk(join(STRATA, 'L1')), ...walk(join(STRATA, 'L2'))]) {
  const text = readFileSync(f, 'utf8')
  for (const m of text.matchAll(/`(emerald\.[a-z][a-z0-9_.]*)`/g)) {
    if (m[1].includes('.') && m[1].split('.').length >= 3 && !toolNames.has(m[1]) && !eventNames.has(m[1])) {
      err(`${relative(ROOT, f)}: unknown catalog tool or event ${m[1]}`)
    }
  }
  if (/`MAX_[A-Z0-9_]+\*`/.test(text)) err(`${relative(ROOT, f)}: wildcard limit token is not canonical`)
  if (/\{bytes,\s*sha256,\s*lineCount\}/.test(text) || /CompiledExport \{[^}\n]*bytes/.test(text)) err(`${relative(ROOT, f)}: stale CompiledExport shape (must use text/sha256/lineCount/revision)`)
  if (/\battribution-index\b/.test(text)) err(`${relative(ROOT, f)}: stale attribution-index document type (attribution records are Gnosis facts)`)
  if (/see coordinator gap|coordinator gap note/i.test(text)) err(`${relative(ROOT, f)}: authoring residue (coordinator gap note) remains`)
  for (const m of text.matchAll(/(?<![A-Z]-)\b([A-Z]{2})-\d{2}(?:\/\d{2})+\b/g)) {
    // abbreviated citations such as SC-02/03 are not registered case IDs; prefixed IT/UT forms are allowed
    err(`${relative(ROOT, f)}: abbreviated case citation ${m[0]}`)
  }
}

// --- required sections and counts ---
for (const [name, rows] of [['refusals', refusals.refusals], ['limits', limits.limits]]) {
  if (!Array.isArray(rows) || rows.length === 0) err(`canonical ${name}: empty`)
}
if (contracts.codeGraph.schema !== 'emerald-code-graph/1') err('contracts: unexpected codeGraph schema')
if (contracts.foundation.host !== 'provident-electron') err('contracts: unexpected foundation host')
if (!faults.faults.some((f) => f.id === 'gnosis.request')) err('faults: missing gnosis.request')
for (const k of ['MAX_SOURCE_FILE_BYTES', 'MAX_BLOCK_DEPTH', 'MAX_CASCADE_FILES', 'MAX_EDITOR_VIEWPORT_LINES']) {
  if (!limitKeys.has(k)) err(`limits: missing ${k}`)
}
for (const r of ['ConflictError', 'UnresolvedReference', 'SchemaMismatch', 'EngineUnavailable', 'EngineError', 'GraphInvalid', 'CascadePlanStale']) {
  if (!refusalNames.has(r)) err(`refusals: missing ${r}`)
}

finish()
