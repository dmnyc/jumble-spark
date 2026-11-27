// src/services/relatr-trust.service.ts
//
// Relatr-backed trust score lookup for the trust-score filter. Reads
// Relatr's openly-published kind-30382 Trusted Assertion events via batched
// nostr subscriptions. Same 0-100 percentile scale as fayan, but Relatr's
// ranking is graph-distance based — follow-for-follow spam networks that
// game follower-count percentiles stay unranked here, which the filter
// treats as rank 0.
//
// Three-state contract for filter consumers (getFilterRank):
// - number    → Relatr rank 0-100
// - null      → definitively unranked (EOSE received, no assertion) — counts
//               as rank 0, so throwaway spam accounts fail every threshold
// - undefined → rank unknown (relays unreachable / batch timed out) — fail
//               open (show)
//
// Read-only port of jank's service of the same name: no on-demand compute,
// no persistent cache — ranks resolve per session, batched 50/100ms.

import DataLoader from 'dataloader'
import { Event } from 'nostr-tools'
import client from './client.service'

/** Kind for NIP-77 Trusted Assertion events. Relatr publishes one per ranked
 *  target pubkey, parameterized-replaceable by d-tag = target hex. */
export const TRUSTED_ASSERTION_KIND = 30382

/** Relatr's pubkey. Its NIP-65 publishes these relays (verified 2026-05-25). */
export const RELATR_PUBKEY = '750682303c9f0ddad75941b49edc9d46e3ed306b9ee3335338a21a3e404c5fa3'
const RELATR_RELAYS = [
  'wss://relay.contextvm.org',
  'wss://relay2.contextvm.org',
  'wss://relay.primal.net'
]

/** Wall-clock TTL for in-memory cache entries (positive and negative). */
export const CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000 // 3 days

/** Per-batch subscription timeout. Closes the sub after this even if EOSE
 *  hasn't arrived. Tuned for 50-pubkey batches against typical relay latency. */
export const SUBSCRIBE_TIMEOUT_MS = 5_000

/** DataLoader batch settings. */
export const BATCH_MAX_SIZE = 50
export const BATCH_WINDOW_MS = 100

/** Shape stored in the in-memory cache. `rank: null` is the negative-cache
 *  entry — we asked Relatr, no event came back. Distinguishes "haven't asked
 *  yet" (Map miss) from "asked, unranked" (rank: null). */
export type TRelatrTrustEntry = {
  rank: number | null
  computedAt: number // unix seconds — for both positive (event.created_at) and negative (Date.now()/1000)
}

export interface IRelatrTrustService {
  /**
   * Read the rank Relatr has assigned to a target pubkey. Returns 0-100 or
   * null when Relatr has no assertion for this pubkey AFTER a fetch.
   */
  getRank(pubkey: string): Promise<number | null>

  /**
   * Filter-consumer lookup with three-state semantics — see the module
   * header. This is what the trust-score filter should consume.
   */
  getFilterRank(pubkey: string): Promise<number | null | undefined>

  /**
   * Synchronous lookup. Returns the cached rank (number) or null
   * (definitively unranked) or undefined (not cached yet).
   */
  peekRank(pubkey: string): number | null | undefined

  /**
   * Proactively populate the cache for many pubkeys (e.g. the user's kind-3
   * follow list). Fire-and-forget at call sites.
   */
  warmRanks(pubkeys: string[]): Promise<void>

  /** Test-only: clear all in-memory state. */
  _resetForTests(): void
}

class RelatrTrustService implements IRelatrTrustService {
  private cache = new Map<string, TRelatrTrustEntry>()

  /** True after the first batch that times out without EOSE — short-circuits
   *  subsequent getRank calls to return null without retrying. getFilterRank
   *  consumers still see "unknown" (undefined), not "unranked". */
  private relaysFailed = false

  /** In-flight flag kept for parity with the jank original (unused here). */
  private computeInFlight = new Map<string, Promise<void>>()

  private loader = new DataLoader<string, number | null>(
    async (pubkeys) => this.batchFetch(pubkeys),
    {
      maxBatchSize: BATCH_MAX_SIZE,
      batchScheduleFn: (callback) => setTimeout(callback, BATCH_WINDOW_MS),
      cacheKeyFn: (k) => k
    }
  )

  async getRank(pubkey: string): Promise<number | null> {
    const cached = this.cache.get(pubkey)
    if (cached && Date.now() - cached.computedAt * 1000 < CACHE_TTL_MS) {
      return cached.rank
    }
    if (this.relaysFailed) {
      return null
    }
    this.loader.clear(pubkey)
    return this.loader.load(pubkey)
  }

  async getFilterRank(pubkey: string): Promise<number | null | undefined> {
    const peeked = this.peekRank(pubkey)
    if (peeked !== undefined) return peeked
    if (this.relaysFailed) return undefined
    try {
      const rank = await this.loader.load(pubkey)
      // A timeout inside the batch resolves via rejection, so reaching here
      // with null means EOSE arrived and Relatr has no assertion.
      return rank
    } catch {
      return undefined
    }
  }

  peekRank(pubkey: string): number | null | undefined {
    const cached = this.cache.get(pubkey)
    if (!cached) return undefined
    if (Date.now() - cached.computedAt * 1000 >= CACHE_TTL_MS) return undefined
    return cached.rank
  }

  async warmRanks(pubkeys: string[]): Promise<void> {
    if (pubkeys.length === 0) return
    const seen = new Set<string>()
    for (const pubkey of pubkeys) {
      if (seen.has(pubkey)) continue
      seen.add(pubkey)
      // peekRank returns undefined only when not cached or expired; a fresh
      // number OR a fresh negative (null) both count as "already warm".
      if (this.peekRank(pubkey) !== undefined) continue
      this.getRank(pubkey).catch(() => {})
    }
  }

  _resetForTests(): void {
    this.cache.clear()
    this.relaysFailed = false
    this.loader.clearAll()
    this.computeInFlight.clear()
  }

  private async batchFetch(pubkeys: readonly string[]): Promise<(number | null)[]> {
    const results = new Map<string, number>()

    let eosed = false
    let eoseResolve: (() => void) | undefined
    const completion = new Promise<void>((resolve) => {
      eoseResolve = resolve
    })

    const sub = client.subscribe(
      RELATR_RELAYS,
      {
        kinds: [TRUSTED_ASSERTION_KIND],
        authors: [RELATR_PUBKEY],
        '#d': [...pubkeys]
      },
      {
        onevent: (evt: Event) => {
          const dTag = evt.tags.find((t) => t[0] === 'd')?.[1]
          const rankTag = evt.tags.find((t) => t[0] === 'rank')?.[1]
          if (!dTag || rankTag === undefined) return
          const parsed = parseInt(rankTag, 10)
          if (Number.isNaN(parsed) || parsed < 0 || parsed > 100) return
          results.set(dTag, parsed)
        },
        oneose: () => {
          eosed = true
          eoseResolve?.()
        }
      }
    )

    // Race EOSE against 5s timeout.
    await Promise.race([
      completion,
      new Promise<void>((resolve) => setTimeout(resolve, SUBSCRIBE_TIMEOUT_MS))
    ])
    sub.close()

    if (!eosed) {
      // Timed out without EOSE: the misses are "unknown", not "unranked" —
      // negative-caching them would lock that in for the 3-day TTL. Reject
      // so getFilterRank consumers fail open; cleared keys retry next call.
      pubkeys.forEach((key) => this.loader.clear(key))
      throw new Error('[relatrTrust] batch timed out without EOSE')
    }

    // Persist + cache every pubkey in the batch — hits get their rank,
    // misses get the negative-cache entry.
    const now = Math.floor(Date.now() / 1000)
    const ranks = pubkeys.map((pubkey) => {
      const rank = results.get(pubkey) ?? null
      const entry: TRelatrTrustEntry = { rank, computedAt: now }
      this.cache.set(pubkey, entry)
      return rank
    })

    return ranks
  }
}

const instance = new RelatrTrustService()
export default instance
