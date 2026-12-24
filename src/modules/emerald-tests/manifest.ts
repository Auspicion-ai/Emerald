import { LAYOUT, TOOL_BY_NAME, TOOL_CATALOG } from '../../shared/emerald/canonical.js'

const TOOLS = ['emerald.tests.run', 'emerald.tests.latest'] as const
const paneIds = new Set(['pane-emerald-tests', 'pane-emerald-problems'])
const panes = (LAYOUT.panes as Array<Record<string, unknown>>).filter((p) => paneIds.has(String(p.id)))

export const TESTS_MANIFEST = {
  schema: 'emerald-module-manifest/1',
  name: 'emerald-tests',
  appNamespace: 'emerald',
  tools: TOOLS.map((tool) => {
    const row = TOOL_BY_NAME.get(tool)!
    return {
      internalName: `module:emerald-tests.${tool}`,
      tool,
      group: row.group,
      mutates: row.mutates,
      uiAction: row.uiAction,
      minAiTier: row.minAiTier,
      reviewGated: row.reviewGated
    }
  }),
  publicTools: TOOLS.map((tool) => ({ tool, name: `emerald.${tool.slice('emerald.'.length)}`, action: TOOL_BY_NAME.get(tool)!.uiAction })),
  groups: [{ id: 'emerald-tests', label: 'Emerald Tests', tools: ['emerald.tests.run'] }],
  panes,
  services: [{
    name: 'gnosis',
    endpoint: 'http://127.0.0.1:3789',
    methods: ['POST'],
    auth: 'host-capability',
    capability: { audience: 'emerald-gnosis', scope: 'emerald-store:gnosis', keyIdRef: 'ring-1' }
  }],
  requests: [...TOOLS],
  events: {
    subscribe: ['emerald.project.changed'],
    publish: ['emerald.tests.completed']
  },
  toolCatalog: TOOL_CATALOG.filter((row) => (TOOLS as readonly string[]).includes(row.name))
} as const
