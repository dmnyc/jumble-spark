import { PRIMARY_COLORS, StorageKey, TPrimaryColor } from '@/constants'
import {
  buildFontFaceCss,
  CUSTOM_THEME_CSS_VARIABLE_NAMES,
  deriveCustomThemeVariables,
  isDarkColor,
  isValidStoredCustomTheme,
  mergeCustomThemeLists
} from '@/lib/custom-theme'
import { updateNativeAppearance } from '@/lib/native-appearance'
import storage from '@/services/local-storage.service'
import { TCustomTheme, TTheme, TThemeSetting } from '@/types'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

const CUSTOM_THEME_FONT_STYLE_ID = 'jumble-custom-theme-fonts'

type ThemeProviderState = {
  theme: TTheme
  themeSetting: TThemeSetting
  setThemeSetting: (themeSetting: TThemeSetting) => void
  primaryColor: TPrimaryColor
  setPrimaryColor: (color: TPrimaryColor) => void
  customThemes: TCustomTheme[]
  activeCustomThemeId: string | null
  activeCustomTheme: TCustomTheme | null
  selectCustomTheme: (id: string | null) => void
  saveCustomTheme: (theme: TCustomTheme, options?: { activate?: boolean }) => TCustomTheme
  deleteCustomTheme: (id: string) => void
  mergeRemoteCustomThemes: (
    savedThemes: TCustomTheme[],
    activeRemoteTheme?: TCustomTheme | null
  ) => void
}

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(undefined)

const readStoredCustomThemes = (): TCustomTheme[] => {
  try {
    const raw = localStorage.getItem(StorageKey.CUSTOM_THEMES)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isValidStoredCustomTheme) : []
  } catch {
    return []
  }
}

const readStoredActiveCustomThemeId = (): string | null => {
  const raw = localStorage.getItem(StorageKey.ACTIVE_CUSTOM_THEME_ID)
  return raw && raw.length > 0 ? raw : null
}

const persistCustomThemes = (themes: TCustomTheme[]) => {
  if (typeof storage.setCustomThemes === 'function') {
    storage.setCustomThemes(themes)
  } else {
    localStorage.setItem(StorageKey.CUSTOM_THEMES, JSON.stringify(themes))
  }
}

const persistActiveCustomThemeId = (id: string | null) => {
  if (typeof storage.setActiveCustomThemeId === 'function') {
    storage.setActiveCustomThemeId(id)
  } else {
    localStorage.setItem(StorageKey.ACTIVE_CUSTOM_THEME_ID, id ?? '')
  }
}

const updatePrimaryCSSVariables = (color: TPrimaryColor, currentTheme: TTheme) => {
  const root = window.document.documentElement
  const colorConfig = PRIMARY_COLORS[color] ?? PRIMARY_COLORS.DEFAULT

  const config = currentTheme === 'light' ? colorConfig.light : colorConfig.dark

  root.style.setProperty('--primary', config.primary)
  root.style.setProperty('--primary-hover', config['primary-hover'])
  root.style.setProperty('--primary-foreground', config['primary-foreground'])
  root.style.setProperty('--ring', config.ring)
}

const clearCustomThemeDOM = () => {
  const root = window.document.documentElement
  root.classList.remove('has-custom-theme', 'has-custom-theme-bg')
  for (const name of CUSTOM_THEME_CSS_VARIABLE_NAMES) {
    root.style.removeProperty(name)
  }
  document.getElementById(CUSTOM_THEME_FONT_STYLE_ID)?.remove()
}

const syncCustomThemeFontStyle = (css: string) => {
  const existing = document.getElementById(CUSTOM_THEME_FONT_STYLE_ID)
  if (!css) {
    existing?.remove()
    return
  }
  const styleEl = existing ?? document.createElement('style')
  styleEl.id = CUSTOM_THEME_FONT_STYLE_ID
  styleEl.textContent = css
  if (!existing) {
    document.head.appendChild(styleEl)
  }
}

const applyMetaAndNativeAppearance = (
  themeColor: string,
  isDark: boolean,
  setting: TThemeSetting
) => {
  document
    .querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    ?.setAttribute('content', themeColor)
  void updateNativeAppearance(themeColor, isDark, setting).catch((error) => {
    console.error('[native] failed to update system bar appearance:', error)
  })
}

const updateBuiltinThemeColor = (currentTheme: TTheme, setting: TThemeSetting) => {
  const themeColor =
    currentTheme === 'light' ? '#FFFFFF' : currentTheme === 'pure-black' ? '#000000' : '#171717'
  applyMetaAndNativeAppearance(themeColor, currentTheme !== 'light', setting)
}

const resolveTheme = (setting: TThemeSetting): TTheme =>
  setting === 'system'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
    : setting

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themeSetting, setThemeSetting] = useState<TThemeSetting>(
    (localStorage.getItem(StorageKey.THEME_SETTING) as TThemeSetting) ?? 'system'
  )
  const [builtinTheme, setBuiltinTheme] = useState<TTheme>(() => resolveTheme(themeSetting))
  const [primaryColor, setPrimaryColor] = useState<TPrimaryColor>(
    (localStorage.getItem(StorageKey.PRIMARY_COLOR) as TPrimaryColor) ?? 'DEFAULT'
  )
  const [customThemes, setCustomThemes] = useState<TCustomTheme[]>(() => readStoredCustomThemes())
  const [activeCustomThemeId, setActiveCustomThemeId] = useState<string | null>(() =>
    readStoredActiveCustomThemeId()
  )

  const activeCustomTheme = useMemo(
    () => (activeCustomThemeId ? customThemes.find((t) => t.id === activeCustomThemeId) ?? null : null),
    [activeCustomThemeId, customThemes]
  )

  const theme: TTheme = useMemo(() => {
    if (activeCustomTheme) {
      return isDarkColor(activeCustomTheme.colors.background) ? 'dark' : 'light'
    }
    return builtinTheme
  }, [activeCustomTheme, builtinTheme])

  useEffect(() => {
    if (themeSetting !== 'system') {
      setBuiltinTheme(themeSetting)
      return
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = (e: MediaQueryListEvent) => {
      setBuiltinTheme(e.matches ? 'dark' : 'light')
    }
    mediaQuery.addEventListener('change', handleChange)
    setBuiltinTheme(mediaQuery.matches ? 'dark' : 'light')

    return () => {
      mediaQuery.removeEventListener('change', handleChange)
    }
  }, [themeSetting])

  useEffect(() => {
    const root = window.document.documentElement

    if (activeCustomTheme) {
      const derived = deriveCustomThemeVariables(activeCustomTheme)

      root.classList.remove('light', 'dark', 'pure-black')
      root.classList.add(derived.isDark ? 'dark' : 'light', 'has-custom-theme')
      if (derived.variables['--custom-theme-bg-image']) {
        root.classList.add('has-custom-theme-bg')
      } else {
        root.classList.remove('has-custom-theme-bg')
      }

      for (const name of CUSTOM_THEME_CSS_VARIABLE_NAMES) {
        if (name in derived.variables) {
          root.style.setProperty(name, derived.variables[name])
        } else {
          root.style.removeProperty(name)
        }
      }

      syncCustomThemeFontStyle(buildFontFaceCss(activeCustomTheme))
      applyMetaAndNativeAppearance(
        derived.themeColor,
        derived.isDark,
        derived.isDark ? 'dark' : 'light'
      )
      return
    }

    clearCustomThemeDOM()
    root.classList.remove('light', 'dark')
    root.classList.add(builtinTheme === 'pure-black' ? 'dark' : builtinTheme)

    if (builtinTheme === 'pure-black') {
      root.classList.add('pure-black')
    } else {
      root.classList.remove('pure-black')
    }

    updatePrimaryCSSVariables(primaryColor, builtinTheme)
    updateBuiltinThemeColor(builtinTheme, themeSetting)
  }, [activeCustomTheme, builtinTheme, primaryColor, themeSetting])

  const updateThemeSetting = useCallback((nextSetting: TThemeSetting) => {
    storage.setThemeSetting(nextSetting)
    persistActiveCustomThemeId(null)
    setActiveCustomThemeId(null)
    setThemeSetting(nextSetting)
    setBuiltinTheme(resolveTheme(nextSetting))
  }, [])

  const updatePrimaryColor = useCallback((color: TPrimaryColor) => {
    storage.setPrimaryColor(color)
    setPrimaryColor(color)
  }, [])

  const selectCustomTheme = useCallback((id: string | null) => {
    persistActiveCustomThemeId(id)
    setActiveCustomThemeId(id)
  }, [])

  const saveCustomTheme = useCallback(
    (nextTheme: TCustomTheme, options?: { activate?: boolean }) => {
      const stamped: TCustomTheme = {
        ...nextTheme,
        updatedAt: nextTheme.updatedAt || Math.floor(Date.now() / 1000)
      }
      setCustomThemes((prev) => {
        const idx = prev.findIndex((t) => t.id === stamped.id)
        const updated =
          idx >= 0
            ? prev.map((t, i) => (i === idx ? stamped : t))
            : [stamped, ...prev]
        persistCustomThemes(updated)
        return updated
      })
      if (options?.activate) {
        persistActiveCustomThemeId(stamped.id)
        setActiveCustomThemeId(stamped.id)
      }
      return stamped
    },
    []
  )

  const deleteCustomTheme = useCallback((id: string) => {
    setCustomThemes((prev) => {
      const updated = prev.filter((t) => t.id !== id)
      persistCustomThemes(updated)
      return updated
    })
    setActiveCustomThemeId((prev) => {
      if (prev === id) {
        persistActiveCustomThemeId(null)
        return null
      }
      return prev
    })
  }, [])

  const mergeRemoteCustomThemes = useCallback(
    (savedThemes: TCustomTheme[], activeRemoteTheme?: TCustomTheme | null) => {
      const remoteList = [...savedThemes]
      let matchingActiveId: string | null = null

      if (activeRemoteTheme) {
        const matchedSaved = savedThemes.find(
          (t) =>
            t.title === activeRemoteTheme.title &&
            t.colors.background === activeRemoteTheme.colors.background &&
            t.colors.text === activeRemoteTheme.colors.text &&
            t.colors.primary === activeRemoteTheme.colors.primary
        )
        if (matchedSaved) {
          matchingActiveId = matchedSaved.id
        } else {
          remoteList.unshift(activeRemoteTheme)
          matchingActiveId = activeRemoteTheme.id
        }
      }

      if (remoteList.length > 0) {
        setCustomThemes((prev) => {
          const merged = mergeCustomThemeLists(prev, remoteList)
          persistCustomThemes(merged)
          return merged
        })
      }

      // Only auto-apply a remote active theme if the user hasn't explicitly chosen
      // a local theme preference on this device yet.
      if (matchingActiveId && localStorage.getItem(StorageKey.ACTIVE_CUSTOM_THEME_ID) === null) {
        persistActiveCustomThemeId(matchingActiveId)
        setActiveCustomThemeId(matchingActiveId)
      }
    },
    []
  )

  return (
    <ThemeProviderContext.Provider
      value={{
        theme,
        themeSetting,
        setThemeSetting: updateThemeSetting,
        primaryColor,
        setPrimaryColor: updatePrimaryColor,
        customThemes,
        activeCustomThemeId,
        activeCustomTheme,
        selectCustomTheme,
        saveCustomTheme,
        deleteCustomTheme,
        mergeRemoteCustomThemes
      }}
    >
      {children}
    </ThemeProviderContext.Provider>
  )
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext)

  if (context === undefined) throw new Error('useTheme must be used within a ThemeProvider')

  return context
}
