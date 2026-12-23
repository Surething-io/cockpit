'use client'

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { BrowserRuntime } from '@cockpit/effect-runtime'
import { publishTopic } from '@cockpit/effect-react'
import { Topics } from '@cockpit/effect-services'
import { failureMessage, loadActivity, type ActivityEntry } from '@cockpit/shared-api'
import { isImeKey, MODAL_SHELL_CLASS, toast, useWebSocket } from '@cockpit/shared-ui'
import { GLOBAL_STATE_FEED_URL, formatRelativeTime } from '@cockpit/feature-agent'

interface ActivityModalProps {
  readonly isOpen: boolean
  readonly onClose: () => void
}

/** The ledger link's target, as the OpenProject topic takes it. */
function targetOf(entry: ActivityEntry): { cwd: string; sessionId?: string } | null {
  if (!entry.link?.startsWith('/project?')) return null
  const params = new URLSearchParams(entry.link.slice('/project?'.length))
  const cwd = params.get('cwd')
  if (!cwd) return null
  return { cwd, sessionId: params.get('sessionId') ?? undefined }
}

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path

/** One grid for the header and every row, so the columns line up; the path takes what is left. */
const ROW_GRID = 'grid grid-cols-[6rem_minmax(0,11rem)_minmax(0,11rem)_minmax(0,11rem)_minmax(0,1fr)_1rem] items-center gap-4 px-4'

/** A caller that is a Cockpit agent run (`run:<session id>`) reads as that session. */
function callerLabel(t: (key: string, opts?: Record<string, unknown>) => string, caller: string): string {
  const run = /^run:([0-9a-f]{8})/i.exec(caller)
  return run ? t('activity.runCaller', { id: run[1] }) : caller
}

const ActivityRow = memo(function ActivityRow({
  entry,
  onOpen,
}: {
  entry: ActivityEntry
  onOpen: (entry: ActivityEntry) => void
}) {
  const { t } = useTranslation()
  const target = useMemo(() => targetOf(entry), [entry])
  const open = useCallback(() => onOpen(entry), [onOpen, entry])
  return (
    <button
      type="button"
      disabled={!target}
      onClick={open}
      className={`w-full ${ROW_GRID} py-2 text-left text-xs border-b border-border/60 enabled:hover:bg-hover disabled:cursor-default`}
    >
      <span className="text-muted-foreground" title={new Date(entry.at).toLocaleString()}>
        {formatRelativeTime(t, entry.at)}
      </span>
      <span className="truncate text-foreground" title={entry.caller}>{callerLabel(t, entry.caller)}</span>
      <span className="truncate font-mono text-foreground">{entry.command}</span>
      <span className="truncate text-foreground" title={entry.cwd}>{entry.cwd ? baseName(entry.cwd) : '—'}</span>
      <span className="truncate font-mono text-muted-foreground" title={entry.cwd}>{entry.cwd ?? ''}</span>
      {target ? <ExternalLink className="w-3.5 h-3.5 text-muted-foreground" /> : <span />}
    </button>
  )
})

/**
 * The board's Activity view (PDR-0004): what `cockpit` commands changed, from
 * any caller — an agent in another terminal, a script, a Cockpit session.
 * Read from the ledger server.mjs keeps (activityLedger.mjs); refetched on each
 * `activity-appended` nudge while open. A row opens where the change landed.
 */
export function ActivityModal({ isOpen, onClose }: ActivityModalProps) {
  const { t } = useTranslation()
  const [entries, setEntries] = useState<ReadonlyArray<ActivityEntry>>([])
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')

  const reload = useCallback(() => {
    void BrowserRuntime.runPromiseExit(loadActivity()).then((exit) => {
      if (exit._tag === 'Success') setEntries(exit.value)
      else toast(failureMessage(exit.cause, t('activity.loadFailed')), 'error')
      setLoaded(true)
    })
  }, [t])

  useEffect(() => {
    if (isOpen) reload()
    else setQuery('')
  }, [isOpen, reload])

  const onMessage = useCallback((raw: unknown) => {
    if ((raw as { type?: string })?.type === 'activity-appended') reload()
  }, [reload])
  useWebSocket({ url: GLOBAL_STATE_FEED_URL, enabled: isOpen, onMessage })

  useEffect(() => {
    if (!isOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (isImeKey(event)) return
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isOpen, onClose])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return entries
    return entries.filter((e) => `${e.caller}\n${e.command}\n${e.cwd ?? ''}`.toLowerCase().includes(needle))
  }, [entries, query])

  const openEntry = useCallback((entry: ActivityEntry) => {
    const target = targetOf(entry)
    if (!target) return
    publishTopic(Topics.OpenProject, {
      cwd: target.cwd,
      ...(target.sessionId ? { sessionId: target.sessionId, switchToAgent: true } : {}),
    })
    onClose()
  }, [onClose])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-scrim" onClick={onClose} />
      <div className={MODAL_SHELL_CLASS}>
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">{t('activity.title')}</h2>
            <p className="text-xs text-muted-foreground truncate">{t('activity.subtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('activity.search')}
              className="px-2 py-1 text-xs border border-border rounded bg-card text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <button onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto">
          {filtered.length > 0 && (
            <div className={`sticky top-0 z-10 ${ROW_GRID} py-1.5 bg-card border-b border-border text-[11px] text-muted-foreground`}>
              <span>{t('activity.colTime')}</span>
              <span>{t('activity.colCaller')}</span>
              <span>{t('activity.colCommand')}</span>
              <span>{t('activity.colProject')}</span>
              <span>{t('activity.colPath')}</span>
              <span />
            </div>
          )}
          {loaded && filtered.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-muted-foreground whitespace-pre-line">
              {query.trim() ? t('activity.noMatch') : t('activity.empty')}
            </div>
          ) : (
            // Keyed from the oldest end: a new entry is prepended, so this keeps
            // the existing rows' keys (and their memo) when the list refetches.
            filtered.map((entry, i) => <ActivityRow key={`${entry.at}-${filtered.length - i}`} entry={entry} onOpen={openEntry} />)
          )}
        </div>
      </div>
    </div>
  )
}
