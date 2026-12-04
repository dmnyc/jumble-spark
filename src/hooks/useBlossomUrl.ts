import { isBlossomUri } from '@/lib/blossom-uri'
import { isInsecureUrl } from '@/lib/url'
import { useUserPreferences } from '@/providers/UserPreferencesProvider'
import blossomService from '@/services/blossom.service'
import { useCallback, useEffect, useState } from 'react'

const FALLBACK_TIMEOUT_MS = 5000

function computeInitial(src: string, pubkey: string | undefined, allowInsecureConnection: boolean) {
  if (!allowInsecureConnection && isInsecureUrl(src)) {
    return { url: undefined, error: true }
  }
  if (isBlossomUri(src)) {
    return {
      url: blossomService.peekValidUrl(src, pubkey, allowInsecureConnection),
      error: false
    }
  }
  if (!pubkey) {
    return { url: src, error: false }
  }
  return {
    url: blossomService.peekValidUrl(src, pubkey, allowInsecureConnection) ?? src,
    error: false
  }
}

export function useBlossomUrl(src: string, pubkey?: string) {
  const { allowInsecureConnection } = useUserPreferences()
  const [{ url, error }, setState] = useState(() =>
    computeInitial(src, pubkey, allowInsecureConnection)
  )

  useEffect(() => {
    if (!allowInsecureConnection && isInsecureUrl(src)) {
      setState({ url: undefined, error: true })
      return
    }

    const blossomUri = isBlossomUri(src)

    // A BUD-10 `blossom:` URI resolves against its own server hints (and `as`
    // authors), so it needs the service even without a pubkey.
    if (!pubkey && !blossomUri) {
      setState({ url: src, error: false })
      return
    }

    const initial = computeInitial(src, pubkey, allowInsecureConnection)
    setState(initial)
    if (blossomUri && initial.url) {
      return
    }

    let cancelled = false
    // The 5s raw-src fallback only applies to http(s) URLs — browsers can never
    // load a raw `blossom:` URI, and the resolver manages its own timeout.
    const timer = blossomUri
      ? undefined
      : setTimeout(() => {
          if (cancelled) return
          setState({ url: src, error: false })
        }, FALLBACK_TIMEOUT_MS)

    blossomService
      .getValidUrl(src, pubkey, { allowInsecure: allowInsecureConnection })
      .then((validUrl) => {
        if (cancelled) return
        if (timer) clearTimeout(timer)
        if (blossomUri && isBlossomUri(validUrl)) {
          setState({ url: undefined, error: true })
          return
        }
        if (!allowInsecureConnection && isInsecureUrl(validUrl)) {
          setState({ url: undefined, error: true })
          return
        }
        setState({ url: validUrl, error: false })
      })
      .catch(() => {
        if (cancelled) return
        if (timer) clearTimeout(timer)
        if (blossomUri) {
          setState({ url: undefined, error: true })
        }
      })

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [src, pubkey, allowInsecureConnection])

  const handleError = useCallback(async () => {
    const nextUrl = await blossomService.tryNextUrl(src)
    if (nextUrl) {
      setState({ url: nextUrl, error: false })
    } else {
      setState((prev) => ({ url: prev.url, error: true }))
    }
  }, [src])

  const markSuccess = useCallback(() => {
    blossomService.markAsSuccess(src, url || src)
  }, [src, url])

  return { url, error, handleError, markSuccess }
}
