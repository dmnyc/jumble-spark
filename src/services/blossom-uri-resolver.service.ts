import { BoundedMap } from '@/lib/bounded-map'
import { blossomCandidateUrl, parseBlossomUri, TBlossomUri } from '@/lib/blossom-uri'
import { isInsecureUrl, isMedia } from '@/lib/url'

const CACHE_MAX_SIZE = 2_000
const MISS_TTL_MS = 5 * 60 * 1000
const PROBE_TIMEOUT_MS = 15_000
const MAX_HASH_VERIFY_BYTES = 10 * 1024 * 1024

export type TBlossomResolveOptions = {
  /** Pre-supplied servers to try after the URI's own `xs` hints. */
  extraServers?: string[]
  /**
   * Lazily invoked only if the URI's own `xs` hints (and `extraServers`) fail,
   * so cache hits and working `xs` hints never stall on kind:10063 relay lookups.
   */
  getFallbackServers?: () => Promise<string[]>
  /** Whether `http://` server hints may be used. Defaults to `false`. */
  allowInsecure?: boolean
}

type TMissEntry = {
  missedAt: number
  hadFallback: boolean
}

function parseContentLength(response: Response): number | null {
  const raw = response.headers.get('content-length')?.trim()
  if (!raw || !/^\d+$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) ? n : null
}

function parseContentRangeTotal(response: Response): number | null {
  const raw = response.headers.get('content-range')
  const match = raw?.match(/\/(\d+)$/)
  if (!match) return null
  const n = Number(match[1])
  return Number.isSafeInteger(n) ? n : null
}

function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  return contentType.includes('text/html')
}

/**
 * Resolves BUD-10 `blossom:` URIs to concrete http(s) URLs by probing candidate
 * servers — the URI's own `xs` hints first, then lazily fetched `as` / note
 * author kind:10063 lists — on the BUD-01 route (`https://<server>/<sha256>`).
 *
 * Images and small blobs (<= 10 MB) are downloaded and SHA-256 verified against
 * the URI's hash so a server answering 200 with wrong bytes (a placeholder or
 * 404 image) is rejected and the next candidate is tried. Video/audio and blobs
 * larger than 10 MB are probed with `HEAD` (falling back to a 1-byte `Range`
 * GET on 405), checking `Content-Length` against `sz` and rejecting HTML error
 * pages, so large streams never time out or buffer entire files into memory.
 */
class BlossomUriResolverService {
  static instance: BlossomUriResolverService
  private resolved = new BoundedMap<string, string>({ maxSize: CACHE_MAX_SIZE })
  private misses = new BoundedMap<string, TMissEntry>({ maxSize: CACHE_MAX_SIZE })
  private inFlight = new Map<string, Promise<string | null>>()

  constructor() {
    if (!BlossomUriResolverService.instance) {
      BlossomUriResolverService.instance = this
    }
    return BlossomUriResolverService.instance
  }

  peek(url: string, allowInsecure = false): string | undefined {
    const hit = this.resolved.get(url)
    if (!hit) return undefined
    if (!allowInsecure && isInsecureUrl(hit)) return undefined
    return hit
  }

  async resolve(url: string, options: TBlossomResolveOptions = {}): Promise<string | null> {
    const allowInsecure = options.allowInsecure ?? false
    const hit = this.peek(url, allowInsecure)
    if (hit) return hit

    const hasFallback = Boolean(
      options.getFallbackServers || (options.extraServers && options.extraServers.length > 0)
    )
    const cacheKey = `${url}|${allowInsecure ? '1' : '0'}`
    const miss = this.misses.get(cacheKey)
    if (miss && Date.now() - miss.missedAt < MISS_TTL_MS && (miss.hadFallback || !hasFallback)) {
      return null
    }

    const pending = this.inFlight.get(cacheKey)
    if (pending) return pending

    const task = this.resolveCandidates(url, options, allowInsecure, hasFallback, cacheKey).finally(
      () => {
        this.inFlight.delete(cacheKey)
      }
    )
    this.inFlight.set(cacheKey, task)
    return task
  }

  private async resolveCandidates(
    url: string,
    options: TBlossomResolveOptions,
    allowInsecure: boolean,
    hasFallback: boolean,
    cacheKey: string
  ): Promise<string | null> {
    const uri = parseBlossomUri(url)
    if (!uri) return null

    const triedUrls = new Set<string>()
    const tryServerList = async (servers: string[]): Promise<string | null> => {
      for (const server of servers) {
        const candidateUrl = blossomCandidateUrl(uri, server, { allowInsecure })
        if (!candidateUrl || triedUrls.has(candidateUrl)) continue
        triedUrls.add(candidateUrl)
        if (await this.verifyCandidate(candidateUrl, uri, url)) {
          this.misses.delete(cacheKey)
          this.resolved.set(url, candidateUrl)
          return candidateUrl
        }
      }
      return null
    }

    const primaryServers = [...uri.serverHints, ...(options.extraServers ?? [])]
    const primaryHit = await tryServerList(primaryServers)
    if (primaryHit) return primaryHit

    if (options.getFallbackServers) {
      const fallbackServers = await options.getFallbackServers().catch(() => [])
      const fallbackHit = await tryServerList(fallbackServers)
      if (fallbackHit) return fallbackHit
    }

    this.misses.set(cacheKey, { missedAt: Date.now(), hadFallback: hasFallback })
    return null
  }

  private verifyCandidate(candidateUrl: string, uri: TBlossomUri, rawUri: string): Promise<boolean> {
    if (isMedia(rawUri) || (uri.sizeBytes !== null && uri.sizeBytes > MAX_HASH_VERIFY_BYTES)) {
      return this.probeHead(candidateUrl, uri.sizeBytes)
    }
    return this.fetchAndVerify(candidateUrl, uri.sha256, uri.sizeBytes)
  }

  private async probeHead(url: string, expectedSize: number | null): Promise<boolean> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const response = await fetch(url, { method: 'HEAD', signal: controller.signal })
      if (response.status === 405) {
        const rangeResp = await fetch(url, {
          headers: { Range: 'bytes=0-0' },
          signal: controller.signal
        })
        rangeResp.body?.cancel().catch(() => {})
        if (rangeResp.status !== 206 && !rangeResp.ok) return false
        if (isHtmlResponse(rangeResp)) return false
        if (expectedSize !== null) {
          const total =
            rangeResp.status === 206
              ? parseContentRangeTotal(rangeResp)
              : parseContentLength(rangeResp)
          if (total !== null && total !== expectedSize) return false
        }
        return true
      }
      if (!response.ok) return false
      if (isHtmlResponse(response)) return false
      if (expectedSize !== null) {
        const contentLength = parseContentLength(response)
        if (contentLength !== null && contentLength !== expectedSize) return false
      }
      return true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  private async fetchAndVerify(
    url: string,
    sha256: string,
    expectedSize: number | null
  ): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
      let body: ArrayBuffer
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) {
          response.body?.cancel().catch(() => {})
          return false
        }
        const contentLength = parseContentLength(response)
        if (expectedSize !== null && contentLength !== null && contentLength !== expectedSize) {
          response.body?.cancel().catch(() => {})
          return false
        }
        if (contentLength !== null && contentLength > MAX_HASH_VERIFY_BYTES) {
          response.body?.cancel().catch(() => {})
          return !isHtmlResponse(response)
        }
        body = await response.arrayBuffer()
      } finally {
        clearTimeout(timer)
      }
      if (expectedSize !== null && body.byteLength !== expectedSize) {
        return false
      }
      const digest = await crypto.subtle.digest('SHA-256', body)
      const hex = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('')
      // The URI's hash is the blob's identity — a server that serves anything
      // else (placeholder, 404 page, planted content) is not the blob's host.
      return hex === sha256.toLowerCase()
    } catch {
      return false
    }
  }
}

const instance = new BlossomUriResolverService()
export default instance
