// T2a-3: ID の範囲の入れ物（文字を救う対応表を、範囲にまとめて持つ）。
import { describe, expect, test } from 'bun:test'
import { IdRangeMap, type RangeCodec } from './ranges'

/** 値は「行き先の番号」（ずらせる）。 */
const shift: RangeCodec<number> = {
  slice: (v, off) => v + off,
  join: (a, aLen, b) => (a + aLen === b ? a : null),
}

describe('IdRangeMap', () => {
  test('続いた番号は1つにまとまり、行き先は位置の分だけずれる', () => {
    const m = new IdRangeMap(shift)
    for (let i = 0; i < 20_000; i++) m.set(7, 100 + i, 1, 5_000 + i)
    expect(m.count).toBe(1)
    expect(m.size).toBe(20_000)
    expect(m.get(7, 100)).toBe(5_000)
    expect(m.get(7, 20_099)).toBe(24_999)
    expect(m.get(7, 20_100)).toBeUndefined()
    const { set, del } = m.take()
    expect(set).toHaveLength(1)
    expect(del).toEqual([])
  })

  test('途中を上書き・消すと、範囲が切り分けられ、変わった行だけを返す', () => {
    const m = new IdRangeMap(shift)
    m.set(1, 0, 10, 100)
    m.take()
    m.set(1, 4, 2, 900)
    expect(m.entries().map((e) => [e.clock, e.len, e.value])).toEqual([
      [0, 4, 100],
      [4, 2, 900],
      [6, 4, 106],
    ])
    const t = m.take()
    expect(t.set.map((e) => e.clock).sort()).toEqual([0, 4, 6])
    m.delete(1, 2, 6)
    expect(m.entries().map((e) => [e.clock, e.len, e.value])).toEqual([
      [0, 2, 100],
      [8, 2, 108],
    ])
    const t2 = m.take()
    expect(t2.del.map((d) => d.clock).sort()).toEqual([4, 6])
    expect(t2.set.map((e) => e.clock).sort()).toEqual([0, 8])
    expect(m.size).toBe(4)
  })

  test('重なる部分を、切り出した値で返す。古い物から捨てられる', () => {
    const m = new IdRangeMap(shift)
    m.set(2, 10, 5, 50)
    m.set(2, 20, 5, 70)
    expect(m.overlapping(2, 12, 10).map((p) => [p.clock, p.len, p.value])).toEqual([
      [12, 3, 52],
      [20, 2, 70],
    ])
    expect(m.evictOldest()).toBe(true)
    expect(m.has(2, 10)).toBe(false)
    expect(m.has(2, 20)).toBe(true)
  })
})
