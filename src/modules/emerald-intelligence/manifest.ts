import { LAYOUT, TOOL_BY_NAME, TOOL_CATALOG } from '../../shared/emerald/canonical.js'

const TOOLS = [
  'emerald.search.semantic',
  'emerald.attribution.query',
  'emerald.attribution.propose',
  'emerald.fact.compile'
] as const
const pane = (LAYOUT.panes as Array<Record<string, unknown>>).find((p) => p.id === 'pane-emerald-attribution')!
const template = (LAYOUT.stageTemplates as Array<Record<string, unknown>>).find((t) => t.key === 'search')!

export const INTELLIGENCE_MANIFEST = {
  schema: 'emerald-module-manifest/1',
  name: 'emerald-intelligence',
  appNamespace: 'emerald',
  tools: TOOLS.map((tool) => {
    const row = TOOL_BY_NAME.get(tool)!
    return {
      internalName: `module:emerald-intelligence.${tool}`,
      tool,
      group: row.group,
      mutates: row.mutates,
      uiAction: row.uiAction,
      minAiTier: row.minAiTier,
      reviewGated: row.reviewGated
    }
  }),
  publicTools: TOOLS.map((tool) => ({ tool, name: `emerald.${tool.slice('emerald.'.length)}`, action: TOOL_BY_NAME.get(tool)!.uiAction })),
  groups: [
    { id: 'emerald-intelligence', label: 'Emerald Intelligence', tools: ['emerald.attribution.propose', 'emerald.fact.compile'] },
    { id: 'read', label: 'Read', tools: ['emerald.search.semantic', 'emerald.attribution.query'] }
  ],
  panes: [pane],
  templates: [{
    key: String(template.key),
    label: String(template.label),
    target: String(template.target),
    stage: String(template.stageAction)
  }],
  services: [{
    name: 'gnosis',
    endpoint: 'http://127.0.0.1:3789',
    methods: ['POST'],
    auth: 'host-capability',
    capability: { audience: 'emerald-gnosis', scope: 'emerald-store:gnosis', keyIdRef: 'ring-1' }
  }],
  requests: [...TOOLS],
  events: {
    subscribe: ['emerald.review.stageReply'],
    publish: ['emerald.review.stageRequest', 'emerald.attribution.updated', 'emerald.search.openFile']
  },
  toolCatalog: TOOL_CATALOG.filter((row) => (TOOLS as readonly string[]).includes(row.name))
} as const

export const MANIFEST = INTELLIGENCE_MANIFEST
