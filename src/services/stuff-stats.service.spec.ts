import { Event, Filter, kinds, matchFilters } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import stuffStats from './stuff-stats.service'

const mocks = vi.hoisted(() => ({
  fetchEvents: vi.fn(),
  fetchProfile: vi.fn(async () => ({} as Record<string, unknown>)),
  getSeenEventRelayUrls: vi.fn((): string[] => [])
}))
const authorRelay = 'wss://author.example/'
const seenRelay = 'wss://seen.example/'
vi.mock('@/services/client.service', () => ({
  default: {
    fetchEvents: mocks.fetchEvents,
    fetchProfile: mocks.fetchProfile,
    fetchRelayList: async () => ({ read: ['wss://author.example'] }),
    getSeenEventRelayUrls: mocks.getSeenEventRelayUrls,
    getEventHints: () => []
  }
}))
vi.mock('@/services/local-storage.service', () => ({
  default: { getDefaultRelayUrls: () => ['wss://author.example/'] }
}))
vi.mock('@/services/lightning.service', () => ({
  default: { validateZapReceipt: async () => true }
}))
vi.mock('@/lib/draft-event', () => ({}))

function makeEvent(id: string, props: Partial<Event> = {}): Event {
  return {
    id: id.repeat(64),
    pubkey: 'f'.repeat(64),
    kind: kinds.ShortTextNote,
    created_at: 1,
    tags: [],
    content: '',
    sig: '0'.repeat(128),
    ...props
  }
}

describe('fetchStuffStats relay history', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(100_000)
  })

  afterEach(() => vi.useRealTimers())

  it('backfills older interactions on a new relay and retries its history after a timeout', async () => {
    const note = makeEvent('a')
    const reaction = makeEvent('b', {
      kind: kinds.Reaction,
      tags: [['e', note.id]],
      created_at: 50,
      content: '+'
    })
    let seenRelayResponds = false
    mocks.fetchEvents.mockImplementation(
      async (
        urls: string[],
        filters: Filter[],
        {
          onevent,
          onReadComplete
        }: { onevent: (event: Event) => void; onReadComplete?: (url: string) => void }
      ) => {
        for (const url of urls) {
          if (url === seenRelay) {
            if (!seenRelayResponds) continue
            if (matchFilters(filters, reaction)) onevent(reaction)
          }
          onReadComplete?.(url)
        }
      }
    )

    await stuffStats.fetchStuffStats(note)
    mocks.getSeenEventRelayUrls.mockReturnValue(['wss://seen.example', 'wss://author.example/'])
    vi.setSystemTime(110_000)
    await stuffStats.fetchStuffStats(note)
    expect(stuffStats.getStuffStats(note.id)?.likes).toBeUndefined()
    const callFor = (relay: string) =>
      mocks.fetchEvents.mock.calls.find(([urls]) => urls.includes(relay))
    expect(callFor(seenRelay)?.[1].every((filter: Filter) => filter.since === undefined)).toBe(true)

    seenRelayResponds = true
    mocks.fetchEvents.mockClear()
    vi.setSystemTime(120_000)
    await stuffStats.fetchStuffStats(note)
    expect(callFor(authorRelay)?.[1].every((filter: Filter) => filter.since === 110)).toBe(true)
    expect(callFor(seenRelay)?.[1].every((filter: Filter) => filter.since === undefined)).toBe(true)
    expect(stuffStats.getStuffStats(note.id)?.likes).toEqual([
      expect.objectContaining({ id: reaction.id })
    ])

    mocks.fetchEvents.mockClear()
    vi.setSystemTime(130_000)
    await stuffStats.fetchStuffStats(note)
    expect(mocks.fetchEvents).toHaveBeenCalledTimes(1)
    expect(callFor(seenRelay)?.[1].every((filter: Filter) => filter.since === 120)).toBe(true)
  })

  it('keeps a new relay’s cursor when an earlier fetch finishes later', async () => {
    const note = makeEvent('d')
    let finishOlderRead!: () => void
    const olderRead = new Promise<void>((resolve) => {
      finishOlderRead = resolve
    })
    mocks.fetchEvents
      .mockImplementationOnce(async (_urls, _filters, { onReadComplete }) => {
        await olderRead
        onReadComplete(authorRelay)
      })
      .mockImplementation(async (urls, _filters, { onReadComplete }) => {
        urls.forEach(onReadComplete)
      })

    const firstFetch = stuffStats.fetchStuffStats(note)
    await vi.waitFor(() => expect(mocks.fetchEvents).toHaveBeenCalledTimes(1))
    mocks.getSeenEventRelayUrls.mockReturnValue([seenRelay])
    vi.setSystemTime(110_000)
    await stuffStats.fetchStuffStats(note)

    finishOlderRead()
    await firstFetch
    mocks.fetchEvents.mockClear()
    vi.setSystemTime(120_000)
    await stuffStats.fetchStuffStats(note)

    expect(mocks.fetchEvents).toHaveBeenCalledTimes(1)
    const [urls, filters] = mocks.fetchEvents.mock.lastCall!
    expect(urls).toEqual([authorRelay, seenRelay])
    expect(filters.every((filter: Filter) => filter.since === 110)).toBe(true)
  })

  it('fetches a different account’s historical interactions with its new filters', async () => {
    const note = makeEvent('c')
    const pubkey = 'b'.repeat(64)
    mocks.fetchEvents.mockImplementation(async (_urls, _filters, { onReadComplete }) => {
      onReadComplete?.(authorRelay)
    })
    await stuffStats.fetchStuffStats(note)
    mocks.fetchEvents.mockClear()
    vi.setSystemTime(110_000)
    await stuffStats.fetchStuffStats(note, pubkey)

    const [, filters] = mocks.fetchEvents.mock.lastCall!
    expect(filters).toContainEqual(expect.objectContaining({ authors: [pubkey] }))
    expect(filters.every((filter: Filter) => filter.since === undefined)).toBe(true)
  })
})

describe('replaceable events keep their zap history across republishes', () => {
  const articleKind = 30023
  const invoice =
    'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp'

  function makeArticle(id: string, d: string) {
    return makeEvent(id, { kind: articleKind, tags: [['d', d], ['title', 'An article']] })
  }

  function makeZapReceipt(id: string, tags: string[][]) {
    return makeEvent(id, {
      kind: kinds.Zap,
      tags: [['p', 'f'.repeat(64)], ['P', 'e'.repeat(64)], ['bolt11', invoice], ...tags]
    })
  }

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.fetchProfile.mockResolvedValue({ lightningAddress: 'author@example.com' })
  })

  it('files a zap sent to a previous version under the article coordinate', async () => {
    const current = makeArticle('b', 'zap-history')
    const previous = makeArticle('a', 'zap-history')
    const coordinate = `${articleKind}:${current.pubkey}:zap-history`
    const receipt = makeZapReceipt('9', [
      ['e', previous.id],
      ['a', coordinate]
    ])
    let interactionFilters: Filter[] = []
    mocks.fetchEvents.mockImplementation(
      async (
        urls: string[],
        filters: Filter | Filter[],
        options?: { onevent?: (event: Event) => void; onReadComplete?: (url: string) => void }
      ) => {
        if (!Array.isArray(filters)) return [previous]
        interactionFilters = filters
        if (options?.onevent && matchFilters(filters, receipt)) options.onevent(receipt)
        urls.forEach((url) => options?.onReadComplete?.(url))
        return []
      }
    )

    await stuffStats.fetchStuffStats(current)
    await vi.waitFor(() => expect(stuffStats.getStuffStats(coordinate)?.zaps).toHaveLength(1))
    expect(stuffStats.getStuffStats(coordinate)?.zaps?.[0]).toEqual(
      expect.objectContaining({ amount: 250_000, pubkey: 'e'.repeat(64) })
    )
    expect(stuffStats.getStuffStats(previous.id)?.zaps).toBeUndefined()

    const eTagFilters = interactionFilters.filter((filter) => filter['#e'])
    expect(eTagFilters.length).toBeGreaterThan(0)
    for (const filter of eTagFilters) {
      expect(filter['#e']).toEqual(expect.arrayContaining([current.id, previous.id]))
    }
    const versionsCall = mocks.fetchEvents.mock.calls.find(([, filters]) => !Array.isArray(filters))
    expect(versionsCall?.[1]).toEqual({
      kinds: [articleKind],
      authors: [current.pubkey],
      '#d': ['zap-history']
    })
  })

  it('files a zap that only names the previous version by id under the coordinate too', async () => {
    const current = makeArticle('d', 'zap-history-no-coordinate')
    const previous = makeArticle('c', 'zap-history-no-coordinate')
    const coordinate = `${articleKind}:${current.pubkey}:zap-history-no-coordinate`
    const receipt = makeZapReceipt('8', [['e', previous.id]])
    mocks.fetchEvents.mockImplementation(
      async (
        urls: string[],
        filters: Filter | Filter[],
        options?: { onevent?: (event: Event) => void; onReadComplete?: (url: string) => void }
      ) => {
        if (!Array.isArray(filters)) return [previous]
        if (options?.onevent && matchFilters(filters, receipt)) options.onevent(receipt)
        urls.forEach((url) => options?.onReadComplete?.(url))
        return []
      }
    )

    await stuffStats.fetchStuffStats(current)
    await vi.waitFor(() => expect(stuffStats.getStuffStats(coordinate)?.zaps).toHaveLength(1))
    expect(stuffStats.getStuffStats(previous.id)?.zaps).toBeUndefined()
  })

  it('looks the versions up again only after a republish', async () => {
    const first = makeArticle('e', 'zap-versions')
    const republished = makeArticle('f', 'zap-versions')
    mocks.fetchEvents.mockImplementation(
      async (
        urls: string[],
        filters: Filter | Filter[],
        options?: { onReadComplete?: (url: string) => void }
      ) => {
        if (!Array.isArray(filters)) return [first]
        urls.forEach((url) => options?.onReadComplete?.(url))
        return []
      }
    )

    const versionCalls = () => mocks.fetchEvents.mock.calls.filter(([, f]) => !Array.isArray(f))
    await stuffStats.fetchStuffStats(first)
    await stuffStats.fetchStuffStats(first)
    expect(versionCalls()).toHaveLength(1)

    await stuffStats.fetchStuffStats(republished)
    expect(versionCalls()).toHaveLength(2)
    const interactionCalls = mocks.fetchEvents.mock.calls.filter(([, f]) => Array.isArray(f))
    const filters = interactionCalls.at(-1)![1] as Filter[]
    expect(filters.find((filter) => filter['#e'])?.['#e']).toEqual(
      expect.arrayContaining([republished.id, first.id])
    )
  })
})
