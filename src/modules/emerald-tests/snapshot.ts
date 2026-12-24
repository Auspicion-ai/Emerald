import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { limitValue } from '../../shared/emerald/canonical.js'
import { refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort } from '../../shared/emerald/ports.js'
import { validateProjectPath } from '../../shared/emerald/validate.js'
import type { SnapshotFileMeta } from './metrics.js'

export interface SnapshotHandle {
  readonly dir: string
  readonly files: SnapshotFileMeta[]
  cleanup(): Promise<void>
}

export interface SnapshotDeps {
  readonly store: CodeStorePort
  readonly graph: CodeGraphPort
  readonly correlationId: string
  readonly sandboxRoot?: string
  readonly idHint?: string
}

export async function materializeSnapshot(wikiId: string, deps: SnapshotDeps): Promise<Outcome<SnapshotHandle>> {
  const ctx: CorrelationContext = { correlationId: deps.correlationId }
  let tempDir: string | undefined
  try {
    const listed = await deps.store.listFiles({ wikiId, correlationId: deps.correlationId })
    if (!listed.ok) return listed
    if (listed.value.length > limitValue('MAX_PROJECT_FILES')) {
      return refuse('TooManyFiles', ctx, { subject: 'MAX_PROJECT_FILES', detail: 'project files exceed MAX_PROJECT_FILES' })
    }
    const sorted = [...listed.value].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    for (let i = 0; i < sorted.length; i += 1) {
      const vp = validateProjectPath(sorted[i]!.path, ctx)
      if (!vp.ok) return refuse(vp.refusal.name, ctx, { subject: sorted[i]!.path, field: `/files/${i}/path`, detail: vp.refusal.detail })
    }
    const docs = await deps.store.getFileDocuments({ documentIds: sorted.map((f) => f.documentId), correlationId: deps.correlationId })
    if (!docs.ok) return docs
    const root = deps.sandboxRoot ?? tmpdir()
    await mkdir(root, { recursive: true, mode: 0o700 })
    tempDir = await mkdtemp(path.join(root, 'emerald-tests-'))
    const rootReal = path.resolve(tempDir)
    const files: SnapshotFileMeta[] = []
    for (let i = 0; i < sorted.length; i += 1) {
      const doc = docs.value[i]!
      const graph = doc.graph
      if (graph.documentType !== 'source-file') {
        return refuse('GraphInvalid', ctx, { subject: doc.documentId, field: 'documentType' })
      }
      const validated = deps.graph.validateGraph({ graph, correlationId: deps.correlationId })
      if (!validated.ok) return validated
      if (validated.value.graph.file.path !== sorted[i]!.path) {
        return refuse('SchemaMismatch', ctx, { subject: doc.documentId, field: 'path', detail: 'file path does not match manifest path' })
      }
      const compiled = deps.graph.compileExport({ graph: validated.value.graph, revision: doc.revision, correlationId: deps.correlationId })
      if (!compiled.ok) return compiled
      const bytes = Buffer.byteLength(compiled.value.text, 'utf8')
      if (bytes > limitValue('MAX_SOURCE_FILE_BYTES') || bytes > limitValue('MAX_EXPORT_BYTES')) {
        return refuse('OversizeInput', ctx, { subject: doc.documentId, detail: 'snapshot file exceeds export/source byte limit' })
      }
      const target = path.resolve(rootReal, ...sorted[i]!.path.split('/'))
      if (target !== rootReal && !target.startsWith(rootReal + path.sep)) {
        return refuse('PathOutsideProject', ctx, { subject: doc.documentId, field: 'path', detail: 'snapshot path escapes temp root' })
      }
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, compiled.value.text, { encoding: 'utf8', mode: 0o600 })
      files.push({
        path: sorted[i]!.path,
        documentId: doc.documentId,
        lineCount: compiled.value.lineCount,
        contentHash: graph.file.contentHash,
        exportSha256: compiled.value.sha256
      })
    }
    const dir = tempDir
    return {
      ok: true,
      value: {
        dir,
        files,
        async cleanup() {
          try { await rm(dir, { recursive: true, force: true }) } catch { /* best effort */ }
        }
      }
    }
  } catch {
    if (tempDir) { try { await rm(tempDir, { recursive: true, force: true }) } catch { /* ignore */ } }
    return refuse('InternalError', ctx, { detail: 'snapshot materialization failed' })
  }
}
