// @vitest-environment jsdom

import { ExtendedKind } from '@/constants'
import { matchFilter, nip19, type Event as NEvent, type Filter } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSubscribeRelays, mockGetManyReplaceableEvents, mockPutManyReplaceableEvents } =
  vi.hoisted(() => ({
    mockSubscribeRelays: vi.fn(),
    mockGetManyReplaceableEvents: vi.fn().mockResolvedValue([]),
    mockPutManyReplaceableEvents: vi.fn().mockResolvedValue(undefined)
  }))

vi.mock('@/lib/relay-subscription', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/relay-subscription')>()
  return {
    ...actual,
    subscribeRelays: mockSubscribeRelays
  }
})

vi.mock('./indexed-db.service', () => ({
  default: {
    iterateProfileEvents: vi.fn().mockResolvedValue(undefined),
    getEventById: vi.fn().mockResolvedValue(undefined),
    putEvent: vi.fn().mockResolvedValue(undefined),
    putEvents: vi.fn().mockResolvedValue(undefined),
    getReplaceableEvent: vi.fn().mockResolvedValue(null),
    putReplaceableEvent: vi.fn().mockResolvedValue(undefined),
    putManyReplaceableEvents: mockPutManyReplaceableEvents,
    getManyReplaceableEvents: mockGetManyReplaceableEvents
  }
}))

vi.mock('./relay-observation.service', () => ({
  default: { record: vi.fn() }
}))

vi.mock('./local-storage.service', () => ({
  default: {
    getAllowInsecureConnection: vi.fn(() => false),
    getFilterOutOnionRelays: vi.fn(() => false),
    getDefaultRelayUrls: vi.fn(() => ['wss://big-1.example', 'wss://big-2.example']),
    getMediaUploadServiceConfig: vi.fn(() => ({ type: 'nip96', service: '' }))
  }
}))

import { RELAY_QUERY_EOSE_GRACE_TIMEOUT } from '@/lib/relay-subscription'
import client from './client.service'

function makeEvent(id: string, created_at: number, pubkey = 'a'.repeat(64)): NEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: 1,
    tags: [],
    content: `note-${id}`,
    sig: '0'.repeat(128)
  }
}

type MockSubCall = {
  urls: string[]
  handlers: {
    onevent?: (evt: NEvent) => void
    oneose?: (eosed: boolean) => void
    onclose?: (url: string, reason: string) => void
  }
  close: ReturnType<typeof vi.fn>
}

describe('ClientService timeline streaming and event batching', () => {
  let subs: MockSubCall[]

  beforeEach(() => {
    vi.useFakeTimers()
    subs = []
    mockSubscribeRelays.mockReset()
    mockSubscribeRelays.mockImplementation((_pool, urls, _filters, handlers) => {
      const close = vi.fn()
      subs.push({ urls, handlers, close })
      return { close }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('streams multi-relay Following timeline events immediately and settles via aggregate grace timeout', async () => {
    const onEvents = vi.fn()
    const sub = await client.subscribeTimeline(
      [
        { urls: ['wss://fast.example'], filter: { kinds: [1], limit: 20 } },
        { urls: ['wss://slow-1.example'], filter: { kinds: [1], limit: 20 } },
        { urls: ['wss://slow-2.example'], filter: { kinds: [1], limit: 20 } },
        { urls: ['wss://dead.example'], filter: { kinds: [1], limit: 20 } }
      ],
      { onEvents, onNew: vi.fn() }
    )

    expect(subs).toHaveLength(4)

    // First relay delivers an event and EOSEs — should render immediately without waiting for 50% of relays.
    const fastEvent = makeEvent('e1', 1_000)
    subs[0].handlers.onevent?.(fastEvent)
    subs[0].handlers.oneose?.(true)

    expect(onEvents).toHaveBeenCalledTimes(1)
    expect(onEvents).toHaveBeenLastCalledWith([fastEvent], false)

    // Second relay delivers another event; coalesced update fires after 100ms.
    const secondEvent = makeEvent('e2', 1_100)
    subs[1].handlers.onevent?.(secondEvent)
    subs[1].handlers.oneose?.(true)
    expect(onEvents).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(100)
    expect(onEvents).toHaveBeenCalledTimes(2)
    expect(onEvents).toHaveBeenLastCalledWith([secondEvent, fastEvent], false)

    // Remaining relays stay hung; aggregate 1.5s grace timeout marks timeline eosed without waiting 10s.
    await vi.advanceTimersByTimeAsync(1_400)
    expect(onEvents).toHaveBeenCalledTimes(3)
    expect(onEvents).toHaveBeenLastCalledWith([secondEvent, fastEvent], true)

    sub.closer()
  })

  it('streams individual bookmark/event fetches as they arrive and aborts the batch once complete', async () => {
    const idA = 'a'.repeat(64)
    const idB = 'b'.repeat(64)
    const idMissing = 'c'.repeat(64)

    const pA = client.fetchEvent(idA)
    const pB = client.fetchEvent(idB)
    const pMissing = client.fetchEvent(idMissing)

    // Batch coalescer flushes after 50ms into a single big-relay query.
    await vi.advanceTimersByTimeAsync(50)
    expect(subs).toHaveLength(1)

    const resolvedFlags = { a: false, b: false, missing: false }
    void pA.then(() => {
      resolvedFlags.a = true
    })
    void pB.then(() => {
      resolvedFlags.b = true
    })
    void pMissing.then(() => {
      resolvedFlags.missing = true
    })

    // Delivering idA resolves pA immediately even before EOSE or idMissing settling.
    const evtA = makeEvent(idA, 2_000)
    subs[0].handlers.onevent?.(evtA)
    for (let i = 0; i < 10; i++) await Promise.resolve()

    expect(resolvedFlags.a).toBe(true)
    expect(resolvedFlags.b).toBe(false)
    expect(resolvedFlags.missing).toBe(false)
    expect(subs[0].close).not.toHaveBeenCalled()

    const evtB = makeEvent(idB, 2_001)
    subs[0].handlers.onevent?.(evtB)
    subs[0].handlers.oneose?.(true)

    await expect(pA).resolves.toEqual(evtA)
    await expect(pB).resolves.toEqual(evtB)
    await expect(pMissing).resolves.toBeUndefined()

    // When all requested IDs in a batch arrive before EOSE, the query aborts immediately.
    const idD = 'd'.repeat(64)
    const pD = client.fetchEvent(idD)
    await vi.advanceTimersByTimeAsync(50)
    expect(subs).toHaveLength(2)

    const evtD = makeEvent(idD, 2_002)
    subs[1].handlers.onevent?.(evtD)
    expect(subs[1].close).toHaveBeenCalledTimes(1)
    await expect(pD).resolves.toEqual(evtD)
  })

  it('aborts hung outbox sub-timelines in loadMoreTimeline after grace timeout', async () => {
    const sub = await client.subscribeTimeline(
      [
        { urls: ['wss://fast-more.example'], filter: { kinds: [1], limit: 10 } },
        { urls: ['wss://hung-more.example'], filter: { kinds: [1], limit: 10 } }
      ],
      { onEvents: vi.fn(), onNew: vi.fn() }
    )
    subs[0].handlers.oneose?.(true)
    subs[1].handlers.oneose?.(true)
    subs.length = 0

    const loadMorePromise = client.loadMoreTimeline(sub.timelineKey, 5_000, 10)
    await Promise.resolve()
    expect(subs).toHaveLength(2)

    const olderEvent = makeEvent('older-1', 4_500)
    subs[0].handlers.onevent?.(olderEvent)
    subs[0].handlers.oneose?.(true)

    // Second relay never responds; grace timeout aborts it and resolves loadMoreTimeline.
    await vi.advanceTimersByTimeAsync(RELAY_QUERY_EOSE_GRACE_TIMEOUT)

    await expect(loadMorePromise).resolves.toEqual([olderEvent])
    expect(subs[1].close).toHaveBeenCalledTimes(1)

    sub.closer()
  })

  it('streams a sorted pre-EOSE preview batch after 150ms before slow relays finish EOSE', async () => {
    const onEvents = vi.fn()
    const sub = await client.subscribeTimeline(
      [{ urls: ['wss://slow-eose.example'], filter: { kinds: [1], limit: 20 } }],
      { onEvents, onNew: vi.fn() }
    )

    expect(subs).toHaveLength(1)

    const older = makeEvent('pre-1', 1_000)
    const newer = makeEvent('pre-2', 1_200)
    subs[0].handlers.onevent?.(older)
    subs[0].handlers.onevent?.(newer)

    // Not emitted synchronously before the 150ms coalesce window
    expect(onEvents).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(150)
    expect(onEvents).toHaveBeenCalledTimes(1)
    expect(onEvents).toHaveBeenLastCalledWith([newer, older], false)

    // Final EOSE emits once more with eosed=true
    const newest = makeEvent('pre-3', 1_500)
    subs[0].handlers.onevent?.(newest)
    subs[0].handlers.oneose?.(true)
    expect(onEvents).toHaveBeenCalledTimes(2)
    expect(onEvents).toHaveBeenLastCalledWith([newest, newer, older], true)

    // Advancing past 150ms does not fire any stale preview timer
    await vi.advanceTimersByTimeAsync(200)
    expect(onEvents).toHaveBeenCalledTimes(2)

    sub.closer()
  })

  it('returns immediate bootstrap sub-request on cold relay-list cache without network queries', async () => {
    const pubkeys = ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)]
    mockGetManyReplaceableEvents.mockResolvedValueOnce([undefined, undefined, undefined])

    const result = await client.generateCachedSubRequestsForPubkeys(pubkeys, pubkeys[0], [
      'wss://my-read.example'
    ])

    expect(result.isBootstrap).toBe(true)
    expect(result.subRequests).toEqual([
      {
        urls: ['wss://my-read.example/', 'wss://big-1.example/', 'wss://big-2.example/'],
        filter: { authors: pubkeys }
      }
    ])
    expect(subs).toHaveLength(0)
  })

  it('uses cached outbox relay lists immediately when warm and caps fan-out to 25 relays', async () => {
    const pubkeys = Array.from({ length: 40 }, (_, i) => i.toString(16).padStart(64, '0'))
    const relayListEvents = pubkeys.map((pubkey, i): NEvent => ({
      id: `rl-${i}`,
      pubkey,
      created_at: 1_000,
      kind: 10002,
      tags: [['r', `wss://outbox-${i}.example/`, 'write']],
      content: '',
      sig: '0'.repeat(128)
    }))
    mockGetManyReplaceableEvents.mockResolvedValueOnce(relayListEvents)

    const result = await client.generateCachedSubRequestsForPubkeys(pubkeys, pubkeys[0])

    expect(result.isBootstrap).toBe(false)
    expect(result.subRequests.length).toBe(25)
    expect(subs).toHaveLength(0)
  })
})

describe('ClientService pagination boundaries and missing-event retries', () => {
  afterEach(() => vi.restoreAllMocks())

  it('completes a partially cached second before advancing a merged notification timeline', async () => {
    const pubkey = 'a'.repeat(64)
    const relays = ['wss://example.com/']
    const authorTags = ['p', 'P']
    const events = [42, 41, 40].flatMap((created_at) =>
      Array.from({ length: created_at === 40 ? 2 : 120 }, (_, index): NEvent => ({
        id: (created_at * 1000 + index).toString(16).padStart(64, '0'),
        pubkey: 'b'.repeat(64),
        created_at,
        kind: ExtendedKind.COMMENT,
        tags: [[authorTags[index % 2], pubkey]],
        content: '',
        sig: ''
      }))
    )

    const subscriptions = vi
      .spyOn(client, 'subscribe')
      .mockImplementation((_urls, filters, handlers) => {
        for (const filter of Array.isArray(filters) ? filters : [filters]) {
          for (const event of events
            .filter((event) => matchFilter(filter, event))
            .slice(0, filter.limit)) {
            handlers.onevent?.(event)
          }
        }
        queueMicrotask(() => handlers.oneose?.(true))
        return { close: vi.fn() }
      })

    const onEvents = vi.fn()
    const { closer, timelineKey } = await client.subscribeTimeline(
      [
        { urls: relays, filter: { '#p': [pubkey], kinds: [ExtendedKind.COMMENT], limit: 100 } },
        { urls: relays, filter: { '#P': [pubkey], kinds: [ExtendedKind.COMMENT], limit: 100 } }
      ],
      { onEvents, onNew: vi.fn() }
    )

    try {
      expect(onEvents).toHaveBeenLastCalledWith(events.slice(0, 120), true)

      const secondPage = await client.loadMoreTimeline(timelineKey, 41, 100)
      expect(secondPage).toEqual(events.slice(120, 240))
      const pageFilters = subscriptions.mock.calls.slice(2).map(([, filter]) => filter as Filter)
      expect(pageFilters).toHaveLength(2)
      expect(pageFilters).toEqual(
        expect.arrayContaining([expect.objectContaining({ until: 41, limit: 100 })])
      )
      expect(pageFilters.every(({ until, limit }) => until === 41 && limit === 100)).toBe(true)

      await expect(client.loadMoreTimeline(timelineKey, 40, 100)).resolves.toEqual(events.slice(240))

      // Repeating the same request still returns those events once.
      await expect(client.loadMoreTimeline(timelineKey, 41, 100)).resolves.toEqual(secondPage)
    } finally {
      closer()
    }
  })

  it.each([true, false])(
    'uses the subscription ordering to handle the page boundary (sort: %s)',
    async (needSort) => {
      const [oldest, boundaryFirst, newest, boundarySecond] = [29, 30, 31, 30].map(
        (created_at, index): NEvent => ({
          id: String(index + 1).repeat(64),
          pubkey: 'c'.repeat(64),
          created_at,
          kind: 1,
          tags: [],
          content: '',
          sig: ''
        })
      )
      const relayOrder = [oldest, boundaryFirst, newest, boundarySecond]
      vi.spyOn(client, 'subscribe').mockImplementation((_urls, _filter, handlers) => {
        relayOrder.forEach((event) => handlers.onevent?.(event))
        queueMicrotask(() => handlers.oneose?.(true))
        return { close: vi.fn() }
      })
      const onEvents = vi.fn()
      const { closer } = await client.subscribeTimeline(
        [{ urls: ['wss://feed.example/'], filter: { kinds: [1], limit: 2 } }],
        { onEvents, onNew: vi.fn() },
        { needSort }
      )
      try {
        expect(onEvents).toHaveBeenLastCalledWith(
          needSort ? [newest, boundaryFirst, boundarySecond] : relayOrder,
          true
        )
      } finally {
        closer()
      }
    }
  )

  it('retries a missing notification target and keeps the event once found', async () => {
    const target: NEvent = {
      id: 'e'.repeat(64),
      pubkey: 'b'.repeat(64),
      kind: 1,
      created_at: 10,
      tags: [],
      content: 'Target',
      sig: ''
    }
    const owner = client as unknown as { _fetchEvent: (id: string) => Promise<NEvent | undefined> }
    const fetch = vi
      .spyOn(owner, '_fetchEvent')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue(target)
    const id = nip19.neventEncode({ id: target.id })

    await expect(client.fetchEvent(id)).resolves.toBeUndefined()
    await expect(client.fetchEvent(id)).resolves.toEqual(target)
    await expect(client.fetchEvent(id)).resolves.toEqual(target)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})
