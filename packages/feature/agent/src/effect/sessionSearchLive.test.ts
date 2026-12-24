// End-to-end with agent stores outside the service user's HOME. Set the env
// before importing paths.ts and its consumers, since paths are fixed at module load.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Effect } from 'effect';
import { SessionManager } from '@earendil-works/pi-coding-agent';
let piDir: (cwd: string) => string;
import { writeAtomically } from '@cockpit/effect-runtime/server/fs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-ss-'));
const home = path.join(root, 'home');
const cockpitHome = path.join(root, 'cockpit');
const claudeConfigDir = path.join(root, 'claude');
const codexHome = path.join(root, 'codex');
process.env.HOME = home;
// os.homedir() reads USERPROFILE on Windows, not HOME.
process.env.USERPROFILE = home;
process.env.COCKPIT_HOME = cockpitHome;
process.env.CLAUDE_CONFIG_DIR = claudeConfigDir;
process.env.CODEX_HOME = codexHome;

type LiveMod = typeof import('./sessionSearchLive');
type Services = typeof import('@cockpit/effect-services');
type QueryMod = typeof import('../shared/sessionSearchQuery');
let live: LiveMod;
let services: Services;
let query: QueryMod;
let encodePath: (cwd: string) => string;

const CLAUDE_SID = '11111111-1111-4111-8111-111111111111';
const KIMI_SID = '22222222-2222-4222-8222-222222222222';
const GLM_SID = '44444444-4444-4444-8444-444444444444';
const projA = path.join(root, 'projA');
const projB = path.join(root, 'projB');
const projC = path.join(root, 'projC');
let claudeFile: string;
let kimiFile: string;

const line = (o: unknown) => JSON.stringify(o) + '\n';
const user = (text: string, extra: Record<string, unknown> = {}) =>
  line({ type: 'user', uuid: `u-${Math.random()}`, timestamp: '2026-09-01T00:00:00.000Z', message: { role: 'user', content: text }, ...extra });
const assistant = (text: string) =>
  line({ type: 'assistant', uuid: `a-${Math.random()}`, timestamp: '2026-09-01T00:00:05.000Z', message: { role: 'assistant', content: [{ type: 'text', text }] } });

// Write native Pi fixtures through its public persistence API.
function appendPi(file: string, text: string) {
  const manager = SessionManager.open(file);
  for (const line of text.trim().split('\n')) {
    const record = JSON.parse(line);
    if (record.type === 'user') manager.appendMessage({ role: 'user', content: record.message.content, timestamp: Date.now() });
    if (record.type === 'assistant') manager.appendMessage({ role: 'assistant', content: record.message.content, api: 'openai-completions', provider: manager.buildSessionContext().model?.provider ?? 'ollama', model: 'test', stopReason: 'stop', timestamp: Date.now(), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  }
}
function writePi(cwd: string, id: string, provider: string, text: string) {
  const manager = SessionManager.create(cwd, piDir(cwd), { id });
  manager.appendModelChange(provider, 'test');
  const file = manager.getSessionFile()!;
  // A native session is flushed once its first conversation message is appended.
  manager.appendMessage({ role: 'user', content: 'fixture', timestamp: Date.now() });
  appendPi(file, text);
  return file;
}

const run = <A, E>(eff: (svc: import('@cockpit/effect-services').SessionSearchService) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.flatMap(services.SessionSearchService, eff).pipe(Effect.provide(live.SessionSearchServiceLive)),
  );
const sync = () => run((s) => s.sync);
const search = (terms: string[], extra: { cwd?: string; since?: number } = {}) =>
  run((s) => s.search({ terms, limit: 10, ...extra }));

beforeAll(async () => {
  ({ encodePath } = await import('@cockpit/shared-utils/encodePath'));
  ({ getPiSessionsDir: piDir } = await import('@cockpit/shared-utils'));
  services = await import('@cockpit/effect-services');
  live = await import('./sessionSearchLive');
  query = await import('../shared/sessionSearchQuery');

  const claudeDir = path.join(claudeConfigDir, 'projects', encodePath(projA));
  fs.mkdirSync(claudeDir, { recursive: true });
  claudeFile = path.join(claudeDir, `${CLAUDE_SID}.jsonl`);
  fs.writeFileSync(
    claudeFile,
    user('我们讨论一下影子快照的白名单问题', { cwd: projA, sessionId: CLAUDE_SID }) +
      assistant('建议在 HTTP 中间件里做 CSRF 的 Origin 校验'),
  );
  fs.writeFileSync(path.join(claudeDir, 'agent-x.jsonl'), user('快照 sidechain noise', { cwd: projA }));

  kimiFile = writePi(projB, KIMI_SID, 'kimi', user('小程序怎么部署到轻量服务器') + assistant('用 Docker 跑 nginx，注意白名单'));
  writePi(projC, GLM_SID, 'glm', user('迁移数据库的回滚方案') + assistant('先备份'));

  fs.writeFileSync(path.join(cockpitHome, 'projects.json'), JSON.stringify({ projects: [{ cwd: projB }] }));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('SessionSearchServiceLive', () => {
  it('indexes top-level sessions from claude and native Pi stores, skipping sidechains', async () => {
    const stats = await sync();
    expect(stats.indexed).toBe(3);
    expect(stats.rebuilt).toBe(3);
  });
  it('indexes rename and reset without touching the native transcript or its timestamp', async () => {
    const titles = await import('./sessionTitles');
    await sync();
    const before = fs.statSync(claudeFile);
    await Effect.runPromise(titles.writeSessionTitle(projA, CLAUDE_SID, 'claude', 'UniqueSessionNameForRename'));
    await sync();
    const hits = await search(['UniqueSessionNameForRename']);
    expect(hits.find((h) => h.sessionId === CLAUDE_SID)?.title).toBe('UniqueSessionNameForRename');
    expect(fs.statSync(claudeFile).mtimeMs).toBe(before.mtimeMs);
    expect(fs.statSync(claudeFile).size).toBe(before.size);
    await Effect.runPromise(titles.writeSessionTitle(projA, CLAUDE_SID, 'claude', null));
    await sync();
    expect(await search(['UniqueSessionNameForRename'])).toEqual([]);
  });



  it('matches a 2-character Chinese word and resolves the claude cwd', async () => {
    const hits = await search(['快照']);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ engine: 'claude', sessionId: CLAUDE_SID, cwd: projA });
    expect(hits[0].link).toContain(encodeURIComponent(CLAUDE_SID));
  });

  it('matches assistant replies, case-insensitively', async () => {
    expect((await search(['csrf'])).map((h) => h.sessionId)).toEqual([CLAUDE_SID]);
  });

  it('resolves a Pi session cwd from its native header', async () => {
    expect((await search(['小程序']))[0]).toMatchObject({ engine: 'kimi', sessionId: KIMI_SID, cwd: projB });
  });

  it('ranks by distinct terms matched and filters by cwd', async () => {
    expect((await search(['docker', '白名单', '中间件']))[0].sessionId).toBe(CLAUDE_SID);
    expect((await search(['docker', '白名单'], { cwd: projB })).map((h) => h.sessionId)).toEqual([KIMI_SID]);
  });

  it('pages the ranked hits: total counts all of them, offset + limit pick a stable page', async () => {
    const terms = ['docker', '白名单'];
    const all = await run((svc) => svc.searchPage({ terms, limit: 10 }));
    expect(all.total).toBeGreaterThanOrEqual(2);
    expect(all.hits).toHaveLength(all.total);
    const pages = [];
    for (let offset = 0; offset < all.total; offset++) {
      const page = await run((svc) => svc.searchPage({ terms, limit: 1, offset }));
      expect(page.total).toBe(all.total);
      pages.push(...page.hits);
    }
    expect(pages.map((h) => h.sessionId)).toEqual(all.hits.map((h) => h.sessionId));
    expect((await run((svc) => svc.searchPage({ terms, limit: 1, offset: all.total }))).hits).toEqual([]);
  });

  it('matches a keyword that only appears in a markdown heading inside a reply', async () => {
    appendPi(kimiFile, user('给个结论') + assistant('结论如下：\n\n## 独特标题关键词\n具体说明'));
    await sync();
    expect((await search(['独特标题关键词'])).map((h) => h.sessionId)).toEqual([KIMI_SID]);
  });

  it('does not match header metadata other than the title', async () => {
    expect(await search(['projB'])).toHaveLength(0);
  });

  it('links an unregistered Pi project directly from its native cwd', async () => {
    const hits = await search(['回滚方案'], { cwd: projC });
    expect(hits[0]).toMatchObject({ sessionId: GLM_SID, cwd: projC, engine: 'glm' });
    expect(hits[0].link).toContain(encodeURIComponent(GLM_SID));
  });

  // chmod 0o000 cannot make a file unreadable as root, nor on Windows.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('keeps the indexed copy on a read failure and retries once readable again', async () => {
    const sid = '99999999-9999-4999-8999-999999999999';
    const file = writePi(projB, sid, 'deepseek', user('熔断阈值怎么定') + assistant('按错误率'));
    await sync();
    expect((await search(['熔断阈值'])).map((h) => h.sessionId)).toContain(sid);

    appendPi(file, user('再补充一个限流词'));
    fs.chmodSync(file, 0o000);
    try {
      await sync();
      // Old copy still searchable; the new content is not indexed yet.
      expect((await search(['熔断阈值'])).map((h) => h.sessionId)).toContain(sid);
      expect((await search(['限流词'])).map((h) => h.sessionId)).not.toContain(sid);
    } finally {
      fs.chmodSync(file, 0o644);
    }
    // Readable again, same fingerprint as the failed attempt: it must still be retried.
    await sync();
    expect((await search(['限流词'])).map((h) => h.sessionId)).toContain(sid);
  });

  it('publishes corpus files atomically (no temp files left behind)', async () => {
    await sync();
    const leftovers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith('.tmp')) leftovers.push(p);
      }
    };
    walk(path.join(cockpitHome, 'search-corpus'));
    expect(leftovers).toEqual([]);
  });

  it('is incremental: unchanged sources are not rebuilt, changed ones are', async () => {
    expect((await sync()).rebuilt).toBe(0);
    appendPi(kimiFile, user('再加一个关键字 websocket'));
    expect((await sync()).rebuilt).toBe(1);
    expect((await search(['websocket']))[0]?.sessionId).toBe(KIMI_SID);
  });

  it('finds a session on the first search after its store moved to another directory', async () => {
    const moved = path.join(path.dirname(path.dirname(claudeFile)), 'moved-store', path.basename(claudeFile));
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(claudeFile, moved);
    try {
      expect(await sync()).toMatchObject({ rebuilt: 1, removed: 1 });
      expect((await search(['快照'])).map((h) => h.sessionId)).toEqual([CLAUDE_SID]);
    } finally {
      fs.renameSync(moved, claudeFile);
      await sync();
    }
    expect((await search(['快照'])).map((h) => h.sessionId)).toEqual([CLAUDE_SID]);
  });

  it('falls back to the remaining copy when one of two copies of a session is deleted', async () => {
    const copy = path.join(path.dirname(path.dirname(claudeFile)), 'copied-store', path.basename(claudeFile));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, user('OnlyInTheCopy', { cwd: projA, sessionId: CLAUDE_SID }));
    await sync();
    expect(await search(['OnlyInTheCopy'])).toHaveLength(1);
    fs.rmSync(copy);
    await sync();
    expect(await search(['OnlyInTheCopy'])).toEqual([]);
    expect((await search(['快照'])).map((h) => h.sessionId)).toEqual([CLAUDE_SID]);
  });

  // chmod 0o000 cannot make a file unreadable as root, nor on Windows.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')('still falls back to the remaining copy when it was unreadable as the other copy was deleted', async () => {
    const copy = path.join(path.dirname(path.dirname(claudeFile)), 'copied-store', path.basename(claudeFile));
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, user('OnlyInTheCopy', { cwd: projA, sessionId: CLAUDE_SID }));
    await sync();
    expect(await search(['OnlyInTheCopy'])).toHaveLength(1);
    fs.rmSync(copy);
    fs.chmodSync(claudeFile, 0o000);
    // A restarted server with no transcript index: nothing answers for the unreadable file.
    fs.rmSync(path.join(cockpitHome, 'transcript-index'), { recursive: true, force: true });
    vi.resetModules();
    const [coldServices, coldLive] = [await import('@cockpit/effect-services'), await import('./sessionSearchLive')];
    const coldSync = () => Effect.runPromise(
      Effect.flatMap(coldServices.SessionSearchService, (svc) => svc.sync).pipe(Effect.provide(coldLive.SessionSearchServiceLive)),
    );
    try {
      await coldSync();
    } finally {
      fs.chmodSync(claudeFile, 0o644);
    }
    await coldSync();
    expect(await search(['OnlyInTheCopy'])).toEqual([]);
    expect((await search(['快照'])).map((h) => h.sessionId)).toEqual([CLAUDE_SID]);
  });

  it('drops the corpus file when the source session is deleted', async () => {
    fs.rmSync(claudeFile);
    expect((await sync()).removed).toBe(1);
    expect(await search(['快照'])).toHaveLength(0);
  });

  it.each(['legacy', 'previous-index'] as const)('rebuilds a %s corpus after classification changes without a transcript or title write', async (version) => {
    const sid = '77777777-7777-4777-8777-777777777777';
    const dir = path.join(codexHome, 'sessions', '2026', '11', '06');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(projA, { recursive: true });
    const file = path.join(dir, `rollout-2026-11-06T00-00-00-${sid}.jsonl`);
    fs.writeFileSync(file,
      line({ type: 'session_meta', payload: { id: sid, cwd: projA } }) +
      line({ type: 'response_item', payload: { type: 'message', role: 'user',
        content: [{ type: 'input_text', text: '<recommended_plugins>StalePluginOnlyToken</recommended_plugins>' }, { type: 'input_text', text: 'Human corpus question' }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: ['plugins.recommendations', 'user.text'] },
      } }));
    try {
      const titles = await import('./sessionTitles');
      const custom = await Effect.runPromise(titles.writeSessionTitle(projA, sid, 'codex', 'PinnedCodexSearchTitle'));
      await sync();
      const before = fs.statSync(file);
      const corpusDir = path.join(cockpitHome, 'search-corpus');
      const corpusPath = path.join(corpusDir, 'codex', `${sid}.txt`);
      const { readLogicalTranscript } = await import('./logicalTranscript');
      const identity = await Effect.runPromise(readLogicalTranscript(file, 'codex', (view) => Effect.succeed(view.fingerprint)));
      const manifestFile = path.join(corpusDir, 'manifest.v2.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Record<string, { fingerprint: string }>;
      const { TRANSCRIPT_INDEX_VERSION } = await import('./transcriptIndexLive');
      const prefix = version === 'legacy' ? 'v6' : `v7:index-${TRANSCRIPT_INDEX_VERSION - 1}`;
      manifest[file].fingerprint = `${prefix}:${identity}:${JSON.stringify([custom.revision, custom.customTitle])}`;
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));
      fs.writeFileSync(corpusPath, live.renderCorpusText({ engine: 'codex', sessionId: sid, cwd: projA,
        title: 'PinnedCodexSearchTitle', updatedAt: before.mtimeMs,
      }, [{ role: 'user', content: 'StalePluginOnlyToken' }, { role: 'user', content: 'Human corpus question' }]));

      expect((await search(['StalePluginOnlyToken'])).map((hit) => hit.sessionId)).toEqual([sid]);
      expect((await sync()).rebuilt).toBe(1);
      expect(await search(['StalePluginOnlyToken'])).toEqual([]);
      expect((await search(['Human corpus question'])).map((hit) => hit.sessionId)).toEqual([sid]);
      expect((await search(['PinnedCodexSearchTitle'])).map((hit) => hit.sessionId)).toEqual([sid]);
      expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs);
      expect(fs.statSync(file).size).toBe(before.size);
      const afterTitles = await Effect.runPromise(titles.readProjectTitles(encodePath(projA)));
      expect(titles.titleFromProject(afterTitles, sid, 'Human corpus question', 'codex', projA))
        .toMatchObject({ customTitle: custom.customTitle, titleRevision: custom.revision });
      expect((await sync()).rebuilt).toBe(0);
    } finally {
      fs.rmSync(file, { force: true });
      await sync();
    }
  });
});

describe('snippet coverage', () => {
  const terms = ['tsserver', 'pyright', '简版卡片', '按需启动'];
  const lines = [
    ...Array.from({ length: 10 }, (_, i) => `tsserver repeated ${i}`),
    'pyright configuration',
    '简版卡片 supports 按需启动',
    'tsserver repeated 12',
    'tsserver repeated 13',
  ];
  const group = (text: string[], searchTerms = terms) => live.groupMatches(
    text.map((line, i) => ({ file: 'session.txt', line, lineNumber: 8 + i })), searchTerms,
  ).get('session.txt')!;
  const visibleTerms = (snippets: readonly string[], searchTerms = terms) =>
    searchTerms.filter((term) => snippets.some((text) => text.toLowerCase().includes(term.toLowerCase())));

  it('covers four terms in three snippets instead of repeating the first term on 14 matching lines', () => {
    expect(visibleTerms(lines.slice(0, 3))).toEqual(['tsserver']);
    const result = group(lines);
    expect(result.matchCount).toBe(14);
    expect([...result.matchedTerms]).toEqual(terms);
    expect(result.snippets).toEqual([lines[11], lines[0], lines[10]]);
    expect(visibleTerms(result.snippets)).toEqual(terms);
  });

  it('prefers multiple visible terms on one line and fills remaining slots in original order', () => {
    expect(group(['tsserver first', 'pyright second', 'tsserver pyright together', 'tsserver last']).snippets)
      .toEqual(['tsserver pyright together', 'tsserver first', 'pyright second']);
  });

  it('can show distant terms on one long line without counting invisible terms as covered', () => {
    const line = terms.join('x'.repeat(400));
    const result = group([line]);
    expect(result.matchCount).toBe(1);
    expect([...result.matchedTerms]).toEqual(terms);
    expect(result.snippets).toHaveLength(3);
    expect(visibleTerms(result.snippets)).toEqual(terms.slice(0, 3));
    expect(result.snippets.every((text) => text.length <= 242)).toBe(true);
  });

  it('does not credit a partially clipped term and selects a window where it is fully visible', () => {
    const result = group(['tsserver' + 'x'.repeat(110) + 'pyright'], terms.slice(0, 2));
    // The earliest window would end in 'py…'; the later anchor shows both terms.
    expect(result.snippets).toEqual(['tsserver' + 'x'.repeat(110) + 'pyright']);
  });

  it('uses the visible gain when choosing between long and short lines', () => {
    const result = group(['tsserver' + 'x'.repeat(400) + 'pyright', '简版卡片 按需启动']);
    expect(result.snippets[0]).toBe('简版卡片 按需启动');
    expect(visibleTerms(result.snippets)).toEqual(terms);
  });

  it('keeps the first three windows and case-insensitive matching for a single term', () => {
    const text = ['TSSERVER first', 'prefix ' + 'x'.repeat(400) + 'tsserver tail', 'tsserver third', 'tsserver fourth'];
    const result = group(text, ['TsSeRvEr']);
    expect(result.matchCount).toBe(4);
    expect([...result.matchedTerms]).toEqual(['TsSeRvEr']);
    expect(result.snippets).toEqual([
      text[0], '…' + text[1].slice(text[1].indexOf('tsserver') - 120), text[2],
    ]);
  });

  it('is deterministic for equal gains and does not mutate the input', () => {
    const text = ['PYRIGHT first', 'TSSERVER second', '简版卡片 third', '按需启动 fourth'];
    const before = [...text];
    for (let i = 0; i < 5; i++) expect(group(text).snippets).toEqual(text.slice(0, 3));
    expect(text).toEqual(before);
    expect(group([])).toBeUndefined();
  });

  it('returns fewer snippets when fewer matching lines and windows exist', () => {
    expect(group(['tsserver pyright']).snippets).toEqual(['tsserver pyright']);
    expect(group(['unrelated', 'tsserver']).matchCount).toBe(1);
  });

  it('preserves header filtering, per-session statistics and insertion order', () => {
    const result = live.groupMatches([
      { file: 'b', line: '#cwd: tsserver', lineNumber: 4 },
      { file: 'a', line: '#title: pyright', lineNumber: 5 },
      { file: 'b', line: 'tsserver', lineNumber: 8 },
      { file: 'a', line: '## tsserver', lineNumber: 9 },
    ], terms);
    expect([...result.keys()]).toEqual(['a', 'b']);
    expect(result.get('a')).toEqual({ matchCount: 2, matchedTerms: new Set(['pyright', 'tsserver']), snippets: ['#title: pyright', '## tsserver'] });
    expect(result.get('b')).toEqual({ matchCount: 1, matchedTerms: new Set(['tsserver']), snippets: ['tsserver'] });
  });

  it('exposes diversified snippets through the service without changing ranking or pagination', async () => {
    const corpusDir = path.join(cockpitHome, 'search-corpus', 'claude');
    const files = ['coverage-four.txt', 'coverage-three.txt'].map((name) => path.join(corpusDir, name));
    fs.mkdirSync(corpusDir, { recursive: true });
    const writeCorpus = (file: string, sessionId: string, content: string[], updatedAt: number) =>
      fs.writeFileSync(file, live.renderCorpusText({ engine: 'claude', sessionId, cwd: projA,
        title: 'Cockpit 重启会话中断问题', updatedAt,
      }, [{ role: 'assistant', content: content.join('\n') }]));
    try {
      writeCorpus(files[0], 'coverage-four', lines, 1);
      writeCorpus(files[1], 'coverage-three', Array(20).fill('tsserver pyright 简版卡片'), 999);
      const page = await run((svc) => svc.searchPage({ terms: query.parseSearchTerms(['tsserver|pyright', '简版卡片', '按需启动']), limit: 1 }));
      expect(page.total).toBe(2);
      expect(page.hits[0]).toMatchObject({ sessionId: 'coverage-four', matchCount: 14, matchedTerms: terms });
      expect(visibleTerms(page.hits[0].snippets)).toEqual(terms);
      const second = await run((svc) => svc.searchPage({ terms, offset: 1, limit: 1 }));
      expect(second.hits[0]).toMatchObject({ sessionId: 'coverage-three', matchCount: 20, matchedTerms: terms.slice(0, 3) });
      expect(second.hits[0].snippets).toEqual(['A: tsserver pyright 简版卡片', 'tsserver pyright 简版卡片', 'tsserver pyright 简版卡片']);
      const filtered = await run((svc) => svc.searchPage({ terms, since: 2, limit: 1 }));
      expect(filtered).toEqual({ total: 1, hits: second.hits });
      const single = await run((svc) => svc.searchPage({ terms: ['TSSERVER'], offset: 1, limit: 1 }));
      expect(single.total).toBe(2);
      expect(single.hits[0]).toMatchObject({
        sessionId: 'coverage-four', matchCount: 12, matchedTerms: ['TSSERVER'],
        snippets: [`A: ${lines[0]}`, lines[1], lines[2]],
      });
    } finally {
      files.forEach((file) => fs.rmSync(file, { force: true }));
    }
  });
});

describe('writeAtomically', () => {
  const dir = () => fs.mkdtempSync(path.join(root, 'atomic-'));
  const tmpFiles = (d: string) => fs.readdirSync(d).filter((f) => f.endsWith('.tmp'));
  const realOps = () => ({
    mkdir: (p: string, o: { recursive: true }) => fs.promises.mkdir(p, o),
    writeFile: (p: string, t: string) => fs.promises.writeFile(p, t),
    rename: (a: string, b: string) => fs.promises.rename(a, b),
    rm: (p: string, o: { force: true }) => fs.promises.rm(p, o),
  });

  it('replaces the target and leaves no temp file on success', async () => {
    const d = dir();
    const file = path.join(d, 's.txt');
    fs.writeFileSync(file, 'old');
    await writeAtomically(file, 'new', realOps());
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(tmpFiles(d)).toEqual([]);
  });

  it('removes a partially written temp file and rethrows the original error; target untouched', async () => {
    const d = dir();
    const file = path.join(d, 's.txt');
    fs.writeFileSync(file, 'old');
    const diskFull = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    const ops = {
      ...realOps(),
      // Leaves half the bytes behind, then fails — what a full disk looks like.
      writeFile: async (p: string, t: string) => {
        await fs.promises.writeFile(p, t.slice(0, 2));
        throw diskFull;
      },
    };
    // Retry a few times: nothing may accumulate.
    for (let i = 0; i < 3; i++) {
      await expect(writeAtomically(file, 'new content', ops)).rejects.toBe(diskFull);
    }
    expect(tmpFiles(d)).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe('old');
  });

  it('removes the temp file when the rename fails', async () => {
    const d = dir();
    const file = path.join(d, 's.txt');
    const renameErr = new Error('EXDEV');
    await expect(
      writeAtomically(file, 'x', { ...realOps(), rename: async () => { throw renameErr; } }),
    ).rejects.toBe(renameErr);
    expect(tmpFiles(d)).toEqual([]);
  });

  it('a failing cleanup does not mask the original error', async () => {
    const d = dir();
    const file = path.join(d, 's.txt');
    const writeErr = new Error('EIO');
    const ops = {
      ...realOps(),
      writeFile: async () => { throw writeErr; },
      rm: async () => { throw new Error('cleanup failed'); },
    };
    await expect(writeAtomically(file, 'x', ops)).rejects.toBe(writeErr);
  });
});

describe('pure helpers', () => {
  it('parseSearchTerms splits alternatives, dedupes case-insensitively and caps', () => {
    expect(query.parseSearchTerms(['CSRF|csrf', ' 快照 ', ''])).toEqual(['CSRF', '快照']);
    expect(query.parseSearchTerms(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(query.MAX_SEARCH_TERMS);
    expect(query.parseSince('2026-09-01')).toBe(Date.parse('2026-09-01'));
    expect(query.parseSince('nope')).toBeNull();
  });

  it('header layout constants match what renderCorpusText writes', () => {
    const lines = live
      .renderCorpusText({ engine: 'claude', sessionId: 's', cwd: '/x', title: 't', updatedAt: 1 }, [
        { role: 'user', content: '#title: not a header' },
      ])
      .split('\n');
    expect(lines[live.CORPUS_HEADER_LINES - 1]).toBe(live.HEADER_END);
    expect(lines[live.CORPUS_TITLE_LINE - 1]).toBe('#title: t');
  });

  it('corpus header round-trips', () => {
    const text = live.renderCorpusText(
      { engine: 'codex', sessionId: 's', cwd: '/x', title: 'multi\nline', updatedAt: 42 },
      [{ role: 'user', content: 'hi' }],
    );
    expect(live.parseCorpusHeader(text)).toEqual({ engine: 'codex', sessionId: 's', cwd: '/x', title: 'multi line', updatedAt: 42 });
  });
});
