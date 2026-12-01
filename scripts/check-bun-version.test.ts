import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkBunVersion, compareVersions, pinnedVersion } from './check-bun-version'
import { ROOT } from './lib/files'

// TB-1（SPEC v08 の 2e 章 E2）: 古い Bun のまま、黙ってテストが回らない。

describe('Bun の版の確かめ', () => {
  test('packageManager から版を取り出す。形が違えば null', () => {
    expect(pinnedVersion('bun@1.4.5')).toBe('1.4.5')
    expect(pinnedVersion('npm@10.0.0')).toBeNull()
    expect(pinnedVersion('bun@^1.4.5')).toBeNull()
    expect(pinnedVersion(undefined)).toBeNull()
  })

  test('版の比べ（数で。字の順ではない）', () => {
    expect(compareVersions('1.3.6', '1.4.5')).toBeLessThan(0)
    expect(compareVersions('1.4.5', '1.4.5')).toBe(0)
    expect(compareVersions('1.4.10', '1.4.5')).toBeGreaterThan(0)
    expect(compareVersions('1.10.0', '1.4.5')).toBeGreaterThan(0)
    expect(compareVersions('2.0.0', '1.4.5')).toBeGreaterThan(0)
    expect(compareVersions('1.4.5-canary.3+abc', '1.4.5')).toBe(0)
  })

  test('古い版は止め、版の名前と上げ方を出す。同じ・新しい版は通す', () => {
    const msg = checkBunVersion('1.3.6', 'bun@1.4.5')
    expect(msg).toContain('Bun 1.3.6 は古い')
    expect(msg).toContain('bun-v1.4.5')
    expect(checkBunVersion('1.4.5', 'bun@1.4.5')).toBeNull()
    expect(checkBunVersion('1.5.0', 'bun@1.4.5')).toBeNull()
  })

  test('packageManager が無い・形が違うときも止める（黙って通さない）', () => {
    expect(checkBunVersion('1.4.5', undefined)).toContain('packageManager')
    expect(checkBunVersion('1.4.5', 'bun@latest')).toContain('packageManager')
  })

  test('このリポジトリの package.json は、いま回している Bun で通る', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { packageManager?: unknown }
    expect(pinnedVersion(pkg.packageManager)).not.toBeNull()
    expect(checkBunVersion(Bun.version, pkg.packageManager)).toBeNull()
  })

  test('テストの入口（根の test・test:workerd・test:browser と、画面の test）が、先に版を確かめる', () => {
    const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    const web = JSON.parse(readFileSync(join(ROOT, 'packages', 'web', 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }
    for (const script of [
      root.scripts.test,
      root.scripts['test:workerd'],
      root.scripts['test:browser'],
      web.scripts.test,
    ])
      expect(script).toMatch(/^bun (\.\.\/\.\.\/)?scripts\/check-bun-version\.ts && /)
  })
})
