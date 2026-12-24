import { randomBytes as csprng } from 'node:crypto'
import { limitValue, TOOL_BY_NAME } from '../../shared/emerald/canonical.js'
import { ok, refuse, type ClockPort, type CorrelationContext, type Outcome, type Refusal } from '../../shared/emerald/result.js'
import type { CodeGraphPort, CodeStorePort, ToolContext } from '../../shared/emerald/ports.js'
import type { ClosedSchema } from '../../shared/emerald/validate.js'
import type { ToolCatalogPort, ToolRegistration } from '../../mcp/types.js'
import {
  validateGitChangedEvent,
  type GitBranchesResult,
  type GitCheckoutResult,
  type GitCommitResult,
  type GitDiffResult,
  type GitExportApplyResult,
  type GitExportPreviewResult,
  type GitImportPreviewResult,
  type GitLogResult,
  type GitPort,
  type GitProfileCatalog,
  type GitProfileRootResolver,
  type GitStageResult,
  type GitStatusResult,
  type GitUnstageResult
} from '../../shared/emerald/git.js'
import type { GitImportStageResult } from '../../shared/emerald/review.js'
import { denyActiveFence } from './fence.js'
import { GitLogger } from './log.js'
import type { EventBus, LimitOverrides, RefusalLogExtra, RefusalLogger } from './events-types.js'
import { emitEvent, isLogSink } from './events-types.js'
import { runWithProfileLease, type ProfileLockManager } from './locks.js'
import type { GitPreviewStore } from './preview-store.js'
import { GitReviewStageClient, type ReviewStageClient } from './review-stage-client.js'
import { previewExport, applyExport, type GitSyncDeps, type GitSyncContext } from './export-sync.js'
import { previewImport, applyImport, type ImportApplyToolContext } from './import-sync.js'
import { GIT_MANIFEST } from './manifest.js'
import { GIT_TOOL_NAMES, validateToolBusinessArgs, type GitToolName } from './tools.js'
import { resolveProfileForOperation } from './profiles.js'

export interface MainHalfCtx { readonly events?: EventBus }

export interface EmeraldGitModuleDeps {
  readonly port: GitPort
  readonly store: Pick<CodeStorePort, 'getProject' | 'listFiles' | 'getFileDocument' | 'getFencedFileDocument' | 'getFileDocuments' | 'readDocumentNode' | 'subscribeChanges'>
  readonly graph: CodeGraphPort
  readonly catalog: ToolCatalogPort
  readonly profiles: GitProfileCatalog
  readonly rootResolver: GitProfileRootResolver
  readonly locks: ProfileLockManager
  readonly previews: GitPreviewStore
  readonly events: EventBus
  readonly clock: ClockPort
  readonly logger: RefusalLogger
  readonly randomBytes: (bytes: number) => Uint8Array
  readonly limits?: LimitOverrides
  readonly stage?: ReviewStageClient
}

const GIT_TOOL_LABELS: Record<GitToolName, string> = {
  'emerald.git.status': 'git.status',
  'emerald.git.diff': 'git.diff',
  'emerald.git.log': 'git.log',
  'emerald.git.branches': 'git.branches',
  'emerald.git.stage': 'git.stage',
  'emerald.git.unstage': 'git.unstage',
  'emerald.git.commit': 'git.commit',
  'emerald.git.checkout': 'git.checkout',
  'emerald.git.export_preview': 'git.export_preview',
  'emerald.git.export_apply': 'git.export_apply',
  'emerald.git.import_preview': 'git.import_preview',
  'emerald.git.import_apply': 'git.import_apply'
}

function schemaFor(tool: GitToolName): ClosedSchema {
  const profileId = { type: 'string' as const, required: true, min: 2, max: 128, pattern: /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/ }
  switch (tool) {
    case 'emerald.git.status':
    case 'emerald.git.branches':
    case 'emerald.git.export_preview':
    case 'emerald.git.import_preview':
      return { profileId }
    case 'emerald.git.diff':
      return {
        profileId,
        target: { type: 'string', required: true, enum: ['worktree', 'staged', 'commit'] },
        path: { type: 'string' },
        commitRef: { type: 'string', pattern: /^[0-9a-f]{7,64}$/ }
      }
    case 'emerald.git.log':
      return { profileId, limit: { type: 'number', min: 1, max: limitValue('MAX_GIT_LOG_ENTRIES') } }
    case 'emerald.git.stage':
    case 'emerald.git.unstage':
      return { profileId, worktreePaths: { type: 'array', required: true, minItems: 1, maxItems: limitValue('MAX_GIT_PATHS_PER_OP'), items: { type: 'string' } } }
    case 'emerald.git.commit':
      return { profileId, message: { type: 'string', required: true, min: 1, max: limitValue('MAX_GIT_COMMIT_MESSAGE_CHARS') } }
    case 'emerald.git.checkout':
      return {
        profileId,
        targetKind: { type: 'string', required: true, enum: ['branch', 'commit'] },
        target: { type: 'string', required: true, min: 1, max: 128 },
        createBranch: { type: 'boolean' }
      }
    case 'emerald.git.export_apply':
    case 'emerald.git.import_apply':
      return { previewToken: { type: 'string', required: true, min: 64, max: 64, pattern: /^[0-9a-f]{64}$/ } }
  }
}

export class EmeraldGitModule {
  private readonly deps: EmeraldGitModuleDeps
  private readonly logger: GitLogger
  private readonly stageClient: ReviewStageClient
  private declaration: Outcome<unknown> | undefined
  private mainCtx: MainHalfCtx | undefined

  constructor(deps: EmeraldGitModuleDeps) {
    this.deps = deps
    this.logger = new GitLogger(deps.logger, deps.clock)
    this.stageClient = deps.stage ?? new GitReviewStageClient({ events: deps.events, clock: deps.clock, ...(deps.limits ? { limits: deps.limits } : {}) })
  }

  private corrCtx(ctx: Partial<ToolContext> | CorrelationContext | undefined): CorrelationContext & { requestId?: string; actor?: string; principal?: string } {
    const raw: any = ctx ?? {}
    return {
      correlationId: typeof raw.correlationId === 'string' ? raw.correlationId : 'unknown',
      ...(typeof raw.requestId === 'string' ? { requestId: raw.requestId } : {}),
      ...(typeof raw.actor === 'string' ? { actor: raw.actor } : {}),
      ...(typeof raw.principal === 'string' ? { principal: raw.principal } : {})
    }
  }

  private syncDeps(): GitSyncDeps & { locks: ProfileLockManager } {
    return {
      port: this.deps.port,
      store: this.deps.store,
      graph: this.deps.graph,
      profiles: this.deps.profiles,
      rootResolver: this.deps.rootResolver,
      previews: this.deps.previews,
      events: this.deps.events,
      clock: this.deps.clock,
      randomBytes: this.deps.randomBytes,
      ...(this.deps.limits ? { limits: this.deps.limits } : {}),
      locks: this.deps.locks
    }
  }

  private successDetail(op: string, value: any): string {
    try {
      const v = value ?? {}
      switch (op) {
        case 'git.status': return `entries=${Array.isArray(v.entries) ? v.entries.length : 0}`
        case 'git.diff': return `files=${typeof v.totalFiles === 'number' ? v.totalFiles : 0} lines=${typeof v.totalLines === 'number' ? v.totalLines : 0}`
        case 'git.log': return `entries=${Array.isArray(v.entries) ? v.entries.length : 0}`
        case 'git.branches': return `branches=${Array.isArray(v.branches) ? v.branches.length : 0}`
        case 'git.stage': return `staged=${Array.isArray(v.stagedPaths) ? v.stagedPaths.length : 0}`
        case 'git.unstage': return `unstaged=${Array.isArray(v.unstagedPaths) ? v.unstagedPaths.length : 0}`
        case 'git.commit': return `filesCommitted=${typeof v.filesCommitted === 'number' ? v.filesCommitted : 0}`
        case 'git.checkout': return `detached=${v.detached === true ? 'true' : 'false'}`
        case 'git.export_preview':
        case 'git.import_preview': return `items=${Array.isArray(v.items) ? v.items.length : 0} conflicts=${Array.isArray(v.conflicts) ? v.conflicts.length : 0}`
        case 'git.export_apply': return `written=${Array.isArray(v.writtenPaths) ? v.writtenPaths.length : 0} unchanged=${Array.isArray(v.unchangedPaths) ? v.unchangedPaths.length : 0}`
        case 'git.import_apply': return `stagedCount=${typeof v.stagedCount === 'number' ? v.stagedCount : 0}`
        default: return 'ok'
      }
    } catch { return 'ok' }
  }

  private successEvent(op: string): string {
    if (op === 'git.export_preview' || op === 'git.import_preview') return `${op}.preview`
    if (op === 'git.import_apply') return `${op}.staged`
    if (op === 'git.stage' || op === 'git.unstage' || op === 'git.commit' || op === 'git.checkout' || op === 'git.export_apply') return `${op}.applied`
    return `${op}.ok`
  }

  private logOutcome(op: string, eventSuffix: string, out: Outcome<unknown>, ctx: CorrelationContext & { requestId?: string; actor?: string; principal?: string }, subjectFallback?: string): Outcome<unknown> {
    if (out.ok) {
      this.logger.info(this.successEvent(op), op, ctx, {
        ...(subjectFallback !== undefined ? { subject: subjectFallback } : {}),
        detail: this.successDetail(op, out.value)
      })
      return out
    }
    const anyOut = out as any
    if (anyOut.__editorReply === true) return out // propagated editor-ui stageReply refusal logged once by editor-ui
    const extra: RefusalLogExtra = {
      ...(out.refusal.subject !== undefined ? { subject: out.refusal.subject } : subjectFallback !== undefined ? { subject: subjectFallback } : {}),
      ...(out.refusal.field !== undefined ? { field: out.refusal.field } : {}),
      ...(typeof anyOut.writtenCount === 'number' ? { writtenCount: anyOut.writtenCount } : {}),
      ...(typeof anyOut.stagedCount === 'number' ? { stagedCount: anyOut.stagedCount } : {})
    }
    if (out.refusal.name === 'NoChanges') {
      this.logger.info(`${op}.applied`, op, ctx, { ...(out.refusal.subject !== undefined ? { subject: out.refusal.subject } : {}), detail: out.refusal.detail ?? 'no changes' })
    } else {
      this.logger.refusal(`${op}.refused`, op, out.refusal, ctx, extra)
    }
    return out
  }

  private async withLease<T>(profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext, fn: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    return await runWithProfileLease(this.deps.locks, profileId, mode, ctx, fn)
  }

  private async requireMutableProfile(profileId: string, ctx: CorrelationContext): Promise<Outcome<{ profileId: string; projectId: string }>> {
    const resolved = resolveProfileForOperation(this.deps.profiles, this.deps.rootResolver, profileId, ctx)
    if (!resolved.ok) return resolved as unknown as Outcome<never>
    if (resolved.value.record.readOnly) return refuse('ReadOnlyProject', ctx, { subject: profileId, field: '/profileId', detail: 'profile is read-only' })
    return ok({ profileId, projectId: resolved.value.record.projectId })
  }

  private emitGitChanged(ctx: CorrelationContext & { requestId?: string }, profileId: string, projectId: string, operation: 'stage' | 'unstage' | 'commit' | 'checkout', changedCount: number | undefined, headCommit?: string): void {
    const payload = {
      event: 'emerald.git.changed' as const,
      profileId,
      projectId,
      operation,
      ...(headCommit !== undefined ? { headCommit } : {}),
      ...(changedCount !== undefined ? { changedCount } : {}),
      correlationId: ctx.correlationId,
      ...(ctx.requestId !== undefined ? { requestId: ctx.requestId } : {}),
      at: this.deps.clock.now()
    }
    const validated = validateGitChangedEvent(payload, ctx)
    if (!validated.ok) return
    emitEvent(this.deps.events, 'emerald.git.changed', validated.value, { quiet: true })
  }

  private async runHandler<T>(tool: GitToolName, ctx: Partial<ToolContext> | CorrelationContext | undefined, args: unknown, fn: (a: Record<string, unknown>, cctx: CorrelationContext & { requestId?: string; actor?: string; principal?: string }, ctx: Partial<ToolContext>) => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const op = GIT_TOOL_LABELS[tool]
    const cctx = this.corrCtx(ctx)
    const tctx = (ctx ?? {}) as Partial<ToolContext>
    const rawSubject = (args && typeof args === 'object' && !Array.isArray(args) && typeof (args as any).profileId === 'string') ? (args as any).profileId as string : undefined
    try {
      const fence = denyActiveFence(tctx as any, op, cctx)
      if (!fence.ok) return this.logOutcome(op, 'refused', fence, cctx, cctx.actor ?? cctx.principal) as Outcome<T>
      const validated = validateToolBusinessArgs(tool, args, cctx, this.deps.limits)
      if (!validated.ok) return this.logOutcome(op, 'refused', validated, cctx, rawSubject) as Outcome<T>
      const out = await fn(validated.value, cctx, tctx)
      return this.logOutcome(op, 'applied', out, cctx, typeof validated.value.profileId === 'string' ? validated.value.profileId : rawSubject) as Outcome<T>
    } catch {
      this.logger.localError(`${op}.error`, op, cctx)
      return refuse('InternalError', cctx, { subject: op, field: '/operation', detail: 'git handler failed' })
    }
  }

  status(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitStatusResult>> {
    return this.runHandler('emerald.git.status', ctx, args, async (a, cctx) => {
      return await this.deps.port.status({ profileId: a.profileId as string, correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
    })
  }

  diff(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitDiffResult>> {
    return this.runHandler('emerald.git.diff', ctx, args, async (a, cctx) => {
      const mode = a.target as 'worktree' | 'staged' | 'commit'
      return await this.deps.port.diff({
        profileId: a.profileId as string,
        mode,
        ...(mode === 'commit' && typeof a.commitRef === 'string' ? { commit: a.commitRef } : {}),
        ...(typeof a.path === 'string' ? { paths: [a.path] } : {}),
        correlationId: cctx.correlationId,
        ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
        ...(cctx.actor !== undefined ? { actor: cctx.actor } : {})
      })
    })
  }

  log(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitLogResult>> {
    return this.runHandler('emerald.git.log', ctx, args, async (a, cctx) => {
      return await this.deps.port.log({
        profileId: a.profileId as string,
        ...(typeof a.limit === 'number' ? { limit: a.limit } : {}),
        correlationId: cctx.correlationId,
        ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
        ...(cctx.actor !== undefined ? { actor: cctx.actor } : {})
      })
    })
  }

  branches(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitBranchesResult>> {
    return this.runHandler('emerald.git.branches', ctx, args, async (a, cctx) => {
      return await this.deps.port.branches({ profileId: a.profileId as string, correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
    })
  }

  stage(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitStageResult>> {
    return this.runHandler('emerald.git.stage', ctx, args, async (a, cctx) => {
      const prof = await this.requireMutableProfile(a.profileId as string, cctx); if (!prof.ok) return prof as unknown as Outcome<GitStageResult>
      const out = await this.deps.port.stage({ profileId: prof.value.profileId, paths: a.worktreePaths as string[], correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
      if (out.ok) this.emitGitChanged(cctx, prof.value.profileId, prof.value.projectId, 'stage', out.value.stagedPaths.length)
      return out
    })
  }

  unstage(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitUnstageResult>> {
    return this.runHandler('emerald.git.unstage', ctx, args, async (a, cctx) => {
      const prof = await this.requireMutableProfile(a.profileId as string, cctx); if (!prof.ok) return prof as unknown as Outcome<GitUnstageResult>
      const out = await this.deps.port.unstage({ profileId: prof.value.profileId, paths: a.worktreePaths as string[], correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
      if (out.ok) this.emitGitChanged(cctx, prof.value.profileId, prof.value.projectId, 'unstage', out.value.unstagedPaths.length)
      return out
    })
  }

  commit(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitCommitResult>> {
    return this.runHandler('emerald.git.commit', ctx, args, async (a, cctx) => {
      const prof = await this.requireMutableProfile(a.profileId as string, cctx); if (!prof.ok) return prof as unknown as Outcome<GitCommitResult>
      const out = await this.deps.port.commit({ profileId: prof.value.profileId, message: a.message as string, correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
      if (out.ok) this.emitGitChanged(cctx, prof.value.profileId, prof.value.projectId, 'commit', out.value.filesCommitted, out.value.commit)
      return out
    })
  }

  checkout(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitCheckoutResult>> {
    return this.runHandler('emerald.git.checkout', ctx, args, async (a, cctx) => {
      const prof = await this.requireMutableProfile(a.profileId as string, cctx); if (!prof.ok) return prof as unknown as Outcome<GitCheckoutResult>
      const doCheckout = async (): Promise<Outcome<GitCheckoutResult>> => {
        const rawPort = this.deps.port as any
        if (typeof rawPort.hasDirtyWorktree !== 'function') {
          return refuse('OperationUnsupported', cctx, { subject: prof.value.profileId, field: '/checkout', detail: 'port lacks unfiltered worktree status capability' })
        }
        const d = await rawPort.hasDirtyWorktree({ profileId: prof.value.profileId, correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
        if (!d.ok) return d as unknown as Outcome<GitCheckoutResult>
        if (d.value === true) return refuse('GitWorktreeDirty', cctx, { subject: prof.value.profileId, field: '/worktree', detail: 'worktree has local changes' })
        const target = a.targetKind === 'branch'
          ? { kind: 'branch' as const, branch: a.target as string, create: a.createBranch === true }
          : { kind: 'commit' as const, commit: a.target as string }
        const out = await this.deps.port.checkout({ profileId: prof.value.profileId, target, correlationId: cctx.correlationId, ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}), ...(cctx.actor !== undefined ? { actor: cctx.actor } : {}) })
        if (out.ok) this.emitGitChanged(cctx, prof.value.profileId, prof.value.projectId, 'checkout', 1, out.value.headCommit)
        return out
      }
      return await this.withLease(prof.value.profileId, 'exclusive', cctx, doCheckout)
    })
  }

  exportPreview(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitExportPreviewResult>> {
    return this.runHandler('emerald.git.export_preview', ctx, args, async (a, cctx, tctx) => {
      const profileId = a.profileId as string
      return await this.withLease(profileId, 'shared', cctx, async () => previewExport(profileId, { ...this.syncCtx(cctx, tctx) }, this.syncDeps()))
    })
  }

  exportApply(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitExportApplyResult>> {
    return this.runHandler('emerald.git.export_apply', ctx, args, async (a, cctx, tctx) => {
      return await applyExport(a.previewToken as string, this.syncCtx(cctx, tctx), this.syncDeps())
    })
  }

  importPreview(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitImportPreviewResult>> {
    return this.runHandler('emerald.git.import_preview', ctx, args, async (a, cctx, tctx) => {
      const profileId = a.profileId as string
      return await this.withLease(profileId, 'shared', cctx, async () => previewImport(profileId, this.syncCtx(cctx, tctx), { ...this.syncDeps(), stage: this.stageClient }))
    })
  }

  importApply(args: unknown, ctx: Partial<ToolContext> & CorrelationContext): Promise<Outcome<GitImportStageResult>> {
    return this.runHandler('emerald.git.import_apply', ctx, args, async (a, cctx, tctx) => {
      return await applyImport(a.previewToken as string, this.importApplyCtx(cctx, tctx), { ...this.syncDeps(), stage: this.stageClient })
    })
  }

  private syncCtx(cctx: CorrelationContext & { requestId?: string; actor?: string; principal?: string }, tctx: Partial<ToolContext>): GitSyncContext {
    return {
      correlationId: cctx.correlationId,
      ...(cctx.requestId !== undefined ? { requestId: cctx.requestId } : {}),
      ...(cctx.actor !== undefined ? { actor: cctx.actor } : { actor: typeof tctx.actor === 'string' ? tctx.actor : cctx.principal ?? '' }),
      ...(cctx.principal !== undefined ? { principal: cctx.principal } : {}),
      ...(tctx.fence !== undefined ? { fence: tctx.fence as any } : {})
    }
  }

  private importApplyCtx(cctx: CorrelationContext & { requestId?: string; actor?: string; principal?: string }, tctx: Partial<ToolContext>): ImportApplyToolContext {
    return {
      ...this.syncCtx(cctx, tctx),
      origin: (tctx.origin ?? 'mcp') as any,
      principal: cctx.principal ?? (typeof tctx.principal === 'string' ? tctx.principal : ''),
      actor: cctx.actor ?? (typeof tctx.actor === 'string' ? tctx.actor : cctx.principal ?? (typeof tctx.principal === 'string' ? tctx.principal : '')),
      transport: (tctx.transport ?? 'http') as any,
      kind: (tctx.kind ?? 'human') as any,
      roles: (tctx.roles ?? []) as any
    }
  }

  registerTools(ctx: MainHalfCtx): void {
    this.mainCtx = ctx
    const tools: ToolRegistration[] = GIT_TOOL_NAMES.map((tool) => {
      const row = TOOL_BY_NAME.get(tool)!
      const label = GIT_TOOL_LABELS[tool]
      const handler = async (args: Readonly<Record<string, unknown>>, tctx: ToolContext): Promise<Outcome<unknown>> => {
        switch (tool) {
          case 'emerald.git.status': return await this.status(args as any, tctx)
          case 'emerald.git.diff': return await this.diff(args as any, tctx)
          case 'emerald.git.log': return await this.log(args as any, tctx)
          case 'emerald.git.branches': return await this.branches(args as any, tctx)
          case 'emerald.git.stage': return await this.stage(args as any, tctx)
          case 'emerald.git.unstage': return await this.unstage(args as any, tctx)
          case 'emerald.git.commit': return await this.commit(args as any, tctx)
          case 'emerald.git.checkout': return await this.checkout(args as any, tctx)
          case 'emerald.git.export_preview': return await this.exportPreview(args as any, tctx)
          case 'emerald.git.export_apply': return await this.exportApply(args as any, tctx)
          case 'emerald.git.import_preview': return await this.importPreview(args as any, tctx)
          case 'emerald.git.import_apply': return await this.importApply(args as any, tctx)
        }
      }
      void label
      return {
        tool,
        internalName: `module:emerald-git.${tool}`,
        group: row.group as never,
        mutates: row.mutates,
        uiAction: row.uiAction,
        minAiTier: row.minAiTier as never,
        argSchema: schemaFor(tool),
        handler
      }
    })
    const declared = this.deps.catalog.declare({ module: 'emerald-git', tools })
    this.declaration = declared
    if (!declared.ok) this.logger.refusal('git.register.refused', 'git.register', declared.refusal, { correlationId: 'register-git-tools' })
  }

  declared(): Outcome<unknown> | undefined { return this.declaration }

  withdraw(): void {
    this.stageClient.withdraw()
    this.deps.previews.clear()
    this.mainCtx = undefined
  }
}

void GIT_MANIFEST
void isLogSink
void (null as unknown as Refusal)
