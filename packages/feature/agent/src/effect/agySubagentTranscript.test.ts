import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Effect } from 'effect';

interface Database { prepare(sql: string): { run(...p: unknown[]): unknown }; exec(sql: string): void; close(): void }
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as { DatabaseSync: new (path: string) => Database };

const ROOT = '10000000-0000-4000-8000-000000000000';
const CHILD_A = '20000000-0000-4000-8000-00000000000a';
const CHILD_B = '20000000-0000-4000-8000-00000000000b';
const GRANDCHILD = '30000000-0000-4000-8000-000000000000';
const STRANGER = '40000000-0000-4000-8000-000000000000';
/** A session agy's index knows nothing about: a fork of ROOT, or one whose turn ran in a branch. */
const FORK = '50000000-0000-4000-8000-000000000000';
const wrap = (sender: string, text: string) =>
  `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>`;

describe('Antigravity subagent transcripts', () => {
  let home: string;
  let mod: typeof import('./agySubagentTranscript');
  let forkPath = '';
  const cwd = '/work/project';
  const read = (toolUseId: string) => Effect.runPromise(mod.readAgySubagentTranscript(cwd, ROOT, toolUseId));
  const texts = (result: Awaited<ReturnType<typeof read>>) => result && 'messages' in result ? (result.messages ?? []).map((message) => String(message.content)) : null;

  async function log(id: string, entries: object[]) {
    const path = join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'cockpit-agy-sub-'));
    vi.stubEnv('HOME', home);
    // os.homedir() reads USERPROFILE on Windows, not HOME.
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('COCKPIT_HOME', join(home, '.cockpit'));
    vi.resetModules();
    mod = await import('./agySubagentTranscript');
    const { agySessionPath } = await import('./agySessionLive');

    // Two root calls with the same prompt: they pair with the children in start order.
    const task = (id: string) => ({ type: 'tool_use', id, name: 'Task', input: { prompt: 'Count words', description: 'Counter' } });
    const display = [
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [task('call_1')] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '' }] } },
      { type: 'assistant', message: { role: 'assistant', content: [task('call_2')] } },
      // A third call agy never started a child for.
      { type: 'assistant', message: { role: 'assistant', content: [task('call_3')] } },
    ];
    const displayPath = agySessionPath(cwd, ROOT);
    await mkdir(dirname(displayPath), { recursive: true });
    await writeFile(displayPath, display.map((line) => JSON.stringify(line)).join('\n') + '\n');
    await writeFile(agySessionPath(cwd, FORK), display.map((line) => JSON.stringify(line)).join('\n') + '\n');
    forkPath = agySessionPath(cwd, FORK);

    await mkdir(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const db = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    db.exec('CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, parent_conversation_id text NOT NULL DEFAULT "")');
    for (const [id, parent] of [[CHILD_B, ROOT], [CHILD_A, ROOT], [GRANDCHILD, CHILD_A], [STRANGER, '']]) {
      db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, parent);
    }
    db.close();

    await log(CHILD_A, [
      { step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-01-01T00:00:01Z', content: wrap(ROOT, 'Count words') },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', thinking: 'Plan it', tool_calls: [
        { name: 'run_command', args: { CommandLine: 'wc -w a.txt', toolSummary: 'Count' } },
        { name: 'invoke_subagent', args: { Prompt: 'Double check', Role: 'Checker' } },
      ] },
      { step_index: 2, type: 'GENERIC', status: 'DONE', exit_code: 0, content: 'Created At: x\nCompleted At: y\n2 a.txt' },
      { step_index: 3, type: 'GENERIC', status: 'DONE', content: 'Created the following subagent:\n{\n  "conversationId": "' + GRANDCHILD + '"\n}' },
      { step_index: 4, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'There are 2 words.' },
    ]);
    await log(CHILD_B, [
      { step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-01-01T00:00:02Z', content: wrap(ROOT, 'Count words') },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Second child.' },
    ]);
    await log(GRANDCHILD, [
      { step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', content: wrap(CHILD_A, 'Double check') },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Checked.' },
    ]);
    await log(STRANGER, [
      { step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', content: wrap('elsewhere', 'Secret') },
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Not yours.' },
    ]);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  it('matches root calls to children by prompt, in start order', async () => {
    expect(texts(await read('call_1'))).toEqual(['Count words', 'There are 2 words.']);
    expect(texts(await read('call_2'))).toEqual(['Count words', 'Second child.']);
  });

  it('projects the log into tool calls with their results', async () => {
    const result = await read('call_1');
    if (!result || !('messages' in result)) throw new Error('missing transcript');
    const calls = (result.messages ?? []).flatMap((message) => message.toolCalls ?? []);
    expect(calls.map((call) => [call.id, call.name])).toEqual([
      [`agysub_${CHILD_A}_1_0`, 'Bash'], [`agysub_${CHILD_A}_1_1`, 'Task'],
    ]);
    expect(calls[0]).toMatchObject({ input: expect.objectContaining({ command: 'wc -w a.txt' }), result: '2 a.txt' });
  });

  it('follows a nested call to its grandchild, but not to a conversation outside the tree', async () => {
    expect(texts(await read(`agysub_${CHILD_A}_1_1`))).toEqual(['Double check', 'Checked.']);
    expect(await read(`agysub_${STRANGER}_1_0`)).toBeNull();
    expect(await read('call_unknown')).toBeNull();
  });

  it('shows nothing for a call without a child instead of another call\'s log', async () => {
    expect(await read('call_3')).toBeNull();
  });

  // Contract: a call recorded at turn end is drilled into from any session carrying the
  // record (fork, delete, merged independent turn), whatever agy's index says.
  it('records a turn\'s links once and follows them from a session the index does not know', async () => {
    const readFork = (id: string) => Effect.runPromise(mod.readAgySubagentTranscript(cwd, FORK, id));
    expect(await readFork('call_1')).toBeNull(); // before: FORK has no children in agy's index
    await Effect.runPromise(mod.linkAgySubagents(cwd, FORK, ROOT, ['call_1', 'call_2', 'call_3']));
    await Effect.runPromise(mod.linkAgySubagents(cwd, FORK, ROOT, ['call_1', 'call_2', 'call_3']));
    const records = (await readFile(forkPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((line) => line.subtype === 'agy_subagents');
    expect(records).toEqual([expect.objectContaining({ links: { call_1: CHILD_A, call_2: CHILD_B } })]);
    expect(texts(await readFork('call_1'))).toEqual(['Count words', 'There are 2 words.']);
    expect(texts(await readFork('call_2'))).toEqual(['Count words', 'Second child.']);
    expect(await readFork('call_3')).toBeNull();
    expect(texts(await readFork(`agysub_${CHILD_A}_1_1`))).toEqual(['Double check', 'Checked.']);
    expect(await readFork(`agysub_${STRANGER}_1_0`)).toBeNull();
    // The record is not a message.
    const { parseTranscriptFile } = await import('../server/api/session/transcriptParsers');
    const plain = (await parseTranscriptFile(forkPath.replace(FORK, ROOT))).messages;
    expect(JSON.stringify((await parseTranscriptFile(forkPath)).messages).replaceAll(FORK, ROOT)).toBe(JSON.stringify(plain));
  });

  it('answers notModified for an unchanged fingerprint', async () => {
    const first = await read('call_2');
    const again = await Effect.runPromise(mod.readAgySubagentTranscript(cwd, ROOT, 'call_2', first!.fingerprint));
    expect(again).toEqual({ notModified: true, fingerprint: first!.fingerprint });
  });

  it('pairs prompts that are prefixes of each other with their own children', async () => {
    const PARENT = '60000000-0000-4000-8000-000000000000';
    const LONG = '60000000-0000-4000-8000-00000000000a';
    const SHORT = '60000000-0000-4000-8000-00000000000b';
    const { agySessionPath } = await import('./agySessionLive');
    const task = (id: string, prompt: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Task', input: { prompt } }] } });
    await writeFile(agySessionPath(cwd, PARENT), [task('long', 'Count words in file A'), task('short', 'Count words')].map((line) => JSON.stringify(line)).join('\n') + '\n');
    const db = new DatabaseSync(join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
    for (const id of [LONG, SHORT]) db.prepare('INSERT INTO conversation_summaries VALUES (?, ?)').run(id, PARENT);
    db.close();
    await log(LONG, [{ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-01-01T00:00:01Z', content: wrap(PARENT, 'Count words in file A') }]);
    await log(SHORT, [{ step_index: 0, type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-01-01T00:00:02Z', content: wrap(PARENT, 'Count words') }]);
    await Effect.runPromise(mod.linkAgySubagents(cwd, PARENT, PARENT, ['long', 'short']));
    const records = (await readFile(agySessionPath(cwd, PARENT), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((line) => line.subtype === 'agy_subagents');
    expect(records).toEqual([expect.objectContaining({ links: { long: LONG, short: SHORT } })]);
  });
});

