import client from '@/services/client.service'
import fayan from '@/services/fayan.service'
import { TProfile } from '@/types'
import { useEffect, useState } from 'react'

export function useSearchProfiles(search: string, limit: number) {
  const [isFetching, setIsFetching] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [profiles, setProfiles] = useState<TProfile[]>([])

  useEffect(() => {
    const trimmed = search.trim()
    if (!trimmed) {
      setProfiles([])
      setIsFetching(false)
      setError(null)
      return
    }

    let cancelled = false

    const mergeProfiles = (primary: TProfile[], secondary: TProfile[]) => {
      const seen = new Set<string>()
      const merged: TProfile[] = []
      for (const profile of primary) {
        if (seen.has(profile.pubkey)) continue
        seen.add(profile.pubkey)
        merged.push(profile)
        if (merged.length >= limit) return merged
      }
      for (const profile of secondary) {
        if (seen.has(profile.pubkey)) continue
        seen.add(profile.pubkey)
        merged.push(profile)
        if (merged.length >= limit) return merged
      }
      return merged
    }

    const fetchProfiles = async () => {
      setIsFetching(true)
      setError(null)
      setProfiles([])

      let localProfiles: TProfile[] = []
      try {
        localProfiles = await client.searchProfilesFromLocal(trimmed, limit)
        if (!cancelled && localProfiles.length > 0) {
          setProfiles(localProfiles.slice(0, limit))
        }
      } catch {
        // Local search is best-effort; remote search still runs below.
      }

      try {
        const remoteProfiles = await fayan.searchUsers(trimmed, limit)
        if (cancelled) return
        if (remoteProfiles.length > 0) {
          setProfiles(mergeProfiles(remoteProfiles, localProfiles))
        } else if (localProfiles.length === 0) {
          setProfiles([])
        }
      } catch (err) {
        if (!cancelled) {
          setError(err as Error)
        }
      } finally {
        if (!cancelled) {
          setIsFetching(false)
        }
      }
    }

    fetchProfiles()
    return () => {
      cancelled = true
    }
  }, [search, limit])

  return { isFetching, error, profiles }
}
