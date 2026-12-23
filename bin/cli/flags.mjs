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

const specs = new Map();

/** Every flag a verb takes → whether it needs a value. No verb: whatever any verb of the domain takes. */
export function flagsOf(domainName, verbName) {
  const key = `${domainName} ${verbName ?? ''}`;
  if (!specs.has(key)) specs.set(key, readSpec(domainName, verbName));
  return specs.get(key);
}

function readSpec(domainName, verbName) {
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

/**
 * One command read: `words` in order, `flags` by name (`max-depth`; true for a switch, the
 * last value of one given twice), `all` with every value; `args` is the same command with
 * each value after its flag. `problem`: what is wrong with it, if anything.
 *
 * Until the verb has been read, a bare --json is the output format, whatever it means to the
 * verb (`browser fetch <url> --json PATH`).
 */
export function readFlags(domainName, verbName, args) {
  const domain = findDomain(domainName);
  const known = flagsOf(domainName, verbName);
  // A flag of another verb is refused, but its value is still not a word of this command.
  const anywhere = flagsOf(domainName);
  const isKnown = (word) => { const m = FLAG.exec(word ?? ''); return !!m && known.has(canonical(m[1])); };
  const out = { args: [], words: [], flags: {}, all: {} };
  const refuse = (problem) => { out.problem ??= problem; };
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
    if (takesValue === undefined) {
      refuse(`unknown flag --${written}`);
      if (inline === undefined && anywhere.get(name) && !isKnown(args[i + 1])) i++;
      continue;
    }
    if (!takesValue) {
      if (inline !== undefined) refuse(`--${written} takes no value (got "${inline}")`);
      else put(name, true);
      continue;
    }
    if (inline !== undefined) { put(name, inline); continue; }
    if (name === 'json' && !(verbName && findVerb(domain, out.words)?.verb === verbName)) { put(name, true); continue; }
    const value = args[i + 1];
    if (value === undefined || isKnown(value)) {
      if (name === 'json') put(name, true);
      else refuse(`--${written} needs a value`);
      continue;
    }
    put(name, value);
    i++;
  }
  return out;
}

let command = null;

/**
 * Read a whole command (argv after the domain name). What a flag takes depends on the verb,
 * and which word is the verb depends on what the flags before it take, so each verb the
 * command could name reads it with its own flags: the verb is the one its own reading finds.
 */
export function readCommand(domain, args) {
  const readings = [...domain.collection, ...domain.instance]
    .filter((v) => args.includes(v.verb) || (domain.runsBare && v.verb === domain.bareVerb))
    .map((verb) => ({ verb, ...readFlags(domain.name, verb.verb, args) }))
    .filter((r) => findVerb(domain, r.words) === r.verb)
    // `--network assert emulate`: assert, or emulate with the network "assert"? The first named.
    .sort((a, b) => args.indexOf(a.verb.verb) - args.indexOf(b.verb.verb));
  command = readings[0] ?? withoutVerb(domain, args);
  return command;
}

/** No verb reads the command as its own: help, a bare id, a word that is no verb — or a flag the verb refuses. */
function withoutVerb(domain, args) {
  const read = readFlags(domain.name, undefined, args);
  const verb = findVerb(domain, read.words);
  // `<id> --network slow assert`: a verb, but not with the value given to its switch.
  return verb ? { ...read, verb, problem: `cannot tell the value of a flag from the command; put flags after ${verb.verb}` } : { ...read, verb };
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
