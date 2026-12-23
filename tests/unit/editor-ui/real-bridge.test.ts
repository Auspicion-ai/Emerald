import { describe, expect, it } from 'vitest'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { decodeGnosisGraph, encodeGnosisGraph } from '../../../src/code-graph/gnosis-codec.js'
import { fromEngineGraph, toEngineGraph } from '../../../src/gnosis/engine.js'
import { createHttpBridgeClient, GnosisCodeStore } from '../../../src/gnosis/client.js'
import { EmeraldEditorModule } from '../../../src/modules/emerald-editor/main.js'
import { makeTestBridge } from '../gnosis-store/bridge-fixture.js'
import { capabilityToken, clock as gnosisClock, corr as bridgeCorr } from '../gnosis-store/helpers.js'
import { CORR, FIXED_NOW, FakeDrafts, FakeEvents, FakeProjectFs, makeClock, makeIds, makeProfiles, makeReviewCtx, makeSink, makeStageRequest } from './helpers.js'

describe('editor-ui against real Gnosis bridge/store', () => {
  it('removes an uncommitted orphan source document and its manifest row via optional cleanup', async () => {
    const t = await makeTestBridge()
    try {
      const clock = makeClock()
      const bridgeClient = createHttpBridgeClient({
        baseUrl: t.url,
        headers: () => ({ authorization: `Bearer ${capabilityToken()}`, 'x-provident-module': 'emerald-editor' })
      })
      const store = new GnosisCodeStore({ bridge: bridgeClient, clock })
      const opened = await store.openProject({ name: 'Orphan Test', correlationId: CORR })
      if (!opened.ok) throw new Error(JSON.stringify(opened))
      const created = await store.createSourceDocument({ wikiId: opened.value.wikiId, projectId: opened.value.projectId, path: 'src/orphan.ts', correlationId: CORR })
      if (!created.ok) throw new Error(JSON.stringify(created))
      const before = await store.listFiles({ wikiId: opened.value.wikiId, correlationId: CORR })
      if (before.ok) expect(before.value.some((f) => f.path === 'src/orphan.ts')).toBe(true)
      const deleted = await store.deleteSourceDocument!({ documentId: created.value.documentId, correlationId: CORR })
      expect(deleted.ok, JSON.stringify(deleted)).toBe(true)
      const after = await store.listFiles({ wikiId: opened.value.wikiId, correlationId: CORR })
      if (after.ok) expect(after.value.some((f) => f.path === 'src/orphan.ts')).toBe(false)
      const gone = await store.getFileDocument({ documentId: created.value.documentId, correlationId: CORR })
      expect(!gone.ok && gone.refusal.name).toBe('DocumentNotFound')
    } finally {
      await t.close()
    }
  })

  it('imports via store-owned manifest, saves with descriptive tags, and approves staged existing/new reviews', async () => {
    const t = await makeTestBridge()
    try {
      const clock = makeClock()
      const ids = makeIds(10)
      const events = new FakeEvents()
      const { sink, records } = makeSink()
      const bridgeClient = createHttpBridgeClient({
        baseUrl: t.url,
        headers: () => ({
          authorization: `Bearer ${capabilityToken()}`,
          'x-provident-module': 'emerald-editor'
        })
      })
      const store = new GnosisCodeStore({ bridge: bridgeClient, clock })
      const graph = createCodeGraphPort({ clock })
      const fs = new FakeProjectFs()
      const profiles = makeProfiles()
      const drafts = new FakeDrafts()
      const module = new EmeraldEditorModule({
        store,
        graph,
        fs,
        importProfiles: profiles,
        catalog: { declare: (input: unknown) => ({ ok: true, value: input }), validate: () => ({ ok: false, refusal: { name: 'NotAuthorized', correlationId: CORR } }), invoke: async () => ({ ok: false, refusal: { name: 'NotAuthorized', correlationId: CORR } }) } as never,
        clock,
        ids,
        logger: sink,
        events,
        drafts
      })
      const opened = await module.openProject({ name: 'Real Bridge' }, {
        ...makeReviewCtx(),
        tool: 'emerald.project.open',
        origin: 'human',
        correlationId: CORR,
        review: { policyEnabled: false, reviewGated: false, stageRequired: false, actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.project.open', correlationId: CORR } }
      } as never)
      expect(opened.ok, JSON.stringify(opened)).toBe(true)
      if (!opened.ok) return
      const projectId = opened.value.projectId
      fs.addFile('root-1', 'src/real.ts', 'export const value = 1;\n')
      const humanCtx = {
        ...makeReviewCtx({ tool: 'emerald.file.import' }),
        origin: 'human' as const,
        correlationId: CORR,
        review: { policyEnabled: false, reviewGated: true, stageRequired: false, actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.file.import', correlationId: CORR } }
      }
      const imported = await module.importFile({ projectId, importProfileId: 'profile-1', path: 'src/real.ts' }, humanCtx as never)
      expect(imported.ok, JSON.stringify(imported)).toBe(true)
      if (!imported.ok) return
      const receipt = imported.value as any
      expect(receipt.manifestSync).toBe('applied')
      expect(records.some((r) => r.event === 'import-file-integrity')).toBe(false)
      // Store manifest is the sole authority and contains one row for the imported path.
      const listed = await store.listFiles({ wikiId: opened.value.wikiId, correlationId: CORR })
      expect(listed.ok).toBe(true)
      if (listed.ok) {
        expect(listed.value.filter((f) => f.path === 'src/real.ts').length).toBe(1)
        expect(listed.value.find((f) => f.path === 'src/real.ts')?.revision).toBe(1)
      }
      // Simulate a manifest that missed a committed source document (pending-repair legacy):
      // listFiles deterministically repairs exactly one manifest row per path.
      const currentManifest = await t.engine.getDocument(opened.value.manifestDocumentId)
      if (!currentManifest.ok || !currentManifest.value.graph) throw new Error('manifest missing')
      const decodedManifest = decodeGnosisGraph({ documentId: currentManifest.value.documentId, graph: fromEngineGraph(currentManifest.value.documentId, currentManifest.value.graph), correlationId: CORR })
      if (!decodedManifest.ok || decodedManifest.value.root.value.kind !== 'project') throw new Error('manifest decode failed')
      const emptiedGraph = {
        ...decodedManifest.value,
        root: { id: 'f:root' as const, value: { ...decodedManifest.value.root.value, files: [] } }
      }
      const emptiedEnc = encodeGnosisGraph({ graph: emptiedGraph, documentId: currentManifest.value.documentId, correlationId: CORR })
      if (!emptiedEnc.ok) throw new Error('manifest encode failed')
      const emptiedUpdate = await t.engine.updateDocument({
        documentId: currentManifest.value.documentId,
        baseRevision: currentManifest.value.revision,
        graph: toEngineGraph(emptiedEnc.value),
        title: currentManifest.value.title,
        tags: [...currentManifest.value.tags],
        caller: 'test',
        authorship: 'Operator'
      })
      if (!emptiedUpdate.ok) throw new Error('manifest empty failed')
      const repairedList = await store.listFiles({ wikiId: opened.value.wikiId, correlationId: CORR })
      expect(repairedList.ok).toBe(true)
      if (repairedList.ok) {
        expect(repairedList.value.filter((f) => f.path === 'src/real.ts').length).toBe(1)
        expect(repairedList.value.find((f) => f.path === 'src/real.ts')?.revision).toBe(1)
      }
      const repairedProject = await store.getProject({ projectId, correlationId: CORR })
      expect(repairedProject.ok).toBe(true)
      if (repairedProject.ok) expect(repairedProject.value.revision).toBeGreaterThan(currentManifest.value.revision + 1)
      // Save committed source with descriptive tags only (bridge rejects reserved prefixes).
      const saveCtx = {
        ...humanCtx,
        tool: 'emerald.file.save',
        review: { policyEnabled: false, reviewGated: true, stageRequired: false, actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.file.save', correlationId: CORR } }
      }
      const saved = await module.saveFile({
        documentId: receipt.documentId,
        baseRevision: receipt.revision,
        operations: [{ kind: 'replaceLine', line: 1, text: 'export const value = 2;' }]
      }, saveCtx as never)
      expect(saved.ok, JSON.stringify(saved)).toBe(true)
      if (saved.ok) {
        expect((saved.value as any).verification).toBe('matched')
        expect((saved.value as any).revision).toBe(2)
      }
      // Stage an MCP save and approve it through the window-admin sole-approver path.
      const mcpSaveCtx = {
        ...saveCtx,
        origin: 'mcp' as const,
        review: { policyEnabled: true, reviewGated: true, stageRequired: true, actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.save', correlationId: CORR } }
      }
      const staged = await module.saveFile({
        documentId: receipt.documentId,
        baseRevision: 2,
        operations: [{ kind: 'replaceLine', line: 1, text: 'export const value = 3;' }]
      }, mcpSaveCtx as never)
      expect(staged.ok, JSON.stringify(staged)).toBe(true)
      if (!staged.ok) return
      const stageResult = staged.value as any
      expect(stageResult.status).toBe('review-required')
      const approved = await module.reviewApprove({ reviewId: stageResult.reviewId, comment: 'approved bridge change' }, makeReviewCtx({ tool: 'emerald.review.approve' }))
      expect(approved.ok, JSON.stringify(approved)).toBe(true)
      if (approved.ok) {
        expect(approved.value.status).toBe('approved')
        expect(approved.value.commentDelivered).toBe(true)
      }
      // Stage a new source import via bus-shaped request and approve through approveNewSourceDocument.
      const candidateGraphRes = await graph.parseFile({ path: 'src/bus.ts', language: 'typescript', text: 'export const bus = 1;\n', correlationId: CORR }, { clock })
      if (!candidateGraphRes.ok) throw new Error('parse failed')
      const candidateValidated = graph.validateGraph({ graph: candidateGraphRes.value, correlationId: CORR })
      if (!candidateValidated.ok) throw new Error('validate failed')
      const projNow = await store.getProject({ projectId, correlationId: CORR })
      if (!projNow.ok) throw new Error('project lookup failed')
      const bus = makeStageRequest({
        projectId,
        origin: 'mcp',
        tool: 'emerald.file.import',
        actingAgent: { principalId: 'agent-1', transport: 'http', tool: 'emerald.file.import', correlationId: CORR },
        target: [{
          documentId: 'pending-bus', path: 'src/bus.ts', baseRevision: 0, graphHash: '0'.repeat(64),
          candidateGraphHash: candidateValidated.value.graphHash, highlightRanges: [{ startLine: 1, endLine: 1 }], priorState: 'absent'
        }],
        candidateChange: {
          kind: 'import', projectId, path: 'src/bus.ts', language: 'typescript', graph: candidateValidated.value.graph,
          title: 'src/bus.ts', tags: ['source-import'], manifestBaseRevision: projNow.value.revision
        },
        createdAt: FIXED_NOW,
        expiresAt: '2026-01-01T01:00:00.000Z',
        correlationId: CORR
      })
      const busReply = await (module as any).reviewBus.onStageRequest(bus)
      expect(busReply.ok, JSON.stringify(busReply)).toBe(true)
      if (!busReply.ok) return
      const replyAny = busReply.value as any
      const approveNew = await module.reviewApprove({ reviewId: replyAny.reviewId }, makeReviewCtx({ tool: 'emerald.review.approve' }))
      expect(approveNew.ok, JSON.stringify(approveNew)).toBe(true)
      const listedAfter = await store.listFiles({ wikiId: opened.value.wikiId, correlationId: CORR })
      expect(listedAfter.ok).toBe(true)
      if (listedAfter.ok) expect(listedAfter.value.filter((f) => f.path === 'src/bus.ts').length).toBe(1)
    } finally {
      await t.close()
    }
  })
})

void gnosisClock
void bridgeCorr
