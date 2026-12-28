import dialogService from '@/services/dialog.service'
import { createFollowListDraftEvent } from '@/lib/draft-event'
import { getPubkeysFromPTags } from '@/lib/tag'
import indexedDb from '@/services/indexed-db.service'
import { compareLazarusVersions, readLazarusCurrent } from '@/services/lazarus/recovery'
import { Event, kinds } from 'nostr-tools'
import { createContext, useContext, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useNostr } from './NostrProvider'
import { formatError } from '@/lib/error'
import { toast } from 'sonner'

type TFollowListContext = {
  followingSet: Set<string>
  follow: (pubkey: string) => Promise<void>
  unfollow: (pubkey: string) => Promise<void>
}

const FollowListContext = createContext<TFollowListContext | undefined>(undefined)

export const useFollowList = () => {
  const context = useContext(FollowListContext)
  if (!context) {
    throw new Error('useFollowList must be used within a FollowListProvider')
  }
  return context
}

function hasFollow(tags: string[][], pubkey: string) {
  return tags.some(([tagName, tagValue]) => tagName === 'p' && tagValue === pubkey)
}

export function FollowListProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  const { pubkey: accountPubkey, followListEvent, publish, updateFollowListEvent } = useNostr()
  const currentAccountPubkey = useRef(accountPubkey)
  currentAccountPubkey.current = accountPubkey
  const followingSet = useMemo(
    () => new Set(followListEvent ? getPubkeysFromPTags(followListEvent.tags) : []),
    [followListEvent]
  )

  // Edits run one at a time: two quick follows would otherwise start from the
  // same list, and the later one would drop the earlier
  const editQueue = useRef<Promise<void>>(Promise.resolve())

  /**
   * Apply a change to the newest version of the list. A follow list is replaced
   * as a whole, so an edit built on this device's copy would undo whatever
   * another client has published since. `getTags` returns undefined when the
   * list already is as wanted.
   */
  const editFollowList = async (
    getTags: (current: Event | undefined) => Promise<string[][] | undefined>
  ) => {
    if (!accountPubkey) return
    const [answers, stored] = await Promise.all([
      readLazarusCurrent(kinds.Contacts, accountPubkey),
      indexedDb.getReplaceableEvent(accountPubkey, kinds.Contacts)
    ])
    if (!answers.some(({ answered }) => answered)) {
      throw new Error(
        t(
          'Could not reach your write relays to confirm the current version. Nothing was published.'
        )
      )
    }
    const current = [stored, ...answers.flatMap(({ events }) => events)]
      .filter((event) => !!event)
      .sort(compareLazarusVersions)[0]
    const tags = await getTags(current)
    if (currentAccountPubkey.current !== accountPubkey) return
    if (!tags) {
      if (current) await updateFollowListEvent(current)
      return
    }

    const draft = createFollowListDraftEvent(tags, current?.content)
    // Relays keep the newer version, so the edit must be dated after its base
    if (current) draft.created_at = Math.max(draft.created_at, current.created_at + 1)
    const newFollowListEvent = await publish(draft)
    if (newFollowListEvent.pubkey !== accountPubkey) return
    await updateFollowListEvent(newFollowListEvent)
  }

  const queueEdit = (
    action: 'follow' | 'unfollow',
    getTags: (current: Event | undefined) => Promise<string[][] | undefined>
  ) => {
    const edit = editQueue.current.then(async () => {
      // The account changed while this edit waited its turn
      if (currentAccountPubkey.current !== accountPubkey) return
      try {
        await editFollowList(getTags)
      } catch (error) {
        formatError(error).forEach((err) => {
          toast.error(`Failed to ${action}: ${err}`, { duration: 10_000 })
        })
      }
    })
    editQueue.current = edit
    return edit
  }

  const follow = (pubkey: string) =>
    queueEdit('follow', async (current) => {
      if (!current && !(await dialogService.confirm(t('FollowListNotFoundConfirmation')))) return
      const tags = current?.tags ?? []
      return hasFollow(tags, pubkey) ? undefined : [...tags, ['p', pubkey]]
    })

  const unfollow = (pubkey: string) =>
    queueEdit('unfollow', async (current) =>
      current && hasFollow(current.tags, pubkey)
        ? current.tags.filter(([tagName, tagValue]) => tagName !== 'p' || tagValue !== pubkey)
        : undefined
    )

  return (
    <FollowListContext.Provider
      value={{
        followingSet,
        follow,
        unfollow
      }}
    >
      {children}
    </FollowListContext.Provider>
  )
}
