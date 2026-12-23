/**
 * What a command was given (PDR-0004), read in one place against the flags the verb's help
 * documents (./help/<domain>.mjs). bin/cockpit.mjs reads it before any module; the module
 * asks `given()` for the words and flags, and never looks at argv itself: two readers
 * disagreed on what is a flag, and `browser fill <ref> "--force …"` filled in nothing.
 *
 * A flag that is not read, or whose value was left out, stops the command here: skipping it
 * would do something wider than was asked (`comment send --clear --file` sent and deleted
 * every comment of the project).
 *
 * Only a whole argument shaped like a flag is one; text that contains one is text. Text that
 * is one goes in with `=`: `--prompt=--force`.
 */
import { helpData } from './help.mjs';
import { findDomain, findVerb } from './registry.mjs';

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
    // A command quoted in a description has flags of its own.
    for (const [flag, description] of v?.flags ?? []) { scan(flag, VALUE_IN_USAGE); scan(description.replace(/`[^`]*`/g, ''), VALUE_IN_PROSE); }
  }
  for (const [flag] of help.alsoAccepted ?? []) scan(flag, VALUE_IN_USAGE);
  out.set('as', true);
  // `browser fetch --json PATH`: its own meaning there, and --json alone still the format.
  for (const name of ['json', 'help']) if (!out.get(name)) out.set(name, false);
  return out;
}

/** The words of a command that are not flags or their values, before its verb is known. */
export function wordsOf(domainName, args) {
  const flags = flagsOf(domainName);
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const m = FLAG.exec(args[i]);
    if (!m) { if (args[i] !== '-h') words.push(args[i]); continue; }
    if (m[2] === undefined && flags.get(canonical(m[1]))) i++;
  }
  return words;
}

/**
 * One command read: `words` in order, `flags` by name (`max-depth`; true for a switch, the
 * last value of one given twice), `all` with every value; `args` is the same command with
 * each value after its flag. Or `problem`: what is wrong with it.
 */
export function readFlags(domainName, verbName, args) {
  const known = flagsOf(domainName, verbName);
  const isKnown = (word) => { const m = FLAG.exec(word ?? ''); return !!m && known.has(canonical(m[1])); };
  const out = { args: [], words: [], flags: {}, all: {} };
  const put = (name, value) => {
    out.flags[name] = value;
    (out.all[name] ??= []).push(value);
    out.args.push(`--${name}`, ...(value === true ? [] : [value]));
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-h') { put('help', true); continue; }
    const m = FLAG.exec(args[i]);
    if (!m) { out.words.push(args[i]); out.args.push(args[i]); continue; }
    const [, written, inline] = m;
    const name = canonical(written);
    const takesValue = known.get(name);
    if (takesValue === undefined) return { problem: `unknown flag --${written}` };
    if (!takesValue) {
      if (inline !== undefined) return { problem: `--${written} takes no value (got "${inline}")` };
      put(name, true);
      continue;
    }
    const value = inline ?? args[i + 1];
    if (value === undefined || (inline === undefined && isKnown(value))) {
      if (name !== 'json') return { problem: `--${written} needs a value` };
      put(name, true);
      continue;
    }
    put(name, value);
    if (inline === undefined) i++;
  }
  return out;
}

let command = null;

/** Read a whole command (argv after the domain name): its verb, then what it was given. */
export function readCommand(domain, args) {
  const verb = findVerb(domain, wordsOf(domain.name, args));
  command = { verb, ...readFlags(domain.name, verb?.verb, args) };
  return command;
}

/** Why a command was refused, for stderr. */
export function refusal(domain, { verb, problem }) {
  const name = `cockpit ${domain.name}${verb ? ` ${verb.verb}` : ''}`;
  return `${name}: ${problem}; nothing was run\n  see: ${name} --help\n`;
}

/** What this process's command was given; a module run without the dispatcher reads it here. */
export function given(domainName) {
  if (!command) {
    const domain = findDomain(domainName);
    readCommand(domain, process.argv.slice(2));
    if (command.problem) { process.stderr.write(refusal(domain, command)); process.exit(2); }
  }
  return command;
}
