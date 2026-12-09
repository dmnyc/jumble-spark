import { ApplicationDataKey, ExtendedKind } from '@/constants'
import { Event, kinds } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/services/client.service', () => ({
  default: {}
}))

vi.mock('@/services/indexed-db.service', () => ({
  default: {}
}))

vi.mock('@/services/media-upload.service', () => ({
  default: {}
}))

vi.mock('@/services/local-storage.service', () => ({
  default: {
    getDefaultRelayUrls: () => ['wss://nos.lol/', 'wss://relay.ditto.pub/']
  }
}))

import { bootstrapAccount, TBootstrapAccountOptions, TBootstrapFetchEvents } from './bootstrap'

const PUBKEY = 'a'.repeat(64)
const OTHER_PUBKEY = 'b'.repeat(64)

function makeEvent(overrides: Partial<Event> & { kind: number; created_at: number }): Event {
  return {
    id: `${overrides.kind}-${overrides.created_at}-${Math.random().toString(16).slice(2, 8)}`,
    pubkey: PUBKEY,
    sig: '0'.repeat(128),
    tags: [],
    content: '',
    ...overrides
  }
}

type DeferredFetch = {
  urls: string[]
  emit: (event: Event) => void
  resolve: (events?: Event[]) => void
  reject: (err: unknown) => void
  signal?: AbortSignal
}

function createMockFetchEvents() {
  const calls: DeferredFetch[] = []
  const fetchEvents: TBootstrapFetchEvents = (urls, _filter, options) => {
    return new Promise<Event[]>((resolve, reject) => {
      const entry: DeferredFetch = {
        urls,
        emit: (event) => options?.onevent?.(event),
        resolve: (events = []) => resolve(events),
        reject,
        signal: options?.signal
      }
      calls.push(entry)
    })
  }
  return { fetchEvents, calls }
}

function createCallbacks() {
  return {
    onRelayList: vi.fn(),
    onInitialRelayListReady: vi.fn(),
    onProfile: vi.fn(),
    onFallbackProfile: vi.fn(),
    onFollowList: vi.fn(),
    onMuteList: vi.fn(),
    onBookmarkList: vi.fn(),
    onFavoriteRelays: vi.fn(),
    onBlossomServerList: vi.fn(),
    onUserEmojiList: vi.fn(),
    onPinList: vi.fn(),
    onPinnedUsers: vi.fn(),
    onNotificationsSeenAt: vi.fn()
  }
}

describe('bootstrapAccount', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('applies relay list, profile, follow list, and discovered write relays progressively while a default relay is still stalled', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const bootstrapPromise = bootstrapAccount({
      pubkey: PUBKEY,
      defaultRelays: ['wss://nos.lol/', 'wss://relay.ditto.pub/'],
      filterOutOnionRelays: true,
      storedEvents: {},
      storedNotificationsSeenAt: 0,
      signal: controller.signal,
      fetchEvents,
      ...callbacks
    })

    expect(calls).toHaveLength(1)
    expect(calls[0].urls).toEqual(['wss://nos.lol/', 'wss://relay.ditto.pub/'])

    // Fast default relay streams kind:10002, kind:0, kind:3, and notifications_seen_at
    // while wss://nos.lol/ has not EOSEd yet.
    const relayListEvent = makeEvent({
      kind: kinds.RelayList,
      created_at: 100,
      tags: [
        ['r', 'wss://nostr.wine'],
        ['r', 'wss://relay.ditto.pub/'],
        ['r', 'wss://nostr.land/', 'write'],
        ['r', 'wss://read-only.example/', 'read']
      ]
    })
    const initialProfile = makeEvent({
      kind: kinds.Metadata,
      created_at: 100,
      content: JSON.stringify({ name: 'old-name' })
    })
    const followList = makeEvent({
      kind: kinds.Contacts,
      created_at: 100,
      tags: [['p', OTHER_PUBKEY]]
    })
    const seenAtEvent = makeEvent({
      kind: kinds.Application,
      created_at: 250,
      tags: [['d', ApplicationDataKey.NOTIFICATIONS_SEEN_AT]]
    })

    calls[0].emit(relayListEvent)
    calls[0].emit(initialProfile)
    calls[0].emit(followList)
    calls[0].emit(seenAtEvent)

    // State is updated immediately without waiting for calls[0] to resolve.
    expect(callbacks.onRelayList).toHaveBeenCalledTimes(1)
    expect(callbacks.onInitialRelayListReady).toHaveBeenCalledTimes(1)
    expect(callbacks.onProfile).toHaveBeenCalledWith(initialProfile)
    expect(callbacks.onFollowList).toHaveBeenCalledWith(followList)
    expect(callbacks.onNotificationsSeenAt).toHaveBeenCalledWith(250)

    // Write-relay follow-up fetch starts immediately and excludes already-queried wss://relay.ditto.pub/.
    expect(calls).toHaveLength(2)
    expect(calls[1].urls).toEqual(['wss://nostr.wine/', 'wss://nostr.land/'])

    // Write relay streams a newer profile and an older stale follow list.
    const newerProfile = makeEvent({
      kind: kinds.Metadata,
      created_at: 200,
      content: JSON.stringify({ name: 'new-name' })
    })
    const staleFollowList = makeEvent({
      kind: kinds.Contacts,
      created_at: 50
    })
    calls[1].emit(newerProfile)
    calls[1].emit(staleFollowList)

    expect(callbacks.onProfile).toHaveBeenCalledTimes(2)
    expect(callbacks.onProfile).toHaveBeenLastCalledWith(newerProfile)
    expect(callbacks.onFollowList).toHaveBeenCalledTimes(1)

    // Complete both fetches.
    calls[1].resolve()
    calls[0].resolve()
    await bootstrapPromise

    expect(callbacks.onFallbackProfile).not.toHaveBeenCalled()
    expect(callbacks.onInitialRelayListReady).toHaveBeenCalledTimes(1)
  })

  it('includes stored write relays in the initial fetch and ignores older events than IndexedDB cache', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const storedRelayList = makeEvent({
      kind: kinds.RelayList,
      created_at: 500,
      tags: [['r', 'wss://nostr.wine/']]
    })
    const storedProfile = makeEvent({
      kind: kinds.Metadata,
      created_at: 500,
      content: JSON.stringify({ name: 'cached' })
    })

    const bootstrapPromise = bootstrapAccount({
      pubkey: PUBKEY,
      defaultRelays: ['wss://relay.ditto.pub/'],
      filterOutOnionRelays: true,
      storedEvents: {
        relayList: storedRelayList,
        profile: storedProfile
      },
      storedNotificationsSeenAt: 300,
      signal: controller.signal,
      fetchEvents,
      ...callbacks
    })

    expect(callbacks.onInitialRelayListReady).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].urls).toEqual(['wss://nostr.wine/', 'wss://relay.ditto.pub/'])

    // Older or equal profile events must not trigger updates.
    calls[0].emit(makeEvent({ kind: kinds.Metadata, created_at: 400 }))
    calls[0].emit(makeEvent({ kind: kinds.Metadata, created_at: 500 }))
    expect(callbacks.onProfile).not.toHaveBeenCalled()

    calls[0].resolve()
    await bootstrapPromise

    expect(callbacks.onFallbackProfile).not.toHaveBeenCalled()
    expect(callbacks.onNotificationsSeenAt).toHaveBeenCalledWith(300)
  })

  it('coalesces encrypted mute/pinned lists briefly so newer write-relay copies supersede older copies before decrypt', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const bootstrapPromise = bootstrapAccount({
      pubkey: PUBKEY,
      defaultRelays: ['wss://nos.lol/', 'wss://relay.ditto.pub/'],
      filterOutOnionRelays: true,
      storedEvents: {},
      storedNotificationsSeenAt: 0,
      signal: controller.signal,
      fetchEvents,
      deferredEncryptedApplyDelayMs: 1000,
      ...callbacks
    })

    const olderEncryptedMute = makeEvent({
      kind: kinds.Mutelist,
      created_at: 100,
      content: 'ciphertext-v1'
    })
    const newerEncryptedMute = makeEvent({
      kind: kinds.Mutelist,
      created_at: 200,
      content: 'ciphertext-v2'
    })
    const plaintextPinnedUsers = makeEvent({
      kind: ExtendedKind.PINNED_USERS,
      created_at: 100,
      content: ''
    })

    calls[0].emit(olderEncryptedMute)
    calls[0].emit(plaintextPinnedUsers)

    // Plaintext pinned users applies immediately; encrypted mute list waits briefly.
    expect(callbacks.onPinnedUsers).toHaveBeenCalledWith(plaintextPinnedUsers)
    expect(callbacks.onMuteList).not.toHaveBeenCalled()

    // Newer encrypted mute list arrives 300ms later while fetch is still open.
    vi.advanceTimersByTime(300)
    calls[0].emit(newerEncryptedMute)
    expect(callbacks.onMuteList).not.toHaveBeenCalled()

    // At 1000ms from first arrival, it flushes once with only the newer event
    // without waiting for the stalled relay to finish.
    vi.advanceTimersByTime(700)
    expect(callbacks.onMuteList).toHaveBeenCalledTimes(1)
    expect(callbacks.onMuteList).toHaveBeenCalledWith(newerEncryptedMute)

    calls[0].resolve()
    await bootstrapPromise
    expect(callbacks.onMuteList).toHaveBeenCalledTimes(1)
  })

  it('flushes deferred encrypted mute list immediately when all fetches complete early', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const bootstrapPromise = bootstrapAccount({
      pubkey: PUBKEY,
      defaultRelays: ['wss://relay.ditto.pub/'],
      filterOutOnionRelays: true,
      storedEvents: {},
      storedNotificationsSeenAt: 0,
      signal: controller.signal,
      fetchEvents,
      deferredEncryptedApplyDelayMs: 1000,
      ...callbacks
    })

    const encryptedMute = makeEvent({
      kind: kinds.Mutelist,
      created_at: 100,
      content: 'ciphertext'
    })
    calls[0].emit(encryptedMute)
    expect(callbacks.onMuteList).not.toHaveBeenCalled()

    calls[0].resolve()
    await bootstrapPromise

    expect(callbacks.onMuteList).toHaveBeenCalledTimes(1)
    expect(callbacks.onMuteList).toHaveBeenCalledWith(encryptedMute)
  })

  it('emits fallback relay list, profile, and notificationsSeenAt when no events exist', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const bootstrapPromise = bootstrapAccount({
      pubkey: PUBKEY,
      defaultRelays: ['wss://relay.ditto.pub/'],
      filterOutOnionRelays: true,
      storedEvents: {},
      storedNotificationsSeenAt: 0,
      signal: controller.signal,
      fetchEvents,
      ...callbacks
    })

    // Unrelated pubkey and unrelated application d-tag should be ignored.
    calls[0].emit(makeEvent({ kind: kinds.Metadata, pubkey: OTHER_PUBKEY, created_at: 999 }))
    calls[0].emit(
      makeEvent({
        kind: kinds.Application,
        created_at: 999,
        tags: [['d', 'other_key']]
      })
    )

    calls[0].resolve()
    await bootstrapPromise

    expect(callbacks.onProfile).not.toHaveBeenCalled()
    expect(callbacks.onFallbackProfile).toHaveBeenCalledTimes(1)
    expect(callbacks.onRelayList).toHaveBeenCalledTimes(1)
    expect(callbacks.onRelayList.mock.calls[0][0]).toBeUndefined()
    expect(callbacks.onInitialRelayListReady).toHaveBeenCalledTimes(1)
    expect(callbacks.onNotificationsSeenAt).toHaveBeenCalledWith(0)
  })

  it('cancels pending deferred timers and suppresses callbacks when aborted mid-bootstrap', async () => {
    const { fetchEvents, calls } = createMockFetchEvents()
    const callbacks = createCallbacks()
    const controller = new AbortController()

    const options: TBootstrapAccountOptions = {
      pubkey: PUBKEY,
      defaultRelays: ['wss://nos.lol/'],
      filterOutOnionRelays: true,
      storedEvents: {},
      storedNotificationsSeenAt: 0,
      signal: controller.signal,
      fetchEvents,
      deferredEncryptedApplyDelayMs: 1000,
      ...callbacks
    }
    const bootstrapPromise = bootstrapAccount(options)

    calls[0].emit(
      makeEvent({
        kind: kinds.Mutelist,
        created_at: 100,
        content: 'ciphertext'
      })
    )

    controller.abort()
    vi.advanceTimersByTime(2000)

    // Late events after abort must be ignored.
    calls[0].emit(makeEvent({ kind: kinds.Metadata, created_at: 200 }))
    calls[0].resolve()
    await bootstrapPromise

    expect(callbacks.onMuteList).not.toHaveBeenCalled()
    expect(callbacks.onProfile).not.toHaveBeenCalled()
    expect(callbacks.onFallbackProfile).not.toHaveBeenCalled()
    expect(callbacks.onNotificationsSeenAt).not.toHaveBeenCalled()
  })
})
