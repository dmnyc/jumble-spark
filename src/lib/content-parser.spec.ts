import { describe, expect, it } from 'vitest'
import { nip19 } from 'nostr-tools'
import {
  EmbeddedBareDomainParser,
  EmbeddedEmojiParser,
  EmbeddedEventParser,
  EmbeddedHashtagParser,
  EmbeddedLNInvoiceParser,
  EmbeddedLegacyEventParser,
  EmbeddedLegacyMentionParser,
  EmbeddedMentionParser,
  EmbeddedUrlParser,
  EmbeddedWebsocketUrlParser,
  parseContent
} from './content-parser'

const PUBKEY = 'ee6ea13ab9fe5c4a68eaf9b1a34fe014a66b40117c50ee2a614f4cda959b6e74'
const EVENT_ID = 'dc0685a5b90eebbc473d19123550c032c3af596cfcec62927a7c70add5fc8c04'
const npub = nip19.npubEncode(PUBKEY)
const nevent = nip19.neventEncode({ id: EVENT_ID })
const note = nip19.noteEncode(EVENT_ID)

// Mirrors the order used by the renderers: prefixed refs, then URLs, then bare.
const PARSERS = [
  EmbeddedEventParser,
  EmbeddedMentionParser,
  EmbeddedUrlParser,
  EmbeddedLegacyEventParser,
  EmbeddedLegacyMentionParser
]

const parse = (content: string) => parseContent(content, PARSERS)
const types = (content: string) => parse(content).map((n) => n.type)
const find = (content: string, type: string) => parse(content).find((n) => n.type === type)

describe('bare nostr references', () => {
  it('renders a bare npub as a mention', () => {
    expect(types(`gm ${npub}`)).toContain('mention')
  })

  it('renders a bare nevent as an event', () => {
    expect(types(`look at ${nevent}`)).toContain('event')
  })

  it('renders a bare note1 as an event', () => {
    expect(types(`look at ${note}`)).toContain('event')
  })

  it('normalizes bare refs to the prefixed form so rendering is identical', () => {
    expect(find(`gm ${npub}`, 'mention')?.data).toBe(`nostr:${npub}`)
    expect(find(`gm ${nevent}`, 'event')?.data).toBe(`nostr:${nevent}`)
  })

  it('still handles prefixed refs, without doubling the prefix', () => {
    expect(find(`gm nostr:${npub}`, 'mention')?.data).toBe(`nostr:${npub}`)
    expect(find(`gm nostr:${nevent}`, 'event')?.data).toBe(`nostr:${nevent}`)
  })

  it('keeps surrounding text intact', () => {
    const nodes = parse(`before ${npub} after`)
    expect(nodes.map((n) => n.type)).toEqual(['text', 'mention', 'text'])
    expect(nodes[0].data).toBe('before ')
    expect(nodes[2].data).toBe(' after')
  })
})

describe('references that belong to a URL are left alone', () => {
  it('does not carve an npub out of an absolute URL', () => {
    const url = `https://${npub}.blossom.band/image.png`
    expect(types(url)).not.toContain('mention')
    // A lone image URL is emitted as a single `images` node; the URL must survive whole.
    expect(find(url, 'images')?.data).toEqual([url])
  })

  it('does not carve an npub out of a scheme-less host', () => {
    const url = `${npub}.blossom.band/image.png`
    // Not a URL Jumble linkifies, but it must at least stay intact as text.
    expect(parse(url)).toEqual([{ type: 'text', data: url }])
  })

  it('does not treat a ref followed by a path as a reference', () => {
    expect(types(`${npub}/image.png`)).not.toContain('mention')
  })

  it('does not match a ref glued to a preceding token', () => {
    expect(types(`x${npub}`)).not.toContain('mention')
  })

  it('still matches a ref in brackets or quotes', () => {
    expect(types(`(${npub})`)).toContain('mention')
    expect(types(`"${nevent}"`)).toContain('event')
  })

  it('still matches a ref that ends a sentence', () => {
    expect(types(`gm ${npub}.`)).toContain('mention')
  })
})

describe('invalid bech32 is not treated as a reference', () => {
  it('ignores a malformed npub', () => {
    const bad = 'npub1' + 'q'.repeat(58)
    expect(types(`gm ${bad}`)).not.toContain('mention')
  })

  it('ignores a truncated ref', () => {
    expect(types(`gm ${npub.slice(0, 30)}`)).not.toContain('mention')
  })
})

describe('bare domains', () => {
  // The note renderer's order: the bare-domain parser runs last
  const NOTE_PARSERS = [
    EmbeddedEventParser,
    EmbeddedMentionParser,
    EmbeddedUrlParser,
    EmbeddedLNInvoiceParser,
    EmbeddedWebsocketUrlParser,
    EmbeddedLegacyEventParser,
    EmbeddedLegacyMentionParser,
    EmbeddedHashtagParser,
    EmbeddedEmojiParser,
    EmbeddedBareDomainParser
  ]
  const parseNote = (content: string) => parseContent(content, NOTE_PARSERS)
  const bareUrls = (content: string) =>
    parseNote(content)
      .filter((n) => n.type === 'bare-url')
      .map((n) => n.data)

  it('links a bare domain on any TLD, keeping the path', () => {
    expect(bareUrls('see jumble.social/notes for more')).toEqual(['jumble.social/notes'])
    expect(bareUrls('go to www.habla.news now')).toEqual(['www.habla.news'])
  })

  it('leaves explicit URLs to the URL parser', () => {
    const nodes = parseNote('see https://jumble.social/notes')
    expect(nodes.map((n) => n.type)).toEqual(['text', 'url'])
    expect(bareUrls('relay wss://relay.damus.io')).toEqual([])
  })

  it('needs a real TLD', () => {
    expect(bareUrls('bake at 350.degreesf')).toEqual([])
    expect(bareUrls('add 1.5 cups flour')).toEqual([])
    expect(bareUrls('see example.notatld')).toEqual([])
  })

  it('leaves trailing punctuation out of the link', () => {
    expect(bareUrls('see jumble.social, please')).toEqual(['jumble.social'])
  })

  it('links a bare domain next to a nostr reference without overlap', () => {
    const nodes = parseNote(`${npub} and jumble.social/notes`)
    expect(nodes.map((n) => n.type)).toEqual(['mention', 'text', 'bare-url'])
  })

  it('links a scheme-less blossom URL whole, without carving out the npub', () => {
    const url = `${npub}.blossom.band/img.png`
    expect(parseNote(url)).toEqual([{ type: 'bare-url', data: url }])
  })

  it('does not link emails', () => {
    expect(bareUrls('write to hello@jumble.social')).toEqual([])
  })
})

describe('BUD-10 blossom references', () => {
  // The note renderer's full parser order, including the bare-domain pass.
  const NOTE_PARSERS = [
    EmbeddedEventParser,
    EmbeddedMentionParser,
    EmbeddedUrlParser,
    EmbeddedLNInvoiceParser,
    EmbeddedWebsocketUrlParser,
    EmbeddedLegacyEventParser,
    EmbeddedLegacyMentionParser,
    EmbeddedHashtagParser,
    EmbeddedEmojiParser,
    EmbeddedBareDomainParser
  ]
  const parseNote = (content: string) => parseContent(content, NOTE_PARSERS)

  const FIELD_URI =
    'blossom:d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c.jpg' +
    '?xs=blossom.laantungir.net&xs=cdn.satellite.earth&xs=blossom.primal.net' +
    '&as=1ec454734dcbf6fe54901ce25c0c7c6bca5edd89443416761fadc321d38df139&sz=117475'

  it('renders a blossom image reference as one image node, query included', () => {
    const content = `photo incoming\n${FIELD_URI}`
    expect(parseNote(content)).toEqual([
      { type: 'text', data: 'photo incoming' },
      { type: 'images', data: [FIELD_URI] }
    ])
  })

  it('renders a blossom video reference as a media node', () => {
    const uri = `blossom:${'a'.repeat(64)}.mp4?xs=cdn.example.com`
    expect(parseNote(uri)).toEqual([{ type: 'media', data: uri }])
  })

  it('renders an ext-less blossom reference as a plain url node', () => {
    const uri = `blossom:${'a'.repeat(64)}`
    expect(parseNote(uri)).toEqual([{ type: 'url', data: uri }])
  })

  it('never linkifies the dotted server hints inside the URI', () => {
    const nodes = parseNote(`nice chair\n${FIELD_URI} enjoy`)
    expect(nodes.filter((n) => n.type === 'bare-url')).toEqual([])
    expect(nodes).toContainEqual({ type: 'images', data: [FIELD_URI] })
  })

  it('leaves ordinary prose containing blossom: untouched', () => {
    expect(parseNote('cherry blossom:beautiful')).toEqual([
      { type: 'text', data: 'cherry blossom:beautiful' }
    ])
    expect(parseNote('blossom:not-a-hash and blossom:123')).toEqual([
      { type: 'text', data: 'blossom:not-a-hash and blossom:123' }
    ])
    // 65 hex chars is not a valid SHA-256 hash
    const tooLong = `blossom:${'a'.repeat(65)}.jpg`
    expect(parseNote(tooLong)).toEqual([{ type: 'text', data: tooLong }])
  })

  it('handles trailing sentence punctuation and parentheses cleanly', () => {
    const uri = `blossom:${'a'.repeat(64)}.jpg`
    expect(parseNote(`See ${uri}.`)).toEqual([
      { type: 'text', data: 'See ' },
      { type: 'images', data: [uri] },
      { type: 'text', data: '.' }
    ])
    expect(parseNote(`(${uri})`)).toEqual([
      { type: 'text', data: '(' },
      { type: 'images', data: [uri] },
      { type: 'text', data: ')' }
    ])
  })
})
