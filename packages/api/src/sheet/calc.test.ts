// 本体から計算の Worker を呼ぶ所（TS-2b）。束ねの代わりに、本物の中身（packages/calc の `runOnce`。新しい中身と新しい
// Instance）を同じプロセスで呼ぶ。止まる式は、時間とメモリーを使わないように、その式を含む要求だけ「止まった」と答える
// 偽物で試す（本物の止まり方は packages/calc/test/workerd/）。
import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type A1Book, CALC_WORKER_CPU_MS } from '@app/sheet'
import { CALC_MAX_RESPONSE_BYTES, type CalcService, type EvaluateRequest } from '@app/calc/wire'
import { buildCore } from '../../../calc/scripts/build-core'
import { runOnce } from '../../../calc/src/run'
import { TestBook } from '../../../sheet/test/helpers'
import { CALC_CALL_TIMEOUT_MS, CALC_MAX_TRIES, callCalc, checkFormulas, evaluateSheet, toWireBook } from './calc'

let mod: WebAssembly.Module
let createCore: () => import('../../../calc/src/core').CalcCore
beforeAll(async () => {
  const built = await buildCore()
  mod = new WebAssembly.Module(readFileSync(built.wasm))
  createCore = (await import(built.js)).createCore
}, 60_000)

const NOW = Date.UTC(2026, 10, 28, 1, 2, 3)
const CRASH1 = '=SUM((A1:A10000*TRANSPOSE(A1:A10000))*(A1:A10000*TRANSPOSE(A1:A10000)))'
const CRASH2 = '=SUM(A1:A10000*TRANSPOSE(A1:A10000)*A1:A10000*TRANSPOSE(A1:A10000))'

/** 本物の中身で答える束ね。`crashIf` が真の要求は、計算せずに「止まった」と答える（本物の止まり方の代わり）。 */
function service(opts: { crashIf?: (req: EvaluateRequest) => boolean; calls?: string[] } = {}): CalcService {
  return {
    async evaluate(s) {
      opts.calls?.push(s)
      const req = JSON.parse(s) as EvaluateRequest
      if (opts.crashIf?.(req)) return JSON.stringify({ ok: false, reason: 'engine_crash' })
      // 偽物が「通る」と答えた回に、本物の止まる式を本物の IronCalc で動かさない（時間とメモリーを使うため）。
      return runOnce(
        createCore,
        mod,
        'evaluate',
        s.replaceAll(JSON.stringify(CRASH1), '"=1"').replaceAll(JSON.stringify(CRASH2), '"=2"'),
      )
    },
    async check(s) {
      return runOnce(createCore, mod, 'check', s)
    },
  }
}
const hasFormula = (req: EvaluateRequest, f: string) => req.book.sheets.some((s) => s.cells.some((c) => c[2] === f))

/** TS-1 のテストと同じ形のブック: 値 50、ふつうの式 4つ、止まる式 2つ。 */
function crashBook(): { book: A1Book; tb: TestBook; sid: string } {
  const tb = new TestBook(31)
  const sid = tb.addSheet('S', 10_000, 3)
  for (let r = 0; r < 50; r++) tb.setCell(sid, tb.idAt(sid, r, 0), { v: r + 1 })
  tb.setInput(sid, 0, 1, '=SUM(A1:A50)')
  tb.setInput(sid, 1, 1, CRASH1)
  tb.setInput(sid, 2, 1, '=A2*10')
  tb.setInput(sid, 3, 1, '=COUNT(A:A)')
  tb.setInput(sid, 4, 1, CRASH2)
  tb.setInput(sid, 5, 1, '=MAX(A1:A10000)')
  return { book: tb.a1(), tb, sid }
}
const colB = { sheet: 0, row: 0, col: 1, rows: 6, cols: 1 }

describe('置かないとき', () => {
  test('束ね CALC が無ければ、計算も検査も unavailable（not_configured）。失敗にしない', async () => {
    const { book } = crashBook()
    expect(await evaluateSheet({}, book, { ranges: [colB], nowMs: NOW })).toEqual({
      status: 'unavailable',
      reason: 'not_configured',
    })
    expect(await checkFormulas({}, [{ name: 'S', rows: 1, cols: 1 }], [])).toEqual({
      status: 'unavailable',
      reason: 'not_configured',
    })
  })
})

describe('範囲の値', () => {
  test('止まる式が無ければ1回で、値を返す', async () => {
    const tb = new TestBook(2)
    const sid = tb.addSheet('S', 3, 2)
    tb.setInput(sid, 0, 0, '1200')
    tb.setInput(sid, 1, 0, '=A1*2')
    const calls: string[] = []
    const r = await evaluateSheet({ CALC: service({ calls }) }, tb.a1(), {
      ranges: [{ sheet: 0, row: 0, col: 0, rows: 2, cols: 1 }],
      nowMs: NOW,
    })
    expect(r).toMatchObject({
      status: 'ok',
      tries: 1,
      excluded: [],
      newMarks: [],
      ranges: [{ values: ['1200', '2400'] }],
    })
    expect(calls).toHaveLength(1)
  })

  test('渡すのは今の値だけ（セルの ID・印・理由を渡さない）', () => {
    const { book } = crashBook()
    const wire = JSON.stringify(toWireBook(book))
    for (const c of book.sheets[0].cells) {
      expect(wire).not.toContain(c.id!)
      if (c.mark) expect(wire).not.toContain(c.mark)
    }
    expect(wire).not.toContain('"id"')
    expect(wire).not.toContain('blocked')
  })

  test('外積の2つの式を含むブック: 止まる2つだけに印の候補が付き、ほかのセルの値が返る', async () => {
    const { book } = crashBook()
    const crashIf = (req: EvaluateRequest) => hasFormula(req, CRASH1) || hasFormula(req, CRASH2)
    const r = await evaluateSheet({ CALC: service({ crashIf }) }, book, { ranges: [colB], nowMs: NOW })
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    const cells = book.sheets[0].cells
    const idOf = (row: number) => cells.find((c) => c.row === row && c.col === 1)!
    expect(r.newMarks.sort((a, b) => a.cell.localeCompare(b.cell))).toEqual(
      [idOf(1), idOf(4)].map((c) => ({ cell: c.id!, mark: c.mark! })).sort((a, b) => a.cell.localeCompare(b.cell)),
    )
    expect(r.excluded.sort()).toEqual([idOf(1).id!, idOf(4).id!].sort())
    expect(r.ranges[0].values).toEqual(['1275', CRASH1, '20', '50', CRASH2, '50'])
    expect(r.ranges[0].kinds).toEqual([1, 2, 1, 1, 2, 1])
    expect(r.tries).toBeLessThanOrEqual(CALC_MAX_TRIES)
  })

  test('部屋の印が当たれば、1回で終わる（新しい印は付けない）', async () => {
    const { book } = crashBook()
    const cells = book.sheets[0].cells
    const marks = new Map(
      cells.filter((c) => c.input === CRASH1 || c.input === CRASH2).map((c) => [c.id!, c.mark!] as const),
    )
    const crashIf = (req: EvaluateRequest) => hasFormula(req, CRASH1) || hasFormula(req, CRASH2)
    const r = await evaluateSheet({ CALC: service({ crashIf }) }, book, { ranges: [colB], nowMs: NOW, marks })
    expect(r).toMatchObject({ status: 'ok', tries: 1, newMarks: [] })
  })

  test('一時の落ち（1回だけ失敗）では、良い式に印を付けない', async () => {
    const { book } = crashBook()
    let n = 0
    const flaky: CalcService = {
      ...service(),
      async evaluate(s) {
        n++
        if (n === 1) throw new Error('network blip with secret text')
        return runOnce(createCore, mod, 'evaluate', s.replace(CRASH1, '=1').replace(CRASH2, '=2'))
      },
    }
    // 止まる式を含まないブック（止まる式の所を、ふつうの式に替える）。
    const r = await evaluateSheet({ CALC: flaky }, book, { ranges: [colB], nowMs: NOW })
    expect(r).toMatchObject({ status: 'ok', newMarks: [] })
  })

  test('通る回と止まる回がある重い式（CPU の上限の際）が隣にあっても、良い式に印を付けない（レビュー 1往復めの1）', async () => {
    // 10 の式のうち、X（行 3）だけが「重い」: 入っていると、呼ぶたびに半分の割合で止まる。ほかは良い式。
    const tb = new TestBook(77)
    const sid = tb.addSheet('S', 20, 1)
    for (let r = 0; r < 10; r++) tb.setInput(sid, r, 0, r === 3 ? '=SUM(SEQUENCE(1000))' : `=${r}+1`)
    const book = tb.a1()
    let seed = 12345
    const coin = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return seed / 2 ** 32 < 0.5
    }
    for (let round = 0; round < 30; round++) {
      const crashIf = (req: EvaluateRequest) => hasFormula(req, '=SUM(SEQUENCE(1000))') && coin()
      const r = await evaluateSheet({ CALC: service({ crashIf }) }, book, { ranges: [], nowMs: NOW })
      if (r.status !== 'ok') continue
      const heavy = book.sheets[0].cells[3].id
      for (const m of r.newMarks) expect(m.cell).toBe(heavy!)
    }
  })

  test('止まる式も、そのセルだけで続けて2回止まらなければ、印の候補にしない（外したまま返す）', async () => {
    const { book } = crashBook()
    let crashCalls = 0
    // CRASH1 は本物に止まる。CRASH2 は、確かめの2回めだけ通る（ぶれる）。
    const crashIf = (req: EvaluateRequest) => {
      if (hasFormula(req, CRASH1)) return true
      if (!hasFormula(req, CRASH2)) return false
      const solo = req.book.sheets[0].cells.filter((c) => c[2].startsWith('=')).length === 1
      if (!solo) return true
      crashCalls++
      return crashCalls !== 2
    }
    const r = await evaluateSheet({ CALC: service({ crashIf }) }, book, { ranges: [colB], nowMs: NOW })
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    const id1 = book.sheets[0].cells.find((c) => c.input === CRASH1)!.id
    expect(r.newMarks.map((m) => m.cell)).toEqual([id1!])
    expect(r.excluded).toHaveLength(2)
  })

  test('止まる式でないのに毎回落ちる（計算の Worker が使えない）: あきらめる。印は付けない', async () => {
    const { book } = crashBook()
    const down: CalcService = {
      evaluate: async () => {
        throw new Error('Service binding is not connected: secret')
      },
      check: async () => '',
    }
    const r = await evaluateSheet({ CALC: down }, book, { ranges: [colB], nowMs: NOW })
    expect(r).toEqual({ status: 'gave_up', tries: 2 })
  })

  test('試しの回数の上限（24）を越えたら、あきらめる（式と値だけを返す）', async () => {
    // 200 の式のうち、ばらばらの 10 が止まる。1つ見つけるのに約 9 回なので、24 回では見つけきれない。
    const tb = new TestBook(5)
    const sid = tb.addSheet('S', 300, 1)
    const bad = new Set<string>()
    for (let r = 0; r < 200; r++) {
      const f = r % 20 === 7 ? `=${r}+0*1` : `=${r}`
      if (r % 20 === 7) bad.add(f)
      tb.setInput(sid, r, 0, f)
    }
    const calls: string[] = []
    const crashIf = (req: EvaluateRequest) => req.book.sheets[0].cells.some((c) => bad.has(c[2]))
    const r = await evaluateSheet({ CALC: service({ crashIf, calls }) }, tb.a1(), { ranges: [], nowMs: NOW })
    expect(r).toEqual({ status: 'gave_up', tries: CALC_MAX_TRIES })
    expect(calls).toHaveLength(CALC_MAX_TRIES)
  })

  test('時間の上限（合わせて 20 秒）を越えたら、あきらめる。1回の呼び出しは時間で切る', async () => {
    const { book } = crashBook()
    let t = 0
    const hang: CalcService = { evaluate: () => new Promise<string>(() => {}), check: async () => '' }
    const started = Date.now()
    const r = await evaluateSheet({ CALC: hang }, book, {
      ranges: [colB],
      nowMs: NOW,
      callTimeoutMs: 20,
      budgetMs: 1_000,
      clock: () => (t += 400),
    })
    expect(r.status).toBe('gave_up')
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(CALC_CALL_TIMEOUT_MS).toBeGreaterThan(CALC_WORKER_CPU_MS)
  })

  test('部屋の上限を越える写しは、送らずに unavailable（too_large）', async () => {
    const tb = new TestBook(9)
    const sid = tb.addSheet('S', 1_000, 1)
    const calls: string[] = []
    for (let r = 0; r < 700; r++) tb.setInput(sid, r, 0, `x${'あ'.repeat(7_990)}`)
    const r = await evaluateSheet({ CALC: service({ calls }) }, tb.a1(), { ranges: [], nowMs: NOW })
    expect(r).toEqual({ status: 'unavailable', reason: 'too_large' })
    expect(calls).toHaveLength(0)
  })

  test('大きすぎる答え（計算の Worker が断った・上限を越えた）は、止まるとは数えず unavailable（too_large）', async () => {
    const { book } = crashBook()
    for (const answer of [
      JSON.stringify({ ok: false, reason: 'too_large' }),
      'x'.repeat(CALC_MAX_RESPONSE_BYTES + 1),
    ]) {
      const calls: string[] = []
      const calc: CalcService = {
        evaluate: async (s) => {
          calls.push(s)
          return answer
        },
        check: async () => answer,
      }
      expect(await evaluateSheet({ CALC: calc }, book, { ranges: [colB], nowMs: NOW })).toEqual({
        status: 'unavailable',
        reason: 'too_large',
      })
      expect(calls).toHaveLength(1)
    }
  })

  test('版の違い・形の違いと断られたら、止まるとは数えず unavailable（mismatch）', async () => {
    const { book } = crashBook()
    for (const reason of ['version', 'bad_request']) {
      const calc: CalcService = { evaluate: async () => JSON.stringify({ ok: false, reason }), check: async () => '' }
      expect(await evaluateSheet({ CALC: calc }, book, { ranges: [colB], nowMs: NOW })).toEqual({
        status: 'unavailable',
        reason: 'mismatch',
      })
    }
  })

  test('変な答え（形が違う・大きさが違う・知らない理由）は「止まる」と数える（通さない）', async () => {
    const answers: unknown[] = [
      'not json',
      42,
      JSON.stringify([]),
      JSON.stringify({ ok: true }),
      JSON.stringify({
        ok: true,
        evaluatedAt: 1,
        ranges: [{ values: ['1'], kinds: [1] }],
        unbounded: [],
        nameMismatch: [],
      }),
      JSON.stringify({ ok: false, reason: 'something else', message: 'x' }),
    ]
    for (const a of answers) {
      const calc = { evaluate: async () => a, check: async () => '' } as unknown as CalcService
      const r = await callCalc({ CALC: calc }, 'evaluate', {}, 1_000)
      if (r.ok) {
        // 形は合っても、範囲が違う答えは evaluateSheet が通さない。
        const e = await evaluateSheet({ CALC: calc }, crashBook().book, { ranges: [colB], nowMs: NOW })
        expect(e.status).toBe('gave_up')
      } else expect(r).toEqual({ ok: false, failure: 'stopped' })
    }
  })

  test('落ちたときの答えに、誤りの文が入らない', async () => {
    const calc: CalcService = {
      evaluate: async () => {
        throw new Error('SECRET-INTERNAL-DETAIL')
      },
      check: async () => {
        throw new Error('SECRET-INTERNAL-DETAIL')
      },
    }
    const e = await evaluateSheet({ CALC: calc }, crashBook().book, { ranges: [colB], nowMs: NOW })
    const c = await checkFormulas({ CALC: calc }, [{ name: 'S', rows: 1, cols: 1 }], [])
    expect(JSON.stringify([e, c])).not.toContain('SECRET')
  })
})

describe('式の検査', () => {
  test('本物の中身で: 通る式、1つめ、Illegal、黙って直された式', async () => {
    const r = await checkFormulas(
      { CALC: service() },
      [{ name: 'S', rows: 10, cols: 5 }],
      ['=SUM(A1:B2)', '=RAND()', '=$', '=A1 B1'].map((input) => ({ sheet: 0, row: 3, col: 3, input })),
    )
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(r.results.map((x) => (x.ok ? 'ok' : x.problems[0].code))).toEqual([
      'ok',
      'first_check',
      'illegal_token',
      'changed',
    ])
  })

  test('答えの数や形が違えば unavailable（通さない）', async () => {
    for (const a of [
      { ok: true, results: [] },
      { ok: true, results: [{ ok: false, problems: [] }] },
      { ok: true, results: [{ ok: false, problems: [{ code: 'other' }] }] },
      { ok: true, results: [{ ok: 'yes' }] },
    ]) {
      const calc: CalcService = { evaluate: async () => '', check: async () => JSON.stringify(a) }
      expect(
        await checkFormulas(
          { CALC: calc },
          [{ name: 'S', rows: 1, cols: 1 }],
          [{ sheet: 0, row: 0, col: 0, input: '=1' }],
        ),
      ).toEqual({ status: 'unavailable', reason: 'stopped' })
    }
  })
})

test('本体の束ね（api）の型は、計算の Worker の口と同じ名前を持つ', () => {
  const src = readFileSync(join(import.meta.dir, '..', '..', '..', 'calc', 'src', 'index.ts'), 'utf8')
  expect(src).toContain('async evaluate(request: string): Promise<string>')
  expect(src).toContain('async check(request: string): Promise<string>')
})
