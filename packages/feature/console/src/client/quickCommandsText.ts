import type { CustomCommand } from '@/app/api/services/config/route';

/**
 * Plain-text form of a custom-command list, one command per line:
 *
 *   pg: psql -h localhost -U postgres
 *   gitpull: git pull --rebase
 *
 * The name is everything before the FIRST colon and may only hold the
 * characters slash completion can match (`[A-Za-z0-9_-]`, the same set the
 * server sanitizer keeps), so a colon inside the command — URLs, `host:port` —
 * never shifts the split. A line whose prefix is not such a name is a syntax
 * error rather than a guess: silently deriving a name would make the stored
 * list differ from what the user typed.
 *
 * There is no newline escape: a command is one shell line, and a `\n` inside
 * it (`printf 'a\nb'`) must survive the round trip literally.
 */
const LINE = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$/;

export function formatCommandsText(commands: CustomCommand[]): string {
  // A stored command can only hold a real newline via hand-edited config;
  // flatten it so it cannot split into a second, nameless line.
  return commands.map((c) => `${c.name}: ${c.command.replace(/\r?\n/g, ' ')}`).join('\n');
}

export type ParseCommandsResult =
  | { ok: true; commands: CustomCommand[] }
  | { ok: false; line: number };

export function parseCommandsText(text: string): ParseCommandsResult {
  const commands: CustomCommand[] = [];
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    if (!rawLine.trim()) continue;
    const match = rawLine.match(LINE);
    if (!match || !match[2]) return { ok: false, line: index + 1 };
    commands.push({ name: match[1], command: match[2] });
  }
  return { ok: true, commands };
}
