// 計算の Worker の中身（TS-2b）を、bun の上で、本物の IronCalc で確かめる（workerd の上は test/workerd/）。
// 呼び出しは workerd と同じ `runOnce`（新しい中身と新しい Instance）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type A1Book, MAX_CELLS } from '@app/sheet'
import { LiveSheetModel } from '@app/sheet/engine'
import { initEngineFromNode } from '@app/sheet/engine-node'
import { createCore } from '../gen/core.js'
import { runOnce } from './run'
import {
  CALC_MAX_RANGE_CELLS,
  CALC_MAX_REQUEST_BYTES,
  CALC_MAX_RESPONSE_BYTES,
  type CheckResponse,
  type EvaluateResponse,
  type WireBook,
  type WireCell,
} from './wire'

const GEN = join(import.meta.dir, '..', 'gen')
let mod: WebAssembly.Module
beforeAll(() => {
  mod = new WebAssembly.Module(readFileSync(join(GEN, 'ironcalc.wasm')))
  initEngineFromNode()
})

const NOW = Date.UTC(2026, 10, 28, 1, 2, 3)
const evaluate = (req: unknown) =>
  JSON.parse(
    runOnce(createCore, mod, 'evaluate', typeof req === 'string' ? req : JSON.stringify(req)),
  ) as EvaluateResponse
const check = (req: unknown) => JSON.parse(runOnce(createCore, mod, 'check', JSON.stringify(req))) as CheckResponse
const book = (cells: WireCell[], rows = 100, cols = 26): WireBook => ({
  timezone: 'Asia/Tokyo',
  sheets: [{ name: 'S', rows, cols, cells }],
})
const req = (b: WireBook, ranges: unknown[] = [], nowMs = NOW) => ({ v: 1, book: b, nowMs, ranges })
const all = (b: WireBook, sheet = 0) => ({
  sheet,
  row: 0,
  col: 0,
  rows: b.sheets[sheet].rows,
  cols: b.sheets[sheet].cols,
})

/** 外積で 1万×1万の配列を作り、IronCalc のメモリーを尽かせる式（TS-1 のレビューの式）。 */
const CRASH1 = '=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))'
const CRASH2 = '=SUM(A1:A10000*TRANSPOSE(A1:A10000)*A1:A10000*TRANSPOSE(A1:A10000))'

describe('範囲の値', () => {
  test('値・式・数の形・時刻の関数。種類の番号。計算の分', () => {
    const b = book(
      [
        [0, 0, '1200'],
        [1, 0, '=A1*2', '"¥"#,##0'],
        [2, 0, "'=RAND()"],
        [3, 0, 'TRUE'],
        [4, 0, '=1/0'],
        [5, 0, '=NOW()', 'yyyy/mm/dd h:mm'],
        [6, 0, '46352.4375', 'h:mm'],
      ],
      8,
      2,
    )
    const r = evaluate(req(b, [{ sheet: 0, row: 0, col: 0, rows: 8, cols: 2 }]))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const col0 = r.ranges[0].values.filter((_, i) => i % 2 === 0)
    expect(col0).toEqual(['1200', '¥2,400', '=RAND()', 'TRUE', '#DIV/0!', '2026/11/28 10:02', '10:30', ''])
    expect(r.ranges[0].kinds.filter((_, i) => i % 2 === 0)).toEqual([1, 1, 2, 4, 16, 1, 1, 0])
    expect(r.evaluatedAt).toBe(Date.UTC(2026, 10, 28, 1, 2, 0))
  })

  test('同じ写しと同じ時刻なら、画面の計算（LiveSheetModel）と同じ値（見本のブック）', () => {
    const cells: WireCell[] = []
    for (let r = 0; r < 60; r++) {
      cells.push([r, 0, String(r * 7 - 30)])
      cells.push([r, 1, `=A${r + 1}*1.5`, '#,##0.00'])
      cells.push([r, 2, `=IF(A${r + 1}>0,"+","-")&TEXT(B${r + 1},"0.0")`])
    }
    cells.push([60, 0, '=SUM(A1:A60)'], [60, 1, '=AVERAGE(B1:B60)'], [60, 2, '=COUNTIF(C1:C60,"+*")'])
    cells.push([61, 0, '=TODAY()', 'yyyy/mm/dd'], [61, 1, '=Other!A1*2'], [61, 2, '=VLOOKUP(5,A1:B60,2,FALSE)'])
    const wb: WireBook = {
      timezone: 'Asia/Tokyo',
      sheets: [
        { name: 'Main', rows: 70, cols: 3, cells },
        { name: 'Other', rows: 5, cols: 2, cells: [[0, 0, '21']] },
      ],
    }
    const a1: A1Book = {
      timezone: wb.timezone,
      sheets: wb.sheets.map((s) => ({
        name: s.name,
        rows: s.rows,
        cols: s.cols,
        cells: s.cells.map(([row, col, input, f]) => ({
          row,
          col,
          input,
          ...(f
            ? { numFmt: f.startsWith('#') ? { kind: 'number' as const, decimals: 2 } : { kind: 'date' as const } }
            : {}),
        })),
      })),
    }
    const screen = LiveSheetModel.build(a1, NOW)
    const expected = screen.values()
    screen.free()
    const r = evaluate(req(wb, [all(wb, 0), all(wb, 1)]))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const flat = (g: string[][]) => g.flat()
    expect(r.ranges[0].values).toEqual(flat(expected[0]))
    expect(r.ranges[1].values).toEqual(flat(expected[1]))
    expect(r.ranges[0].values[61 * 3 + 1]).toBe('42')
  })

  test('範囲を渡さなければ、計算できたかだけを返す', () => {
    const r = evaluate(req(book([[0, 0, '=1+1']])))
    expect(r).toMatchObject({ ok: true, ranges: [] })
  })
})

describe('要求ごとに新しい Instance', () => {
  test(
    '止まる式（外積）で止まった後、次の依頼が通る。止まった実体は次に残らない',
    () => {
      const cells: WireCell[] = Array.from({ length: 10_000 }, (_, r) => [r, 0, String(r + 1)] as WireCell)
      cells.push([0, 1, CRASH1])
      const crashed = evaluate(req(book(cells, 10_000, 2)))
      expect(crashed).toEqual({ ok: false, reason: 'engine_crash' })
      const next = evaluate(
        req(
          book(
            [
              [0, 0, '5'],
              [0, 1, '=A1+1'],
            ],
            1,
            2,
          ),
          [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 2 }],
        ),
      )
      expect(next).toMatchObject({ ok: true, ranges: [{ values: ['5', '6'] }] })
    },
    { timeout: 60_000 },
  )

  test('中身を2つ作ると、wasm の実体も2つ（片方のメモリーが、もう片方に見えない）', () => {
    const a = createCore()
    a.init(mod)
    const b = createCore()
    b.init(mod)
    expect(a.wasmBytes()).toBeGreaterThan(0)
    // 大きな計算で a のメモリーだけが増える。
    const big = JSON.stringify(req(book([[0, 0, '=SUM(SEQUENCE(1000000))']])))
    const before = b.wasmBytes()
    expect(JSON.parse(a.evaluate(big)).ok).toBe(true)
    expect(a.wasmBytes()).toBeGreaterThan(before * 4)
    expect(b.wasmBytes()).toBe(before)
  })

  test(
    '重い式（=SUM(SEQUENCE(1000000))）の後に、5万セルを続けて 20 回読んでも落ちず、記憶が積み上がらない',
    () => {
      const heavy = evaluate(
        req(book([[0, 0, '=SUM(SEQUENCE(1000000))']]), [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 1 }]),
      )
      expect(heavy).toMatchObject({ ok: true, ranges: [{ values: ['5E+11'], kinds: [1] }] })
      const big = JSON.stringify(req(fiftyK(), [{ sheet: 0, row: 0, col: 0, rows: 500, cols: 100 }]))
      const rss: number[] = []
      const wasm: number[] = []
      for (let i = 0; i < 20; i++) {
        const core = createCore()
        core.init(mod)
        const r = JSON.parse(core.evaluate(big)) as EvaluateResponse
        expect(r.ok).toBe(true)
        wasm.push(core.wasmBytes())
        Bun.gc(true)
        rss.push(process.memoryUsage().rss)
      }
      // 1回ごとの wasm のメモリーは同じ大きさ（新しい実体なので、前の分を引き継がない）。
      expect(new Set(wasm).size).toBe(1)
      // 後半の RSS が、前半の最大から大きく増えない（積み上がらない）。
      const firstHalf = Math.max(...rss.slice(0, 10))
      const lastHalf = Math.max(...rss.slice(10))
      expect(lastHalf - firstHalf).toBeLessThan(200 * 2 ** 20)
    },
    { timeout: 120_000 },
  )

  test(
    'シートいっぱいの範囲（1万行×200 列）を配列として返す式: 落ちないか、落ちても次の依頼が通る',
    () => {
      const r = evaluate(
        req(book([[0, 0, '=SEQUENCE(10000,200)']], 10_000, 200), [
          { sheet: 0, row: 9_999, col: 199, rows: 1, cols: 1 },
        ]),
      )
      // IronCalc 0.9.1 は、配列を広げて返す式を #ERROR! にする（落ちない）。版が上がって広がるようになったら、最後のマスが
      // 2,000,000 になる。どちらでも、落ちたなら止まった理由だけが返り、次の依頼が通ること。
      if (r.ok) expect(['#ERROR!', '2000000']).toContain(r.ranges[0].values[0] || '#ERROR!')
      else expect(r.reason).toBe('engine_crash')
      expect(evaluate(req(book([[0, 0, '=2*3']]), [{ sheet: 0, row: 0, col: 0, rows: 1, cols: 1 }]))).toMatchObject({
        ok: true,
        ranges: [{ values: ['6'] }],
      })
    },
    { timeout: 60_000 },
  )
})

/** 5万セル（500 行 × 100 列。半分が値、半分が式）。 */
export function fiftyK(): WireBook {
  const cells: WireCell[] = []
  for (let r = 0; r < 500; r++) {
    for (let c = 0; c < 100; c++) {
      if (c % 2 === 0) cells.push([r, c, String((r * 31 + c * 7) % 1000)])
      else cells.push([r, c, `=${colName(c - 1)}${r + 1}*2+${r > 0 ? `${colName(c)}${r}` : '0'}`])
    }
  }
  return { timezone: 'Asia/Tokyo', sheets: [{ name: 'S', rows: 500, cols: 100, cells }] }
}
function colName(c: number): string {
  let s = ''
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

describe('形と大きさ（読む前に断る。理由の言葉だけを返す）', () => {
  test('JSON で膨らむ字（制御の字は 6 字になる）でも、答えは上限を越えない', () => {
    const n = 300
    const cells: WireCell[] = [
      [0, 0, '=REPT(CHAR(1),8000)'],
      ...Array.from({ length: n }, (_, i) => [i + 1, 0, '=$A$1'] as WireCell),
    ]
    const text = runOnce(
      createCore,
      mod,
      'evaluate',
      JSON.stringify(req(book(cells, n + 1, 1), [{ sheet: 0, row: 0, col: 0, rows: n + 1, cols: 1 }])),
    )
    expect(text.length).toBeLessThanOrEqual(CALC_MAX_RESPONSE_BYTES)
    const r = JSON.parse(text) as EvaluateResponse
    // 8000 字 × 301 マス × 6 = 14 MB なので、断る。
    expect(r).toEqual({ ok: false, reason: 'too_large' })
    const few = JSON.parse(
      runOnce(
        createCore,
        mod,
        'evaluate',
        JSON.stringify(req(book(cells.slice(0, 51), 51, 1), [{ sheet: 0, row: 0, col: 0, rows: 51, cols: 1 }])),
      ),
    ) as EvaluateResponse
    expect(few.ok).toBe(true)
    expect(JSON.stringify(few).length).toBeLessThanOrEqual(CALC_MAX_RESPONSE_BYTES)
  })

  test('小さな要求から大きな答え（長い文字を指す式を並べる）: 作る間に数えて too_large。上限の内は通る', () => {
    const cells = (n: number): WireCell[] => [
      [0, 0, '=REPT("x",30000)'],
      ...Array.from({ length: n }, (_, i) => [i + 1, 0, '=$A$1'] as WireCell),
    ]
    const range = (n: number) => [{ sheet: 0, row: 0, col: 0, rows: n + 1, cols: 1 }]
    const small = JSON.stringify(req(book(cells(1_000), 1_001, 1), range(1_000)))
    expect(small.length).toBeLessThan(64 * 1024)
    expect(evaluate(small)).toEqual({ ok: false, reason: 'too_large' })
    const ok = evaluate(req(book(cells(30), 31, 1), range(30)))
    expect(ok.ok).toBe(true)
    expect(JSON.stringify(ok).length).toBeLessThan(CALC_MAX_RESPONSE_BYTES)
  })

  test('部屋の上限を越える要求は、読まずに too_large', () => {
    const huge = `{"v":1,"pad":"${'x'.repeat(CALC_MAX_REQUEST_BYTES)}"}`
    expect(evaluate(huge)).toEqual({ ok: false, reason: 'too_large' })
    // 多バイトの字で、字数は上限の内でもバイトで越える。
    const wide = `{"v":1,"pad":"${'あ'.repeat(Math.ceil(CALC_MAX_REQUEST_BYTES / 3) + 1)}"}`
    expect(evaluate(wide)).toEqual({ ok: false, reason: 'too_large' })
  })

  test('形の違い・上限の違いは bad_request、版の違いは version。答えに中身が入らない', () => {
    const ok = req(book([[0, 0, '1']]))
    const bad: unknown[] = [
      'not json',
      null,
      [],
      { ...ok, v: 2 },
      { ...ok, nowMs: -1 },
      { ...ok, nowMs: 1.5 },
      { ...ok, book: { ...ok.book, timezone: 'Mars/Base' } },
      { ...ok, book: { ...ok.book, sheets: [] } },
      req(book([[100, 0, '1']])), // シートの外
      req(book([[0, 26, '1']])),
      req(
        book([
          [0, 0, '1'],
          [0, 0, '2'],
        ]),
      ), // 同じセルが2つ
      req(book([[0, 0, '']])),
      req(book([[0, 0, '1', 'h:mm:ss.000']])), // 知らない数の形
      req(book([[0, 0, 1 as unknown as string]])),
      req(book([[0, 0, '1']], 10_001, 1)), // 行の上限
      req(book([[0, 0, '1']], 1, 201)), // 列の上限
      req(book([[0, 0, 'x'.repeat(8_002)]])),
      {
        ...ok,
        book: {
          timezone: 'UTC',
          sheets: [
            { name: 'A', rows: 1, cols: 1, cells: [] },
            { name: 'a', rows: 1, cols: 1, cells: [] },
          ],
        },
      },
      req(book([]), [{ sheet: 1, row: 0, col: 0, rows: 1, cols: 1 }]),
      req(book([]), [{ sheet: 0, row: 0, col: 0, rows: 101, cols: 1 }]),
      req(book([], 10_000, 200), [{ sheet: 0, row: 0, col: 0, rows: 10_000, cols: 200 }]), // 範囲のマスの上限
    ]
    for (const b of bad) {
      const r = evaluate(typeof b === 'string' ? b : JSON.stringify(b))
      expect(Object.keys(r).sort()).toEqual(['ok', 'reason'])
      expect(r).toEqual({ ok: false, reason: (b as { v?: number })?.v === 2 ? 'version' : 'bad_request' })
    }
    expect(CALC_MAX_RANGE_CELLS).toBeLessThan(10_000 * 200)
  })

  test('セルの数の上限（MAX_CELLS。ブック全体）', () => {
    const cells = (n: number) =>
      Array.from({ length: n }, (_, i) => [i % 10_000, Math.floor(i / 10_000), '1'] as WireCell)
    expect(evaluate(req(book(cells(MAX_CELLS), 10_000, 200))).ok).toBe(true)
    expect(evaluate(req(book(cells(MAX_CELLS + 1), 10_000, 200)))).toEqual({ ok: false, reason: 'bad_request' })
  })
})

describe('式の検査（S9 の2つめと3つめ）', () => {
  const sheets = [
    { name: 'S', rows: 100, cols: 26 },
    { name: 'Info', rows: 10, cols: 10 },
  ]
  const at = (input: string, sheet = 0) => ({ sheet, row: 4, col: 2, input })

  test('通る式、1つめで断る式、IronCalc の Illegal、黙って直された式', () => {
    const r = check({
      v: 1,
      sheets,
      formulas: [
        at('=SUM(A1:B2)'),
        at('=Info!A1*2'),
        at('=RAND()'),
        at('=$'),
        at('=A1 B1'),
        at('=SUM(1,'),
        at('=SUM(A:A)'),
      ],
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.results[0]).toEqual({ ok: true })
    expect(r.results[1]).toEqual({ ok: true })
    expect(r.results[2]).toEqual({ ok: false, problems: [{ code: 'first_check' }] })
    expect(r.results[3]).toMatchObject({ ok: false, problems: [{ code: 'illegal_token' }] })
    expect(r.results[4]).toEqual({ ok: false, problems: [{ code: 'changed', detail: '=A1' }] })
    expect(r.results[5]).toMatchObject({ ok: false, problems: [{ code: 'first_check' }] })
    expect(r.results[6]).toEqual({ ok: true }) // 列全体は計算しないので、検査では止まらない
  })

  test('IronCalc が、かっこだけを足して書き直す式は、通す（意味が同じ）', () => {
    const r = check({
      v: 1,
      sheets,
      formulas: [
        at('=2^3^2'),
        at('=A1:A3*B1:B3*A1:A3*B1:B3'),
        at('=A1*B1*C1*D1'),
        at('=1+(2*3)'),
        at('=(-A1)^2'),
        at('=-(A1^2)'),
      ],
    })
    expect(r).toEqual({ ok: true, results: Array.from({ length: 6 }, () => ({ ok: true })) })
  })

  test('重い式・止まる式も、検査では計算しないので止まらない', () => {
    const r = check({
      v: 1,
      sheets: [{ name: 'S', rows: 10_000, cols: 3 }],
      formulas: [at(CRASH1), at(CRASH2), at('=SUM(SEQUENCE(1000000))')],
    })
    expect(r).toEqual({ ok: true, results: [{ ok: true }, { ok: true }, { ok: true }] })
  })

  test('シートの名前が、仮の名前（tmp1）や断る関数の名前（Info）でも、検査できる', () => {
    const r = check({
      v: 1,
      sheets: [
        { name: 'tmp1', rows: 5, cols: 5 },
        { name: 'tmp0', rows: 5, cols: 5 },
        { name: 'Info', rows: 5, cols: 5 },
      ],
      formulas: [{ sheet: 0, row: 0, col: 0, input: '=tmp0!A1+Info!B2' }],
    })
    expect(r).toEqual({ ok: true, results: [{ ok: true }] })
  })

  test('形の違いは bad_request', () => {
    for (const b of [
      { v: 1, sheets: [], formulas: [] },
      { v: 1, sheets, formulas: [{ sheet: 2, row: 0, col: 0, input: '=1' }] },
      { v: 1, sheets, formulas: [{ sheet: 0, row: 100, col: 0, input: '=1' }] },
      { v: 1, sheets, formulas: Array.from({ length: 1_001 }, () => at('=1')) },
      { v: 1, sheets, formulas: [at(`=${'1+'.repeat(4_001)}1`)] },
    ])
      expect(check(b)).toEqual({ ok: false, reason: 'bad_request' })
  })
})
