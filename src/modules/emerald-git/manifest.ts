import { LAYOUT, TOOL_BY_NAME, TOOL_CATALOG } from '../../shared/emerald/canonical.js'

export const GIT_TOOLS = [
  'emerald.git.status',
  'emerald.git.diff',
  'emerald.git.log',
  'emerald.git.branches',
  'emerald.git.stage',
  'emerald.git.unstage',
  'emerald.git.commit',
  'emerald.git.checkout',
  'emerald.git.export_preview',
  'emerald.git.export_apply',
  'emerald.git.import_preview',
  'emerald.git.import_apply'
] as const

const paneIds = new Set(['pane-emerald-git'])
const panes = (LAYOUT.panes as Array<Record<string, unknown>>).filter((p) => paneIds.has(String(p.id)))

export const GIT_MANIFEST = {
  schema: 'emerald-module-manifest/1',
  name: 'emerald-git',
  appNamespace: 'emerald',
  tools: GIT_TOOLS.map((tool) => {
    const row = TOOL_BY_NAME.get(tool)!
    return {
      internalName: `module:emerald-git.${tool}`,
      tool,
      group: row.group,
      mutates: row.mutates,
      uiAction: row.uiAction,
      minAiTier: row.minAiTier,
      reviewGated: row.reviewGated
    }
  }),
  publicTools: GIT_TOOLS.map((tool) => ({ tool, name: `emerald.${tool.slice('emerald.'.length)}`, action: TOOL_BY_NAME.get(tool)!.uiAction })),
  groups: [{ id: 'emerald-git', label: 'Emerald Git', tools: [...GIT_TOOLS] }],
  panes,
  settings: [{ id: 'git-profiles', label: 'Git Profiles' }],
  services: [{
    name: 'gnosis',
    endpoint: 'http://127.0.0.1:3789',
    methods: ['POST'],
    auth: 'host-capability',
    capability: { audience: 'emerald-gnosis', scope: 'emerald-store:gnosis', keyIdRef: 'ring-1' }
  }],
  requests: [...GIT_TOOLS],
  events: {
    subscribe: ['emerald.review.stageReply'],
    publish: ['emerald.review.stageRequest', 'emerald.git.changed']
  },
  toolCatalog: TOOL_CATALOG.filter((row) => (GIT_TOOLS as readonly string[]).includes(row.name))
} as const

export const MANIFEST = GIT_MANIFEST
