// S11: 少しずつ当てた結果と、作り直した結果が、同じ乱数の場面で同じ。乱数の場面の強め（レビューの1）:
//   - 全部のセルに重ならない値を入れる。
//   - 範囲（端を消す、間に入れる）・$・別のシートの参照・列全体・行全体を、乱数の操作に入れる。
//   - 指した先を、IronCalc を使わない別の手順で答え合わせする（random.ts）。空でない値での確かめが 8 割以上。
//   - 飛ばした確かめを理由ごとに数え、思わぬ書き換えは 0。
// 1人の場面（持ち方に縛られない）。何人もの同時の場面は、Yjs の持ち方（`@app/ykv`）が入ってから concurrency.test.ts で。
import { beforeAll, describe, expect, test } from 'bun:test'
import { type AxisHint, canonicalInput, LiveSheetModel, transformIndex } from '../src/engine'
import { initEngineFromNode } from '../src/engine/node'
import { numberToCol, quoteSheet } from '../src/refs'
import { type Axis, seededRandom, TestBook } from './helpers'
import { addCounts, type Counts, emptyCounts, type Pointer, type Target, verifyPointers } from './random'

beforeAll(() => initEngineFromNode())

const SEEDS = Number(process.env.TS1_SEEDS ?? 40)
const STEPS = Number(process.env.TS1_STEPS ?? 90)
const NOW = Date.UTC(2026, 10, 26, 3, 0, 0)

interface Run {
  book: TestBook
  pointers: Pointer[]
  written: Map<string, { all: Set<string>; last?: string }>
  hints: AxisHint[]
}

function a1Of(row: number, col: number, absR: boolean, absC: boolean) {
  return `${absC ? '$' : ''}${numberToCol(col + 1)}${absR ? '$' : ''}${row + 1}`
}

/** 1手。書いた式は控える。行・列の出し入れは、手がかり（hints）にも書く。 */
function step(run: Run, rand: () => number, nextValue: () => number) {
  const { book } = run
  const view = book.view()
  const si = Math.floor(rand() * view.sheets.length)
  const sv = view.sheets[si]
  const R = sv.rows.live.length
  const C = sv.cols.live.length
  const axis: Axis = rand() < 0.5 ? 'rows' : 'cols'
  const n = axis === 'rows' ? R : C
  const op = rand()
  const pick = (k: number) => Math.floor(rand() * k)
  if (op < 0.05 && n > 3) {
    const at = pick(n)
    book.remove(sv.id, axis, at, 1)
    run.hints.push({ sheet: si, axis, op: 'delete', at, count: 1 })
  } else if (op < 0.16) {
    const at = pick(n + 1)
    const count = 1 + pick(2)
    const ids = book.insert(sv.id, axis, at, count)
    run.hints.push({ sheet: si, axis, op: 'insert', at, count })
    // 入れた行・列にも値を入れる（重ならない値）。
    const v2 = book.view().byId.get(sv.id)!
    for (const id of ids) {
      const idx = v2[axis].index.get(id)!
      const other = axis === 'rows' ? v2.cols.live.length : v2.rows.live.length
      for (let k = 0; k < other; k++)
        if (rand() < 0.7) setValue(run, sv.id, axis === 'rows' ? idx : k, axis === 'rows' ? k : idx, nextValue())
    }
  } else if (op < 0.24 && n > 2) {
    const from = pick(n)
    const count = 1 + pick(Math.min(2, n - from))
    const to = pick(n + 1)
    book.move(sv.id, axis, from, count, to)
    if (to <= from || to >= from + count) run.hints.push({ sheet: si, axis, op: 'move', from, count, to })
  } else if (op < 0.26) {
    // シートの名前を変える（組み立ては作り直しの道へ）。
    const s = book.sheets.find((x) => x.id === sv.id)!
    s.name = s.name.startsWith('My') ? `Sheet ${pick(9)}` : `My Sheet ${pick(9)}`
  } else if (op < 0.5) {
    setValue(run, sv.id, pick(R), pick(C), nextValue())
  } else {
    writeFormula(run, rand)
  }
}

function setValue(run: Run, sheetId: string, row: number, col: number, v: number) {
  const key = run.book.idAt(sheetId, row, col)
  run.book.setCell(sheetId, key, { v })
  record(run, sheetId, key, JSON.stringify({ v }))
}

/** そのセルに書いたもの（1人で順に書くので、最後に書いたものも）。 */
function record(run: Run, sheetId: string, key: string, json: string) {
  const w = run.written.get(`${sheetId}|${key}`) ?? { all: new Set<string>() }
  w.all.add(json)
  w.last = json
  run.written.set(`${sheetId}|${key}`, w)
}

function writeFormula(run: Run, rand: () => number) {
  const { book } = run
  const view = book.view()
  const pick = (k: number) => Math.floor(rand() * k)
  const here = view.sheets[pick(view.sheets.length)]
  const there = rand() < 0.3 ? view.sheets[pick(view.sheets.length)] : here
  const R = there.rows.live.length
  const C = there.cols.live.length
  const isValue = (sid: string, r: number, c: number) => {
    const sv = view.byId.get(sid)!
    const cell = book.cells.get(`${sid}|${sv.rows.live[r]}:${sv.cols.live[c]}`)?.cell
    return cell !== undefined && 'v' in cell
  }
  // 指す先は、値のあるセル（空でない値で確かめるため。見つからなければ、どこでも）。
  const valueCell = (): [number, number] => {
    for (let t = 0; t < 20; t++) {
      const tr = pick(R)
      const tc = pick(C)
      if (isValue(there.id, tr, tc)) return [tr, tc]
    }
    return [pick(R), pick(C)]
  }
  const prefix = there.id === here.id ? '' : `${quoteSheet(there.name)}!`
  const kind = rand()
  let text: string
  let target: Target
  /** 式を置く所が、指す範囲の中か（自分を含む範囲は循環になるので避ける）。 */
  let inside: (r: number, c: number) => boolean
  const ab = () => rand() < 0.3
  if (kind < 0.45) {
    const [tr, tc] = valueCell()
    text = `=${prefix}${a1Of(tr, tc, ab(), ab())}`
    target = { k: 'cell', sheetId: there.id, r: there.rows.live[tr], c: there.cols.live[tc] }
    inside = (r, c) => r === tr && c === tc
  } else if (kind < 0.85) {
    const [r1, c1] = valueCell()
    const r2 = pick(R)
    const c2 = pick(C)
    text = `=SUM(${prefix}${a1Of(r1, c1, ab(), ab())}:${a1Of(r2, c2, ab(), ab())})`
    target = {
      k: 'range',
      sheetId: there.id,
      r1: there.rows.live[r1],
      c1: there.cols.live[c1],
      r2: there.rows.live[r2],
      c2: there.cols.live[c2],
    }
    inside = (r, c) => r >= Math.min(r1, r2) && r <= Math.max(r1, r2) && c >= Math.min(c1, c2) && c <= Math.max(c1, c2)
  } else if (kind < 0.93) {
    const c1 = pick(C)
    const c2 = Math.min(C - 1, c1 + pick(2))
    text = `=SUM(${prefix}${numberToCol(c1 + 1)}:${ab() ? '$' : ''}${numberToCol(c2 + 1)})`
    target = { k: 'cols', sheetId: there.id, c1: there.cols.live[c1], c2: there.cols.live[c2] }
    inside = (_r, c) => c >= c1 && c <= c2
  } else {
    const r1 = pick(R)
    text = `=SUM(${prefix}${r1 + 1}:${ab() ? '$' : ''}${r1 + 1})`
    target = { k: 'rows', sheetId: there.id, r1: there.rows.live[r1], r2: there.rows.live[r1] }
    inside = (r) => r === r1
  }
  // 式を置く所: 自分の指す範囲の外で、ほかの生きた式が指している所でもない（式どうしのつながりを作らない。つながると、
  // 1つの #REF! が範囲の合計に広がり、循環も増えて、空でない値での確かめが減る。行・列を動かすと、まれに、つながる）。
  const targeted = (rowId: string, colId: string) =>
    run.pointers.some((p) => {
      const cell = book.cells.get(`${p.sheetId}|${p.key}`)?.cell
      if (!cell || JSON.stringify(cell) !== p.written || p.target.sheetId !== here.id) return false
      const t = p.target
      const ax = (all: readonly string[], x: string, y: string, id: string) => {
        const [i, j, k] = [all.indexOf(x), all.indexOf(y), all.indexOf(id)]
        return k >= Math.min(i, j) && k <= Math.max(i, j)
      }
      if (t.k === 'cell') return t.r === rowId && t.c === colId
      if (t.k === 'range') return ax(here.rows.all, t.r1, t.r2, rowId) && ax(here.cols.all, t.c1, t.c2, colId)
      if (t.k === 'cols') return ax(here.cols.all, t.c1, t.c2, colId)
      return ax(here.rows.all, t.r1, t.r2, rowId)
    })
  let r = pick(here.rows.live.length)
  let c = pick(here.cols.live.length)
  for (
    let t = 0;
    t < 30 && ((here.id === there.id && inside(r, c)) || targeted(here.rows.live[r], here.cols.live[c]));
    t++
  ) {
    r = pick(here.rows.live.length)
    c = pick(here.cols.live.length)
  }
  book.setInput(here.id, r, c, text)
  const key = book.idAt(here.id, r, c)
  const written = JSON.stringify(book.cells.get(`${here.id}|${key}`)!.cell)
  run.pointers.push({ sheetId: here.id, key, written, target })
  record(run, here.id, key, written)
}

function newRun(seed: number): Run {
  const book = new TestBook(seed)
  const s1 = book.addSheet('Sheet1', 10, 6)
  const s2 = book.addSheet('My Sheet', 7, 4)
  return fill({ book, pointers: [], written: new Map(), hints: [] }, [s1, s2])
}

function fill(run: Run, sheets: string[]): Run {
  let v = 1
  for (const sid of sheets) {
    const sv = run.book.view().byId.get(sid)!
    for (let r = 0; r < sv.rows.live.length; r++)
      for (let c = 0; c < sv.cols.live.length; c++) setValue(run, sid, r, c, v++)
  }
  return run
}

/** 2つのモデルの、全部のセルの表示の値と中身が同じか。 */
function sameAs(a: LiveSheetModel, b: LiveSheetModel, book: TestBook): string[] {
  const diffs: string[] = []
  const a1 = book.a1()
  a1.sheets.forEach((s, si) => {
    for (let r = 0; r < s.rows; r++)
      for (let c = 0; c < s.cols; c++) {
        const va = a.formatted(si, r, c)
        const vb = b.formatted(si, r, c)
        const ca = canonicalInput(a.content(si, r, c))
        const cb = canonicalInput(b.content(si, r, c))
        if (va !== vb || ca !== cb) diffs.push(`${s.name}!${numberToCol(c + 1)}${r + 1}: ${ca}(${va}) vs ${cb}(${vb})`)
      }
    // 正の大きさの外に、残りが無い（少しずつ当てた側）
    for (let r = s.rows; r < s.rows + 3; r++)
      for (let c = 0; c < s.cols + 3; c++)
        if (
          a.content(si, r, c) !== '' ||
          (c >= s.cols && r < s.rows + 3 && a.content(si, Math.min(r, s.rows - 1), c) !== '')
        )
          diffs.push(`${s.name}: leftover at ${numberToCol(c + 1)}${r + 1}`)
  })
  return diffs
}

/** 正しくない手がかり（並べ替え・ずらし・余計なもの）。それでも結果は同じであること。 */
function wrongHints(hints: AxisHint[], rand: () => number): AxisHint[] {
  return hints.map((h) => {
    const x = rand()
    if (x < 0.3) return { ...h, op: 'insert', at: Math.floor(rand() * 5), count: 1 } as AxisHint
    if (x < 0.5 && h.op !== 'move') return { ...h, at: h.at + 1 }
    return h
  })
}

describe('少しずつ当てた結果 ＝ 作り直した結果（S11）。指した先の答え合わせ', () => {
  test(`乱数の場面 ${SEEDS} 通り × ${STEPS} 手（手がかりあり・なし・間違い）`, { timeout: 120_000 }, () => {
    let total: Counts = emptyCounts()
    const failures: string[] = []
    let rebuiltCompared = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rand = seededRandom(seed * 7919)
      const run = newRun(seed)
      let v = 10_000
      const nextValue = () => v++
      let exact = LiveSheetModel.build(run.book.a1(), NOW)
      let none = LiveSheetModel.build(run.book.a1(), NOW)
      let wrong = LiveSheetModel.build(run.book.a1(), NOW)
      for (let s = 0; s < STEPS; s++) {
        run.hints = []
        step(run, rand, nextValue)
        const a1 = run.book.a1()
        exact = exact.update(a1, NOW, run.hints).model
        none = none.update(a1, NOW).model
        wrong = wrong.update(a1, NOW, wrongHints(run.hints, rand)).model
        if (s % 15 === 14 || s === STEPS - 1) {
          const fresh = LiveSheetModel.build(a1, NOW)
          for (const [name, m] of [
            ['exact', exact],
            ['none', none],
            ['wrong', wrong],
          ] as const) {
            const d = sameAs(m, fresh, run.book)
            if (d.length) failures.push(`seed ${seed} step ${s} ${name}: ${d.slice(0, 3).join(' | ')}`)
          }
          rebuiltCompared++
          fresh.free()
        }
      }
      const view = run.book.view()
      const counts = verifyPointers(
        view,
        run.pointers,
        (sid, key) => run.book.cells.get(`${sid}|${key}`)?.cell,
        (sid, key) => run.written.get(`${sid}|${key}`) ?? { all: new Set(), last: '' },
        (si, r, c) => exact.formatted(si, r, c),
        (msg) => failures.push(`seed ${seed}: ${msg}`),
      )
      total = addCounts(total, counts)
      exact.free()
      none.free()
      wrong.free()
    }
    console.log(
      `[incremental] 確かめ ${total.checks}（空でない ${total.nonEmpty}、${((100 * total.nonEmpty) / total.checks).toFixed(1)}%。#REF! ${total.ref}、空 ${total.empty}）` +
        ` 飛ばした: ${JSON.stringify(total.skipped)}、作り直しと比べた回数 ${rebuiltCompared}×3`,
    )
    expect(failures.slice(0, 10)).toEqual([])
    expect(total.skipped.unexpected).toBe(0)
    expect(total.skipped.no_pointer).toBe(0)
    expect(total.checks).toBeGreaterThan(SEEDS * 15)
    expect(total.nonEmpty / total.checks).toBeGreaterThanOrEqual(0.8)
  })
})

describe('出し入れの位置の写し（IronCalc の出し入れと同じ）', () => {
  test('transformIndex は、IronCalc の insert/delete/move と同じ所へ動かす', () => {
    const rand = seededRandom(5)
    for (let t = 0; t < 300; t++) {
      const n = 3 + Math.floor(rand() * 8)
      const book = new TestBook(t + 1)
      const sid = book.addSheet('S', n, 1)
      for (let r = 0; r < n; r++) book.setCell(sid, book.idAt(sid, r, 0), { v: r + 1 })
      const live = LiveSheetModel.build(book.a1(), NOW)
      const x = rand()
      let h: AxisHint
      if (x < 0.33)
        h = {
          sheet: 0,
          axis: 'rows',
          op: 'insert',
          at: Math.floor(rand() * (n + 1)),
          count: 1 + Math.floor(rand() * 2),
        }
      else if (x < 0.66) h = { sheet: 0, axis: 'rows', op: 'delete', at: Math.floor(rand() * n), count: 1 }
      else {
        const from = Math.floor(rand() * n)
        const count = 1 + Math.floor(rand() * Math.min(2, n - from))
        let to = Math.floor(rand() * (n + 1))
        if (to > from && to < from + count) to = from
        h = { sheet: 0, axis: 'rows', op: 'move', from, count, to }
      }
      live.peek(NOW, (m) => {
        if (h.op === 'insert') m.insertRows(0, h.at + 1, h.count)
        else if (h.op === 'delete') m.deleteRows(0, h.at + 1, h.count)
        else {
          const target = h.to > h.from ? h.to - h.count : h.to
          if (target !== h.from) m.moveRows(0, h.from + 1, h.count, target - h.from)
        }
      })
      for (let r = 0; r < n; r++) {
        const nr = transformIndex(r, h)
        if (nr >= 0) expect(live.content(0, nr, 0)).toBe(String(r + 1))
      }
      live.free()
    }
  })
})

describe('答え合わせの道具そのものの確かめ（数え方が甘くないこと）', () => {
  test('1人の場面: 古い式に戻っていれば「思わぬ書き換え」。控えの無い式は no_pointer', () => {
    const book = new TestBook(77)
    const sid = book.addSheet('S', 3, 3)
    book.setInput(sid, 0, 0, '5')
    book.setInput(sid, 1, 1, '=A1')
    const key = book.idAt(sid, 1, 1)
    const oldF = JSON.stringify(book.cells.get(`${sid}|${key}`)!.cell)
    book.setInput(sid, 1, 1, '=A1*2')
    const newF = JSON.stringify(book.cells.get(`${sid}|${key}`)!.cell)
    const target: Target = {
      k: 'cell',
      sheetId: sid,
      r: book.view().sheets[0].rows.live[0],
      c: book.view().sheets[0].cols.live[0],
    }
    const pointers: Pointer[] = [{ sheetId: sid, key, written: oldF, target }]
    // 正が古い式に戻った（少しずつ当てる処理の誤りを真似る）。最後に書いたのは新しい式。
    book.setCell(sid, key, JSON.parse(oldF))
    const fails: string[] = []
    const c = verifyPointers(
      book.view(),
      pointers,
      (s, k) => book.cells.get(`${s}|${k}`)?.cell,
      () => ({ all: new Set([oldF, newF]), last: newF }),
      () => '5',
      (m) => fails.push(m),
    )
    expect(c.skipped.unexpected).toBe(1)
    expect(fails).toHaveLength(1)
    // 指した先が、控えの無い式（控えに無い式に書き換わっている）。
    const k2 = book.idAt(sid, 2, 2)
    book.setInput(sid, 2, 2, '=B2')
    book.setInput(sid, 1, 1, '=7') // B2 は控えの無い式
    const p2: Pointer = {
      sheetId: sid,
      key: k2,
      written: JSON.stringify(book.cells.get(`${sid}|${k2}`)!.cell),
      target: { k: 'cell', sheetId: sid, r: book.view().sheets[0].rows.live[1], c: book.view().sheets[0].cols.live[1] },
    }
    const c2 = verifyPointers(
      book.view(),
      [p2],
      (s, k) => book.cells.get(`${s}|${k}`)?.cell,
      () => ({ all: new Set([p2.written]), last: p2.written }),
      () => '7',
      () => {},
    )
    expect(c2.skipped.no_pointer).toBe(1)
  })
})
