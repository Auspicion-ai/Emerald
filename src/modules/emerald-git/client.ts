import { ok, refuse, type Outcome } from '../../shared/emerald/result.js'
import type {
  GitBranchesResult,
  GitDiffResult,
  GitExportApplyResult,
  GitExportPreviewResult,
  GitImportPreviewResult,
  GitLogResult,
  GitProfileSummary,
  GitStatusResult
} from '../../shared/emerald/git.js'
import type { GitImportStageResult } from '../../shared/emerald/review.js'
import type { ToolOutcome } from '../../shared/emerald/ports.js'
import { authorGitPane, authorGitDiffView, type ProvidentForest } from './pane.js'
import type { GitPaneState } from './pane-state.js'

export interface GitClientContext {
  call(tool: string, args: Record<string, unknown>): Promise<Outcome<unknown>>
  action?(action: string, args: Record<string, unknown>): Promise<Outcome<unknown>>
}

export interface GitClientRendered {
  readonly forest: ProvidentForest
  readonly state: GitPaneState
}

function dataOf<T>(out: Outcome<unknown>, tool: string): Outcome<T> {
  if (!out.ok) return out as Outcome<never>
  const v = out.value as any
  if (v && typeof v === 'object' && 'data' in v) return ok(v.data as T)
  return ok(out.value as T)
}

export class EmeraldGitClient {
  private state: GitPaneState = {}
  private readonly ctx: GitClientContext
  constructor(ctx: GitClientContext) { this.ctx = ctx }

  currentState(): GitPaneState { return this.state }
  private setState(patch: Partial<GitPaneState>): void { this.state = { ...this.state, ...patch } }

  private async invoke<T>(tool: string, args: Record<string, unknown>): Promise<Outcome<T>> {
    try { return dataOf<T>(await this.ctx.call(tool, args), tool) } catch { return refuse('ProviderError', { correlationId: 'git-client' }, { field: '/client', detail: 'client call failed' }) }
  }

  async refreshProfiles(profiles: GitProfileSummary[]): Promise<Outcome<GitProfileSummary[]>> {
    return ok(profiles)
  }

  async refreshStatus(profileId: string): Promise<Outcome<GitStatusResult>> {
    this.setState({ profileId, busy: true })
    const out = await this.invoke<GitStatusResult>('emerald.git.status', { profileId })
    if (!out.ok) { this.setState({ busy: false, errorState: out.refusal.name }); return out }
    this.setState({ busy: false, status: out.value, errorState: undefined })
    return out
  }

  async loadDiff(profileId: string, target: 'worktree' | 'staged' | 'commit', path?: string, commitRef?: string): Promise<Outcome<GitDiffResult>> {
    const out = await this.invoke<GitDiffResult>('emerald.git.diff', { profileId, target, ...(path !== undefined ? { path } : {}), ...(commitRef !== undefined ? { commitRef } : {}) })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    this.setState({ diff: out.value, errorState: undefined })
    return out
  }

  async loadLog(profileId: string, limit?: number): Promise<Outcome<GitLogResult>> {
    const out = await this.invoke<GitLogResult>('emerald.git.log', { profileId, ...(limit !== undefined ? { limit } : {}) })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    this.setState({ log: out.value, errorState: undefined })
    return out
  }

  async loadBranches(profileId: string): Promise<Outcome<GitBranchesResult>> {
    const out = await this.invoke<GitBranchesResult>('emerald.git.branches', { profileId })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    this.setState({ branches: out.value, errorState: undefined })
    return out
  }

  async commit(profileId: string, message: string): Promise<Outcome<unknown>> {
    const out = await this.invoke<unknown>('emerald.git.commit', { profileId, message })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    this.setState({ commitMessage: '' })
    await this.refreshStatus(profileId)
    return out
  }

  async exportPreview(profileId: string): Promise<Outcome<GitExportPreviewResult>> {
    const out = await this.invoke<GitExportPreviewResult>('emerald.git.export_preview', { profileId })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    const { previewToken: _token, ...visible } = out.value
    this.setState({ exportPreview: { ...visible, applyAvailable: true }, errorState: undefined })
    return out
  }

  async exportApply(previewToken: string): Promise<Outcome<GitExportApplyResult>> {
    const profileId = this.state.profileId
    const out = await this.invoke<GitExportApplyResult>('emerald.git.export_apply', { previewToken })
    if (!out.ok) {
      this.setState({ errorState: out.refusal.name })
      // Partial export failures may have left earlier files written: refresh worktree status after ANY refusal.
      if (profileId !== undefined) await this.refreshStatus(profileId)
      return out
    }
    this.setState({ exportPreview: undefined, errorState: undefined })
    if (profileId !== undefined) await this.refreshStatus(profileId)
    return out
  }

  async importPreview(profileId: string): Promise<Outcome<GitImportPreviewResult>> {
    const out = await this.invoke<GitImportPreviewResult>('emerald.git.import_preview', { profileId })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    const { previewToken: _token, ...visible } = out.value
    this.setState({ importPreview: { ...visible, applyAvailable: visible.conflicts.length === 0 }, errorState: undefined })
    return out
  }

  async importApply(previewToken: string): Promise<Outcome<GitImportStageResult>> {
    const out = await this.invoke<GitImportStageResult>('emerald.git.import_apply', { previewToken })
    if (!out.ok) { this.setState({ errorState: out.refusal.name }); return out }
    this.setState({ reviewStageResult: out.value, importPreview: undefined, errorState: undefined })
    return out
  }

  render(profiles: GitProfileSummary[]): GitClientRendered {
    try {
      const forest = authorGitPane(this.state, profiles)
      return { forest, state: this.state }
    } catch {
      // Render failure retains previous paint; no throw crosses the client boundary.
      try {
        const state = { ...this.state, errorState: 'InternalError' }
        return { forest: authorGitPane(state, profiles), state }
      } catch {
        return { forest: [], state: this.state }
      }
    }
  }

  renderDiff(viewport: { startLine: number; maxLines: number }): ProvidentForest {
    try { return authorGitDiffView(this.state.diff?.files ?? [], viewport) } catch { return [] }
  }
}
