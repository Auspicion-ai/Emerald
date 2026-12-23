import { CONTRACTS, REVIEW_POLICY, TOOL_BY_NAME, TOOL_CATALOG } from '../../../src/shared/emerald/canonical.js'
import type { LogRecord, LogSink } from '../../../src/shared/emerald/log.js'
import { ok, refuse, type ClockPort, type IdKind, type IdPort, type InvocationHandle, type Outcome } from '../../../src/shared/emerald/result.js'
import type { ClosedSchema } from '../../../src/shared/emerald/validate.js'
import { ToolCatalog } from '../../../src/mcp/index.js'
import { MODULE_OWNERSHIP, isReviewActionTool } from '../../../src/mcp/parity.js'
import {
  MODULE_NAMES,
  TOOL_GROUPS,
  type AiTier,
  type CatalogEntry,
  type FoundationRole,
  type ModuleName,
  type Principal,
  type ToolContext,
  type ToolHandler,
  type ToolPostCondition,
  type ToolGate,
  type ToolRegistration,
  type ToolGroup,
  type ToolOutcome,
  type TransportKind
} from '../../../src/mcp/types.js'

export const clock: ClockPort = { now: () => '2026-01-01T00:00:00.000Z' }
export const CORR = 'corr-fixture-0001'
export const REQ = 'req-fixture-0001'

export const ALL_GROUPS: readonly ToolGroup[] = [...TOOL_GROUPS]

export function makeHandle(label: string): InvocationHandle {
  return { opaque: Symbol(label) } as unknown as InvocationHandle
}

export interface RecordedCall {
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
  readonly ctx: ToolContext
}

export interface MutablePrincipal extends Principal {
  grantedGroups: readonly ToolGroup[]
}

export function makePrincipal(overrides: Partial<Principal> = {}): MutablePrincipal {
  const base: MutablePrincipal = {
    actorId: 'principal-user',
    transport: 'http',
    roles: ['user'],
    kind: 'human',
    authorship: 'User',
    grantedGroups: [...ALL_GROUPS],
    aiTier: 'full',
    reviewRequired: false
  }
  return { ...base, ...overrides }
}

export const principals = {
  httpAgent: () => makePrincipal({ actorId: 'agent-http', transport: 'http', roles: [], kind: 'agent', authorship: 'Agent' }),
  httpAdmin: () => makePrincipal({ actorId: 'principal-admin', transport: 'http', roles: ['admin'], kind: 'human', authorship: 'Operator' }),
  httpUser: () => makePrincipal({ actorId: 'principal-user', transport: 'http', roles: ['user'], kind: 'human', authorship: 'User' }),
  httpGuest: () => makePrincipal({ actorId: 'principal-guest', transport: 'http', roles: ['guest'], kind: 'human', authorship: 'User', aiTier: 'non-generative' }),
  stdioAdmin: () => makePrincipal({ actorId: 'stdio-admin', transport: 'stdio', roles: ['admin'], kind: 'human', authorship: 'Operator' }),
  stdioAgent: () => makePrincipal({ actorId: 'agent-stdio', transport: 'stdio', roles: [], kind: 'agent', authorship: 'Agent' }),
  windowUser: () => makePrincipal({ actorId: 'window-user', transport: 'window', roles: ['user'], kind: 'human', authorship: 'User', sessionId: 'session-user' }),
  windowAdmin: () => makePrincipal({ actorId: 'window-admin', transport: 'window', roles: ['admin'], kind: 'human', authorship: 'Operator', sessionId: 'session-admin' }),
  windowGuest: () => makePrincipal({ actorId: 'window-guest', transport: 'window', roles: ['guest'], kind: 'human', authorship: 'User', sessionId: 'session-guest' })
}

export function schemaFor(tool: string): ClosedSchema {
  if (tool === 'emerald.review.approve' || tool === 'emerald.review.revise' || tool === 'emerald.review.reject') {
    return {
      reviewId: { type: 'string', required: true },
      comment: { type: 'string' }
    }
  }
  if (tool === 'emerald.review.bulk') {
    return {
      bulkAction: { type: 'string', required: true, enum: [...(REVIEW_POLICY.queuePane.bulkActions as readonly string[])] },
      filter: { type: 'object', required: true, fields: {} },
      reviewIdSnapshot: { type: 'array', required: true, items: { type: 'string' } },
      expectedCount: { type: 'number', required: true },
      comment: { type: 'string' }
    }
  }
  switch (tool) {
    case 'emerald.capabilities':
    case 'emerald.project.list':
    case 'emerald.tests.latest':
      return {}
    case 'emerald.project.open':
      return { name: { type: 'string', required: true }, projectId: { type: 'string' } }
    case 'emerald.file.read_graph':
    case 'emerald.file.read_source':
    case 'emerald.file.export':
    case 'emerald.refactor.preview':
    case 'emerald.attribution.query':
    case 'emerald.attribution.propose':
    case 'emerald.tests.run':
      return { documentId: { type: 'string', required: true } }
    case 'emerald.file.import':
      return { path: { type: 'string', required: true } }
    case 'emerald.file.save':
      return {
        documentId: { type: 'string', required: true },
        baseRevision: { type: 'number', required: true, min: 0 },
        title: { type: 'string' }
      }
    case 'emerald.symbol.find':
      return {
        name: { type: 'string', required: true },
        options: {
          type: 'object',
          fields: {
            limit: { type: 'number', min: 1, max: 10 }
          }
        }
      }
    case 'emerald.refactor.apply':
      return { planId: { type: 'string', required: true } }
    case 'emerald.search.semantic':
      return { query: { type: 'string', required: true } }
    case 'emerald.fact.compile':
      return { documentId: { type: 'string', required: true }, factKey: { type: 'string', required: true } }
    default:
      return {}
  }
}

export function sampleArgsFor(tool: string): Record<string, unknown> {
  switch (tool) {
    case 'emerald.review.approve':
    case 'emerald.review.revise':
    case 'emerald.review.reject':
      return { reviewId: 'rev-0123456789abcdef' }
    case 'emerald.review.bulk':
      return {
        bulkAction: 'approve-all',
        filter: {},
        reviewIdSnapshot: ['rev-0123456789abcdef'],
        expectedCount: 1
      }
    case 'emerald.capabilities':
    case 'emerald.project.list':
    case 'emerald.tests.latest':
      return {}
    case 'emerald.project.open':
      return { name: 'Emerald' }
    case 'emerald.symbol.find':
      return { name: 'foo' }
    case 'emerald.file.save':
      return { documentId: 'doc-1', baseRevision: 1, title: 'a.ts' }
    case 'emerald.file.import':
      return { path: 'src/a.ts' }
    case 'emerald.refactor.apply':
      return { planId: 'plan-1' }
    case 'emerald.search.semantic':
      return { query: 'find' }
    case 'emerald.fact.compile':
      return { documentId: 'doc-1', factKey: 'fact-1' }
    default:
      return { documentId: 'doc-1' }
  }
}

export function registrationFor(
  tool: string,
  module: ModuleName,
  handler?: ToolHandler,
  opts: {
    argSchema?: ClosedSchema
    postCondition?: ToolPostCondition
    overrides?: Partial<ToolRegistration>
  } = {}
): ToolRegistration {
  const row = TOOL_BY_NAME.get(tool)
  if (!row) throw new Error(`unknown tool ${tool}`)
  const reg: ToolRegistration = {
    tool,
    internalName: `module:${module}.${tool}`,
    group: row.group as ToolGroup,
    mutates: row.mutates,
    uiAction: row.uiAction,
    minAiTier: row.minAiTier as AiTier | null,
    argSchema: opts.argSchema ?? schemaFor(tool),
    handler: handler ?? (async () => ok({ tool })),
    ...(opts.postCondition ? { postCondition: opts.postCondition } : {}),
    ...(opts.overrides ?? {})
  }
  return reg
}

export interface TestEnv {
  catalog: ToolCatalog
  principals: Map<unknown, Principal | Outcome<Principal>>
  handles: Map<string, InvocationHandle>
  calls: RecordedCall[]
  records: LogRecord[]
  sink: LogSink
  ids: IdPort
  handlers: Map<string, ToolHandler>
  fault: { predicate?: (point: string, ctx: { correlationId: string; tool?: string; operation?: string }) => boolean }
  declareAll: (opts?: { handlers?: Partial<Record<string, ToolHandler>>; declarations?: Partial<Record<ModuleName, readonly ToolRegistration[]>> }) => readonly unknown[]
  addPrincipal: (label: string, principal: Principal | Outcome<Principal>) => InvocationHandle
  setPrincipal: (handle: InvocationHandle, principal: Principal | Outcome<Principal>) => void
  invoke: (handle: InvocationHandle, tool: string, args: unknown, origin?: 'llm' | 'mcp' | 'human', extra?: Record<string, unknown>) => Promise<Outcome<ToolOutcome>>
  validate: (handle: InvocationHandle, tool: string, args: unknown, origin?: 'llm' | 'mcp' | 'human', extra?: Record<string, unknown>) => Outcome<ToolGate>
}

export function makeEnv(opts: { declare?: boolean; catalog?: readonly CatalogEntry[] } | boolean = {}): TestEnv {
  const norm = typeof opts === 'boolean' ? { declare: opts } : opts
  const records: LogRecord[] = []
  const sink: LogSink = { write: (r: LogRecord) => { records.push(r) } }
  const principalsMap = new Map<unknown, Principal | Outcome<Principal>>()
  const handles = new Map<string, InvocationHandle>()
  const calls: RecordedCall[] = []
  const handlers = new Map<string, ToolHandler>()
  let correlationSeq = 0
  let requestSeq = 0
  const ids: IdPort = {
    mint(kind: IdKind) {
      if (kind === 'correlation') { correlationSeq += 1; return `corr-fixed-${String(correlationSeq).padStart(4, '0')}` }
      if (kind === 'request') { requestSeq += 1; return `req-fixed-${String(requestSeq).padStart(4, '0')}` }
      return `${kind}-fixed-0001`.replace(/^document-/, 'doc-')
    }
  }
  const fault: TestEnv['fault'] = {}
  const catalog = new ToolCatalog({
    clock,
    ids,
    log: sink,
    principalResolver: {
      resolve(handle, ctx) {
        void ctx
        const entry = principalsMap.get(handle)
        if (!entry) return refuse('NotAuthorized', { correlationId: 'resolver' }, { field: 'invocation', detail: 'unknown or forged invocation handle' })
        if (typeof (entry as Outcome<Principal>).ok === 'boolean') return entry as Outcome<Principal>
        return ok(entry as Principal)
      }
    },
    ...(norm.catalog ? { catalog: norm.catalog } : {}),
    fault: (point, ctx) => fault.predicate?.(point, ctx as never) === true
  })
  const env: TestEnv = {
    catalog,
    principals: principalsMap,
    handles,
    calls,
    records,
    sink,
    ids,
    handlers,
    fault,
    addPrincipal(label, principal) {
      const handle = makeHandle(label)
      handles.set(label, handle)
      principalsMap.set(handle, principal)
      return handle
    },
    setPrincipal(handle, principal) {
      principalsMap.set(handle, principal)
    },
    validate(handle, tool, args, origin = 'human', extra = {}) {
      return catalog.validate({ tool, args, invocation: handle, origin, ...extra } as never)
    },
    invoke(handle, tool, args, origin = 'human', extra = {}) {
      return catalog.invoke({ tool, args, invocation: handle, origin, ...extra } as never)
    },
    declareAll(declareOpts = {}) {
      const declared: unknown[] = []
      for (const module of MODULE_NAMES) {
        const tools = MODULE_OWNERSHIP[module].map((tool) => {
          const custom = declareOpts.handlers?.[tool]
          const handler: ToolHandler = custom ?? (async (args, ctx) => {
            calls.push({ tool, args, ctx })
            return ok({ tool, args })
          })
          handlers.set(tool, handler)
          return registrationFor(tool, module, handler)
        })
        const out = catalog.declare({ module, tools: declareOpts.declarations?.[module] ?? tools })
        declared.push(out)
        if (!out.ok && !declareOpts.declarations?.[module]) throw new Error(`declareAll failed ${module}: ${JSON.stringify(out)}`)
      }
      return declared
    }
  }
  if (norm.declare) env.declareAll()
  return env
}

export function toolModules(): readonly ModuleName[] {
  return MODULE_NAMES
}

export function canonicalToolRow(tool: string) {
  return TOOL_BY_NAME.get(tool)!
}

export function isReviewTool(tool: string): boolean {
  return isReviewActionTool(tool)
}

export { CONTRACTS, TOOL_CATALOG }
export { TOOL_GROUPS } from '../../../src/mcp/types.js'
