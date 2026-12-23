import { constants as fsConstants } from 'node:fs'
import { lstat, open, readdir, readlink, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { limitValue } from '../shared/emerald/canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject, validateId, validateProjectPath } from '../shared/emerald/validate.js'
import type { FsDeps, ImportFileBytes, ImportFileRef, ReadImportInput, ScanInput } from './schema.js'

const LANGUAGE_BY_EXT: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript'
}

function languageForPath(p: string): string | undefined {
  return LANGUAGE_BY_EXT[path.extname(p).toLowerCase()]
}

function insideRoot(rootReal: string, targetReal: string): boolean {
  return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep)
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function checkInputClosed(
  input: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  ctx: CorrelationContext
): Outcome<true> {
  const set = new Set(allowed)
  for (const k of Object.keys(input)) {
    if (!set.has(k)) return refuse('UnknownField', ctx, { field: `/${k}` })
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(input, k) || input[k] === undefined) {
      return refuse('MissingField', ctx, { field: `/${k}` })
    }
  }
  return ok(true)
}

async function realRoot(rootRef: unknown, ctx: CorrelationContext): Promise<Outcome<string>> {
  if (typeof rootRef !== 'string') return refuse('InvalidArgument', ctx, { field: 'rootRef', detail: 'rootRef must be a string' })
  if (rootRef.length === 0 || !path.isAbsolute(rootRef)) {
    return refuse('PathInvalid', ctx, { field: 'rootRef', detail: 'rootRef must be an absolute path' })
  }
  try {
    const rp = await realpath(rootRef)
    const st = await stat(rp)
    if (!st.isDirectory()) return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'rootRef', detail: 'import root is not a directory' })
    return ok(rp)
  } catch {
    return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'rootRef', detail: 'import root is not accessible' })
  }
}

async function procFdPath(fd: number): Promise<string> {
  return `/proc/self/fd/${fd}`
}

async function verifyDirFd(fd: number, rootReal: string): Promise<boolean> {
  try {
    const target = await readlink(await procFdPath(fd))
    return insideRoot(rootReal, target)
  } catch {
    return false
  }
}

async function openDirNoFollow(rootReal: string, procPath: string): Promise<Outcome<import('node:fs/promises').FileHandle>> {
  try {
    const handle = await open(procPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW)
    if (!(await verifyDirFd(handle.fd, rootReal))) {
      await handle.close().catch(() => {})
      return refuse('PathOutsideProject', { correlationId: 'import-fs' }, { subject: 'import-root', field: 'path', detail: 'directory escaped import root' })
    }
    return ok(handle)
  } catch {
    return refuse('PathOutsideProject', { correlationId: 'import-fs' }, { subject: 'import-root', field: 'path', detail: 'directory could not be opened safely' })
  }
}

export async function scanImportRoot(input: unknown, deps: FsDeps = {}): Promise<Outcome<readonly ImportFileRef[]>> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  let rootFdHandle: import('node:fs/promises').FileHandle | undefined
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected ScanInput object' })
    const closed = checkInputClosed(input, ['rootRef', 'correlationId', 'include', 'maxFiles'], ['rootRef', 'correlationId'], ctx)
    if (!closed.ok) return closed
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId' })
    if (input.maxFiles !== undefined) {
      if (typeof input.maxFiles !== 'number' || !Number.isInteger(input.maxFiles) || input.maxFiles < 1) {
        return refuse('InvalidArgument', ctx, { field: '/maxFiles', detail: 'maxFiles must be a positive integer' })
      }
      if (input.maxFiles > limitValue('MAX_PROJECT_FILES')) {
        return refuse('OversizeInput', ctx, { field: '/maxFiles', detail: 'maxFiles exceeds MAX_PROJECT_FILES' })
      }
    }
    const allowedExt = new Set<string>()
    if (input.include !== undefined) {
      if (!Array.isArray(input.include)) return refuse('InvalidArgument', ctx, { field: '/include' })
      for (let i = 0; i < input.include.length; i += 1) {
        const ext = input.include[i]
        if (typeof ext !== 'string' || !/^\.?[A-Za-z0-9]+$/.test(ext)) {
          return refuse('InvalidArgument', ctx, { field: `/include/${i}`, detail: 'invalid extension filter' })
        }
        allowedExt.add((ext.startsWith('.') ? ext : `.${ext}`).toLowerCase())
      }
    }
    const rootResult = await realRoot(input.rootRef, ctx)
    if (!rootResult.ok) return rootResult
    const rootReal = rootResult.value
    const maxFiles = typeof input.maxFiles === 'number'
      ? Math.min(input.maxFiles, limitValue('MAX_PROJECT_FILES'))
      : limitValue('MAX_PROJECT_FILES')
    const opened = await openDirNoFollow(rootReal, rootReal)
    if (!opened.ok) return refuse(opened.refusal.name, ctx, { subject: 'import-root', field: 'rootRef', detail: opened.refusal.detail })
    rootFdHandle = opened.value
    const refs: ImportFileRef[] = []
    const walk = async (dirHandle: import('node:fs/promises').FileHandle, relPrefix: string): Promise<Outcome<true>> => {
      const dirPath = await procFdPath(dirHandle.fd)
      const entries = (await readdir(dirPath)).sort(compareStrings)
      for (const name of entries) {
        const entryPath = `${dirPath}/${name}`
        const rel = relPrefix ? `${relPrefix}/${name}` : name
        const lst = await lstat(entryPath)
        if (lst.isSymbolicLink()) {
          let targetReal: string
          try { targetReal = await realpath(entryPath) } catch { return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'path', detail: 'symlink target unreadable' }) }
          if (!insideRoot(rootReal, targetReal)) {
            return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'path', detail: 'symlink escapes import root' })
          }
          continue
        }
        if (lst.isDirectory()) {
          const child = await openDirNoFollow(rootReal, entryPath)
          if (!child.ok) return refuse(child.refusal.name, ctx, { subject: rel, field: 'path', detail: 'directory could not be opened safely' })
          try {
            const res = await walk(child.value, rel)
            if (!res.ok) return res
          } finally {
            await child.value.close().catch(() => {})
          }
          continue
        }
        if (!lst.isFile()) continue
        const ext = path.extname(name).toLowerCase()
        if (allowedExt.size > 0 ? !allowedExt.has(ext) : !(ext in LANGUAGE_BY_EXT)) continue
        const language = languageForPath(rel)
        if (!language) continue
        if (lst.size > limitValue('MAX_SOURCE_FILE_BYTES')) {
          return refuse('FileTooLarge', ctx, { subject: rel, field: 'size', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
        }
        refs.push({ path: rel, language, size: lst.size })
        if (refs.length > maxFiles) {
          return refuse('TooManyFiles', ctx, { subject: 'import-root', field: 'files', detail: 'import root exceeds MAX_PROJECT_FILES' })
        }
      }
      return ok(true)
    }
    const walked = await walk(rootFdHandle, '')
    if (!walked.ok) return walked
    refs.sort((a, b) => compareStrings(a.path, b.path))
    void deps
    return ok(refs)
  } catch {
    return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'rootRef', detail: 'scan failed' })
  } finally {
    if (rootFdHandle) await rootFdHandle.close().catch(() => {})
  }
}

export async function readImportFile(
  input: unknown,
  deps: FsDeps = {}
): Promise<Outcome<ImportFileBytes>> {
  const ctx: CorrelationContext = input && isPlainObject(input) && typeof input.correlationId === 'string'
    ? { correlationId: input.correlationId }
    : { correlationId: 'unknown' }
  let dirHandle: import('node:fs/promises').FileHandle | undefined
  let fileHandle: import('node:fs/promises').FileHandle | undefined
  try {
    if (!isPlainObject(input)) return refuse('InvalidArgument', ctx, { field: '/', detail: 'expected ReadImportInput object' })
    const closed = checkInputClosed(input, ['rootRef', 'path', 'correlationId', 'maxBytes'], ['rootRef', 'path', 'correlationId'], ctx)
    if (!closed.ok) return closed
    const corr = validateId('correlation', input.correlationId, ctx)
    if (!corr.ok) return refuse(corr.refusal.name, ctx, { field: '/correlationId' })
    if (input.maxBytes !== undefined) {
      if (typeof input.maxBytes !== 'number' || !Number.isInteger(input.maxBytes) || input.maxBytes < 1) {
        return refuse('InvalidArgument', ctx, { field: '/maxBytes', detail: 'maxBytes must be a positive integer' })
      }
      if (input.maxBytes > limitValue('MAX_SOURCE_FILE_BYTES')) {
        return refuse('OversizeInput', ctx, { field: '/maxBytes', detail: 'maxBytes exceeds MAX_SOURCE_FILE_BYTES' })
      }
    }
    const rel = validateProjectPath(input.path, ctx)
    if (!rel.ok) return refuse(rel.refusal.name, ctx, { field: '/path', detail: rel.refusal.detail ?? 'invalid path' })
    const language = languageForPath(rel.value)
    if (!language) return refuse('UnsupportedLanguage', ctx, { field: 'language', detail: 'unsupported file extension' })
    const rootResult = await realRoot(input.rootRef, ctx)
    if (!rootResult.ok) return rootResult
    const rootReal = rootResult.value
    const openedRoot = await openDirNoFollow(rootReal, rootReal)
    if (!openedRoot.ok) return refuse(openedRoot.refusal.name, ctx, { subject: 'import-root', field: 'rootRef', detail: openedRoot.refusal.detail })
    dirHandle = openedRoot.value
    const segments = rel.value.split('/')
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!
      const dirPath = await procFdPath(dirHandle.fd)
      const stepPath = `${dirPath}/${seg}`
      if (i === segments.length - 1) {
        try {
          fileHandle = await open(stepPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
        } catch (e) {
          const code = (e as { code?: string })?.code
          if (code === 'ELOOP' || code === 'ENOTDIR' || code === 'ENOENT') {
            return refuse('PathOutsideProject', ctx, { subject: rel.value, field: 'path', detail: 'symlink or missing final path component' })
          }
          return refuse('PathOutsideProject', ctx, { subject: rel.value, field: 'path', detail: 'file could not be opened safely' })
        }
        const real = await readlink(await procFdPath(fileHandle.fd))
        if (!insideRoot(rootReal, real)) {
          return refuse('PathOutsideProject', ctx, { subject: rel.value, field: 'path', detail: 'opened file escaped import root' })
        }
      } else {
        const next = await openDirNoFollow(rootReal, stepPath)
        if (!next.ok) return refuse(next.refusal.name, ctx, { subject: rel.value, field: 'path', detail: 'intermediate path component escaped import root' })
        await dirHandle.close().catch(() => {})
        dirHandle = next.value
      }
    }
    if (!fileHandle) return refuse('PathOutsideProject', ctx, { subject: rel.value, field: 'path', detail: 'file not opened' })
    const st = await fileHandle.stat()
    if (!st.isFile()) return refuse('PathOutsideProject', ctx, { subject: rel.value, field: 'path', detail: 'not a regular file' })
    const maxBytes = typeof input.maxBytes === 'number'
      ? Math.min(input.maxBytes, limitValue('MAX_SOURCE_FILE_BYTES'))
      : limitValue('MAX_SOURCE_FILE_BYTES')
    if (st.size > maxBytes) return refuse('FileTooLarge', ctx, { subject: rel.value, field: 'size', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    const { bytesRead } = await fileHandle.read(buf, 0, maxBytes + 1, 0)
    if (bytesRead > maxBytes) return refuse('FileTooLarge', ctx, { subject: rel.value, field: 'size', detail: 'file exceeds MAX_SOURCE_FILE_BYTES' })
    const bytes = new Uint8Array(buf.subarray(0, bytesRead))
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return refuse('ParseFailed', ctx, { subject: rel.value, field: 'bytes', detail: 'invalid UTF-8' })
    }
    void deps
    return ok({ path: rel.value, language, bytes, text })
  } catch {
    return refuse('PathOutsideProject', ctx, { subject: 'import-root', field: 'path', detail: 'read failed' })
  } finally {
    if (fileHandle) await fileHandle.close().catch(() => {})
    if (dirHandle) await dirHandle.close().catch(() => {})
  }
}
