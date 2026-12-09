import NormalFeed from '@/components/NormalFeed'
import { checkAlgoRelay } from '@/lib/relay'
import { useFeed } from '@/providers/FeedProvider'
import relayInfoService from '@/services/relay-info.service'
import { useEffect, useMemo, useState } from 'react'

const RELAY_INFO_READY_TIMEOUT_MS = 250

export default function RelaysFeed() {
  const { relayUrls, feedInfo } = useFeed()
  const [isReady, setIsReady] = useState(false)
  const [areAlgoRelays, setAreAlgoRelays] = useState(false)
  const feedId = useMemo(() => {
    if (feedInfo?.feedType === 'relay' && feedInfo.id) {
      return `relay-${feedInfo.id}`
    } else if (feedInfo?.feedType === 'relays' && feedInfo.id) {
      return `relays-${feedInfo.id}`
    }
    return 'relays-default'
  }, [feedInfo])

  useEffect(() => {
    let cancelled = false
    const readyTimer = setTimeout(() => {
      if (!cancelled) {
        setIsReady(true)
      }
    }, RELAY_INFO_READY_TIMEOUT_MS)

    const init = async () => {
      try {
        const relayInfos = await relayInfoService.getRelayInfos(relayUrls)
        if (cancelled) return
        setAreAlgoRelays(relayInfos.every((relayInfo) => checkAlgoRelay(relayInfo)))
      } finally {
        if (!cancelled) {
          clearTimeout(readyTimer)
          setIsReady(true)
        }
      }
    }
    init()

    return () => {
      cancelled = true
      clearTimeout(readyTimer)
    }
  }, [relayUrls])

  if (!isReady) {
    return null
  }

  return (
    <NormalFeed
      feedId={feedId}
      subRequests={[{ urls: relayUrls, filter: {} }]}
      areAlgoRelays={areAlgoRelays}
      showRelayCloseReason
    />
  )
}
