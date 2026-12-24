import type {
  GitBranchesResult,
  GitDiffResult,
  GitExportPreviewResult,
  GitImportPreviewResult,
  GitLogResult,
  GitStatusResult
} from '../../shared/emerald/git.js'
import type { GitImportStageResult } from '../../shared/emerald/review.js'

export type GitPaneEmptyState = 'no-profiles' | 'no-managed-scope' | 'clean-worktree' | 'no-export-plan' | 'no-import-changes'

export interface GitPaneState {
  readonly profileId?: string
  readonly selectedPath?: string
  readonly status?: GitStatusResult
  readonly diff?: GitDiffResult
  readonly log?: GitLogResult
  readonly branches?: GitBranchesResult
  readonly exportPreview?: Omit<GitExportPreviewResult, 'previewToken'> & { readonly applyAvailable?: boolean }
  readonly importPreview?: Omit<GitImportPreviewResult, 'previewToken'> & { readonly applyAvailable?: boolean }
  readonly reviewStageResult?: GitImportStageResult
  readonly busy?: boolean
  readonly emptyState?: GitPaneEmptyState
  readonly errorState?: string
  readonly commitMessage?: string
}

export function createEmptyGitPaneState(overrides: Partial<GitPaneState> = {}): GitPaneState {
  return { ...overrides }
}
