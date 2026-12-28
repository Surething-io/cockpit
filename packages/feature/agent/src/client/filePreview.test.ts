import { describe, expect, it } from 'vitest';
import { getFilePreviewKind, parseLocalFileLink, resolveToolFilePreviewPath } from './filePreview';

describe('tool file preview paths', () => {
  it.each(['assets/picture.png', './assets/picture.png', '../picture.png', 'README', 'a #1%20?.png'])('resolves literal %s using the owning session cwd', (path) => {
    expect(resolveToolFilePreviewPath(path, '/projects/owner')).toBe(`/projects/owner/${path}`);
    expect(resolveToolFilePreviewPath(path, '/projects/other/')).toBe(`/projects/other/${path}`);
  });

  it.each(['/tmp/image.png', 'C:\\work\\image.png', '\\\\host\\share\\image.png'])('preserves absolute %s even without cwd', (path) => {
    expect(resolveToolFilePreviewPath(path)).toBe(path);
    expect(resolveToolFilePreviewPath(path, '/other')).toBe(path);
  });

  it('supports filesystem roots and Windows working directories', () => {
    expect(resolveToolFilePreviewPath('image.png', '/')).toBe('/image.png');
    expect(resolveToolFilePreviewPath('image.png', 'C:\\work\\')).toBe('C:\\work/image.png');
  });

  it('does not guess a base for relative paths without a valid session cwd', () => {
    expect(resolveToolFilePreviewPath('image.png')).toBeNull();
    expect(resolveToolFilePreviewPath('image.png', 'relative')).toBeNull();
    expect(resolveToolFilePreviewPath('', '/project')).toBeNull();
    expect(resolveToolFilePreviewPath('a\0.png', '/project')).toBeNull();
  });
});

describe('chat file previews', () => {
  it.each(['/tmp/cockpit-codex-review.APElEH', '/tmp/README', '/tmp/source.ts', '/tmp/data.json'])('opens %s as source without a suffix allowlist', (path) => {
    expect(parseLocalFileLink(path, '/project')?.abs).toBe(path);
    expect(getFilePreviewKind({ path, source: 'link' })).toBe('text');
    expect(getFilePreviewKind({ path, source: 'tool' })).toBe('text');
  });

  it('requires an explicit tool-file gesture to execute HTML', () => {
    expect(getFilePreviewKind({ path: '/tmp/unreviewed.html', source: 'link' })).toBe('text');
    expect(getFilePreviewKind({ path: '/tmp/app.html', source: 'tool' })).toBe('html');
  });

  it.each([['guide.md', 'markdown'], ['table.csv', 'csv'], ['table.tsv', 'csv'], ['board.excalidraw', 'excalidraw'], ['picture.png', 'image']])('preserves the %s renderer', (path, kind) => {
    expect(getFilePreviewKind({ path, source: 'link' })).toBe(kind);
  });

  it('keeps project files and line jumps in Explorer', () => {
    expect(parseLocalFileLink('/project/src/module.ts#L12', '/project')).toEqual({ rel: 'src/module.ts', abs: null, lineNumber: 12 });
    expect(parseLocalFileLink('README', '/project')).toEqual({ rel: 'README', abs: null });
    expect(parseLocalFileLink('./README', '/project')).toEqual({ rel: 'README', abs: null });
  });

  it.each(['https://example.com/a.txt', '//example.com/a.txt', '#heading'])('leaves %s to the browser', (href) => {
    expect(parseLocalFileLink(href, '/project')).toBeNull();
  });

  // file: links go through fileUrlToPath (shared-utils/fileUrl.ts).
  it('reads file: links on every platform, keeping an encoded # in the name', () => {
    expect(parseLocalFileLink('file:///project/src/a%231.ts#L4', '/project')).toEqual({ rel: 'src/a#1.ts', abs: null, lineNumber: 4 });
    expect(parseLocalFileLink('file:///C:/work/proj/src/a%20b.ts', 'C:\\work\\proj')).toEqual({ rel: 'src/a b.ts', abs: null });
    expect(parseLocalFileLink('file:///C:/other/x.md', 'C:\\work\\proj')).toEqual({ rel: expect.any(String), abs: 'C:\\other\\x.md' });
    expect(parseLocalFileLink('file://localhost/tmp/x.md', '/project')?.abs).toBe('/tmp/x.md');
  });
});

