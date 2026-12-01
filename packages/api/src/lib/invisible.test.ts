// 見えない字の扱い（T2a-4。v04 付録C の B123）: 読ませる加工と、照合のための対応表が、同じ字を「見えない」と数える。
import { describe, expect, test } from 'bun:test'
import { stripInvisible, visibleOf } from './invisible'

const PIECES = [
  'a',
  '葛',
  '城',
  '\u{E0100}', // 漢字の異体字の印
  '️',
  '︎',
  '‍', // ZWJ
  '​',
  '‮', // 方向を変える字
  '\u{E0041}', // タグの字
  '\u0007',
  '\n',
  '\t',
  '😀',
  '1',
  '⃣',
  '#',
  ' ',
]

function rand(seed: number) {
  let x = seed >>> 0 || 1
  return () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) / 0x100000000
  }
}

describe('visibleOf', () => {
  test('its text is exactly what the agent reads (stripInvisible), for 5,000 random strings', () => {
    const r = rand(42)
    for (let n = 0; n < 5000; n++) {
      let raw = ''
      const len = Math.floor(r() * 12)
      for (let i = 0; i < len; i++) raw += PIECES[Math.floor(r() * PIECES.length)]
      const v = visibleOf(raw)
      expect(v.text).toBe(stripInvisible(raw))
      // 対応表: 長さは見える文字 + 1、増えていく、指す字は見える字そのもの、最後は元の長さ。
      expect(v.map).toHaveLength(v.text.length + 1)
      expect(v.map[v.text.length]).toBe(raw.length)
      for (let k = 0; k < v.text.length; k++) {
        expect(raw[v.map[k] as number]).toBe(v.text[k])
        if (k > 0) expect(v.map[k] as number).toBeGreaterThan(v.map[k - 1] as number)
      }
    }
  })

  test('a range of visible text maps to the stored text including the selectors attached to its last character', () => {
    const raw = '葛\u{E0100}城'
    const v = visibleOf(raw)
    expect(v.text).toBe('葛城')
    // 「葛」（見える [0,1)）は、元の [0,3)（印を含む）。「城」（[1,2)）は、元の [3,4)（印を含まない）。
    expect(raw.slice(v.map[0], v.map[1])).toBe('葛\u{E0100}')
    expect(raw.slice(v.map[1], v.map[2])).toBe('城')
  })

  test('no invisible characters: identity', () => {
    const v = visibleOf('ふつうの文')
    expect(v.text).toBe('ふつうの文')
    expect(v.map).toEqual([0, 1, 2, 3, 4, 5])
  })
})
