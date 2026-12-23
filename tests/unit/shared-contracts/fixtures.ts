import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'

export const CONTACTS_FIXTURE = {
  reviewPolicy: CONTRACTS.reviewPolicy,
  actingAgent: {
    principalId: 'agent-1',
    transport: 'mcp',
    tool: 'emerald.file.save',
    correlationId: 'corr-00000001'
  },
  target: {
    documentId: 'doc-1',
    path: 'src/app/index.ts',
    baseRevision: 3,
    graphHash: 'a'.repeat(64),
    candidateGraphHash: 'b'.repeat(64),
    highlightRanges: [{ startLine: 1, endLine: 2 }],
    priorState: 'existing' as const
  },
  highlights: [{ documentId: 'doc-1', path: 'src/app/index.ts', ranges: [{ startLine: 1, endLine: 2 }] }],
  stageRequest: {
    projectId: 'prj-emerald',
    origin: 'llm' as const,
    actingAgent: {
      principalId: 'agent-1',
      transport: 'mcp',
      tool: 'emerald.file.save',
      correlationId: 'corr-00000001'
    },
    target: [
      {
        documentId: 'doc-1',
        path: 'src/app/index.ts',
        baseRevision: 3,
        graphHash: 'a'.repeat(64),
        candidateGraphHash: 'b'.repeat(64),
        highlightRanges: [{ startLine: 1, endLine: 2 }],
        priorState: 'existing' as const
      }
    ],
    candidateChange: { kind: 'edit', operations: [] },
    createdAt: '2026-01-01T00:00:00Z',
    expiresAt: '2026-01-01T01:00:00Z',
    correlationId: 'corr-00000001',
    requestId: 'req-00000001'
  }
}
