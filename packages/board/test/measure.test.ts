// 文字の見積もりと折り返し。試作C の test/layout.test.ts の「文字の見積もりと折り返し」を移し、
// 見た目 C の書体・絵文字（書記素ごとに 1.5em）・カーニングの分を足した。
import { describe, expect, test } from 'bun:test'
import { seededRng } from '../src/elements'
import { charEm, EMOJI_EM, graphemeEm, graphemes, lineWidth, wrapText } from '../src/measure'
import { REFERENCES } from './helpers/reference'

describe('見積もり', () => {
  test('見積もりは、3つの実測（Inter が先、Noto Sans JP が先、Helvetica と同じ幅）のどれよりも狭くならない', () => {
    const samples = [
      '棚の番号が店ごとに違う',
      'Shipped the new onboarding flow',
      '来客の名札を印刷（Brother QL-820NWB）',
      'ｶﾀｶﾅ 123 ABC',
      'WWWWWWWW@@@@',
      '“quoted” — dash … ‰',
      '*A*B*C "*" 1*2',
      'fi fl ffi Tr Ty Wa',
      'Ångström · naïve · façade',
      '2026-11-24 15:00〜17:30',
      'https://example.com/very/long/path?query=1',
    ]
    for (const s of samples)
      for (const [name, m] of REFERENCES) {
        const est = lineWidth(s, 16)
        expect([s, name, est + 0.001 >= m(s, 16, 2)]).toEqual([s, name, true])
      }
  })

  test('でたらめな ASCII・Latin-1 の並び 2,000 通りでも、見積もりは実測より狭くならない（カーニングの組を含む）', () => {
    const rng = seededRng(11)
    const chars: string[] = []
    for (let c = 0x20; c < 0x7f; c++) chars.push(String.fromCharCode(c))
    for (let c = 0xa1; c <= 0xff; c++) chars.push(String.fromCharCode(c))
    for (let i = 0; i < 2000; i++) {
      let s = ''
      const n = 2 + (rng.int() % 24)
      for (let k = 0; k < n; k++) s += chars[rng.int() % chars.length]
      for (const [, m] of REFERENCES) expect(lineWidth(s, 16) + 0.001).toBeGreaterThanOrEqual(m(s, 16, 2))
    }
  })

  test('全角は 1em、半角の英数字はそれより狭い', () => {
    expect(lineWidth('あ漢ア。', 20)).toBe(80)
    expect(lineWidth('abc', 20)).toBeLessThan(40)
    expect(lineWidth('ｱ', 20)).toBeLessThanOrEqual(20)
  })

  test('結合文字・異体字セレクタ・ZWJ は幅0。表に無い字は 1em', () => {
    expect(charEm(0x0301)).toBe(0)
    expect(charEm(0xfe0f)).toBe(0)
    expect(charEm(0x200d)).toBe(0)
    expect(charEm(0x0e01)).toBe(1) // タイ文字（どの書体も持たない）
  })

  test('絵文字は、書記素ごとに 1.5em（キーキャップ、異体字つき、旗、肌の色、家族も）', () => {
    for (const g of ['👍', '1️⃣', '#️⃣', '©️', '™️', '⏰', '▶️', '🇯🇵', '👍🏽', '👨‍👩‍👧', '🏳️‍🌈']) {
      expect(graphemes(g).length).toBe(1)
      expect([g, graphemeEm(g)]).toEqual([g, EMOJI_EM])
      expect(lineWidth(g, 20)).toBe(30)
    }
    // 試作C は、この字を狭く見積もっていた（レビューの軽い指摘6）
    expect(lineWidth('1️⃣', 16)).toBeGreaterThanOrEqual(24)
  })

  test('R8: キーキャップと異体字の印つき 1️⃣ #️⃣ ©️ ™️ ⏰ ▶️ は、それぞれ1つの書記素で 1.5em。実測の3つより狭くない', () => {
    for (const g of ['1️⃣', '#️⃣', '©️', '™️', '⏰', '▶️']) {
      expect([g, graphemes(g).length, graphemeEm(g)]).toEqual([g, 1, 1.5])
      for (const [name, m] of REFERENCES)
        expect([g, name, lineWidth(g, 16) + 0.001 >= m(g, 16, 2)]).toEqual([g, name, true])
    }
    // 並べても、1つずつの和（組の広がりは足さない）
    expect(lineWidth('1️⃣#️⃣©️™️⏰▶️', 16)).toBe(6 * 1.5 * 16)
  })

  test('2文字を並べると広がる組（Inter の「*」の前後など）は、その分を足す', () => {
    const plain = lineWidth('*', 16) + lineWidth('A', 16)
    expect(lineWidth('*A', 16)).toBeGreaterThan(plain)
    expect(lineWidth('ab', 16)).toBe(lineWidth('a', 16) + lineWidth('b', 16))
  })
})

describe('折り返し', () => {
  test('折り返した行は幅に収まり、文字は1つも失われない。行の頭に句読点や閉じかっこが来ない', () => {
    const rng = seededRng(9)
    const pool = [
      ...'棚の番号が店ごとに違うため、同じ品物を2回数えた。（来月から直す）「はい」ABC def 12,345 円 https://example.com/x/y ゃゅょー！？*',
    ]
    for (let i = 0; i < 300; i++) {
      let s = ''
      const n = 5 + (rng.int() % 120)
      for (let k = 0; k < n; k++) s += pool[rng.int() % pool.length]
      const max = 60 + (rng.int() % 300)
      const w = wrapText(s, max, 16, 1.4)
      expect(w.lines.join('').replace(/\s/g, '')).toBe(s.replace(/\s/g, ''))
      for (const line of w.lines) {
        // 1文字だけで幅を超える場合を除いて、幅に収まる
        if (graphemes(line).length > 1) expect(lineWidth(line, 16)).toBeLessThanOrEqual(max + 0.001)
      }
      expect(w.height).toBeCloseTo(w.lines.length * 16 * 1.4, 6)
      expect(w.width).toBe(Math.max(...w.lines.map((l) => lineWidth(l, 16))))
    }
    // 禁則: 幅に余裕があるときは、句読点・閉じかっこ・小さいかなが行の頭に来ない
    const w = wrapText('あいうえお、かきくけこ。（さしすせそ）たちつてっと', 5.5 * 16, 16, 1.4)
    for (const line of w.lines) expect('、。）っ').not.toContain([...line][0])
    // 開きかっこが行の終わりに来ない
    for (const line of w.lines) expect('（').not.toContain([...line].at(-1))
  })

  test('空白の無い長い語（URL）は、文字ごとに切って収める', () => {
    const w = wrapText('https://example.com/very/long/path/that-cannot-be-broken', 100, 16, 1.4)
    expect(w.lines.length).toBeGreaterThan(3)
    for (const line of w.lines) expect(lineWidth(line, 16)).toBeLessThanOrEqual(100.001)
  })

  test('もとの改行は残る。絵文字と結合文字で壊れない（書記素の途中で切らない）', () => {
    expect(wrapText('1行目\n\n3行目', 500, 16, 1.4).lines).toEqual(['1行目', '', '3行目'])
    const w = wrapText('👨‍👩‍👧 が é 🇯🇵 👍🏽', 40, 16, 1.4)
    expect(w.lines.join('').replace(/\s/g, '')).toBe('👨‍👩‍👧がé🇯🇵👍🏽')
    for (const line of w.lines) for (const g of graphemes(line)) expect(g).not.toBe('‍')
  })

  test('長い文 2,000字の折り返しは速い（100回で 1.5 秒未満）', () => {
    const text = '棚卸しのときに、店ごとに棚の番号の付け方が違っていた。Inventory numbers differ. '
      .repeat(40)
      .slice(0, 2000)
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) wrapText(text, 248, 16, 1.4)
    expect(performance.now() - t0).toBeLessThan(1500)
  })
})

describe('長い語', () => {
  test('空白の無い 2,000字の英数字も、速く折り返す（100回で 1.5 秒未満）', () => {
    const word = 'Supercalifragilisticexpialidocious'.repeat(60).slice(0, 2000)
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) wrapText(word, 148, 16, 1.4)
    expect(performance.now() - t0).toBeLessThan(1500)
    expect(wrapText(word, 148, 16, 1.4).lines.join('')).toBe(word)
  })
})

describe('折り返しの手間（TF-2）', () => {
  // スライドの欄は、打つたびに、字の大きさを変えながら本文の全部を折り返して収まりを探す。前の作りは、行に かたまり を足す
  // たびに行の全部を測り直していたので、手間が「字の数 × 行の長さ」になり、ほぼ満杯（約 5000 字）の欄で1字打つのに
  // 0.2〜0.5 秒かかった（重い機械で、e2e の slides-edit「nearly full field at once」が 30 秒を越えた）。
  // 掛かった秒ではなく、増え方で見る: 同じ 3000 字を、行の長さだけ 16 倍にして折り返す。行を伸ばしていく作りなら手間は
  // ほぼ同じ（比は約 1）。行を測り直す作りなら行の長さに比例して増える（比は約 4）。間の 2 で分ける。
  test('folding the same text into 16 times longer lines costs about the same', () => {
    const text = 'あ'.repeat(3000)
    const once = (width: number) => {
      const t0 = performance.now()
      wrapText(text, width, 16, 1.2)
      return performance.now() - t0
    }
    once(100)
    once(1600)
    let narrow = Number.POSITIVE_INFINITY
    let wide = Number.POSITIVE_INFINITY
    // 交互に1回ずつ測り、それぞれいちばん速い回で比べる（機械が重くても、両方が同じだけ遅くなる）。
    for (let i = 0; i < 9; i++) {
      narrow = Math.min(narrow, once(100))
      wide = Math.min(wide, once(1600))
    }
    expect(wide / narrow).toBeLessThan(2)
    // 結果は、行を伸ばしても測り直しても同じ（1行の幅は、その行の文を最初から測った値と1ビットも違わない）。
    const wrapped = wrapText(text, 1600, 16, 1.2)
    for (const line of wrapped.lines) expect(lineWidth(line, 16)).toBeLessThanOrEqual(1600)
    expect(wrapped.width).toBe(Math.max(...wrapped.lines.map((l) => lineWidth(l, 16))))
  })
})
