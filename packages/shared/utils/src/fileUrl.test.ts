import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { fileUrlToPath, urlSuffix } from './fileUrl'

// Contract: for every path Node can turn into a file URL, fileUrlToPath gives the path back,
// whatever the characters in it — with Node's own fileURLToPath as the oracle.
const NAMES = ['plain.md', 'a b.md', '中文.md', 'x#1.md', 'q?.md', '100%.md', 'semi;colon.md', "it's.md", 'é.md']

describe('fileUrlToPath', () => {
  for (const name of NAMES) {
    it(`POSIX round trip: ${name}`, () => {
      const path = `/tmp/dir with space/${name}`
      const url = pathToFileURL(path, { windows: false }).href
      expect(fileUrlToPath(url)).toBe(fileURLToPath(url, { windows: false }))
      expect(fileUrlToPath(url)).toBe(path)
    })
    it(`Windows drive round trip: ${name}`, () => {
      const path = `C:\\Users\\dev\\proj\\${name}`
      const url = pathToFileURL(path, { windows: true }).href
      expect(fileUrlToPath(url)).toBe(fileURLToPath(url, { windows: true }))
    })
    it(`UNC round trip: ${name}`, () => {
      const path = `\\\\server\\share\\${name}`
      const url = pathToFileURL(path, { windows: true }).href
      expect(fileUrlToPath(url)).toBe(fileURLToPath(url, { windows: true }))
    })
  }

  it('accepts localhost and the drive-bar spelling, and a hand-written link', () => {
    expect(fileUrlToPath('file://localhost/etc/hosts')).toBe('/etc/hosts')
    expect(fileUrlToPath('file:///C|/x/y.md')).toBe('C:\\x\\y.md')
    expect(fileUrlToPath('file:/tmp/x.md')).toBe('/tmp/x.md')
  })

  it('keeps the suffix off the path', () => {
    expect(fileUrlToPath('file:///tmp/x%231.md#L12')).toBe('/tmp/x#1.md')
    expect(urlSuffix('file:///tmp/x%231.md?line=3#L12')).toEqual({ query: 'line=3', hash: 'L12' })
  })

  it('rejects other schemes and broken escapes', () => {
    expect(fileUrlToPath('https://example.com/x')).toBeNull()
    expect(fileUrlToPath('file:///tmp/%E4.md')).toBeNull()
  })
})
