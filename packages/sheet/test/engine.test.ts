// 組み立て（S11）、時刻の差し替え（S7）、地域と時間帯（S4）、IronCalc を止める形への守り。
import { beforeAll, describe, expect, test } from 'bun:test'
import type { A1Book } from '../src/a1book'
import { DEFAULT_TIMEZONE, isValidTimezone } from '../src/a1book'
import {
  ENGINE_CLOCK_OFFSET_MS,
  evaluationMinute,
  hasUnboundedRange,
  LiveSheetModel,
  withEngineEnv,
} from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { growthForCell, renderFormula, storeFormula } from '../src/formula'
import { DEFAULT_SHEET_COLS, DEFAULT_SHEET_ROWS, MAX_COLS, MAX_ROWS } from '../src/limits'
import { TestBook } from './helpers'

beforeAll(() => initEngineFromNode())

const at = (iso: string) => Date.parse(iso)

function one(input: string, nowMs: number, tz = DEFAULT_TIMEZONE, fmt?: Parameters<TestBook['setCell']>[3]) {
  const b = new TestBook(1)
  b.timezone = tz
  const sid = b.addSheet('Sheet1', 3, 3)
  b.setInput(sid, 0, 0, input)
  if (fmt) b.cells.get(`${sid}|${b.idAt(sid, 0, 0)}`)!.numFmt = fmt
  const live = LiveSheetModel.build(b.a1(), nowMs)
  const v = live.formatted(0, 0, 0)
  live.free()
  return v
}

describe('S7: 時刻（分に切り下げた今。全員で同じ）', () => {
  test('同じ分なら、秒が違っても同じ値。分が変われば変わる', () => {
    const a = one('=NOW()', at('2026-11-26T05:49:01Z'), DEFAULT_TIMEZONE, { kind: 'datetime', seconds: true })
    const b = one('=NOW()', at('2026-11-26T05:49:59.999Z'), DEFAULT_TIMEZONE, { kind: 'datetime', seconds: true })
    const c = one('=NOW()', at('2026-11-26T05:50:00Z'), DEFAULT_TIMEZONE, { kind: 'datetime', seconds: true })
    expect(a).toBe(b)
    expect(a).toBe('2026/11/26 14:49:30') // 東京。分＋30 秒（上の決まり）
    expect(c).toBe('2026/11/26 14:50:30')
  })

  test('時刻の形 h:mm で、全部の分が正しく出る（1分前に見えない）', () => {
    const base = at('2026-11-26T00:00:00Z')
    let wrong = 0
    for (let k = 0; k < 1440; k += 7) {
      const v = one('=NOW()', base + k * 60_000 + 59_000, 'UTC', { kind: 'time' })
      if (v !== `${Math.floor(k / 60)}:${String(k % 60).padStart(2, '0')}`) wrong++
    }
    expect(wrong).toBe(0)
  })

  test('TODAY は、ブックの時間帯の日付', () => {
    const t = at('2026-11-26T15:30:00Z') // 東京は 11/27 0:30、UTC は 11/26
    expect(one('=TODAY()', t, 'Asia/Tokyo', { kind: 'date' })).toBe('2026/11/27')
    expect(one('=TODAY()', t, 'UTC', { kind: 'date' })).toBe('2026/11/26')
  })

  test('時刻の関数を使う式とブックに印が付く', () => {
    const b = new TestBook(1)
    const sid = b.addSheet('Sheet1', 2, 2)
    b.setInput(sid, 0, 0, '=1+1')
    expect(b.a1().usesTime).toBeUndefined()
    b.setInput(sid, 1, 0, '=TODAY()+A1')
    const a1 = b.a1()
    expect(a1.usesTime).toBe(true)
    expect(a1.sheets[0].cells.map((c) => c.usesTime ?? false)).toEqual([false, true])
  })

  test('evaluatedAt は切り下げた分。時刻だけ進めて計算し直せる', () => {
    const b = new TestBook(1)
    const sid = b.addSheet('Sheet1', 2, 2)
    b.setInput(sid, 0, 0, '=MINUTE(NOW())')
    const live = LiveSheetModel.build(b.a1(), at('2026-11-26T05:49:40Z'))
    expect(live.evaluatedAt).toBe(at('2026-11-26T05:49:00Z'))
    expect(live.formatted(0, 0, 0)).toBe('49')
    live.reevaluate(at('2026-11-26T05:51:10Z'))
    expect(live.formatted(0, 0, 0)).toBe('51')
    expect(live.evaluatedAt).toBe(at('2026-11-26T05:51:00Z'))
    live.free()
  })

  test('差し替えは計算の間だけ。例外でも元に戻る', () => {
    const realNow = Date.now
    const realRandom = Math.random
    expect(withEngineEnv(at('2026-11-26T05:49:40Z'), () => Date.now())).toBe(
      evaluationMinute(at('2026-11-26T05:49:40Z')) + ENGINE_CLOCK_OFFSET_MS,
    )
    expect(() =>
      withEngineEnv(0, () => {
        throw new Error('x')
      }),
    ).toThrow('x')
    expect(Date.now).toBe(realNow)
    expect(Math.random).toBe(realRandom)
  })

  test('乱数（断る関数をすり抜けて届いたとき）も、毎回同じ値（守りの2つめ）', () => {
    const book: A1Book = {
      timezone: 'UTC',
      sheets: [{ name: 'S', rows: 2, cols: 1, cells: [{ row: 0, col: 0, input: '=RAND()' }] }],
    }
    const x = LiveSheetModel.build(book, 0)
    const y = LiveSheetModel.build(book, 123_456_789)
    expect(x.formatted(0, 0, 0)).toBe(y.formatted(0, 0, 0))
    x.free()
    y.free()
  })
})

describe('S4: 地域・時間帯', () => {
  test('時間帯の確かめ（IronCalc と同じく Intl）', () => {
    expect(isValidTimezone('Asia/Tokyo')).toBe(true)
    expect(isValidTimezone('UTC')).toBe(true)
    expect(isValidTimezone('Bad/Zone')).toBe(false)
    expect(isValidTimezone('')).toBe(false)
    expect(isValidTimezone(1)).toBe(false)
  })
  test('地域は en に固定（日付の既定の形、CELL("filename") が全員同じ）', () => {
    const v = one('=CELL("filename")', 0)
    expect(v).toBe('[Book.xlsx]Sheet1')
  })
})

describe('組み立て（S11）', () => {
  test('シートの名前が重なっても、使えなくても、組み立てられ、式は正しいシートを指す', () => {
    const b = new TestBook(9)
    const s1 = b.addSheet('Data', 3, 3)
    const s2 = b.addSheet('data', 3, 3) // 大文字と小文字だけ違う（同時に足すと起きる）
    const s3 = b.addSheet('bad[name]', 3, 3) // 部屋が断るはずの名前
    const s4 = b.addSheet('Sheet', 3, 3)
    b.setInput(s2, 0, 0, '7')
    b.setInput(s3, 0, 0, '8')
    b.setInput(s4, 0, 0, '9')
    const view = b.view()
    expect(view.sheets.map((s) => s.name)).toEqual(['Data', 'data (2)', 'Sheet', 'Sheet (2)'])
    b.setInput(s1, 0, 0, "='data (2)'!A1+Sheet!A1+'Sheet (2)'!A1")
    const live = LiveSheetModel.build(b.a1(), 0)
    expect(live.formatted(0, 0, 0)).toBe('24')
    expect(live.nameMismatch).toEqual([])
    live.free()
  })

  test('IronCalc の既定のシート名（Sheet2 など）と重なる名前でも組み立てられる', () => {
    const b = new TestBook(3)
    for (const n of ['Sheet3', 'Sheet2', 'Sheet1', 'tmp0']) b.addSheet(n, 2, 2)
    b.setInput(b.sheets[0].id, 0, 0, '=Sheet1!B2+tmp0!B2')
    b.setInput(b.sheets[2].id, 1, 1, '4')
    b.setInput(b.sheets[3].id, 1, 1, '5')
    const live = LiveSheetModel.build(b.a1(), 0)
    expect(live.formatted(0, 0, 0)).toBe('9')
    live.free()
  })

  test('消した行・列のセル（同時の書き込みの残り）は入れない', () => {
    const b = new TestBook(4)
    const sid = b.addSheet('S', 3, 3)
    const key = b.idAt(sid, 1, 1)
    b.remove(sid, 'rows', 1, 1)
    b.setCell(sid, key, { v: 'orphan' }) // 消した後に、知らない人が書いた
    expect(b.a1().sheets[0].cells).toEqual([])
  })

  test('戻した式が検査を通らない（部屋の検査をすり抜けた）なら、文字として出す', () => {
    const b = new TestBook(4)
    const sid = b.addSheet('S', 3, 3)
    b.setCell(sid, b.idAt(sid, 0, 0), { f: '=RAND()', refs: [] })
    const a1 = b.a1()
    expect(a1.sheets[0].cells[0]).toMatchObject({ input: "'=RAND()", blocked: ['forbidden_function'] })
    const live = LiveSheetModel.build(a1, 0)
    expect(live.formatted(0, 0, 0)).toBe('=RAND()')
    live.free()
  })
})

describe('S15: 断る名前と同じ名前のシートは、指せる', () => {
  test('Info・Image・Call・RAND・INDIRECT・REGISTER.ID という名前のシートを、別のシートから指す式が、保存でき、計算され、文字に落とされない', () => {
    const b = new TestBook(21)
    const main = b.addSheet('Main', 3, 3)
    const names = ['Info', 'Image', 'Call', 'RAND', 'INDIRECT', 'REGISTER.ID']
    names.forEach((n, i) => {
      const sid = b.addSheet(n, 3, 3)
      b.setInput(sid, 0, 0, String(10 ** i))
      b.setInput(sid, 1, 1, '1')
    })
    b.setInput(main, 0, 0, "=Info!A1+'RAND'!A1+Image!A1+Call!A1+INDIRECT!A1+'REGISTER.ID'!A1")
    b.setInput(main, 1, 0, '=SUM(Info!A1:B2)+COUNT(rand!B:B)')
    const a1 = b.a1()
    const mainCells = a1.sheets[0].cells
    expect(mainCells.every((c) => c.blocked === undefined && c.input.startsWith('='))).toBe(true)
    const live = LiveSheetModel.build(a1, 0)
    expect(live.formatted(0, 0, 0)).toBe('111111')
    expect(live.formatted(0, 1, 0)).toBe('3')
    live.free()
  })

  test('シートの名前でなく、空白で離れた名前は語として断る', () => {
    const b = new TestBook(22)
    const main = b.addSheet('Main', 3, 3)
    b.addSheet('RAND', 3, 3)
    expect(() => b.setInput(main, 0, 0, '=RAND !A1')).toThrow('forbidden_function')
    expect(() => b.setInput(main, 0, 0, '=RAND()')).toThrow('forbidden_function')
  })
})

describe('S20: シートの外の行・列', () => {
  test('新しいシートの大きさの定数と、上限', () => {
    expect([DEFAULT_SHEET_ROWS, DEFAULT_SHEET_COLS, MAX_ROWS, MAX_COLS]).toEqual([100, 26, 10_000, 200])
  })

  test('式の指す先がシートの外: 上限の内なら needs_growth（広げる大きさ）、越えるなら ref_out_of_range', () => {
    const b = new TestBook(23)
    const s1 = b.addSheet('Sheet1', DEFAULT_SHEET_ROWS, DEFAULT_SHEET_COLS)
    const s2 = b.addSheet('Other', 5, 5)
    const err = (f: string) => {
      const r = storeFormula(b.view(), s1, f)
      return r.ok ? null : r.error
    }
    expect(err('=A100+Z1')).toBeNull()
    expect(err('=A500+AB1')).toEqual({ code: 'needs_growth', grow: [{ sheetId: s1, rows: 500, cols: 28 }] })
    expect(err('=SUM(Other!A1:G9)+GR10000')).toEqual({
      code: 'needs_growth',
      grow: [
        { sheetId: s2, rows: 9, cols: 7 },
        { sheetId: s1, rows: 10_000, cols: 200 },
      ],
    })
    expect(err('=SUM(A:AD)')).toEqual({ code: 'needs_growth', grow: [{ sheetId: s1, rows: 100, cols: 30 }] })
    expect(err('=A10001')?.code).toBe('ref_out_of_range')
    expect(err('=GS1')?.code).toBe('ref_out_of_range')
    expect(err('=SUM(A1:A10001)+B500')?.code).toBe('ref_out_of_range') // 1つでも越えれば、広げずに断る
    // 広げてから、もう一度直すと通る。
    b.insert(s1, 'rows', 100, 400)
    b.insert(s1, 'cols', 26, 2)
    expect(err('=A500+AB1')).toBeNull()
  })

  test('セルに書くとき（growthForCell）', () => {
    const b = new TestBook(24)
    const sv = () => b.view().sheets[0]
    b.addSheet('S', DEFAULT_SHEET_ROWS, DEFAULT_SHEET_COLS)
    expect(growthForCell(sv(), 5, 5)).toEqual({ ok: true, grow: false, rows: 100, cols: 26 })
    expect(growthForCell(sv(), 149, 29)).toEqual({ ok: true, grow: true, rows: 150, cols: 30 })
    expect(growthForCell(sv(), 9_999, 199)).toEqual({ ok: true, grow: true, rows: 10_000, cols: 200 })
    expect(growthForCell(sv(), 10_000, 0)).toMatchObject({ ok: false, code: 'ref_out_of_range' })
    expect(growthForCell(sv(), 0, 200)).toMatchObject({ ok: false, code: 'ref_out_of_range' })
    expect(growthForCell(sv(), -1, 0)).toMatchObject({ ok: false, code: 'ref_out_of_range' })
  })
})

describe('IronCalc を止める形への守り（TS-1 で見つけた）', () => {
  test('列全体の範囲は、IronCalc にはシートの大きさの範囲で渡す。画面に見せる式は書いた形のまま', () => {
    const b = new TestBook(5)
    const sid = b.addSheet('S', 4, 100)
    b.setInput(sid, 0, 0, '=AB:CD') // 1行目に 56 列の列全体（IronCalc 0.9.1 はメモリーが尽きて止まった）
    b.setInput(sid, 3, 99, '=SUM($B:B)+COUNT(2:3)+ROWS(A:A)') // CV4（自分を含まない所）
    const cells = [...b.cells.values()]
    const shownText = cells.map(({ cell }) => ('f' in cell ? renderFormula(b.view(), sid, cell) : ''))
    expect(shownText).toEqual(['=AB:CD', '=SUM($B:B)+COUNT(2:3)+ROWS(A:A)'])
    const inputs = b.a1().sheets[0].cells.map((c) => c.input)
    expect(inputs).toEqual(['=AB$1:CD$4', '=SUM($B$1:B$4)+COUNT($A2:$CV3)+ROWS(A$1:A$4)'])
    const live = LiveSheetModel.build(b.a1(), 0) // 止まらない
    expect(live.formatted(0, 3, 99)).toBe('4') // 空の範囲の合計 0 + 数 0 + 行の数 4
    live.free()
  })

  test('=R:AND() は列全体の参照として読み、シートの列の数を越えるので断る（IronCalc は () を捨てて列全体と読む）', () => {
    const b = new TestBook(5)
    const sid = b.addSheet('S', 4, 100)
    expect(() => b.setInput(sid, 0, 0, '=R:AND()')).toThrow('ref_out_of_range')
    b.setInput(sid, 0, 0, '=A:B()') // 列は在る。組み立てでは範囲に直る
    expect(b.a1().sheets[0].cells[0].input).toBe('=A$1:B$4()')
    const live = LiveSheetModel.build(b.a1(), 0)
    live.free()
  })

  test('守りの2つめ: IronCalc 自身の読み取りで列全体・行全体が残る式は、IronCalc に渡さない', () => {
    expect(hasUnboundedRange('=AB:CD')).toBe(true)
    expect(hasUnboundedRange('=SUM(1:3)')).toBe(true)
    expect(hasUnboundedRange('=A1:A10000')).toBe(false)
    expect(hasUnboundedRange("'=AB:CD")).toBe(false)
    const book: A1Book = {
      timezone: 'UTC',
      sheets: [{ name: 'S', rows: 2, cols: 2, cells: [{ row: 0, col: 0, input: '=AB:CD' }] }],
    }
    const live = LiveSheetModel.build(book, 0)
    expect(live.unbounded).toEqual([{ sheet: 0, row: 0, col: 0 }])
    expect(live.formatted(0, 0, 0)).toBe('=AB:CD')
    live.free()
  })
})
