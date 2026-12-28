// @vitest-environment jsdom
import type { Event } from 'nostr-tools'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FollowListProvider, useFollowList } from './FollowListProvider'

const ME = 'f'.repeat(64)
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(64))

const mocks = vi.hoisted(() => ({
  stored: undefined as unknown,
  answers: [] as { events: unknown[]; answered: boolean }[],
  publish: vi.fn(),
  update: vi.fn(),
  confirm: vi.fn(),
  toastError: vi.fn()
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/services/dialog.service', () => ({ default: { confirm: mocks.confirm } }))
vi.mock('@/services/client.service', () => ({ default: {} }))
vi.mock('@/services/indexed-db.service', () => ({
  default: { getReplaceableEvent: async () => mocks.stored }
}))
vi.mock('@/services/lazarus/recovery', () => ({
  readLazarusCurrent: async () => mocks.answers,
  compareLazarusVersions: (a: Event, b: Event) => b.created_at - a.created_at
}))
vi.mock('./NostrProvider', () => ({
  useNostr: () => ({
    pubkey: ME,
    followListEvent: null,
    publish: mocks.publish,
    updateFollowListEvent: mocks.update
  })
}))

const list = (created_at: number, follows: string[]) =>
  ({
    id: `${created_at}`,
    pubkey: ME,
    kind: 3,
    created_at,
    content: '',
    tags: follows.map((pubkey) => ['p', pubkey])
  }) as unknown as Event
const publishedFollows = (call = 0) =>
  mocks.publish.mock.calls[call][0].tags.map(([, pubkey]: string[]) => pubkey)

let root: Root
let api: ReturnType<typeof useFollowList>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  mocks.stored = undefined
  mocks.answers = []
  mocks.publish.mockImplementation(async (draft) => ({ ...draft, id: 'new', pubkey: ME }))
  mocks.update.mockImplementation(async (event) => {
    mocks.stored = event
  })
  function Probe() {
    api = useFollowList()
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(() => root.render(createElement(FollowListProvider, null, createElement(Probe))))
})
afterEach(async () => {
  await act(() => root.unmount())
  vi.unstubAllGlobals()
})

describe('editing the follow list', () => {
  it("builds on a relay's newer list instead of this device's old copy", async () => {
    mocks.stored = list(100, [A, B])
    mocks.answers = [
      { events: [list(100, [A, B])], answered: true },
      { events: [list(200, [C])], answered: true }
    ]
    await api.follow(D)
    expect(publishedFollows()).toEqual([C, D])
  })

  it("builds on this device's copy when relays are behind", async () => {
    mocks.stored = list(200, [A, B])
    mocks.answers = [{ events: [list(100, [C])], answered: true }]
    await api.unfollow(A)
    expect(publishedFollows()).toEqual([B])
  })

  it('publishes nothing when no write relay answers', async () => {
    mocks.stored = list(100, [A])
    mocks.answers = [{ events: [], answered: false }]
    await api.follow(B)
    await api.unfollow(A)
    expect(mocks.publish).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledTimes(2)
  })

  it('keeps both of two quick follows', async () => {
    mocks.stored = list(100, [A])
    mocks.answers = [{ events: [list(100, [A])], answered: true }]
    await Promise.all([api.follow(B), api.follow(C)])
    expect(publishedFollows(1)).toEqual([A, B, C])
    const [first, second] = mocks.publish.mock.calls.map(([draft]) => draft.created_at)
    expect(second).toBeGreaterThan(first)
  })

  it('dates the edit after a list from the future', async () => {
    const future = Math.floor(Date.now() / 1000) + 5000
    mocks.answers = [{ events: [list(future, [A])], answered: true }]
    await api.follow(B)
    expect(mocks.publish.mock.calls[0][0].created_at).toBe(future + 1)
  })

  it('only refreshes the local copy when the newest list already matches', async () => {
    const newest = list(200, [A, B])
    mocks.stored = list(100, [A])
    mocks.answers = [{ events: [newest], answered: true }]
    await api.follow(B)
    expect(mocks.publish).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledWith(newest)
  })

  it('asks before starting a new list', async () => {
    mocks.answers = [{ events: [], answered: true }]
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await api.follow(A)
    expect(mocks.publish).not.toHaveBeenCalled()
    await api.follow(A)
    expect(publishedFollows()).toEqual([A])
  })
})
