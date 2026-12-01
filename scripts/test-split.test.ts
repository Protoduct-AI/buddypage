import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './lib/files'
import { checkCoverage, crashed, findTests, planGroups, runGroup, runOnce, summarize } from './test-split'

// TB-0（SPEC v08 の 2e 章の E1）: 組に分けて回すとき、テストを漏らさない・固まって待ち続けない。

let work = ''
beforeAll(() => {
  work = mkdtempSync(join('/tmp', 'tb0-split-'))
})
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})

describe('組の分け方', () => {
  test('src の直下のフォルダごと、src の直下のファイルごと、src の外は1ファイルずつ', () => {
    const found = ['src/a/x.test.ts', 'src/a/b/y.test.tsx', 'src/top.test.ts', 'src/c/z.spec.ts', 'test/w.test.ts']
    expect(planGroups(found).map((g) => [g.arg, g.files.length])).toEqual([
      ['./src/a/', 2],
      ['./src/c/', 1],
      ['./src/top.test.ts', 1],
      ['./test/w.test.ts', 1],
    ])
  })

  test('組の合計が、見つけたファイルの全部と合わなければ、足りないものと余分を返す', () => {
    const found = ['src/a/x.test.ts', 'src/b/y.test.ts']
    const groups = planGroups(found)
    expect(checkCoverage(found, groups)).toEqual({ missing: [], extra: [] })
    expect(checkCoverage(found, groups.slice(1))).toEqual({ missing: ['src/a/x.test.ts'], extra: [] })
    expect(checkCoverage(['src/b/y.test.ts'], groups)).toEqual({ missing: [], extra: ['src/a/x.test.ts'] })
  })

  test('本物の packages/web: 全部のテストのファイルが、どれか1つの組に入る', () => {
    const dir = join(ROOT, 'packages', 'web')
    const found = findTests(dir)
    expect(found.length).toBeGreaterThan(50)
    expect(checkCoverage(found, planGroups(found))).toEqual({ missing: [], extra: [] })
    // Bun がテストと見なす名前を、全部拾う（.test・_test_・.spec・_spec_）。
    const fake = join(work, 'names')
    mkdirSync(join(fake, 'src', 'k'), { recursive: true })
    for (const name of ['a.test.ts', 'b_test_.tsx', 'c.spec.js', 'd_spec_.ts', 'e.ts', 'f.test.css'])
      writeFileSync(join(fake, 'src', 'k', name), '')
    expect(findTests(fake)).toEqual(['src/k/a.test.ts', 'src/k/b_test_.tsx', 'src/k/c.spec.js', 'src/k/d_spec_.ts'])
  })
})

describe('照らしと時間切れ', () => {
  const ok = { arg: 'a', ok: true, pass: 3, fail: 0, files: 2, expected: 2, timedOut: false, retried: false, code: 0 }

  test('Bun が読んだファイルの数が、見つけた数と違えば、失敗', () => {
    expect(summarize(['x', 'y'], [ok]).ok).toBe(true)
    const short = summarize(['x', 'y', 'z'], [ok])
    expect(short.ok).toBe(false)
    expect(short.lines.join('\n')).toContain('ファイルの数が合わない: 見つけた 3、Bun が読んだ 2')
  })

  test('1つでも失敗・時間切れなら、全部が失敗', () => {
    expect(
      summarize(['x', 'y', 'z'], [ok, { ...ok, files: 1, expected: 1, ok: false, timedOut: true, code: null }]).ok,
    ).toBe(false)
  })

  test('組ごとに、読んだ数と受け持つ数を比べる（合計が合っても、組の間のずれは失敗）', () => {
    const extra = { ...ok, arg: 'a', files: 3, expected: 2 }
    const short = { ...ok, arg: 'b', files: 1, expected: 2 }
    const result = summarize(['1', '2', '3', '4'], [extra, short])
    expect(result.ok).toBe(false)
    expect(result.lines.filter((l) => l.startsWith('失敗')).length).toBe(3)
    expect(result.lines.join('\n')).toContain('受け持ち 2、読んだ 1')
  })

  test('上限を過ぎた子は止めて、時間切れとして返す（待ち続けない）', async () => {
    const started = Date.now()
    const r = await runOnce(['sleep', '30'], work, 300, () => {})
    expect(r.timedOut).toBe(true)
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  test('時間切れの組は、回し直さずに失敗', async () => {
    const dir = join(work, 'slow')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'slow.test.ts'),
      "import { test } from 'bun:test'\ntest('slow', async () => { await Bun.sleep(20_000) }, 30_000)\n",
    )
    const r = await runGroup({ arg: './slow.test.ts', files: ['slow.test.ts'] }, dir, 1_500, () => {})
    expect([r.ok, r.timedOut, r.retried]).toEqual([false, true, false])
  })

  test('通る組と、落ちる組（テストの失敗は回し直さない）', async () => {
    const dir = join(work, 'mixed')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'good.test.ts'),
      "import { expect, test } from 'bun:test'\ntest('a', () => expect(1).toBe(1))\n",
    )
    writeFileSync(
      join(dir, 'bad.test.ts'),
      "import { expect, test } from 'bun:test'\ntest('b', () => expect(1).toBe(2))\n",
    )
    const good = await runGroup({ arg: './good.test.ts', files: ['good.test.ts'] }, dir, 30_000, () => {})
    expect([good.ok, good.pass, good.files]).toEqual([true, 1, 1])
    const bad = await runGroup({ arg: './bad.test.ts', files: ['bad.test.ts'] }, dir, 30_000, () => {})
    expect([bad.ok, bad.fail, bad.retried]).toEqual([false, 1, false])
  })

  test('Bun ごと落ちた、の見分け（テストの失敗は落ちたに入れない）', () => {
    expect(crashed(139, '')).toBe(true)
    expect(crashed(1, 'panic(main thread): Segmentation fault')).toBe(true)
    expect(crashed(1, ' 2 fail\n')).toBe(false)
    expect(crashed(1, 'error: script failed')).toBe(false)
    expect(crashed(0, 'panic')).toBe(false)
  })
})
