import { ExtendedKind } from '@/constants'
import {
  TCustomTheme,
  TCustomThemeBackground,
  TCustomThemeBackgroundMode,
  TCustomThemeFont,
  TDraftEvent
} from '@/types'
import dayjs from 'dayjs'
import { Event as NEvent, nip19 } from 'nostr-tools'

export const DEFAULT_CUSTOM_THEME_COLORS = {
  background: '#0a0118',
  text: '#f1e8f8',
  primary: '#cba14e'
} as const

export const CUSTOM_THEME_CSS_VARIABLE_NAMES = [
  '--surface-background',
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-hover',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--border',
  '--input',
  '--ring',
  '--highlight',
  '--custom-theme-font-body',
  '--custom-theme-font-title',
  '--custom-theme-bg-image',
  '--custom-theme-bg-size',
  '--custom-theme-bg-repeat',
  '--custom-theme-bg-position'
] as const

export const CURATED_THEME_FONTS: {
  family: string
  url: string
  role: 'body' | 'title'
}[] = [
  {
    family: 'Manrope',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/manrope:vf@latest/latin-wght-normal.woff2',
    role: 'body'
  },
  {
    family: 'Inter',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/inter:vf@latest/latin-wght-normal.woff2',
    role: 'body'
  },
  {
    family: 'Plus Jakarta Sans',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/plus-jakarta-sans:vf@latest/latin-wght-normal.woff2',
    role: 'body'
  },
  {
    family: 'Space Grotesk',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/space-grotesk:vf@latest/latin-wght-normal.woff2',
    role: 'body'
  },
  {
    family: 'JetBrains Mono',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/jetbrains-mono:vf@latest/latin-wght-normal.woff2',
    role: 'body'
  },
  {
    family: 'Playfair Display',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/playfair-display:vf@latest/latin-wght-normal.woff2',
    role: 'title'
  },
  {
    family: 'Cormorant Garamond',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/cormorant-garamond:vf@latest/latin-wght-normal.woff2',
    role: 'title'
  },
  {
    family: 'Newsreader',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/newsreader:vf@latest/latin-wght-normal.woff2',
    role: 'title'
  },
  {
    family: 'Lora',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/lora:vf@latest/latin-wght-normal.woff2',
    role: 'title'
  },
  {
    family: 'Fraunces',
    url: 'https://cdn.jsdelivr.net/fontsource/fonts/fraunces:vf@latest/latin-wght-normal.woff2',
    role: 'title'
  }
]

const HEX_6_RE = /^#([0-9a-f]{6})$/i
const HEX_3_RE = /^#([0-9a-f]{3})$/i

export function normalizeHexColor(input: string | undefined | null): string | null {
  if (!input) return null
  const trimmed = input.trim()
  const match6 = trimmed.match(HEX_6_RE)
  if (match6) {
    return `#${match6[1].toLowerCase()}`
  }
  const match3 = trimmed.match(HEX_3_RE)
  if (match3) {
    const [r, g, b] = match3[1].toLowerCase().split('')
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return null
}

export function hexToRgb(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex) ?? '#000000'
  const value = parseInt(normalized.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)].map((channel) => channel.toString(16).padStart(2, '0')).join('')
  )
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const t = Math.max(0, Math.min(1, weightB))
  const [r1, g1, b1] = hexToRgb(hexA)
  const [r2, g2, b2] = hexToRgb(hexB)
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t)
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  let h = 0
  let s = 0

  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0)
        break
      case gn:
        h = (bn - rn) / d + 2
        break
      case bn:
        h = (rn - gn) / d + 4
        break
    }
    h *= 60
  }

  return [Math.round(h * 10) / 10, Math.round(s * 1000) / 10, Math.round(l * 1000) / 10]
}

export function hexToHslString(hex: string): string {
  const [r, g, b] = hexToRgb(hex)
  const [h, s, l] = rgbToHsl(r, g, b)
  return `${h} ${s}% ${l}%`
}

export function getRelativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function getContrastRatio(hexA: string, hexB: string): number {
  const lumA = getRelativeLuminance(hexA)
  const lumB = getRelativeLuminance(hexB)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

export function isDarkColor(hex: string): boolean {
  return getRelativeLuminance(hex) < 0.35
}

export function sanitizeFontFamily(raw: string | undefined | null): string {
  if (!raw) return ''
  return raw
    .replace(/["';{}\\\r\n<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

export function sanitizeThemeAssetUrl(raw: string | undefined | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || /[\s"'()\\<>]/.test(trimmed)) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function slugifyThemeId(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug || `theme-${Math.random().toString(36).slice(2, 8)}`
}

function inferFontFormat(url: string): string {
  const clean = url.split('?')[0].split('#')[0].toLowerCase()
  if (clean.endsWith('.woff2')) return 'woff2'
  if (clean.endsWith('.woff')) return 'woff'
  if (clean.endsWith('.otf')) return 'opentype'
  if (clean.endsWith('.ttf')) return 'truetype'
  return 'woff2'
}

export function buildFontFaceCss(theme: TCustomTheme): string {
  const rules: string[] = []
  const seen = new Set<string>()
  const entries = [theme.fonts?.body, theme.fonts?.title]

  for (const font of entries) {
    if (!font) continue
    const family = sanitizeFontFamily(font.family)
    const url = sanitizeThemeAssetUrl(font.url)
    if (!family || !url) continue
    const key = `${family}::${url}`
    if (seen.has(key)) continue
    seen.add(key)

    const format = inferFontFormat(url)
    rules.push(
      `@font-face {\n  font-family: "${family}";\n  src: url("${url}") format("${format}");\n  font-weight: 100 900;\n  font-style: normal;\n  font-display: swap;\n}`
    )
  }

  return rules.join('\n')
}

export function deriveCustomThemeVariables(theme: TCustomTheme): {
  isDark: boolean
  themeColor: string
  variables: Record<string, string>
} {
  const background = normalizeHexColor(theme.colors.background) ?? DEFAULT_CUSTOM_THEME_COLORS.background
  const text = normalizeHexColor(theme.colors.text) ?? DEFAULT_CUSTOM_THEME_COLORS.text
  const primary = normalizeHexColor(theme.colors.primary) ?? DEFAULT_CUSTOM_THEME_COLORS.primary
  const isDark = isDarkColor(background)

  const surfaceBackground = isDark
    ? mixHex(background, '#000000', 0.22)
    : mixHex(background, text, 0.04)
  const card = isDark ? mixHex(background, text, 0.06) : mixHex(background, '#ffffff', 0.45)
  const popover = isDark ? mixHex(background, text, 0.08) : mixHex(background, '#ffffff', 0.65)
  const secondary = isDark ? mixHex(background, text, 0.12) : mixHex(background, text, 0.07)
  const muted = isDark ? mixHex(background, text, 0.1) : mixHex(background, text, 0.06)
  const mutedForeground = mixHex(text, background, isDark ? 0.34 : 0.4)
  const accent = isDark ? mixHex(background, primary, 0.18) : mixHex(background, primary, 0.12)
  const border = isDark ? mixHex(background, text, 0.16) : mixHex(background, text, 0.14)
  const input = isDark ? mixHex(background, text, 0.14) : mixHex(background, text, 0.12)

  const primaryHover = isDark ? mixHex(primary, '#ffffff', 0.12) : mixHex(primary, '#000000', 0.1)
  const contrastWithDarkText = getContrastRatio(primary, '#111111')
  const contrastWithLightText = getContrastRatio(primary, '#fafafa')
  const primaryForeground = contrastWithLightText >= contrastWithDarkText ? '#fafafa' : '#111111'
  const highlight = mixHex(background, primary, isDark ? 0.24 : 0.16)

  const variables: Record<string, string> = {
    '--surface-background': hexToHslString(surfaceBackground),
    '--background': hexToHslString(background),
    '--foreground': hexToHslString(text),
    '--card': hexToHslString(card),
    '--card-foreground': hexToHslString(text),
    '--popover': hexToHslString(popover),
    '--popover-foreground': hexToHslString(text),
    '--primary': hexToHslString(primary),
    '--primary-hover': hexToHslString(primaryHover),
    '--primary-foreground': hexToHslString(primaryForeground),
    '--secondary': hexToHslString(secondary),
    '--secondary-foreground': hexToHslString(text),
    '--muted': hexToHslString(muted),
    '--muted-foreground': hexToHslString(mutedForeground),
    '--accent': hexToHslString(accent),
    '--accent-foreground': hexToHslString(text),
    '--border': hexToHslString(border),
    '--input': hexToHslString(input),
    '--ring': hexToHslString(primary),
    '--highlight': hexToHslString(highlight)
  }

  const bodyFamily = sanitizeFontFamily(theme.fonts?.body?.family)
  if (bodyFamily) {
    variables['--custom-theme-font-body'] = `"${bodyFamily}"`
  }

  const titleFamily = sanitizeFontFamily(theme.fonts?.title?.family)
  if (titleFamily) {
    variables['--custom-theme-font-title'] = `"${titleFamily}"`
  }

  const bgUrl = sanitizeThemeAssetUrl(theme.backgroundImage?.url)
  if (bgUrl) {
    const mode = theme.backgroundImage?.mode ?? 'cover'
    variables['--custom-theme-bg-image'] = `url("${bgUrl}")`
    variables['--custom-theme-bg-size'] =
      mode === 'tile' ? 'auto' : mode === 'contain' ? 'contain' : 'cover'
    variables['--custom-theme-bg-repeat'] = mode === 'tile' ? 'repeat' : 'no-repeat'
    variables['--custom-theme-bg-position'] = mode === 'tile' ? 'top left' : 'center'
  }

  return {
    isDark,
    themeColor: background,
    variables
  }
}

function parseBackgroundMode(raw: string | undefined): TCustomThemeBackgroundMode {
  const normalized = raw?.trim().toLowerCase()
  if (normalized === 'tile' || normalized === 'repeat') return 'tile'
  if (normalized === 'contain' || normalized === 'fit') return 'contain'
  return 'cover'
}

function parseBgTag(tag: string[]): TCustomThemeBackground | undefined {
  let url: string | null = null
  let mode: TCustomThemeBackgroundMode = 'cover'
  let mimeType: string | undefined
  let dimensions: string | undefined

  for (const part of tag.slice(1)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('url ')) {
      url = sanitizeThemeAssetUrl(trimmed.slice(4))
    } else if (trimmed.startsWith('mode ')) {
      mode = parseBackgroundMode(trimmed.slice(5))
    } else if (trimmed.startsWith('m ')) {
      mimeType = trimmed.slice(2).trim() || undefined
    } else if (trimmed.startsWith('dim ')) {
      dimensions = trimmed.slice(4).trim() || undefined
    } else if (!url && trimmed.startsWith('https://')) {
      url = sanitizeThemeAssetUrl(trimmed)
    } else if (['cover', 'tile', 'repeat', 'contain', 'fit'].includes(trimmed.toLowerCase())) {
      mode = parseBackgroundMode(trimmed)
    }
  }

  if (!url) return undefined
  return { url, mode, mimeType, dimensions }
}

export function parseCustomThemeEvent(event: NEvent): TCustomTheme | null {
  if (
    event.kind !== ExtendedKind.ACTIVE_THEME &&
    event.kind !== ExtendedKind.THEME_DEFINITION
  ) {
    return null
  }

  let background: string | null = null
  let text: string | null = null
  let primary: string | null = null
  let title = ''
  let dTag: string | undefined
  let bodyFont: TCustomThemeFont | undefined
  let titleFont: TCustomThemeFont | undefined
  let backgroundImage: TCustomThemeBackground | undefined

  for (const tag of event.tags) {
    const [name] = tag
    if (name === 'c' && tag.length >= 3) {
      const color = normalizeHexColor(tag[1])
      const role = tag[2]?.trim().toLowerCase()
      if (!color) continue
      if (role === 'background') background = color
      else if (role === 'text') text = color
      else if (role === 'primary') primary = color
    } else if (name === 'f' && tag.length >= 2) {
      const family = sanitizeFontFamily(tag[1])
      if (!family) continue
      // Format can be ["f", family, url, role] or ["f", family, role]
      let url: string | undefined
      let role = 'body'
      if (tag.length >= 4) {
        url = sanitizeThemeAssetUrl(tag[2]) ?? undefined
        role = tag[3]?.trim().toLowerCase() || 'body'
      } else if (tag.length === 3) {
        const maybeUrl = sanitizeThemeAssetUrl(tag[2])
        if (maybeUrl) {
          url = maybeUrl
        } else {
          role = tag[2]?.trim().toLowerCase() || 'body'
        }
      }
      const fontObj: TCustomThemeFont = url ? { family, url } : { family }
      if (role === 'title' || role === 'heading' || role === 'display') {
        titleFont = fontObj
      } else {
        bodyFont = fontObj
      }
    } else if (name === 'bg') {
      const parsedBg = parseBgTag(tag)
      if (parsedBg) backgroundImage = parsedBg
    } else if (name === 'title' && tag[1]) {
      title = tag[1].trim()
    } else if (name === 'd' && tag[1]) {
      dTag = tag[1].trim()
    }
  }

  if (!background || !text || !primary) {
    return null
  }

  const resolvedTitle = title || (dTag ? dTag.replace(/[-_]+/g, ' ') : 'Custom Theme')
  const id =
    dTag ||
    (event.kind === ExtendedKind.ACTIVE_THEME
      ? `profile-${event.pubkey.slice(0, 12)}`
      : slugifyThemeId(resolvedTitle))

  const fonts =
    bodyFont || titleFont
      ? {
          ...(bodyFont ? { body: bodyFont } : {}),
          ...(titleFont ? { title: titleFont } : {})
        }
      : undefined

  return {
    id,
    title: resolvedTitle,
    colors: {
      background,
      text,
      primary
    },
    ...(fonts ? { fonts } : {}),
    ...(backgroundImage ? { backgroundImage } : {}),
    ...(dTag ? { dTag } : {}),
    sourcePubkey: event.pubkey,
    sourceKind: event.kind,
    eventId: event.id,
    updatedAt: event.created_at
  }
}

export function createCustomThemeDraftEvent(
  theme: TCustomTheme,
  kind: typeof ExtendedKind.ACTIVE_THEME | typeof ExtendedKind.THEME_DEFINITION
): TDraftEvent {
  const now = dayjs().unix()
  const background = normalizeHexColor(theme.colors.background) ?? DEFAULT_CUSTOM_THEME_COLORS.background
  const text = normalizeHexColor(theme.colors.text) ?? DEFAULT_CUSTOM_THEME_COLORS.text
  const primary = normalizeHexColor(theme.colors.primary) ?? DEFAULT_CUSTOM_THEME_COLORS.primary

  const tags: string[][] = []

  if (kind === ExtendedKind.THEME_DEFINITION) {
    const dTag = theme.dTag?.trim() || slugifyThemeId(theme.title || theme.id)
    tags.push(['d', dTag])
  }

  tags.push(
    ['c', background, 'background'],
    ['c', text, 'text'],
    ['c', primary, 'primary']
  )

  const bodyFamily = sanitizeFontFamily(theme.fonts?.body?.family)
  if (bodyFamily) {
    const bodyUrl = sanitizeThemeAssetUrl(theme.fonts?.body?.url)
    tags.push(bodyUrl ? ['f', bodyFamily, bodyUrl, 'body'] : ['f', bodyFamily, '', 'body'])
  }

  const titleFamily = sanitizeFontFamily(theme.fonts?.title?.family)
  if (titleFamily) {
    const titleUrl = sanitizeThemeAssetUrl(theme.fonts?.title?.url)
    tags.push(titleUrl ? ['f', titleFamily, titleUrl, 'title'] : ['f', titleFamily, '', 'title'])
  }

  const bgUrl = sanitizeThemeAssetUrl(theme.backgroundImage?.url)
  if (bgUrl) {
    const bgTag = ['bg', `url ${bgUrl}`, `mode ${theme.backgroundImage?.mode ?? 'cover'}`]
    if (theme.backgroundImage?.mimeType) {
      bgTag.push(`m ${theme.backgroundImage.mimeType}`)
    }
    if (theme.backgroundImage?.dimensions) {
      bgTag.push(`dim ${theme.backgroundImage.dimensions}`)
    }
    tags.push(bgTag)
  }

  const title = theme.title.trim() || 'Custom Theme'
  tags.push([
    'alt',
    kind === ExtendedKind.ACTIVE_THEME ? 'Active profile theme' : `Custom theme: ${title}`
  ])
  tags.push(['title', title])
  tags.push(['published_at', String(now)])

  return {
    kind,
    content: '',
    tags,
    created_at: now
  }
}

export function encodeCustomThemeNaddr(
  theme: TCustomTheme,
  fallbackPubkey?: string | null,
  relays?: string[]
): string | null {
  const pubkey = theme.sourcePubkey || fallbackPubkey
  if (!pubkey) return null

  const kind =
    theme.sourceKind === ExtendedKind.ACTIVE_THEME && !theme.dTag
      ? ExtendedKind.ACTIVE_THEME
      : ExtendedKind.THEME_DEFINITION
  const identifier =
    kind === ExtendedKind.ACTIVE_THEME ? '' : theme.dTag || slugifyThemeId(theme.title || theme.id)

  try {
    return nip19.naddrEncode({
      kind,
      pubkey,
      identifier,
      relays: relays?.slice(0, 3)
    })
  } catch {
    return null
  }
}

export type TThemeImportTarget =
  | {
      type: 'naddr'
      pubkey: string
      kind: number
      identifier: string
      relays: string[]
    }
  | {
      type: 'pubkey'
      pubkey: string
      relays: string[]
    }

const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/i
const BECH32_TOKEN_RE = /(?:nostr:)?((?:naddr|npub|nprofile)1[023456789acdefghjklmnpqrstuvwxyz]+)/i

export function parseThemeImportQuery(rawInput: string): TThemeImportTarget | null {
  const trimmed = rawInput.trim()
  if (!trimmed) return null

  if (HEX_PUBKEY_RE.test(trimmed)) {
    return {
      type: 'pubkey',
      pubkey: trimmed.toLowerCase(),
      relays: []
    }
  }

  const match = trimmed.match(BECH32_TOKEN_RE)
  if (!match) return null

  try {
    const decoded = nip19.decode(match[1])
    if (decoded.type === 'naddr') {
      const { kind, pubkey, identifier, relays } = decoded.data
      if (kind !== ExtendedKind.ACTIVE_THEME && kind !== ExtendedKind.THEME_DEFINITION) {
        return null
      }
      return {
        type: 'naddr',
        kind,
        pubkey,
        identifier,
        relays: relays ?? []
      }
    }
    if (decoded.type === 'npub') {
      return {
        type: 'pubkey',
        pubkey: decoded.data,
        relays: []
      }
    }
    if (decoded.type === 'nprofile') {
      return {
        type: 'pubkey',
        pubkey: decoded.data.pubkey,
        relays: decoded.data.relays ?? []
      }
    }
  } catch {
    return null
  }

  return null
}

export function mergeCustomThemeLists(
  localThemes: TCustomTheme[],
  remoteThemes: TCustomTheme[]
): TCustomTheme[] {
  const byKey = new Map<string, TCustomTheme>()
  const keyFor = (theme: TCustomTheme) => {
    if (theme.dTag && theme.sourcePubkey) {
      return `d:${theme.sourcePubkey}:${theme.dTag}`
    }
    return `id:${theme.id}`
  }

  for (const theme of localThemes) {
    byKey.set(keyFor(theme), theme)
  }

  for (const remote of remoteThemes) {
    const key = keyFor(remote)
    const existing = byKey.get(key) ?? localThemes.find((t) => t.id === remote.id)
    if (!existing || remote.updatedAt >= existing.updatedAt) {
      if (existing && keyFor(existing) !== key) {
        byKey.delete(keyFor(existing))
      }
      byKey.set(key, remote)
    }
  }

  return Array.from(byKey.values()).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function isValidStoredCustomTheme(value: unknown): value is TCustomTheme {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<TCustomTheme>
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) return false
  if (typeof candidate.title !== 'string') return false
  if (!candidate.colors || typeof candidate.colors !== 'object') return false
  if (
    !normalizeHexColor(candidate.colors.background) ||
    !normalizeHexColor(candidate.colors.text) ||
    !normalizeHexColor(candidate.colors.primary)
  ) {
    return false
  }
  return true
}
