import NormalFeed from '@/components/NormalFeed'
import { Button } from '@/components/ui/button'
import { SPECIAL_FEED_ID } from '@/constants'
import { getPubkeysFromPTags } from '@/lib/tag'
import { usePrimaryPage } from '@/PageManager'
import { useFollowList } from '@/providers/FollowListProvider'
import { useNostr } from '@/providers/NostrProvider'
import client from '@/services/client.service'
import indexedDb from '@/services/indexed-db.service'
import { TFeedSubRequest } from '@/types'
import { Search, UserPlus } from 'lucide-react'
import { kinds } from 'nostr-tools'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

const FOLLOW_LIST_HYDRATE_WAIT_MS = 1_500
const OUTBOX_UPGRADE_DELAY_MS = 1_500

export default function FollowingFeed() {
  const { t } = useTranslation()
  const { pubkey, relayList } = useNostr()
  const { followingSet } = useFollowList()
  const { navigate } = usePrimaryPage()
  const [subRequests, setSubRequests] = useState<TFeedSubRequest[]>([])
  const [hasFollowings, setHasFollowings] = useState<boolean | null>(null)
  const [refreshCount, setRefreshCount] = useState(0)
  const [pendingOutboxUpgrade, setPendingOutboxUpgrade] = useState<{
    pubkey: string
    authors: string[]
    refreshCount: number
  } | null>(null)
  const initializedPubkeyRef = useRef<string | null>(null)
  const relayListRef = useRef(relayList)
  relayListRef.current = relayList

  useEffect(() => {
    if (initializedPubkeyRef.current === pubkey) return

    let cancelled = false

    async function init() {
      if (!pubkey) {
        initializedPubkeyRef.current = null
        setSubRequests([])
        setHasFollowings(null)
        setPendingOutboxUpgrade(null)
        return
      }

      let followings: string[]
      if (followingSet.size > 0 && refreshCount === 0) {
        followings = Array.from(followingSet)
      } else if (refreshCount === 0) {
        const cachedFollowList = await indexedDb.getReplaceableEvent(pubkey, kinds.Contacts)
        if (cancelled) return
        if (cachedFollowList) {
          followings = getPubkeysFromPTags(cachedFollowList.tags)
        } else {
          // Give NostrProvider's account bootstrap a moment to populate followingSet
          // before issuing a duplicate follow-list network query.
          await new Promise((resolve) => setTimeout(resolve, FOLLOW_LIST_HYDRATE_WAIT_MS))
          if (cancelled) return
          followings = await client.fetchFollowings(pubkey)
        }
      } else {
        followings = await client.fetchFollowings(pubkey)
      }
      if (cancelled) return

      setHasFollowings(followings.length > 0)
      const authors = [pubkey, ...followings]
      const { subRequests: nextSubRequests, isBootstrap } =
        await client.generateCachedSubRequestsForPubkeys(
          authors,
          pubkey,
          relayListRef.current?.read
        )
      if (cancelled) return

      setSubRequests(nextSubRequests)

      if (followings.length) {
        initializedPubkeyRef.current = pubkey
        if (isBootstrap) {
          setPendingOutboxUpgrade({ pubkey, authors, refreshCount })
        } else {
          setPendingOutboxUpgrade(null)
        }
      } else {
        setPendingOutboxUpgrade(null)
      }
    }

    init()
    return () => {
      cancelled = true
    }
  }, [pubkey, followingSet, refreshCount])

  useEffect(() => {
    if (!pendingOutboxUpgrade) return

    let cancelled = false
    const { pubkey: targetPubkey, authors } = pendingOutboxUpgrade
    const timer = setTimeout(async () => {
      try {
        const fullSubRequests = await client.generateSubRequestsForPubkeys(authors, targetPubkey)
        if (cancelled) return
        if (fullSubRequests.length > 0) {
          setSubRequests(fullSubRequests)
        }
      } catch {
        // Keep bootstrap sub-requests active if outbox discovery fails
      } finally {
        if (!cancelled) {
          setPendingOutboxUpgrade(null)
        }
      }
    }, OUTBOX_UPGRADE_DELAY_MS)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [pendingOutboxUpgrade])

  // Show empty state when user has no followings
  if (hasFollowings === false && subRequests.length > 0) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <UserPlus size={64} className="text-muted-foreground mb-4" strokeWidth={1.5} />
        <h2 className="mb-2 text-2xl font-semibold">{t('Welcome to Jumble!')}</h2>
        <p className="text-muted-foreground mb-6 max-w-md">
          {t(
            'Your feed is empty because you are not following anyone yet. Start by exploring interesting content and following users you like!'
          )}
        </p>
        <div className="flex w-full max-w-md flex-col gap-3 sm:flex-row">
          <Button size="lg" onClick={() => navigate('search')} className="w-full">
            <Search className="size-5" />
            {t('Explore')}
          </Button>
          <Button size="lg" variant="outline" onClick={() => navigate('search')} className="w-full">
            <Search className="size-5" />
            {t('Search Users')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <NormalFeed
      key={pubkey ?? 'anon'}
      feedId={SPECIAL_FEED_ID.FOLLOWING}
      subRequests={subRequests}
      onRefresh={() => {
        initializedPubkeyRef.current = null
        setPendingOutboxUpgrade(null)
        setRefreshCount((count) => count + 1)
      }}
      isPubkeyFeed
      mergeOnSubRequestsChange
    />
  )
}
