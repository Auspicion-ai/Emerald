import { describe, expect, it } from 'vitest'
import { limitValue } from '../../../src/shared/emerald/canonical.js'
import { applyEditOperations, validateEditOperations, makeDraft, encodeDraftRecord, decodeDraftRecord, draftRecordKey } from '../../../src/modules/emerald-editor/draft.js'
import { tokenizeLine, tokensCoverLine } from '../../../src/modules/emerald-editor/tokens.js'
import { buildViewport, buildEditorLines, tokenizeGraphLines } from '../../../src/modules/emerald-editor/view-model.js'
import { authorEditorStage, authorReviewHighlights } from '../../../src/modules/emerald-editor/stage.js'
import { authorExplorerPane, authorSymbolsPane } from '../../../src/modules/emerald-editor/panes.js'
import { authorReviewPane } from '../../../src/modules/emerald-editor/review-pane.js'
import { forestNodeIds, flattenForest } from '../../../src/modules/emerald-editor/forest.js'
import { createEditorClient, mapRenderRefusal } from '../../../src/modules/emerald-editor/client.js'
import { buildReviewListSnapshot } from '../../../src/modules/emerald-editor/review-filter.js'
import { makeEnv, makeSink, makeClock, makeIds } from './helpers.js'

const ctx = { correlationId: 'corr-test-0001' }

describe('editor draft operations', () => {
  it('applies ordered replace/insert/delete/replaceRange operations without mutating base', () => {
    const base = ['one', 'two', 'three', 'four']
    const ops = [
      { kind: 'replaceLine' as const, line: 2, text: 'TWO' },
      { kind: 'insertLine' as const, afterLine: 2, text: 'inserted' },
      { kind: 'deleteLine' as const, line: 4 },
      { kind: 'replaceRange' as const, startLine: 1, endLine: 2, text: 'a\nb' }
    ]
    const v = validateEditOperations(ops, undefined, ctx)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    const applied = applyEditOperations(base, v.value)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(base).toEqual(['one', 'two', 'three', 'four'])
    expect(applied.value).toEqual(['a', 'b', 'inserted', 'four'])
  })

  it('refuses malformed operations and bounds before mutation', () => {
    const base = ['a', 'b']
    const cases: Array<[unknown, string, string | undefined]> = [
      [{ kind: 'replaceLine', line: 0, text: 'x' }, 'ValueOutOfRange', '/operations/0/line'],
      [{ kind: 'replaceLine', line: 1, text: 'x', extra: 1 }, 'UnknownField', '/operations/0/extra'],
      [{ kind: 'replaceLine', line: 1, text: 'x'.repeat(limitValue('MAX_LINE_LENGTH_CHARS') + 1) }, 'OversizeInput', '/operations/0/text'],
      [{ kind: 'deleteLine', line: 0 }, 'ValueOutOfRange', '/operations/0/line'],
      [{ kind: 'replaceRange', startLine: 2, endLine: 1, text: 'x' }, 'InvalidArgument', '/operations/0/endLine'],
      [{ kind: 'replaceLine', line: 1, text: 'x', correlationId: 'x' }, 'UnknownField', '/operations/0/correlationId'],
      [{ kind: 'bogus' }, 'ValueOutOfRange', '/operations/0/kind']
    ]
    for (const [op, refusal, field] of cases) {
      const v = validateEditOperations([op], undefined, ctx)
      expect(v.ok, JSON.stringify(op)).toBe(false)
      if (!v.ok) {
        expect(v.refusal.name).toBe(refusal)
        expect(v.refusal.field).toBe(field)
      }
      const applied = applyEditOperations(base, [op as never])
      if (op && (op as any).kind !== 'bogus' && (op as any).kind !== 'replaceLine' || (op as any).line === 0 || (op as any).line === 5) {
        expect(applied.ok).toBe(false)
      }
    }
    const insertOut = applyEditOperations(base, [{ kind: 'insertLine', afterLine: 5, text: 'x' }])
    expect(!insertOut.ok && insertOut.refusal.name).toBe('ValueOutOfRange')
    const missing = validateEditOperations([{ kind: 'replaceLine', line: 1 }], undefined, ctx)
    expect(!missing.ok && missing.refusal.name).toBe('MissingField')
    const nonArray = validateEditOperations({}, undefined, ctx)
    expect(!nonArray.ok && nonArray.refusal.name).toBe('InvalidArgument')
    const tooMany = validateEditOperations(Array.from({ length: limitValue('MAX_CASCADE_EDITS') + 1 }, () => ({ kind: 'deleteLine', line: 1 })), undefined, ctx)
    expect(!tooMany.ok && tooMany.refusal.name).toBe('OversizeInput')
    const oversizedText = validateEditOperations([{ kind: 'replaceRange', startLine: 1, endLine: 1, text: 'y'.repeat(limitValue('MAX_LINE_LENGTH_CHARS') + 1) }], undefined, ctx)
    expect(!oversizedText.ok && oversizedText.refusal.name).toBe('OversizeInput')
  })

  it('enforces buffer line cap and encodes/decodes durable draft records', () => {
    const ops = validateEditOperations([{ kind: 'insertLine', afterLine: 0, text: 'x' }], { maxBufferLines: 2 }, ctx)
    expect(ops.ok).toBe(true)
    if (!ops.ok) return
    const over = applyEditOperations(['a', 'b'], [{ kind: 'insertLine', afterLine: 2, text: 'c' }])
    expect(over.ok).toBe(true)
    const draft = makeDraft({ documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, baseLines: ['a'], operations: [{ kind: 'replaceLine', line: 1, text: 'b' }] })
    expect(draft.dirty).toBe(true)
    const encoded = encodeDraftRecord(draft, ctx)
    expect(encoded.ok).toBe(true)
    if (!encoded.ok) return
    const decoded = decodeDraftRecord(encoded.value, ctx)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) expect(decoded.value.operations).toEqual(draft.operations)
    const bad = decodeDraftRecord({ ...draft, extra: 1 }, ctx)
    expect(!bad.ok && bad.refusal.name).toBe('UnknownField')
    const badTransport = decodeDraftRecord({ ...draft, correlationId: 'corr' }, ctx)
    expect(!badTransport.ok && badTransport.refusal.name).toBe('UnknownField')
    expect(draftRecordKey('doc-1', 1, 'src/a.ts')).toBe('doc-1/1/src/a.ts')
    // Buffer cap with canonical limit: inserting many lines over MAX_EDITOR_BUFFER_LINES refuses.
    const base = Array.from({ length: limitValue('MAX_EDITOR_BUFFER_LINES') }, () => 'a')
    const capOp = applyEditOperations(base, [{ kind: 'insertLine', afterLine: 0, text: 'x' }])
    expect(!capOp.ok && capOp.refusal.name).toBe('OversizeInput')
  })
})

describe('tokens, viewport and authored forests', () => {
  it('tokenizes deterministically with contiguous coverage and graph hints', () => {
    const line = 'const x = "a<b>"; // comment'
    const spans = tokenizeLine(line, { declarations: [7], invocations: [] })
    expect(tokensCoverLine(line, spans)).toBe(true)
    expect(spans.map((s) => s.className)).toEqual(expect.arrayContaining(['keyword', 'declaration', 'operator', 'string', 'comment']))
    expect(spans.find((s) => s.text === 'x')?.className).toBe('declaration')
    expect(spans.map((s) => s.text).join('')).toBe(line)
    expect(tokenizeLine('call(1)').find((s) => s.text === 'call')?.className).toBe('function')
    expect(tokenizeLine('<div>')).toEqual(tokenizeLine('<div>'))
    expect(tokenizeLine('').length).toBe(0)
  })

  it('builds bounded contiguous viewports and refuses bad ranges', async () => {
    const env = makeEnv()
    const graph = await env.parseSource(Array.from({ length: 300 }, (_, i) => `const v${i} = ${i};`).join('\n') + '\n')
    const lines = buildEditorLines(graph)
    const tokens = tokenizeGraphLines(graph, lines.map((l) => l.text))
    const first = buildViewport(lines, tokens, 1, 120)
    expect(first.ok).toBe(true)
    if (first.ok) {
      expect(first.value.lines.length).toBe(120)
      expect(first.value.hasMore).toBe(true)
      expect(first.value.lines[0]!.tokens.length).toBeGreaterThan(0)
    }
    const tail = buildViewport(lines, tokens, 241, 300)
    expect(tail.ok && tail.value.hasMore).toBe(false)
    const overCap = buildViewport(lines, tokens, 1, 121)
    expect(!overCap.ok && overCap.refusal.name).toBe('OversizeInput')
    const badStart = buildViewport(lines, tokens, 0, 10)
    expect(!badStart.ok && badStart.refusal.name).toBe('ValueOutOfRange')
    const reversed = buildViewport(lines, tokens, 10, 5)
    expect(!reversed.ok && reversed.refusal.name).toBe('ValueOutOfRange')
    const beyond = buildViewport(lines, tokens, 1, 400)
    expect(!beyond.ok && beyond.refusal.name).toBe('ValueOutOfRange')
  })

  it('authors editor stage with <= viewport cap and unique canonical ids', async () => {
    const env = makeEnv()
    const graph = await env.parseSource('export const a = 1;\nexport function f() {\n  return a;\n}\n')
    const lines = buildEditorLines(graph)
    const tokens = tokenizeGraphLines(graph, lines.map((l) => l.text))
    const vp = buildViewport(lines, tokens, 1, 4)
    if (!vp.ok) throw new Error('viewport failed')
    const forest = authorEditorStage({
      path: 'src/a.ts',
      language: 'typescript',
      lines: vp.value.lines,
      dirty: true,
      revision: 2,
      cursor: { line: 2, column: 3 },
      highlightRanges: [{ startLine: 1, endLine: 2 }]
    })
    const ids = forestNodeIds(forest)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(expect.arrayContaining([
      'stage-emerald-editor', 'emerald-editor-breadcrumbs', 'emerald-editor-tabs',
      'emerald-editor-lines', 'emerald-editor-line-1', 'emerald-editor-gutter-1',
      'emerald-editor-status', 'emerald-save-receipt', 'emerald-editor-unsaved-badge',
      'emerald-review-highlight-1', 'emerald-review-highlight-2'
    ]))
    expect(ids.some((id) => id.startsWith('emerald-editor-token-1-'))).toBe(true)
    const status = flattenForest(forest).find((n) => n.css?.id === 'emerald-editor-status')
    expect(status?.content).toContain('Ln 2, Col 3')
    expect(status?.content).toContain('unsaved')
    // Oversized viewport input is clamped, never authored whole.
    const many = Array.from({ length: 500 }, (_, i) => ({ line: i + 1, text: `line ${i + 1}` }))
    const big = authorEditorStage({ path: 'src/a.ts', lines: many, dirty: false, revision: 1 })
    const lineNodes = forestNodeIds(big).filter((id) => /^emerald-editor-line-/.test(id))
    expect(lineNodes.length).toBe(limitValue('MAX_EDITOR_VIEWPORT_LINES'))
    // HTML metacharacters stay text content.
    const raw = authorEditorStage({ path: 'src/a.ts', lines: [{ line: 1, text: '<script>alert(1)</script>' }], dirty: false, revision: 1 })
    const tokenTexts = flattenForest(raw).filter((n) => n.css?.id?.startsWith('emerald-editor-token-')).map((n) => n.content).join('')
    expect(tokenTexts).toBe('<script>alert(1)</script>')
  })

  it('authors explorer/symbol panes and review pane with canonical nodes and no candidate text', () => {
    const explorer = authorExplorerPane({ files: [{ path: 'src/a.ts', dirty: true }, { path: 'src/b.ts' }] })
    expect(forestNodeIds(explorer)).toContain('emerald-explorer-tree')
    expect(forestNodeIds(explorer)).toContain('emerald-explorer-row-src/a.ts')
    const symbols = authorSymbolsPane({ symbols: [{ symbolId: 'sym:1', name: 'f', line: 2, declarationKind: 'function' }] })
    expect(forestNodeIds(symbols)).toContain('emerald-symbol-row-sym:1')
    const review = {
      reviewId: 'rev-0123456789abcdef',
      projectId: 'prj-test',
      origin: 'mcp' as const,
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: 'corr-test-0001' },
      target: [{
        documentId: 'doc-1',
        path: 'src/a.ts',
        baseRevision: 1,
        graphHash: 'a'.repeat(64),
        candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 2 }],
        priorState: 'existing' as const
      }],
      candidateChange: { secretSource: 'TOP_SECRET_CANDIDATE_BODY' },
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T01:00:00.000Z',
      status: 'pending' as const
    }
    const snapshot = buildReviewListSnapshot([review], { agent: 'agent-1' })
    const pane = authorReviewPane({ snapshot, filter: { agent: 'agent-1', targetDocument: 'doc-1' } })
    const ids = forestNodeIds(pane)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(expect.arrayContaining([
      'emerald-review-list', 'emerald-review-filter-agent', 'emerald-review-filter-tool',
      'emerald-review-filter-subdir', 'emerald-review-filter-origin', 'emerald-review-filter-target',
      'emerald-review-filter-status', 'emerald-review-filter-time', 'emerald-review-filter-search',
      'emerald-review-filter-chips', 'emerald-review-filter-chip-agent', 'emerald-review-filter-chip-target',
      'emerald-review-filter-count', 'emerald-review-bulk-comment', 'emerald-review-bulk-approve',
      'emerald-review-bulk-reject', 'emerald-review-bulk-revise',
      'emerald-review-row-rev-0123456789abcdef', 'emerald-review-origin-rev-0123456789abcdef',
      'emerald-review-target-rev-0123456789abcdef', 'emerald-review-comment-rev-0123456789abcdef',
      'emerald-review-approve-rev-0123456789abcdef', 'emerald-review-reject-rev-0123456789abcdef',
      'emerald-review-revise-rev-0123456789abcdef'
    ]))
    expect(JSON.stringify(pane)).not.toContain('TOP_SECRET_CANDIDATE_BODY')
    const originNode = flattenForest(pane).find((n) => n.css?.id === 'emerald-review-origin-rev-0123456789abcdef')
    expect(originNode?.content).toBe('MCP')
    const empty = authorReviewPane({ rows: [], filter: {} })
    expect(forestNodeIds(empty)).toContain('emerald-review-empty')
    const emptyNode = flattenForest(empty).find((n) => n.css?.id === 'emerald-review-empty')
    expect(emptyNode?.content).toBe('No pending reviews')
    const bulkButtons = flattenForest(empty).filter((n) => n.css?.id?.startsWith('emerald-review-bulk-') && n.css.id !== 'emerald-review-bulk-comment')
    expect(bulkButtons.every((b) => (b.props as { disabled?: boolean }).disabled === true)).toBe(true)
    const noMatch = authorReviewPane({ rows: [], filter: { agent: 'nobody' } })
    expect(flattenForest(noMatch).find((n) => n.css?.id === 'emerald-review-empty')?.content).toBe('No matching reviews')
  })

  it('authors highlights only for pending matching target lines and never stale', () => {
    const target = {
      documentId: 'doc-1',
      path: 'src/a.ts',
      baseRevision: 1,
      graphHash: 'a'.repeat(64),
      candidateGraphHash: 'b'.repeat(64),
      highlightRanges: [{ startLine: 2, endLine: 3 }],
      priorState: 'existing' as const
    }
    const pending = {
      reviewId: 'rev-0123456789abcdef', projectId: 'prj-test', origin: 'mcp' as const,
      actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: 'corr-test-0001' },
      target: [target], candidateChange: { x: 1 }, createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-01T01:00:00.000Z', status: 'pending' as const
    }
    const hl = authorReviewHighlights({ openDocumentId: 'doc-1', viewportStart: 1, viewportEnd: 5, reviews: [pending] })
    expect(forestNodeIds(hl)).toEqual(['emerald-review-highlight-2', 'emerald-review-highlight-3'])
    const stale = authorReviewHighlights({ openDocumentId: 'doc-1', viewportStart: 1, viewportEnd: 5, reviews: [{ ...pending, status: 'stale' as const }] })
    expect(stale.length).toBe(0)
    const otherDoc = authorReviewHighlights({ openDocumentId: 'doc-2', viewportStart: 1, viewportEnd: 5, reviews: [pending] })
    expect(otherDoc.length).toBe(0)
  })
})

describe('client render refusal handling', () => {
  it('maps foundation render reasons to canonical refusals and keeps previous paint', () => {
    expect(mapRenderRefusal('render-foreign')).toBe('InvalidState')
    expect(mapRenderRefusal('render-target-unknown')).toBe('InvalidState')
    expect(mapRenderRefusal('render-node-addressable')).toBe('InvalidArgument')
    expect(mapRenderRefusal('duplicate node id')).toBe('InvalidArgument')
    const clock = makeClock()
    const { sink, records } = makeSink()
    const accepted: unknown[] = []
    let fail = false
    const client = createEditorClient({
      render: {
        stage: () => ({ author: (forest) => {
          if (fail) return { status: 'rejected', reason: 'render-foreign' }
          accepted.push(forest)
          return { status: 'accepted', revision: 1 }
        } }),
        pane: () => ({ author: () => ({ status: 'accepted', revision: 1 }) })
      },
      clock,
      ids: makeIds(),
      logger: sink
    })
    const input = { path: 'src/a.ts', lines: [{ line: 1, text: 'const a = 1;' }], dirty: false, revision: 1 }
    const first = client.renderStage(input)
    expect(first.ok).toBe(true)
    const previous = client.getLastStageForest()
    fail = true
    const second = client.renderStage({ ...input, lines: [{ line: 1, text: 'const a = 2;' }] })
    expect(second.ok).toBe(false)
    if (!second.ok) expect(second.refusal.name).toBe('InvalidState')
    expect(client.getLastStageForest()).toBe(previous)
    expect(records.some((r) => r.subsystem === 'editor-ui' && r.event === 'render' && r.refusal === 'InvalidState')).toBe(true)
    expect(records.some((r) => r.detail?.includes('render-foreign'))).toBe(true)
  })

  it('client edits lines through draft ops and opens documents', () => {
    const clock = makeClock()
    const client = createEditorClient({
      render: { stage: () => ({ author: () => ({ status: 'accepted' }) }), pane: () => ({ author: () => ({ status: 'accepted' }) }) },
      clock,
      ids: makeIds()
    })
    const opened = client.openDocument({ documentId: 'doc-1', path: 'src/a.ts', revision: 1, language: 'typescript', baseLines: ['const a = 1;', 'const b = 2;'] })
    expect(opened.ok).toBe(true)
    const edited = client.onEditLine({ action: 'edit-line', line: 1, text: 'const a = 9;' })
    expect(edited.ok).toBe(true)
    expect(client.getActiveDocument()?.draft.dirty).toBe(true)
    const bad = client.onEditLine({ action: 'edit-line', line: 1, text: 'x'.repeat(limitValue('MAX_LINE_LENGTH_CHARS') + 1) })
    expect(!bad.ok && bad.refusal.name).toBe('OversizeInput')
    const extra = client.onEditLine({ action: 'edit-line', line: 1, text: 'x', extra: 1 })
    expect(!extra.ok && extra.refusal.name).toBe('UnknownField')
  })
})
