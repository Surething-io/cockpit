/**
 * High and critical advisories in the dependencies users install with the package (not in
 * development tools). Each one is fixed by an upgrade, or listed in deps-ignored.json with the
 * reason it does no harm here and a date after which it must be judged again:
 *
 *   npm run check:deps
 *
 * deps.yml runs it daily and not with every push: an advisory published overnight says nothing
 * about the commit being pushed.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEVERE = new Set(['high', 'critical']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The severe advisories of an `npm audit --json` report, each once, with the packages it is about. */
export function severeAdvisories(report) {
  if (!report?.vulnerabilities) throw new Error(`npm audit gave no report: ${report?.message ?? report?.error?.summary ?? 'no answer'}`);
  const found = new Map();
  for (const { via } of Object.values(report.vulnerabilities)) {
    // A string names another vulnerable package, which has an entry of its own.
    for (const advisory of via) {
      if (typeof advisory === 'string' || !SEVERE.has(advisory.severity)) continue;
      const id = advisory.url.split('/').pop();
      found.set(id, { id, name: advisory.name, severity: advisory.severity, title: advisory.title, url: advisory.url });
    }
  }
  return [...found.values()];
}

/** What has to be done, one line each; empty when nothing has. `today` is YYYY-MM-DD, UTC. */
export function problems(advisories, ignored, today) {
  const list = [];
  const entries = new Map();
  for (const entry of ignored) {
    const ids = entry.advisories ?? [];
    if (!entry.reason?.trim() || !DATE.test(entry.expires ?? '') || ids.length === 0) {
      list.push(`deps-ignored.json: an entry needs advisories, a reason and an expiry date (YYYY-MM-DD): ${JSON.stringify(entry)}`);
      continue;
    }
    for (const id of ids) entries.set(id, entry);
  }
  for (const { id, name, severity, title, url } of advisories) {
    const entry = entries.get(id);
    entries.delete(id);
    if (!entry) list.push(`${severity}: ${name}: ${title} (${url})`);
    else if (entry.expires < today) list.push(`${severity}: ${name}: ${title} (${url}), ignored until ${entry.expires}: ${entry.reason}`);
  }
  for (const id of entries.keys()) list.push(`deps-ignored.json: ${id} is no longer reported, remove it`);
  return list;
}

function main() {
  // npm exits with 1 when it finds anything, so the report decides and not the exit code.
  const audit = spawnSync('npm audit --omit=dev --package-lock-only --json', { shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let report;
  try { report = JSON.parse(audit.stdout); } catch { throw new Error(`npm audit gave no report: ${audit.stderr.trim()}`); }
  const ignored = JSON.parse(readFileSync(new URL('./deps-ignored.json', import.meta.url), 'utf8'));
  const advisories = severeAdvisories(report);
  const list = problems(advisories, ignored, new Date().toISOString().slice(0, 10));
  for (const line of list) console.error(`✗ ${line}`);
  if (list.length) process.exit(1);
  console.log(`✓ no high or critical advisory in shipped dependencies (${advisories.length} ignored with a reason)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
