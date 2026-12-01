// S4: 入力の読み替え。S10: 値の文字は、式として動かない（IronCalc で確かめる）。数の形。
import { beforeAll, describe, expect, test } from 'bun:test'
import { LiveSheetModel } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { engineInputForValue, interpretInput, isCellValue } from '../src/input'
import { dateSerial, formatDateTime, numFmtCode, parseNumFmtCode, USER_NUM_FMT_KINDS } from '../src/numfmt'
import { TestBook } from './helpers'

beforeAll(() => initEngineFromNode())
const NOW = Date.UTC(2026, 10, 26, 3, 0, 0)

/** 1つのセルを入れて、組み立てて、表示の値を読む。 */
function shown(input: string): { value: string; type: number; content: string } {
  const b = new TestBook(1)
  const sid = b.addSheet('Sheet1', 5, 5)
  b.setInput(sid, 1, 1, '5') // B2 = 5（A1 を指す式の相手）
  b.setInput(sid, 0, 0, input)
  const live = LiveSheetModel.build(b.a1(), NOW)
  const out = {
    value: live.formatted(0, 0, 0),
    type: live.peek(NOW, (m) => m.getCellType(0, 1, 1)),
    content: live.content(0, 0, 0),
  }
  live.free()
  return out
}

describe('S4: 判定の3つが数になる', () => {
  test('¥1,000 → 1000（通貨の形）', () => {
    expect(interpretInput('¥1,000')).toEqual({ kind: 'value', value: 1000, format: { kind: 'currency', decimals: 0 } })
    expect(shown('¥1,000')).toMatchObject({ value: '¥1,000', type: 1 })
  })
  test('10:30 → 0.4375（時刻の形）', () => {
    expect(interpretInput('10:30')).toEqual({ kind: 'value', value: 0.4375, format: { kind: 'time', seconds: false } })
    expect(shown('10:30')).toMatchObject({ value: '10:30', type: 1 })
  })
  test('2026/11/26 10:30 → 46352.4375（日時の形）', () => {
    expect(interpretInput('2026/11/26 10:30')).toEqual({
      kind: 'value',
      value: 46352.4375,
      format: { kind: 'datetime', seconds: false },
    })
    expect(shown('2026/11/26 10:30')).toMatchObject({ value: '2026/11/26 10:30', type: 1 })
  })
})

describe('S4: ほかの読み方', () => {
  const CASES: [string, unknown, string?][] = [
    ['123', 123],
    ['-1.5', -1.5],
    ['.5', 0.5],
    ['1e3', 1000],
    ['-0', 0],
    ['1,000', 1000, '#,##0'],
    ['1,000.25', 1000.25, '#,##0.00'],
    ['50%', 0.5, '0%'],
    ['12.5%', 0.125, '0.0%'],
    ['1,000%', 10, '0%'],
    ['￥1000', 1000, '"¥"#,##0'],
    ['-¥1,000', -1000, '"¥"#,##0'],
    ['¥-1,000', -1000, '"¥"#,##0'],
    ['¥1,000.5', 1000.5, '"¥"#,##0.0'],
    ['2026/11/26', 46352, 'yyyy/mm/dd'],
    ['2026-11-26', 46352, 'yyyy/mm/dd'],
    ['1900/01/01', 2, 'yyyy/mm/dd'],
    ['9999/12/31', 2958465, 'yyyy/mm/dd'],
    ['9:05:30', (9 * 3600 + 5 * 60 + 30) / 86400, 'h:mm:ss'],
    ['０：３０', 30 / 1440, 'h:mm'], // 全角
    ['１，０００', 1000, '#,##0'],
    ['−1000', -1000], // マイナスの字
    ['  42  ', 42],
    ['TRUE', true],
    ['false', false],
  ]
  test.each(CASES.map(([raw, value, code]) => [raw, value, code ?? null] as const))('%s', (raw, value, code) => {
    const it = interpretInput(raw)
    expect(it.kind).toBe('value')
    if (it.kind !== 'value') return
    expect(it.value).toBe(value as never)
    expect(it.format ? numFmtCode(it.format) : null).toBe(code)
  })

  const TEXT = [
    '$1,000',
    '€1,000',
    '11/26/2026',
    '(100)',
    '令和8年11月26日',
    '1,000円',
    '2026/02/30',
    '2026/13/01',
    '1899/12/31',
    '24:00',
    '10:60',
    '1,00',
    '¥-',
    '-¥-1',
    '090-1234-5678',
    '1e999',
    '1e-400', // 0 に落ちる数は文字のまま（レビュー 1往復めの軽い指摘）
    ' =1+1',
    '+A1',
    '-A1',
    '@A1',
    'abc',
  ]
  test.each(TEXT)('文字のまま: %s', (raw) => {
    expect(interpretInput(raw)).toEqual({ kind: 'value', value: raw })
  })

  test("式・' で始まる文字・空", () => {
    expect(interpretInput('=1+1')).toEqual({ kind: 'formula', text: '=1+1' })
    expect(interpretInput('=')).toEqual({ kind: 'value', value: '=' })
    expect(interpretInput("'=1+1")).toEqual({ kind: 'value', value: '=1+1' })
    expect(interpretInput("'123")).toEqual({ kind: 'value', value: '123' })
    expect(interpretInput('')).toEqual({ kind: 'empty' })
  })
})

describe('S10: = で始まる値（など）が、式として動かない', () => {
  // 値のセルの文字。IronCalc に生で渡すと式になる形を含む（+A1、-A1、-RAND() は、生で渡すと式になる。TS-1 で確かめた）。
  const TEXTS = [
    '=1+1',
    '=B2*2',
    '+B2',
    '-B2',
    '-RAND()',
    '+RAND()',
    '@B2',
    "'quoted",
    "''two",
    '\t=1',
    '=INFO("system")',
    '1',
  ]
  test.each(TEXTS)('文字 %s は、そのまま文字として出る', (t) => {
    const b = new TestBook(2)
    const sid = b.addSheet('Sheet1', 5, 5)
    b.setInput(sid, 1, 1, '5')
    b.setCell(sid, b.idAt(sid, 0, 0), { v: t })
    const live = LiveSheetModel.build(b.a1(), NOW)
    expect(live.formatted(0, 0, 0)).toBe(t)
    expect(live.peek(NOW, (m) => m.getCellType(0, 1, 1))).toBe(2) // 文字
    live.free()
  })

  test('IronCalc に渡す形', () => {
    expect(engineInputForValue('=1+1')).toBe("'=1+1")
    expect(engineInputForValue("'x")).toBe("''x")
    expect(engineInputForValue('')).toBe('')
    expect(engineInputForValue(1e21)).toBe('1e+21')
    expect(engineInputForValue(-0)).toBe('0')
    expect(engineInputForValue(true)).toBe('TRUE')
    expect(() => engineInputForValue(Number.NaN)).toThrow()
  })

  test('値の形の検査', () => {
    expect(isCellValue(1, 10)).toBe(true)
    expect(isCellValue(Number.POSITIVE_INFINITY, 10)).toBe(false)
    expect(isCellValue('x'.repeat(11), 10)).toBe(false)
    expect(isCellValue(null, 10)).toBe(false)
    expect(isCellValue({}, 10)).toBe(false)
  })

  test('数と真偽は、数と真偽として計算に使える', () => {
    const b = new TestBook(4)
    const sid = b.addSheet('Sheet1', 5, 5)
    b.setInput(sid, 0, 0, '¥1,000')
    b.setInput(sid, 1, 0, '10:30')
    b.setInput(sid, 2, 0, 'TRUE')
    b.setInput(sid, 3, 0, '=A1*2+A2*24+N(A3)')
    const live = LiveSheetModel.build(b.a1(), NOW)
    expect(live.formatted(0, 3, 0)).toBe(String(2000 + 10.5 + 1))
    live.free()
  })
})

describe('数の形', () => {
  test('人が選べる7つ（S4・S19）と、形の文字の一覧', () => {
    expect(USER_NUM_FMT_KINDS).toEqual(['general', 'number', 'percent', 'currency', 'date', 'time', 'datetime'])
    expect(numFmtCode({ kind: 'time' })).toBe('h:mm')
    expect(numFmtCode({ kind: 'datetime' })).toBe('yyyy/mm/dd h:mm')
    expect(numFmtCode({ kind: 'number' })).toBe('#,##0')
    expect(numFmtCode({ kind: 'percent' })).toBe('0%')
    expect(numFmtCode({ kind: 'currency' })).toBe('"¥"#,##0')
    expect(numFmtCode({ kind: 'date' })).toBe('yyyy/mm/dd')
    expect(parseNumFmtCode('"¥"#,##0.00')).toEqual({ kind: 'currency', decimals: 2 })
    expect(parseNumFmtCode('yyyy/mm/dd h:mm')).toEqual({ kind: 'datetime', seconds: false })
    for (const bad of ['0.000', '[$¥-411]#,##0', 'ggge', '"x"', '', null, 1]) expect(parseNumFmtCode(bad)).toBeNull()
  })

  test('日付の番号は IronCalc と同じ（1899-12-30 から。1900-02-29 は無い）', () => {
    expect(dateSerial(1900, 1, 1)).toBe(2)
    expect(dateSerial(1900, 2, 28)).toBe(60)
    expect(dateSerial(1900, 3, 1)).toBe(61)
    expect(dateSerial(2026, 11, 26)).toBe(46352)
    expect(dateSerial(1900, 2, 29)).toBeNull()
    expect(dateSerial(2024, 2, 29)).toBe(45351)
  })

  test('時刻は、いちばん近い秒に丸めて出す（IronCalc は切り捨てて1分前に見える。全部の分で確かめる）', () => {
    let wrong = 0
    for (let k = 0; k < 1440; k++) {
      const want = `${Math.floor(k / 60)}:${String(k % 60).padStart(2, '0')}`
      if (formatDateTime(46352 + k / 1440, { kind: 'time' }) !== want) wrong++
      if (formatDateTime(46352 + k / 1440, { kind: 'datetime' }) !== `2026/11/26 ${want}`) wrong++
    }
    expect(wrong).toBe(0)
    expect(formatDateTime(46352.99999999, { kind: 'datetime', seconds: true })).toBe('2026/11/27 0:00:00')
    expect(formatDateTime(46352.99999999, { kind: 'date' })).toBe('2026/11/26')
    expect(formatDateTime(-1, { kind: 'date' })).toBeNull()
    expect(formatDateTime(3_000_000, { kind: 'date' })).toBeNull()
  })

  test('S18 確かめ②: 10:31 などを MINUTE・HOUR で読むとずれない。TEXT(…,"h:mm") は IronCalc の中で切り捨てる（直せない。数を見張る）', () => {
    const b = new TestBook(6)
    const sid = b.addSheet('Sheet1', 1440, 4)
    for (let k = 0; k < 1440; k++) {
      b.setInput(sid, k, 0, `${Math.floor(k / 60)}:${String(k % 60).padStart(2, '0')}`)
      b.setInput(sid, k, 1, `=MINUTE(A${k + 1})`)
      b.setInput(sid, k, 2, `=HOUR(A${k + 1})`)
      b.setInput(sid, k, 3, `=TEXT(A${k + 1},"h:mm")`)
    }
    const live = LiveSheetModel.build(b.a1(), NOW)
    let wrongMinute = 0
    let wrongHour = 0
    let wrongText = 0
    for (let k = 0; k < 1440; k++) {
      if (live.formatted(0, k, 1) !== String(k % 60)) wrongMinute++
      if (live.formatted(0, k, 2) !== String(Math.floor(k / 60))) wrongHour++
      if (live.formatted(0, k, 3) !== `${Math.floor(k / 60)}:${String(k % 60).padStart(2, '0')}`) wrongText++
    }
    expect(live.formatted(0, 631, 3)).toBe('10:30') // 10:31 が 10:30 になる（IronCalc 0.9.1）
    live.free()
    expect([wrongMinute, wrongHour]).toEqual([0, 0])
    // IronCalc の版を上げてこの数が変わったら、S18 の制限の一覧を見直す。
    expect(wrongText).toBe(646)
  }, 60_000) // 正しさだけを見る（1,440 行を組んで読む。速さは見ない）。重い機械では Bun の既定の 5 秒を越えるため、上限を明示する

  test('組み立てた画面の値でも、時刻の表示が正しい（10:31 が 10:30 に見えない）', () => {
    const b = new TestBook(5)
    const sid = b.addSheet('Sheet1', 60, 2)
    for (let i = 0; i < 60; i++) b.setInput(sid, i, 0, `10:${String(i).padStart(2, '0')}`)
    b.setInput(sid, 0, 1, '=A2+TIME(0,1,0)')
    b.cells.get(`${sid}|${b.idAt(sid, 0, 1)}`)!.numFmt = { kind: 'time' }
    const live = LiveSheetModel.build(b.a1(), NOW)
    for (let i = 0; i < 60; i++) expect(live.formatted(0, i, 0)).toBe(`10:${String(i).padStart(2, '0')}`)
    expect(live.formatted(0, 0, 1)).toBe('10:02')
    live.free()
  })
})
