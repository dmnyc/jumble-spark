import { ExtendedKind } from '@/constants'
import { Event as NEvent, nip19 } from 'nostr-tools'
import { describe, expect, it } from 'vitest'
import {
  buildFontFaceCss,
  createCustomThemeDraftEvent,
  deriveCustomThemeVariables,
  encodeCustomThemeNaddr,
  getContrastRatio,
  hexToHslString,
  isDarkColor,
  mergeCustomThemeLists,
  normalizeHexColor,
  parseCustomThemeEvent,
  parseThemeImportQuery,
  sanitizeFontFamily,
  sanitizeThemeAssetUrl
} from './custom-theme'

const SPEAKEASY_PUBKEY = 'c746ff60a2bd93e9da577e94c3e9e8964e34e99edc6177b56b4d0c40b989abbd'
const SPEAKEASY_NADDR =
  'naddr1qvzqqqzp0upzp36xlas290vna8d9wl55c05739jwxn5eahrpw76kkngvgzucn2aaqqqqk2ynmj'

const SPEAKEASY_EVENT: NEvent = {
  id: '37a37e58875b44643f59978767fd85a066740826f2b91822b2cc88d7c58dc940',
  pubkey: SPEAKEASY_PUBKEY,
  created_at: 1790897187,
  kind: ExtendedKind.ACTIVE_THEME,
  tags: [
    ['c', '#0a0118', 'background'],
    ['c', '#f1e8f8', 'text'],
    ['c', '#cba14e', 'primary'],
    [
      'f',
      'Manrope',
      'https://cdn.jsdelivr.net/fontsource/fonts/manrope:vf@latest/latin-wght-normal.woff2',
      'body'
    ],
    [
      'f',
      'Playfair Display',
      'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display:vf@latest/latin-wght-normal.woff2',
      'title'
    ],
    [
      'bg',
      'url https://i.nostr.build/goFUYphYjVTZnUNP8Bz6Sq.jpg',
      'mode cover',
      'm image/jpeg',
      'dim 2560x1440'
    ],
    ['alt', 'Active profile theme'],
    ['title', 'Sidecar · Speakeasy'],
    ['published_at', '1790897187']
  ],
  content: '',
  sig: '0'.repeat(128)
}

describe('custom-theme utilities', () => {
  it('normalizes 3-digit and 6-digit hex colors and rejects invalid values', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc')
    expect(normalizeHexColor(' #0A0118 ')).toBe('#0a0118')
    expect(normalizeHexColor('not-a-color')).toBeNull()
    expect(normalizeHexColor('#12345')).toBeNull()
  })

  it('converts hex to HSL token format and detects dark/light polarity', () => {
    expect(hexToHslString('#ffffff')).toBe('0 0% 100%')
    expect(hexToHslString('#000000')).toBe('0 0% 0%')
    expect(isDarkColor('#0a0118')).toBe(true)
    expect(isDarkColor('#f8f5ef')).toBe(false)
    expect(getContrastRatio('#0a0118', '#f1e8f8')).toBeGreaterThan(14)
  })

  it('sanitizes font family names and asset URLs against CSS injection', () => {
    expect(sanitizeFontFamily('Playfair Display"; background: url(evil)')).toBe(
      'Playfair Display background: url(evil)'
    )
    expect(sanitizeThemeAssetUrl('https://cdn.jsdelivr.net/font.woff2')).toBe(
      'https://cdn.jsdelivr.net/font.woff2'
    )
    expect(sanitizeThemeAssetUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeThemeAssetUrl('http://insecure.example/bg.jpg')).toBeNull()
    expect(sanitizeThemeAssetUrl('https://example.com/a");body{color:red}')).toBeNull()
  })

  it('parses Ditto/Sidecar kind:16767 active theme events', () => {
    const parsed = parseCustomThemeEvent(SPEAKEASY_EVENT)
    expect(parsed).toEqual({
      id: `profile-${SPEAKEASY_PUBKEY.slice(0, 12)}`,
      title: 'Sidecar · Speakeasy',
      colors: {
        background: '#0a0118',
        text: '#f1e8f8',
        primary: '#cba14e'
      },
      fonts: {
        body: {
          family: 'Manrope',
          url: 'https://cdn.jsdelivr.net/fontsource/fonts/manrope:vf@latest/latin-wght-normal.woff2'
        },
        title: {
          family: 'Playfair Display',
          url: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display:vf@latest/latin-wght-normal.woff2'
        }
      },
      backgroundImage: {
        url: 'https://i.nostr.build/goFUYphYjVTZnUNP8Bz6Sq.jpg',
        mode: 'cover',
        mimeType: 'image/jpeg',
        dimensions: '2560x1440'
      },
      sourcePubkey: SPEAKEASY_PUBKEY,
      sourceKind: ExtendedKind.ACTIVE_THEME,
      eventId: SPEAKEASY_EVENT.id,
      updatedAt: 1790897187
    })
  })

  it('parses kind:36767 addressable themes with d tag and round-trips draft events', () => {
    const parsed = parseCustomThemeEvent({
      ...SPEAKEASY_EVENT,
      kind: ExtendedKind.THEME_DEFINITION,
      tags: [['d', 'sidecar-speakeasy'], ...SPEAKEASY_EVENT.tags]
    })!

    expect(parsed.id).toBe('sidecar-speakeasy')
    expect(parsed.dTag).toBe('sidecar-speakeasy')

    const draft36767 = createCustomThemeDraftEvent(parsed, ExtendedKind.THEME_DEFINITION)
    expect(draft36767.kind).toBe(36767)
    expect(draft36767.tags).toContainEqual(['d', 'sidecar-speakeasy'])
    expect(draft36767.tags).toContainEqual(['c', '#0a0118', 'background'])
    expect(draft36767.tags).toContainEqual(['c', '#f1e8f8', 'text'])
    expect(draft36767.tags).toContainEqual(['c', '#cba14e', 'primary'])
    expect(draft36767.tags).toContainEqual(['title', 'Sidecar · Speakeasy'])
    expect(draft36767.tags).toContainEqual([
      'bg',
      'url https://i.nostr.build/goFUYphYjVTZnUNP8Bz6Sq.jpg',
      'mode cover',
      'm image/jpeg',
      'dim 2560x1440'
    ])

    const draft16767 = createCustomThemeDraftEvent(parsed, ExtendedKind.ACTIVE_THEME)
    expect(draft16767.kind).toBe(16767)
    expect(draft16767.tags.find((t) => t[0] === 'd')).toBeUndefined()
  })

  it('derives complete CSS variables and @font-face CSS from a parsed theme', () => {
    const parsed = parseCustomThemeEvent(SPEAKEASY_EVENT)!
    const derived = deriveCustomThemeVariables(parsed)

    expect(derived.isDark).toBe(true)
    expect(derived.themeColor).toBe('#0a0118')
    expect(derived.variables['--background']).toBe(hexToHslString('#0a0118'))
    expect(derived.variables['--foreground']).toBe(hexToHslString('#f1e8f8'))
    expect(derived.variables['--primary']).toBe(hexToHslString('#cba14e'))
    expect(derived.variables['--custom-theme-font-body']).toBe('"Manrope"')
    expect(derived.variables['--custom-theme-font-title']).toBe('"Playfair Display"')
    expect(derived.variables['--custom-theme-bg-image']).toBe(
      'url("https://i.nostr.build/goFUYphYjVTZnUNP8Bz6Sq.jpg")'
    )
    expect(derived.variables['--custom-theme-bg-size']).toBe('cover')

    const fontCss = buildFontFaceCss(parsed)
    expect(fontCss).toContain('font-family: "Manrope";')
    expect(fontCss).toContain('font-family: "Playfair Display";')
    expect(fontCss).toContain('format("woff2")')
  })

  it('parses theme import queries for naddr, nostr:naddr, npub, and hex pubkey', () => {
    expect(parseThemeImportQuery(SPEAKEASY_NADDR)).toEqual({
      type: 'naddr',
      kind: 16767,
      pubkey: SPEAKEASY_PUBKEY,
      identifier: '',
      relays: []
    })

    expect(parseThemeImportQuery(`nostr:${SPEAKEASY_NADDR}`)).toEqual({
      type: 'naddr',
      kind: 16767,
      pubkey: SPEAKEASY_PUBKEY,
      identifier: '',
      relays: []
    })

    const npub = nip19.npubEncode(SPEAKEASY_PUBKEY)
    expect(parseThemeImportQuery(npub)).toEqual({
      type: 'pubkey',
      pubkey: SPEAKEASY_PUBKEY,
      relays: []
    })

    expect(parseThemeImportQuery(SPEAKEASY_PUBKEY)).toEqual({
      type: 'pubkey',
      pubkey: SPEAKEASY_PUBKEY,
      relays: []
    })

    // Rejects non-theme naddr kinds
    const articleNaddr = nip19.naddrEncode({
      kind: 30023,
      pubkey: SPEAKEASY_PUBKEY,
      identifier: 'hello'
    })
    expect(parseThemeImportQuery(articleNaddr)).toBeNull()
  })

  it('encodes shareable naddr for saved themes and merges remote + local lists', () => {
    const local = {
      id: 'my-noir',
      dTag: 'my-noir',
      title: 'My Noir',
      colors: { background: '#101010', text: '#eeeeee', primary: '#e11d48' },
      sourcePubkey: SPEAKEASY_PUBKEY,
      sourceKind: ExtendedKind.THEME_DEFINITION,
      updatedAt: 100
    }
    const naddr = encodeCustomThemeNaddr(local, SPEAKEASY_PUBKEY, ['wss://relay.ditto.pub/'])
    expect(naddr).toMatch(/^naddr1/)
    expect(parseThemeImportQuery(naddr!)).toEqual({
      type: 'naddr',
      kind: 36767,
      pubkey: SPEAKEASY_PUBKEY,
      identifier: 'my-noir',
      relays: ['wss://relay.ditto.pub/']
    })

    const newerRemote = { ...local, title: 'My Noir v2', updatedAt: 200 }
    const otherLocal = {
      id: 'local-only',
      title: 'Local Draft',
      colors: { background: '#faf8f5', text: '#1c1917', primary: '#b45309' },
      updatedAt: 150
    }
    const merged = mergeCustomThemeLists([local, otherLocal], [newerRemote])
    expect(merged.map((t) => t.title)).toEqual(['My Noir v2', 'Local Draft'])
  })
})
