import { LAYOUT, REVIEW_POLICY, TOOL_BY_NAME, TOOL_CATALOG } from '../../shared/emerald/canonical.js'

const EDITOR_TOOLS = [
  'emerald.capabilities',
  'emerald.project.open',
  'emerald.project.list',
  'emerald.file.read_graph',
  'emerald.file.read_source',
  'emerald.file.import',
  'emerald.file.save',
  'emerald.file.export',
  'emerald.symbol.find',
  'emerald.agent.scoped',
  'emerald.review.approve',
  'emerald.review.reject',
  'emerald.review.revise',
  'emerald.review.bulk'
] as const

const REVIEW_TOOLS = [
  'emerald.review.approve',
  'emerald.review.reject',
  'emerald.review.revise',
  'emerald.review.bulk'
] as const

const paneIds = new Set(['pane-emerald-explorer', 'pane-emerald-symbols', 'pane-emerald-review'])
const panes = (LAYOUT.panes as Array<Record<string, unknown>>).filter((p) => paneIds.has(String(p.id)))
const editorTemplate = (LAYOUT.stageTemplates as Array<Record<string, unknown>>).find((t) => t.key === 'editor')!

export const EDITOR_MANIFEST = {
  schema: 'emerald-module-manifest/1',
  name: 'emerald-editor',
  appNamespace: 'emerald',
  tools: EDITOR_TOOLS.map((tool) => {
    const row = TOOL_BY_NAME.get(tool)!
    return {
      internalName: `module:emerald-editor.${tool}`,
      tool,
      group: row.group,
      mutates: row.mutates,
      uiAction: row.uiAction,
      minAiTier: row.minAiTier,
      reviewGated: row.reviewGated
    }
  }),
  publicTools: EDITOR_TOOLS
    .filter((tool) => TOOL_BY_NAME.get(tool)?.uiAction !== null)
    .map((tool) => ({ tool, name: `emerald.${tool.slice('emerald.'.length)}`, action: TOOL_BY_NAME.get(tool)!.uiAction })),
  groups: [
    {
      id: 'emerald-edit',
      label: 'Emerald Edit',
      tools: ['emerald.project.open', 'emerald.file.import', 'emerald.file.save', 'emerald.agent.scoped']
    },
    {
      id: 'emerald-review',
      label: 'Emerald Review',
      tools: [...REVIEW_TOOLS]
    }
  ],
  panes,
  settings: [{ id: 'agent-fence', label: 'Agent Work Fences' }],
  templates: [
    {
      key: String(editorTemplate.key),
      label: String(editorTemplate.label),
      target: String(editorTemplate.target),
      stage: String(editorTemplate.stageAction),
      constraint: { kind: 'runtime-target', targetPrefix: 'editor-' }
    }
  ],
  styles: [
    {
      id: 'emerald-editor-theme',
      text: ':root{--emerald-token-keyword:inherit;--emerald-token-string:inherit;--emerald-token-comment:inherit;--emerald-token-number:inherit;--emerald-token-type:inherit;--emerald-token-function:inherit;--emerald-token-declaration:inherit;--emerald-token-invocation:inherit;--emerald-token-operator:inherit;--emerald-token-punctuation:inherit;--emerald-token-identifier:inherit}'
    }
  ],
  services: [
    {
      name: 'gnosis',
      endpoint: 'http://127.0.0.1:3789',
      methods: ['POST'],
      auth: 'host-capability',
      capability: {
        audience: 'emerald-gnosis',
        scope: 'emerald-store:gnosis',
        keyIdRef: 'ring-1'
      }
    }
  ],
  addresses: ['emerald-drafts'],
  families: [
    {
      root: 'emerald-drafts',
      record: 'EditorDraft',
      durable: true
    }
  ],
  requests: [...EDITOR_TOOLS],
  events: {
    subscribe: ['emerald.search.openFile', 'emerald.review.stageRequest'],
    publish: [
      'emerald.project.changed',
      'emerald.file.changed',
      'emerald.review.staged',
      'emerald.review.approved',
      'emerald.review.rejected',
      'emerald.review.revise',
      'emerald.review.comment',
      'emerald.review.stageReply'
    ]
  },
  toolCatalog: TOOL_CATALOG.filter((row) => (EDITOR_TOOLS as readonly string[]).includes(row.name)),
  reviewPolicy: {
    setting: REVIEW_POLICY.setting,
    gatedTools: REVIEW_POLICY.gatedTools,
    reviewActions: REVIEW_POLICY.reviewActions
  }
} as const

export const MANIFEST = EDITOR_MANIFEST
