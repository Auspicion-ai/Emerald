import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { CONTRACTS } from '../../../src/shared/emerald/canonical.js'
import { AGENT_FENCE_RESERVED_ARG_KEYS } from '../../../src/shared/emerald/agent-fence.js'
import { canonicalJsonString } from '../../../src/shared/emerald/canonical-json.js'
import { ok, refuse, type Outcome } from '../../../src/shared/emerald/result.js'
import { GIT_ABSENT_GRAPH_HASH, GIT_RESERVED_ARG_KEYS, type GitProfileRecord } from '../../../src/shared/emerald/git.js'
import { createCodeGraphPort } from '../../../src/code-graph/ports.js'
import { parseFile } from '../../../src/code-graph/parser-registry.js'
import { FakeGitPort, makeFakeGitSpawn } from '../../../tests/harness/git-fakes.js'
import {
  computeGitProfileVersion,
  createGitProfileServices,
  createStaticProfileCatalog,
  GitProfileFileCatalog,
  GitProfileResolver,
  makeGitDirHandle,
  makeGitRootHandle,
  withComputedProfileVersion,
  type GitProfileServicesOptions
} from '../../../src/modules/emerald-git/profiles.js'
import { ProfileLockManagerImpl, acquireProfileLease, runWithProfileLease } from '../../../src/modules/emerald-git/locks.js'
import { PathJail, validateManagedPath } from '../../../src/modules/emerald-git/path-jail.js'
import { RepositoryAdmissionScanner } from '../../../src/modules/emerald-git/admission.js'
import { GitProcessRunner } from '../../../src/modules/emerald-git/git-process.js'
import { GitChildProcessAdapter } from '../../../src/modules/emerald-git/git-port.js'
import { InMemoryGitPreviewStore } from '../../../src/modules/emerald-git/preview-store.js'
import { EmeraldGitModule } from '../../../src/modules/emerald-git/main.js'
import { GIT_TOOL_NAMES, reservedGitArgKeys, validateToolBusinessArgs, type GitToolName } from '../../../src/modules/emerald-git/tools.js'
import { authorGitPane, authorGitDiffView } from '../../../src/modules/emerald-git/pane.js'
import { GIT_MANIFEST } from '../../../src/modules/emerald-git/manifest.js'
import { denyActiveFence } from '../../../src/modules/emerald-git/fence.js'

const CORR = 'corr-00000001'
const REQ = 'req-00000001'
const ctx = { correlationId: CORR }
const FIXED_NOW = '2026-01-01T00:00:00.000Z'
const clock = { now: (): string => FIXED_NOW }
const fixedRandom = (n: number): Uint8Array => new Uint8Array(n).fill(0xab)

function temp(prefix: string): string { return mkdtempSync(path.join(os.tmpdir(), `emerald-${prefix}-`)) }

function makeRoot(): string {
  const root = temp('root')
  const gitDir = path.join(root, '.git')
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(path.join(gitDir, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n', 'utf8')
  writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
  mkdirSync(path.join(root, 'src'), { recursive: true })
  return root
}

function makeProfile(overrides: Partial<GitProfileRecord> = {}): GitProfileRecord {
  const base = {
    profileId: 'gitp-alpha',
    label: 'Alpha',
    projectId: 'prj-emerald',
    readOnly: false,
    worktreeRootRef: 'root-ref-1',
    allowedPathPrefixes: ['src'],
    allowedExtensions: ['.ts'],
    excludePaths: [],
    approvedBy: 'operator',
    approvedAt: FIXED_NOW
  }
  return withComputedProfileVersion({ ...base, ...overrides } as any) as GitProfileRecord
}

function makeMainEnv(opts: { readOnly?: boolean; port?: FakeGitPort; logs?: any[]; events?: any[]; root?: string; extraProfiles?: GitProfileRecord[] } = {}) {
  const root = opts.root ?? makeRoot()
  const rootMap = new Map<string, string>([['root-ref-1', root]])
  const profile = makeProfile({ readOnly: opts.readOnly === true })
  const profiles = createStaticProfileCatalog([profile, ...(opts.extraProfiles ?? [])])
  const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: (ref, c) => rootMap.has(ref) ? ok(rootMap.get(ref)!) : refuse('GitProfileNotFound', c, { subject: 'profile' }) })
  const port = opts.port ?? new FakeGitPort()
  const logs = opts.logs ?? []
  const events = opts.events ?? []
  const declarations: any[] = []
  const catalog = { declare: (input: any) => { declarations.push(input); return ok({ module: input.module, entries: [], mcpEntries: [] }) } }
  const previews = new InMemoryGitPreviewStore()
  const locks = new ProfileLockManagerImpl()
  const codeGraph = createCodeGraphPort({ clock })
  const store: any = {
    getProject: async () => refuse('ProjectNotFound', ctx),
    listFiles: async () => ok([]),
    getFileDocument: async () => refuse('DocumentNotFound', ctx),
    getFencedFileDocument: async () => refuse('DocumentNotFound', ctx),
    getFileDocuments: async () => ok([]),
    readDocumentNode: async () => refuse('DocumentNotFound', ctx),
    subscribeChanges: async () => ok({ cursor: '0', events: [] })
  }
  const eventBus = {
    emit(name: string, data: unknown, o?: any) { events.push({ name, data, opts: o }) },
    on() { return () => undefined },
    subscribe() { return () => undefined }
  }
  const mod = new EmeraldGitModule({
    port,
    store,
    graph: codeGraph,
    catalog: catalog as any,
    profiles,
    rootResolver: resolver,
    locks,
    previews,
    events: eventBus as any,
    clock,
    logger: { write: (r: any) => logs.push(r) } as any,
    randomBytes: fixedRandom
  })
  return { root, profile, profiles, resolver, port, logs, events, declarations, mod, previews, locks, codeGraph, store, rootMap }
}

function makeToolCtx(overrides: Record<string, unknown> = {}): any {
  return {
    principal: 'window-admin', actor: 'window-admin', authorship: 'Operator', roles: ['admin'], kind: 'human',
    transport: 'window', origin: 'human', correlationId: CORR, requestId: REQ, tool: 'emerald.git.status', at: FIXED_NOW,
    invocation: {}, review: { policyEnabled: false, reviewGated: false, stageRequired: false, explicitHumanStaging: false, allowSameHumanApproval: false, appliesToActions: ['approve', 'approve-all'], actingAgent: { principalId: 'window-admin', transport: 'window', tool: 'emerald.git.status', correlationId: CORR } },
    ...overrides
  }
}

describe('git management profiles and locks', () => {
  it('loads mode-0600 closed profile snapshots atomically, computes profileVersion, and fails closed on unsafe reload/caps', async () => {
    const dir = temp('profiles')
    const root = makeRoot()
    const row = { ...makeProfile(), profileVersion: undefined } as any
    delete row.profileVersion
    const { profileVersion: _v, ...withoutVersion } = makeProfile()
    const record = withComputedProfileVersion(withoutVersion as any)
    const file = path.join(dir, 'emerald-git-profiles.json')
    writeFileSync(file, JSON.stringify({ schema: 'emerald-git-profiles/1', profiles: [record] }), { mode: 0o600 })
    chmodSync(file, 0o600)
    const svc = createGitProfileServices({ userDataDir: dir, resolveWorktreeRootRef: (ref, c) => ref === 'root-ref-1' ? ok(root) : refuse('GitProfileNotFound', c) })
    expect(svc.catalog.list(ctx).ok).toBe(true)
    const loaded = svc.catalog.get('gitp-alpha', ctx)
    expect(loaded.ok).toBe(true)
    // invalid reload preserves previous validated snapshot
    writeFileSync(file, JSON.stringify({ schema: 'emerald-git-profiles/1', profiles: [{ ...record, profileVersion: 'tampered' }] }), 'utf8')
    const bad = svc.reload(ctx)
    expect(!bad.ok && bad.refusal.name).toBe('GitProfileNotFound')
    expect(svc.catalog.get('gitp-alpha', ctx).ok).toBe(true)
    // unsafe mode refused
    writeFileSync(file, JSON.stringify({ schema: 'emerald-git-profiles/1', profiles: [record] }), 'utf8')
    chmodSync(file, 0o644)
    const modeBad = svc.reload(ctx)
    expect(!modeBad.ok && modeBad.refusal.name).toBe('GitProfileNotFound')
    // symlink refused
    const link = path.join(dir, 'link.json')
    symlinkSync(file, link)
    const linked = new GitProfileFileCatalog(link)
    const symlinkBad = linked.reload(ctx)
    expect(!symlinkBad.ok && symlinkBad.refusal.name).toBe('GitProfileNotFound')
    // cap
    writeFileSync(file, JSON.stringify({ schema: 'emerald-git-profiles/1', profiles: Array.from({ length: 33 }, (_, i) => ({ ...record, profileId: `gitp-${i}` })) }), 'utf8')
    chmodSync(file, 0o600)
    const cap = svc.reload(ctx)
    expect(!cap.ok && cap.refusal.name).toBe('OversizeInput')
  })

  it('resolves profile snapshots atomically and rejects duplicate/overlapping root domains', () => {
    const rootA = makeRoot()
    const rootB = path.join(rootA, 'nested')
    mkdirSync(rootB, { recursive: true })
    writeFileSync(path.join(rootB, '.git'), 'gitdir: x\n')
    const resolver = new GitProfileResolver({ userDataDir: rootA, resolveWorktreeRootRef: (ref, c) => ref === 'a' ? ok(rootA) : ref === 'b' ? ok(rootB) : refuse('GitProfileNotFound', c) })
    const pA = makeProfile({ profileId: 'gitp-a', worktreeRootRef: 'a' })
    const pB = makeProfile({ profileId: 'gitp-b', worktreeRootRef: 'b' })
    const overlap = resolver.resolveSnapshot([pA, pB], ctx)
    expect(!overlap.ok && overlap.refusal.name).toBe('GitProfileNotFound')
    const dup = resolver.resolveSnapshot([pA, pA], ctx)
    expect(!dup.ok && dup.refusal.name).toBe('GitProfileNotFound')
    // duplicate opaque handles from same root are rejected before any map publication
    const sameRoot = resolver.resolveSnapshot([pA, { ...pB, worktreeRootRef: 'a' }], ctx)
    expect(!sameRoot.ok && sameRoot.refusal.name).toBe('GitProfileNotFound')
  })

  it('enforces non-blocking shared/exclusive profile locks with re-entrant exclusive leases', async () => {
    const locks = new ProfileLockManagerImpl()
    const first = locks.acquire('gitp-alpha', 'exclusive', ctx)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const blocked = locks.acquire('gitp-alpha', 'shared', ctx)
    expect(!blocked.ok && blocked.refusal.name).toBe('ConflictError')
    const other = locks.acquire('gitp-beta', 'shared', ctx)
    expect(other.ok).toBe(true)
    if (other.ok) other.value()
    // nested in a different async context still conflicts; same async context re-enters within lease runner
    const nested = await locks.runWithLease('gitp-gamma', 'exclusive', ctx, async () => {
      const lease = locks.acquire('gitp-gamma', 'exclusive', ctx)
      expect(lease.ok).toBe(true)
      if (lease.ok) lease.value()
      return ok('ok')
    })
    expect(nested.ok).toBe(true)
    first.value()
    const shared1 = locks.acquire('gitp-alpha', 'shared', ctx)
    expect(shared1.ok).toBe(true)
    if (shared1.ok) shared1.value()
  })
})

describe('path jail, admission, and GitPort adapter', () => {
  it('jails reads/writes with no-follow checks and enforces profile managed scope', async () => {
    const root = makeRoot()
    const jail = new PathJail()
    const handle = makeGitRootHandle(root)
    const p = makeProfile({ allowedPathPrefixes: ['src'], allowedExtensions: ['.ts'], excludePaths: ['src/vendor'] })
    expect(validateManagedPath(p, 'src/a.ts', ctx).ok).toBe(true)
    expect((validateManagedPath(p, 'src/a.py', ctx) as any).refusal.name).toBe('PathOutsideProject')
    expect((validateManagedPath(p, 'lib/a.ts', ctx) as any).refusal.name).toBe('PathOutsideProject')
    expect((validateManagedPath(p, 'src/vendor/a.ts', ctx) as any).refusal.name).toBe('PathOutsideProject')
    expect((validateManagedPath(p, '.git/config', ctx) as any).refusal.name).toBe('PathInvalid')
    // write absent then read
    const w = await jail.guardedWrite(handle, p.profileId, 'src/a.ts', 'export const a = 1;\n', { kind: 'absent' }, ctx)
    expect(w.ok).toBe(true)
    const r = await jail.readFile(handle, p.profileId, 'src/a.ts', ctx)
    expect(r.ok && r.value.text === 'export const a = 1;\n').toBe(true)
    // absent guard conflict on existing
    const conflict = await jail.guardedWrite(handle, p.profileId, 'src/a.ts', 'x', { kind: 'absent' }, ctx)
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    // sha guard mismatch
    const shaBad = await jail.guardedWrite(handle, p.profileId, 'src/a.ts', 'x', { kind: 'sha256', sha256: '0'.repeat(64) }, ctx)
    expect(!shaBad.ok && shaBad.refusal.name).toBe('ConflictError')
    // sha guard match replaces atomically
    const sha = createHash('sha256').update('export const a = 1;\n').digest('hex')
    const shaOk = await jail.guardedWrite(handle, p.profileId, 'src/a.ts', 'export const a = 2;\n', { kind: 'sha256', sha256: sha }, ctx)
    expect(shaOk.ok).toBe(true)
    // symlink refused
    const outside = temp('outside')
    writeFileSync(path.join(outside, 'secret.ts'), 'secret', 'utf8')
    symlinkSync(path.join(outside, 'secret.ts'), path.join(root, 'src', 'link.ts'))
    const linkRead = await jail.readFile(handle, p.profileId, 'src/link.ts', ctx)
    expect(!linkRead.ok && linkRead.refusal.name).toBe('PathOutsideProject')
    // intermediate symlink directory refused without following
    symlinkSync(outside, path.join(root, 'src', 'linkdir'))
    const intermediate = await jail.readFile(handle, p.profileId, 'src/linkdir/secret.ts', ctx)
    expect(!intermediate.ok && intermediate.refusal.name).toBe('PathOutsideProject')
    const list = await jail.listFiles(handle, p.profileId, ctx)
    expect(!list.ok && list.refusal.name).toBe('PathOutsideProject')
  })

  it('admission rejects unsafe config/attributes/hooks/remotes and accepts safe repo', async () => {
    const scanner = new RepositoryAdmissionScanner()
    const root = makeRoot()
    const handle = makeGitRootHandle(root)
    const profile = makeProfile()
    const resolved = { record: profile, root: handle }
    expect((await scanner.scan({ profile: resolved as any, ctx })).ok).toBe(true)
    const cfg = path.join(root, '.git', 'config')
    const cases: Array<[string, string]> = [
      ['include', '[include]\n\tpath = /tmp/evil\n'],
      ['hooksPath', '[core]\n\thooksPath = /tmp/evil\n'],
      ['bare', '[core]\n\tbare = true\n'],
      ['remote', '[remote "origin"]\n\turl = https://evil\n'],
      ['credential', '[credential]\n\thelper = store\n'],
      ['filter', '[filter "x"]\n\tclean = sh -c evil\n'],
      ['fsmonitor', '[core]\n\tfsmonitor = evil\n'],
      ['worktree', '[core]\n\tworktree = ../evil\n'],
      ['partialClone', '[extensions]\n\tpartialClone = origin\n'],
      ['merge', '[merge "evil"]\n\tdriver = sh -c evil\n'],
      ['bareYes', '[core]\n\tbare = yes\n']
    ]
    for (const [name, text] of cases) {
      writeFileSync(cfg, text, 'utf8')
      const out = await scanner.scan({ profile: resolved as any, ctx })
      expect(!out.ok && out.refusal.name, name).toBe('OperationUnsupported')
      expect(!out.ok && out.refusal.detail?.includes('/tmp')).toBe(false)
    }
    writeFileSync(cfg, '[merge]\n\tconflictStyle = diff3\n\trenormalize = true\n', 'utf8')
    const benignMerge = await scanner.scan({ profile: resolved as any, ctx })
    expect(benignMerge.ok).toBe(true)
    writeFileSync(cfg, '[core]\n\trepositoryformatversion = 0\n', 'utf8')
    writeFileSync(path.join(root, '.gitattributes'), '*.ts filter=evil\n', 'utf8')
    const attr = await scanner.scan({ profile: resolved as any, ctx })
    expect(!attr.ok && attr.refusal.name).toBe('OperationUnsupported')
    writeFileSync(path.join(root, '.gitattributes'), '*.ts text=auto\n', 'utf8')
    const hooks = path.join(root, '.git', 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(path.join(hooks, 'pre-commit'), 0o755)
    const hookOut = await scanner.scan({ profile: resolved as any, ctx })
    expect(!hookOut.ok && hookOut.refusal.name).toBe('OperationUnsupported')
    // nested symlinked attributes refused
    const hooksDir = path.join(root, '.git', 'hooks')
    for (const name of ['pre-commit']) {
      try { (await import('node:fs')).unlinkSync(path.join(hooksDir, name)) } catch { /* ignore */ }
    }
    const outsideAttr = path.join(temp('attr'), 'evil.gitattributes')
    writeFileSync(outsideAttr, '*.ts filter=evil\n')
    mkdirSync(path.join(root, 'src', 'nested'), { recursive: true })
    symlinkSync(outsideAttr, path.join(root, 'src', 'nested', '.gitattributes'))
    const nestedSymlink = await scanner.scan({ profile: resolved as any, ctx })
    expect(!nestedSymlink.ok && nestedSymlink.refusal.name).toBe('OperationUnsupported')
  })

  it('rejects linked-worktree pointer escape and unsafe symlinks as PathOutsideProject', async () => {
    const root = temp('linked-root')
    const outside = temp('linked')
    const gitDir = path.join(outside, 'real-git')
    mkdirSync(gitDir, { recursive: true })
    writeFileSync(path.join(gitDir, 'config'), '[core]\n\trepositoryformatversion = 0\n', 'utf8')
    writeFileSync(path.join(root, '.git'), 'gitdir: ../../' + path.relative(path.dirname(root), gitDir) + '\n', 'utf8')
    const scanner = new RepositoryAdmissionScanner()
    const profile = makeProfile()
    const out = await scanner.scan({ profile: { record: profile, root: makeGitRootHandle(root) } as any, ctx })
    expect(!out.ok && out.refusal.name).toBe('PathOutsideProject')
  })

  it('spawns sanitized read-only git with caps, timeout, argv allowlist, and parses status/diff/log/branches', async () => {
    const root = makeRoot()
    const handle = makeGitRootHandle(root)
    const profile = makeProfile()
    const catalog = createStaticProfileCatalog([profile])
    const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: () => ok(root) })
    const locks = new ProfileLockManagerImpl()
    const jail = new PathJail()
    const admissions = { scans: 0, scan: async () => { admissions.scans += 1; return ok(true as const) } }
    const spawn = makeFakeGitSpawn((args: string[]) => {
      if (args.includes('status')) return { stdout: '# branch.oid ' + 'a'.repeat(40) + '\n# branch.head main\n1 .M N... 100644 100644 100644 ' + 'a'.repeat(40) + ' ' + 'a'.repeat(40) + ' src/a.ts\n? src/b.ts\n? lib/unmanaged.ts\n' }
      if (args.includes('diff')) return { stdout: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n' }
      if (args.includes('log')) return { stdout: 'a'.repeat(40) + '\x1fsubject\x1fauthor\x1f2026-01-01T00:00:00Z\x1f\n' }
      if (args.includes('for-each-ref')) return { stdout: 'main\t' + 'a'.repeat(40) + '\t*\n' }
      return { stdout: '' }
    })
    const adapter = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: spawn.spawnProcess })
    })
    const st = await adapter.status({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(st.ok).toBe(true)
    if (st.ok) {
      expect(st.value.branch).toBe('main')
      expect(st.value.entries.map((e) => e.path)).toEqual(['src/a.ts', 'src/b.ts'])
      expect(st.value.clean).toBe(false)
    }
    const call = spawn.calls[0]!
    expect(call.executable).toBe('/usr/bin/git')
    expect(call.args[0]).toBe('--no-pager')
    expect(call.args).toContain('--no-optional-locks')
    expect(call.args).toContain('core.fsmonitor=false')
    expect(call.opts.shell).toBe(false)
    expect(call.opts.env.GIT_OPTIONAL_LOCKS).toBe('0')
    expect(call.opts.env.GIT_CONFIG_NOSYSTEM).toBe('1')
    expect(call.opts.env.GIT_SSH_COMMAND).toBe('false')
    expect(call.opts.env.GIT_DIR).toBeUndefined()
    expect(admissions.scans).toBe(1)
    const diff = await adapter.diff({ profileId: 'gitp-alpha', mode: 'worktree', correlationId: CORR })
    expect(diff.ok && diff.value.files[0]?.hunks[0]?.lines.length).toBe(2)
    const log = await adapter.log({ profileId: 'gitp-alpha', limit: 5, correlationId: CORR })
    expect(log.ok && log.value.entries[0]?.subject).toBe('subject')
    const branches = await adapter.branches({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(branches.ok && branches.value.current).toBe('main')
  })

  it('kills timed-out/oversized child process and maps spawn errors without leaking raw output', async () => {
    const root = makeRoot()
    const profile = makeProfile()
    const catalog = createStaticProfileCatalog([profile])
    const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: () => ok(root) })
    const locks = new ProfileLockManagerImpl()
    const jail = new PathJail()
    const admissions = { scan: async () => ok(true as const) }
    const timeouts: Array<() => void> = []
    const spawnHang = makeFakeGitSpawn([{ hang: true }])
    const adapterHang = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({
        spawnProcess: spawnHang.spawnProcess,
        killGraceMs: 1,
        setTimer: (fn, ms) => { timeouts.push(fn); if (ms <= 5) setImmediate(fn); return 1 },
        clearTimer: () => undefined
      }),
      timeoutMs: 5
    })
    const timed = await adapterHang.status({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(!timed.ok && timed.refusal.name).toBe('ProviderError')
    const spawnCap = makeFakeGitSpawn([{ stdout: 'x'.repeat(20) }])
    const adapterCap = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: spawnCap.spawnProcess }),
      limits: { MAX_GIT_OUTPUT_BYTES: 8 }
    })
    const cap = await adapterCap.status({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(!cap.ok && cap.refusal.name).toBe('OversizeInput')
    expect(!cap.ok && cap.refusal.detail).not.toContain('xxxxxxxx')
    const spawnErr = makeFakeGitSpawn([{ errorCode: 'ENOENT' }])
    const adapterErr = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: spawnErr.spawnProcess })
    })
    const unavail = await adapterErr.status({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(!unavail.ok && unavail.refusal.name).toBe('ProviderUnavailable')
    expect(locks.isHeld('gitp-alpha')).toBe(false)
  })

  it('reads/writes through adapter with guarded write, post-write verification, and zero index writes for read tools', async () => {
    const root = makeRoot()
    const profile = makeProfile()
    const catalog = createStaticProfileCatalog([profile])
    const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: () => ok(root) })
    const locks = new ProfileLockManagerImpl()
    const jail = new PathJail()
    const admissions = { scan: async () => ok(true as const) }
    const spawn = makeFakeGitSpawn([{ stdout: '# branch.oid ' + 'a'.repeat(40) + '\n# branch.head main\n' }])
    const adapter = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: spawn.spawnProcess })
    })
    await fs.writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n', 'utf8')
    const listed = await adapter.listFiles({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(listed.ok && listed.value.files.map((f) => f.path)).toEqual(['src/a.ts'])
    const read = await adapter.readFile({ profileId: 'gitp-alpha', path: 'src/a.ts', correlationId: CORR })
    expect(read.ok && read.value.text).toBe('export const a = 1;\n')
    const written = await adapter.writeFile({ profileId: 'gitp-alpha', path: 'src/b.ts', text: 'export const b = 2;\n', guard: { kind: 'absent' }, correlationId: CORR })
    expect(written.ok).toBe(true)
    const conflict = await adapter.writeFile({ profileId: 'gitp-alpha', path: 'src/b.ts', text: 'x', guard: { kind: 'absent' }, correlationId: CORR })
    expect(!conflict.ok && conflict.refusal.name).toBe('ConflictError')
    const bad = await adapter.writeFile({ profileId: 'gitp-alpha', path: 'src/b.ts', text: 'x', guard: { kind: 'sha256', sha256: '0'.repeat(64) }, correlationId: CORR })
    expect(!bad.ok && bad.refusal.name).toBe('ConflictError')
  })
})

describe('GitPort commit identity and per-spawn admission', () => {
  it('applies operator commitAuthor identity only from profile and re-scans admission before every commit spawn', async () => {
    const root = makeRoot()
    const profile = makeProfile({ commitAuthor: { name: 'Operator One', email: 'op@example.com' } })
    const catalog = createStaticProfileCatalog([profile])
    const resolver = new GitProfileResolver({ userDataDir: root, resolveWorktreeRootRef: () => ok(root) })
    const locks = new ProfileLockManagerImpl()
    const jail = new PathJail()
    const admissions = { scans: 0, scan: async () => { admissions.scans += 1; return ok(true as const) } }
    const spawn = makeFakeGitSpawn((args: string[]) => {
      if (args.includes('commit')) return { stdout: '[main (root-commit) abc1234] init\n 1 file changed, 1 insertion(+)\n' }
      if (args.includes('rev-parse')) return { stdout: 'a'.repeat(40) + '\n' }
      if (args.includes('symbolic-ref')) return { stdout: 'main\n' }
      return { stdout: '' }
    })
    const adapter = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: spawn.spawnProcess })
    })
    const out = await adapter.commit({ profileId: 'gitp-alpha', message: 'init', correlationId: CORR })
    expect(out.ok, JSON.stringify(out)).toBe(true)
    if (out.ok) expect(out.value.filesCommitted).toBe(1)
    expect(admissions.scans).toBe(3)
    expect(spawn.calls.length).toBe(3)
    for (const call of spawn.calls) {
      expect(call.args).toContain('user.name=Operator One')
      expect(call.args).toContain('user.email=op@example.com')
      expect(call.opts.env.GIT_AUTHOR_NAME).toBe('Operator One')
      expect(call.opts.env.GIT_AUTHOR_EMAIL).toBe('op@example.com')
      expect(call.opts.env.GIT_COMMITTER_EMAIL).toBe('op@example.com')
    }
    // no profile commitAuthor uses fixed internal fallback identity
    const fallbackProfile = makeProfile({ profileId: 'gitp-fallback' })
    const fallbackCatalog = createStaticProfileCatalog([fallbackProfile])
    const fallbackSpawn = makeFakeGitSpawn((args: string[]) => {
      if (args.includes('commit')) return { stdout: '[main (root-commit) abc1234] init\n 1 file changed, 1 insertion(+)\n' }
      if (args.includes('rev-parse')) return { stdout: 'a'.repeat(40) + '\n' }
      if (args.includes('symbolic-ref')) return { stdout: 'main\n' }
      return { stdout: '' }
    })
    const fallbackAdapter = new GitChildProcessAdapter({
      executable: '/usr/bin/git', jail, admission: admissions as any, locks, profiles: fallbackCatalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: fallbackSpawn.spawnProcess })
    })
    const fallback = await fallbackAdapter.commit({ profileId: 'gitp-fallback', message: 'init', correlationId: CORR })
    expect(fallback.ok).toBe(true)
    expect(fallbackSpawn.calls[0]!.args).toContain('user.name=Emerald Git')
    expect(fallbackSpawn.calls[0]!.args).toContain('user.email=emerald-git@localhost')
    // relative executable refused before spawn
    const badSpawn = makeFakeGitSpawn([{ stdout: '' }])
    const bad = new GitChildProcessAdapter({
      executable: 'git', jail, admission: admissions as any, locks, profiles: catalog, rootResolver: resolver, clock,
      process: new GitProcessRunner({ spawnProcess: badSpawn.spawnProcess })
    })
    const rel = await bad.status({ profileId: 'gitp-alpha', correlationId: CORR })
    expect(!rel.ok && rel.refusal.name).toBe('ProviderUnavailable')
    expect(badSpawn.calls.length).toBe(0)
  })

  it('removes temp file when absent guard races to EEXIST', async () => {
    const root = makeRoot()
    const jail = new PathJail()
    const handle = makeGitRootHandle(root)
    const profile = makeProfile()
    jail.setFaultInjector((point, rel) => { if (point === 'write.rename') writeFileSync(path.join(root, rel), 'raced', 'utf8') })
    const out = await jail.guardedWrite(handle, profile.profileId, 'src/race.ts', 'content', { kind: 'absent' }, ctx)
    expect(!out.ok && out.refusal.name).toBe('ConflictError')
    const entries = (await import('node:fs')).readdirSync(path.join(root, 'src'))
    expect(entries.some((e) => e.startsWith('.emerald-git-tmp-'))).toBe(false)
  })
})

describe('preview store, tool args, pane, and module handlers', () => {
  it('enforces token single-use, issuer, kind, fence/expiry binding, and live-capacity policy', () => {
    const store = new InMemoryGitPreviewStore()
    const base = {
      principalId: 'window-admin', profileId: 'gitp-alpha', projectId: 'prj-emerald', profileVersion: 'v1', planHash: 'p'.repeat(64),
      fenceDigest: 'inactive', issuedAt: FIXED_NOW, expiresAt: '2026-01-01T00:05:00.000Z', consumed: false,
      kind: 'export' as const, manifestRevision: 1, items: [], conflicts: [], expectedWorktreeStates: {}
    }
    const put = store.put(base as any, fixedRandom, FIXED_NOW, ctx)
    expect(put.ok).toBe(true)
    if (!put.ok) return
    expect(put.value.token).toBe('ab'.repeat(32))
    const token = put.value.token
    const badShape = store.consume({ token: 'zz', kind: 'export', expectedFenceDigest: 'inactive', now: FIXED_NOW, ctx })
    expect(!badShape.ok && badShape.refusal.name).toBe('InvalidArgument')
    const cross = store.consume({ token, kind: 'export', expectedFenceDigest: 'inactive', now: FIXED_NOW, ctx: { correlationId: CORR, actor: 'other' } as any })
    expect(!cross.ok && cross.refusal.name).toBe('NotAuthorized')
    // issuer record untouched after cross-principal attempt
    const wrongKind = store.consume({ token, kind: 'import', expectedFenceDigest: 'inactive', now: FIXED_NOW, ctx: { ...ctx, actor: 'window-admin' } as any })
    expect(!wrongKind.ok && wrongKind.refusal.name).toBe('ConflictError')
    const replay = store.consume({ token, kind: 'export', expectedFenceDigest: 'inactive', now: FIXED_NOW, ctx: { ...ctx, actor: 'window-admin' } as any })
    expect(!replay.ok && replay.refusal.name).toBe('CascadePreviewRequired')
    // live full -> RateLimited; expired evicted only
    for (let i = 0; i < 32; i += 1) {
      const r = store.put({ ...base, planHash: String(i).padStart(64, '0') } as any, (n) => new Uint8Array(n).fill(i), FIXED_NOW, ctx)
      expect(r.ok).toBe(true)
    }
    const full = store.put(base as any, fixedRandom, FIXED_NOW, ctx)
    expect(!full.ok && full.refusal.name).toBe('RateLimited')
    expect(!full.ok && full.refusal.subject).toBe('git-preview-store')
    const later = '2026-01-01T00:06:00.000Z'
    const afterExpire = store.put({ ...base, issuedAt: later, expiresAt: '2026-01-01T00:11:00.000Z' } as any, fixedRandom, later, ctx)
    expect(afterExpire.ok).toBe(true)
    const noIssuer = store.put({ ...base, principalId: '', issuedAt: later, expiresAt: '2026-01-01T00:11:00.000Z' } as any, fixedRandom, later, ctx)
    expect(!noIssuer.ok && noIssuer.refusal.name).toBe('InvalidArgument')
    const badClock = store.consume({ token: afterExpire.ok ? afterExpire.value.token : '', kind: 'export', expectedFenceDigest: 'inactive', now: 'not-a-date', ctx: { ...ctx, actor: 'window-admin' } as any })
    expect(!badClock.ok && badClock.refusal.name).toBe('InternalError')
  })

  it('rejects every canonical reserved key, closed extra fields, bad token shape, and preview/apply DTO drift', () => {
    const keys = new Set([...GIT_RESERVED_ARG_KEYS, ...AGENT_FENCE_RESERVED_ARG_KEYS])
    for (const key of keys) {
      const out = validateToolBusinessArgs('emerald.git.status', { profileId: 'gitp-alpha', [key]: 'x' }, ctx)
      expect(!out.ok && out.refusal.name, key).toBe('UnknownField')
    }
    expect(validateToolBusinessArgs('emerald.git.status', { profileId: 'gitp-alpha' }, ctx).ok).toBe(true)
    expect(validateToolBusinessArgs('emerald.git.stage', { profileId: 'gitp-alpha', worktreePaths: ['src/a.ts', 'src/b.ts'] }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.status', { profileId: 'gitp-alpha', paths: ['src/a.ts'] }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.export_preview', { profileId: 'gitp-alpha', projectId: 'prj-emerald' }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.export_apply', { previewToken: 'a'.repeat(64), profileId: 'gitp-alpha' }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.import_apply', { previewToken: 'not-a-token' }, ctx).ok).toBe(true)
    expect(validateToolBusinessArgs('emerald.git.export_apply', { previewToken: 'a'.repeat(64) }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.commit', { profileId: 'gitp-alpha', message: '' }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.diff', { profileId: 'gitp-alpha', target: 'commit' }, ctx).ok).toBe(true)
    expect(!validateToolBusinessArgs('emerald.git.checkout', { profileId: 'gitp-alpha', targetKind: 'commit', target: 'a'.repeat(40), createBranch: true }, ctx).ok).toBe(true)
  })

  it('authors pane and diff view using only canonical node ids/actions and no token/error leak', () => {
    const profiles = [{ profileId: 'gitp-alpha', label: 'Alpha', projectId: 'prj-emerald', readOnly: false }]
    const forest = authorGitPane({ profileId: 'gitp-alpha', emptyState: 'no-import-changes', errorState: 'Bearer secret /abs/host/path' }, profiles)
    const serial = JSON.stringify(forest)
    expect(serial).toContain('emerald-git-panel')
    expect(serial).toContain('pane-emerald-git')
    expect(serial).toContain('emerald-git-empty')
    expect(serial).not.toContain('Bearer secret')
    expect(serial).not.toContain('/abs/host/path')
    expect(serial).toContain('InternalError')
    const diff = authorGitDiffView([{ path: 'src/a.ts', status: 'modified', binary: false, hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ kind: 'add', text: 'x' }] }] }], { startLine: 1, maxLines: 10 })
    expect(JSON.stringify(diff)).toContain('emerald-git-diff-line-1')
    expect(GIT_MANIFEST.name).toBe('emerald-git')
    expect(GIT_MANIFEST.tools.length).toBe(12)
    expect(GIT_MANIFEST.toolCatalog.filter((r) => r.reviewGated).map((r) => r.name)).toEqual(['emerald.git.import_apply'])
    expect(GIT_MANIFEST.panes[0]?.id).toBe('pane-emerald-git')
    expect(GIT_MANIFEST.settings?.[0]?.id).toBe('git-profiles')
    expect((GIT_MANIFEST.toolCatalog as any[]).every((r) => r.minAiTier === null)).toBe(true)
  })

  it('handles status/stage/commit/checkout with gate-free args validation, readOnly refusal, dirty checkout refusal, and narrowed events', async () => {
    const env = makeMainEnv()
    env.mod.registerTools({})
    expect(env.declarations.length).toBe(1)
    expect(env.declarations[0].tools.length).toBe(12)
    const tctx = makeToolCtx()
    const status = await env.mod.status({ profileId: 'gitp-alpha' }, { ...tctx, correlationId: CORR })
    expect(status.ok).toBe(true)
    // reserved arg logged once, zero provider calls
    const beforeCalls = env.port.calls.length
    const reserved = await env.mod.status({ profileId: 'gitp-alpha', remote: 'https://evil' } as any, { ...tctx, correlationId: CORR })
    expect(!reserved.ok && reserved.refusal.name).toBe('UnknownField')
    expect(env.port.calls.length).toBe(beforeCalls)
    const refusalLogs = env.logs.filter((l) => (l as any).refusal !== undefined)
    expect(refusalLogs.length).toBe(1)
    expect((refusalLogs[0] as any).subsystem).toBe('git-management')
    expect((refusalLogs[0] as any).refusal).toBe('UnknownField')
    // active fence denies all 12 before any call
    const callsBeforeFence = env.port.calls.length
    const eventsBeforeFence = env.events.length
    const activeFence = { active: true, policyId: 'fence-1', policyDigest: 'd'.repeat(64) }
    const methodFor: Record<string, string> = {
      'emerald.git.status': 'status', 'emerald.git.diff': 'diff', 'emerald.git.log': 'log', 'emerald.git.branches': 'branches',
      'emerald.git.stage': 'stage', 'emerald.git.unstage': 'unstage', 'emerald.git.commit': 'commit', 'emerald.git.checkout': 'checkout',
      'emerald.git.export_preview': 'exportPreview', 'emerald.git.export_apply': 'exportApply',
      'emerald.git.import_preview': 'importPreview', 'emerald.git.import_apply': 'importApply'
    }
    for (const tool of GIT_TOOL_NAMES) {
      const fn = (env.mod as any)[methodFor[tool]!].bind(env.mod)
      const out = await fn({ profileId: 'gitp-alpha', previewToken: 'a'.repeat(64), worktreePaths: ['src/a.ts'], message: 'm', targetKind: 'branch', target: 'main' }, { ...tctx, tool, fence: activeFence })
      expect(!out.ok && out.refusal.name, tool).toBe('AgentFenceDenied')
    }
    expect(env.port.calls.length).toBe(callsBeforeFence)
    expect(env.events.length).toBe(eventsBeforeFence)
    // stage emits quiet narrowed event, no paths
    const stage = await env.mod.stage({ profileId: 'gitp-alpha', worktreePaths: ['src/a.ts'] }, tctx)
    expect(stage.ok).toBe(true)
    const change = env.events.find((e) => e.name === 'emerald.git.changed')
    expect(change?.opts?.quiet).toBe(true)
    expect(Object.keys(change?.data ?? {}).sort()).toEqual(['at', 'changedCount', 'correlationId', 'event', 'operation', 'profileId', 'projectId', 'requestId'])
    expect(JSON.stringify(change?.data)).not.toContain('src/a.ts')
    // commit message not in event/result/log
    const commit = await env.mod.commit({ profileId: 'gitp-alpha', message: 'secret commit message' }, tctx)
    expect(commit.ok).toBe(true)
    expect(JSON.stringify(env.events)).not.toContain('secret commit message')
    expect(JSON.stringify(env.logs)).not.toContain('secret commit message')
    // checkout dirty refusal before checkout call
    env.port.statusEntries = [{ path: 'src/a.ts', indexStatus: 'modified', worktreeStatus: 'unmodified', conflict: false }]
    const dirty = await env.mod.checkout({ profileId: 'gitp-alpha', targetKind: 'branch', target: 'main' }, tctx)
    expect(!dirty.ok && dirty.refusal.name).toBe('GitWorktreeDirty')
    expect(env.port.calls.filter((c) => c.op === 'checkout').length).toBe(0)
    env.port.statusEntries = []
    const clean = await env.mod.checkout({ profileId: 'gitp-alpha', targetKind: 'branch', target: 'main' }, tctx)
    expect(clean.ok).toBe(true)
    // readOnly profile refuses mutation before port call
    const roEnv = makeMainEnv({ readOnly: true })
    const ro = await roEnv.mod.stage({ profileId: 'gitp-alpha', worktreePaths: ['src/a.ts'] }, tctx)
    expect(!ro.ok && ro.refusal.name).toBe('ReadOnlyProject')
    expect(roEnv.port.calls.length).toBe(0)
  })

  it('denyActiveFence is fail-closed for malformed fence and allows inactive', () => {
    expect(denyActiveFence({ fence: undefined }, 'git.status', ctx).ok).toBe(true)
    expect(denyActiveFence({ fence: { active: false } } as any, 'git.status', ctx).ok).toBe(true)
    expect((denyActiveFence({ fence: { active: true } } as any, 'git.status', ctx) as any).refusal.name).toBe('AgentFenceDenied')
    expect((denyActiveFence({ fence: { active: 'yes' } } as any, 'git.status', ctx) as any).refusal.name).toBe('AgentFenceDenied')
  })
})

describe('profile lock reentrancy boundaries', () => {
  it('enforces cross-profile nested lease acquisition and shared-to-exclusive upgrade refusal', async () => {
    const locks = new ProfileLockManagerImpl()
    const out = await locks.runWithLease('gitp-alpha', 'shared', ctx, async () => {
      const upgrade = locks.acquire('gitp-alpha', 'exclusive', ctx)
      expect(!upgrade.ok && upgrade.refusal.name).toBe('ConflictError')
      const nestedOther = await locks.runWithLease('gitp-beta', 'exclusive', ctx, async () => {
        expect(locks.isHeld('gitp-beta')).toBe(true)
        return ok('beta-ok')
      })
      expect(nestedOther.ok).toBe(true)
      expect(locks.isHeld('gitp-beta')).toBe(false)
      return ok('alpha-ok')
    })
    expect(out.ok).toBe(true)
    expect(locks.isHeld('gitp-alpha')).toBe(false)
    // conforming acquire-only manager works through the shared reentrant helper
    const base = new ProfileLockManagerImpl()
    const acquireOnly = { acquire: (pid: string, m: 'shared' | 'exclusive', c: any) => base.acquire(pid, m, c) }
    const wrapped = await runWithProfileLease(acquireOnly, 'gitp-omega', 'exclusive', ctx, async () => {
      const nested = acquireProfileLease(acquireOnly, 'gitp-omega', 'shared', ctx)
      expect(nested.ok).toBe(true)
      if (nested.ok) nested.value()
      return ok('wrapped')
    })
    expect(wrapped.ok).toBe(true)
    expect(base.isHeld('gitp-omega')).toBe(false)
  })
})
