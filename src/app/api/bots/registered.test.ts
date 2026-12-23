/** `cockpit bot / skill / html  add · rm` against the real handlers: one contract for all three. */
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-registered-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  return dir;
});

import { globalStateClients } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import * as bots from './route';
import * as skills from '../skills/route';
import * as builtinSkills from '../skills/builtin/route';
import * as apps from '../html-apps/route';

mkdirSync(join(root, 'cockpit'), { recursive: true });
const home = realpathSync(root);
const put = (rel: string, text: string) => {
  mkdirSync(join(home, rel, '..'), { recursive: true });
  writeFileSync(join(home, rel), text);
  return join(home, rel);
};
put('notes/BOT.md', '---\nname: notes\ndescription: Writes notes\n---\nBody\n');
const skillFile = put('deploy/SKILL.md', '---\nname: deploy\ndescription: Ships it\n---\nBody\n');
put('other/SKILL.md', '---\nname: deploy\ndescription: Ships it too\n---\nBody\n');
const appFile = put('report.html', '<html><head><title>Report</title><meta name="cockpit-name" content="report"></head></html>');

const sent: string[] = [];
globalStateClients.add({ readyState: 1, send: (data) => { sent.push(JSON.parse(data).resource); } });
beforeEach(() => { sent.length = 0; });
afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

const run = async (...argv: string[]) => runCli(argv, {
  port: await serveRoutes({
    'GET /api/bots': bots.GET, 'POST /api/bots': bots.POST, 'DELETE /api/bots': bots.DELETE,
    'GET /api/skills': skills.GET, 'POST /api/skills': skills.POST, 'DELETE /api/skills': skills.DELETE,
    'GET /api/skills/builtin': builtinSkills.GET,
    'GET /api/html-apps': apps.GET, 'POST /api/html-apps': apps.POST, 'DELETE /api/html-apps': apps.DELETE,
  }),
  cwd: home,
});

describe('registering with Cockpit', () => {
  const cases = [
    { domain: 'bot', add: './notes', by: ['@notes', './notes'], label: '@notes', path: join(home, 'notes'), resource: 'bots', key: 'bots' },
    { domain: 'skill', add: './deploy', by: ['/deploy', './deploy/SKILL.md'], label: '/deploy', path: skillFile, resource: 'skills', key: 'skills' },
    { domain: 'html', add: './report.html', by: ['report', './report.html'], label: 'report', path: appFile, resource: 'html-apps', key: 'apps' },
  ];
  it.each(cases)('$domain: add, again, rm by name or path; files stay, windows are told', async ({ domain, add, by, label, path, resource, key }) => {
    const mine = async () => JSON.parse((await run(domain, 'list', '--json')).stdout)[key].filter((e: { path?: string }) => e.path === path);
    for (const ref of by) {
      sent.length = 0;
      const added = await run(domain, 'add', add);
      expect(added, added.stderr).toMatchObject({ code: 0, stdout: `added  ${label}  ${path}\n` });
      expect(added.stderr).toContain('view=explorer');
      expect((await run(domain, 'add', add)).stdout).toBe(`already added  ${label}  ${path}\n`);
      expect(await mine()).toHaveLength(1);
      const gone = await run(domain, 'rm', ref);
      expect(gone, `${ref}: ${gone.stderr}`).toMatchObject({ code: 0, stdout: `removed  ${label}  ${path}  (its files stay)\n` });
      expect(await mine()).toEqual([]);
      expect(existsSync(path)).toBe(true);
      expect(sent).toEqual([resource, resource]);
    }
    expect((await run(domain, 'rm', by[0])).code).toBe(2);
    expect((await run(domain, 'add', './nowhere')).code).toBe(2);
    expect((await run(domain, 'add')).code).toBe(2);
  });

  it('a skill can be removed by its directory, and a name two share is never guessed', async () => {
    await run('skill', 'add', './deploy');
    await run('skill', 'add', './other');
    const r = await run('skill', 'rm', 'deploy');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(skillFile);
    expect((await run('skill', 'rm', './other')).stdout).toContain(join('other', 'SKILL.md'));
    expect((await run('skill', 'rm', 'deploy')).code).toBe(0);
  });

  it('a skill whose file is gone can still be removed by its path', async () => {
    const path = put('gone/SKILL.md', '---\nname: gone\n---\n');
    await run('skill', 'add', path);
    rmSync(path);
    expect((await run('skill', 'rm', path)).code).toBe(0);
    put('gone/SKILL.md', '---\nname: gone\n---\n');
    await run('skill', 'add', path);
    rmSync(path);
    expect((await run('skill', 'rm', './gone/SKILL.md')).code).toBe(0);
  });

  it('builtin apps stay', async () => {
    const r = await run('html', 'rm', 'devkit');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('built-in');
  });
});
