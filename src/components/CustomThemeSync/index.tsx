import { useNostr } from '@/providers/NostrProvider'
import { useTheme } from '@/providers/ThemeProvider'
import customThemeService from '@/services/custom-theme.service'
import { useEffect, useRef } from 'react'

export default function CustomThemeSync() {
  const { pubkey, relayList } = useNostr()
  const { mergeRemoteCustomThemes } = useTheme()
  const syncedPubkeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!pubkey) {
      syncedPubkeyRef.current = null
      return
    }
    if (syncedPubkeyRef.current === pubkey) return
    syncedPubkeyRef.current = pubkey

    let cancelled = false
    const extraRelays = relayList?.write ?? []

    void customThemeService
      .fetchUserThemes(pubkey, extraRelays)
      .then(({ activeTheme, savedThemes }) => {
        if (cancelled) return
        if (savedThemes.length > 0 || activeTheme) {
          mergeRemoteCustomThemes(savedThemes, activeTheme)
        }
      })
      .catch((error) => {
        console.error('[CustomThemeSync] Failed to sync custom themes from Nostr:', error)
      })

    return () => {
      cancelled = true
    }
  }, [pubkey, relayList, mergeRemoteCustomThemes])

  return null
}
