// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ThemeProvider, useTheme } from './ThemeProvider'

const { updateNativeAppearance } = vi.hoisted(() => ({
  updateNativeAppearance: vi.fn(async () => undefined)
}))
vi.mock('@/lib/native-appearance', () => ({ updateNativeAppearance }))
vi.mock('@/services/local-storage.service', () => ({
  default: { setThemeSetting: vi.fn(), setPrimaryColor: vi.fn() }
}))

let root: Root | undefined
beforeEach(() => {
  localStorage.clear()
  updateNativeAppearance.mockClear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(async () => {
  if (root) await act(() => root!.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('initial app theme', () => {
  it.each([
    ['light', false, 'light', '#FFFFFF'],
    ['dark', false, 'dark', '#171717'],
    ['pure-black', false, 'pure-black', '#000000'],
    ['system', true, 'dark', '#171717'],
    ['system', false, 'light', '#FFFFFF']
  ] as const)(
    'renders %s with system dark=%s without a light-theme flash',
    async (setting, systemDark, expected, color) => {
      localStorage.setItem('themeSetting', setting)
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({
          matches: systemDark,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn()
        }))
      )
      const observed: string[] = []
      function Probe() {
        observed.push(useTheme().theme)
        return null
      }
      const container = document.createElement('div')
      document.body.append(container)
      root = createRoot(container)
      await act(() => root!.render(createElement(ThemeProvider, null, createElement(Probe))))
      expect(observed[0]).toBe(expected)
      expect(updateNativeAppearance.mock.calls[0]).toEqual([color, expected !== 'light', setting])
    }
  )

  it('applies a saved custom theme globally and cleans up cleanly when switching back to built-in', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn()
      }))
    )

    let api!: ReturnType<typeof useTheme>
    function Probe() {
      api = useTheme()
      return null
    }

    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(() => root!.render(createElement(ThemeProvider, null, createElement(Probe))))

    await act(() => {
      api.saveCustomTheme(
        {
          id: 'sidecar-speakeasy',
          dTag: 'sidecar-speakeasy',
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
            mode: 'cover'
          },
          updatedAt: 1790897187
        },
        { activate: true }
      )
    })

    const html = document.documentElement
    expect(api.activeCustomTheme?.id).toBe('sidecar-speakeasy')
    expect(api.theme).toBe('dark')
    expect(html.classList.contains('has-custom-theme')).toBe(true)
    expect(html.classList.contains('has-custom-theme-bg')).toBe(true)
    expect(html.style.getPropertyValue('--custom-theme-font-title')).toBe('"Playfair Display"')
    expect(document.getElementById('jumble-custom-theme-fonts')?.textContent).toContain(
      'font-family: "Playfair Display";'
    )
    expect(updateNativeAppearance).toHaveBeenLastCalledWith('#0a0118', true, 'dark')

    // Switching back to built-in light clears custom DOM overrides while keeping the design remembered
    await act(() => {
      api.setThemeSetting('light')
    })

    expect(api.activeCustomTheme).toBeNull()
    expect(api.customThemes).toHaveLength(1)
    expect(html.classList.contains('has-custom-theme')).toBe(false)
    expect(html.classList.contains('has-custom-theme-bg')).toBe(false)
    expect(html.style.getPropertyValue('--custom-theme-font-title')).toBe('')
    expect(document.getElementById('jumble-custom-theme-fonts')).toBeNull()
  })
})
