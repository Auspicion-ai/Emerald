import { createHash } from 'node:crypto'
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { limitValue } from '../../shared/emerald/canonical.js'
import { canonicalJsonString } from '../../shared/emerald/canonical-json.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import {
  validateGitProfileRecord,
  validateGitProfileSummary,
  type GitDirHandle,
  type GitProfileCatalog,
  type GitProfileId,
  type GitProfileRecord,
  type GitProfileRootResolver,
  type GitProfileSummary,
  type GitResolvedProfileRoots,
  type GitRootHandle
} from '../../shared/emerald/git.js'

declare const opaque: unique symbol

export interface ResolvedGitProfile {
  readonly record: GitProfileRecord
  readonly root: GitRootHandle
  readonly gitDir?: GitDirHandle
}

export interface GitProfileLoader {
  load(ctx: CorrelationContext): Outcome<GitProfileCatalog>
}

export type GitRefResolver = (ref: string, ctx: CorrelationContext) => Outcome<string>

export interface GitProfileServicesOptions {
  readonly userDataDir: string
  readonly resolveWorktreeRootRef: GitRefResolver
  readonly resolveGitDirRef?: GitRefResolver
  readonly snapshotFileName?: string
}

const ROOT_PATHS = new WeakMap<object, string>()
const DIR_PATHS = new WeakMap<object, string>()
const RECORD_PATHS = new WeakMap<object, string>()

function makeHandle(pathValue: string): GitRootHandle {
  const h = Object.freeze({ opaque: Symbol('emerald-git-root') }) as unknown as GitRootHandle
  ROOT_PATHS.set(h as unknown as object, pathValue)
  return h
}
function makeDirHandle(pathValue: string): GitDirHandle {
  const h = Object.freeze({ opaque: Symbol('emerald-git-dir') }) as unknown as GitDirHandle
  DIR_PATHS.set(h as unknown as object, pathValue)
  return h
}
export function gitRootPath(handle: GitRootHandle | undefined): string | undefined {
  return handle ? ROOT_PATHS.get(handle as unknown as object) : undefined
}
export function gitDirPath(handle: GitDirHandle | undefined): string | undefined {
  return handle ? DIR_PATHS.get(handle as unknown as object) : undefined
}
export function makeGitRootHandle(pathValue: string): GitRootHandle { return makeHandle(path.resolve(pathValue)) }
export function makeGitDirHandle(pathValue: string): GitDirHandle { return makeDirHandle(path.resolve(pathValue)) }

export function computeGitProfileVersion(record: Omit<GitProfileRecord, 'profileVersion'> | GitProfileRecord): string {
  const base = {
    profileId: record.profileId,
    label: record.label,
    projectId: record.projectId,
    readOnly: record.readOnly,
    worktreeRootRef: record.worktreeRootRef,
    ...(record.gitDirRef !== undefined ? { gitDirRef: record.gitDirRef } : {}),
    allowedPathPrefixes: [...record.allowedPathPrefixes],
    allowedExtensions: [...record.allowedExtensions],
    excludePaths: [...record.excludePaths],
    ...(record.commitAuthor !== undefined ? { commitAuthor: { ...record.commitAuthor } } : {}),
    approvedBy: record.approvedBy,
    approvedAt: record.approvedAt
  }
  return 'gv1-' + createHash('sha256').update(canonicalJsonString(base), 'utf8').digest('hex')
}

function within(parent: string, candidate: string): boolean {
  const rel = path.relative(parent, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
function overlaps(a: string, b: string): boolean { return within(a, b) || within(b, a) }

function noFollowRealDir(input: string): string | undefined {
  try {
    const st = lstatSync(input)
    if (st.isSymbolicLink() || !st.isDirectory()) return undefined
    const rp = realpathSync(input)
    const parent = path.dirname(input)
    if (parent !== input) {
      try {
        const pst = lstatSync(parent)
        if (pst.isSymbolicLink()) return undefined
      } catch { /* parent may be opaque mount path */ }
    }
    return rp
  } catch {
    return undefined
  }
}

export class GitProfileResolver implements GitProfileRootResolver {
  private readonly opts: GitProfileServicesOptions
  constructor(opts: GitProfileServicesOptions) { this.opts = opts }

  resolve(profile: GitProfileRecord, ctx: CorrelationContext): Outcome<GitResolvedProfileRoots> {
    try {
      const v = validateGitProfileRecord(profile, ctx)
      if (!v.ok) return refuse('GitProfileNotFound', ctx, { subject: typeof (profile as any)?.profileId === 'string' ? (profile as any).profileId : 'git-profile-catalog', detail: 'untrusted profile record' })
      const rootRef = this.opts.resolveWorktreeRootRef(v.value.worktreeRootRef, ctx)
      if (!rootRef.ok) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'untrusted worktree root reference' })
      if (typeof rootRef.value !== 'string' || !path.isAbsolute(rootRef.value)) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'untrusted worktree root reference' })
      const rootPath = noFollowRealDir(rootRef.value)
      if (!rootPath) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'worktree root unavailable or unsafe' })
      let dirHandle: GitDirHandle | undefined
      let dirPath: string | undefined
      if (v.value.gitDirRef !== undefined) {
        const resolver = this.opts.resolveGitDirRef
        if (!resolver) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'gitDir resolver unavailable' })
        const gd = resolver(v.value.gitDirRef, ctx)
        if (!gd.ok || typeof gd.value !== 'string' || !path.isAbsolute(gd.value)) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'untrusted gitDir reference' })
        dirPath = noFollowRealDir(gd.value)
        if (!dirPath) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'gitDir unavailable or unsafe' })
        dirHandle = makeDirHandle(dirPath)
      }
      const rootHandle = makeHandle(rootPath)
      return ok({ root: rootHandle, ...(dirHandle !== undefined ? { gitDir: dirHandle } : {}) })
    } catch {
      return refuse('GitProfileNotFound', ctx, { subject: typeof (profile as any)?.profileId === 'string' ? (profile as any).profileId : 'git-profile-catalog', detail: 'profile resolution failed' })
    }
  }

  resolveSnapshot(profiles: readonly GitProfileRecord[], ctx: CorrelationContext): Outcome<ReadonlyMap<GitProfileId, GitResolvedProfileRoots>> {
    try {
      if (!Array.isArray(profiles)) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'invalid profile snapshot' })
      if (profiles.length > limitValue('MAX_GIT_PROFILES')) return refuse('OversizeInput', ctx, { subject: 'git-profile-catalog', field: '/profiles', detail: 'profile count exceeds MAX_GIT_PROFILES' })
      const resolved = new Map<GitProfileId, GitResolvedProfileRoots>()
      const seen = new Set<string>()
      const domains: Array<{ profileId: string; path: string }> = []
      for (const p of profiles) {
        const pid = typeof (p as any)?.profileId === 'string' ? (p as any).profileId : 'git-profile-catalog'
        if (seen.has(pid)) return refuse('GitProfileNotFound', ctx, { subject: pid, detail: 'duplicate profile id' })
        seen.add(pid)
        const r = this.resolve(p, ctx)
        if (!r.ok) return r
        const rootPath = gitRootPath(r.value.root)!
        const rootDomain = { profileId: pid, path: rootPath }
        for (const other of domains) {
          if (overlaps(other.path, rootPath)) return refuse('GitProfileNotFound', ctx, { subject: pid, detail: 'overlapping profile trust domain' })
        }
        domains.push(rootDomain)
        if (r.value.gitDir) {
          const dirPath = gitDirPath(r.value.gitDir)!
          for (const other of domains) {
            if (other.profileId !== pid && overlaps(other.path, dirPath)) return refuse('GitProfileNotFound', ctx, { subject: pid, detail: 'overlapping gitDir trust domain' })
          }
          domains.push({ profileId: pid, path: dirPath })
        }
        resolved.set(pid, r.value)
      }
      return ok(resolved)
    } catch {
      return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'snapshot resolution failed' })
    }
  }
}

interface SnapshotSource {
  snapshotRecords(ctx: CorrelationContext): Outcome<readonly GitProfileRecord[]>
}

export function snapshotRecordsOf(catalog: GitProfileCatalog, ctx: CorrelationContext): Outcome<readonly GitProfileRecord[]> {
  const maybe = catalog as unknown as Partial<SnapshotSource>
  if (typeof maybe.snapshotRecords === 'function') return maybe.snapshotRecords(ctx)
  const listed = catalog.list(ctx)
  if (!listed.ok) return listed as unknown as Outcome<never>
  const records: GitProfileRecord[] = []
  for (const s of listed.value) {
    const rec = catalog.get(s.profileId, ctx)
    if (!rec.ok) return rec
    records.push(rec.value)
  }
  return ok(records)
}

export function resolveProfileForOperation(
  catalog: GitProfileCatalog,
  resolver: GitProfileRootResolver,
  profileId: GitProfileId,
  ctx: CorrelationContext
): Outcome<ResolvedGitProfile> {
  const rec = catalog.get(profileId, ctx)
  if (!rec.ok) return rec.refusal.name === 'OversizeInput' ? rec : refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'profile not found or not approved' })
  // Validate candidate snapshot atomically before any handle is issued.
  const all = snapshotRecordsOf(catalog, ctx)
  if (!all.ok) return all.refusal.name === 'OversizeInput' ? all as Outcome<never> : refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'profile snapshot untrusted' })
  const snap = resolver.resolveSnapshot(all.value, ctx)
  if (!snap.ok) return snap
  const roots = snap.value.get(profileId)
  if (!roots) {
    const single = resolver.resolve(rec.value, ctx)
    if (!single.ok) return single
    return ok({ record: rec.value, root: single.value.root, ...(single.value.gitDir !== undefined ? { gitDir: single.value.gitDir } : {}) })
  }
  return ok({ record: rec.value, root: roots.root, ...(roots.gitDir !== undefined ? { gitDir: roots.gitDir } : {}) })
}

function readClosedSnapshot(pathValue: string, ctx: CorrelationContext): Outcome<Record<string, unknown>> {
  let fd: number | undefined
  try {
    const st = lstatSync(pathValue)
    if (st.isSymbolicLink() || !st.isFile()) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot must be regular file' })
    if ((st.mode & 0o777) !== 0o600) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot mode must be 0600' })
    fd = openSync(pathValue, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const fst = fstatSync(fd)
    if (!fst.isFile() || (fst.mode & 0o777) !== 0o600) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot untrusted' })
    if (fst.size > 1048576) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot too large' })
    const raw = readFileSync(fd, 'utf8')
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot malformed' }) }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot malformed' })
    const obj = parsed as Record<string, unknown>
    for (const k of Object.keys(obj)) if (k !== 'schema' && k !== 'profiles') return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot closed schema violation' })
    if (obj.schema !== 'emerald-git-profiles/1' || !Array.isArray(obj.profiles)) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot closed schema violation' })
    return ok(obj)
  } catch {
    return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'profile snapshot unavailable' })
  } finally {
    if (fd !== undefined) { try { closeSync(fd) } catch { /* ignore */ } }
  }
}

export class GitProfileFileCatalog implements GitProfileCatalog, SnapshotSource {
  private readonly snapshotPath: string
  private records: readonly GitProfileRecord[] = []

  constructor(pathValue: string) { this.snapshotPath = path.resolve(pathValue) }

  get path(): string { return this.snapshotPath }

  snapshotRecords(_ctx: CorrelationContext): Outcome<readonly GitProfileRecord[]> {
    return ok(this.records)
  }

  loadRecords(ctx: CorrelationContext): Outcome<readonly GitProfileRecord[]> {
    const raw = readClosedSnapshot(this.snapshotPath, ctx)
    if (!raw.ok) return raw as Outcome<never>
    const profiles = raw.value.profiles as unknown[]
    if (profiles.length > limitValue('MAX_GIT_PROFILES')) return refuse('OversizeInput', ctx, { subject: 'git-profile-catalog', field: '/profiles', detail: 'profile count exceeds MAX_GIT_PROFILES' })
    const out: GitProfileRecord[] = []
    const ids = new Set<string>()
    for (let i = 0; i < profiles.length; i += 1) {
      const v = validateGitProfileRecord(profiles[i], ctx)
      if (!v.ok) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'malformed or unapproved profile record' })
      if (ids.has(v.value.profileId)) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'duplicate profile id' })
      const expected = computeGitProfileVersion(v.value)
      if (v.value.profileVersion !== expected) return refuse('GitProfileNotFound', ctx, { subject: v.value.profileId, detail: 'profile version mismatch' })
      ids.add(v.value.profileId)
      out.push(v.value)
    }
    return ok(out)
  }

  reload(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]> {
    const loaded = this.loadRecords(ctx)
    if (!loaded.ok) return loaded as unknown as Outcome<never>
    // Atomic validated swap: only publish after full validation.
    this.records = loaded.value
    return ok(this.records.map((r) => ({ profileId: r.profileId, label: r.label, projectId: r.projectId, readOnly: r.readOnly })))
  }

  load(ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]> { return this.reload(ctx) }

  list(_ctx: CorrelationContext): Outcome<readonly GitProfileSummary[]> {
    return ok(this.records.map((r) => ({ profileId: r.profileId, label: r.label, projectId: r.projectId, readOnly: r.readOnly })))
  }

  get(profileId: GitProfileId, ctx: CorrelationContext): Outcome<GitProfileRecord> {
    const found = this.records.find((r) => r.profileId === profileId)
    if (!found) return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'unknown profile' })
    return ok(found)
  }
}

export interface GitProfileServices {
  readonly catalog: GitProfileFileCatalog
  readonly resolver: GitProfileRootResolver
  readonly reload: (ctx: CorrelationContext) => Outcome<readonly GitProfileSummary[]>
}

export function createGitProfileServices(opts: GitProfileServicesOptions): GitProfileServices {
  const dir = opts.snapshotFileName ?? 'emerald-git-profiles.json'
  const filePath = path.resolve(opts.userDataDir, dir)
  const catalog = new GitProfileFileCatalog(filePath)
  const resolver = new GitProfileResolver(opts)
  try { catalog.reload({ correlationId: 'git-profile-init' }) } catch { /* initial load fails closed to empty snapshot */ }
  return { catalog, resolver, reload: (ctx) => catalog.reload(ctx) }
}

export interface GitFileProfileFixtureRow {
  readonly profileId: string
  readonly label: string
  readonly projectId: string
  readonly readOnly: boolean
  readonly worktreeRootRef: string
  readonly gitDirRef?: string
  readonly allowedPathPrefixes: readonly string[]
  readonly allowedExtensions: readonly string[]
  readonly excludePaths: readonly string[]
  readonly commitAuthor?: { readonly name: string; readonly email: string }
  readonly approvedBy: string
  readonly approvedAt: string
}

export function withComputedProfileVersion(row: GitFileProfileFixtureRow): GitProfileRecord {
  const base = { ...row }
  const version = computeGitProfileVersion(base as any)
  return {
    ...base,
    profileVersion: version
  }
}

export function createStaticProfileCatalog(records: readonly GitProfileRecord[]): GitProfileCatalog & SnapshotSource {
  const map = new Map(records.map((r) => [r.profileId, r]))
  return {
    list(ctx) {
      const out: GitProfileSummary[] = []
      for (const r of map.values()) {
        const s = validateGitProfileSummary({ profileId: r.profileId, label: r.label, projectId: r.projectId, readOnly: r.readOnly }, ctx)
        if (!s.ok) return s
        out.push(s.value)
      }
      return ok(out)
    },
    get(profileId, ctx) {
      const r = map.get(profileId)
      if (!r) return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'unknown profile' })
      const v = validateGitProfileRecord(r, ctx)
      if (!v.ok) return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'untrusted profile' })
      return v
    },
    snapshotRecords(ctx) {
      const out: GitProfileRecord[] = []
      for (const r of map.values()) {
        const v = validateGitProfileRecord(r, ctx)
        if (!v.ok) return refuse('GitProfileNotFound', ctx, { subject: 'git-profile-catalog', detail: 'untrusted profile snapshot' })
        out.push(v.value)
      }
      if (out.length > limitValue('MAX_GIT_PROFILES')) return refuse('OversizeInput', ctx, { subject: 'git-profile-catalog', detail: 'profile count exceeds MAX_GIT_PROFILES' })
      return ok(out)
    }
  }
}

void RECORD_PATHS
