import { Event, kinds, nip19 } from 'nostr-tools'
import { describe, expect, it } from 'vitest'
import { EmbeddedEventParser, EmbeddedMentionParser, parseContent } from './content-parser'
import { getEmbeddedPubkeys, getParentETag, getRootETag } from './event-core'
import { resolveLegacyMentions } from './legacy-mention'

const PUBKEY = '5e7ae588d7d11eac4c25906e6da807e68c6498f49a38e4692be5a089616ceb18'
const EVENT_ID = 'dc0685a5b90eebbc473d19123550c032c3af596cfcec62927a7c70add5fc8c04'
const PARENT_ID = '7fd90ec570222b2503221cac2688d3f6fa57fbcd1a6621f706d30cfb569b2344'
const RELAY = 'wss://relay.example.com'
const npub = nip19.npubEncode(PUBKEY)

let nextId = 1
// Embedded references are cached by event id, so every event needs its own.
const note = (content: string, tags: string[][], kind: number = kinds.ShortTextNote): Event => ({
  id: (nextId++).toString(16).padStart(64, '0'),
  pubkey: '8633073b8567da97ad119fedd9716154aa283234cbb7d28d5131daa077d1cf7a',
  created_at: 1681378900,
  kind,
  tags,
  content,
  sig: ''
})

describe('resolveLegacyMentions', () => {
  it('resolves a profile mention from an early note', () => {
    const event = note('#[0] Verifying My Public Key: "diacone_frost"', [['p', PUBKEY]])
    const nodes = parseContent(resolveLegacyMentions(event), [
      EmbeddedEventParser,
      EmbeddedMentionParser
    ])
    expect(nodes).toEqual([
      { type: 'mention', data: `nostr:${npub}` },
      { type: 'text', data: ' Verifying My Public Key: "diacone_frost"' }
    ])
  })

  it('resolves e and a tags by their position', () => {
    const event = note('#[1] and #[2]', [
      ['p', PUBKEY],
      ['e', EVENT_ID, RELAY],
      ['a', `30023:${PUBKEY}:my:article`]
    ])
    const [first, second] = resolveLegacyMentions(event).split(' and ')
    expect(nip19.decode(first.slice(6)).data).toMatchObject({ id: EVENT_ID, relays: [RELAY] })
    expect(nip19.decode(second.slice(6)).data).toMatchObject({
      kind: 30023,
      pubkey: PUBKEY,
      identifier: 'my:article'
    })
  })

  it.each([
    ['an index out of range', '#[4]', [['p', PUBKEY]]],
    ['an unsupported tag', '#[0]', [['t', 'nostr']]],
    ['an invalid pubkey', '#[0]', [['p', 'nope']]],
    ['an invalid event id', '#[0]', [['e', 'abcd']]],
    ['an invalid coordinate', '#[0]', [['a', 'nope']]],
    ['inline code', 'use `#[0]` here', [['p', PUBKEY]]],
    ['a code block', '```\n#[0]\n```', [['p', PUBKEY]]],
    ['a URL', 'https://example.com/#[0]', [['p', PUBKEY]]]
  ])('leaves %s as written', (_, content, tags) => {
    expect(resolveLegacyMentions(note(content, tags))).toBe(content)
  })

  it('only applies to text notes', () => {
    expect(resolveLegacyMentions(note('#[0]', [['p', PUBKEY]], kinds.Highlights))).toBe('#[0]')
  })

  it('keeps following text out of the reference', () => {
    const event = note('#[0]abc, #[0]!', [['e', EVENT_ID]])
    const nevent = nip19.neventEncode({ id: EVENT_ID })
    expect(resolveLegacyMentions(event)).toBe(`nostr:${nevent} abc, nostr:${nevent}!`)
  })

  it('resolves translated content against the original tags', () => {
    expect(resolveLegacyMentions(note('#[0] hello', [['p', PUBKEY]]), '#[0] hola')).toBe(
      `nostr:${npub} hola`
    )
  })
})

describe('legacy mentions in event relationships', () => {
  it('does not treat a quoted note as the reply parent or root', () => {
    const event = note('look at #[0]', [['e', EVENT_ID]])
    expect(getParentETag(event)).toBeUndefined()
    expect(getRootETag(event)).toBeUndefined()
  })

  it('still finds the parent of a reply that also quotes a note', () => {
    const event = note('see #[1]', [
      ['e', PARENT_ID],
      ['e', EVENT_ID]
    ])
    expect(getParentETag(event)?.[1]).toBe(PARENT_ID)
  })

  it('counts a legacy profile mention as an embedded pubkey', () => {
    expect(getEmbeddedPubkeys(note('hi #[0]', [['p', PUBKEY]]))).toEqual([PUBKEY])
  })
})
