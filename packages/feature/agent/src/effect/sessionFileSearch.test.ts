import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchWrites } from './sessionFileSearch';
import { codexWrites, shellWritePaths } from './transcriptWrites';
import { emptyFoldState, foldClaudeLine } from './transcriptIndexLive';

describe('file attribution', () => {
  const cwd = resolve('work');
  const paths = new Set(['src/a.ts', 'src/b.ts']);
  const patch = { tool: 'ApplyPatch', toolId: 'patch', path: 'src/a.ts' };
  const hint = { tool: 'Bash', toolId: 'shell', inferred: true, path: 'src/b.ts' };

  it('never attributes a concurrent or baseline change from a snapshot alone', () => {
    const snapshots = new Set([
      JSON.stringify(['session', 'patch', 'src/b.ts']),
      JSON.stringify(['other', 'shell', 'src/b.ts']),
    ]);
    expect(matchWrites(cwd, 'session', [], paths, snapshots)).toEqual([]);
    expect(matchWrites(cwd, 'session', [patch, patch, hint], paths, snapshots)).toEqual([
      { ...patch, snapshot: false }, { ...hint, snapshot: false },
    ]);
    snapshots.add(JSON.stringify(['session', 'shell', 'src/b.ts']));
    expect(matchWrites(cwd, 'session', [hint], paths, snapshots)).toEqual([{ ...hint, snapshot: true }]);
  });

  it('prefers a direct operation on the same path and ignores unrelated paths and old edits', () => {
    const writes = [
      { ...hint, path: 'src/a.ts', timestamp: '2026-11-02' },
      { ...patch, path: join(cwd, 'src/a.ts'), timestamp: '2026-11-01' },
      { ...patch, path: 'other/src/a.ts' }, { ...patch, path: '../src/a.ts' },
    ];
    expect(matchWrites(cwd, 's', writes, paths, new Set())).toMatchObject([patch]);
    expect(matchWrites(cwd, 's', writes, paths, new Set(), Date.parse('2026-11-02'))).toMatchObject([{ tool: 'Bash' }]);
  });

  it('requires a tool result even across incremental reads and excludes failed calls', () => {
    const state = emptyFoldState();
    const fold = (type: string, block: object) => foldClaudeLine(state, JSON.stringify({ type, message: { content: [block] } }));
    for (const id of ['bad', 'ok']) {
      fold('assistant', { type: 'tool_use', id, name: 'Edit', input: { file_path: 'src/a.ts' } });
    }
    expect(state.writes).toEqual([]);
    fold('user', { type: 'tool_result', tool_use_id: 'bad', is_error: true, content: 'oops' });
    fold('user', { type: 'tool_result', tool_use_id: 'ok', content: '' });
    expect(state.writes).toMatchObject([{ toolId: 'ok', path: 'src/a.ts' }]);
    expect(state.pendingWrites).toEqual({});
    expect(state.corpus).toEqual([]);
  });

  it('includes the old and new paths of a moved file and skips nonzero shell exits', () => {
    expect(codexWrites({ type: 'patch_apply_end', call_id: 'a', success: true,
      changes: { 'old.ts': { type: 'update', move_path: 'new.ts' } },
    }).map(w => w.path)).toEqual(['old.ts', 'new.ts']);
    expect(codexWrites({ type: 'exec_command_end', call_id: 'a', exit_code: 1, command: ['sh', '-c', 'echo hi > a'] })).toEqual([]);
  });

  it('only reports static write targets, leaving reads, quoted examples and heredoc contents out', () => {
    expect(shellWritePaths([
      'cat src/read.ts', 'echo "write > example.ts"', 'D=src', 'cat > "$D/new file" <<EOF',
      'echo content > unrelated', 'EOF', "python3 - <<'PY'", "base = Path('src')",
      "p=base/'read.ts'", 'p.read_text()', "p=base/'one.ts'", 'p.write_text(text)',
      "a='src/two.ts'; b='src/three.ts'", "open(b,'w').write(text)",
      'def change(name, value):', "    open(name,'w').write(value)", "change('src/four.ts', text)", 'PY',
    ].join('\n'), cwd)).toEqual(['new file', 'one.ts', 'three.ts', 'four.ts'].map(name => join(cwd, 'src', name)));
  });
});
