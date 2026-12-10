import { ExtendedKind } from '@/constants'
import { getNotificationFilterType } from '@/lib/notification'
import { kinds, matchFilters, type Event, type Filter, type NostrEvent } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import client from './client.service'
import notificationService from './notification.service'

vi.mock('@/lib/relay', () => ({ getDefaultRelayUrls: () => ['wss://default.example/'] }))

vi.mock('./client.service', () => ({
  default: {
    fetchRelayList: vi.fn(),
    getEventsFromIndexed: vi.fn(),
    subscribeTimeline: vi.fn(),
    loadMoreTimeline: vi.fn()
  }
}))

vi.mock('./stuff-stats.service', () => ({
  default: { updateStuffStatsByEvents: vi.fn() }
}))

vi.mock('./thread.service', () => ({
  default: { addRepliesToThread: vi.fn() }
}))

const account = 'a'.repeat(64)
const other = 'b'.repeat(64)

function makeNotification(id: string, created_at: number, pubkey = other): NostrEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: kinds.Reaction,
    tags: [['p', account]],
    content: '+',
    sig: '0'.repeat(128)
  }
}

function comment(id: string, createdAt: number, parent: string, author = other): Event {
  return {
    id: id.repeat(64),
    pubkey: author,
    kind: ExtendedKind.COMMENT,
    created_at: createdAt,
    tags: [
      ['E', 'c'.repeat(64), '', account],
      ['K', '1'],
      ['P', account],
      ['e', (parent === account ? 'c' : 'd').repeat(64), '', parent],
      ['k', parent === account ? '1' : '1111'],
      ['p', parent]
    ],
    content: '',
    sig: ''
  }
}

describe('notification timeline', () => {
  const relay = 'wss://example.com/'
  const direct = comment('1', 40, account)
  const indirect = comment('2', 30, other)
  const own = comment('3', 20, other, account)
  const olderIndirect = comment('4', 10, other)
  const unrelatedKind = { ...comment('5', 50, other), kind: 7 }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(client.fetchRelayList).mockResolvedValue({
      read: [relay],
      write: [],
      originalRelays: []
    })
    vi.mocked(client.getEventsFromIndexed).mockResolvedValue([])
    vi.mocked(client.subscribeTimeline).mockResolvedValue({
      closer: vi.fn(),
      timelineKey: 'notifications'
    })
  })

  afterEach(() => notificationService.stop())

  it('reads both author tags from cache without duplicating direct replies', async () => {
    const cached = [unrelatedKind, direct, indirect, own].map((event) => ({ event, relays: [] }))
    vi.mocked(client.getEventsFromIndexed).mockImplementation(async (filter) =>
      cached
        .filter(({ event }) => matchFilters(Array.isArray(filter) ? filter : [filter], event))
        .map(({ event }) => event)
    )

    await notificationService.start(account)

    expect(client.getEventsFromIndexed).toHaveBeenCalledTimes(1)
    expect(notificationService.getEvents()).toEqual([direct, indirect])
  })

  it('subscribes to both author tags and paginates their shared timeline', async () => {
    let filters: Filter[] = []
    vi.mocked(client.subscribeTimeline).mockImplementationOnce(async (requests, callbacks) => {
      filters = requests.map(({ filter }) => filter)
      const firstPage = [unrelatedKind, direct, own].filter((event) => matchFilters(filters, event))
      callbacks.onEvents(firstPage, true)
      if (matchFilters(filters, indirect)) callbacks.onNew(indirect)
      return { closer: vi.fn(), timelineKey: 'notifications' }
    })
    vi.mocked(client.loadMoreTimeline).mockImplementationOnce(async (_key, until) =>
      [olderIndirect].filter((event) => event.created_at <= until && matchFilters(filters, event))
    )

    await notificationService.start(account)

    expect(notificationService.getEvents()).toEqual([direct, indirect])
    expect(getNotificationFilterType(indirect, account)).toBe('replies')
    await expect(notificationService.loadMore()).resolves.toBe(true)
    expect(client.loadMoreTimeline).toHaveBeenCalledWith('notifications', 19, 100)
    expect(notificationService.getEvents()).toEqual([direct, indirect, olderIndirect])
  })

  it('emits notifications progressively on intermediate EOSE before all relays finish', async () => {
    const storedOld = makeNotification('stored-1', 100)
    const fastRelayEvent = makeNotification('live-2', 200)
    const selfEvent = makeNotification('self-3', 250, account)
    const slowRelayEvent = makeNotification('live-1', 150)

    vi.mocked(client.getEventsFromIndexed).mockResolvedValue([storedOld])
    vi.mocked(client.fetchRelayList).mockResolvedValue({
      read: ['wss://fast.example/', 'wss://slow.example/'],
      write: [],
      originalRelays: []
    })

    let capturedOnEvents: ((events: NostrEvent[], eosed: boolean) => void) | undefined
    vi.mocked(client.subscribeTimeline).mockImplementation(async (_requests, handlers) => {
      capturedOnEvents = handlers.onEvents
      return { closer: vi.fn(), timelineKey: 'timeline-1' }
    })

    const onDataChanged = vi.fn()
    const onLoadingChanged = vi.fn()
    const unsubData = notificationService.onDataChanged(onDataChanged)
    const unsubLoading = notificationService.onLoadingChanged(onLoadingChanged)

    await notificationService.start(account)
    expect(notificationService.getInitialLoading()).toBe(true)
    expect(notificationService.getEvents().map((e) => e.id)).toEqual(['stored-1'])
    onDataChanged.mockClear()

    // Fast relay EOSEs first (eosed = false) while slow relay is still pending.
    capturedOnEvents!([selfEvent, fastRelayEvent], false)

    expect(notificationService.getEvents().map((e) => e.id)).toEqual(['live-2'])
    expect(notificationService.getInitialLoading()).toBe(true)
    expect(notificationService.getUntil()).toBe(199)
    expect(onDataChanged).toHaveBeenCalledTimes(1)

    // Slow relay finishes later (eosed = true).
    capturedOnEvents!([fastRelayEvent, slowRelayEvent], true)

    expect(notificationService.getEvents().map((e) => e.id)).toEqual(['live-2', 'live-1'])
    expect(notificationService.getInitialLoading()).toBe(false)
    expect(notificationService.getUntil()).toBe(149)
    expect(onDataChanged).toHaveBeenCalledTimes(2)
    expect(onLoadingChanged).toHaveBeenLastCalledWith(false)

    unsubData()
    unsubLoading()
  })
})
