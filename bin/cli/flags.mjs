/**
 * The one check of what a command was given (PDR-0004): bin/cockpit.mjs runs it before any
 * module, against the flags the verb's help documents (./help/<domain>.mjs). A flag that is
 * not read, or whose value was left out, stops the command here: a module that skipped it
 * would do something wider than was asked (`comment send --clear --file` sent and deleted
 * every comment of the project).
 *
 * `--flag=value` reaches the modules as `--flag value`, so all of them take both forms.
 * Only a whole word shaped like a flag is one; text that contains one is text.
 */
import { helpData } from './help.mjs';

const FLAG = /^--([A-Za-z][\w-]*)(?:=([\s\S]*))?$/;
/** What stands for a value in an args line or a flag row: anything but the usage punctuation. */
const VALUE_IN_USAGE = /--([A-Za-z][\w-]*)(?:[= ](?=[^\s[\]|()-]))?/g;
/** In a description a value looks like N, 09:00-18:00, a|b, k=v — else it is the next word of the sentence. */
const VALUE_IN_PROSE = /--([A-Za-z][\w-]*)(?: (?=[A-Z"<@\d]|[\w-]+[|=]))?/g;

/** noCache and no-cache are one flag. */
const canonical = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Every flag a verb takes → whether it needs a value. No verb: whatever any verb of the domain takes. */
export function flagsOf(domainName, verbName) {
  const help = helpData(domainName);
  const out = new Map();
  const scan = (text, pattern) => {
    for (const m of text.matchAll(pattern)) {
      const name = canonical(m[1]);
      out.set(name, out.get(name) || /[= ]$/.test(m[0]));
    }
  };
  const verbs = verbName ? [help.verbs[verbName]] : Object.values(help.verbs);
  for (const v of verbs) {
    scan(v?.args ?? '', VALUE_IN_USAGE);
    for (const [flag, description] of v?.flags ?? []) { scan(flag, VALUE_IN_USAGE); scan(description, VALUE_IN_PROSE); }
  }
  for (const [flag] of help.alsoAccepted ?? []) scan(flag, VALUE_IN_USAGE);
  out.set('as', true);
  // `browser fetch --json PATH`: its own meaning there, and --json alone still the format.
  for (const name of ['json', 'help']) if (!out.get(name)) out.set(name, false);
  return out;
}

/** The words of a command that are not flags or their values. */
export function wordsOf(domainName, args) {
  const flags = flagsOf(domainName);
  return args.filter((a, i) => {
    if (a.startsWith('-')) return false;
    const before = FLAG.exec(args[i - 1] ?? '');
    return !(before && before[2] === undefined && flags.get(canonical(before[1])));
  });
}

/** The args as the modules read them, or what is wrong with them. */
export function checkFlags(domainName, verbName, args) {
  const flags = flagsOf(domainName, verbName);
  const known = (word) => { const m = FLAG.exec(word ?? ''); return !!m && flags.has(canonical(m[1])); };
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const m = FLAG.exec(args[i]);
    if (!m) { out.push(args[i]); continue; }
    const [, name, inline] = m;
    const takesValue = flags.get(canonical(name));
    if (takesValue === undefined) return { problem: `unknown flag --${name}` };
    if (!takesValue) {
      if (inline !== undefined) return { problem: `--${name} takes no value (got "${inline}")` };
      out.push(args[i]);
      continue;
    }
    const value = inline ?? args[i + 1];
    if (value === undefined || (inline === undefined && known(value))) {
      if (name !== 'json') return { problem: `--${name} needs a value` };
      out.push('--json');
      continue;
    }
    out.push(`--${name}`, value);
    if (inline === undefined) i++;
  }
  return { args: out };
}
