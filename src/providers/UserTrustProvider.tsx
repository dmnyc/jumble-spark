import { SPECIAL_TRUST_SCORE_FILTER_ID } from '@/constants'
import client from '@/services/client.service'
import fayan from '@/services/fayan.service'
import storage from '@/services/local-storage.service'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useFollowList } from './FollowListProvider'
import { useNostr } from './NostrProvider'

const WOT_CRAWL_INITIAL_DELAY_MS = 5_000
const WOT_CRAWL_BATCH_SIZE = 10
const WOT_CRAWL_BATCH_DELAY_MS = 500

type TUserTrustContext = {
  minTrustScore: number
  minTrustScoreMap: Record<string, number>
  getMinTrustScore: (id: string) => number
  updateMinTrustScore: (id: string, score: number) => void
  isUserTrusted: (pubkey: string) => boolean
  isSpammer: (pubkey: string) => Promise<boolean>
  meetsMinTrustScore: (pubkey: string, minScore: number) => Promise<boolean>
  pickRecommendedPubkeys: (count: number, excludeSet: Set<string>) => string[]
}

const UserTrustContext = createContext<TUserTrustContext | undefined>(undefined)

export const useUserTrust = () => {
  const context = useContext(UserTrustContext)
  if (!context) {
    throw new Error('useUserTrust must be used within a UserTrustProvider')
  }
  return context
}

const wotScoreMap = new Map<string, number>()

export function UserTrustProvider({ children }: { children: React.ReactNode }) {
  const { pubkey: currentPubkey } = useNostr()
  const { followingSet } = useFollowList()
  const [minTrustScore, setMinTrustScore] = useState(() => storage.getMinTrustScore())
  const [minTrustScoreMap, setMinTrustScoreMap] = useState<Record<string, number>>(() =>
    storage.getMinTrustScoreMap()
  )

  useEffect(() => {
    // WoT is account-scoped derived state. Keeping entries from previous
    // accounts both leaks memory and incorrectly trusts their social graph.
    wotScoreMap.clear()
    if (!currentPubkey) return
    let cancelled = false

    const initWoT = async () => {
      // Defer 2nd-degree WoT crawling so it does not compete with initial feed
      // subscriptions and profile loading on cold startup.
      await new Promise((resolve) => setTimeout(resolve, WOT_CRAWL_INITIAL_DELAY_MS))
      if (cancelled) return

      const followings = await client.fetchFollowings(currentPubkey, false)
      if (cancelled) return
      followings.forEach((pubkey) => {
        if (!wotScoreMap.has(pubkey)) wotScoreMap.set(pubkey, 0)
      })

      for (let i = 0; i < followings.length; i += WOT_CRAWL_BATCH_SIZE) {
        if (cancelled) return
        const batch = followings.slice(i, i + WOT_CRAWL_BATCH_SIZE)
        await Promise.allSettled(
          batch.map(async (pubkey) => {
            if (cancelled) return
            const _followings = await client.fetchFollowings(pubkey, false)
            if (cancelled) return
            _followings.forEach((following) => {
              wotScoreMap.set(following, (wotScoreMap.get(following) ?? 0) + 1)
            })
          })
        )
        if (cancelled) return
        await new Promise((resolve) => setTimeout(resolve, WOT_CRAWL_BATCH_DELAY_MS))
      }
    }
    initWoT()
    return () => {
      cancelled = true
    }
  }, [currentPubkey])

  useEffect(() => {
    if (!currentPubkey) return
    followingSet.forEach((pubkey) => {
      if (!wotScoreMap.has(pubkey)) wotScoreMap.set(pubkey, 0)
    })
  }, [currentPubkey, followingSet])

  const isUserTrusted = useCallback(
    (pubkey: string) => {
      if (!currentPubkey || pubkey === currentPubkey) return true
      return wotScoreMap.has(pubkey)
    },
    [currentPubkey]
  )

  const isSpammer = useCallback(
    async (pubkey: string) => {
      if (isUserTrusted(pubkey)) return false
      const percentile = await fayan.fetchUserPercentile(pubkey)
      if (percentile === null) return false
      return percentile < 60
    },
    [isUserTrusted]
  )

  const pickRecommendedPubkeys = useCallback((count: number, excludeSet: Set<string>) => {
    const candidates: { pubkey: string; score: number }[] = []
    wotScoreMap.forEach((score, pubkey) => {
      if (!excludeSet.has(pubkey)) {
        candidates.push({ pubkey, score })
      }
    })
    candidates.sort((a, b) => b.score - a.score)
    const pool = candidates.slice(0, 50)
    // Fisher-Yates shuffle, but only as many swaps as we need
    const take = Math.min(count, pool.length)
    for (let i = 0; i < take; i++) {
      const j = i + Math.floor(Math.random() * (pool.length - i))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    return pool.slice(0, take).map((c) => c.pubkey)
  }, [])

  const getMinTrustScore = useCallback(
    (id: string) => {
      return id === SPECIAL_TRUST_SCORE_FILTER_ID.DEFAULT
        ? minTrustScore
        : (minTrustScoreMap[id] ?? minTrustScore)
    },
    [minTrustScore, minTrustScoreMap]
  )

  const updateMinTrustScore = (id: string, score: number) => {
    if (score < 0 || score > 100) return

    if (id === SPECIAL_TRUST_SCORE_FILTER_ID.DEFAULT) {
      setMinTrustScore(score)
      storage.setMinTrustScore(score)
    } else {
      const newMap = { ...minTrustScoreMap, [id]: score }
      setMinTrustScoreMap(newMap)
      storage.setMinTrustScoreMap(newMap)
    }
  }

  const meetsMinTrustScore = useCallback(
    async (pubkey: string, minScore: number) => {
      if (minScore === 0) return true
      if (pubkey === currentPubkey) return true

      // WoT users always have 100% trust score
      if (wotScoreMap.has(pubkey)) return true

      // Get percentile from reputation system
      const percentile = await fayan.fetchUserPercentile(pubkey)
      if (percentile === null) return true // If no data, indicate the trust server is down, so allow the user
      return percentile >= minScore
    },
    [currentPubkey]
  )

  return (
    <UserTrustContext.Provider
      value={{
        minTrustScore,
        minTrustScoreMap,
        getMinTrustScore,
        updateMinTrustScore,
        isUserTrusted,
        isSpammer,
        meetsMinTrustScore,
        pickRecommendedPubkeys
      }}
    >
      {children}
    </UserTrustContext.Provider>
  )
}
