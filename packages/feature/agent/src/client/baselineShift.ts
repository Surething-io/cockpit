/**
 * Telling a turn's authored work apart from a shift of its baseline.
 *
 * Snapshots record every mutating tool call honestly, so
 * `git checkout -b x origin/main` shows up as a call that rewrote 200 files.
 * That is true, and useless to aggregate across: the lines it moved are other
 * people's commits, and they bury everything the turn actually did.
 *
 * The verdict is OBSERVED server-side: each snapshot records the project's
 * HEAD at its scan, and one whose window moved HEAD by commits it did not
 * make (rebase / pull / switch / reset --hard …) is marked `shift`. That
 * covers every way the move can happen — any command spelling, a script, a
 * sibling call running in parallel, the user's own terminal — and names
 * exactly which snapshot took the incoming files in, so the range may be cut
 * anywhere, not just at the start.
 *
 * Snapshots older than that mark (or of a non-git project) have no verdict;
 * for them the call's own shell command stands in, as before: a call that
 * ran a git command replacing the working tree moved the baseline.
 *
 * There is deliberately no file-count fallback. It used to exist, and its
 * misfire — an agent's formatter / rename / codemod run reading as a branch
 * switch and being hidden — is more common than what it caught.
 *
 * Known limits: a call that both pulls and edits (`git pull && sed -i …`)
 * counts as a shift as a whole; so does any call whose snapshot took in a
 * sibling's switch. The command fallback additionally misses git commands
 * hidden in scripts. Callers must surface every skip and let the user undo it.
 */

/** The shape this module needs from a call. */
export interface BaselineCall {
  /** The snapshot's observed verdict (see the header); null / absent when
   *  the snapshot predates it or the project is not a git repository. */
  readonly shift?: boolean | null;
  /** Shell command the call ran, when it was a shell call — the fallback. */
  readonly command?: string;
}

// ---------------------------------------------------------------------------
// Command recognition
// ---------------------------------------------------------------------------

/** Words that may precede `git` without changing what it does. */
const PREFIX_WORDS = new Set(['sudo', 'command', 'exec', 'time', 'nice', 'env']);

/** Git global options that consume the NEXT token as their value. */
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** Strip one layer of matching quotes from a token. */
const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2');

/**
 * Split a shell command into simple-command word lists. Coarse on purpose:
 * separators (`&& || ; | & newline`, subshell parens) split segments, and
 * quoting is honoured only enough that a separator inside a quoted string —
 * typically a commit message — does not start a fake segment.
 */
function segments(command: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: '"' | "'" | null = null;
  const endWord = () => {
    if (word) words.push(word);
    word = '';
  };
  const endSegment = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\\' && i + 1 < command.length) { word += command[++i]; continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '\n' || ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
      endSegment();
      continue;
    }
    word += ch;
  }
  endSegment();
  return out;
}

/** Does this git subcommand + its arguments replace the working tree? */
function gitMovesBaseline(sub: string, args: string[]): boolean {
  switch (sub) {
    case 'rebase':
    case 'pull':
    case 'merge':
    case 'switch':
    case 'cherry-pick':
    case 'am':
      return true;
    case 'checkout':
      // `checkout -- file`, `checkout HEAD -- file`, `checkout .` restore
      // files — undoing this turn's own edits, not changing the baseline.
      return !args.includes('--') && !args.includes('.');
    case 'reset':
      return args.some((a) => a === '--hard' || a === '--keep' || a === '--merge');
    case 'stash':
      // pop / apply bring back work stashed earlier — not authored this turn.
      return args[0] === 'pop' || args[0] === 'apply';
    default:
      return false;
  }
}

/** One simple command (word list) → does it move the baseline? */
function segmentMovesBaseline(words: string[]): boolean {
  let i = 0;
  // Leading env assignments (FOO=bar git …) and neutral prefixes.
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIX_WORDS.has(words[i]))) i++;
  const head = words[i];
  if (head === 'gh') {
    // `gh pr checkout 123` checks out someone's branch.
    return words[i + 1] === 'pr' && words[i + 2] === 'checkout';
  }
  if (head !== 'git' && !head?.endsWith('/git')) return false;
  i++;
  // Global options sit between `git` and the subcommand.
  while (i < words.length && words[i].startsWith('-')) {
    if (GIT_OPTS_WITH_VALUE.has(words[i])) i++;
    i++;
  }
  const sub = words[i];
  if (!sub) return false;
  return gitMovesBaseline(sub, words.slice(i + 1).map(unquote));
}

/** Did this shell command move the project's baseline? */
export function isBaselineShiftCommand(command: string): boolean {
  return segments(command).some(segmentMovesBaseline);
}

// ---------------------------------------------------------------------------
// The range cut
// ---------------------------------------------------------------------------

/** Did this call move the project's baseline? */
export function isBaselineShift(call: BaselineCall): boolean {
  if (typeof call.shift === 'boolean') return call.shift;
  return call.command !== undefined && isBaselineShiftCommand(call.command);
}

export interface BaselineCut {
  /** How many calls at the START of the list the aggregate drops. */
  readonly skip: number;
  /** Exclusive end of the span: calls from here on are trailing shifts the
   *  aggregate also drops. Equals the list length when nothing trails. */
  readonly end: number;
  /** Indices of the calls that are themselves shifts — the ones the per-call
   *  list hides. Authored calls before a mid-range shift stay listed: they are
   *  real work, only the NET diff can no longer start before them. */
  readonly shifts: ReadonlyArray<number>;
}

/**
 * The span the aggregate covers: `[skip, end)`.
 *
 * Trailing shifts come off the END first — "commit, then rebase" is the
 * routine way a turn wraps up, and the rebase must not bury the commit. Then
 * the span starts right after the last shift left inside it.
 *
 * A turn that is nothing but shifts — a branch switch whose snapshot took
 * in everything, possibly the only snapshot of the turn — is skipped whole:
 * the span is empty, every call is hidden, and the viewer says so and offers
 * them back. Keeping one shown would put the incoming branch in front of the
 * user, which is exactly what this exists to prevent.
 */
export function baselineCut(calls: ReadonlyArray<BaselineCall>): BaselineCut {
  const isShift = calls.map(isBaselineShift);
  const firstAuthored = isShift.indexOf(false);
  if (firstAuthored === -1) {
    // Nothing authored: hide everything; the viewer shows an empty state.
    return { skip: calls.length, end: calls.length, shifts: calls.map((_, i) => i) };
  }
  let end = calls.length;
  while (isShift[end - 1]) end--;
  let skip = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (isShift[i]) { skip = i + 1; break; }
  }
  const shifts = isShift.flatMap((s, i) => (s ? [i] : []));
  return { skip, end, shifts };
}
