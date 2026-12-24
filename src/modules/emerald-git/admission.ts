import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, readFile, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { limitValue } from '../../shared/emerald/canonical.js'
import type { GitDirHandle, GitRootHandle, GitProfileRecord } from '../../shared/emerald/git.js'
import { gitDirPath, gitRootPath, type ResolvedGitProfile } from './profiles.js'
import { isDirectoryInManagedScope } from './path-jail.js'

export interface AdmissionScanner {
  scan(input: { profile: ResolvedGitProfile; ctx: CorrelationContext }): Promise<Outcome<true>>
}

function within(parent: string, candidate: string): boolean {
  const rel = path.relative(parent, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function unsafe(name: string, ctx: CorrelationContext, profileId: string, detail: string): Outcome<never> {
  return refuse('OperationUnsupported', ctx, { subject: profileId, field: '/repository', detail })
}
function outside(ctx: CorrelationContext, profileId: string, detail = 'repository pointer escapes trust boundary'): Outcome<never> {
  return refuse('PathOutsideProject', ctx, { subject: profileId, field: '/repository', detail })
}

async function readNoFollowFile(filePath: string, maxBytes = 1024 * 1024): Promise<{ ok: true; text: string } | { ok: false; missing?: boolean; unsafe?: boolean }> {
  try {
    const st = await lstat(filePath)
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, unsafe: true }
    if (st.size > maxBytes) return { ok: false, unsafe: true }
    const fd = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    try {
      const fst = await fd.stat()
      if (!fst.isFile()) return { ok: false, unsafe: true }
      const buf = await fd.readFile()
      if (buf.length > maxBytes) return { ok: false, unsafe: true }
      return { ok: true, text: buf.toString('utf8') }
    } finally { await fd.close().catch(() => undefined) }
  } catch (err: any) {
    if (err && err.code === 'ENOENT') return { ok: false, missing: true }
    return { ok: false, unsafe: true }
  }
}

async function pathExistsNoFollow(p: string): Promise<'missing' | 'regular' | 'dir' | 'symlink' | 'other' | 'error'> {
  try {
    const st = await lstat(p)
    if (st.isSymbolicLink()) return 'symlink'
    if (st.isDirectory()) return 'dir'
    if (st.isFile()) return 'regular'
    return 'other'
  } catch (err: any) {
    if (err && err.code === 'ENOENT') return 'missing'
    return 'error'
  }
}

interface ConfigEntry { readonly section: string; readonly key: string; readonly value: string }

function parseConfig(text: string): { ok: true; entries: ConfigEntry[] } | { ok: false } {
  const entries: ConfigEntry[] = []
  let section = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[')) {
      const m = /^\[([A-Za-z0-9.-]+)(?:\s+"([^"]*)")?\]$/.exec(line)
      if (!m) return { ok: false }
      section = m[2] !== undefined ? `${m[1]!.toLowerCase()}.${m[2]}` : m[1]!.toLowerCase()
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) return { ok: false }
    const key = line.slice(0, eq).trim().toLowerCase()
    let value = line.slice(eq + 1).trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1)
    entries.push({ section, key, value })
  }
  return { ok: true, entries }
}

function configUnsafeReason(entry: ConfigEntry): string | undefined {
  const s = entry.section
  const k = entry.key
  const full = s ? `${s}.${k}` : k
  if (s === 'include' || s.startsWith('includeif') || k === 'include' || k === 'includeif') return 'config include refused'
  if (full === 'core.worktree') return 'core.worktree refused'
  if (full === 'core.bare' && ['true', 'yes', 'on', '1'].includes(entry.value.toLowerCase())) return 'bare repository refused'
  if (full === 'core.hookspath' && entry.value.length > 0) return 'hooksPath refused'
  if (full === 'core.fsmonitor' && !['false', 'no', 'off', '0'].includes(entry.value.toLowerCase()) && entry.value.length > 0) return 'fsmonitor refused'
  if (s === 'filter' || s.startsWith('filter.')) return 'filter configuration refused'
  if (s === 'credential' || s.startsWith('credential.') || full.startsWith('credential')) return 'credential configuration refused'
  if (s === 'remote' || s.startsWith('remote.')) return 'remote configuration refused'
  if (s === 'url' || s.startsWith('url.')) return 'url rewrite refused'
  if (s === 'submodule' || s.startsWith('submodule.')) return 'submodule configuration refused'
  if (s.startsWith('branch.') && k === 'remote') return 'branch remote refused'
  if (full === 'diff.external' || (s.startsWith('diff.') && (k === 'textconv' || k === 'command'))) return 'external diff configuration refused'
  if (s.startsWith('merge.')) return 'merge driver configuration refused'
  if (full === 'core.attributesfile' && entry.value.length > 0) return 'external attributes file refused'
  if (s === 'http' || s.startsWith('http.') || s === 'https' || s.startsWith('https.') || full.includes('proxy')) return 'network proxy configuration refused'
  if (full === 'core.sshcommand' && entry.value.length > 0) return 'ssh command refused'
  if (full === 'gpg.program' && entry.value.length > 0) return 'gpg program refused'
  if (full === 'extensions.partialclone' && entry.value.length > 0) return 'partial clone refused'
  if (s.startsWith('remote.') && k === 'promisor') return 'promisor remote refused'
  return undefined
}

const UNSAFE_ATTR_RE = /\b(?:filter|diff|working-tree-encoding|merge)\s*=/i

function attributesUnsafe(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0 || line.startsWith('#')) continue
    if (UNSAFE_ATTR_RE.test(line)) return true
  }
  return false
}

export class RepositoryAdmissionScanner implements AdmissionScanner {
  async scan(input: { profile: ResolvedGitProfile; ctx: CorrelationContext }): Promise<Outcome<true>> {
    try {
      return await this.scanInternal(input)
    } catch {
      return unsafe('repository', input.ctx, input.profile?.record?.profileId ?? 'profile', 'repository admission scan failed')
    }
  }

  private async scanInternal(input: { profile: ResolvedGitProfile; ctx: CorrelationContext }): Promise<Outcome<true>> {
    const { profile, ctx } = input
    const profileId = profile.record.profileId
    const rootPath = gitRootPath(profile.root)
    if (!rootPath) return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'opaque root handle untrusted' })
    let rootReal: string
    try { rootReal = await realpath(rootPath) } catch { return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'worktree root unavailable' }) }
    const approvedDirPath = gitDirPath(profile.gitDir)
    const trustDirs: string[] = [rootReal]
    if (approvedDirPath) {
      try { trustDirs.push(await realpath(approvedDirPath)) } catch { return refuse('GitProfileNotFound', ctx, { subject: profileId, detail: 'gitDir handle unavailable' }) }
    }
    const inTrust = (candidate: string): boolean => trustDirs.some((t) => within(t, candidate))

    const dotGit = path.join(rootReal, '.git')
    const dotGitKind = await pathExistsNoFollow(dotGit)
    let gitDir: string
    if (dotGitKind === 'dir') {
      gitDir = dotGit
    } else if (dotGitKind === 'regular') {
      const ptr = await readNoFollowFile(dotGit, 4096)
      if (!ptr.ok) return outside(ctx, profileId, ptr.unsafe ? 'malformed .git pointer' : 'malformed .git pointer')
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(ptr.text)
      if (!m) return outside(ctx, profileId, 'malformed .git pointer')
      const targetRaw = m[1]!
      const target = path.isAbsolute(targetRaw) ? path.resolve(targetRaw) : path.resolve(rootReal, targetRaw)
      const targetKind = await pathExistsNoFollow(target)
      if (targetKind !== 'dir') return outside(ctx, profileId, 'linked worktree gitdir unsafe')
      try {
        const targetReal = await realpath(target)
        if (!inTrust(targetReal)) return outside(ctx, profileId)
        gitDir = targetReal
      } catch { return outside(ctx, profileId, 'linked worktree gitdir unavailable') }
    } else if (dotGitKind === 'symlink' || dotGitKind === 'other' || dotGitKind === 'error') {
      return outside(ctx, profileId, 'repository metadata symlink or non-regular file refused')
    } else {
      return unsafe('repository', ctx, profileId, 'git repository metadata missing')
    }
    if (!inTrust(gitDir)) return outside(ctx, profileId)

    let commonDir = gitDir
    const commondirPath = path.join(gitDir, 'commondir')
    const commonKind = await pathExistsNoFollow(commondirPath)
    if (commonKind === 'regular') {
      const cptr = await readNoFollowFile(commondirPath, 4096)
      if (!cptr.ok) return outside(ctx, profileId, 'malformed commondir pointer')
      const raw = cptr.text.trim()
      if (!raw || raw.includes('\n')) return outside(ctx, profileId, 'malformed commondir pointer')
      const target = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(gitDir, raw)
      const k = await pathExistsNoFollow(target)
      if (k !== 'dir') return outside(ctx, profileId, 'commondir target unsafe')
      try {
        const real = await realpath(target)
        if (!inTrust(real)) return outside(ctx, profileId)
        commonDir = real
      } catch { return outside(ctx, profileId, 'commondir target unavailable') }
    } else if (commonKind !== 'missing') {
      return outside(ctx, profileId, 'unsafe commondir')
    }

    const configFiles = new Set<string>()
    configFiles.add(path.join(commonDir, 'config'))
    configFiles.add(path.join(gitDir, 'config'))
    configFiles.add(path.join(gitDir, 'config.worktree'))
    configFiles.add(path.join(commonDir, 'config.worktree'))
    for (const cfg of configFiles) {
      const kind = await pathExistsNoFollow(cfg)
      if (kind === 'missing') continue
      if (kind !== 'regular') return unsafe('repository', ctx, profileId, 'unsafe config file')
      const read = await readNoFollowFile(cfg)
      if (!read.ok) return unsafe('repository', ctx, profileId, 'unreadable config file')
      const parsed = parseConfig(read.text)
      if (!parsed.ok) return unsafe('repository', ctx, profileId, 'malformed config file')
      for (const entry of parsed.entries) {
        if (configUnsafeReason(entry)) return unsafe('repository', ctx, profileId, 'unsafe repository configuration')
      }
    }

    for (const infoAttr of new Set([path.join(commonDir, 'info', 'attributes'), path.join(gitDir, 'info', 'attributes')])) {
      const kind = await pathExistsNoFollow(infoAttr)
      if (kind === 'missing') continue
      if (kind !== 'regular') return unsafe('repository', ctx, profileId, 'unsafe info/attributes')
      const read = await readNoFollowFile(infoAttr)
      if (!read.ok) return unsafe('repository', ctx, profileId, 'unreadable info/attributes')
      if (attributesUnsafe(read.text)) return unsafe('repository', ctx, profileId, 'unsafe attribute configuration')
    }

    for (const attrPath of [path.join(rootReal, '.gitattributes'), path.join(rootReal, '.gitmodules')]) {
      const kind = await pathExistsNoFollow(attrPath)
      if (kind === 'missing') continue
      if (kind !== 'regular') return unsafe('repository', ctx, profileId, 'unsafe repository attribute file')
      const read = await readNoFollowFile(attrPath)
      if (!read.ok) return unsafe('repository', ctx, profileId, 'unsafe repository attribute file')
      if (attrPath.endsWith('.gitmodules') ? read.text.trim().length > 0 : attributesUnsafe(read.text)) return unsafe('repository', ctx, profileId, 'unsafe repository attribute file')
    }

    const walkAttrs = async (dir: string, rel: string): Promise<Outcome<true>> => {
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch { return unsafe('repository', ctx, profileId, 'worktree scan failed') }
      for (const ent of entries) {
        if (ent.name === '.git') continue
        const childRel = rel ? `${rel}/${ent.name}` : ent.name
        const abs = path.join(dir, ent.name)
        const st = await lstat(abs)
        if (st.isSymbolicLink()) {
          if (ent.name === '.gitattributes' || ent.name === '.gitmodules') return unsafe('repository', ctx, profileId, 'unsafe nested attribute file')
          continue
        }
        if (st.isDirectory()) {
          if (ent.name === '.gitattributes' || ent.name === '.gitmodules') return unsafe('repository', ctx, profileId, 'unsafe nested attribute file')
          if (!isDirectoryInManagedScope(profile.record, childRel)) continue
          const r = await walkAttrs(abs, childRel)
          if (!r.ok) return r
          continue
        }
        if (!st.isFile()) return unsafe('repository', ctx, profileId, 'unsafe nested repository entry')
        if (ent.name === '.gitmodules' || ent.name === '.gitattributes') {
          const read = await readNoFollowFile(abs)
          if (!read.ok) return unsafe('repository', ctx, profileId, 'unsafe nested attribute file')
          if (ent.name === '.gitmodules' ? read.text.trim().length > 0 : attributesUnsafe(read.text)) return unsafe('repository', ctx, profileId, 'unsafe nested attribute file')
        }
      }
      return ok(true)
    }
    const attrWalk = await walkAttrs(rootReal, '')
    if (!attrWalk.ok) return attrWalk

    const hooksDir = path.join(commonDir, 'hooks')
    const hooksKind = await pathExistsNoFollow(hooksDir)
    if (hooksKind !== 'missing') {
      if (hooksKind !== 'dir') return unsafe('repository', ctx, profileId, 'unsafe hooks directory')
      let entries
      try { entries = await readdir(hooksDir, { withFileTypes: true }) } catch { return unsafe('repository', ctx, profileId, 'hooks scan failed') }
      for (const ent of entries) {
        const hp = path.join(hooksDir, ent.name)
        const st = await lstat(hp)
        if (st.isSymbolicLink() || !st.isFile()) return unsafe('repository', ctx, profileId, 'unsafe hook entry')
        if ((st.mode & 0o111) !== 0) return unsafe('repository', ctx, profileId, 'executable hook refused')
      }
    }

    const objectsDir = path.join(commonDir, 'objects')
    for (const alt of [path.join(objectsDir, 'info', 'alternates'), path.join(objectsDir, 'info', 'http-alternates')]) {
      const kind = await pathExistsNoFollow(alt)
      if (kind === 'missing') continue
      if (kind !== 'regular') return unsafe('repository', ctx, profileId, 'unsafe object alternate')
      const read = await readNoFollowFile(alt)
      if (!read.ok || read.text.trim().length > 0) return unsafe('repository', ctx, profileId, 'object alternates refused')
    }
    const packDir = path.join(objectsDir, 'pack')
    const packKind = await pathExistsNoFollow(packDir)
    if (packKind === 'dir') {
      let entries: string[] = []
      try { entries = await readdir(packDir) } catch { return unsafe('repository', ctx, profileId, 'objects scan failed') }
      if (entries.some((n) => n.endsWith('.promisor'))) return unsafe('repository', ctx, profileId, 'promisor pack refused')
    }

    return ok(true)
  }
}

export function createAdmissionScanner(): AdmissionScanner { return new RepositoryAdmissionScanner() }
void readlink
void readFile
void (null as unknown as GitRootHandle | GitDirHandle | GitProfileRecord | undefined)
