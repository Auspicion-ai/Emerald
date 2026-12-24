import { AsyncLocalStorage } from 'node:async_hooks'
import { ok, refuse, type CorrelationContext, type Outcome } from '../../shared/emerald/result.js'

export interface ProfileLockManager {
  acquire(profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext): Outcome<() => void>
}

interface Lease { mode: 'shared' | 'exclusive'; refs: number }
interface Held { readonly profileId: string; readonly mode: 'shared' | 'exclusive'; count: number }

export class ProfileLockManagerImpl implements ProfileLockManager {
  private readonly leases = new Map<string, Lease>()
  private readonly held = new AsyncLocalStorage<Map<string, Held>>()

  acquire(profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext): Outcome<() => void> {
    if (typeof profileId !== 'string' || profileId.length === 0) return refuse('InvalidArgument', ctx, { subject: 'profileId', field: '/profileId' })
    const current = this.held.getStore()
    const reentrant = current?.get(profileId)
    if (reentrant) {
      if (reentrant.mode === 'shared' && mode === 'exclusive') {
        return refuse('ConflictError', ctx, { subject: profileId, field: '/profileId', detail: 'shared lease cannot be upgraded to exclusive' })
      }
      reentrant.count += 1
      let released = false
      return ok(() => {
        if (released) return
        released = true
        reentrant.count -= 1
        if (reentrant.count <= 0) current!.delete(profileId)
      })
    }
    const existing = this.leases.get(profileId)
    if (existing) {
      if (mode === 'exclusive' || existing.mode === 'exclusive') {
        return refuse('ConflictError', ctx, { subject: profileId, field: '/profileId', detail: 'profile is busy' })
      }
      existing.refs += 1
      let released = false
      return ok(() => {
        if (released) return
        released = true
        existing.refs -= 1
        if (existing.refs <= 0) this.leases.delete(profileId)
      })
    }
    this.leases.set(profileId, { mode, refs: 1 })
    if (current) current.set(profileId, { profileId, mode, count: 1 })
    let released = false
    return ok(() => {
      if (released) return
      released = true
      const lease = this.leases.get(profileId)
      if (lease) {
        lease.refs -= 1
        if (lease.refs <= 0) this.leases.delete(profileId)
      }
      if (current) current.delete(profileId)
    })
  }

  async runWithLease<T>(profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext, fn: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const existing = this.held.getStore()
    const acquired = this.acquire(profileId, mode, ctx)
    if (!acquired.ok) return acquired
    if (existing) {
      // acquire already checked reentrancy/upgrade and registered the new lease in the current store.
      try { return await fn() } finally { acquired.value() }
    }
    const store = new Map<string, Held>()
    store.set(profileId, { profileId, mode, count: 1 })
    try {
      return await this.held.run(store, fn)
    } finally {
      acquired.value()
    }
  }

  isHeld(profileId: string): boolean { return this.leases.has(profileId) }
}

export function createProfileLockManager(): ProfileLockManagerImpl { return new ProfileLockManagerImpl() }

interface ReentrantHeld { mode: 'shared' | 'exclusive'; count: number }
const leaseScope = new AsyncLocalStorage<Map<ProfileLockManager, Map<string, ReentrantHeld>>>()

export function acquireProfileLease(locks: ProfileLockManager, profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext): Outcome<() => void> {
  const store = leaseScope.getStore()
  const existing = store?.get(locks)?.get(profileId)
  if (existing) {
    if (existing.mode === 'shared' && mode === 'exclusive') {
      return refuse('ConflictError', ctx, { subject: profileId, field: '/profileId', detail: 'shared lease cannot be upgraded to exclusive' })
    }
    existing.count += 1
    let released = false
    return ok(() => {
      if (released) return
      released = true
      existing.count -= 1
      if (existing.count <= 0) store!.get(locks)!.delete(profileId)
    })
  }
  const acquired = locks.acquire(profileId, mode, ctx)
  if (!acquired.ok) return acquired
  const activeStore = store ?? new Map<ProfileLockManager, Map<string, ReentrantHeld>>()
  let byProfile = activeStore.get(locks)
  if (!byProfile) { byProfile = new Map(); activeStore.set(locks, byProfile) }
  const entry: ReentrantHeld = { mode, count: 1 }
  byProfile.set(profileId, entry)
  let released = false
  return ok(() => {
    if (released) return
    released = true
    entry.count -= 1
    if (entry.count <= 0) byProfile!.delete(profileId)
    acquired.value()
  })
}

export async function runWithProfileLease<T>(locks: ProfileLockManager, profileId: string, mode: 'shared' | 'exclusive', ctx: CorrelationContext, fn: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const acquired = acquireProfileLease(locks, profileId, mode, ctx)
  if (!acquired.ok) return acquired
  try {
    if (leaseScope.getStore()) {
      return await fn()
    }
    const store = new Map<ProfileLockManager, Map<string, ReentrantHeld>>()
    const byProfile = new Map<string, ReentrantHeld>()
    // acquireProfileLease already stored entry in its own temporary store; mirror count for nested access.
    const existing = leaseScope.getStore()
    void existing
    // Re-acquire entry shape: derive from an explicit local entry by calling helper under new store is simpler:
    byProfile.set(profileId, { mode, count: 1 })
    store.set(locks, byProfile)
    try {
      return await leaseScope.run(store, fn)
    } finally {
      // Outer release below handles underlying lease; ensure count cleanup.
      byProfile.delete(profileId)
    }
  } finally {
    acquired.value()
  }
}
