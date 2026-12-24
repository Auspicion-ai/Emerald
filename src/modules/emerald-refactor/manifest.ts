import { LAYOUT, TOOL_BY_NAME, TOOL_CATALOG } from '../../shared/emerald/canonical.js'

const TOOLS = ['emerald.refactor.preview', 'emerald.refactor.apply'] as const
const pane = (LAYOUT.panes as Array<Record<string, unknown>>).find((p) => p.id === 'pane-emerald-refactor')!
const template = (LAYOUT.stageTemplates as Array<Record<string, unknown>>).find((t) => t.key === 'diff')!

export const REFACTOR_MANIFEST = {
  schema: 'emerald-module-manifest/1',
  name: 'emerald-refactor',
  appNamespace: 'emerald',
  tools: TOOLS.map((tool) => {
    const row = TOOL_BY_NAME.get(tool)!
    return {
      internalName: `module:emerald-refactor.${tool}`,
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
    { id: 'emerald-refactor', label: 'Emerald Refactor', tools: ['emerald.refactor.preview'] },
    { id: 'emerald-edit', label: 'Emerald Edit', tools: ['emerald.refactor.apply'] }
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
    publish: ['emerald.review.stageRequest', 'emerald.refactor.applied']
  },
  toolCatalog: TOOL_CATALOG.filter((row) => (TOOLS as readonly string[]).includes(row.name))
} as const
