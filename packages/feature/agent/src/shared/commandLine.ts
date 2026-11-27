/**
 * Which lines of a message are commands — the rule resolveCommandPrompt dispatches on,
 * shared so the composer can mark the same lines the server will act on.
 *
 * A command is LINE-LED: the first token of a line (leading whitespace allowed) is `/name`,
 * `/@name` or `@name`. A marker anywhere later in the line is prose. Whether the token is
 * a command is the registry's call, never a character class (see COMMAND_LINE_RE):
 *
 * - `/name`, `/@name` — a builtin or user skill named exactly `name`.
 * - `@name`           — a Bot named exactly `name`; failing that, a session Bot whose title
 *                       the rest of the line starts with (matchSessionMention: longest title,
 *                       case-insensitive). An ambiguous title or the sending session itself
 *                       is refused by the server, so it is not a command here either.
 *
 * The server (server/lib/slashCommands.ts) does more with a line than this — local vs
 * delegated Bots, the "not recognised" notes — but it decides WHETHER a line is a command
 * with this same regex and the same lookups, in the same order.
 */

import { matchSessionMention, type MentionableSession } from './sessionMention';

// One command line: `/skill …`, `/@skill …` or `@bot …` at the start of a line
// (leading whitespace allowed). `/@` must precede `/` in the alternation so
// `/@research` is never read as a main-session skill named `@research`. The
// verb is every non-space char up to the first whitespace — deliberately NO character class.
//
// This regex only TOKENIZES; the registry lookups are the gate (`isKnown()` in
// slashCommands, `CommandRegistry` here). Widening it is
// therefore free: a line the registry doesn't recognize (`/Users/me/foo.ts`,
// `@somebody`) falls through to the untouched-prose path exactly as before.
// A character class here, by contrast, is a silent killer — it rejected
// `/5e` (digit-first) BEFORE the registry was ever consulted, so a skill that
// was registered, listed, and offered by autocomplete still no-opped with no
// error. Skill names legitimately carry digits/`_`/`:`/`.` (see
// sanitizeName in parseSkillMd.ts), so no class can track them without drifting
// again. Let the registry decide what exists.
export const COMMAND_LINE_RE = /^\s*(\/@|\/|@)(\S+?)(?:\s+|$)/;

export interface CommandRegistry {
  /** A builtin or user skill, by bare name (`cr`, not `/cr`). */
  isSkill: (name: string) => boolean;
  /** A directory Bot, by bare name. */
  isBot: (name: string) => boolean;
  /** Session Bots addressable as `@<title>`. */
  sessions: ReadonlyArray<MentionableSession>;
  /** The session the message is sent in — it cannot address itself. */
  selfSessionId?: string;
}

export interface CommandSpan {
  kind: 'skill' | 'bot' | 'session';
  /** Offsets of the command token within the line: the marker through the name or title. */
  start: number;
  end: number;
}

/** The command token a line leads with, or null when the server would read it as prose. */
export function matchCommandLine(line: string, registry: CommandRegistry): CommandSpan | null {
  const m = line.match(COMMAND_LINE_RE);
  if (!m) return null;
  const [, marker, name] = m;
  const start = line.indexOf(marker);
  if (marker !== '@') {
    return registry.isSkill(name) ? { kind: 'skill', start, end: start + marker.length + name.length } : null;
  }
  if (registry.isBot(name)) return { kind: 'bot', start, end: start + 1 + name.length };
  const mention = matchSessionMention(line.slice(start + 1), registry.sessions);
  if (mention?.kind !== 'match') return null;
  if (registry.selfSessionId && mention.session.sessionId === registry.selfSessionId) return null;
  // The title as it appears in the line; matchSessionMention matched it by length.
  return { kind: 'session', start, end: start + 1 + mention.title.length };
}

/**
 * What one Backspace / Delete removes when the caret is on a command token: the whole token,
 * since half of `/cc` is not a command, plus the one space typed after it so the line's text
 * does not start with a stray blank. Returns `[start, end)` offsets into `text`, or null when
 * the key should do its ordinary one-character delete.
 *
 * Backspace takes a token when the caret is inside it or right after it; Delete when the
 * caret is right before it or inside it — the side each key reaches toward.
 */
export function commandDeleteRange(
  text: string,
  caret: number,
  key: 'Backspace' | 'Delete',
  match: (line: string) => CommandSpan | null,
): [number, number] | null {
  const lineStart = caret === 0 ? 0 : text.lastIndexOf('\n', caret - 1) + 1;
  const nl = text.indexOf('\n', lineStart);
  const line = text.slice(lineStart, nl === -1 ? text.length : nl);
  const span = match(line);
  if (!span) return null;
  const at = caret - lineStart;
  const hit = key === 'Backspace' ? at > span.start && at <= span.end : at >= span.start && at < span.end;
  if (!hit) return null;
  const end = line[span.end] === ' ' ? span.end + 1 : span.end;
  return [lineStart + span.start, lineStart + end];
}
