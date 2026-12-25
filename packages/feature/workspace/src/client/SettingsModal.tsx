'use client';

import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@cockpit/shared-ui';
import { toast } from '@cockpit/shared-ui';
import { isMacClient } from '@cockpit/shared-utils';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { Effect, Fiber, Schedule } from 'effect';
import { TimeZoneSelect } from '@cockpit/feature-agent';
import { notifySettingsChanged } from '@cockpit/shared-api';
import { RemoteAccessSettings } from './RemoteAccessSettings';
import {
  loadSettings,
  saveSettings,
  loadCockpitVersion,
  loadExtensionVersion,
  loadBridgeExtensions,
  reloadBridgeExtensions,
  type BridgeExtensionInfo,
} from './effect/workspaceClient';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const [extensions, setExtensions] = useState<BridgeExtensionInfo[]>([]);
  const [extensionPath, setExtensionPath] = useState<string>('');
  const [appVersion, setAppVersion] = useState<string>('');
  // Versions of the agent CLIs bundled with this build. Diagnostic only — both ship inside
  // their SDKs at a pinned version, so the only way to move them is a Cockpit release.
  const [agentVersions, setAgentVersions] = useState<{ claude: string | null; codex: string | null } | null>(null);

  // Language: 'en', 'zh', or 'auto' (use browser detection)
  const [language, setLanguageState] = useState<string>('auto');
  // Codex next-prompt prediction; absent in settings.json means on.
  const [codexSuggestions, setCodexSuggestions] = useState(true);

  const [clock, setClock] = useState({ on: false, timeZone: '' });

  // Fetch current language setting from backend on open
  useEffect(() => {
    if (!isOpen) return;
    BrowserRuntime.runPromiseExit(loadSettings()).then((exit) => {
      if (exit._tag !== 'Success') return;
      if (exit.value.language) setLanguageState(exit.value.language);
      setCodexSuggestions(exit.value.codexPromptSuggestions !== false);
      setClock({ on: !!exit.value.sidebarClock, timeZone: exit.value.sidebarClockTimeZone ?? '' });
    });
  }, [isOpen]);

  const handleLanguageChange = useCallback((lang: string) => {
    setLanguageState(lang);
    // Save to backend (fire-and-forget)
    BrowserRuntime.runFork(
      saveSettings({ language: lang }).pipe(Effect.orElse(() => Effect.void))
    );
    // Apply immediately
    const effective = lang === 'auto'
      ? (navigator.language.startsWith('zh') ? 'zh' : 'en')
      : lang;
    i18n.changeLanguage(effective);
  }, [i18n]);

  const handleCodexSuggestionsChange = useCallback((enabled: boolean) => {
    setCodexSuggestions(enabled);
    BrowserRuntime.runFork(
      saveSettings({ codexPromptSuggestions: enabled }).pipe(Effect.orElse(() => Effect.void))
    );
  }, []);

  const changeClock = useCallback((next: { on: boolean; timeZone: string }) => {
    setClock(next);
    BrowserRuntime.runFork(
      saveSettings({ sidebarClock: next.on, sidebarClockTimeZone: next.timeZone }).pipe(
        Effect.tap(() => Effect.sync(notifySettingsChanged)),
        Effect.orElse(() => Effect.void),
      )
    );
  }, []);
  const clockOn = clock.on;
  const changeClockZone = useCallback((timeZone: string) => changeClock({ on: clockOn, timeZone }), [changeClock, clockOn]);

  const extensionStatus = extensions.length ? 'installed' as const : 'not-installed' as const;
  const extensionVersion = extensions[0]?.version ?? null;
  const extensionBrowsers = extensions.map((e) => e.browser).filter(Boolean).join(', ');

  // Extension connections are reported by the server (the extension talks to
  // it through the native host), so poll while the panel is open — that also
  // picks up a fresh install without reopening Settings.
  useEffect(() => {
    if (!isOpen) return;
    const fiber = BrowserRuntime.runFork(
      loadBridgeExtensions().pipe(
        Effect.tap((list) => Effect.sync(() => setExtensions(list))),
        Effect.orElse(() => Effect.void),
        Effect.repeat(Schedule.spaced('3 seconds')),
      )
    );
    return () => { BrowserRuntime.runFork(Fiber.interrupt(fiber)); };
  }, [isOpen]);

  // Fetch app version
  useEffect(() => {
    if (!isOpen) return;
    BrowserRuntime.runPromiseExit(loadCockpitVersion()).then((exit) => {
      if (exit._tag !== 'Success') return;
      if (exit.value.version) setAppVersion(exit.value.version);
      if (exit.value.agents) setAgentVersions(exit.value.agents);
    });
  }, [isOpen]);

  // Fetch extension directory path
  useEffect(() => {
    if (!isOpen) return;
    BrowserRuntime.runPromiseExit(loadExtensionVersion()).then((exit) => {
      if (exit._tag === 'Success' && exit.value.path) {
        setExtensionPath(exit.value.path);
      }
    });
  }, [isOpen]);

  if (!isOpen) return null;

  const themeOptions = [
    { value: 'system' as const, label: t('settings.themeSystem'), icon: '💻' },
    { value: 'light' as const, label: t('settings.themeLight'), icon: '☀️' },
    { value: 'dark' as const, label: t('settings.themeDark'), icon: '🌙' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-scrim"
        onClick={onClose}
      />

      {/* Modal */}
      <div className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col bg-card rounded-lg shadow-lv3 mx-4 overflow-hidden">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-medium text-foreground">{t('settings.title')}</h2>
          <button
            onClick={onClose}
            className="p-1 text-muted-foreground hover:text-foreground hover:bg-hover rounded transition-colors"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="overflow-y-auto p-4 space-y-4">
          {/* Theme Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.theme')}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {themeOptions.map((option) => (
                <button
                  key={option.value}
                  onClick={() => setTheme(option.value)}
                  className={`flex flex-col items-center gap-1 p-3 rounded-lg border transition-colors ${
                    theme === option.value
                      ? 'border-brand bg-brand/10 text-brand'
                      : 'border-border hover:border-slate-6 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span className="text-xl">{option.icon}</span>
                  <span className="text-xs font-medium">{option.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Divider */}
          <div className="border-t border-border" />

          {/* Language Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.language')}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { value: 'auto', label: t('settings.languageAuto'), icon: '🌐' },
                { value: 'en', label: 'English', icon: '🇺🇸' },
                { value: 'zh', label: '中文', icon: '🇨🇳' },
              ].map((option) => (
                <button
                  key={option.value}
                  onClick={() => handleLanguageChange(option.value)}
                  className={`flex flex-col items-center gap-1 p-3 rounded-lg border transition-colors ${
                    language === option.value
                      ? 'border-brand bg-brand/10 text-brand'
                      : 'border-border hover:border-slate-6 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span className="text-xl">{option.icon}</span>
                  <span className="text-xs font-medium">{option.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Divider */}
          <div className="border-t border-border" />

          {/* Clock Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.clock')}
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={clock.on}
                onChange={(e) => changeClock({ ...clock, on: e.target.checked })}
                className="mt-0.5 accent-brand"
              />
              <span className="text-xs font-medium text-foreground">{t('settings.clockShow')}</span>
            </label>
            {clock.on && <TimeZoneSelect value={clock.timeZone} onChange={changeClockZone} emptyLabel={t('settings.clockDeviceZone')} />}
          </div>

          {/* Divider */}
          <div className="border-t border-border" />

          {/* Codex Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.codexSection')}
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={codexSuggestions}
                onChange={(e) => handleCodexSuggestionsChange(e.target.checked)}
                className="mt-0.5 accent-brand"
              />
              <span className="space-y-0.5">
                <span className="block text-xs font-medium text-foreground">{t('settings.codexSuggestions')}</span>
                <span className="block text-xs text-muted-foreground leading-relaxed">{t('settings.codexSuggestionsDescription')}</span>
              </span>
            </label>
          </div>

          <RemoteAccessSettings />

          <div className="border-t border-border" />

          {/* Extension Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.browserExtension')}
            </label>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className={`inline-block w-2 h-2 rounded-full flex-shrink-0 ${
                  extensionStatus === 'installed' ? 'bg-green-500' : 'bg-slate-400'
                }`} />
                <span>
                  {extensionStatus === 'installed' && `${t('settings.extensionInstalled')}${extensionVersion ? ` (v${extensionVersion})` : ''}${extensionBrowsers ? ` · ${extensionBrowsers}` : ''}`}
                  {extensionStatus === 'not-installed' && t('settings.extensionNotInstalled')}
                </span>
              </div>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {t('settings.extensionDescription')}
              </p>
              {extensionStatus !== 'installed' && (
                <div className="text-xs text-muted-foreground bg-muted/50 rounded-md p-2 space-y-1">
                  <p className="font-medium text-foreground">{t('settings.installSteps')}</p>
                  <p>{t('settings.step1')} <code className="px-1 py-0.5 bg-muted rounded text-foreground">chrome://extensions</code></p>
                  <p>{t('settings.step2')}</p>
                  <p>{t('settings.step3')}</p>
                  {isMacClient() && <p dangerouslySetInnerHTML={{ __html: t('settings.step4mac') }} />}
                </div>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => {
                    const path = extensionPath || 'chrome-extension';
                    navigator.clipboard.writeText(path);
                    toast(t('toast.copiedName', { name: path }));
                  }}
                  className="px-3 py-1.5 text-xs bg-brand text-white rounded-md hover:bg-brand/90 transition-colors"
                >
                  {t('settings.copyExtensionPath')}
                </button>
                {extensionStatus === 'installed' && (
                  <button
                    onClick={() => {
                      BrowserRuntime.runFork(reloadBridgeExtensions().pipe(Effect.orElse(() => Effect.void)));
                      toast(t('toast.pluginReloading'));
                    }}
                    className="px-3 py-1.5 text-xs border border-border text-foreground rounded-md hover:bg-muted transition-colors"
                  >
                    {t('settings.reloadExtension')}
                  </button>
                )}
              </div>
              {extensionPath && (
                <p className="text-[11px] text-muted-foreground font-mono truncate">{extensionPath}</p>
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="border-t border-border" />

          {/* About Section */}
          <div>
            <label className="block text-sm font-medium text-foreground mb-2">
              {t('settings.about')}
            </label>
            <div className="text-xs text-muted-foreground space-y-1">
              <p>Cockpit{appVersion ? ` v${appVersion}` : ''}</p>
              {(agentVersions?.claude || agentVersions?.codex) && (
                <p className="text-muted-foreground/60">
                  {[
                    agentVersions.claude && `Claude Code ${agentVersions.claude}`,
                    agentVersions.codex && `Codex ${agentVersions.codex}`,
                    t('settings.agentsBundled'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              <p className="text-muted-foreground/60">One seat. One AI. Everything under control.</p>
              {/* The page exists on the dev server only (page.dev.tsx). */}
              {process.env.NODE_ENV === 'development' && (
                <p><a href="/ui-lab" target="_blank" rel="noopener noreferrer" className="text-brand hover:underline">{t('settings.uiLab')}</a></p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
