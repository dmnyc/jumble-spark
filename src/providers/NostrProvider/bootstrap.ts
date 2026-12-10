import { ApplicationDataKey, ExtendedKind } from '@/constants'
import { getReplaceableEventIdentifier } from '@/lib/event'
import { getRelayListFromEvent } from '@/lib/event-metadata'
import { normalizeUrl } from '@/lib/url'
import { TRelayList } from '@/types'
import { Event, Filter, kinds } from 'nostr-tools'

const NOTIFICATIONS_SEEN_AT_KEY = `application:${ApplicationDataKey.NOTIFICATIONS_SEEN_AT}`
const DEFAULT_DEFERRED_ENCRYPTED_APPLY_DELAY_MS = 1000

export const ACCOUNT_BOOTSTRAP_KINDS = [
  kinds.RelayList,
  kinds.Metadata,
  kinds.Contacts,
  kinds.Mutelist,
  kinds.BookmarkList,
  ExtendedKind.NIP_CD_INSTALLED_COMMANDS,
  ExtendedKind.FAVORITE_RELAYS,
  ExtendedKind.BLOSSOM_SERVER_LIST,
  kinds.UserEmojiList,
  kinds.Pinlist,
  ExtendedKind.PINNED_USERS
]

const ACCOUNT_BOOTSTRAP_KIND_SET = new Set<number>(ACCOUNT_BOOTSTRAP_KINDS)

export function getAccountBootstrapFilters(pubkey: string): Filter[] {
  return [
    {
      kinds: ACCOUNT_BOOTSTRAP_KINDS,
      authors: [pubkey]
    },
    {
      kinds: [kinds.Application],
      authors: [pubkey],
      '#d': [ApplicationDataKey.NOTIFICATIONS_SEEN_AT]
    }
  ]
}

export type TStoredAccountEvents = {
  relayList?: Event | null
  profile?: Event | null
  followList?: Event | null
  muteList?: Event | null
  bookmarkList?: Event | null
  installedCommands?: Event | null
  favoriteRelays?: Event | null
  userEmojiList?: Event | null
  pinList?: Event | null
  pinnedUsers?: Event | null
}

export type TBootstrapFetchEvents = (
  urls: string[],
  filter: Filter | Filter[],
  options?: {
    onevent?: (evt: Event) => void
    signal?: AbortSignal
  }
) => Promise<Event[]>

export type TBootstrapAccountOptions = {
  pubkey: string
  defaultRelays: string[]
  filterOutOnionRelays: boolean
  storedEvents: TStoredAccountEvents
  storedNotificationsSeenAt: number
  signal: AbortSignal
  fetchEvents: TBootstrapFetchEvents
  deferredEncryptedApplyDelayMs?: number
  onRelayList: (event: Event | undefined, relayList: TRelayList) => void | Promise<void>
  onInitialRelayListReady?: (relayList: TRelayList) => void | Promise<void>
  onProfile: (event: Event) => void | Promise<void>
  onFallbackProfile: () => void
  onFollowList: (event: Event) => void | Promise<void>
  onMuteList: (event: Event) => void | Promise<void>
  onBookmarkList: (event: Event) => void | Promise<void>
  onInstalledCommands?: (event: Event) => void | Promise<void>
  onFavoriteRelays: (event: Event) => void | Promise<void>
  onBlossomServerList: (event: Event) => void | Promise<void>
  onUserEmojiList: (event: Event) => void | Promise<void>
  onPinList: (event: Event) => void | Promise<void>
  onPinnedUsers: (event: Event) => void | Promise<void>
  onNotificationsSeenAt: (seenAt: number) => void
}

function addUnqueriedRelays(urls: string[], queriedRelaySet: Set<string>): string[] {
  const fresh: string[] = []
  for (const rawUrl of urls) {
    const normalized = normalizeUrl(rawUrl)
    if (!normalized || queriedRelaySet.has(normalized)) continue
    queriedRelaySet.add(normalized)
    fresh.push(normalized)
  }
  return fresh
}

function safeInvoke(fn: () => void | Promise<void>) {
  try {
    const result = fn()
    if (result && typeof (result as Promise<void>).catch === 'function') {
      ;(result as Promise<void>).catch((error) => {
        console.error('[NostrProvider] Bootstrap callback failed:', error)
      })
    }
  } catch (error) {
    console.error('[NostrProvider] Bootstrap callback failed:', error)
  }
}

export async function bootstrapAccount(options: TBootstrapAccountOptions): Promise<void> {
  const {
    pubkey,
    defaultRelays,
    filterOutOnionRelays,
    storedEvents,
    storedNotificationsSeenAt,
    signal,
    fetchEvents,
    deferredEncryptedApplyDelayMs = DEFAULT_DEFERRED_ENCRYPTED_APPLY_DELAY_MS,
    onRelayList,
    onInitialRelayListReady,
    onProfile,
    onFallbackProfile,
    onFollowList,
    onMuteList,
    onBookmarkList,
    onInstalledCommands,
    onFavoriteRelays,
    onBlossomServerList,
    onUserEmojiList,
    onPinList,
    onPinnedUsers,
    onNotificationsSeenAt
  } = options

  if (signal.aborted) return

  const latestByKey = new Map<string, Event>()
  const seedStored = (kind: number, event?: Event | null) => {
    if (event) {
      latestByKey.set(String(kind), event)
    }
  }
  seedStored(kinds.RelayList, storedEvents.relayList)
  seedStored(kinds.Metadata, storedEvents.profile)
  seedStored(kinds.Contacts, storedEvents.followList)
  seedStored(kinds.Mutelist, storedEvents.muteList)
  seedStored(kinds.BookmarkList, storedEvents.bookmarkList)
  seedStored(ExtendedKind.NIP_CD_INSTALLED_COMMANDS, storedEvents.installedCommands)
  seedStored(ExtendedKind.FAVORITE_RELAYS, storedEvents.favoriteRelays)
  seedStored(kinds.UserEmojiList, storedEvents.userEmojiList)
  seedStored(kinds.Pinlist, storedEvents.pinList)
  seedStored(ExtendedKind.PINNED_USERS, storedEvents.pinnedUsers)

  const queriedRelaySet = new Set<string>()
  const pendingFetches = new Set<Promise<void>>()
  const filters = getAccountBootstrapFilters(pubkey)

  let initialRelayListReadyFired = false
  let latestNotificationsSeenAt = storedNotificationsSeenAt
  let hasEmittedNotificationsSeenAt = false

  // Defer encrypted mute/pinned lists briefly so fast write relays can supersede
  // stale copies before triggering NIP-04/NIP-44 signer decrypt or migration.
  const pendingDeferred = new Map<string, Event>()
  const deferredTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const flushedDeferredKeys = new Set<string>()

  const applyDeferredEvent = (key: string, event: Event) => {
    if (key === String(kinds.Mutelist)) {
      safeInvoke(() => onMuteList(event))
    } else if (key === String(ExtendedKind.PINNED_USERS)) {
      safeInvoke(() => onPinnedUsers(event))
    }
  }

  const clearDeferredTimer = (key: string) => {
    const timer = deferredTimers.get(key)
    if (timer !== undefined) {
      clearTimeout(timer)
      deferredTimers.delete(key)
    }
  }

  const flushDeferredKey = (key: string) => {
    clearDeferredTimer(key)
    const event = pendingDeferred.get(key)
    pendingDeferred.delete(key)
    flushedDeferredKeys.add(key)
    if (!event || signal.aborted) return
    applyDeferredEvent(key, event)
  }

  const clearAllDeferred = () => {
    deferredTimers.forEach((timer) => clearTimeout(timer))
    deferredTimers.clear()
    pendingDeferred.clear()
  }

  const handleAbort = () => {
    clearAllDeferred()
  }
  signal.addEventListener('abort', handleAbort, { once: true })

  const handleEvent = (event: Event) => {
    if (signal.aborted || event.pubkey !== pubkey) return

    let key: string
    if (event.kind === kinds.Application) {
      if (getReplaceableEventIdentifier(event) !== ApplicationDataKey.NOTIFICATIONS_SEEN_AT) {
        return
      }
      key = NOTIFICATIONS_SEEN_AT_KEY
    } else if (ACCOUNT_BOOTSTRAP_KIND_SET.has(event.kind)) {
      key = String(event.kind)
    } else {
      return
    }

    const existing = latestByKey.get(key)
    if (existing && existing.created_at >= event.created_at) {
      return
    }
    latestByKey.set(key, event)

    if (key === NOTIFICATIONS_SEEN_AT_KEY) {
      if (event.created_at > latestNotificationsSeenAt || !hasEmittedNotificationsSeenAt) {
        latestNotificationsSeenAt = Math.max(latestNotificationsSeenAt, event.created_at)
        hasEmittedNotificationsSeenAt = true
        safeInvoke(() => onNotificationsSeenAt(latestNotificationsSeenAt))
      }
      return
    }

    switch (event.kind) {
      case kinds.RelayList: {
        const relayList = getRelayListFromEvent(event, filterOutOnionRelays)
        safeInvoke(() => onRelayList(event, relayList))
        if (!initialRelayListReadyFired) {
          initialRelayListReadyFired = true
          safeInvoke(() => onInitialRelayListReady?.(relayList))
        }
        const writeTargets = relayList.write.concat(defaultRelays).slice(0, 4)
        const newWriteRelays = addUnqueriedRelays(writeTargets, queriedRelaySet)
        if (newWriteRelays.length > 0) {
          launchFetch(newWriteRelays)
        }
        break
      }
      case kinds.Metadata:
        safeInvoke(() => onProfile(event))
        break
      case kinds.Contacts:
        safeInvoke(() => onFollowList(event))
        break
      case kinds.BookmarkList:
        safeInvoke(() => onBookmarkList(event))
        break
      case ExtendedKind.NIP_CD_INSTALLED_COMMANDS:
        safeInvoke(() => onInstalledCommands?.(event))
        break
      case ExtendedKind.FAVORITE_RELAYS:
        safeInvoke(() => onFavoriteRelays(event))
        break
      case ExtendedKind.BLOSSOM_SERVER_LIST:
        safeInvoke(() => onBlossomServerList(event))
        break
      case kinds.UserEmojiList:
        safeInvoke(() => onUserEmojiList(event))
        break
      case kinds.Pinlist:
        safeInvoke(() => onPinList(event))
        break
      case kinds.Mutelist:
      case ExtendedKind.PINNED_USERS: {
        if (
          !event.content ||
          deferredEncryptedApplyDelayMs <= 0 ||
          flushedDeferredKeys.has(key)
        ) {
          clearDeferredTimer(key)
          pendingDeferred.delete(key)
          applyDeferredEvent(key, event)
        } else {
          pendingDeferred.set(key, event)
          if (!deferredTimers.has(key)) {
            deferredTimers.set(
              key,
              setTimeout(() => flushDeferredKey(key), deferredEncryptedApplyDelayMs)
            )
          }
        }
        break
      }
    }
  }

  const launchFetch = (urls: string[]) => {
    if (signal.aborted || urls.length === 0) return

    const fetchPromise = fetchEvents(urls, filters, {
      onevent: handleEvent,
      signal
    })
      .then((events) => {
        if (signal.aborted) return
        events.forEach(handleEvent)
      })
      .catch((error) => {
        if (!signal.aborted) {
          console.error('[NostrProvider] Bootstrap fetch failed:', error)
        }
      })
      .finally(() => {
        pendingFetches.delete(fetchPromise)
      })

    pendingFetches.add(fetchPromise)
  }

  let initialRelayPool = defaultRelays
  if (storedEvents.relayList) {
    const storedRelayList = getRelayListFromEvent(storedEvents.relayList, filterOutOnionRelays)
    initialRelayListReadyFired = true
    safeInvoke(() => onInitialRelayListReady?.(storedRelayList))
    initialRelayPool = storedRelayList.write.slice(0, 4).concat(defaultRelays)
  }

  const initialRelays = addUnqueriedRelays(initialRelayPool, queriedRelaySet)
  launchFetch(initialRelays)

  while (pendingFetches.size > 0 && !signal.aborted) {
    await Promise.allSettled(Array.from(pendingFetches))
  }

  signal.removeEventListener('abort', handleAbort)

  if (signal.aborted) {
    clearAllDeferred()
    return
  }

  Array.from(pendingDeferred.keys()).forEach((key) => flushDeferredKey(key))

  if (!latestByKey.has(String(kinds.RelayList))) {
    const fallbackRelayList = getRelayListFromEvent(undefined, filterOutOnionRelays)
    safeInvoke(() => onRelayList(undefined, fallbackRelayList))
    if (!initialRelayListReadyFired) {
      initialRelayListReadyFired = true
      safeInvoke(() => onInitialRelayListReady?.(fallbackRelayList))
    }
  }

  if (!latestByKey.has(String(kinds.Metadata))) {
    safeInvoke(() => onFallbackProfile())
  }

  if (!hasEmittedNotificationsSeenAt) {
    hasEmittedNotificationsSeenAt = true
    safeInvoke(() => onNotificationsSeenAt(Math.max(0, latestNotificationsSeenAt)))
  }
}
