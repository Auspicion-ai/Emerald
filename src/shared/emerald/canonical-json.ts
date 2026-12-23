import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { limitValue } from './canonical.js'
import { ok, refuse, type CorrelationContext, type Outcome } from './result.js'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export class CanonicalJsonError extends Error {
  readonly field?: string
  constructor(message: string, field?: string) {
    super(message)
    this.name = 'CanonicalJsonError'
    this.field = field
  }
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function canonicalJsonString(value: unknown): string {
  const seen = new Set<unknown>()
  const walk = (v: unknown, path: string): string => {
    if (v === null) return 'null'
    const t = typeof v
    if (t === 'string') {
      if (hasLoneSurrogate(v as string)) throw new CanonicalJsonError('lone surrogate in string', path)
      return JSON.stringify(v)
    }
    if (t === 'number') {
      if (!Number.isFinite(v as number)) throw new CanonicalJsonError('non-finite number', path)
      return JSON.stringify(v)
    }
    if (t === 'boolean') return v ? 'true' : 'false'
    if (t === 'undefined' || t === 'function' || t === 'symbol' || t === 'bigint') {
      throw new CanonicalJsonError(`unsupported value type ${t}`, path)
    }
    if (Array.isArray(v)) {
      if (seen.has(v)) throw new CanonicalJsonError('cyclic value', path)
      seen.add(v)
      const parts: string[] = []
      for (let i = 0; i < v.length; i += 1) {
        if (!(i in v)) throw new CanonicalJsonError('array hole', `${path}/${i}`)
        parts.push(walk(v[i], `${path}/${i}`))
      }
      seen.delete(v)
      return `[${parts.join(',')}]`
    }
    if (!isPlainObject(v)) throw new CanonicalJsonError('non-plain object', path)
    if (seen.has(v)) throw new CanonicalJsonError('cyclic value', path)
    seen.add(v)
    const keys = Object.keys(v).sort()
    const parts: string[] = []
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) throw new CanonicalJsonError('forbidden key', `${path}/${k}`)
      if (hasLoneSurrogate(k)) throw new CanonicalJsonError('lone surrogate in key', path)
      const entry = v[k]
      if (entry === undefined) throw new CanonicalJsonError('undefined value', `${path}/${k}`)
      parts.push(`${JSON.stringify(k)}:${walk(entry, `${path}/${k}`)}`)
    }
    seen.delete(v)
    return `{${parts.join(',')}}`
  }
  return walk(value, '')
}

export function canonicalJsonStringify(value: unknown, ctx: CorrelationContext): Outcome<string> {
  try {
    return { ok: true, value: canonicalJsonString(value) }
  } catch (e) {
    const field = e instanceof CanonicalJsonError && e.field ? e.field : undefined
    return refuse('InvalidArgument', ctx, { field, detail: 'value is not canonical JSON' })
  }
}

interface Parsed {
  value: unknown
  next: number
  pointerPrefix: string
}

export function parseJsonStrict(
  input: string,
  opts: { maxDepth: number; forbiddenKeys?: ReadonlySet<string>; pointer?: string } = { maxDepth: 64 }
): unknown {
  if (typeof input !== 'string') throw new CanonicalJsonError('not a string')
  if (hasLoneSurrogate(input)) throw new CanonicalJsonError('lone surrogate in JSON input')
  const forbidden = opts.forbiddenKeys ?? FORBIDDEN_KEYS
  let i = 0
  const len = input.length
  const base = opts.pointer ?? ''

  const fail = (message: string, pointer = base): never => {
    throw new CanonicalJsonError(message, pointer)
  }
  const ws = (): void => {
    while (i < len) {
      const c = input[i]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i += 1
      else break
    }
  }
  const parseString = (pointer: string): string => {
    if (input[i] !== '"') fail('expected string', pointer)
    i += 1
    let out = ''
    while (i < len) {
      const ch = input[i]!
      if (ch === '"') {
        i += 1
        if (hasLoneSurrogate(out)) fail('lone surrogate in string', pointer)
        return out
      }
      if (ch === '\\') {
        i += 1
        const esc = input[i]
        if (esc === undefined) fail('unterminated escape', pointer)
        if (esc === '"' || esc === '\\' || esc === '/') {
          out += esc
          i += 1
        } else if (esc === 'b') { out += '\b'; i += 1 }
        else if (esc === 'f') { out += '\f'; i += 1 }
        else if (esc === 'n') { out += '\n'; i += 1 }
        else if (esc === 'r') { out += '\r'; i += 1 }
        else if (esc === 't') { out += '\t'; i += 1 }
        else if (esc === 'u') {
          const hex = input.slice(i + 1, i + 5)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('invalid unicode escape', pointer)
          out += String.fromCharCode(parseInt(hex, 16))
          i += 5
        } else {
          fail('invalid escape', pointer)
        }
      } else {
        const code = ch.charCodeAt(0)
        if (code < 0x20) fail('control character in string', pointer)
        out += ch
        i += 1
      }
    }
    return fail('unterminated string', pointer)
  }

  const parseValue = (pointer: string, depth: number): unknown => {
    ws()
    if (depth > opts.maxDepth) fail('maximum depth exceeded', pointer)
    if (i >= len) fail('unexpected end of input', pointer)
    const ch = input[i]!
    if (ch === '{') {
      i += 1
      ws()
      const obj: Record<string, unknown> = {}
      const seen = new Set<string>()
      if (input[i] === '}') { i += 1; return obj }
      for (;;) {
        ws()
        const key = parseString(pointer)
        if (seen.has(key)) fail('duplicate key', `${pointer}/${key}`)
        if (forbidden.has(key)) fail('forbidden key', `${pointer}/${key}`)
        seen.add(key)
        ws()
        if (input[i] !== ':') fail('expected colon', pointer)
        i += 1
        const val = parseValue(`${pointer}/${key}`, depth + 1)
        Object.defineProperty(obj, key, { value: val, enumerable: true, configurable: true, writable: true })
        ws()
        if (input[i] === ',') { i += 1; continue }
        if (input[i] === '}') { i += 1; return obj }
        fail('expected comma or closing brace', pointer)
      }
    }
    if (ch === '[') {
      i += 1
      ws()
      const arr: unknown[] = []
      if (input[i] === ']') { i += 1; return arr }
      for (;;) {
        arr.push(parseValue(`${pointer}/${arr.length}`, depth + 1))
        ws()
        if (input[i] === ',') { i += 1; continue }
        if (input[i] === ']') { i += 1; return arr }
        fail('expected comma or closing bracket', pointer)
      }
    }
    if (ch === '"') return parseString(pointer)
    if (ch === 't' && input.slice(i, i + 4) === 'true') { i += 4; return true }
    if (ch === 'f' && input.slice(i, i + 5) === 'false') { i += 5; return false }
    if (ch === 'n' && input.slice(i, i + 4) === 'null') { i += 4; return null }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const start = i
      if (ch === '-') i += 1
      if (input[i] === '0') i += 1
      else if (input[i]! >= '1' && input[i]! <= '9') {
        while (i < len && input[i]! >= '0' && input[i]! <= '9') i += 1
      } else fail('invalid number', pointer)
      if (input[i] === '.') {
        i += 1
        if (!(input[i]! >= '0' && input[i]! <= '9')) fail('invalid number', pointer)
        while (i < len && input[i]! >= '0' && input[i]! <= '9') i += 1
      }
      if (input[i] === 'e' || input[i] === 'E') {
        i += 1
        if (input[i] === '+' || input[i] === '-') i += 1
        if (!(input[i]! >= '0' && input[i]! <= '9')) fail('invalid number', pointer)
        while (i < len && input[i]! >= '0' && input[i]! <= '9') i += 1
      }
      const n = Number(input.slice(start, i))
      if (!Number.isFinite(n)) fail('non-finite number', pointer)
      return n
    }
    return fail('unexpected token', pointer)
  }

  const value = parseValue(base, 1)
  ws()
  if (i !== len) fail('trailing data', base)
  return value
}

export function parseStructuredValue(value: string, ctx: CorrelationContext): Outcome<unknown> {
  if (typeof value !== 'string') {
    return refuse('InvalidArgument', ctx, { field: '/', detail: 'structured value must be a string' })
  }
  try {
    const parsed = parseJsonStrict(value, { maxDepth: limitValue('MAX_BLOCK_DEPTH') })
    // Verify the parsed value can be re-emitted canonically (catches edge values).
    canonicalJsonString(parsed)
    return { ok: true, value: parsed }
  } catch (e) {
    const field = e instanceof CanonicalJsonError && e.field ? e.field : undefined
    return refuse('InvalidArgument', ctx, { field, detail: 'invalid or disallowed JSON value' })
  }
}

export function base64urlNoPad(input: string | Uint8Array): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input)
  return buf.toString('base64url')
}

export function capabilitySigningInput(canonicalHeaderJson: string, canonicalPayloadJson: string): string {
  return `${base64urlNoPad(canonicalHeaderJson)}.${base64urlNoPad(canonicalPayloadJson)}`
}

export interface CapabilityPolicyRequestShape {
  readonly audience: string
  readonly scope: string
  readonly allowedModules: readonly string[]
  readonly keyIdRef: string
}

const MODULE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

export function validateCapabilityPolicyRequest(
  value: unknown,
  ctx: CorrelationContext,
  opts: { includeAllowedModules?: boolean } = {}
): Outcome<CapabilityPolicyRequestShape> {
  if (!isPlainObject(value)) return refuse('InvalidArgument', ctx, { field: '/policy', detail: 'expected policy object' })
  const allowedKeys = opts.includeAllowedModules
    ? new Set(['audience', 'scope', 'allowedModules', 'keyIdRef'])
    : new Set(['audience', 'scope', 'keyIdRef'])
  for (const k of Object.keys(value)) {
    if (!allowedKeys.has(k)) return refuse('UnknownField', ctx, { field: `/policy/${k}`, detail: 'unrecognized policy key' })
  }
  for (const key of ['audience', 'scope', 'keyIdRef'] as const) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
      return refuse('MissingField', ctx, { field: `/policy/${key}`, detail: 'required policy field missing' })
    }
    const v = value[key]
    if (typeof v !== 'string') return refuse('InvalidArgument', ctx, { field: `/policy/${key}`, detail: 'expected string' })
    if (hasLoneSurrogate(v)) return refuse('InvalidArgument', ctx, { field: `/policy/${key}`, detail: 'lone surrogate' })
    const len = Array.from(v).length
    if (len === 0) return refuse('ValueOutOfRange', ctx, { field: `/policy/${key}`, detail: 'empty policy field' })
    if (len > 128) return refuse('OversizeInput', ctx, { field: `/policy/${key}`, detail: 'policy field exceeds 128' })
  }
  let allowedModules: string[] = []
  if (opts.includeAllowedModules) {
    if (!Array.isArray(value.allowedModules)) {
      return refuse('InvalidArgument', ctx, { field: '/policy/allowedModules', detail: 'expected array' })
    }
    const maxModules = limitValue('MAX_POLICY_MODULES')
    if (value.allowedModules.length === 0) {
      return refuse('ValueOutOfRange', ctx, { field: '/policy/allowedModules', detail: 'empty allowlist' })
    }
    if (value.allowedModules.length > maxModules) {
      return refuse('OversizeInput', ctx, { field: '/policy/allowedModules', detail: 'allowlist exceeds MAX_POLICY_MODULES' })
    }
    const seen = new Set<string>()
    for (let i = 0; i < value.allowedModules.length; i += 1) {
      const mod = value.allowedModules[i]
      if (typeof mod !== 'string' || !MODULE_NAME_RE.test(mod)) {
        return refuse('InvalidArgument', ctx, { field: `/policy/allowedModules/${i}`, detail: 'invalid module name' })
      }
      if (seen.has(mod)) return refuse('InvalidArgument', ctx, { field: `/policy/allowedModules/${i}`, detail: 'duplicate module' })
      seen.add(mod)
    }
    allowedModules = [...value.allowedModules as string[]].sort()
  }
  return {
    ok: true,
    value: {
      audience: value.audience as string,
      scope: value.scope as string,
      allowedModules,
      keyIdRef: value.keyIdRef as string
    }
  }
}

function canonicalPolicyJsonRaw(policy: CapabilityPolicyRequestShape): string {
  const normalized = {
    audience: policy.audience,
    scope: policy.scope,
    allowedModules: [...new Set(policy.allowedModules)].sort(),
    keyIdRef: policy.keyIdRef
  }
  return canonicalJsonString(normalized)
}

export function canonicalPolicyJson(policy: unknown, ctx: CorrelationContext): Outcome<string> {
  const validated = validateCapabilityPolicyRequest(policy, ctx, { includeAllowedModules: true })
  if (!validated.ok) return validated
  try {
    return { ok: true, value: canonicalPolicyJsonRaw(validated.value) }
  } catch {
    return refuse('InvalidArgument', ctx, { field: '/policy', detail: 'policy is not canonical JSON' })
  }
}

export function computePolicyDigest(policy: unknown, ctx: CorrelationContext): Outcome<string> {
  const canonical = canonicalPolicyJson(policy, ctx)
  if (!canonical.ok) return canonical
  return { ok: true, value: createHash('sha256').update(canonical.value, 'utf8').digest('hex') }
}

export function verifySharedTestVector(input: {
  header: unknown
  payload: unknown
  policy: CapabilityPolicyRequestShape
  vector: {
    headerCanonicalJson: string
    payloadCanonicalJson: string
    headerBase64url: string
    payloadBase64url: string
    signingInput: string
    token: string
    signatureBase64url: string
    policyCanonicalJson: string
    policyDigest: string
    verificationPublicKeyPem?: string
  }
}): Outcome<true> {
  const ctx: CorrelationContext = { correlationId: 'vector-check' }
  try {
    const hc = canonicalJsonString(input.header)
    const pc = canonicalJsonString(input.payload)
    const pol = canonicalPolicyJsonRaw(input.policy)
    if (hc !== input.vector.headerCanonicalJson) return refuse('SchemaMismatch', ctx, { field: '/header' })
    if (pc !== input.vector.payloadCanonicalJson) return refuse('SchemaMismatch', ctx, { field: '/payload' })
    if (pol !== input.vector.policyCanonicalJson) return refuse('SchemaMismatch', ctx, { field: '/policy' })
    const hb = base64urlNoPad(hc)
    const pb = base64urlNoPad(pc)
    if (hb !== input.vector.headerBase64url) return refuse('SchemaMismatch', ctx, { field: '/headerBase64url' })
    if (pb !== input.vector.payloadBase64url) return refuse('SchemaMismatch', ctx, { field: '/payloadBase64url' })
    const signing = `${hb}.${pb}`
    if (signing !== input.vector.signingInput) return refuse('SchemaMismatch', ctx, { field: '/signingInput' })
    if (`${signing}.${input.vector.signatureBase64url}` !== input.vector.token) {
      return refuse('SchemaMismatch', ctx, { field: '/token' })
    }
    const digest = createHash('sha256').update(pol, 'utf8').digest('hex')
    if (digest !== input.vector.policyDigest) return refuse('SchemaMismatch', ctx, { field: '/policyDigest' })
    if (!input.vector.verificationPublicKeyPem) {
      return refuse('SchemaMismatch', ctx, { field: '/verificationPublicKeyPem', detail: 'verification key required' })
    }
    const key = createPublicKey(input.vector.verificationPublicKeyPem)
    const sig = Buffer.from(input.vector.signatureBase64url, 'base64url')
    const okSig = cryptoVerify(null, Buffer.from(signing, 'utf8'), key, sig)
    if (!okSig) return refuse('SchemaMismatch', ctx, { field: '/signature', detail: 'shared vector signature verification failed' })
    return ok(true)
  } catch {
    return refuse('SchemaMismatch', ctx, { detail: 'shared vector mismatch' })
  }
}
