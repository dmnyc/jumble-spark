import { Event, Filter, kinds } from 'nostr-tools'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchRelayList: vi.fn(),
  fetchProfile: vi.fn(),
  getSeenEventRelayUrls: vi.fn(),
  getEventHints: vi.fn(() => []),
  fetchEvents: vi.fn(),
  getDefaultRelayUrls: vi.fn(() => [
    'wss://default-1.example/',
    'wss://default-2.example/',
    'wss://default-3.example/',
    'wss://default-4.example/'
  ])
}))

vi.mock('@/services/client.service', () => ({
  default: {
    fetchRelayList: mocks.fetchRelayList,
    fetchProfile: mocks.fetchProfile,
    getSeenEventRelayUrls: mocks.getSeenEventRelayUrls,
    getEventHints: mocks.getEventHints,
    fetchEvents: mocks.fetchEvents
  }
}))

vi.mock('@/services/lightning.service', () => ({
  default: {
    validateZapReceipt: vi.fn(async () => true)
  }
}))

vi.mock('@/services/media-upload.service', () => ({
  default: {}
}))

vi.mock('@/services/local-storage.service', () => ({
  default: {
    getDefaultRelayUrls: () => mocks.getDefaultRelayUrls()
  }
}))

function makeNoteEvent(id: string, pubkey: string, tags: string[][] = []): Event {
  return {
    id,
    pubkey,
    created_at: 1_700_000_000,
    kind: kinds.ShortTextNote,
    content: 'hello',
    tags,
    sig: '0'.repeat(128)
  }
}

function makeReactionEvent(
  id: string,
  targetId: string,
  pubkey: string,
  content: string,
  created_at = 1_700_000_010
): Event {
  return {
    id,
    pubkey,
    created_at,
    kind: kinds.Reaction,
    content,
    tags: [['e', targetId]],
    sig: '0'.repeat(128)
  }
}

describe('StuffStatsService.fetchStuffStats', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mocks.fetchProfile.mockResolvedValue(undefined)
    mocks.getEventHints.mockReturnValue([])
    mocks.getDefaultRelayUrls.mockReturnValue([
      'wss://default-1.example/',
      'wss://default-2.example/',
      'wss://default-3.example/',
      'wss://default-4.example/'
    ])
  })

  it('includes seen-on relays alongside author read and default relays within the 8-relay cap', async () => {
    const authorPubkey = 'a'.repeat(64)
    const note = makeNoteEvent('1'.repeat(64), authorPubkey)
    const authorReadRelays = [
      'wss://read-1.example/',
      'wss://read-2.example/',
      'wss://read-3.example/',
      'wss://read-4.example/'
    ]

    mocks.fetchRelayList.mockResolvedValue({
      read: authorReadRelays,
      write: authorReadRelays,
      originalRelays: []
    })
    mocks.getSeenEventRelayUrls.mockReturnValue(['wss://seen-only.example'])

    const reactionsByRelay: Record<string, Event[]> = {
      'wss://read-1.example/': [makeReactionEvent('a1'.repeat(32), note.id, 'b'.repeat(64), '+')],
      'wss://seen-only.example/': [
        makeReactionEvent('a2'.repeat(32), note.id, 'c'.repeat(64), '🤙')
      ],
      'wss://default-1.example/': [
        makeReactionEvent('a3'.repeat(32), note.id, 'd'.repeat(64), '+')
      ]
    }

    mocks.fetchEvents.mockImplementation(
      async (
        urls: string[],
        _filters: Filter[],
        { onevent }: { onevent?: (evt: Event) => void } = {}
      ) => {
        const emitted: Event[] = []
        for (const url of urls) {
          for (const evt of reactionsByRelay[url] ?? []) {
            onevent?.(evt)
            emitted.push(evt)
          }
        }
        return emitted
      }
    )

    const stuffStatsService = (await import('./stuff-stats.service')).default
    const stats = await stuffStatsService.fetchStuffStats(note)

    expect(mocks.fetchEvents).toHaveBeenCalledTimes(1)
    const queriedRelays = mocks.fetchEvents.mock.calls[0][0] as string[]
    expect(queriedRelays).toHaveLength(8)
    expect(queriedRelays).toContain('wss://seen-only.example/')
    expect(queriedRelays).toContain('wss://default-1.example/')

    expect(stats.likes).toHaveLength(3)
    expect(stats.likes?.map((like) => like.emoji)).toContain('🤙')
  })

  it('fetches full history without since on newly discovered relays while using since on previously queried relays', async () => {
    const authorPubkey = 'a'.repeat(64)
    const note = makeNoteEvent('2'.repeat(64), authorPubkey)
    mocks.fetchRelayList.mockResolvedValue({
      read: ['wss://read-1.example/'],
      write: ['wss://read-1.example/'],
      originalRelays: []
    })
    mocks.getSeenEventRelayUrls.mockReturnValueOnce(['wss://seen-1.example/'])
    mocks.getSeenEventRelayUrls.mockReturnValueOnce([
      'wss://seen-1.example/',
      'wss://seen-2.example/'
    ])
    mocks.fetchEvents.mockResolvedValue([])

    const stuffStatsService = (await import('./stuff-stats.service')).default
    await stuffStatsService.fetchStuffStats(note)
    expect(mocks.fetchEvents).toHaveBeenCalledTimes(1)
    const initialFilters = mocks.fetchEvents.mock.calls[0][1] as Filter[]
    expect(initialFilters.every((filter) => filter.since === undefined)).toBe(true)

    mocks.fetchEvents.mockClear()
    await stuffStatsService.fetchStuffStats(note)

    expect(mocks.fetchEvents).toHaveBeenCalledTimes(2)
    const [newRelayCall, previousRelayCall] = mocks.fetchEvents.mock.calls
    expect(newRelayCall[0]).toEqual(['wss://seen-2.example/'])
    expect((newRelayCall[1] as Filter[]).every((filter) => filter.since === undefined)).toBe(true)

    expect(previousRelayCall[0]).toContain('wss://read-1.example/')
    expect(previousRelayCall[0]).toContain('wss://seen-1.example/')
    expect(
      (previousRelayCall[1] as Filter[]).every((filter) => typeof filter.since === 'number')
    ).toBe(true)
  })

  it('prioritizes seen-on relays for NIP-70 protected events', async () => {
    const authorPubkey = 'a'.repeat(64)
    const protectedNote = makeNoteEvent('3'.repeat(64), authorPubkey, [['-']])
    mocks.fetchRelayList.mockResolvedValue({
      read: ['wss://author-private.example/'],
      write: ['wss://author-private.example/'],
      originalRelays: []
    })
    mocks.getSeenEventRelayUrls.mockReturnValue(['wss://protected-room.example/'])
    mocks.fetchEvents.mockResolvedValue([])

    const stuffStatsService = (await import('./stuff-stats.service')).default
    await stuffStatsService.fetchStuffStats(protectedNote)

    const queriedRelays = mocks.fetchEvents.mock.calls[0][0] as string[]
    expect(queriedRelays[0]).toBe('wss://protected-room.example/')
    expect(queriedRelays).toContain('wss://author-private.example/')
  })

  it('deduplicates concurrent fetchStuffStats calls for the same item and pubkey', async () => {
    const authorPubkey = 'a'.repeat(64)
    const viewerPubkey = 'b'.repeat(64)
    const note = makeNoteEvent('4'.repeat(64), authorPubkey)
    mocks.fetchRelayList.mockResolvedValue({
      read: ['wss://read-1.example/'],
      write: ['wss://read-1.example/'],
      originalRelays: []
    })
    mocks.getSeenEventRelayUrls.mockReturnValue([])

    let resolveFetch!: (events: Event[]) => void
    mocks.fetchEvents.mockImplementation(
      () =>
        new Promise<Event[]>((resolve) => {
          resolveFetch = resolve
        })
    )

    const stuffStatsService = (await import('./stuff-stats.service')).default
    const first = stuffStatsService.fetchStuffStats(note, viewerPubkey)
    const second = stuffStatsService.fetchStuffStats(note, viewerPubkey)

    expect(second).toBe(first)

    await Promise.resolve()
    await Promise.resolve()
    resolveFetch([])
    await Promise.all([first, second])
    expect(mocks.fetchEvents).toHaveBeenCalledTimes(1)

    // After completion, a subsequent fetch runs again (incremental refresh).
    mocks.fetchEvents.mockResolvedValueOnce([])
    await stuffStatsService.fetchStuffStats(note, viewerPubkey)
    expect(mocks.fetchEvents).toHaveBeenCalledTimes(2)
  })

  it('clears the in-flight entry if fetchStuffStats rejects and isolates different pubkeys', async () => {
    const authorPubkey = 'a'.repeat(64)
    const note = makeNoteEvent('5'.repeat(64), authorPubkey)
    mocks.fetchRelayList.mockResolvedValue({
      read: ['wss://read-1.example/'],
      write: ['wss://read-1.example/'],
      originalRelays: []
    })
    mocks.getSeenEventRelayUrls.mockReturnValue([])

    mocks.fetchEvents.mockRejectedValueOnce(new Error('relay failure'))
    const stuffStatsService = (await import('./stuff-stats.service')).default
    await expect(stuffStatsService.fetchStuffStats(note, 'b'.repeat(64))).rejects.toThrow(
      'relay failure'
    )

    let resolveFirst!: (events: Event[]) => void
    let resolveSecond!: (events: Event[]) => void
    mocks.fetchEvents
      .mockImplementationOnce(
        () =>
          new Promise<Event[]>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<Event[]>((resolve) => {
            resolveSecond = resolve
          })
      )

    const anonFetch = stuffStatsService.fetchStuffStats(note, null)
    const authedFetch = stuffStatsService.fetchStuffStats(note, 'b'.repeat(64))
    expect(authedFetch).not.toBe(anonFetch)

    // Let fetchRelayList/fetchProfile microtasks settle before resolving fetchEvents.
    await Promise.resolve()
    await Promise.resolve()
    resolveFirst([])
    resolveSecond([])
    await Promise.all([anonFetch, authedFetch])
    expect(mocks.fetchEvents).toHaveBeenCalledTimes(3)
  })
})
