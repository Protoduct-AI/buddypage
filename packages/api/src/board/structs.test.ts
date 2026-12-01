// T3a-2b（SPEC v06 R15）: 配列の形で、構造の数が書いた要素の数だけ増えないことを、T3a-2 の 5a の表の場面で確かめる。
// 判定: 1人（1接続、またはエージェント）が書く3場面（付箋のドラッグ 200 ms＋最後、全部の書き直し、20要素ずつ）で、増えた
// 構造（保存から読み直した後）÷ 書いた要素の数が 5% 以下。エージェントの全書き直し×150回の後も、構造が 100 以下。
// 測った値（2026-11-26、手元の Mac）: ドラッグ 2.42%（10回ごとにつなぎ直す）・1.67%（1接続）、全書き直し 0%（構造 3）、
// 20要素ずつ 0%（番号順）・0.51%（ばらばら）。前のマップの形はどれも 100%（全書き直しは 150回目で 151,000＝上限）。
// 数は、場面を写した scripts/bench-board-structs.ts でも出せる（`--form both` でマップの形と比べる）。
import { describe, expect, test } from 'bun:test'
import { SCENARIOS } from '../test/board-structs'

const MAX_SHARE = 0.05
const MAX_STRUCTS_AFTER_REWRITES = 100

describe('R15: one writer does not grow the struct count with every element write (array form)', () => {
  const oneWriter = SCENARIOS.filter((s) => s.oneWriter)

  test('the three kinds of one-writer scenarios are all here', () => {
    expect(new Set(oneWriter.map((s) => s.oneWriter))).toEqual(new Set(['drag', 'rewrite', 'twenty']))
  })

  test.each(oneWriter.map((s) => [s.name, s] as const))(
    '%s: grown structs ≤ 5% of element writes; everyone reads the same',
    (_name, s) => {
      const row = s.run('kv')
      expect(row.same).toBe(true)
      expect(row.elementWrites).toBeGreaterThanOrEqual(12_000)
      expect(row.share).toBeLessThanOrEqual(MAX_SHARE)
      // 書いた直後と、読み直した後で同じ（読み直して増えも減りもしない）。
      expect(row.reloaded).toBe(row.structs)
      if (s.oneWriter === 'rewrite') expect(row.reloaded).toBeLessThanOrEqual(MAX_STRUCTS_AFTER_REWRITES)
    },
    60_000,
  )

  test('for comparison, the old map form grows by every element write in the drag scenario (100%)', () => {
    const drag = oneWriter.find((s) => s.oneWriter === 'drag')!
    const row = drag.run('map')
    expect(row.share).toBeGreaterThan(0.99)
  })
})
