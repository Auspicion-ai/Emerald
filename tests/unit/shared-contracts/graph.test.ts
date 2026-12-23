import { describe, expect, it } from 'vitest'
import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'
import {
  validateCompiledExport,
  validateInvocationResolution,
  validateOntologyAssignment,
  validateOntologyDeclareOrder,
  validateWireEdge,
  validateWireNode,
  validateWireNodeKind
} from '../../../src/shared/emerald/graph.js'
import type { Outcome } from '../../../src/shared/emerald/result.js'

const refusalName = <T>(o: Outcome<T>): string | undefined => (o.ok ? undefined : o.refusal.name)
const ctx = { correlationId: 'corr-00000001' }

describe('D-04 graph/ontology contracts', () => {
  it('keeps ontology annotations out of graph node kinds', () => {
    expect(validateWireNodeKind('Content', ctx)).toEqual({ ok: true, value: 'Content' })
    expect(refusalName(validateWireNodeKind('Block', ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validateWireNodeKind('Unknown', ctx))).toBe('ValueOutOfRange')
    expect(validateWireNode({ id: 'f:root', kind: 'Content' }, ctx)).toEqual({ ok: true, value: { id: 'f:root', kind: 'Content' } })
    expect(refusalName(validateWireNode({ id: 'bad id', kind: 'Content' }, ctx))).toBe('InvalidArgument')
    expect(validateOntologyAssignment({ documentId: 'doc-1', nodeId: 'b:1', type: 'Block' }, ctx).ok).toBe(true)
    expect(refusalName(validateOntologyAssignment({ documentId: 'doc-1', nodeId: 'b:1', type: 'Content' }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validateOntologyAssignment({ documentId: 'doc-1', nodeId: 'b:1', type: 'Block', extra: 1 }, ctx))).toBe('UnknownField')
  })

  it('preserves unresolved/external target:null and rejects fake links', () => {
    expect(validateInvocationResolution({ resolution: 'unresolved', target: null }, ctx)).toEqual({ ok: true, value: { resolution: 'unresolved', target: null } })
    expect(validateInvocationResolution({ resolution: 'external', target: null }, ctx).ok).toBe(true)
    expect(refusalName(validateInvocationResolution({ resolution: 'unresolved', target: 'sym:1' }, ctx))).toBe('UnresolvedReference')
    expect(refusalName(validateInvocationResolution({ resolution: 'resolved', target: null }, ctx))).toBe('InvalidArgument')
  })

  it('validates ontology declare order', () => {
    expect(validateOntologyDeclareOrder(['types', 'properties', 'constraints', 'instances'], ctx).ok).toBe(true)
    expect(validateOntologyDeclareOrder(CONTRACTS.codeGraph.gnosisOntology.declareOrder, ctx).ok).toBe(true)
    expect(refusalName(validateOntologyDeclareOrder(['properties', 'types'], ctx))).toBe('InvalidArgument')
    expect(refusalName(validateOntologyDeclareOrder(['types', 'types', 'constraints', 'instances'], ctx))).toBe('InvalidArgument')
    expect(refusalName(validateOntologyDeclareOrder(['types'], ctx))).toBe('InvalidArgument')
    expect(refusalName(validateOntologyDeclareOrder(['types', 'bogus', 'constraints', 'instances'], ctx))).toBe('InvalidArgument')
    expect(refusalName(validateWireNode({ id: 'f:root', kind: 'Content', extra: 1 }, ctx))).toBe('UnknownField')
    expect(refusalName(validateWireNode({ id: 'f:root', kind: 'Fact' }, ctx))).toBe('MissingField')
    expect(validateWireNode({ id: 'f:root', kind: 'Fact', fact_key: 'f1', target: null }, ctx).ok).toBe(true)
    expect(validateWireEdge({ from: 'f:root', to: 'b:1', kind: 'DocChild' }, ctx).ok).toBe(true)
    expect(refusalName(validateWireEdge({ from: 'f:root', to: 'b:1', kind: 'Block' }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validateWireEdge({ from: 'f:root', to: 'b:1', kind: 'DocChild', extra: 1 }, ctx))).toBe('UnknownField')
  })
})

describe('D-07 compiled export contract', () => {
  const valid = { text: 'const x = 1\n', sha256: 'a'.repeat(64), lineCount: 1, revision: 2 }
  it('validates shape, required fields and bounds', () => {
    expect(validateCompiledExport(valid, ctx).ok).toBe(true)
    expect(refusalName(validateCompiledExport({ text: 'x', sha256: valid.sha256, lineCount: 1 }, ctx))).toBe('MissingField')
    expect(refusalName(validateCompiledExport({ ...valid, extra: 1 }, ctx))).toBe('UnknownField')
    expect(refusalName(validateCompiledExport({ ...valid, sha256: 'not-hex' }, ctx))).toBe('InvalidArgument')
    expect(refusalName(validateCompiledExport({ ...valid, lineCount: -1 }, ctx))).toBe('ValueOutOfRange')
    expect(refusalName(validateCompiledExport({ ...valid, lineCount: 1.5 }, ctx))).toBe('ValueOutOfRange')
  })
})
