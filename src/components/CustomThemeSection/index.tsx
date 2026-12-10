import CustomThemeEditorDialog from '@/components/CustomThemeEditorDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ExtendedKind } from '@/constants'
import {
  createCustomThemeDraftEvent,
  encodeCustomThemeNaddr,
  getContrastRatio,
  parseThemeImportQuery,
  slugifyThemeId
} from '@/lib/custom-theme'
import { cn } from '@/lib/utils'
import { useNostr } from '@/providers/NostrProvider'
import { useTheme } from '@/providers/ThemeProvider'
import customThemeService from '@/services/custom-theme.service'
import { TCustomTheme } from '@/types'
import {
  Check,
  Cloud,
  CloudUpload,
  CopyPlus,
  Download,
  Loader2,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

const DITTO_RELAY_URL = 'wss://relay.ditto.pub/'

export default function CustomThemeSection() {
  const { t } = useTranslation()
  const { pubkey, publish, relayList } = useNostr()
  const {
    customThemes,
    activeCustomThemeId,
    selectCustomTheme,
    saveCustomTheme,
    deleteCustomTheme,
    mergeRemoteCustomThemes
  } = useTheme()

  const [editorOpen, setEditorOpen] = useState(false)
  const [editingTheme, setEditingTheme] = useState<TCustomTheme | null>(null)
  const [importQuery, setImportQuery] = useState('')
  const [importing, setImporting] = useState(false)
  const [importedResults, setImportedResults] = useState<TCustomTheme[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [busyThemeId, setBusyThemeId] = useState<string | null>(null)

  const handleCreate = () => {
    setEditingTheme(null)
    setEditorOpen(true)
  }

  const handleEdit = (theme: TCustomTheme) => {
    setEditingTheme(theme)
    setEditorOpen(true)
  }

  const handleDuplicate = (theme: TCustomTheme) => {
    const copyTitle = `${theme.title} (${t('Copy')})`
    const copyId = slugifyThemeId(`${theme.id}-${Date.now().toString(36).slice(-4)}`)
    const duplicated: TCustomTheme = {
      ...theme,
      id: copyId,
      dTag: copyId,
      title: copyTitle,
      sourcePubkey: undefined,
      sourceKind: undefined,
      eventId: undefined,
      updatedAt: Math.floor(Date.now() / 1000)
    }
    setEditingTheme(duplicated)
    setEditorOpen(true)
  }

  const handleSaveFromEditor = async (
    theme: TCustomTheme,
    options: { activate: boolean; syncToNostr: boolean; publishAsActive: boolean }
  ) => {
    let finalTheme = theme

    if (pubkey && options.syncToNostr) {
      const draft = createCustomThemeDraftEvent(theme, ExtendedKind.THEME_DEFINITION)
      const published = await publish(draft, { additionalRelayUrls: [DITTO_RELAY_URL] })
      finalTheme = {
        ...theme,
        sourcePubkey: published.pubkey,
        sourceKind: ExtendedKind.THEME_DEFINITION,
        eventId: published.id,
        updatedAt: published.created_at
      }
    }

    if (pubkey && options.publishAsActive) {
      const activeDraft = createCustomThemeDraftEvent(finalTheme, ExtendedKind.ACTIVE_THEME)
      await publish(activeDraft, { additionalRelayUrls: [DITTO_RELAY_URL] })
    }

    saveCustomTheme(finalTheme, { activate: options.activate })

    if (options.publishAsActive) {
      toast.success(t('Theme saved and published as your active profile theme'))
    } else if (options.syncToNostr) {
      toast.success(t('Theme saved and synced to Nostr'))
    } else {
      toast.success(t('Theme saved locally'))
    }
  }

  const handleSyncThemeToNostr = async (theme: TCustomTheme) => {
    if (!pubkey) return
    setBusyThemeId(theme.id)
    try {
      const draft = createCustomThemeDraftEvent(theme, ExtendedKind.THEME_DEFINITION)
      const published = await publish(draft, { additionalRelayUrls: [DITTO_RELAY_URL] })
      saveCustomTheme({
        ...theme,
        dTag: theme.dTag || slugifyThemeId(theme.title || theme.id),
        sourcePubkey: published.pubkey,
        sourceKind: ExtendedKind.THEME_DEFINITION,
        eventId: published.id,
        updatedAt: published.created_at
      })
      toast.success(t('Theme synced to Nostr (kind:36767)'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Failed to publish theme'))
    } finally {
      setBusyThemeId(null)
    }
  }

  const handlePublishAsActive = async (theme: TCustomTheme) => {
    if (!pubkey) return
    setBusyThemeId(theme.id)
    try {
      const draft = createCustomThemeDraftEvent(theme, ExtendedKind.ACTIVE_THEME)
      await publish(draft, { additionalRelayUrls: [DITTO_RELAY_URL] })
      selectCustomTheme(theme.id)
      toast.success(t('Published as your active profile theme (kind:16767)'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Failed to publish active theme'))
    } finally {
      setBusyThemeId(null)
    }
  }

  const handleCopyNaddr = async (theme: TCustomTheme) => {
    const relays = [
      ...(relayList?.write?.slice(0, 2) ?? []),
      DITTO_RELAY_URL
    ]
    const naddr = encodeCustomThemeNaddr(theme, pubkey, Array.from(new Set(relays)))
    if (!naddr) {
      toast.error(t('Sync this theme to Nostr first to generate a shareable naddr'))
      return
    }
    try {
      await navigator.clipboard.writeText(naddr)
      toast.success(t('Theme naddr copied to clipboard'))
    } catch {
      toast.error(t('Failed to copy naddr'))
    }
  }

  const handleSyncFromNostr = async () => {
    if (!pubkey || syncing) return
    setSyncing(true)
    try {
      const { activeTheme, savedThemes } = await customThemeService.fetchUserThemes(
        pubkey,
        relayList?.write ?? []
      )
      const count = savedThemes.length + (activeTheme ? 1 : 0)
      if (count === 0) {
        toast.info(t('No themes found on your Nostr relays yet'))
      } else {
        mergeRemoteCustomThemes(savedThemes, activeTheme)
        toast.success(
          t('Synced {{count}} theme(s) from Nostr', { count: savedThemes.length || 1 })
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Failed to sync themes from Nostr'))
    } finally {
      setSyncing(false)
    }
  }

  const handleImportSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = importQuery.trim()
    if (!trimmed || importing) return

    if (!parseThemeImportQuery(trimmed)) {
      toast.error(t('Enter a valid theme naddr, npub, nprofile, or hex pubkey'))
      return
    }

    setImporting(true)
    setImportedResults(null)
    try {
      const result = await customThemeService.importThemesFromQuery(trimmed)
      if (!result || (!result.primaryTheme && result.authorThemes.length === 0)) {
        toast.info(t('No themes found for that address'))
        return
      }
      const list = [
        ...(result.primaryTheme ? [result.primaryTheme] : []),
        ...result.authorThemes
      ]
      setImportedResults(list)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Failed to fetch theme'))
    } finally {
      setImporting(false)
    }
  }

  const handleAcceptImported = (theme: TCustomTheme, activate: boolean) => {
    saveCustomTheme(theme, { activate })
    toast.success(
      activate
        ? t('Imported and applied "{{title}}"', { title: theme.title })
        : t('Saved "{{title}}" to your themes', { title: theme.title })
    )
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {t('Design, save, and import Nostr custom themes (kind:16767 & kind:36767).')}
        </p>
        <div className="flex items-center gap-2">
          {pubkey && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={syncing}
              onClick={() => void handleSyncFromNostr()}
            >
              <RefreshCw className={cn('size-3.5', syncing && 'animate-spin')} />
              {t('Sync from Nostr')}
            </Button>
          )}
          <Button type="button" size="sm" onClick={handleCreate}>
            <Plus className="size-4" />
            {t('New theme')}
          </Button>
        </div>
      </div>

      {/* Import by naddr / npub */}
      <form onSubmit={(e) => void handleImportSearch(e)} className="flex items-center gap-2">
        <Input
          value={importQuery}
          onChange={(e) => setImportQuery(e.target.value)}
          placeholder={t('Import by naddr1... or npub1...')}
          className="text-xs"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={importing || !importQuery.trim()}>
          {importing ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}
          {t('Import')}
        </Button>
      </form>

      {/* Imported preview tray */}
      {importedResults && importedResults.length > 0 && (
        <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">
              {t('Found {{count}} theme(s)', { count: importedResults.length })}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => setImportedResults(null)}
            >
              <X className="size-3.5" />
              {t('Dismiss')}
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {importedResults.map((theme) => (
              <div
                key={`${theme.sourceKind}-${theme.id}`}
                className="flex flex-col justify-between gap-2 rounded-lg border bg-card p-2.5"
              >
                <ThemePreviewStrip theme={theme} />
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 flex-1 text-xs"
                    onClick={() => handleAcceptImported(theme, true)}
                  >
                    {t('Import & apply')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => handleAcceptImported(theme, false)}
                  >
                    {t('Save')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Saved Custom Themes Grid */}
      {customThemes.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-card/50 px-4 py-6 text-center">
          <Palette className="size-7 text-muted-foreground/70" />
          <div className="text-sm font-medium">{t('No saved custom themes yet')}</div>
          <p className="max-w-sm text-xs text-muted-foreground">
            {t(
              'Create your own theme design or paste a Nostr theme naddr or npub above to get started.'
            )}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {customThemes.map((theme) => {
            const isActive = activeCustomThemeId === theme.id
            const isBusy = busyThemeId === theme.id
            const isSynced = Boolean(theme.sourcePubkey)
            const canShare = Boolean(theme.sourcePubkey)

            return (
              <div
                key={theme.id}
                className={cn(
                  'group flex flex-col justify-between gap-2 rounded-xl border bg-card p-3 transition-colors',
                  isActive ? 'border-primary ring-1 ring-primary/40' : 'border-border hover:border-primary/40'
                )}
              >
                <button
                  type="button"
                  onClick={() => selectCustomTheme(theme.id)}
                  className="w-full text-left"
                >
                  <ThemePreviewStrip theme={theme} isActive={isActive} />
                </button>

                <div className="flex items-center justify-between gap-1 pt-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[10px] font-normal">
                      {isSynced ? (
                        <>
                          <Cloud className="size-3" />
                          {theme.sourceKind === ExtendedKind.ACTIVE_THEME ? '16767' : '36767'}
                        </>
                      ) : (
                        t('Local')
                      )}
                    </Badge>
                    {theme.fonts?.title?.family || theme.fonts?.body?.family ? (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {theme.fonts.title?.family || theme.fonts.body?.family}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {pubkey && !isSynced && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        disabled={isBusy}
                        title={t('Sync design to Nostr (kind:36767)')}
                        onClick={() => void handleSyncThemeToNostr(theme)}
                      >
                        {isBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <CloudUpload className="size-3.5" />
                        )}
                      </Button>
                    )}
                    {pubkey && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        disabled={isBusy}
                        title={t('Publish as active profile theme (kind:16767)')}
                        onClick={() => void handlePublishAsActive(theme)}
                      >
                        {isBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="size-3.5" />
                        )}
                      </Button>
                    )}
                    {canShare && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        title={t('Copy shareable naddr')}
                        onClick={() => void handleCopyNaddr(theme)}
                      >
                        <Share2 className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      title={t('Edit theme')}
                      onClick={() => handleEdit(theme)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      title={t('Duplicate theme')}
                      onClick={() => handleDuplicate(theme)}
                    >
                      <CopyPlus className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      title={t('Delete theme')}
                      onClick={() => {
                        deleteCustomTheme(theme.id)
                        toast.success(t('Removed "{{title}}"', { title: theme.title }))
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <CustomThemeEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        initialTheme={editingTheme}
        isLoggedIn={Boolean(pubkey)}
        onSave={handleSaveFromEditor}
      />
    </div>
  )
}

function ThemePreviewStrip({
  theme,
  isActive = false
}: {
  theme: TCustomTheme
  isActive?: boolean
}) {
  const { background, text, primary } = theme.colors
  const bgUrl = theme.backgroundImage?.url
  const accentText =
    getContrastRatio(primary, '#fafafa') >= getContrastRatio(primary, '#111111')
      ? '#fafafa'
      : '#111111'

  return (
    <div
      className="relative overflow-hidden rounded-lg border p-3"
      style={{
        backgroundColor: background,
        color: text,
        borderColor: `${text}22`,
        ...(bgUrl
          ? {
              backgroundImage: `url("${bgUrl}")`,
              backgroundSize:
                theme.backgroundImage?.mode === 'tile'
                  ? 'auto'
                  : theme.backgroundImage?.mode === 'contain'
                    ? 'contain'
                    : 'cover',
              backgroundRepeat: theme.backgroundImage?.mode === 'tile' ? 'repeat' : 'no-repeat',
              backgroundPosition: 'center'
            }
          : {})
      }}
    >
      <div
        className="rounded-md px-2.5 py-2"
        style={{
          backgroundColor: bgUrl ? `${background}cc` : 'transparent',
          backdropFilter: bgUrl ? 'blur(8px)' : undefined
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="truncate text-sm font-semibold"
            style={{ fontFamily: theme.fonts?.title?.family || undefined }}
          >
            {theme.title}
          </span>
          {isActive ? (
            <span
              className="flex size-5 shrink-0 items-center justify-center rounded-full"
              style={{ backgroundColor: primary, color: accentText }}
            >
              <Check className="size-3.5" />
            </span>
          ) : (
            <div className="flex shrink-0 items-center gap-1">
              <span
                className="size-3 rounded-full border"
                style={{ backgroundColor: background, borderColor: `${text}55` }}
              />
              <span
                className="size-3 rounded-full border"
                style={{ backgroundColor: text, borderColor: `${text}55` }}
              />
              <span
                className="size-3 rounded-full border"
                style={{ backgroundColor: primary, borderColor: `${text}55` }}
              />
            </div>
          )}
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] opacity-80">
          <span className="truncate font-mono">{background}</span>
          <span
            className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{ backgroundColor: primary, color: accentText }}
          >
            {primary}
          </span>
        </div>
      </div>
    </div>
  )
}
