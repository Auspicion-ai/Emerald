import { limitValue } from '../../shared/emerald/canonical.js'
import { node, type ProvidentForest } from './forest.js'
import type { CascadePreview } from './plan.js'

export interface RefactorPaneState {
  readonly status: 'idle' | 'previewing' | 'ready' | 'applying' | 'staged' | 'stale' | 'applied'
  readonly previewToken?: string
  readonly selectedFile?: string
  readonly reviewId?: string
  readonly refusal?: string
  readonly page?: number
}

export function authorRefactorPane(preview: CascadePreview | null, state: RefactorPaneState = { status: 'idle' }): ProvidentForest {
  const maxItems = limitValue('MAX_CASCADE_PREVIEW_ITEMS')
  const rows: string[] = []
  if (preview) {
    rows.push(`${preview.request.newName}: ${preview.files.length} files, ${preview.totalEdits} edits`)
    for (const file of preview.files) {
      for (const edit of file.edits) {
        if (rows.length >= maxItems) break
        rows.push(`${file.path}:${edit.line} ${edit.oldText} -> ${edit.newText}`)
      }
      if (rows.length >= maxItems) break
    }
  }
  let statusText: string = state.status
  if (state.reviewId) statusText = `staged ${state.reviewId}`
  if (state.refusal) statusText = `refused ${state.refusal}`
  if (!preview && state.status === 'idle') statusText = 'No preview'
  const previewText = rows.length > 0 ? rows.join('\n') : statusText
  const children = [
    node('div', 'emerald-refactor-preview', previewText, {
      props: {
        status: state.status,
        count: preview?.files.length ?? 0,
        edits: preview?.totalEdits ?? 0,
        ...(state.previewToken !== undefined ? { previewToken: state.previewToken } : {}),
        ...(state.selectedFile !== undefined ? { selectedFile: state.selectedFile } : {})
      }
    }),
    node('button', 'emerald-refactor-apply', 'Apply', {
      props: { disabled: preview === null || state.status === 'staged' || state.status === 'applying', tool: 'emerald.refactor.apply', group: 'emerald-edit' },
      ...(preview !== null && state.status !== 'staged' && state.status !== 'applying'
        ? { handlers: [{ name: 'apply-refactor', event: 'click', action: 'apply-refactor' }] }
        : {})
    }),
    node('button', 'emerald-refactor-cancel', 'Cancel', {
      props: { tool: 'emerald.refactor.preview', group: 'emerald-refactor' },
      handlers: [{ name: 'cancel-refactor', event: 'click', action: 'cancel-refactor' }]
    })
  ]
  return [
    node('section', 'pane-emerald-refactor', statusText, {
      props: { status: state.status },
      children
    })
  ]
}
