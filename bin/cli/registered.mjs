/**
 * `add` and `rm` for what the user registers with Cockpit — Bots, skills, HTML apps.
 * One entry is one path on this machine; removing it never touches the files.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXIT, callJson, logicalCwd, printJsonDoc } from './client.mjs';

const PATH_LIKE = /[/\\]|^\.{1,2}$/;
/** `./x`, `../x`: never a name, so a path whether or not the file is still there. */
const DOTTED = /^\.{1,2}(?:[/\\]|$)/;
const absolute = (path) => resolve(logicalCwd(), path);

/** The one word `verb` acts on, or a usage error. */
function oneWord(domain, verb, words, what) {
  const problem = !words.length ? `${verb} needs ${what}`
    : words.length > 1 ? `one at a time — quote a path with spaces (got also "${words.slice(1).join(' ')}")` : null;
  if (!problem) return words[0];
  process.stderr.write(`cockpit ${domain}: ${problem}\n  see: cockpit ${domain} ${verb} --help\n`);
  process.exit(EXIT.USAGE);
}

export async function addRegistered({ domain, endpoint, words, what, json, label }) {
  const path = absolute(oneWord(domain, 'add', words, what));
  const res = await callJson(endpoint, { method: 'POST', body: { path } });
  if (json) { printJsonDoc(res); return; }
  console.log(`${res.alreadyExists ? 'already added' : 'added'}  ${label(res)}  ${res.path}`);
}

export async function removeRegistered({ domain, endpoint, words, what, json, label }) {
  const word = oneWord(domain, 'rm', words, what);
  // `/deploy` is a skill's name, unless that file exists.
  const path = PATH_LIKE.test(word) ? absolute(word) : null;
  const res = await callJson(endpoint, { method: 'DELETE', query: { ref: path && (DOTTED.test(word) || existsSync(path)) ? path : word } });
  if (json) { printJsonDoc(res); return; }
  console.log(`removed  ${label(res)}  ${res.path}  (its files stay)`);
}
