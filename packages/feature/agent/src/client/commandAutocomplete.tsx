'use client';

import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { isImeKey } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { loadBots, loadSessionBots, onBotsChanged, onSkillsChanged, type BotInfo } from '@cockpit/shared-api';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadSkills as loadSkillsEff, loadSlashCommands } from './effect/agentClient';
import { matchCommandLine, type CommandSpan } from '../shared/commandLine';
import type { MentionableSession } from '../shared/sessionMention';
import { COMMAND_CHIP_BASE_CLASS } from './CommandTextarea';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// ============================================
// Shared line-led `/`, `/@`, and `@` autocomplete for plain <textarea> hosts.
//
// Desktop chat, mobile chat, and scheduled tasks use the same registry and menu.
//
// Not to be confused with SlashCommandMenu.tsx — that one drives a TipTap
// editor (markdown block formatting) and shares nothing with this.
//
// Selection only inserts the picked token and a space into the text. Expansion
// happens server-side in resolveCommandPrompt, which is on the dispatch path
// for typed chat messages AND for scheduled tasks alike — which is why this is
// meaningful in the scheduler, not just decoration.
// ============================================

export interface CommandInfo {
  name: string;
  description: string;
  // `'global' | 'project'` (`.claude/commands/*.md`) used to be valid sources;
  // that mechanism was retired with Claude Code's commands convention.
  source: 'builtin' | 'skill' | 'bot' | 'session';
  // Only present when source === 'skill'
  skillPath?: string;
  argumentHint?: string;
  /** Only for source === 'session': titles may repeat, so rows need their own key. */
  sessionKey?: string;
  /** Only for source === 'session': the session it addresses. */
  sessionId?: string;
  /** Only for source === 'session': that session's project. */
  cwd?: string;
}

/** A session Bot's project, shown beside its name so two same-named sessions can be told apart. */
const projectName = (cwd: string) => pathBaseName(cwd);

interface SkillInfo {
  id: string;
  path: string;
  name: string;
  description: string;
  icon?: string;
  argumentHint?: string;
  valid: boolean;
}

interface UseCommandAutocompleteOptions {
  /** Current textarea text. */
  value: string;
  /** Called with the spliced text when a command is picked. */
  onChange: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Mobile starts loading only after the first focus, off the session-open path. */
  registryEnabled?: boolean;
  /** Whether the composer can currently show its suggestions. */
  menuEnabled?: boolean;
  /**
   * Host-only entries merged ahead of the server list — e.g. ChatInput's
   * `/plan`, which is intercepted client-side in Chat.tsx and therefore must
   * NOT appear in hosts that don't implement it (the scheduler dispatch path
   * never reaches that interception, so a listed `/plan` would be a dead item).
   */
  extraCommands?: CommandInfo[];
  /** The session this composer sends into: it is left out of the `@` menu, since a session
   *  cannot @-mention itself (the server refuses that line too). */
  selfSessionId?: string;
}

export interface CommandAutocomplete {
  isOpen: boolean;
  items: CommandInfo[];
  selectedIndex: number;
  /** The marker the user actually typed (`/`, `/@`, or `@`), for faithful display. */
  marker: string;
  listRef: RefObject<HTMLDivElement | null>;
  selectCommand: (cmd: CommandInfo) => void;
  /**
   * Returns true when the key was consumed (and already had
   * preventDefault + stopPropagation applied). Hosts must bail out of their own
   * handling when it returns true.
   *
   * stopPropagation is deliberate: ScheduleTaskPopover listens for Escape and
   * Cmd+Enter on its ROOT div and the textarea's events bubble there, so
   * without it, dismissing the menu with Escape would close the whole dialog.
   */
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Keep the caret offset in sync — call from onChange and onSelect. */
  trackCaret: (el: HTMLTextAreaElement) => void;
  /** The command token a line leads with, as the server will read it (see useCommandRegistry). */
  matchLine: LineMatcher;
}

export type LineMatcher = (line: string) => CommandSpan | null;

export interface CommandRegistryState {
  commands: CommandInfo[];
  skills: CommandInfo[];
  bots: CommandInfo[];
  sessionBots: CommandInfo[];
  /** Re-read session Bots now; their titles change on any rename anywhere. */
  refreshSessionBots: () => Promise<void>;
  /**
   * Which lines are commands, by the server's own rule (shared/commandLine): line-led, and
   * only names these lists know. Stable until a list changes, so hosts can memo on it.
   */
  matchLine: LineMatcher;
}

/**
 * The commands, skills, Bots and session Bots a composer can address, loaded once and kept
 * current on the skills / Bots buses. Feeds the autocomplete menu and, through matchLine,
 * the command highlighting in the composer and in task previews.
 */
export function useCommandRegistry({ extraCommands, selfSessionId, enabled = true }: {
  extraCommands?: CommandInfo[];
  selfSessionId?: string;
  enabled?: boolean;
} = {}): CommandRegistryState {
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [skills, setSkills] = useState<CommandInfo[]>([]);
  const [bots, setBots] = useState<CommandInfo[]>([]);
  const [sessionBots, setSessionBots] = useState<CommandInfo[]>([]);

  // Load command list (builtin only; project/global `.claude/commands/*.md`
  // sourcing was retired with Claude Code's commands convention)
  useEffect(() => {
    if (!enabled) return;
    BrowserRuntime.runPromiseExit(loadSlashCommands<CommandInfo>()).then((exit) => {
      if (exit._tag === 'Success') {
        setCommands(exit.value as CommandInfo[]);
      } else {
        console.error('Failed to load commands:', exit.cause);
      }
    });
  }, [enabled]);

  // Load skills (separate endpoint, globally-configured, ~/.cockpit/skills.json)
  const loadSkills = useCallback(async () => {
    const exit = await BrowserRuntime.runPromiseExit(loadSkillsEff());
    if (exit._tag === 'Success') {
      const data = (exit.value as { skills?: SkillInfo[] }).skills
        ?? (exit.value as unknown as SkillInfo[]);
      const list = Array.isArray(data) ? data : [];
      const mapped: CommandInfo[] = list
        .filter((s) => s.valid && !!s.name)
        .map((s) => ({
          name: `/${s.name}`,
          description: s.description || '',
          source: 'skill' as const,
          skillPath: s.path,
          argumentHint: s.argumentHint,
        }));
      setSkills(mapped);
    } else {
      console.error('Failed to load skills:', exit.cause);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    loadSkills();
    // Re-load when SkillsModal notifies the skills list changed
    return onSkillsChanged(loadSkills);
  }, [enabled, loadSkills]);

  // Same rule as session Bots below: refreshes overlap, only the latest may land, or a
  // read that started before a change and finished after it would put back the old list.
  const botsRequest = useRef(0);
  const refreshBots = useCallback(async () => {
    const request = ++botsRequest.current;
    const exit = await BrowserRuntime.runPromiseExit(loadBots());
    if (request !== botsRequest.current) return;
    if (exit._tag === 'Success') {
      setBots(exit.value.flatMap((bot: BotInfo) =>
        bot.valid ? [{ name: `@${bot.name}`, description: bot.description, source: 'bot' as const }] : []));
    } else {
      console.error('Failed to load bots:', exit.cause);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refreshBots();
    return onBotsChanged(refreshBots);
  }, [enabled, refreshBots]);

  // Session Bots (sessions ticked "can be @-mentioned") are named by their CURRENT title,
  // which can change on any rename anywhere — so they are read up front (a highlighted
  // `@<title>` line needs them before any menu opens), on the Bots bus, and again each time
  // an `@` menu opens (useCommandAutocomplete). A local read is a few milliseconds.
  // Refreshes overlap (menu open + bus event); only the latest may land, or an older
  // response finishing last would put back a list from before the change.
  const sessionBotsRequest = useRef(0);
  const refreshSessionBots = useCallback(async () => {
    const request = ++sessionBotsRequest.current;
    const exit = await BrowserRuntime.runPromiseExit(loadSessionBots());
    if (request !== sessionBotsRequest.current) return;
    if (exit._tag === 'Success') {
      // Only a session whose title is a valid name has one; others are listed in the Bots
      // panel (with the reason) but cannot be typed.
      setSessionBots(exit.value.flatMap((bot) => bot.name && bot.engine
        ? [{
          name: `@${bot.name}`,
          description: projectName(bot.cwd),
          source: 'session' as const,
          sessionKey: `${bot.cwd}\n${bot.sessionId}`,
          sessionId: bot.sessionId,
          cwd: bot.cwd,
        }]
        : []));
    } else {
      console.error('Failed to load session Bots:', exit.cause);
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    void refreshSessionBots();
    return onBotsChanged(refreshSessionBots);
  }, [enabled, refreshSessionBots]);

  const matchLine = useMemo<LineMatcher>(() => {
    const skillNames = new Set([...(extraCommands ?? []), ...commands, ...skills].map((c) => c.name.slice(1)));
    const botNames = new Set(bots.map((b) => b.name.slice(1)));
    const sessions: MentionableSession[] = sessionBots.map((b) => ({
      title: b.name.slice(1), cwd: b.cwd ?? '', sessionId: b.sessionId ?? '',
    }));
    const registry = { isSkill: (n: string) => skillNames.has(n), isBot: (n: string) => botNames.has(n), sessions, selfSessionId };
    return (line) => matchCommandLine(line, registry);
  }, [extraCommands, commands, skills, bots, sessionBots, selfSessionId]);

  return { commands, skills, bots, sessionBots, refreshSessionBots, matchLine };
}

export function useCommandAutocomplete({
  value,
  onChange,
  textareaRef,
  extraCommands,
  selfSessionId,
  registryEnabled = true,
  menuEnabled = true,
}: UseCommandAutocompleteOptions): CommandAutocomplete {
  const { commands, skills, bots, sessionBots, refreshSessionBots, matchLine } = useCommandRegistry({
    extraCommands, selfSessionId, enabled: registryEnabled,
  });
  const [caret, setCaret] = useState(value.length);
  const [selectedIndex, setSelectedIndex] = useState(0);
  // Start dismissed when the host opens with pre-filled text (editing an
  // existing scheduled task whose message is exactly `/qa` would otherwise pop
  // the menu open on mount). Any edit clears this.
  const [dismissed, setDismissed] = useState(() => value.length > 0);
  const listRef = useRef<HTMLDivElement>(null);

  // The line containing the caret — commands are line-led, so autocomplete keys
  // off the current line, not the whole (possibly multi-line) input.
  const activeLine = useMemo(() => {
    const lineStart = caret === 0 ? 0 : value.lastIndexOf('\n', caret - 1) + 1;
    const nl = value.indexOf('\n', caret);
    const lineEnd = nl === -1 ? value.length : nl;
    return { text: value.slice(lineStart, lineEnd), start: lineStart, end: lineEnd };
  }, [value, caret]);

  // The command being typed on the active line: a `/`, `/@`, or `@` marker followed by
  // a partial verb with nothing after it yet (a trailing space starts the body
  // and dismisses the menu). `@` selects Bots; `/` and `/@` select skills.
  //
  // `@` also selects favorited sessions, whose titles are free text (spaces, CJK), so
  // for `@` the whole rest of the line is the query (`text`). A favorite row stays
  // listed while that text is still part of its title; once the line runs past the
  // title (the task has started), nothing matches and the menu closes by itself.
  const commandQuery = useMemo(() => {
    // Narrower than the server's COMMAND_LINE_RE on purpose: this only decides when to
    // offer the menu. Whether a line IS a command is matchLine's call (shared/commandLine).
    const m = activeLine.text.match(/^\s*(\/@|\/|@)([a-zA-Z0-9-]*)$/);
    if (m) return { marker: m[1], verb: m[2].toLowerCase(), text: m[2] };
    const at = activeLine.text.match(/^\s*@(\S.*)$/);
    return at ? { marker: '@', verb: null, text: at[1] } : null;
  }, [activeLine.text]);

  const atMenu = registryEnabled && menuEnabled && commandQuery?.marker === '@';
  useEffect(() => {
    if (atMenu) void refreshSessionBots();
  }, [atMenu, refreshSessionBots]);

  // Command filtering: useMemo derived computation, eliminates setState churn per keystroke.
  // Commands first, then skills — grouped display preserves the two sections.
  const items = useMemo(() => {
    if (!commandQuery) return [];
    const { verb, text } = commandQuery;
    const match = (cmd: CommandInfo) => verb !== null && cmd.name.slice(1).toLowerCase().startsWith(verb);
    if (commandQuery.marker === '@') {
      // Directory Bots first, then session Bots: the order the server resolves a line in.
      const query = text.toLowerCase();
      // A complete title followed by a space is a picked target (it is exactly what
      // selecting a row inserts): the task starts here, so close rather than keep
      // offering longer titles that contain it and swallowing the next Enter.
      if (/\s$/.test(query) && sessionBots.some((f) => f.name.slice(1).toLowerCase() === query.trimEnd())) return [];
      // The composer's own session is never a target (the server refuses it too).
      const titled = sessionBots.filter((f) => f.sessionId !== selfSessionId).filter((f) => f.name.slice(1).toLowerCase().includes(query));
      const prefix = titled.filter((f) => f.name.slice(1).toLowerCase().startsWith(query));
      return [...bots.filter(match), ...prefix, ...titled.filter((f) => !prefix.includes(f))];
    }
    return [...(extraCommands ?? []).filter(match), ...commands.filter(match), ...skills.filter(match)];
  }, [commandQuery, extraCommands, commands, skills, bots, sessionBots, selfSessionId]);

  const isOpen = menuEnabled && !dismissed && !!commandQuery && items.length > 0;
  const activeIndex = selectedIndex < items.length ? selectedIndex : 0;

  // Reset selected index and dismiss state when the text changes
  const prevValueRef = useRef(value);
  useLayoutEffect(() => {
    if (prevValueRef.current !== value) {
      queueMicrotask(() => setSelectedIndex(0));
      if (dismissed) queueMicrotask(() => setDismissed(false));
      prevValueRef.current = value;
    }
  }, [value, dismissed]);

  // Scroll selected item into view
  useLayoutEffect(() => {
    if (isOpen && listRef.current) {
      const selectedItem = listRef.current.children[activeIndex] as HTMLElement;
      if (selectedItem) {
        selectedItem.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [activeIndex, isOpen]);

  const trackCaret = useCallback((el: HTMLTextAreaElement) => {
    setCaret(el.selectionStart ?? 0);
  }, []);

  const selectCommand = useCallback((command: CommandInfo) => {
    // Preserve the marker the user typed; only
    // replace the command token on the active line, leaving other lines intact.
    const marker = commandQuery?.marker ?? '/';
    const insert = `${marker}${command.name.slice(1)} `;
    const before = value.slice(0, activeLine.start);
    const after = value.slice(activeLine.end);
    const pos = before.length + insert.length;
    onChange(before + insert + after);
    setCaret(pos);
    // Keep focus inside the tap handler so mobile browsers can keep the keyboard open.
    textareaRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(pos, pos);
    });
  }, [value, activeLine, commandQuery, onChange, textareaRef]);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    // IME composition (e.g. Chinese pinyin) must reach the textarea untouched.
    if (isImeKey(e)) return false;
    if (!isOpen || items.length === 0) return false;

    const consume = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    if (e.key === 'ArrowDown') {
      consume();
      setSelectedIndex((activeIndex + 1) % items.length);
      return true;
    }
    if (e.key === 'ArrowUp') {
      consume();
      setSelectedIndex((activeIndex - 1 + items.length) % items.length);
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      consume();
      selectCommand(items[activeIndex]);
      return true;
    }
    if (e.key === 'Escape') {
      // Soft dismiss (not a query clear) — and crucially, does NOT bubble to a
      // host dialog's close-on-Escape.
      consume();
      setDismissed(true);
      return true;
    }
    return false;
  }, [isOpen, items, activeIndex, selectCommand]);

  return {
    isOpen,
    items,
    selectedIndex: activeIndex,
    marker: commandQuery?.marker ?? '/',
    listRef,
    selectCommand,
    handleKeyDown,
    trackCaret,
    matchLine,
  };
}

// ============================================
// Menu
// ============================================

interface CommandAutocompleteMenuProps {
  ac: CommandAutocomplete;
  /** Positioning is the host's call — anchored above the chat bar, below the
   * scheduler textarea. Everything else (scroll, chrome) is shared. */
  className?: string;
}

export function CommandAutocompleteMenu({ ac, className = '' }: CommandAutocompleteMenuProps) {
  const { t } = useTranslation();
  const { isOpen, items, selectedIndex, marker, listRef, selectCommand } = ac;

  const getSourceLabel = (source: CommandInfo['source']) => {
    switch (source) {
      case 'builtin':
        return t('common.builtin');
      case 'skill':
        return 'Skill';
      case 'bot':
        return 'Bot';
      case 'session':
        return t('bots.sessionBadge');
    }
  };

  const getSourceColor = (source: CommandInfo['source']) => {
    switch (source) {
      case 'builtin':
        return 'bg-brand/15 text-brand dark:bg-brand/25 dark:text-teal-11';
      case 'skill':
        return 'bg-violet-9/15 text-violet-11 dark:bg-violet-9/25';
      case 'bot':
        return 'bg-teal-9/15 text-teal-11 dark:bg-teal-9/25 dark:text-teal-11';
      case 'session':
        return 'bg-amber-9/15 text-amber-11 dark:bg-amber-9/25 dark:text-amber-11';
    }
  };

  if (!isOpen || items.length === 0) return null;

  return (
    <div
      ref={listRef}
      className={`overflow-y-auto bg-card border border-border rounded-lg shadow-lv2 ${className}`}
    >
      {items.map((cmd, index) => {
        const prev = index > 0 ? items[index - 1] : null;
        const isFirstSkill = cmd.source === 'skill' && (!prev || prev.source !== 'skill');
        // Directory Bots and session Bots are ONE list, under one header.
        const isBotLike = (c: CommandInfo | null) => c?.source === 'bot' || c?.source === 'session';
        const isFirstBot = isBotLike(cmd) && !isBotLike(prev);
        const isFirstCommand = cmd.source === 'builtin' && index === 0;
        return (
          <div key={cmd.sessionKey ?? cmd.name}>
            {isFirstCommand && (
              <div className="px-4 py-1 text-[10px] uppercase tracking-wider text-muted-foreground bg-muted/40">
                Commands
              </div>
            )}
            {isFirstSkill && (
              <div className="px-4 py-1 text-[10px] uppercase tracking-wider text-muted-foreground bg-muted/40">
                Skills
              </div>
            )}
            {isFirstBot && (
              <div className="px-4 py-1 text-[10px] uppercase tracking-wider text-muted-foreground bg-muted/40">
                Bots
              </div>
            )}
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => selectCommand(cmd)}
              className={`block w-full px-4 py-2 text-left cursor-pointer pointer-coarse:min-h-11 ${
                index === selectedIndex
                  ? 'bg-brand/10'
                  : 'hover:bg-hover'
              }`}
            >
              <span className="flex items-center gap-3">
                {/* The same chip the line shows once picked: in the composer and in the sent message. */}
                <span className={`${COMMAND_CHIP_BASE_CLASS} max-w-[65%] shrink-0 truncate text-sm`}>
                  {marker + cmd.name.slice(1)}
                </span>
                <span className="flex-1 text-sm text-muted-foreground truncate">
                  {/* Builtins from the package's skills/ dir describe THEMSELVES:
                      the text below is their SKILL.md frontmatter `description`,
                      served by /api/commands. Do NOT add commands.<verb> keys for
                      them — a translation there silently overrides the file and
                      the two drift (that is exactly what happened to /go and /cg
                      before the keys were removed). The lookup survives only for
                      client-side commands that have no SKILL.md to describe them,
                      i.e. ChatInput's `/plan`, whose sole zh source is i18n. */}
                  {cmd.source === 'builtin'
                    ? t(`commands.${cmd.name.slice(1)}`, { defaultValue: cmd.description })
                    : cmd.description}
                </span>
                <span
                  className={`shrink-0 text-xs px-1.5 py-0.5 rounded ${getSourceColor(cmd.source)}`}
                >
                  {getSourceLabel(cmd.source)}
                </span>
              </span>
              {cmd.source === 'skill' && cmd.argumentHint && (
                <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                  {cmd.argumentHint}
                </span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}
