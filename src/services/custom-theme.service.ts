import { BIG_RELAY_URLS, ExtendedKind } from '@/constants'
import {
  parseCustomThemeEvent,
  parseThemeImportQuery
} from '@/lib/custom-theme'
import { mergeRelayUrls } from '@/lib/relay'
import { isWebsocketUrl, normalizeUrl } from '@/lib/url'
import { TCustomTheme } from '@/types'
import { Event as NEvent, Filter } from 'nostr-tools'
import client from './client.service'

const THEME_FALLBACK_RELAYS = mergeRelayUrls(BIG_RELAY_URLS, ['wss://relay.ditto.pub/'])

function normalizeRelayHints(urls: string[]): string[] {
  return urls.filter(Boolean).map(normalizeUrl).filter(isWebsocketUrl)
}

function dedupeLatestEvents(events: NEvent[]): NEvent[] {
  const latest = new Map<string, NEvent>()
  for (const event of events) {
    const dTag =
      event.kind === ExtendedKind.THEME_DEFINITION
        ? (event.tags.find((tag) => tag[0] === 'd')?.[1] ?? '')
        : ''
    const key = `${event.kind}:${event.pubkey}:${dTag}`
    const prev = latest.get(key)
    if (!prev || event.created_at > prev.created_at) {
      latest.set(key, event)
    }
  }
  return Array.from(latest.values())
}

class CustomThemeService {
  static instance: CustomThemeService

  constructor() {
    if (!CustomThemeService.instance) {
      CustomThemeService.instance = this
    }
    return CustomThemeService.instance
  }

  private async resolveAuthorRelays(pubkey: string, extraRelays: string[] = []): Promise<string[]> {
    let writeRelays: string[] = []
    try {
      const relayList = await client.fetchRelayList(pubkey)
      writeRelays = relayList.write
    } catch {
      // Fall back to default/hint relays if relay list lookup fails.
    }
    return mergeRelayUrls(
      normalizeRelayHints(extraRelays),
      normalizeRelayHints(writeRelays),
      THEME_FALLBACK_RELAYS
    ).slice(0, 8)
  }

  async fetchUserThemes(
    pubkey: string,
    extraRelays: string[] = []
  ): Promise<{
    activeTheme: TCustomTheme | null
    savedThemes: TCustomTheme[]
  }> {
    const relays = await this.resolveAuthorRelays(pubkey, extraRelays)
    const filters: Filter[] = [
      {
        kinds: [ExtendedKind.ACTIVE_THEME],
        authors: [pubkey],
        limit: 1
      },
      {
        kinds: [ExtendedKind.THEME_DEFINITION],
        authors: [pubkey],
        limit: 50
      }
    ]

    const events = await client.fetchEvents(relays, filters)
    const deduped = dedupeLatestEvents(events)

    let activeTheme: TCustomTheme | null = null
    const savedThemes: TCustomTheme[] = []

    for (const event of deduped) {
      const parsed = parseCustomThemeEvent(event)
      if (!parsed) continue
      if (event.kind === ExtendedKind.ACTIVE_THEME) {
        if (!activeTheme || parsed.updatedAt > activeTheme.updatedAt) {
          activeTheme = parsed
        }
      } else if (event.kind === ExtendedKind.THEME_DEFINITION) {
        savedThemes.push(parsed)
      }
    }

    savedThemes.sort((a, b) => b.updatedAt - a.updatedAt)
    return { activeTheme, savedThemes }
  }

  async fetchThemeByNaddr(params: {
    pubkey: string
    kind: number
    identifier: string
    relays?: string[]
  }): Promise<TCustomTheme | null> {
    const relays = await this.resolveAuthorRelays(params.pubkey, params.relays)
    const filter: Filter =
      params.kind === ExtendedKind.THEME_DEFINITION && params.identifier
        ? {
            kinds: [ExtendedKind.THEME_DEFINITION],
            authors: [params.pubkey],
            '#d': [params.identifier],
            limit: 1
          }
        : {
            kinds: [params.kind],
            authors: [params.pubkey],
            limit: 1
          }

    const events = await client.fetchEvents(relays, filter)
    const latest = dedupeLatestEvents(events).sort((a, b) => b.created_at - a.created_at)[0]
    return latest ? parseCustomThemeEvent(latest) : null
  }

  async importThemesFromQuery(rawInput: string): Promise<{
    pubkey: string
    primaryTheme: TCustomTheme | null
    authorThemes: TCustomTheme[]
  } | null> {
    const target = parseThemeImportQuery(rawInput)
    if (!target) return null

    if (target.type === 'naddr') {
      const [primaryTheme, { activeTheme, savedThemes }] = await Promise.all([
        this.fetchThemeByNaddr(target),
        this.fetchUserThemes(target.pubkey, target.relays)
      ])
      const resolvedPrimary = primaryTheme ?? (target.kind === ExtendedKind.ACTIVE_THEME ? activeTheme : null)
      const authorThemes = savedThemes.filter((theme) => theme.id !== resolvedPrimary?.id)
      return {
        pubkey: target.pubkey,
        primaryTheme: resolvedPrimary,
        authorThemes
      }
    }

    const { activeTheme, savedThemes } = await this.fetchUserThemes(target.pubkey, target.relays)
    return {
      pubkey: target.pubkey,
      primaryTheme: activeTheme ?? savedThemes[0] ?? null,
      authorThemes: activeTheme
        ? savedThemes
        : savedThemes.slice(1)
    }
  }
}

const instance = new CustomThemeService()
export default instance
