import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TranscriptWrite } from '@cockpit/effect-services';

/** Search and storage use the same project-relative key, including deleted files. */
export function projectWritePath(cwd: string, file: string) {
  const path = relative(cwd, resolve(cwd, file));
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return null;
  return path.split(sep).join('/');
}

type Fields = Record<string, unknown>;
const record = (x: unknown): x is Fields => !!x && typeof x === 'object' && !Array.isArray(x);
const literal = (s: string) => /^(?:'([^']+)'|"([^"]+)")$/.exec(s)?.slice(1).find(Boolean);

// Recognize only static path expressions. No evaluation, shell expansion, or
// storage of scripts, arguments, file contents or tool output in the index.
function pythonPath(expr: string, vars: Map<string, string>): string | undefined {
  const s = expr.trim();
  const direct = literal(s);
  if (direct) return direct;
  const path = /^(?:pathlib\.)?Path\(([^()]+)\)$/.exec(s);
  if (path) return literal(path[1]) ?? vars.get(path[1]);
  const pair = /^(\w+)\s*([/+])\s*(.+)$/.exec(s);
  if (!pair) return vars.get(s);
  const base = vars.get(pair[1]);
  const child = literal(pair[3]);
  return base && child ? (pair[2] === '/' ? join(base, child) : base + child) : undefined;
}

function pythonWrites(lines: string[], add: (path?: string) => void) {
  const vars = new Map<string, string>();
  // A simple helper can take a path as its first argument. Only follow
  // literal calls to a helper whose body actually writes that argument.
  const writers = new Set<string>();
  let helper: RegExpExecArray | null = null;
  for (const line of lines) {
    if (/^\S/.test(line)) helper = /^def\s+(\w+)\((\w+)[,)]/.exec(line);
    const call = /^(\w+)\(([^,()]+)[,)]/.exec(line);
    if (call && writers.has(call[1])) add(pythonPath(call[2], vars));
    for (const assignment of line.matchAll(/(?:^|;)\s*(\w+)\s*=\s*([^;]+)/g)) {
      const value = pythonPath(assignment[2], vars);
      if (value) vars.set(assignment[1], value);
      else vars.delete(assignment[1]);
    }
    const write = /^\s*((?:pathlib\.)?Path\([^()]+\)|\w+)\.(?:write_text|write_bytes|unlink|touch)\s*\(/.exec(line);
    if (write && helper?.[2] !== write[1]) add(pythonPath(write[1], vars));
    const open = /(?:^|;)\s*(?:with\s+)?open\(([^,]+),\s*['"][wax][bt+]*['"]/.exec(line);
    if (helper && (open?.[1] ?? write?.[1]) === helper[2]) writers.add(helper[1]);
    else if (open) add(pythonPath(open[1], vars));
  }
}

/** Hints only. A successful script can still have skipped a branch or written identical bytes. */
export function shellWritePaths(command: string, cwd?: string): string[] {
  if (!command || command.length > 256_000 || !/(?:>|write_|open\(|\.unlink\(|\.touch\(|sed\s+-i)/.test(command)) return [];
  // Codex command events may carry a file URL even when session_meta uses a path.
  if (cwd?.startsWith('file:')) cwd = fileURLToPath(cwd);
  const paths = new Set<string>();
  const vars = new Map<string, string>();
  const add = (path?: string) => {
    if (!path || path.length > 4096 || /[\x00\r\n$*?]/.test(path) || path.startsWith('/dev/')) return;
    paths.add(cwd && !isAbsolute(path) ? join(cwd, path) : path);
  };
  const lines = command.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length > 8192) continue;
    const cd = /^cd\s+("[^"]+"|'[^']+'|[^\s;&]+)(?:\s*(?:;|&&)|$)/.exec(line);
    if (cd) {
      const dir = literal(cd[1]) ?? cd[1];
      cwd = isAbsolute(dir) ? dir : cwd ? join(cwd, dir) : dir;
    }
    const cmd = line.slice(cd?.[0].length ?? 0).trim();
    const assignment = /^(\w+)=("[^"]+"|'[^']+'|[\w./-]+)$/.exec(cmd);
    if (assignment) vars.set(assignment[1], literal(assignment[2]) ?? assignment[2]);
    const redirect = /^(?:cat|echo|printf|sed)\s(?:"[^"]*"|'[^']*'|[^"'>])*>>?\s*("[^"]+"|'[^']+'|[^\s;&<>]+)/.exec(cmd);
    const sed = /^sed\s+-i\b.*\s+("[^"]+"|'[^']+'|[^\s;]+)$/.exec(cmd);
    const token = redirect?.[1] ?? sed?.[1];
    if (token) add((literal(token) ?? token).replace(/^\$(\w+)/, (raw, name) => vars.get(name) ?? raw));
    const heredoc = /<<\s*['"]?(\w+)['"]?\s*$/.exec(cmd);
    if (!heredoc) continue;
    const start = ++i;
    while (i < lines.length && lines[i] !== heredoc[1]) i++;
    if (/^python(?:3)?\s/.test(cmd)) pythonWrites(lines.slice(start, i), add);
  }
  return [...paths];
}

export function writeTargets(toolId: string, tool: string, input: Fields, cwd?: string): TranscriptWrite[] {
  const paths: string[] = [];
  if ((tool === 'Bash' || tool === 'PowerShell') && typeof input.command === 'string') {
    return shellWritePaths(input.command, cwd).map(path => ({ toolId, tool, path, inferred: true }));
  }
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit', 'write'].includes(tool)) {
    const path = input.file_path ?? input.notebook_path ?? input.path;
    if (typeof path === 'string') paths.push(path);
  } else if (tool === 'ApplyPatch') {
    if (Array.isArray(input.changes)) {
      for (const change of input.changes) {
        if (record(change) && typeof change.path === 'string') paths.push(change.path);
      }
    } else if (record(input.changes)) {
      for (const [path, change] of Object.entries(input.changes)) {
        paths.push(path);
        if (record(change) && typeof change.move_path === 'string') paths.push(change.move_path);
      }
    }
  }
  return paths.filter(Boolean).map(path => ({ toolId, tool, path }));
}

/** Codex completed items carry actual paths, including calls nested in an exec script. */
export function codexWrites(payload: Fields, timestamp?: string): TranscriptWrite[] {
  const item = payload.type === 'item_completed' && record(payload.item) ? payload.item : payload;
  const id = item.id ?? item.call_id;
  if (typeof id !== 'string' || !id) return [];
  let targets: TranscriptWrite[];
  if ((item.type === 'FileChange' && item.status === 'completed') ||
      (item.type === 'patch_apply_end' && item.success === true)) {
    targets = writeTargets(id, 'ApplyPatch', item);
  } else if ((item.type === 'CommandExecution' || item.type === 'exec_command_end') &&
      item.exit_code === 0 && (!item.status || item.status === 'completed')) {
    const command = Array.isArray(item.command) ? item.command.at(-1) : item.command;
    targets = writeTargets(id, 'Bash', { command }, typeof item.cwd === 'string' ? item.cwd : undefined);
  } else return [];
  return targets.map(target => ({ ...target, timestamp }));
}
