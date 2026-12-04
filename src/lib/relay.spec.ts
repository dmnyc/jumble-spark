import { describe, expect, it, vi } from 'vitest'

vi.mock('@/services/local-storage.service', () => ({
  default: {
    getDefaultRelayUrls: () => [
      'wss://default-1.example/',
      'wss://default-2.example/',
      'wss://default-3.example/',
      'wss://default-4.example/'
    ]
  }
}))

import { getInteractionRelayUrls, mergeRelayUrls } from './relay'

describe('mergeRelayUrls', () => {
  it('preserves group priority, removes duplicates, and applies the limit', () => {
    expect(
      mergeRelayUrls(
        5,
        ['wss://author-1.example/', 'wss://shared.example/'],
        ['wss://shared.example/', 'wss://default-1.example/', 'wss://default-2.example/'],
        ['wss://seen-1.example/', 'wss://seen-2.example/']
      )
    ).toEqual([
      'wss://author-1.example/',
      'wss://shared.example/',
      'wss://default-1.example/',
      'wss://default-2.example/',
      'wss://seen-1.example/'
    ])
  })

  it('can merge all relay groups without applying a limit', () => {
    expect(
      mergeRelayUrls(
        ['wss://base-1.example/', 'wss://shared.example/'],
        ['wss://shared.example/', 'wss://seen-1.example/', 'wss://seen-2.example/']
      )
    ).toEqual([
      'wss://base-1.example/',
      'wss://shared.example/',
      'wss://seen-1.example/',
      'wss://seen-2.example/'
    ])
  })

  it('normalizes trailing slashes and drops invalid URLs before deduplicating', () => {
    expect(
      mergeRelayUrls(
        ['wss://nostr.wine', 'not a url', ''],
        ['wss://nostr.wine/', 'wss://relay.ditto.pub']
      )
    ).toEqual(['wss://nostr.wine/', 'wss://relay.ditto.pub/'])
  })
})

describe('getInteractionRelayUrls', () => {
  it('includes seen-on relays ahead of default relays even when author read + default relays exceed 5', () => {
    const urls = getInteractionRelayUrls({
      authorReadRelays: [
        'wss://read-1.example/',
        'wss://read-2.example/',
        'wss://read-3.example/',
        'wss://read-4.example/'
      ],
      seenOnRelays: ['wss://seen-1.example', 'wss://read-2.example/'],
      extraRelays: ['wss://root-hint.example/']
    })

    expect(urls).toEqual([
      'wss://read-1.example/',
      'wss://read-2.example/',
      'wss://read-3.example/',
      'wss://read-4.example/',
      'wss://seen-1.example/',
      'wss://default-1.example/',
      'wss://default-2.example/',
      'wss://default-3.example/',
      'wss://root-hint.example/'
    ])
  })

  it('caps author read relays at 5, seen-on relays at 3, and base relays at 8 total', () => {
    const authorReadRelays = Array.from({ length: 10 }, (_, i) => `wss://read-${i + 1}.example/`)
    const seenOnRelays = Array.from({ length: 5 }, (_, i) => `wss://seen-${i + 1}.example/`)
    const urls = getInteractionRelayUrls({
      authorReadRelays,
      seenOnRelays
    })

    expect(urls).toEqual([
      'wss://read-1.example/',
      'wss://read-2.example/',
      'wss://read-3.example/',
      'wss://read-4.example/',
      'wss://read-5.example/',
      'wss://seen-1.example/',
      'wss://seen-2.example/',
      'wss://seen-3.example/'
    ])
  })

  it('prioritizes all seen-on relays without truncating them for protected events', () => {
    const urls = getInteractionRelayUrls({
      authorReadRelays: ['wss://author-1.example/'],
      seenOnRelays: [
        'wss://protected-1.example/',
        'wss://protected-2.example/',
        'wss://protected-3.example/',
        'wss://protected-4.example/'
      ],
      defaultRelays: ['wss://default-1.example/'],
      isProtected: true
    })

    expect(urls.slice(0, 4)).toEqual([
      'wss://protected-1.example/',
      'wss://protected-2.example/',
      'wss://protected-3.example/',
      'wss://protected-4.example/'
    ])
    expect(urls).toContain('wss://author-1.example/')
    expect(urls).toContain('wss://default-1.example/')
  })
})
