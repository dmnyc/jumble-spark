import { describe, expect, it } from 'vitest'
import { BLOSSOM_SCHEME, blossomCandidateUrl, isBlossomUri, parseBlossomUri } from './blossom-uri'

/**
 * Pins the BUD-10 `blossom:` reference parser — including the exact URI shape
 * seen in the field — and the scheme detection the media classification and
 * the content scanner rely on.
 */

const FIELD_URI =
  'blossom:d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c.jpg' +
  '?xs=blossom.laantungir.net&xs=cdn.satellite.earth&xs=blossom.primal.net' +
  '&as=1ec454734dcbf6fe54901ce25c0c7c6bca5edd89443416761fadc321d38df139&sz=117475'

describe('parseBlossomUri', () => {
  it('parses the field URI: hash, extension, hints, author, size', () => {
    const uri = parseBlossomUri(FIELD_URI)
    expect(uri).not.toBeNull()
    expect(uri!.sha256).toBe('d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c')
    expect(uri!.ext).toBe('jpg')
    expect(uri!.serverHints).toEqual([
      'blossom.laantungir.net',
      'cdn.satellite.earth',
      'blossom.primal.net'
    ])
    expect(uri!.authors).toEqual([
      '1ec454734dcbf6fe54901ce25c0c7c6bca5edd89443416761fadc321d38df139'
    ])
    expect(uri!.sizeBytes).toBe(117475)
  })

  it('parses a bare hash with no extension or query', () => {
    const uri = parseBlossomUri(`blossom:${'a'.repeat(64)}`)
    expect(uri!.sha256).toBe('a'.repeat(64))
    expect(uri!.ext).toBeNull()
    expect(uri!.serverHints).toEqual([])
    expect(uri!.sizeBytes).toBeNull()
  })

  it('rejects non-blossom and malformed references', () => {
    expect(parseBlossomUri(`https://cdn.satellite.earth/${'a'.repeat(64)}.jpg`)).toBeNull()
    expect(parseBlossomUri('blossom:xyz.jpg')).toBeNull()
    expect(parseBlossomUri('blossom:')).toBeNull()
    expect(parseBlossomUri('blossom:d819.jpg')).toBeNull()
  })

  it('percent-decodes xs hints and validates sz strictly as a positive integer', () => {
    const hash = 'b'.repeat(64)
    const uri = parseBlossomUri(
      `blossom:${hash}.jpg?xs=https%3A%2F%2Fcdn.satellite.earth&sz=42`
    )
    expect(uri!.serverHints).toEqual(['https://cdn.satellite.earth'])
    expect(uri!.sizeBytes).toBe(42)

    expect(parseBlossomUri(`blossom:${hash}.jpg?sz=`)!.sizeBytes).toBeNull()
    expect(parseBlossomUri(`blossom:${hash}.jpg?sz=0`)!.sizeBytes).toBeNull()
    expect(parseBlossomUri(`blossom:${hash}.jpg?sz=-5`)!.sizeBytes).toBeNull()
    expect(parseBlossomUri(`blossom:${hash}.jpg?sz=12.5`)!.sizeBytes).toBeNull()
    expect(parseBlossomUri(`blossom:${hash}.jpg?sz=abc`)!.sizeBytes).toBeNull()
  })
})

describe('blossomCandidateUrl', () => {
  it('uses the bare hash on https and preserves optional base path', () => {
    const uri = parseBlossomUri(FIELD_URI)!
    expect(blossomCandidateUrl(uri, 'blossom.laantungir.net')).toBe(
      'https://blossom.laantungir.net/d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c'
    )
    // A hint that already carries a scheme is used as-is; trailing slashes are trimmed.
    expect(blossomCandidateUrl(uri, 'https://cdn.satellite.earth/')).toBe(
      'https://cdn.satellite.earth/d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c'
    )
    expect(blossomCandidateUrl(uri, 'https://cdn.satellite.earth/blossom/')).toBe(
      'https://cdn.satellite.earth/blossom/d819b922fbbf3a47e606dab12a6c316b9a0445ff4aa69d749d638ce83884cf1c'
    )
  })

  it('rejects non-web schemes and enforces allowInsecure for http hosts', () => {
    const uri = parseBlossomUri(FIELD_URI)!
    expect(blossomCandidateUrl(uri, 'data:image/svg+xml;base64,PHN2Zz4=#://')).toBeNull()
    expect(blossomCandidateUrl(uri, 'javascript:alert(1)')).toBeNull()
    expect(blossomCandidateUrl(uri, 'file:///etc/passwd')).toBeNull()
    expect(blossomCandidateUrl(uri, 'http://insecure.example.com')).toBeNull()
    expect(blossomCandidateUrl(uri, 'http://insecure.example.com', { allowInsecure: true })).toBe(
      `http://insecure.example.com/${uri.sha256}`
    )
    // .onion hosts are allowed over http without allowInsecure (consistent with isInsecureUrl)
    expect(blossomCandidateUrl(uri, 'http://example.onion')).toBe(
      `http://example.onion/${uri.sha256}`
    )
  })

  it('strips untrusted query, fragment, and credentials from xs hints', () => {
    const uri = parseBlossomUri(FIELD_URI)!
    expect(blossomCandidateUrl(uri, 'https://user:pass@evil.example.com?foo=bar#frag')).toBe(
      `https://evil.example.com/${uri.sha256}`
    )
    expect(blossomCandidateUrl(uri, 'evil.example.com?foo=bar#frag')).toBe(
      `https://evil.example.com/${uri.sha256}`
    )
    expect(blossomCandidateUrl(uri, 'user:pass@evil.example.com')).toBeNull()
  })
})

describe('isBlossomUri', () => {
  it('is case-insensitive on the scheme and rejects everything else', () => {
    expect(isBlossomUri(FIELD_URI)).toBe(true)
    expect(isBlossomUri(`BLOSSOM:${'a'.repeat(64)}`)).toBe(true)
    expect(isBlossomUri('https://jumble.social')).toBe(false)
  })

  it('exposes the scheme constant', () => {
    expect(BLOSSOM_SCHEME).toBe('blossom:')
  })
})
