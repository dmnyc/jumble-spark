import { Event, kinds, nip19 } from 'nostr-tools'
import { isValidPubkey } from './pubkey'
import { generateBech32IdFromATag, generateBech32IdFromETag } from './tag'

// Code and URLs are matched first so a `#[n]` inside them is left alone.
const LEGACY_MENTION_REGEX = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/\S+|#\[(\d+)\]/g
const HEX_ID_REGEX = /^[0-9a-f]{64}$/
const COORDINATE_REGEX = /^\d+:[0-9a-f]{64}:/

function getReferenceFromTag(tag?: string[]) {
  if (!tag?.[1]) return undefined
  const [name, value] = tag
  if (name === 'p' && isValidPubkey(value)) return nip19.npubEncode(value)
  if (name === 'e' && HEX_ID_REGEX.test(value)) return generateBech32IdFromETag(tag)
  if (name === 'a' && COORDINATE_REGEX.test(value)) return generateBech32IdFromATag(tag)
  return undefined
}

/**
 * Early text notes reference their tags by position: `#[0]` stands for the
 * first tag (NIP-08, since replaced by NIP-27). Rewrite those to `nostr:`
 * references so everything downstream treats them like any other reference.
 * A `#[n]` that doesn't point at a usable p, e or a tag stays as written.
 */
export function resolveLegacyMentions(
  event: Pick<Event, 'kind' | 'tags' | 'content'>,
  content = event.content
) {
  if (event.kind !== kinds.ShortTextNote || !content.includes('#[')) return content

  return content.replace(
    LEGACY_MENTION_REGEX,
    (match: string, index: string | undefined, offset: number) => {
      if (index === undefined) return match
      const reference = getReferenceFromTag(event.tags[Number(index)])
      if (!reference) return match
      // Keep text that directly follows from being read as part of the bech32 id.
      const next = content[offset + match.length] ?? ''
      return `nostr:${reference}${/[a-z0-9]/i.test(next) ? ' ' : ''}`
    }
  )
}
