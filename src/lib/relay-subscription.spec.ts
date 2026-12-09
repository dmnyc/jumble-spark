import type { Filter } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IRelay, IRelayPool, TSubHandlers } from '@/types/relay-pool'
import {
  RELAY_QUERY_EOSE_GRACE_TIMEOUT,
  RELAY_SUBSCRIPTION_EOSE_TIMEOUT,
  subscribeRelays
} from './relay-subscription'

class FakeRelay implements IRelay {
  publishTimeout = 10_000
  connected = true
  handlers?: TSubHandlers
  subscribeCount = 0

  constructor(readonly url: string) {}

  async publish() {}
  async auth() {}

  subscribe(_filters: Filter[], handlers: TSubHandlers) {
    this.handlers = handlers
    this.subscribeCount++
    return { close: () => {} }
  }

  emitEose() {
    this.handlers?.oneose?.()
  }

  emitClose(reason: string) {
    this.handlers?.onclose?.(reason)
  }
}

class FakePool implements IRelayPool {
  trackRelays = true
  relays = new Map<string, FakeRelay>()
  unavailable = new Set<string>()
  markedUnavailable: string[] = []

  async ensureRelay(url: string): Promise<IRelay> {
    let relay = this.relays.get(url)
    if (!relay) {
      relay = new FakeRelay(url)
      this.relays.set(url, relay)
    }
    return relay
  }

  isRelayUnavailable(url: string): boolean {
    return this.unavailable.has(url)
  }

  markRelayUnavailable(url: string): void {
    this.unavailable.add(url)
    this.markedUnavailable.push(url)
  }

  close() {}
  setAllowInsecure() {}
  setTrustedInsecureRelayUrls() {}
  getSeenRelays() {
    return []
  }
  trackEventSeen() {}
}

describe('subscribeRelays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('settles when some relays EOSE and another relay closes', async () => {
    const pool = new FakePool()
    const oneose = vi.fn()
    subscribeRelays(pool, ['wss://one.example', 'wss://two.example'], [{}], { oneose })
    await flushPromises()

    pool.relays.get('wss://one.example')!.emitEose()
    pool.relays.get('wss://two.example')!.emitClose('rate-limited')

    expect(oneose).toHaveBeenNthCalledWith(1, false)
    expect(oneose).toHaveBeenNthCalledWith(2, true)
  })

  it('uses an absolute EOSE deadline that includes connection time', async () => {
    const pool = new FakePool()
    pool.ensureRelay = async () => await new Promise<IRelay>(() => {})
    const oneose = vi.fn()
    subscribeRelays(pool, ['wss://silent.example'], [{}], { oneose })

    await vi.advanceTimersByTimeAsync(RELAY_SUBSCRIPTION_EOSE_TIMEOUT)

    expect(oneose).toHaveBeenCalledOnce()
    expect(oneose).toHaveBeenCalledWith(true)
  })

  it('settles an auth-required relay when authentication fails', async () => {
    const pool = new FakePool()
    const oneose = vi.fn()
    const onclose = vi.fn()
    const authenticate = vi.fn(async () => {
      throw new Error('auth failed')
    })
    subscribeRelays(pool, ['wss://auth.example'], [{}], {
      oneose,
      onclose,
      getAuthenticator: () => authenticate
    })
    await flushPromises()

    pool.relays.get('wss://auth.example')!.emitClose('auth-required: restricted')
    await flushPromises()

    expect(authenticate).toHaveBeenCalledOnce()
    expect(oneose).toHaveBeenCalledWith(true)
    expect(onclose).toHaveBeenCalledWith('wss://auth.example', 'auth-required: restricted')
  })

  it('resubscribes after successful authentication while the caller remains active', async () => {
    const pool = new FakePool()
    const authenticate = vi.fn(async () => undefined)
    subscribeRelays(pool, ['wss://auth.example'], [{}], {
      getAuthenticator: () => authenticate
    })
    await flushPromises()

    const relay = pool.relays.get('wss://auth.example')!
    relay.emitClose('auth-required: restricted')
    await flushPromises()

    expect(relay.subscribeCount).toBe(2)
  })

  it('settles an empty relay list asynchronously', async () => {
    const oneose = vi.fn()
    subscribeRelays(new FakePool(), [], [{}], { oneose })
    expect(oneose).not.toHaveBeenCalled()

    await flushPromises()

    expect(oneose).toHaveBeenCalledWith(true)
  })

  it('settles hung straggler relays after eoseGraceTimeout once a connected relay EOSEs', async () => {
    const pool = new FakePool()
    const fastRelay = new FakeRelay('wss://fast.example')
    pool.relays.set(fastRelay.url, fastRelay)
    pool.ensureRelay = async (url: string) => {
      if (url === fastRelay.url) return fastRelay
      return await new Promise<IRelay>(() => {})
    }

    const oneose = vi.fn()
    subscribeRelays(pool, ['wss://fast.example', 'wss://hung.example'], [{}], {
      oneose,
      eoseGraceTimeout: RELAY_QUERY_EOSE_GRACE_TIMEOUT
    })
    await flushPromises()

    fastRelay.emitEose()
    expect(oneose).toHaveBeenCalledTimes(1)
    expect(oneose).toHaveBeenLastCalledWith(false)

    await vi.advanceTimersByTimeAsync(RELAY_QUERY_EOSE_GRACE_TIMEOUT - 1)
    expect(oneose).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(oneose).toHaveBeenCalledTimes(2)
    expect(oneose).toHaveBeenLastCalledWith(true)
    expect(pool.markedUnavailable).toEqual(['wss://hung.example'])

    // Advancing past the full 10s deadline must not emit again.
    await vi.advanceTimersByTimeAsync(RELAY_SUBSCRIPTION_EOSE_TIMEOUT)
    expect(oneose).toHaveBeenCalledTimes(2)
  })

  it('does not mark a connected slow relay unavailable when eoseGraceTimeout fires', async () => {
    const pool = new FakePool()
    const fastRelay = new FakeRelay('wss://fast.example')
    const slowConnectedRelay = new FakeRelay('wss://slow.example')
    slowConnectedRelay.connected = true
    pool.relays.set(fastRelay.url, fastRelay)
    pool.relays.set(slowConnectedRelay.url, slowConnectedRelay)

    const oneose = vi.fn()
    subscribeRelays(pool, [fastRelay.url, slowConnectedRelay.url], [{}], {
      oneose,
      eoseGraceTimeout: RELAY_QUERY_EOSE_GRACE_TIMEOUT
    })
    await flushPromises()

    fastRelay.emitEose()
    await vi.advanceTimersByTimeAsync(RELAY_QUERY_EOSE_GRACE_TIMEOUT)

    expect(oneose).toHaveBeenLastCalledWith(true)
    expect(pool.markedUnavailable).toEqual([])
  })

  it('skips unavailable relays during multi-relay fan-out but preserves single-relay and all-unavailable fallbacks', async () => {
    const pool = new FakePool()
    pool.unavailable.add('wss://dead.example')
    const oneose = vi.fn()

    // Multi-relay fan-out skips the unavailable relay and settles immediately on the healthy one.
    subscribeRelays(pool, ['wss://healthy.example', 'wss://dead.example'], [{}], { oneose })
    await flushPromises()

    expect(pool.relays.has('wss://healthy.example')).toBe(true)
    expect(pool.relays.has('wss://dead.example')).toBe(false)

    pool.relays.get('wss://healthy.example')!.emitEose()
    expect(oneose).toHaveBeenCalledWith(true)

    // Single-relay request still attempts the unavailable relay.
    const singleOnEose = vi.fn()
    subscribeRelays(pool, ['wss://dead.example'], [{}], { oneose: singleOnEose })
    await flushPromises()
    expect(pool.relays.has('wss://dead.example')).toBe(true)
    pool.relays.get('wss://dead.example')!.emitEose()
    expect(singleOnEose).toHaveBeenCalledWith(true)

    // When all relays are unavailable, falls back to trying all of them.
    const fallbackPool = new FakePool()
    fallbackPool.unavailable.add('wss://dead-a.example')
    fallbackPool.unavailable.add('wss://dead-b.example')
    subscribeRelays(fallbackPool, ['wss://dead-a.example', 'wss://dead-b.example'], [{}], {})
    await flushPromises()
    expect(fallbackPool.relays.has('wss://dead-a.example')).toBe(true)
    expect(fallbackPool.relays.has('wss://dead-b.example')).toBe(true)
  })

  it('does not start eoseGraceTimeout when a relay fails to connect or settles disconnected', async () => {
    const pool = new FakePool()
    const disconnectedRelay = new FakeRelay('wss://dead.example')
    disconnectedRelay.connected = false
    const slowRelay = new FakeRelay('wss://slow.example')
    pool.relays.set(disconnectedRelay.url, disconnectedRelay)
    pool.relays.set(slowRelay.url, slowRelay)

    const oneose = vi.fn()
    subscribeRelays(pool, [disconnectedRelay.url, slowRelay.url], [{}], {
      oneose,
      eoseGraceTimeout: RELAY_QUERY_EOSE_GRACE_TIMEOUT
    })
    await flushPromises()

    // Simulate ManagedRelay.failSubscriptions settling a disconnected relay.
    disconnectedRelay.emitEose()
    expect(oneose).toHaveBeenCalledWith(false)

    await vi.advanceTimersByTimeAsync(RELAY_QUERY_EOSE_GRACE_TIMEOUT + 1_000)
    expect(oneose).toHaveBeenCalledTimes(1)

    slowRelay.emitEose()
    expect(oneose).toHaveBeenCalledTimes(2)
    expect(oneose).toHaveBeenLastCalledWith(true)
  })
})

async function flushPromises() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}
