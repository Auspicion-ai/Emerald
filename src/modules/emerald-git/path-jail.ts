import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, realpath, rename, unlink, link } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { limitValue } from '../../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'
import { validateGitWorktreePath, type GitProfileRecord, type GitReadFileResult, type GitRootHandle, type GitWorktreeFile, type GitWriteGuard } from '../../shared/emerald/git.js'
import { gitRootPath } from './profiles.js'

const O_NOFOLLOW = (fsConstants as any).O_NOFOLLOW ?? 0
const O_DIRECTORY = (fsConstants as any).O_DIRECTORY ?? 0
const O_DSYNC = 0

function within(parent: string, candidate: string): boolean {
  const rel = path.relative(parent, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function isPathInManagedScope(profile: Pick<GitProfileRecord, 'allowedPathPrefixes' | 'allowedExtensions' | 'excludePaths'>, projectPath: string): boolean {
  const p = projectPath.replace(/\/+$/, '')
  const under = (prefix: string): boolean => {
    const clean = prefix.replace(/\/+$/, '')
    return p === clean || p.startsWith(clean + '/')
  }
  if (profile.excludePaths.some((x) => under(x))) return false
  if (profile.allowedPathPrefixes.length > 0 && !profile.allowedPathPrefixes.some((x) => under(x))) return false
  if (profile.allowedExtensions.length > 0) {
    const ext = path.posix.extname(p).toLowerCase()
    if (!profile.allowedExtensions.map((e) => e.toLowerCase()).includes(ext)) return false
  }
  return true
}

export function isDirectoryInManagedScope(profile: Pick<GitProfileRecord, 'allowedPathPrefixes' | 'excludePaths'>, dirPath: string): boolean {
  if (dirPath.length === 0) return true
  const p = dirPath.replace(/\/+$/, '')
  const under = (prefix: string): boolean => {
    const clean = prefix.replace(/\/+$/, '')
    return p === clean || p.startsWith(clean + '/') || clean.startsWith(p + '/')
  }
  // Exclude only when this dir is inside an excluded prefix (still allow ancestor dirs needed to reach allowed prefixes).
  if (profile.excludePaths.some((x) => {
    const clean = x.replace(/\/+$/, '')
    return p === clean || p.startsWith(clean + '/')
  })) return false
  if (profile.allowedPathPrefixes.length > 0 && !profile.allowedPathPrefixes.some((x) => {
    const clean = x.replace(/\/+$/, '')
    return p === clean || p.startsWith(clean + '/') || clean.startsWith(p + '/')
  })) return false
  return true
}

export function validateManagedPath(profile: GitProfileRecord, value: unknown, ctx: CorrelationContext, field = '/path'): Outcome<string> {
  const p = validateGitWorktreePath(value, ctx, field)
  if (!p.ok) return p
  if (!isPathInManagedScope(profile, p.value)) return refuse('PathOutsideProject', ctx, { subject: profile.profileId, field, detail: 'path outside profile managed scope' })
  return ok(p.value)
}

function partsOf(input: string): string[] { return input.split('/') }
function procPath(fh: FileHandle, name?: string): string { return `/proc/self/fd/${fh.fd}${name !== undefined ? `/${name}` : ''}` }

export class PathJail {
  private faultInjector?: (point: string, relativePath: string) => void
  setFaultInjector(fn: ((point: string, relativePath: string) => void) | undefined): void { this.faultInjector = fn }
  private fault(point: string, rel: string): void { if (this.faultInjector) this.faultInjector(point, rel) }

  private async openRoot(handle: GitRootHandle, ctx: CorrelationContext, subject: string): Promise<Outcome<{ fh: FileHandle; real: string }>> {
    const root = gitRootPath(handle)
    if (!root) return refuse('GitProfileNotFound', ctx, { subject, detail: 'opaque root handle untrusted' })
    try {
      const st = await lstat(root)
      if (st.isSymbolicLink() || !st.isDirectory()) return refuse('GitProfileNotFound', ctx, { subject, detail: 'root handle unsafe' })
      const real = await realpath(root)
      const fh = await open(root, fsConstants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
      const fst = await fh.stat()
      if (!fst.isDirectory()) { await fh.close().catch(() => undefined); return refuse('GitProfileNotFound', ctx, { subject, detail: 'root handle unsafe' }) }
      const fdReal = await realpath(procPath(fh))
      if (fdReal !== real) { await fh.close().catch(() => undefined); return refuse('GitProfileNotFound', ctx, { subject, detail: 'root handle unsafe' }) }
      return ok({ fh, real })
    } catch {
      return refuse('GitProfileNotFound', ctx, { subject, detail: 'root handle unavailable' })
    }
  }

  private async openSubdir(parent: FileHandle, name: string, rootReal: string, ctx: CorrelationContext, subject: string, missingAs: 'FileNotFound' | 'PathOutsideProject' = 'PathOutsideProject'): Promise<Outcome<FileHandle>> {
    const p = procPath(parent, name)
    try {
      const st = await lstat(p)
      if (st.isSymbolicLink() || !st.isDirectory()) return refuse('PathOutsideProject', ctx, { subject, detail: 'unsafe directory component' })
      const fh = await open(p, fsConstants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
      try {
        const fst = await fh.stat()
        if (!fst.isDirectory()) return refuse('PathOutsideProject', ctx, { subject, detail: 'unsafe directory component' })
        const rp = await realpath(procPath(fh))
        if (!within(rootReal, rp)) return refuse('PathOutsideProject', ctx, { subject, detail: 'path escapes profile root' })
        return ok(fh)
      } catch (err) { await fh.close().catch(() => undefined); throw err }
    } catch (err: any) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        return refuse(missingAs, ctx, { subject, field: '/path', detail: 'path component unavailable' })
      }
      if (err && (err.code === 'ELOOP' || err.code === 'ENOTDIR')) return refuse('PathOutsideProject', ctx, { subject, detail: 'unsafe path component' })
      return refuse('PathOutsideProject', ctx, { subject, detail: 'unsafe path component' })
    }
  }

  private async openParent(rootFh: FileHandle, rootReal: string, relativePath: string, ctx: CorrelationContext, subject: string, missingAs: 'FileNotFound' | 'PathOutsideProject' = 'PathOutsideProject'): Promise<Outcome<{ parent: FileHandle; opened: FileHandle[] }>> {
    const parts = partsOf(relativePath)
    let current = rootFh
    const opened: FileHandle[] = []
    for (let i = 0; i < parts.length - 1; i += 1) {
      const next = await this.openSubdir(current, parts[i]!, rootReal, ctx, subject, missingAs)
      if (!next.ok) {
        for (const h of opened) await h.close().catch(() => undefined)
        return next as Outcome<never>
      }
      opened.push(next.value)
      current = next.value
    }
    return ok({ parent: current, opened })
  }

  private async closeAll(opened: FileHandle[]): Promise<void> {
    for (const h of opened) await h.close().catch(() => undefined)
  }

  private async verifyGuardAt(parent: FileHandle, name: string, guard: GitWriteGuard, ctx: CorrelationContext, subject: string): Promise<Outcome<true>> {
    const target = procPath(parent, name)
    if (guard.kind === 'absent') {
      try {
        await lstat(target)
        return refuse('ConflictError', ctx, { subject, field: '/path', detail: 'target exists for absent guard' })
      } catch (err: any) {
        if (err && err.code === 'ENOENT') return ok(true)
        return refuse('ProviderError', ctx, { subject, field: '/path', detail: 'target check failed' })
      }
    }
    try {
      const st = await lstat(target)
      if (st.isSymbolicLink() || !st.isFile()) return refuse('PathOutsideProject', ctx, { subject, detail: 'target is not a regular file' })
      const fh = await open(target, fsConstants.O_RDONLY | O_NOFOLLOW)
      try {
        const fst = await fh.stat()
        if (!fst.isFile()) return refuse('PathOutsideProject', ctx, { subject, detail: 'target is not a regular file' })
        const hash = createHash('sha256')
        const buf = Buffer.alloc(65536)
        while (true) {
          const { bytesRead } = await fh.read(buf, 0, buf.length, null)
          if (bytesRead === 0) break
          hash.update(buf.subarray(0, bytesRead))
        }
        if (hash.digest('hex') !== guard.sha256) return refuse('ConflictError', ctx, { subject, field: '/guard', detail: 'target digest changed' })
        return ok(true)
      } finally { await fh.close().catch(() => undefined) }
    } catch (err: any) {
      if (err && err.code === 'ENOENT') return refuse('ConflictError', ctx, { subject, field: '/guard', detail: 'target missing for sha256 guard' })
      if (err && err.code === 'ELOOP') return refuse('PathOutsideProject', ctx, { subject, detail: 'symlink target refused' })
      return refuse('ProviderError', ctx, { subject, field: '/guard', detail: 'target digest check failed' })
    }
  }

  async resolveForRead(handle: GitRootHandle, relativePath: string, ctx: CorrelationContext, subject: string): Promise<Outcome<{ readonly abs: string; readonly size: number }>> {
    const root = await this.openRoot(handle, ctx, subject)
    if (!root.ok) return root
    try {
      const parent = await this.openParent(root.value.fh, root.value.real, relativePath, ctx, subject, 'FileNotFound')
      if (!parent.ok) return parent
      try {
        const name = partsOf(relativePath).at(-1)!
        const target = procPath(parent.value.parent, name)
        try {
          const st = await lstat(target)
          if (st.isSymbolicLink() || !st.isFile()) return refuse('PathOutsideProject', ctx, { subject, detail: 'non-regular file refused' })
          const rp = await realpath(target)
          if (!within(root.value.real, rp)) return refuse('PathOutsideProject', ctx, { subject, detail: 'path escapes profile root' })
          const stable = path.resolve(root.value.real, relativePath)
          if (!within(root.value.real, stable)) return refuse('PathOutsideProject', ctx, { subject, detail: 'path escapes profile root' })
          return ok({ abs: stable, size: st.size })
        } catch (err: any) {
          if (err && err.code === 'ENOENT') return refuse('FileNotFound', ctx, { subject, field: '/path', detail: 'file not found' })
          return refuse('PathOutsideProject', ctx, { subject, detail: 'unsafe target' })
        }
      } finally { await this.closeAll(parent.value.opened) }
    } finally { await root.value.fh.close().catch(() => undefined) }
  }

  async resolveParentForWrite(handle: GitRootHandle, relativePath: string, ctx: CorrelationContext, subject: string): Promise<Outcome<{ readonly abs: string; readonly exists: boolean }>> {
    const root = await this.openRoot(handle, ctx, subject)
    if (!root.ok) return root
    try {
      const parent = await this.openParent(root.value.fh, root.value.real, relativePath, ctx, subject)
      if (!parent.ok) return parent as Outcome<never>
      try {
        const name = partsOf(relativePath).at(-1)!
        const target = procPath(parent.value.parent, name)
        let exists = false
        try {
          const st = await lstat(target)
          if (st.isSymbolicLink() || !st.isFile()) return refuse('PathOutsideProject', ctx, { subject, detail: 'target is not a regular file' })
          exists = true
        } catch (err: any) {
          if (!err || err.code !== 'ENOENT') return refuse('PathOutsideProject', ctx, { subject, detail: 'target unavailable' })
        }
        const stable = path.resolve(root.value.real, relativePath)
        if (!within(root.value.real, stable)) return refuse('PathOutsideProject', ctx, { subject, detail: 'path escapes profile root' })
        return ok({ abs: stable, exists })
      } finally { await this.closeAll(parent.value.opened) }
    } finally { await root.value.fh.close().catch(() => undefined) }
  }

  async readFile(handle: GitRootHandle, profileId: string, relativePath: string, ctx: CorrelationContext): Promise<Outcome<GitReadFileResult>> {
    const root = await this.openRoot(handle, ctx, profileId)
    if (!root.ok) return root
    try {
      const parent = await this.openParent(root.value.fh, root.value.real, relativePath, ctx, profileId, 'FileNotFound')
      if (!parent.ok) return parent as Outcome<never>
      try {
        const name = partsOf(relativePath).at(-1)!
        const target = procPath(parent.value.parent, name)
        try {
          const lst = await lstat(target)
          if (lst.isSymbolicLink() || !lst.isFile()) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'non-regular file refused' })
          const fh = await open(target, fsConstants.O_RDONLY | O_NOFOLLOW)
          try {
            const st = await fh.stat()
            if (!st.isFile()) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'non-regular file refused' })
            const max = limitValue('MAX_SOURCE_FILE_BYTES')
            if (st.size > max) return refuse('FileTooLarge', ctx, { subject: profileId, field: '/path', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
            const fdReal = await realpath(procPath(fh))
            if (!within(root.value.real, fdReal)) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'path escapes profile root' })
            const chunks: Buffer[] = []
            let total = 0
            while (true) {
              const buf = Buffer.alloc(Math.min(65536, max + 1 - total))
              const { bytesRead } = await fh.read(buf, 0, buf.length, null)
              if (bytesRead === 0) break
              total += bytesRead
              if (total > max) return refuse('FileTooLarge', ctx, { subject: profileId, field: '/path', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
              chunks.push(buf.subarray(0, bytesRead))
            }
            const bytes = Buffer.concat(chunks, total)
            const sha256 = createHash('sha256').update(bytes).digest('hex')
            let binary = bytes.includes(0)
            let text: string | undefined
            if (!binary) {
              try {
                const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
                if (decoded.includes('\uFFFD')) binary = true
                else text = decoded
              } catch { binary = true }
            }
            return ok({ profileId, path: relativePath, bytes: new Uint8Array(bytes), ...(text !== undefined ? { text } : {}), binary, sha256, size: bytes.length })
          } finally { await fh.close().catch(() => undefined) }
        } catch (err: any) {
          if (err && (err.code === 'ELOOP' || err.code === 'ENOTDIR')) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'unsafe path component' })
          if (err && err.code === 'ENOENT') return refuse('FileNotFound', ctx, { subject: profileId, field: '/path', detail: 'file not found' })
          return refuse('ProviderError', ctx, { subject: profileId, field: '/path', detail: 'file read failed' })
        }
      } finally { await this.closeAll(parent.value.opened) }
    } finally { await root.value.fh.close().catch(() => undefined) }
  }

  async listFiles(
    handle: GitRootHandle,
    profileId: string,
    ctx: CorrelationContext,
    opts: { readonly includeFile?: (path: string) => boolean; readonly includeDir?: (path: string) => boolean } = {}
  ): Promise<Outcome<{ readonly files: GitWorktreeFile[]; readonly truncated: boolean }>> {
    const root = await this.openRoot(handle, ctx, profileId)
    if (!root.ok) return root
    const max = limitValue('MAX_GIT_FILES')
    const out: GitWorktreeFile[] = []
    let truncated = false
    const includeFile = opts.includeFile ?? (() => true)
    const includeDir = opts.includeDir ?? (() => true)
    const walk = async (dir: FileHandle, relPrefix: string): Promise<Outcome<true>> => {
      let entries
      try { entries = await readdir(procPath(dir), { withFileTypes: true }) } catch { return refuse('ProviderError', ctx, { subject: profileId, detail: 'directory read failed' }) }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const ent of entries) {
        if (ent.name === '.git') continue
        if (truncated) return ok(true)
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
        const p = procPath(dir, ent.name)
        let st
        try { st = await lstat(p) } catch { return refuse('ProviderError', ctx, { subject: profileId, detail: 'entry stat failed' }) }
        if (st.isSymbolicLink()) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'symlink refused' })
        if (st.isDirectory()) {
          if (!includeDir(rel)) continue
          const child = await this.openSubdir(dir, ent.name, root.value.real, ctx, profileId)
          if (!child.ok) return child as Outcome<never>
          try {
            const r = await walk(child.value, rel)
            if (!r.ok) return r
          } finally { await child.value.close().catch(() => undefined) }
          continue
        }
        if (!st.isFile()) return refuse('PathOutsideProject', ctx, { subject: profileId, detail: 'non-regular entry refused' })
        if (!includeFile(rel)) continue
        if (out.length >= max) { truncated = true; return ok(true) }
        out.push({ path: rel, size: st.size })
      }
      return ok(true)
    }
    try {
      const walked = await walk(root.value.fh, '')
      if (!walked.ok) return walked
      return ok({ files: out, truncated })
    } finally { await root.value.fh.close().catch(() => undefined) }
  }

  async guardedWrite(handle: GitRootHandle, profileId: string, relativePath: string, text: string, guard: GitWriteGuard, ctx: CorrelationContext): Promise<Outcome<{ readonly sha256: string; readonly size: number }>> {
    if (Buffer.byteLength(text, 'utf8') > limitValue('MAX_EXPORT_BYTES')) return refuse('OversizeInput', ctx, { subject: profileId, field: '/text', detail: 'MAX_EXPORT_BYTES exceeded' })
    if (Buffer.byteLength(text, 'utf8') > limitValue('MAX_SOURCE_FILE_BYTES')) return refuse('OversizeInput', ctx, { subject: profileId, field: '/text', detail: 'MAX_SOURCE_FILE_BYTES exceeded' })
    const root = await this.openRoot(handle, ctx, profileId)
    if (!root.ok) return root
    try {
      const parent = await this.openParent(root.value.fh, root.value.real, relativePath, ctx, profileId)
      if (!parent.ok) return parent as Outcome<never>
      try {
        const parentFh = parent.value.parent
        const name = partsOf(relativePath).at(-1)!
        const targetPath = procPath(parentFh, name)
        const guardCheck = await this.verifyGuardAt(parentFh, name, guard, ctx, profileId)
        if (!guardCheck.ok) return guardCheck as Outcome<never>
        const bytes = Buffer.from(text, 'utf8')
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        const tempName = `.emerald-git-tmp-${randomBytes(12).toString('hex')}`
        const tempPath = procPath(parentFh, tempName)
        let fd: FileHandle | undefined
        let published = false
        try {
          this.fault('write.temp', relativePath)
          fd = await open(tempPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW, 0o600)
          await fd.writeFile(bytes)
          this.fault('write.fsync', relativePath)
          await fd.sync()
          await fd.close()
          fd = undefined
          const recheck = await this.verifyGuardAt(parentFh, name, guard, ctx, profileId)
          if (!recheck.ok) return recheck as Outcome<never>
          this.fault('write.rename', relativePath)
          if (guard.kind === 'absent') {
            try {
              await link(tempPath, targetPath)
            } catch (err: any) {
              if (err && err.code === 'EEXIST') return refuse('ConflictError', ctx, { subject: profileId, field: '/guard', detail: 'target exists for absent guard' })
              throw err
            }
            await unlink(tempPath).catch(() => undefined)
            published = true
          } else {
            await rename(tempPath, targetPath)
            published = true
          }
          return ok({ sha256, size: bytes.length })
        } catch {
          return refuse('ProviderError', ctx, { subject: profileId, field: '/path', detail: 'atomic write failed' })
        } finally {
          if (fd) await fd.close().catch(() => undefined)
          if (!published) await unlink(tempPath).catch(() => undefined)
        }
      } finally { await this.closeAll(parent.value.opened) }
    } finally { await root.value.fh.close().catch(() => undefined) }
  }
}

void O_DSYNC
