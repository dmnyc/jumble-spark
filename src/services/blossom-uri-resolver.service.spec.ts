import { isBlossomUri, parseBlossomUri } from '@/lib/blossom-uri'
import { afterEach, describe, expect, it, vi } from 'vitest'
import blossomUriResolver from './blossom-uri-resolver.service'

const encoder = new TextEncoder()

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function jsonResponse(body: Uint8Array<ArrayBuffer> | string | null, status = 200) {
  return new Response(body ?? null, { status })
}

async function makeUri(payload: string, hints: string[]): Promise<string> {
  const hash = await sha256Hex(encoder.encode(payload))
  const query = hints.map((hint) => `xs=${hint}`).join('&')
  return `blossom:${hash}.jpg?${query}`
}

// The service is a singleton with persistent caches; distinct payloads give
// each test its own URI and cache keys.
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('BlossomUriResolverService', () => {
  it('resolves a URI against its xs hints on the BUD-01 route', async () => {
    const payload = 'real blob'
    const uri = await makeUri(payload, ['s1.example.com'])
    const hash = parseBlossomUri(uri)!.sha256
    const fetchMock = vi.fn((url: string) => {
      expect(url).toBe(`https://s1.example.com/${hash}`)
      return Promise.resolve(jsonResponse(encoder.encode(payload)))
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBe(`https://s1.example.com/${hash}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls through a server that answers 200 with the wrong bytes', async () => {
    const good = encoder.encode('the real blob')
    const hash = await sha256Hex(good)
    const uri = `blossom:${hash}.jpg?xs=bad.example.com&xs=good.example.com`
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('https://bad.example.com/')
          ? jsonResponse(encoder.encode('placeholder'))
          : jsonResponse(good)
      )
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBe(`https://good.example.com/${hash}`)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('caches a resolution and never refetches for the same URI', async () => {
    const payload = 'cached blob'
    const uri = await makeUri(payload, ['s1.example.com'])
    const hash = parseBlossomUri(uri)!.sha256
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(encoder.encode(payload))))
    vi.stubGlobal('fetch', fetchMock)

    const first = await blossomUriResolver.resolve(uri)
    const second = await blossomUriResolver.resolve(uri)
    expect(first).toBe(`https://s1.example.com/${hash}`)
    expect(second).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(blossomUriResolver.peek(uri)).toBe(first)
  })

  it('caches a miss so an unreachable blob is not re-fetched on every ask', async () => {
    const uri = await makeUri('no server has this', ['s1.example.com'])
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(encoder.encode('wrong bytes'))))
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBeNull()
    const callsAfterFirst = fetchMock.mock.calls.length
    await expect(blossomUriResolver.resolve(uri)).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterFirst)
  })

  it('treats non-200 answers as misses and moves on', async () => {
    const good = encoder.encode('lives on the second server')
    const hash = await sha256Hex(good)
    const uri = `blossom:${hash}.jpg?xs=down.example.com&xs=up.example.com`
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('https://down.example.com/') ? jsonResponse(null, 404) : jsonResponse(good)
      )
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBe(`https://up.example.com/${hash}`)
  })

  it('rejects URIs it cannot parse without fetching', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(blossomUriResolver.resolve('blossom:not-a-hash')).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(isBlossomUri('blossom:not-a-hash')).toBe(true)
  })

  it('probes video/audio URIs with HEAD instead of downloading full bytes', async () => {
    const hash = 'c'.repeat(64)
    const uri = `blossom:${hash}.mp4?xs=vid.example.com&sz=50000000`
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('HEAD')
      return Promise.resolve(
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-length': '50000000' }
        })
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBe(`https://vid.example.com/${hash}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects HTML error pages and mismatched sz on HEAD probes, and falls back to Range GET on 405', async () => {
    const hash = 'd'.repeat(64)
    const uri = `blossom:${hash}.mp4?xs=html.example.com&xs=wrongsize.example.com&xs=nohead.example.com&sz=2048`
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith('https://html.example.com/')) {
        return Promise.resolve(
          new Response(null, { status: 200, headers: { 'content-type': 'text/html' } })
        )
      }
      if (url.startsWith('https://wrongsize.example.com/')) {
        return Promise.resolve(
          new Response(null, {
            status: 200,
            headers: { 'content-type': 'video/mp4', 'content-length': '999' }
          })
        )
      }
      if (init?.method === 'HEAD') {
        return Promise.resolve(new Response(null, { status: 405 }))
      }
      expect((init?.headers as Record<string, string>)?.Range).toBe('bytes=0-0')
      return Promise.resolve(
        new Response(new Uint8Array([0]), {
          status: 206,
          headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-0/2048' }
        })
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBe(
      `https://nohead.example.com/${hash}`
    )
  })

  it('invokes getFallbackServers lazily only when xs hints fail', async () => {
    const payload1 = 'found on xs'
    const uri1 = await makeUri(payload1, ['xs-hit.example.com'])
    const hash1 = parseBlossomUri(uri1)!.sha256
    const fallback1 = vi.fn(() => Promise.resolve(['fallback.example.com']))
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse(encoder.encode(payload1))))
    )

    await expect(
      blossomUriResolver.resolve(uri1, { getFallbackServers: fallback1 })
    ).resolves.toBe(`https://xs-hit.example.com/${hash1}`)
    expect(fallback1).not.toHaveBeenCalled()

    const payload2 = 'only on fallback'
    const uri2 = await makeUri(payload2, ['dead.example.com'])
    const hash2 = parseBlossomUri(uri2)!.sha256
    const fallback2 = vi.fn(() => Promise.resolve(['backup.example.com']))
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          url.startsWith('https://backup.example.com/')
            ? jsonResponse(encoder.encode(payload2))
            : jsonResponse(null, 404)
        )
      )
    )

    await expect(
      blossomUriResolver.resolve(uri2, { getFallbackServers: fallback2 })
    ).resolves.toBe(`https://backup.example.com/${hash2}`)
    expect(fallback2).toHaveBeenCalledTimes(1)
  })

  it('does not let a no-fallback miss block a subsequent call with fallback servers', async () => {
    const payload = 'found via fallback after initial miss'
    const hash = await sha256Hex(encoder.encode(payload))
    const uri = `blossom:${hash}.jpg`
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(
        url.startsWith('https://author-server.example.com/')
          ? jsonResponse(encoder.encode(payload))
          : jsonResponse(null, 404)
      )
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBeNull()
    await expect(
      blossomUriResolver.resolve(uri, {
        getFallbackServers: () => Promise.resolve(['author-server.example.com'])
      })
    ).resolves.toBe(`https://author-server.example.com/${hash}`)
  })

  it('enforces allowInsecure on both resolve and peek', async () => {
    const payload = 'insecure host blob'
    const hash = await sha256Hex(encoder.encode(payload))
    const uri = `blossom:${hash}.jpg?xs=http%3A%2F%2Finsecure.example.com`
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(encoder.encode(payload))))
    vi.stubGlobal('fetch', fetchMock)

    await expect(blossomUriResolver.resolve(uri)).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()

    await expect(blossomUriResolver.resolve(uri, { allowInsecure: true })).resolves.toBe(
      `http://insecure.example.com/${hash}`
    )
    expect(blossomUriResolver.peek(uri, false)).toBeUndefined()
    expect(blossomUriResolver.peek(uri, true)).toBe(`http://insecure.example.com/${hash}`)
  })

  it('deduplicates concurrent in-flight resolutions for the same URI', async () => {
    const payload = 'concurrent blob'
    const uri = await makeUri(payload, ['dedup.example.com'])
    const hash = parseBlossomUri(uri)!.sha256
    let release!: () => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse(encoder.encode(payload)))
        })
    )
    vi.stubGlobal('fetch', fetchMock)

    const p1 = blossomUriResolver.resolve(uri)
    const p2 = blossomUriResolver.resolve(uri)
    release()
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      `https://dedup.example.com/${hash}`,
      `https://dedup.example.com/${hash}`
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
