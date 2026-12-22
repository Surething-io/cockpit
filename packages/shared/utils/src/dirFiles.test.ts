import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { listDirFiles, readFileWithin } from './dirFiles'

let root: string
let skill: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'dir-files-'))
  skill = join(root, 'my-skill')
  mkdirSync(join(skill, 'reference'), { recursive: true })
  mkdirSync(join(skill, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '# skill')
  writeFileSync(join(skill, 'reference', 'a.md'), 'ref a')
  writeFileSync(join(skill, '.hidden'), 'secret')
  writeFileSync(join(skill, 'node_modules', 'x', 'i.js'), 'dep')
  writeFileSync(join(skill, 'blob.bin'), Buffer.from([1, 0, 2]))
  writeFileSync(join(root, 'outside.txt'), 'outside')
  symlinkSync(join(root, 'outside.txt'), join(skill, 'escape.txt'))
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('listDirFiles', () => {
  it('lists regular files, skipping dot entries, dependency dirs and symlinks', async () => {
    const { files } = await listDirFiles(skill)
    expect(files.map((f) => f.path)).toEqual(['blob.bin', 'reference/a.md', 'SKILL.md'])
  })
})

describe('readFileWithin', () => {
  it('reads a text file inside the skill', async () => {
    expect(await readFileWithin(skill, 'reference/a.md')).toMatchObject({ kind: 'text', content: 'ref a' })
  })

  it('refuses paths that leave the skill directory', async () => {
    expect(await readFileWithin(skill, '../outside.txt')).toEqual({ kind: 'outside' })
    expect(await readFileWithin(skill, join(root, 'outside.txt'))).toEqual({ kind: 'outside' })
  })

  it('refuses a symlink that points out of the skill directory', async () => {
    expect(await readFileWithin(skill, 'escape.txt')).toEqual({ kind: 'outside' })
  })

  it('reports binaries without serving them', async () => {
    expect(await readFileWithin(skill, 'blob.bin')).toMatchObject({ kind: 'binary' })
  })
})

describe('missing versus unreadable', () => {
  it('answers "missing" / an empty listing only when the path does not exist', async () => {
    expect(await readFileWithin(skill, 'no-such.md')).toEqual({ kind: 'missing' })
    expect(await readFileWithin(join(root, 'gone'), 'a.md')).toEqual({ kind: 'missing' })
    expect(await listDirFiles(join(root, 'gone'))).toEqual({ files: [], truncated: false })
  })

  // Windows has no read bit for chmod to clear, so nothing there becomes unreadable this way.
  it.skipIf(process.platform === 'win32')('throws when a path exists but cannot be read, instead of calling it missing', async () => {
    const locked = join(root, 'locked')
    mkdirSync(locked)
    writeFileSync(join(locked, 'a.md'), 'a')
    chmodSync(join(locked, 'a.md'), 0o000)
    try {
      await expect(readFileWithin(locked, 'a.md')).rejects.toMatchObject({ code: 'EACCES' })
      chmodSync(locked, 0o000)
      await expect(listDirFiles(locked)).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      chmodSync(locked, 0o755)
      chmodSync(join(locked, 'a.md'), 0o644)
    }
  })
})
