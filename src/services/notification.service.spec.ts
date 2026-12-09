import { kinds, NostrEvent } from 'nostr-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getEventsFromIndexed: vi.fn(),
  fetchRelayList: vi.fn(),
  subscribeTimeline: vi.fn(),
  addRepliesToThread: vi.fn(),
  updateStuffStatsByEvents: vi.fn()
}))

vi.mock('./client.service', () => ({
  default: {
    getEventsFromIndexed: mocks.getEventsFromIndexed,
    fetchRelayList: mocks.fetchRelayList,
    subscribeTimeline: mocks.subscribeTimeline
  }
}))

vi.mock('./thread.service', () => ({
  default: {
    addRepliesToThread: mocks.addRepliesToThread
  }
}))

vi.mock('./stuff-stats.service', () => ({
  default: {
    updateStuffStatsByEvents: mocks.updateStuffStatsByEvents
  }
}))

vi.mock('./local-storage.service', () => ({
  default: {
    getDefaultRelayUrls: () => ['wss://default.example/']
  }
}))

vi.mock('./media-upload.service', () => ({
  default: {}
}))

vi.mock('./indexed-db.service', () => ({
  default: {}
}))

import notificationService from './notification.service'

const MY_PUBKEY = 'a'.repeat(64)
const OTHER_PUBKEY = 'b'.repeat(64)

function makeNotification(id: string, created_at: number, pubkey = OTHER_PUBKEY): NostrEvent {
  return {
    id,
    pubkey,
    created_at,
    kind: kinds.Reaction,
    tags: [['p', MY_PUBKEY]],
    content: '+',
    sig: '0'.repeat(128)
  }
}

describe('NotificationService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    notificationService.stop()
  })

  afterEach(() => {
    notificationService.stop()
  })

  it('emits notifications progressively on intermediate EOSE before all relays finish', async () => {
    const storedOld = makeNotification('stored-1', 100)
    const fastRelayEvent = makeNotification('live-2', 200)
    const selfEvent = makeNotification('self-3', 250, MY_PUBKEY)
    const slowRelayEvent = makeNotification('live-1', 150)

    mocks.getEventsFromIndexed.mockResolvedValue([storedOld])
    mocks.fetchRelayList.mockResolvedValue({
      read: ['wss://fast.example/', 'wss://slow.example/'],
      write: []
    })

    let capturedOnEvents: ((events: NostrEvent[], eosed: boolean) => void) | undefined
    mocks.subscribeTimeline.mockImplementation(async (_requests, handlers) => {
      capturedOnEvents = handlers.onEvents
      return { closer: vi.fn(), timelineKey: 'timeline-1' }
    })

    const onDataChanged = vi.fn()
    const onLoadingChanged = vi.fn()
    const unsubData = notificationService.onDataChanged(onDataChanged)
    const unsubLoading = notificationService.onLoadingChanged(onLoadingChanged)

    await notificationService.start(MY_PUBKEY)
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
