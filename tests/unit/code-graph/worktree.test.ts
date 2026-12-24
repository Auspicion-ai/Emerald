import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  compareWorktreeText,
  composeWorktreeCandidate,
  resolveLanguageForProjectPath
} from '../../../src/code-graph/worktree.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const clock = { now: () => '2026-01-01T00:00:00.000Z' }
const corr = 'corr-00000001'
const text = 'export const a = 1;\n'
const compiled = { text, sha256: createHash('sha256').update(text).digest('hex'), lineCount: 1, revision: 0 }

describe('D-31 code-graph worktree helpers', () => {
  it('resolves built-in TS/JS languages and rejects others deterministically', () => {
    expect(resolveLanguageForProjectPath('src/a.ts')).toBe('typescript')
    expect(resolveLanguageForProjectPath('src/a.mjs')).toBe('javascript')
    expect(resolveLanguageForProjectPath('src/a.py')).toBeUndefined()
  })

  it('compares canonical-normalized text and treats EOL only as diagnostic', () => {
    for (const raw of [text, text.replace(/\n/g, '\r\n'), text.replace(/\n/g, '\r'), 'export const a = 1;\r\n']) {
      const c = compareWorktreeText({ compiled, worktreeText: raw, correlationId: corr })
      expect(c.ok).toBe(true)
      if (c.ok) {
        expect(c.value.classification).toBe('unchanged')
        expect(['lf', 'crlf', 'cr', 'mixed']).toContain(c.value.worktreeEol)
      }
    }
    const final = compareWorktreeText({ compiled, worktreeText: 'export const a = 1;', correlationId: corr })
    expect(final.ok && final.value.classification).toBe('final-newline-only')
    const changed = compareWorktreeText({ compiled, worktreeText: 'export const a = 2;\r\n', correlationId: corr })
    expect(changed.ok && changed.value.classification).toBe('content-modified')
    expect(refusalName(compareWorktreeText({ compiled: { ...compiled, text: 'a\r\n' }, worktreeText: '', correlationId: corr }))).toBe('ValueOutOfRange')
  })

  it('composes raw worktree candidate graphs without mutation and rejects bad inputs', async () => {
    const add = await composeWorktreeCandidate({ path: 'src/a.ts', text, correlationId: corr }, { clock })
    expect(add.ok).toBe(true)
    if (add.ok) {
      expect(add.value.candidateKind).toBe('add')
      expect(add.value.compiled.text).toBe(text)
      expect(add.value.graph.file.language).toBe('typescript')
    }
    const mod = await composeWorktreeCandidate({ path: 'src/a.ts', text: text.replace('1', '2'), previousGraph: add.ok ? add.value.graph : undefined, revision: 3, correlationId: corr }, { clock })
    expect(mod.ok).toBe(true)
    if (mod.ok) expect(mod.value.candidateKind).toBe('modify')
    expect(refusalName(await composeWorktreeCandidate({ path: 'src/a.ts', text: 'function f() {', correlationId: corr }, { clock }))).toBe('ParseFailed')
    expect(refusalName(await composeWorktreeCandidate({ path: 'src/a.py', text, correlationId: corr }, { clock }))).toBe('UnsupportedLanguage')
    expect(refusalName(await composeWorktreeCandidate({ path: 'src/a.ts', text, language: '', correlationId: corr }, { clock }))).toBe('InvalidArgument')
    expect(refusalName(await composeWorktreeCandidate({ path: 'src/a.ts', text, language: 42, correlationId: corr }, { clock }))).toBe('InvalidArgument')
    const crlf = await composeWorktreeCandidate({ path: 'src/a.ts', text: 'export const a = 1;\r\n', correlationId: corr }, { clock })
    expect(crlf.ok).toBe(true)
    if (crlf.ok) expect(crlf.value.graph.file.originalEol).toBe('crlf')
  })
})
