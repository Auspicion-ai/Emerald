import { limitValue } from '../../shared/emerald/canonical.js'
import type { GitDiffFile, GitProfileSummary } from '../../shared/emerald/git.js'
import type { GitPaneState } from './pane-state.js'

export interface ProvidentNode {
  readonly type: string
  readonly css?: { readonly id?: string; readonly class?: string; readonly classes?: Readonly<Record<string, string>> }
  readonly content?: unknown
  readonly props?: Readonly<Record<string, unknown>>
  readonly handlers?: ReadonlyArray<{ readonly name?: string; readonly event?: string; readonly action?: string }>
  readonly children?: readonly ProvidentNode[]
}
export type ProvidentForest = ProvidentNode[]

function node(
  type: string,
  id: string,
  content?: unknown,
  extra: {
    readonly props?: Record<string, unknown>
    readonly handlers?: ReadonlyArray<{ readonly name?: string; readonly event?: string; readonly action?: string }>
    readonly children?: readonly ProvidentNode[]
    readonly className?: string
  } = {}
): ProvidentNode {
  const css: { id?: string; class?: string; classes?: Record<string, string> } = { id }
  if (extra.className !== undefined) { css.class = extra.className; css.classes = { [extra.className]: 'true' } }
  const out: { -readonly [K in keyof ProvidentNode]: ProvidentNode[K] } = { type, css }
  if (content !== undefined) out.content = content
  if (extra.props && Object.keys(extra.props).length > 0) out.props = extra.props
  if (extra.handlers && extra.handlers.length > 0) out.handlers = extra.handlers
  if (extra.children && extra.children.length > 0) out.children = extra.children
  return out
}

function actionHandler(action: string): { readonly name: string; readonly event: 'click'; readonly action: string } {
  return { name: action, event: 'click', action }
}

function safeErrorName(errorState: string | undefined): string | undefined {
  if (errorState === undefined) return undefined
  const allowed = ['GitProfileNotFound','GitWorktreeDirty','ConflictError','ExportMismatch','ProviderError','ProviderUnavailable','OperationUnsupported','ReadOnlyProject','AgentFenceDenied','NotAuthorized','OversizeInput','InternalError']
  return allowed.includes(errorState) ? errorState : 'InternalError'
}

export function authorGitPane(state: GitPaneState, profiles: GitProfileSummary[]): ProvidentForest {
  const active = profiles.find((p) => p.profileId === state.profileId)
  const children: ProvidentNode[] = []
  const profileLabel = active ? `${active.label} (${active.profileId})` : state.profileId ?? 'No profile selected'
  children.push(node('div', 'emerald-git-header', 'Git', { children: [
    node('div', 'emerald-git-profile', profileLabel, { props: { profileId: active?.profileId ?? state.profileId ?? null, readOnly: active?.readOnly ?? false } }),
    node('button', 'emerald-git-refresh', 'Refresh', { props: { action: 'git-status', tool: 'emerald.git.status' }, handlers: [actionHandler('git-status')] })
  ] }))

  if (state.errorState !== undefined) {
    const name = safeErrorName(state.errorState)!
    children.push(node('div', 'emerald-git-error', name, { props: { errorState: name, refusal: name } }))
  }

  if (profiles.length === 0) {
    children.push(node('div', 'emerald-git-empty', 'No Git profiles', { props: { variant: 'no-profiles' } }))
    return [node('section', 'pane-emerald-git', undefined, { children: [node('div', 'emerald-git-panel', undefined, { children })] })]
  }

  const status = state.status
  if (status) {
    children.push(node('div', 'emerald-git-branch', status.branch ?? 'detached', { props: { branch: status.branch, detached: status.detached } }))
    children.push(node('div', 'emerald-git-head', status.headCommit ?? '', { props: { headCommit: status.headCommit ?? null } }))
    children.push(node('div', 'emerald-git-dirty-badge', status.clean ? 'clean' : 'dirty', { props: { clean: status.clean, truncated: status.truncated } }))
    children.push(node('div', 'emerald-git-status-line', `${status.entries.length} change(s)${status.truncated ? ' (truncated)' : ''}${state.log ? ` · ${state.log.entries.length} log entr${state.log.entries.length === 1 ? 'y' : 'ies'}` : ''}`, {
      props: {
        count: status.entries.length,
        truncated: status.truncated,
        ...(state.log ? { logEntries: state.log.entries.slice(0, limitValue('MAX_GIT_LOG_ENTRIES')).map((e) => ({ commit: e.commit, subject: e.subject, authorName: e.authorName })), logTruncated: state.log.truncated } : {})
      }
    }))
    if (status.entries.length === 0 && state.emptyState === undefined) {
      children.push(node('div', 'emerald-git-empty', 'Clean worktree', { props: { variant: 'clean-worktree' } }))
    }
    const maxRows = Math.min(limitValue('MAX_GIT_FILES'), 500)
    const changeRows: ProvidentNode[] = []
    for (const e of status.entries.slice(0, maxRows)) {
      changeRows.push(node('div', `emerald-git-change-row-${e.path}`, `${e.path} · ${e.indexStatus}/${e.worktreeStatus}`, { props: { path: e.path, indexStatus: e.indexStatus, worktreeStatus: e.worktreeStatus, conflict: e.conflict } }))
      if (e.indexStatus !== 'unmodified' && e.indexStatus !== 'untracked') changeRows.push(node('div', `emerald-git-staged-row-${e.path}`, e.path, { props: { path: e.path } }))
      if (e.indexStatus === 'untracked' || e.worktreeStatus === 'untracked') changeRows.push(node('div', `emerald-git-untracked-row-${e.path}`, e.path, { props: { path: e.path } }))
    }
    children.push(node('div', 'emerald-git-change-list', undefined, { props: { truncated: status.truncated }, children: changeRows }))
  }

  if (state.branches) {
    const maxBranches = limitValue('MAX_GIT_BRANCHES')
    const rows = state.branches.branches.slice(0, maxBranches).map((b) => node('div', `emerald-git-branch-row-${b.name}`, `${b.current ? '* ' : ''}${b.name}`, {
      props: { branch: b.name, current: b.current, commit: b.commit },
      handlers: [actionHandler('git-branches')]
    }))
    children.push(node('div', 'emerald-git-branch-list', undefined, { props: { current: state.branches.current, detached: state.branches.detached, truncated: state.branches.truncated }, children: rows }))
  }

  if (state.diff) {
    children.push(...authorGitDiffView(state.diff.files, { startLine: 0, maxLines: limitValue('MAX_GIT_DIFF_LINES') }))
  }

  children.push(node('input', 'emerald-git-commit-message', state.commitMessage ?? '', { props: { value: state.commitMessage ?? '', tool: 'emerald.git.commit' } }))
  children.push(node('button', 'emerald-git-commit-button', 'Commit', { props: { action: 'git-commit', tool: 'emerald.git.commit', disabled: state.busy === true }, ...(state.busy ? {} : { handlers: [actionHandler('git-commit')] }) }))

  children.push(node('button', 'emerald-git-export-preview-button', 'Preview export', { props: { action: 'git-export-preview', tool: 'emerald.git.export_preview' }, handlers: [actionHandler('git-export-preview')] }))
  if (state.exportPreview) {
    const items = state.exportPreview.items.slice(0, limitValue('MAX_GIT_SYNC_FILES'))
    children.push(node('div', 'emerald-git-export-plan', `${items.length} export item(s)`, {
      props: {
        itemCount: state.exportPreview.items.length,
        conflictCount: state.exportPreview.conflicts.length,
        planHash: state.exportPreview.planHash,
        items: items.map((it) => ({ path: it.path, action: it.action, lineCount: it.lineCount }))
      }
    }))
    const canApply = state.exportPreview.applyAvailable !== false && state.exportPreview.items.some((i) => i.action !== 'unchanged')
    children.push(node('button', 'emerald-git-export-apply-button', 'Apply export', { props: { action: 'git-export-apply', tool: 'emerald.git.export_apply', disabled: !canApply || state.busy === true }, ...(canApply && !state.busy ? { handlers: [actionHandler('git-export-apply')] } : {}) }))
  }

  children.push(node('button', 'emerald-git-import-preview-button', 'Preview import', { props: { action: 'git-import-preview', tool: 'emerald.git.import_preview' }, handlers: [actionHandler('git-import-preview')] }))
  const importConflicts = state.importPreview?.conflicts ?? []
  if (state.importPreview) {
    const items = state.importPreview.items.slice(0, limitValue('MAX_GIT_SYNC_FILES'))
    children.push(node('div', 'emerald-git-import-plan', `${items.length} import item(s)`, {
      props: {
        itemCount: state.importPreview.items.length,
        planHash: state.importPreview.planHash,
        items: items.map((it) => ({ path: it.path, classification: it.classification }))
      }
    }))
  }
  if (importConflicts.length > 0) {
    const rows = importConflicts.map((c) => node('div', `emerald-git-import-conflict-${c.path}`, `${c.path} · ${c.kind}`, { props: { path: c.path, kind: c.kind } }))
    children.push(node('div', 'emerald-git-import-conflicts', undefined, { props: { conflictCount: importConflicts.length }, children: rows }))
  }
  if (state.importPreview) {
    const canApply = state.importPreview.applyAvailable !== false && state.importPreview.items.length > 0 && importConflicts.length === 0
    children.push(node('button', 'emerald-git-import-apply-button', 'Stage import review', { props: { action: 'git-import-apply', tool: 'emerald.git.import_apply', disabled: !canApply || state.busy === true }, ...(canApply && !state.busy ? { handlers: [actionHandler('git-import-apply')] } : {}) }))
  }

  if (state.reviewStageResult) {
    const items = state.reviewStageResult.items.slice(0, limitValue('MAX_GIT_SYNC_FILES'))
    const summary = items.map((it) => `${it.reviewId}:${it.candidateKind}:${it.status}:${it.paths.length}`).join(', ')
    children.push(node('div', 'emerald-git-review-stage-status', `${state.reviewStageResult.stagedCount} staged${summary ? ` · ${summary}` : ''}`, {
      props: {
        status: state.reviewStageResult.status,
        stagedCount: state.reviewStageResult.stagedCount,
        zeroAuthorityMutation: true,
        reviews: items.map((it) => ({ reviewId: it.reviewId, candidateKind: it.candidateKind, status: it.status, count: it.paths.length }))
      }
    }))
  }

  if (state.emptyState !== undefined) {
    const labels: Record<string, string> = {
      'no-profiles': 'No Git profiles',
      'no-managed-scope': 'No managed paths',
      'clean-worktree': 'Clean worktree',
      'no-export-plan': 'Nothing to export',
      'no-import-changes': 'No import changes'
    }
    children.push(node('div', 'emerald-git-empty', labels[state.emptyState] ?? 'Empty', { props: { variant: state.emptyState } }))
  }

  return [node('section', 'pane-emerald-git', undefined, {
    props: { busy: state.busy === true, profileId: state.profileId ?? null, errorState: safeErrorName(state.errorState) ?? null, emptyState: state.emptyState ?? null },
    children: [node('div', 'emerald-git-panel', undefined, { children })]
  })]
}

export function authorGitDiffView(entries: readonly GitDiffFile[], viewport: { startLine: number; maxLines: number }): ProvidentForest {
  const maxLines = Math.max(0, Math.min(viewport.maxLines, limitValue('MAX_GIT_DIFF_LINES')))
  const rows: ProvidentNode[] = []
  let emitted = 0
  let lineNo = 0
  for (const file of entries) {
    if (emitted >= maxLines) break
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (emitted >= maxLines) break
        lineNo += 1
        if (lineNo < viewport.startLine) continue
        rows.push(node('div', `emerald-git-diff-line-${lineNo}`, `${line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' '}${line.text}`, {
          props: { line: lineNo, kind: line.kind, text: line.text }
        }))
        emitted += 1
      }
    }
  }
  return [node('div', 'emerald-git-diff-view', undefined, { props: { truncated: emitted >= maxLines, files: entries.slice(0, limitValue('MAX_GIT_DIFF_FILES')).map((f) => ({ path: f.path, status: f.status, binary: f.binary })) }, children: rows })]
}
