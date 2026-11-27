import { SPECIAL_TRUST_SCORE_FILTER_ID } from '@/constants'
import client from '@/services/client.service'
import relatrTrust from '@/services/relatr-trust.service'
import storage from '@/services/local-storage.service'
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useNostr } from './NostrProvider'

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
      const followings = await client.fetchFollowings(currentPubkey, false)
      if (cancelled) return
      followings.forEach((pubkey) => {
        if (!wotScoreMap.has(pubkey)) wotScoreMap.set(pubkey, 0)
      })
      // Warm Relatr ranks for the follow graph so trust-filter checks on
      // feed authors mostly hit the in-memory cache instead of racing the
      // 5s subscription timeout at scroll time.
      relatrTrust.warmRanks(followings)

      const batchSize = 20
      for (let i = 0; i < followings.length; i += batchSize) {
        const batch = followings.slice(i, i + batchSize)
        await Promise.allSettled(
          batch.map(async (pubkey) => {
            const _followings = await client.fetchFollowings(pubkey, false)
            if (cancelled) return
            _followings.forEach((following) => {
              wotScoreMap.set(following, (wotScoreMap.get(following) ?? 0) + 1)
            })
          })
        )
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    }
    initWoT()
    return () => {
      cancelled = true
    }
  }, [currentPubkey])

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
      const rank = await relatrTrust.getFilterRank(pubkey)
      if (rank === undefined) return false // Relatr unreachable → fail open
      return (rank ?? 0) < 60 // unranked → rank 0 → counts as spam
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

      // Rank comes from Relatr (graph-distance based), not fayan
      // (follower-percentile based): follow-for-follow spam networks game
      // fayan into the 90s but stay unranked on Relatr. Three-state:
      // - undefined → Relatr unreachable → fail open (allow)
      // - null      → definitively unranked → counts as rank 0 → hidden at
      //               any threshold > 0
      // - number    → pass at rank >= minScore
      const rank = await relatrTrust.getFilterRank(pubkey)
      if (rank === undefined) return true
      return (rank ?? 0) >= minScore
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
