import type { CodeGraphPort, ProjectFsPort } from '../shared/emerald/ports.js'
import { emitRefusal, type LogSink } from '../shared/emerald/log.js'
import type { ClockPort, Outcome } from '../shared/emerald/result.js'
import { compileExport } from './export.js'
import { decodeGnosisGraph, encodeGnosisGraph } from './gnosis-codec.js'
import { parseFile } from './parser-registry.js'
import type { FaultPredicate, ParserRegistry } from './schema.js'
import { buildSymbolIndex } from './symbols.js'
import { validateGraph } from './validate.js'
import { scanImportRoot, readImportFile } from './import-fs.js'

export interface CodeGraphPortDeps {
  readonly clock: ClockPort
  readonly sink?: LogSink
  readonly fault?: FaultPredicate
  readonly parsers?: ParserRegistry
}

export function createCodeGraphPort(deps: CodeGraphPortDeps): CodeGraphPort {
  const log = <T>(operation: string, outcome: Outcome<T>): Outcome<T> => {
    if (!outcome.ok && deps.sink) {
      emitRefusal(deps.sink, 'code-graph', operation, operation, outcome.refusal, deps.clock)
    }
    return outcome
  }
  const fault = deps.fault
  return {
    async parseFile(input, parseDeps) {
      const result = await parseFile(input, {
        clock: parseDeps?.clock ?? deps.clock,
        ...(parseDeps?.fault ?? fault ? { fault: parseDeps?.fault ?? fault } : {}),
        ...(parseDeps?.parsers ?? deps.parsers ? { parsers: parseDeps?.parsers ?? deps.parsers } : {})
      })
      return log('parseFile', result)
    },
    validateGraph(input) {
      const result = validateGraph({
        graph: input.graph,
        correlationId: input.correlationId,
        ...(input.fault ?? fault ? { fault: input.fault ?? fault } : {})
      })
      return log('validateGraph', result)
    },
    compileExport(input) {
      return log('compileExport', compileExport({
        graph: input.graph,
        ...(input.revision !== undefined ? { revision: input.revision } : {}),
        correlationId: input.correlationId,
        ...(input.fault ?? fault ? { fault: input.fault ?? fault } : {})
      }))
    },
    buildSymbolIndex(input) {
      return log('buildSymbolIndex', buildSymbolIndex({
        graphs: input.graphs,
        correlationId: input.correlationId,
        documentIds: input.documentIds
      }))
    },
    encodeGnosisGraph(input) {
      return log('encodeGnosisGraph', encodeGnosisGraph({
        graph: input.graph,
        documentId: input.documentId,
        correlationId: input.correlationId
      }))
    },
    decodeGnosisGraph(input) {
      return log('decodeGnosisGraph', decodeGnosisGraph({
        documentId: input.documentId,
        graph: input.graph,
        correlationId: input.correlationId
      }))
    }
  }
}

export function createProjectFsPort(deps: { readonly clock: ClockPort; readonly sink?: LogSink }): ProjectFsPort {
  const log = <T>(operation: string, outcome: Outcome<T>): Outcome<T> => {
    if (!outcome.ok && deps.sink) {
      emitRefusal(deps.sink, 'code-graph', operation, operation, outcome.refusal, deps.clock)
    }
    return outcome
  }
  return {
    async scanImportRoot(input, fsDeps) {
      return log('scanImportRoot', await scanImportRoot(input, fsDeps ?? {}))
    },
    async readImportFile(input, fsDeps) {
      return log('readImportFile', await readImportFile(input, fsDeps ?? {}))
    }
  }
}
