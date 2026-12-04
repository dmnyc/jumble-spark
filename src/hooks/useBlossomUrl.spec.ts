import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  state: undefined as unknown,
  effects: [] as (() => void | (() => void))[],
  allowInsecureConnection: false,
  peekValidUrl: vi.fn(),
  getValidUrl: vi.fn(),
  tryNextUrl: vi.fn(),
  markAsSuccess: vi.fn()
}))

vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const value = typeof initial === 'function' ? (initial as () => unknown)() : initial
    harness.state = value
    return [
      value,
      (next: unknown) => {
        harness.state =
          typeof next === 'function' ? (next as (prev: unknown) => unknown)(harness.state) : next
      }
    ]
  },
  useEffect: (effect: () => void | (() => void)) => harness.effects.push(effect),
  useCallback: <T>(fn: T) => fn
}))

vi.mock('@/providers/UserPreferencesProvider', () => ({
  useUserPreferences: () => ({ allowInsecureConnection: harness.allowInsecureConnection })
}))

vi.mock('@/services/blossom.service', () => ({
  default: {
    peekValidUrl: harness.peekValidUrl,
    getValidUrl: harness.getValidUrl,
    tryNextUrl: harness.tryNextUrl,
    markAsSuccess: harness.markAsSuccess
  }
}))

import { useBlossomUrl } from './useBlossomUrl'

const BLOSSOM_URI = `blossom:${'a'.repeat(64)}.jpg?xs=cdn.example.com`
const RESOLVED_URL = `https://cdn.example.com/${'a'.repeat(64)}`

function mount(src: string, pubkey?: string) {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const initialReturn = useBlossomUrl(src, pubkey)
  const cleanups = harness.effects.map((effect) => effect())
  return {
    initialReturn,
    unmount: () => cleanups.forEach((cleanup) => cleanup?.())
  }
}

async function flush() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('useBlossomUrl BUD-10 behavior', () => {
  beforeEach(() => {
    harness.state = undefined
    harness.effects.length = 0
    harness.allowInsecureConnection = false
    harness.peekValidUrl.mockReset()
    harness.getValidUrl.mockReset()
    harness.tryNextUrl.mockReset()
    harness.markAsSuccess.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps url undefined while resolving a cold blossom: URI so media elements do not error prematurely', async () => {
    let finish!: (url: string) => void
    harness.peekValidUrl.mockReturnValue(undefined)
    harness.getValidUrl.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve
      })
    )

    const { initialReturn, unmount } = mount(BLOSSOM_URI)
    expect(initialReturn.url).toBeUndefined()
    expect(initialReturn.error).toBe(false)
    expect(harness.state).toEqual({ url: undefined, error: false })

    finish(RESOLVED_URL)
    await flush()
    expect(harness.state).toEqual({ url: RESOLVED_URL, error: false })
    expect(harness.getValidUrl).toHaveBeenCalledWith(BLOSSOM_URI, undefined, {
      allowInsecure: false
    })
    unmount()
  })

  it('uses a cached blossom: resolution immediately without calling getValidUrl', () => {
    harness.peekValidUrl.mockReturnValue(RESOLVED_URL)

    const { initialReturn, unmount } = mount(BLOSSOM_URI)
    expect(initialReturn.url).toBe(RESOLVED_URL)
    expect(initialReturn.error).toBe(false)
    expect(harness.getValidUrl).not.toHaveBeenCalled()
    unmount()
  })

  it('does not fall back to the raw blossom: URI after the 5s http timeout', async () => {
    vi.useFakeTimers()
    harness.peekValidUrl.mockReturnValue(undefined)
    harness.getValidUrl.mockReturnValue(new Promise<string>(() => {}))

    const { unmount } = mount(BLOSSOM_URI)
    vi.advanceTimersByTime(10_000)
    expect(harness.state).toEqual({ url: undefined, error: false })
    unmount()
  })

  it('transitions to error=true with url=undefined when blossom: resolution fails', async () => {
    harness.peekValidUrl.mockReturnValue(undefined)
    harness.getValidUrl.mockResolvedValue(BLOSSOM_URI)

    const { unmount } = mount(BLOSSOM_URI)
    await flush()
    expect(harness.state).toEqual({ url: undefined, error: true })
    unmount()
  })

  it('rejects insecure resolved URLs when allowInsecureConnection is false', async () => {
    harness.peekValidUrl.mockReturnValue(undefined)
    harness.getValidUrl.mockResolvedValue(`http://insecure.example.com/${'a'.repeat(64)}`)

    const { unmount } = mount(BLOSSOM_URI)
    await flush()
    expect(harness.state).toEqual({ url: undefined, error: true })
    unmount()
  })
})
