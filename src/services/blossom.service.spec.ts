import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clientMock = vi.hoisted(() => ({
  fetchBlossomServerList: vi.fn<(pubkey: string) => Promise<string[]>>()
}))

const blossomCacheMock = vi.hoisted(() => ({
  rewriteUrl: vi.fn<() => string | null>(() => null),
  hostname: null as string | null
}))

vi.mock('@/services/client.service', () => ({ default: clientMock }))
vi.mock('@/services/blossom-cache.service', () => ({ default: blossomCacheMock }))

import blossomService from './blossom.service'

const encoder = new TextEncoder()

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

describe('BlossomService BUD-10 integration', () => {
  beforeEach(() => {
    clientMock.fetchBlossomServerList.mockReset().mockResolvedValue([])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns undefined from peekValidUrl on a cold blossom: URI, then the resolved URL once cached', async () => {
    const payload = encoder.encode('peek-then-resolve')
    const hash = await sha256Hex(payload)
    const uri = `blossom:${hash}.jpg?xs=cdn.example.com`

    expect(blossomService.peekValidUrl(uri)).toBeUndefined()

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(payload, { status: 200 })))
    )
    const resolved = await blossomService.getValidUrl(uri, '1'.repeat(64))
    expect(resolved).toBe(`https://cdn.example.com/${hash}`)
    expect(blossomService.peekValidUrl(uri)).toBe(`https://cdn.example.com/${hash}`)
    // Working xs hint must not stall on kind:10063 relay lookup
    expect(clientMock.fetchBlossomServerList).not.toHaveBeenCalled()
  })

  it('falls back to URI `as` authors and note pubkey kind:10063 server lists when xs hints fail', async () => {
    const payload = encoder.encode('hosted-on-as-author-server')
    const hash = await sha256Hex(payload)
    const uriAuthor = 'a'.repeat(64)
    const noteAuthor = 'b'.repeat(64)
    const uri = `blossom:${hash}.jpg?xs=dead.example.com&as=${uriAuthor}`

    clientMock.fetchBlossomServerList.mockImplementation(async (pk) => {
      if (pk === uriAuthor) return ['https://as-server.example.com']
      if (pk === noteAuthor) return ['https://note-server.example.com']
      return []
    })

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.startsWith('https://as-server.example.com/')
            ? new Response(payload, { status: 200 })
            : new Response(null, { status: 404 })
        )
      )
    )

    // Works even without a note pubkey when `as` is present
    const resolved = await blossomService.getValidUrl(uri)
    expect(resolved).toBe(`https://as-server.example.com/${hash}`)
    expect(clientMock.fetchBlossomServerList).toHaveBeenCalledTimes(1)
    expect(clientMock.fetchBlossomServerList).toHaveBeenCalledWith(uriAuthor)
  })

  it('deduplicates `as` and note pubkey when fetching fallback server lists', async () => {
    const payload = encoder.encode('dedup-author-pubkey')
    const hash = await sha256Hex(payload)
    const samePubkey = 'e'.repeat(64)
    const uri = `blossom:${hash}.jpg?as=${samePubkey}`

    clientMock.fetchBlossomServerList.mockResolvedValue(['https://author.example.com'])
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(payload, { status: 200 })))
    )

    await expect(blossomService.getValidUrl(uri, samePubkey)).resolves.toBe(
      `https://author.example.com/${hash}`
    )
    expect(clientMock.fetchBlossomServerList).toHaveBeenCalledTimes(1)
  })

  it('returns null from tryNextUrl for blossom: URIs', async () => {
    await expect(blossomService.tryNextUrl(`blossom:${'f'.repeat(64)}.jpg`)).resolves.toBeNull()
  })
})
