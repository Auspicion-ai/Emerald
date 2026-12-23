import { open } from 'node:fs/promises'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { limitValue } from '../shared/emerald/canonical.js'
import { computePolicyDigest } from '../shared/emerald/canonical-json.js'
import { refuse, type Outcome } from '../shared/emerald/result.js'
import { isPlainObject } from '../shared/emerald/validate.js'
import type { BridgeAuthOptions } from './auth.js'

const MODULE_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

function ctx(): { readonly correlationId: string } { return { correlationId: 'operator-settings' } }

function validPemPublicKey(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 16384) return false
  try { return createPublicKey(value).asymmetricKeyType === 'ed25519' } catch { return false }
}

function validPemPrivateKey(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32768) return false
  try { return createPrivateKey(value).asymmetricKeyType === 'ed25519' } catch { return false }
}

/**
 * Loads the operator-approved capability snapshot and control bootstrap keys for the gnosis service.
 * Never logs keys or policy material. Missing/mismatched policy fails `ApprovalRequired`; malformed
 * control keys / bridge identity fails `SchemaMismatch`.
 */
export async function loadOperatorBridgeSettings(filePath: string, service = 'gnosis'): Promise<Outcome<BridgeAuthOptions>> {
  let raw: string
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const stat = await handle.stat()
    if (stat.size > limitValue('MAX_TOOL_ARG_BYTES')) return refuse('OversizeInput', ctx(), { field: '/settings', detail: 'operator settings file too large' })
    const buf = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const read = await handle.read(buf, offset, stat.size - offset, offset)
      if (read.bytesRead <= 0) break
      offset += read.bytesRead
    }
    raw = buf.subarray(0, offset).toString('utf8')
  } catch {
    return refuse('SchemaMismatch', ctx(), { field: '/settings', detail: 'operator settings file unreadable' })
  } finally {
    if (handle) { try { await handle.close() } catch { /* ignore */ } }
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return refuse('SchemaMismatch', ctx(), { field: '/settings', detail: 'operator settings JSON malformed' }) }
  if (!isPlainObject(parsed)) return refuse('SchemaMismatch', ctx(), { field: '/settings' })
  const caps = parsed.capabilityPolicies
  if (!isPlainObject(caps)) return refuse('ApprovalRequired', ctx(), { field: '/capabilityPolicies', detail: 'capability policy snapshot missing' })
  const services = caps.services
  const controlRoot = caps._control
  if (!isPlainObject(services) || !isPlainObject(controlRoot)) return refuse('ApprovalRequired', ctx(), { field: '/capabilityPolicies', detail: 'capability policy snapshot missing' })
  const policy = services[service]
  if (!isPlainObject(policy)) return refuse('ApprovalRequired', ctx(), { field: `/capabilityPolicies/services/${service}`, detail: 'service capability policy missing' })
  const audience = policy.audience
  const scope = policy.scope
  const keyIdRef = policy.keyIdRef
  const policyDigest = policy.policyDigest
  const allowedModules = policy.allowedModules
  if (typeof audience !== 'string' || audience.length === 0 || audience.length > 128 ||
      typeof scope !== 'string' || scope.length === 0 || scope.length > 128 ||
      typeof keyIdRef !== 'string' || keyIdRef.length === 0 || keyIdRef.length > 128 ||
      typeof policyDigest !== 'string' || !/^[0-9a-f]{64}$/.test(policyDigest) ||
      !Array.isArray(allowedModules) || allowedModules.length === 0 || allowedModules.length > limitValue('MAX_POLICY_MODULES')) {
    return refuse('ApprovalRequired', ctx(), { field: `/capabilityPolicies/services/${service}`, detail: 'service capability policy malformed' })
  }
  const modules: string[] = []
  const seen = new Set<string>()
  for (const mod of allowedModules) {
    if (typeof mod !== 'string' || !MODULE_NAME_RE.test(mod) || seen.has(mod)) {
      return refuse('ApprovalRequired', ctx(), { field: `/capabilityPolicies/services/${service}/allowedModules`, detail: 'service capability policy malformed' })
    }
    seen.add(mod)
    modules.push(mod)
  }
  if (modules.some((m, i) => i > 0 && modules[i - 1]! > m)) {
    return refuse('ApprovalRequired', ctx(), { field: `/capabilityPolicies/services/${service}/allowedModules`, detail: 'allowedModules must be sorted' })
  }
  const digest = computePolicyDigest({ audience, scope, allowedModules: modules, keyIdRef }, ctx())
  if (!digest.ok || digest.value !== policyDigest) {
    return refuse('ApprovalRequired', ctx(), { field: `/capabilityPolicies/services/${service}/policyDigest`, detail: 'policy digest mismatch' })
  }
  const control = controlRoot[service]
  if (!isPlainObject(control)) return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}`, detail: 'control policy missing' })
  if (!Array.isArray(control.controlPublicKeys) || control.controlPublicKeys.length === 0 || control.controlPublicKeys.length > limitValue('MAX_POLICY_MODULES')) {
    return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}/controlPublicKeys`, detail: 'control bootstrap keys missing' })
  }
  const controlKeys: { kid: string; publicKey: string; notBefore?: string; notAfter?: string; retired?: boolean }[] = []
  const kids = new Set<string>()
  for (let i = 0; i < control.controlPublicKeys.length; i += 1) {
    const k = control.controlPublicKeys[i]
    if (!isPlainObject(k) || typeof k.kid !== 'string' || k.kid.length === 0 || k.kid.length > 128 || kids.has(k.kid) || !validPemPublicKey(k.publicKey)) {
      return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}/controlPublicKeys/${i}`, detail: 'control bootstrap key malformed' })
    }
    if (k.notBefore !== undefined && (typeof k.notBefore !== 'string' || Number.isNaN(Date.parse(k.notBefore)))) return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}/controlPublicKeys/${i}` })
    if (k.notAfter !== undefined && (typeof k.notAfter !== 'string' || Number.isNaN(Date.parse(k.notAfter)))) return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}/controlPublicKeys/${i}` })
    const kid = k.kid as string
    const publicKey = k.publicKey as string
    kids.add(kid)
    controlKeys.push({
      kid,
      publicKey,
      ...(typeof k.notBefore === 'string' ? { notBefore: k.notBefore } : {}),
      ...(typeof k.notAfter === 'string' ? { notAfter: k.notAfter } : {}),
      ...(k.retired === true ? { retired: true } : {})
    })
  }
  const identity = control.bridgeIdentity
  if (!isPlainObject(identity) || typeof identity.kid !== 'string' || identity.kid.length === 0 || identity.kid.length > 128 || !validPemPrivateKey(identity.privateKeyPem)) {
    return refuse('SchemaMismatch', ctx(), { field: `/capabilityPolicies/_control/${service}/bridgeIdentity`, detail: 'bridge control identity missing or malformed' })
  }
  const identityKid = identity.kid as string
  const privateKeyPem = identity.privateKeyPem as string
  return {
    ok: true,
    value: {
      audience,
      scope,
      allowedModules: modules,
      policyDigest,
      keyIdRef,
      controlKeys,
      serviceName: service,
      bridgeIdentity: { kid: identityKid, privateKeyPem }
    }
  }
}
