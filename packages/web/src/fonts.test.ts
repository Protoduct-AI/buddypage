// 直しの一覧の 49: 書体は、長く効くキャッシュ（`/fonts/*` に immutable）のために、版のフォルダの下に置く決まり
// （packages/web/FONTS.md）。ここで、その形と index.html の道を見張る。

import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const fonts = join(root, 'public', 'fonts')

describe('self-hosted fonts live in one version folder', () => {
  const entries = readdirSync(fonts)
  const folders = entries.filter((name) => statSync(join(fonts, name)).isDirectory())

  test('the fonts folder holds only one v<number> folder (the README lives outside public/: TO-2, G6)', () => {
    expect(folders).toHaveLength(1)
    expect(folders[0]).toMatch(/^v[1-9][0-9]*$/)
    expect(entries.filter((name) => !folders.includes(name))).toEqual([])
    expect(existsSync(join(root, 'FONTS.md'))).toBe(true)
  })

  test('index.html loads fonts.css and the preloaded file from that folder', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8')
    const version = folders[0]
    const refs = [...html.matchAll(/href="(\/fonts\/[^"]+)"/g)].map((m) => m[1])
    expect(refs.length).toBeGreaterThanOrEqual(2)
    for (const ref of refs) {
      expect(ref.startsWith(`/fonts/${version}/`)).toBe(true)
      expect(existsSync(join(root, 'public', ref))).toBe(true)
    }
    expect(refs).toContain(`/fonts/${version}/fonts.css`)
  })

  test('fonts.css points only inside its own folder, and every file it names is there', () => {
    const folder = join(fonts, folders[0])
    const css = readFileSync(join(folder, 'fonts.css'), 'utf8')
    const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1])
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url).not.toMatch(/^(\/|[a-z]+:|\.\.)/)
      expect(existsSync(join(folder, url))).toBe(true)
    }
  })
})
