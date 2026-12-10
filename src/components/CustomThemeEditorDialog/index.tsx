import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  CURATED_THEME_FONTS,
  DEFAULT_CUSTOM_THEME_COLORS,
  getContrastRatio,
  normalizeHexColor,
  sanitizeFontFamily,
  sanitizeThemeAssetUrl,
  slugifyThemeId
} from '@/lib/custom-theme'
import { cn } from '@/lib/utils'
import { TCustomTheme, TCustomThemeBackgroundMode } from '@/types'
import { Loader2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

type TSaveOptions = {
  activate: boolean
  syncToNostr: boolean
  publishAsActive: boolean
}

const BG_MODES: { value: TCustomThemeBackgroundMode; label: string }[] = [
  { value: 'cover', label: 'Cover' },
  { value: 'tile', label: 'Tile' },
  { value: 'contain', label: 'Contain' }
]

const BODY_FONT_PRESETS = CURATED_THEME_FONTS.filter((f) => f.role === 'body')
const TITLE_FONT_PRESETS = CURATED_THEME_FONTS.filter((f) => f.role === 'title')

export default function CustomThemeEditorDialog({
  open,
  onOpenChange,
  initialTheme,
  isLoggedIn,
  onSave
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTheme?: TCustomTheme | null
  isLoggedIn: boolean
  onSave: (theme: TCustomTheme, options: TSaveOptions) => Promise<void>
}) {
  const { t } = useTranslation()
  const [title, setTitle] = useState('')
  const [dTag, setDTag] = useState('')
  const [dTagTouched, setDTagTouched] = useState(false)
  const [background, setBackground] = useState<string>(DEFAULT_CUSTOM_THEME_COLORS.background)
  const [text, setText] = useState<string>(DEFAULT_CUSTOM_THEME_COLORS.text)
  const [primary, setPrimary] = useState<string>(DEFAULT_CUSTOM_THEME_COLORS.primary)
  const [bodyFontFamily, setBodyFontFamily] = useState('')
  const [bodyFontUrl, setBodyFontUrl] = useState('')
  const [titleFontFamily, setTitleFontFamily] = useState('')
  const [titleFontUrl, setTitleFontUrl] = useState('')
  const [bgUrl, setBgUrl] = useState('')
  const [bgMode, setBgMode] = useState<TCustomThemeBackgroundMode>('cover')
  const [syncToNostr, setSyncToNostr] = useState(isLoggedIn)
  const [publishAsActive, setPublishAsActive] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setSaving(false)
    if (initialTheme) {
      setTitle(initialTheme.title)
      setDTag(initialTheme.dTag || initialTheme.id)
      setDTagTouched(true)
      setBackground(initialTheme.colors.background)
      setText(initialTheme.colors.text)
      setPrimary(initialTheme.colors.primary)
      setBodyFontFamily(initialTheme.fonts?.body?.family ?? '')
      setBodyFontUrl(initialTheme.fonts?.body?.url ?? '')
      setTitleFontFamily(initialTheme.fonts?.title?.family ?? '')
      setTitleFontUrl(initialTheme.fonts?.title?.url ?? '')
      setBgUrl(initialTheme.backgroundImage?.url ?? '')
      setBgMode(initialTheme.backgroundImage?.mode ?? 'cover')
      setSyncToNostr(isLoggedIn)
      setPublishAsActive(false)
    } else {
      setTitle('')
      setDTag('')
      setDTagTouched(false)
      setBackground(DEFAULT_CUSTOM_THEME_COLORS.background)
      setText(DEFAULT_CUSTOM_THEME_COLORS.text)
      setPrimary(DEFAULT_CUSTOM_THEME_COLORS.primary)
      setBodyFontFamily('')
      setBodyFontUrl('')
      setTitleFontFamily('')
      setTitleFontUrl('')
      setBgUrl('')
      setBgMode('cover')
      setSyncToNostr(isLoggedIn)
      setPublishAsActive(false)
    }
  }, [open, initialTheme, isLoggedIn])

  const normalizedBg = normalizeHexColor(background) ?? DEFAULT_CUSTOM_THEME_COLORS.background
  const normalizedText = normalizeHexColor(text) ?? DEFAULT_CUSTOM_THEME_COLORS.text
  const normalizedPrimary = normalizeHexColor(primary) ?? DEFAULT_CUSTOM_THEME_COLORS.primary

  const contrastRatio = useMemo(
    () => getContrastRatio(normalizedBg, normalizedText),
    [normalizedBg, normalizedText]
  )

  const handleTitleChange = (value: string) => {
    setTitle(value)
    if (!dTagTouched) {
      setDTag(value.trim() ? slugifyThemeId(value) : '')
    }
  }

  const handleSubmit = async (activate: boolean) => {
    const validBg = normalizeHexColor(background)
    const validText = normalizeHexColor(text)
    const validPrimary = normalizeHexColor(primary)
    if (!validBg || !validText || !validPrimary) {
      setError(t('Please enter valid hex colors (e.g. #0a0118).'))
      return
    }

    const cleanBodyUrl = bodyFontUrl.trim() ? sanitizeThemeAssetUrl(bodyFontUrl) : null
    if (bodyFontUrl.trim() && !cleanBodyUrl) {
      setError(t('Body font URL must be a valid HTTPS URL.'))
      return
    }

    const cleanTitleUrl = titleFontUrl.trim() ? sanitizeThemeAssetUrl(titleFontUrl) : null
    if (titleFontUrl.trim() && !cleanTitleUrl) {
      setError(t('Title font URL must be a valid HTTPS URL.'))
      return
    }

    const cleanBgUrl = bgUrl.trim() ? sanitizeThemeAssetUrl(bgUrl) : null
    if (bgUrl.trim() && !cleanBgUrl) {
      setError(t('Background image URL must be a valid HTTPS URL.'))
      return
    }

    const resolvedTitle = title.trim() || t('Custom Theme')
    const resolvedDTag = slugifyThemeId(dTag.trim() || resolvedTitle)
    const cleanBodyFamily = sanitizeFontFamily(bodyFontFamily)
    const cleanTitleFamily = sanitizeFontFamily(titleFontFamily)

    const fonts =
      cleanBodyFamily || cleanTitleFamily
        ? {
            ...(cleanBodyFamily
              ? { body: cleanBodyUrl ? { family: cleanBodyFamily, url: cleanBodyUrl } : { family: cleanBodyFamily } }
              : {}),
            ...(cleanTitleFamily
              ? {
                  title: cleanTitleUrl
                    ? { family: cleanTitleFamily, url: cleanTitleUrl }
                    : { family: cleanTitleFamily }
                }
              : {})
          }
        : undefined

    const theme: TCustomTheme = {
      id: initialTheme?.id ?? resolvedDTag,
      dTag: resolvedDTag,
      title: resolvedTitle,
      colors: {
        background: validBg,
        text: validText,
        primary: validPrimary
      },
      ...(fonts ? { fonts } : {}),
      ...(cleanBgUrl
        ? {
            backgroundImage: {
              url: cleanBgUrl,
              mode: bgMode
            }
          }
        : {}),
      sourcePubkey: initialTheme?.sourcePubkey,
      sourceKind: initialTheme?.sourceKind,
      eventId: initialTheme?.eventId,
      updatedAt: Math.floor(Date.now() / 1000)
    }

    setError(null)
    setSaving(true)
    try {
      await onSave(theme, {
        activate,
        syncToNostr: isLoggedIn && syncToNostr,
        publishAsActive: isLoggedIn && activate && publishAsActive
      })
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Failed to save theme'))
    } finally {
      setSaving(false)
    }
  }

  const previewBgUrl = sanitizeThemeAssetUrl(bgUrl)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {initialTheme ? t('Edit custom theme') : t('Create custom theme')}
          </DialogTitle>
          <DialogDescription>
            {t('Compatible with Ditto and Sidecar Nostr themes (kind:16767 & kind:36767).')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {/* Live Preview */}
          <div
            className="relative overflow-hidden rounded-xl border p-4 shadow-sm"
            style={{
              backgroundColor: normalizedBg,
              color: normalizedText,
              borderColor: `${normalizedText}26`,
              ...(previewBgUrl
                ? {
                    backgroundImage: `url("${previewBgUrl}")`,
                    backgroundSize:
                      bgMode === 'tile' ? 'auto' : bgMode === 'contain' ? 'contain' : 'cover',
                    backgroundRepeat: bgMode === 'tile' ? 'repeat' : 'no-repeat',
                    backgroundPosition: bgMode === 'tile' ? 'top left' : 'center'
                  }
                : {})
            }}
          >
            <div
              className="rounded-lg p-3"
              style={{
                backgroundColor: previewBgUrl ? `${normalizedBg}d6` : 'transparent',
                backdropFilter: previewBgUrl ? 'blur(10px)' : undefined
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div
                  className="truncate text-base font-semibold"
                  style={{
                    fontFamily: sanitizeFontFamily(titleFontFamily) || undefined
                  }}
                >
                  {title.trim() || t('Custom Theme Preview')}
                </div>
                <span
                  className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium"
                  style={{
                    backgroundColor: normalizedPrimary,
                    color:
                      getContrastRatio(normalizedPrimary, '#fafafa') >=
                      getContrastRatio(normalizedPrimary, '#111111')
                        ? '#fafafa'
                        : '#111111'
                  }}
                >
                  {t('Accent')}
                </span>
              </div>
              <p
                className="mt-1.5 text-xs opacity-85"
                style={{
                  fontFamily: sanitizeFontFamily(bodyFontFamily) || undefined
                }}
              >
                {t('Notes, profiles, and sidebars adapt smoothly to your palette and typography.')}
              </p>
            </div>
          </div>

          {/* Name & Identifier */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="custom-theme-title">{t('Theme name')}</Label>
              <Input
                id="custom-theme-title"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder={t('e.g. Speakeasy')}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="custom-theme-slug">{t('Theme ID (d tag)')}</Label>
              <Input
                id="custom-theme-slug"
                value={dTag}
                onChange={(e) => {
                  setDTagTouched(true)
                  setDTag(e.target.value)
                }}
                placeholder="speakeasy"
              />
            </div>
          </div>

          {/* Core Colors */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t('Colors')}</Label>
              <Badge
                variant={contrastRatio >= 4.5 ? 'secondary' : 'destructive'}
                className="text-[11px] font-normal"
              >
                {t('Contrast')}: {contrastRatio.toFixed(1)}:1
              </Badge>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <ColorField
                id="custom-theme-bg"
                label={t('Background')}
                value={background}
                normalized={normalizedBg}
                onChange={setBackground}
              />
              <ColorField
                id="custom-theme-text"
                label={t('Text')}
                value={text}
                normalized={normalizedText}
                onChange={setText}
              />
              <ColorField
                id="custom-theme-primary"
                label={t('Primary')}
                value={primary}
                normalized={normalizedPrimary}
                onChange={setPrimary}
              />
            </div>
          </div>

          {/* Fonts */}
          <div className="space-y-3 rounded-lg border p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t('Typography (optional)')}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="custom-theme-body-font">{t('Body font')}</Label>
                <div className="flex flex-wrap gap-1">
                  {BODY_FONT_PRESETS.map((preset) => (
                    <button
                      key={preset.family}
                      type="button"
                      onClick={() => {
                        setBodyFontFamily(preset.family)
                        setBodyFontUrl(preset.url)
                      }}
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                        bodyFontFamily === preset.family
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {preset.family}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  id="custom-theme-body-font"
                  value={bodyFontFamily}
                  onChange={(e) => setBodyFontFamily(e.target.value)}
                  placeholder={t('Font family (e.g. Manrope)')}
                />
                <Input
                  value={bodyFontUrl}
                  onChange={(e) => setBodyFontUrl(e.target.value)}
                  placeholder="https://...woff2"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="custom-theme-title-font">{t('Title font')}</Label>
                <div className="flex flex-wrap gap-1">
                  {TITLE_FONT_PRESETS.map((preset) => (
                    <button
                      key={preset.family}
                      type="button"
                      onClick={() => {
                        setTitleFontFamily(preset.family)
                        setTitleFontUrl(preset.url)
                      }}
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                        titleFontFamily === preset.family
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {preset.family}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  id="custom-theme-title-font"
                  value={titleFontFamily}
                  onChange={(e) => setTitleFontFamily(e.target.value)}
                  placeholder={t('Font family (e.g. Playfair Display)')}
                />
                <Input
                  value={titleFontUrl}
                  onChange={(e) => setTitleFontUrl(e.target.value)}
                  placeholder="https://...woff2"
                />
              </div>
            </div>
          </div>

          {/* Background Image */}
          <div className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="custom-theme-bg-url">{t('Background image (optional)')}</Label>
              {bgUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => setBgUrl('')}
                >
                  <X className="size-3.5" />
                  {t('Clear')}
                </Button>
              )}
            </div>
            <Input
              id="custom-theme-bg-url"
              value={bgUrl}
              onChange={(e) => setBgUrl(e.target.value)}
              placeholder="https://i.nostr.build/..."
            />
            <div className="flex items-center gap-1.5">
              {BG_MODES.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  onClick={() => setBgMode(mode.value)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    bgMode === mode.value
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground'
                  )}
                >
                  {t(mode.label)}
                </button>
              ))}
            </div>
          </div>

          {/* Nostr Sync Options */}
          {isLoggedIn && (
            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium">{t('Remember on Nostr')}</div>
                  <div className="text-xs text-muted-foreground">
                    {t('Publish as a shareable theme definition (kind:36767) to your relays.')}
                  </div>
                </div>
                <Switch checked={syncToNostr} onCheckedChange={setSyncToNostr} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium">{t('Set as profile theme on Nostr')}</div>
                  <div className="text-xs text-muted-foreground">
                    {t('Publish as your active profile theme (kind:16767) when applying.')}
                  </div>
                </div>
                <Switch checked={publishAsActive} onCheckedChange={setPublishAsActive} />
              </div>
            </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {t('Cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => void handleSubmit(false)}
          >
            {saving && <Loader2 className="animate-spin" />}
            {t('Save design')}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void handleSubmit(true)}>
            {saving && <Loader2 className="animate-spin" />}
            {t('Save & apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ColorField({
  id,
  label,
  value,
  normalized,
  onChange
}: {
  id: string
  label: string
  value: string
  normalized: string
  onChange: (value: string) => void
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <div className="flex items-center gap-1.5">
        <label className="relative flex size-9 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border">
          <input
            type="color"
            value={normalized}
            onChange={(e) => onChange(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label={label}
          />
          <span className="h-full w-full" style={{ backgroundColor: normalized }} />
        </label>
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="font-mono text-xs"
          placeholder="#000000"
        />
      </div>
    </div>
  )
}
