import { CONTRACTS } from '../../shared/emerald/canonical.js'
import { node, type ProvidentForest } from './forest.js'

export interface AgentFenceSettingsView {
  readonly path?: string
  readonly status: string
  readonly active: boolean
  readonly policyId?: string
  readonly policyVersion?: number
  readonly policyDigest?: string
  readonly requireFenceForAgents?: boolean
}

export function agentFenceSettingsSection(): { read: string; regionId: string; statusId: string; statusNodeId: string; policyNodeId: string; reloadNodeId: string; reloadAction: string } {
  const s = (CONTRACTS as { agentFence?: { settingsSection?: Record<string, string> } }).agentFence?.settingsSection ?? {}
  return {
    read: s.regionId ?? 'settings-emerald-editor-agent-fence',
    regionId: s.regionId ?? 'settings-emerald-editor-agent-fence',
    statusId: s.statusId ?? 'settings-status-emerald-editor-agent-fence',
    statusNodeId: s.statusNodeId ?? 'emerald-agent-fence-settings-status',
    policyNodeId: s.policyNodeId ?? 'emerald-agent-fence-settings-policy',
    reloadNodeId: s.reloadNodeId ?? 'emerald-agent-fence-settings-reload',
    reloadAction: s.reloadAction ?? 'emerald-agent-fence-reload'
  }
}

export function authorAgentFenceSettings(input: AgentFenceSettingsView): ProvidentForest {
  const s = agentFenceSettingsSection()
  const policyLine = input.active
    ? `Active: ${input.policyId ?? 'policy'} v${input.policyVersion ?? '?'} · digest ${(input.policyDigest ?? '').slice(0, 12)}…${input.requireFenceForAgents === true ? ' · strict agents' : ''}`
    : 'No operator agent fence policy loaded'
  const statusLine = input.status
  const pathLine = input.path ?? 'operator-owned Emerald agent fence policy file'
  return [
    node('div', s.policyNodeId, policyLine, { props: { active: input.active ? 'true' : 'false', path: pathLine } }),
    node('div', s.statusNodeId, statusLine, { props: { status: statusLine } }),
    node('button', s.reloadNodeId, 'Reload operator fence policy', {
      props: { action: s.reloadAction },
      handlers: [{ name: s.reloadAction, event: 'click' }]
    })
  ]
}
