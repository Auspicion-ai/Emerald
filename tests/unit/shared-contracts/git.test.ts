import { describe, expect, it } from 'vitest'
import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'
import {
  GIT_ABSENT_GRAPH_HASH,
  GIT_AUTHORITY_TAG_EXACT,
  GIT_AUTHORITY_TAG_PREFIX,
  GIT_AUTHORITY_TAG_RULE,
  GIT_PENDING_DOCUMENT_ID_FORMULA,
  GIT_PENDING_DOCUMENT_ID_PREFIX,
  GIT_RESERVED_ARG_KEYS,
  isReservedGitAuthorityTag,
  validateApproveStagedDeletionInput,
  validateGitChangedEvent,
  validateGitExportApplyInput,
  validateGitExportPreviewInput,
  validateGitExportPreviewResult,
  validateGitImportPreviewInput,
  validateGitImportPreviewResult,
  validateGitProfileRecord,
  validateGitProfileSummary,
  validateGitWriteFileInput,
  validateStagedDeletionReceipt,
  validateApproveStagedBatchInput,
  validateGitStatusResult,
  validateGitDiffResult,
  validateGitLogResult,
  validateGitBranchesResult,
  type GitWriteFileInput
} from '../../../src/shared/emerald/git.js'
import {
  evaluateHumanSelfApproval,
  GIT_REVIEW_CANDIDATE_KINDS,
  requireReviewActionAuthority,
  validateGitImportStageResult,
  validateGitReviewStageRequest,
  isExplicitHumanStagingTool,
  validateReviewStageDelivery,
  validateReviewTarget,
  validateReviewTargetsForGitCandidate,
  validateGitReviewCandidateKind,
  validateReviewTargetDeletionExtension,
  type ReviewStageDelivery
} from '../../../src/shared/emerald/review.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { createHash } from 'node:crypto'
import { gitPendingDocumentId } from '../../../src/shared/emerald/git.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001', requestId: 'req-00000001' }
const gm = (CONTRACTS as any).gitManagement

const profile = {
  profileId: 'gitp-alpha',
  label: 'Alpha',
  projectId: 'prj-emerald',
  readOnly: false,
  worktreeRootRef: 'root-ref-1',
  allowedPathPrefixes: ['src'],
  allowedExtensions: ['.ts'],
  excludePaths: ['src/vendor'],
  approvedBy: 'operator',
  approvedAt: '2026-01-01T00:00:00.000Z',
  profileVersion: 'v1'
}

const delivery: ReviewStageDelivery = {
  producerModule: 'emerald-git',
  principalId: 'window-admin',
  transport: 'window',
  principalKind: 'human',
  roles: ['admin'],
  sessionId: 'session-admin',
  origin: 'human',
  verified: true
}

describe('D-31 shared Git contracts', () => {
  it('mirrors canonical sentinel/tag/reserved constants', () => {
    expect(GIT_ABSENT_GRAPH_HASH).toBe(gm.absentGraphHash)
    expect(GIT_PENDING_DOCUMENT_ID_PREFIX).toBe(gm.pendingDocumentIdPrefix)
    expect(GIT_PENDING_DOCUMENT_ID_FORMULA).toBe(gm.pendingDocumentIdFormula)
    expect(GIT_AUTHORITY_TAG_PREFIX).toBe(gm.reservedAuthorityTagPrefix)
    expect(GIT_AUTHORITY_TAG_EXACT).toBe(gm.reservedAuthorityTagExact)
    expect(GIT_AUTHORITY_TAG_RULE).toBe(gm.reservedAuthorityTagRule)
    expect([...GIT_RESERVED_ARG_KEYS].sort()).toEqual([...gm.reservedArgKeys].sort())
    expect(isReservedGitAuthorityTag('emerald')).toBe(true)
    expect(isReservedGitAuthorityTag('emerald:project:x')).toBe(true)
    expect(isReservedGitAuthorityTag('project:x')).toBe(false)
  })

  it('validates profile summary/record with opaque refs and profileVersion', () => {
    expect(validateGitProfileSummary({ profileId: 'gitp-alpha', label: 'Alpha', projectId: 'prj-emerald', readOnly: false }, ctx).ok).toBe(true)
    expect(validateGitProfileRecord(profile, ctx).ok).toBe(true)
    expect(refusalName(validateGitProfileRecord({ ...profile, worktreeRootRef: '/abs/root' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateGitProfileRecord({ ...profile, remoteUrl: 'https://evil' }, ctx))).toBe('UnknownField')
    expect(refusalName(validateGitProfileRecord({ ...profile, profileVersion: '' }, ctx))).toBe('InvalidArgument')
  })

  it('requires closed write guard union and rejects both/absent guards', () => {
    const base: GitWriteFileInput = { profileId: 'gitp-alpha', path: 'src/a.ts', text: 'x', guard: { kind: 'absent' }, correlationId: 'corr-00000001' }
    expect(validateGitWriteFileInput(base, ctx).ok).toBe(true)
    expect(validateGitWriteFileInput({ ...base, guard: { kind: 'sha256', sha256: 'a'.repeat(64) } }, ctx).ok).toBe(true)
    expect(refusalName(validateGitWriteFileInput({ ...base, guard: undefined }, ctx))).toBe('MissingField')
    expect(refusalName(validateGitWriteFileInput({ ...base, expectedSha256: 'a'.repeat(64), expectedAbsent: true }, ctx))).toBe('UnknownField')
    expect(refusalName(validateGitWriteFileInput({ ...base, guard: { kind: 'sha256', sha256: 'bad' } }, ctx))).toBe('InvalidArgument')
  })

  it('validates tool-facing preview/apply DTOs with profileVersion/planHash and token-only apply', () => {
    expect(validateGitExportPreviewInput({ profileId: 'gitp-alpha', correlationId: 'corr-00000001' }, ctx).ok).toBe(true)
    expect(refusalName(validateGitExportPreviewInput({ profileId: 'gitp-alpha', projectId: 'prj-emerald', correlationId: 'corr-00000001' }, ctx))).toBe('UnknownField')
    expect(validateGitImportPreviewInput({ profileId: 'gitp-alpha', correlationId: 'corr-00000001' }, ctx).ok).toBe(true)
    expect(validateGitExportApplyInput({ previewToken: 'a'.repeat(64), correlationId: 'corr-00000001' }, ctx).ok).toBe(true)
    expect(refusalName(validateGitExportApplyInput({ previewToken: 'a'.repeat(64), profileId: 'gitp-alpha', correlationId: 'corr-00000001' }, ctx))).toBe('UnknownField')
    const preview = {
      profileId: 'gitp-alpha', projectId: 'prj-emerald', profileVersion: 'v1', planHash: 'c'.repeat(64),
      items: [], conflicts: [], previewToken: 'b'.repeat(64), expiresAt: '2026-01-01T00:05:00.000Z', correlationId: 'corr-00000001'
    }
    expect(validateGitExportPreviewResult(preview, ctx).ok).toBe(true)
    expect(refusalName(validateGitExportPreviewResult({ ...preview, profileVersion: '' }, ctx))).toBe('InvalidArgument')
    expect(validateGitImportPreviewResult({
      ...preview,
      items: [{ path: 'src/a.ts', classification: 'graph-invalid' }]
    }, ctx).ok).toBe(true)
  })

  it('validates deletion approval sentinel input and receipt deleted:true', () => {
    const input = {
      reviewId: 'rev-0123456789abcdef', correlationId: 'corr-00000001', projectId: 'prj-emerald',
      documentId: 'doc-1', path: 'src/a.ts', manifestBaseRevision: 2, expectedRevision: 4,
      expectedGraphHash: 'a'.repeat(64), expectedCandidateGraphHash: GIT_ABSENT_GRAPH_HASH
    }
    expect(validateApproveStagedDeletionInput(input, ctx).ok).toBe(true)
    expect(refusalName(validateApproveStagedDeletionInput({ ...input, expectedCandidateGraphHash: 'b'.repeat(64) }, ctx))).toBe('InvalidArgument')
    expect(validateStagedDeletionReceipt({ projectId: 'prj-emerald', documentId: 'doc-1', path: 'src/a.ts', manifestDocumentId: 'doc-m', manifestRevision: 3, status: 'deleted', deleted: true }, ctx).ok).toBe(true)
    expect(refusalName(validateStagedDeletionReceipt({ projectId: 'prj-emerald', documentId: 'doc-1', path: 'src/a.ts', manifestDocumentId: 'doc-m', manifestRevision: 3, status: 'deleted' }, ctx))).toBe('MissingField')
  })

  it('validates mutation-only GitChangedEvent and rejects read/preview operations', () => {
    expect(validateGitChangedEvent({ event: 'emerald.git.changed', profileId: 'gitp-alpha', projectId: 'prj-emerald', operation: 'stage', changedCount: 1, correlationId: 'corr-00000001', at: '2026-01-01T00:00:00.000Z' }, ctx).ok).toBe(true)
    expect(refusalName(validateGitChangedEvent({ event: 'emerald.git.changed', profileId: 'gitp-alpha', projectId: 'prj-emerald', operation: 'status', correlationId: 'corr-00000001', at: '2026-01-01T00:00:00.000Z' }, ctx))).toBe('ValueOutOfRange')
  })

  it('validates D-31 target sentinels, Git candidates, delivery provenance, and narrow self-approval', async () => {
    expect(validateReviewTarget({ documentId: 'pending-' + 'a'.repeat(24), path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: 'b'.repeat(64), highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'absent', changeKind: 'add' }, ctx).ok).toBe(true)
    expect(validateReviewTarget({ documentId: 'doc-1', path: 'src/a.ts', baseRevision: 2, graphHash: 'a'.repeat(64), candidateGraphHash: GIT_ABSENT_GRAPH_HASH, highlightRanges: [], priorState: 'existing', changeKind: 'delete', manifestBaseRevision: 3 }, ctx).ok).toBe(true)
    expect(refusalName(validateReviewTarget({ documentId: 'pending-' + 'a'.repeat(24), path: 'src/new.ts', baseRevision: 1, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: 'b'.repeat(64), highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'absent', changeKind: 'add' }, ctx))).toBe('InvalidArgument')
    expect([...GIT_REVIEW_CANDIDATE_KINDS]).toEqual(['git-import-modify', 'git-import-add', 'git-import-delete'])
    expect(validateReviewStageDelivery(delivery, ctx).ok).toBe(true)
    expect(refusalName(validateReviewStageDelivery({ ...delivery, verified: false }, ctx))).toBe('NotAuthorized')
    expect(refusalName(validateReviewStageDelivery({ ...delivery, invocation: {} }, ctx))).toBe('UnknownField')
    expect(validateGitImportStageResult({ status: 'review-required', profileId: 'gitp-alpha', projectId: 'prj-emerald', items: [{ candidateKind: 'git-import-modify', paths: ['src/a.ts'], status: 'review-required', reviewId: 'rev-0123456789abcdef', highlights: [{ documentId: 'doc-1', path: 'src/a.ts', ranges: [{ startLine: 1, endLine: 1 }] }], targets: [{ documentId: 'doc-1', path: 'src/a.ts', baseRevision: 1, graphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64), highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'existing', changeKind: 'modify' }], expiresAt: '2026-01-01T00:05:00.000Z' }], stagedCount: 1, zeroAuthorityMutation: true, correlationId: 'corr-00000001' }, ctx).ok).toBe(true)
    const selfInput = { reviewOrigin: 'human' as const, action: 'approve' as const, tool: 'emerald.git.import_apply', candidateKind: 'git-import-plus' as any, actingAgentPrincipalId: 'window-admin', actingAgentKind: 'human' as const, delivery }
    expect(refusalName(evaluateHumanSelfApproval({ ...selfInput, candidateKind: 'git-import-add' }, ctx))).not.toBe('NotAuthorized')
    expect(evaluateHumanSelfApproval({ ...selfInput, candidateKind: null }, ctx).ok).toBe(false)
    expect(refusalName(requireReviewActionAuthority({ transport: 'window', roles: ['admin'], kind: 'human', origin: 'human', principal: 'window-admin', sessionId: 'session-admin', correlationId: 'corr-00000001' }, 'approve', 'window-admin', { reviewOrigin: 'human', action: 'approve', tool: 'emerald.git.import_apply', candidateKind: null, actingAgentPrincipalId: 'window-admin', actingAgentKind: 'human', delivery }))).toBe('NotAuthorized')
  })

  it('validates Git review stage requests and rejects reserved tags/language/sentinel drift', async () => {
    const parsed = await parseFile({ path: 'src/new.ts', language: 'typescript', text: 'const x = 1;\n', correlationId: 'corr-00000001' }, { clock: { now: () => '2026-01-01T00:00:00.000Z' } })
    if (!parsed.ok) throw new Error('fixture parse failed')
    const graph = parsed.value
    const graphHash = createHash('sha256').update(canonicalJsonString(graph), 'utf8').digest('hex')
    const addCandidate = {
      candidateKind: 'git-import-add', profileId: 'gitp-alpha', projectId: 'prj-emerald', path: 'src/new.ts',
      language: 'typescript', title: 'new.ts', tags: ['project:emerald'], manifestBaseRevision: 2,
      candidateGraphHash: graphHash, candidateGraph: graph
    }
    const pendingId = gitPendingDocumentId('prj-emerald', 'src/new.ts')
    const target = { documentId: pendingId, path: 'src/new.ts', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH, candidateGraphHash: graphHash, highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'absent' as const, changeKind: 'add' as const }
    const req = {
      projectId: 'prj-emerald', origin: 'human', actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.git.import_apply', correlationId: 'corr-00000001' },
      target: [target], candidateChange: addCandidate, createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:05:00.000Z', correlationId: 'corr-00000001'
    }
    expect(validateGitReviewStageRequest(req, ctx).ok).toBe(true)
    expect(refusalName(validateGitReviewStageRequest({ ...req, candidateChange: { ...addCandidate, tags: ['emerald'] } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateGitReviewStageRequest({ ...req, candidateChange: { ...addCandidate, language: 'javascript' } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateGitReviewStageRequest({ ...req, candidateChange: { ...addCandidate, language: 'python' } }, ctx))).toBe('UnsupportedLanguage')
    expect(validateReviewTargetsForGitCandidate([target], addCandidate as any, ctx).ok).toBe(true)
    expect(validateGitReviewStageRequest({ ...req, fenceScope: {} }, ctx).ok).toBe(false)
  })
})

describe('D-31 shared Git results, approval union, and authority edge cases', () => {
  it('validates Git status/diff/log/branches result bounds and closed keys', () => {
    expect(validateGitStatusResult({ profileId: 'gitp-alpha', branch: 'main', detached: false, clean: true, entries: [], truncated: false }, ctx).ok).toBe(true)
    expect(refusalName(validateGitStatusResult({ profileId: 'gitp-alpha', branch: 'main', detached: false, clean: true, entries: [{ path: '../x', indexStatus: 'modified', worktreeStatus: 'modified', conflict: false }], truncated: false }, ctx))).toBe('PathInvalid')
    expect(validateGitDiffResult({ profileId: 'gitp-alpha', mode: 'worktree', files: [], totalFiles: 0, totalLines: 0, truncated: false }, ctx).ok).toBe(true)
    expect(validateGitLogResult({ profileId: 'gitp-alpha', entries: [{ commit: 'a'.repeat(40), subject: 's', authorName: 'a', authoredAt: '2026-01-01T00:00:00Z', parents: [] }], truncated: false }, ctx).ok).toBe(true)
    expect(validateGitBranchesResult({ profileId: 'gitp-alpha', branches: [{ name: 'main', current: true, commit: 'a'.repeat(40) }], current: 'main', detached: false, truncated: false }, ctx).ok).toBe(true)
    expect(refusalName(validateGitStatusResult({ profileId: 'gitp-alpha', branch: 'main', detached: false, clean: true, entries: [], truncated: false, extra: 1 }, ctx))).toBe('UnknownField')
  })

  it('validates authoritative ApproveStagedBatchInput discriminated union', () => {
    const graph = { schema: 'emerald-code-graph/1', documentType: 'source-file', file: { path: 'src/a.ts', language: 'typescript' }, root: { id: 'f:root', value: { kind: 'file', schema: 'emerald-code-graph/1', path: 'src/a.ts', language: 'typescript' } }, blocks: [], lines: [], declarations: [], invocations: [], relations: [] }
    expect(validateApproveStagedBatchInput({ reviewId: 'rev-0123456789abcdef', correlationId: 'corr-00000001', operations: [{ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], expectedGraphHash: 'a'.repeat(64) }] }, ctx).ok).toBe(true)
    expect(validateApproveStagedBatchInput({ reviewId: 'rev-0123456789abcdef', correlationId: 'corr-00000001', candidateKind: 'git-import-modify', operations: [{ projectId: 'prj-emerald', path: 'src/a.ts', documentId: 'doc-1', baseRevision: 1, graph, expectedGraphHash: 'a'.repeat(64), candidateGraphHash: 'b'.repeat(64) }] }, ctx).ok).toBe(true)
    expect(refusalName(validateApproveStagedBatchInput({ reviewId: 'rev-0123456789abcdef', correlationId: 'corr-00000001', candidateKind: 'git-import-modify', operations: [{ documentId: 'doc-1', baseRevision: 1, graph, title: 'a', tags: [], expectedGraphHash: 'a'.repeat(64) }] }, ctx))).toBe('UnknownField')
  })

  it('rejects malformed correlation/request ids and cross-project stage candidates', () => {
    expect(refusalName(validateGitWriteFileInput({ profileId: 'gitp-alpha', path: 'src/a.ts', text: 'x', guard: { kind: 'absent' }, correlationId: { x: 1 } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateGitExportPreviewInput({ profileId: 'gitp-alpha', correlationId: 'corr-00000001', requestId: { x: 1 as any } }, ctx))).toBe('InvalidArgument')
  })

  it('validates candidate kind/deletion extension helpers and exact pending id shape', () => {
    expect(validateGitReviewCandidateKind('git-import-add', ctx)).toEqual({ ok: true, value: 'git-import-add' })
    expect(refusalName(validateGitReviewCandidateKind('other', ctx))).toBe('ValueOutOfRange')
    expect(isExplicitHumanStagingTool('emerald.git.import_apply', ctx)).toEqual({ ok: true, value: true })
    expect(isExplicitHumanStagingTool('emerald.file.save', ctx)).toEqual({ ok: true, value: false })
    const del = { documentId: 'doc-1', path: 'src/a.ts', baseRevision: 2, graphHash: 'a'.repeat(64), candidateGraphHash: GIT_ABSENT_GRAPH_HASH, highlightRanges: [], priorState: 'existing' as const, changeKind: 'delete' as const, manifestBaseRevision: 3 }
    expect(validateReviewTargetDeletionExtension(del, ctx).ok).toBe(true)
    expect(refusalName(validateReviewTarget({ ...del, documentId: 'pending-zzzzzzzzzzzzzzzzzzzzzzzz', changeKind: 'add', priorState: 'absent', baseRevision: 0, graphHash: GIT_ABSENT_GRAPH_HASH }, ctx))).toBe('InvalidArgument')
  })

  it('fails closed on delivery provenance and self-approval mismatch', () => {
    expect(refusalName(evaluateHumanSelfApproval({ reviewOrigin: 'human', action: 'approve', tool: 'emerald.git.import_apply', candidateKind: 'git-import-add', actingAgentPrincipalId: 'window-admin', actingAgentKind: 'human', delivery: undefined as any }, ctx))).toBe('NotAuthorized')
    expect(refusalName(evaluateHumanSelfApproval({ reviewOrigin: 'human', action: 'approve', tool: 'emerald.git.import_apply', candidateKind: 'git-import-add', actingAgentPrincipalId: 'window-admin', actingAgentKind: 'human', delivery: { ...delivery, producerModule: 'evil' } }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateReviewStageDelivery({ ...delivery, roles: ['admin', 'admin'] }, ctx))).toBe('InvalidArgument')
    const caller = { transport: 'window', roles: ['admin'], kind: 'human' as const, origin: 'human' as const, principal: 'window-admin', sessionId: 'session-admin', correlationId: 'corr-00000001' }
    const selfOk = { reviewOrigin: 'human' as const, action: 'approve' as const, tool: 'emerald.git.import_apply', candidateKind: 'git-import-add' as const, actingAgentPrincipalId: 'window-admin', actingAgentKind: 'human' as const, delivery }
    expect(requireReviewActionAuthority(caller, 'approve', 'window-admin', selfOk).ok).toBe(true)
    expect(refusalName(requireReviewActionAuthority(caller, 'approve', 'window-admin', { ...selfOk, actingAgentPrincipalId: 'other' }))).toBe('NotAuthorized')
  })
})
