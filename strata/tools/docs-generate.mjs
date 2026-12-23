#!/usr/bin/env node
// Deterministic canonical-view generator and reference-block injector for Emerald's design corpus.
// Canonical JSON is the single source. Generated markdown is never hand-edited.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const STRATA = join(ROOT, 'strata')
const CANON = join(STRATA, 'canonical')
const GEN = join(CANON, 'generated')

const CHECK = process.argv.includes('--check')
const pendingWrites = []
const readJson = (name) => JSON.parse(readFileSync(join(CANON, name), 'utf8'))
const contracts = readJson('contracts.json')
const refusals = readJson('refusals.json')
const limits = readJson('limits.json')
const layout = readJson('layout.json')
const faults = readJson('faults.json')
const tokens = readJson('tokens.json')
const attack = readJson('attack-vectors.json')

const esc = (v) => String(v).replaceAll('|', '\\|').replaceAll('\n', ' ')
const table = (headers, rows) => [
  `| ${headers.join(' | ')} |`,
  `| ${headers.map(() => '---').join(' | ')} |`,
  ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
].join('\n')

function writeGenerated(name, text) {
  const p = join(GEN, name)
  const next = text.endsWith('\n') ? text : text + '\n'
  const before = existsSync(p) ? readFileSync(p, 'utf8') : null
  if (before !== next) {
    if (CHECK) pendingWrites.push(relative(ROOT, p))
    else writeFileSync(p, next, 'utf8')
  }
}

writeGenerated('contracts.md', [
  '# Generated — contracts (do not edit)',
  '',
  'Source: `strata/canonical/contracts.json`. Regenerate with `node strata/tools/docs-generate.mjs`.',
  '',
  `- Code graph schema: \`${contracts.codeGraph.schema}\``,
  `- Foundation: \`${contracts.foundation.host}\` \`${contracts.foundation.hostRange}\`, renderer \`${contracts.foundation.renderer}\``,
  `- Gnosis service: \`${contracts.foundation.gnosisEndpoint}\` (methods ${contracts.foundation.gnosisMethods.join(', ')})`,
  `- Graph node types: ${contracts.codeGraph.nodeKinds.join(', ')} (Gnosis ontology types: ${contracts.codeGraph.gnosisOntology.nodeTypes.join(', ')})`,
  `- Graph relation types: ${contracts.codeGraph.relationTypes.join(', ')}`,
  `- AI permission tiers (ascending): ${contracts.aiTiers.order.join(' < ')}`,
  `- Provider ports: ${contracts.providerPorts.map((p) => `\`${p.port}\` → \`${p.provider}\``).join(', ')}`,
  '',
  '## Tool catalog',
  '',
  table(['Tool', 'Group', 'Mutates', 'UI action', 'Min AI tier'], contracts.toolCatalog.map((t) => [`\`${t.name}\``, t.group, t.mutates ? 'yes' : 'no', t.uiAction ? `\`${t.uiAction}\`` : '—', t.minAiTier ? `\`${t.minAiTier}\`` : '—'])),
  '',
  '## Gnosis write routes relied on',
  '',
  table(['Operation', 'Route'], [...Object.entries(contracts.gnosisWire.crud), ...Object.entries(contracts.gnosisWire.graphWrites), ...Object.entries(contracts.gnosisWire.reads)].map(([k, v]) => [`\`${k}\``, `\`${v}\``])),
  '',
  '## Events',
  '',
  contracts.events.map((e) => `- \`${e}\``).join('\n'),
  '',
  '## Review Required policy',
  '',
  `- Setting: \`${contracts.reviewPolicy.setting}\` (${contracts.reviewPolicy.designStatus}); origins ${contracts.reviewPolicy.appliesToOrigins.join(', ')}`,
  `- Queue pane: \`${contracts.reviewPolicy.queuePane.id}\`; filters: ${contracts.reviewPolicy.queuePane.filters.join(', ')}; bulk: ${contracts.reviewPolicy.queuePane.bulkActions.join(', ')}`,
  `- Review tools (human window admin / Emerald Operator authority only): ${contracts.reviewPolicy.reviewActions.tools.join(', ')}; MCP exposed: ${contracts.reviewPolicy.reviewActions.mcpExposed}`,
  `- Comment max: \`${contracts.reviewPolicy.commentPolicy.maxCharsKey}\`; pending limits: ${contracts.reviewPolicy.pendingStore.limits.join(', ')}`,
].join('\n'))

writeGenerated('refusals.md', [
  '# Generated — refusals (do not edit)',
  '',
  'Source: `strata/canonical/refusals.json`.',
  '',
  table(['Name', 'Class', 'Log level', 'Trigger'], refusals.refusals.map((r) => [`\`${r.name}\``, r.class, r.logLevel, r.trigger])),
].join('\n'))

writeGenerated('limits.md', [
  '# Generated — limits (do not edit)',
  '',
  'Source: `strata/canonical/limits.json`.',
  '',
  table(['Key', 'Value', 'Unit', 'Applies to'], limits.limits.map((l) => [`\`${l.key}\``, l.value, l.unit, l.appliesTo])),
].join('\n'))

writeGenerated('layout.md', [
  '# Generated — layout (do not edit)',
  '',
  'Source: `strata/canonical/layout.json`.',
  '',
  '## Panes',
  '',
  table(['Pane ID', 'Zone', 'Title', 'Body ID'], layout.panes.map((p) => [`\`${p.id}\``, p.zone, p.title, `\`${p.bodyId}\``])),
  '',
  '## Stage templates',
  '',
  table(['Key', 'Label', 'Target', 'Stage action'], layout.stageTemplates.map((s) => [`\`${s.key}\``, s.label, `\`${s.target}\``, `\`${s.stageAction}\``])),
  '',
  '## Node IDs',
  '',
  layout.nodes.map((n) => `- \`${n}\``).join('\n'),
].join('\n'))

writeGenerated('faults.md', [
  '# Generated — fault points (do not edit)',
  '',
  'Source: `strata/canonical/faults.json`.',
  '',
  table(['Fault', 'Owner', 'Surface', 'Use'], faults.faults.map((f) => [`\`${f.id}\``, `\`${f.owner}\``, f.surface, f.use])),
].join('\n'))

writeGenerated('tokens.md', [
  '# Generated — tokens and log schema (do not edit)',
  '',
  'Source: `strata/canonical/tokens.json`.',
  '',
  '## Retired tokens',
  '',
  table(['Token', 'Reason'], tokens.retiredTokens.map((t) => [`\`${t.token}\``, t.reason])),
  '',
  '## Forbidden log keys',
  '',
  tokens.forbiddenLogKeys.map((k) => `- \`${k}\``).join('\n'),
  '',
  '## Required log fields',
  '',
  tokens.logSchema.required.map((k) => `- \`${k}\``).join('\n'),
].join('\n'))

writeGenerated('attack-vectors.md', [
  '# Generated — global attack vectors and batteries (do not edit)',
  '',
  'Source: `strata/canonical/attack-vectors.json`.',
  '',
  table(['AV', 'Vector', 'Owner'], attack.vectors.map((v) => [`\`${v.id}\``, v.title, `\`${v.owner}\``])),
  '',
  table(['Battery', 'Title'], attack.batteries.map((b) => [`\`${b.id}\``, b.title])),
].join('\n'))

const keyLimit = (k) => limits.limits.find((l) => l.key === k)?.value ?? 'missing'
const block = [
  '<!-- BEGIN GENERATED CANONICAL REFERENCE -->',
  '> Generated from `strata/canonical/*.json` by `strata/tools/docs-generate.mjs`. Do not hand-edit.',
  '',
  `- **Schema / foundation:** \`${contracts.codeGraph.schema}\`; \`${contracts.foundation.host}\` \`${contracts.foundation.hostRange}\`; Gnosis service \`${contracts.foundation.gnosisEndpoint}\`.`,
  `- **Census:** ${refusals.refusals.length} refusals, ${limits.limits.length} limits, ${attack.vectors.length} global vectors, ${attack.batteries.length} E2E batteries, ${faults.faults.length} fault points, ${layout.panes.length} panes, ${layout.stageTemplates.length} stage templates, ${contracts.toolCatalog.length} catalog tools.`,
  `- **Key limits:** \`MAX_SOURCE_FILE_BYTES=${keyLimit('MAX_SOURCE_FILE_BYTES')}\`, \`MAX_SOURCE_FILE_LINES=${keyLimit('MAX_SOURCE_FILE_LINES')}\`, \`MAX_BLOCK_DEPTH=${keyLimit('MAX_BLOCK_DEPTH')}\`, \`MAX_CASCADE_FILES=${keyLimit('MAX_CASCADE_FILES')}\`, \`MAX_EDITOR_VIEWPORT_LINES=${keyLimit('MAX_EDITOR_VIEWPORT_LINES')}\`, \`MAX_TOOL_ARG_BYTES=${keyLimit('MAX_TOOL_ARG_BYTES')}\`.`,
  `- **Provider ports:** ${contracts.providerPorts.map((p) => `\`${p.port}\`→\`${p.provider}\``).join(', ')}.`,
  '- **Canonical views:** `strata/canonical/generated/{contracts,refusals,limits,layout,faults,tokens,attack-vectors}.md`.',
  '<!-- END GENERATED CANONICAL REFERENCE -->',
].join('\n')

const BEGIN = '<!-- BEGIN GENERATED CANONICAL REFERENCE -->'
const END = '<!-- END GENERATED CANONICAL REFERENCE -->'

function walk(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      out.push(...walk(p))
    } else if (name.endsWith('.md')) out.push(p)
  }
  return out
}

let injected = 0
let skipped = 0
for (const dir of [join(STRATA, 'L1'), join(STRATA, 'L2')]) {
  for (const file of walk(dir)) {
    let text = readFileSync(file, 'utf8')
    const start = text.indexOf(BEGIN)
    const end = text.indexOf(END)
    if (start >= 0 && end > start) {
      text = text.slice(0, start) + block + text.slice(end + END.length)
    } else {
      // Place the generated reference at the end, separated by one blank line.
      // Drop the authoring placeholder if present, so only the generated block remains.
      text = text.replace(/\s+$/, '').replace(/\n*<!-- GENERATED CANONICAL REFERENCE -->\s*$/, '')
      text = text + '\n\n' + block + '\n'
    }
    const next = text.endsWith('\n') ? text : text + '\n'
    const before = readFileSync(file, 'utf8')
    if (next !== before) {
      if (CHECK) pendingWrites.push(relative(ROOT, file))
      else writeFileSync(file, next, 'utf8')
      injected++
    } else {
      skipped++
    }
    void relative(ROOT, file)
  }
}

if (CHECK) {
  if (pendingWrites.length) {
    console.error(`docs-generate --check: stale files:\n${pendingWrites.map((p) => `  - ${p}`).join('\n')}`)
    process.exit(1)
  }
  console.log(`docs-generate --check: 7 canonical views and ${skipped} documents current`)
} else {
  console.log(`docs-generate: wrote 7 canonical views; ${injected} documents updated, ${skipped} already current`)
}
