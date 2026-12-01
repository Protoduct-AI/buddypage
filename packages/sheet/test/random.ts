// 乱数の場面の道具（レビューの1。SPEC v07 TS-1 の判定）。持ち方に縛られない形にしてある（Yjs の持ち方が入ったら、
// 同じ確かめを、何人もの同時の場面に使う）。
//
// 確かめ方（「指した先」の答え合わせ）: 式を書いた時に、式が指したセルの ID を控える。最後に、IronCalc の値と、控えた ID
// から**別の手順で**求めた答え（下の `Oracle`）を比べる。範囲は「範囲の両端の間（消したものも含む並びで）の、生きた行・列」
// で求める（描き戻しの「端が消えたら内側へ縮める」とは別の書き方。同じ答えになるはず）。
//
// 飛ばした確かめは、理由ごとに数える: 式のセルが後で書き換えられた（overwritten）、式のセルの行・列が消えた
// （formula_cell_deleted）、循環（cycle）、**思わぬ書き換え（unexpected）＝ 0 であること**、**控えの無い式（no_pointer。
// 指した先の式が、控えたどの式とも違う）＝ 0 であること**。思わぬ書き換え: 1人で順に書く場面は「最後に書いたもの（値か式）と
// 違う」、同時の場面は「そのセルに誰かが書いたどれ（値と式の全部）とも違う」（レビュー 2往復めの軽い指摘で厳しくした）。

import type { BookView } from '../src/book'
import type { Cell, FormulaCell } from '../src/formula'

export type Target =
  | { k: 'cell'; sheetId: string; r: string; c: string }
  | { k: 'range'; sheetId: string; r1: string; c1: string; r2: string; c2: string }
  | { k: 'cols'; sheetId: string; c1: string; c2: string }
  | { k: 'rows'; sheetId: string; r1: string; r2: string }

export interface Pointer {
  /** 式のセル。 */
  sheetId: string
  key: string
  /** 書いた式（保存の形）。 */
  written: string
  target: Target
}

export interface Counts {
  checks: number
  nonEmpty: number
  /** 確かめのうち、答えが #REF!（指した先が消えた）の数と、空（指した先に値が無い）の数。 */
  ref: number
  empty: number
  skipped: Record<'overwritten' | 'formula_cell_deleted' | 'cycle' | 'no_pointer' | 'unexpected', number>
}

export const emptyCounts = (): Counts => ({
  checks: 0,
  nonEmpty: 0,
  ref: 0,
  empty: 0,
  skipped: { overwritten: 0, formula_cell_deleted: 0, cycle: 0, no_pointer: 0, unexpected: 0 },
})

export function addCounts(a: Counts, b: Counts): Counts {
  return {
    checks: a.checks + b.checks,
    nonEmpty: a.nonEmpty + b.nonEmpty,
    ref: a.ref + b.ref,
    empty: a.empty + b.empty,
    skipped: {
      overwritten: a.skipped.overwritten + b.skipped.overwritten,
      formula_cell_deleted: a.skipped.formula_cell_deleted + b.skipped.formula_cell_deleted,
      cycle: a.skipped.cycle + b.skipped.cycle,
      no_pointer: a.skipped.no_pointer + b.skipped.no_pointer,
      unexpected: a.skipped.unexpected + b.skipped.unexpected,
    },
  }
}

type Val = number | 'REF' | 'CYCLE' | 'NO_POINTER' | 'EMPTY'

/** 控えた ID から答えを求める（IronCalc を使わない）。値は数だけの場面（SUM と単一の参照）。 */
export class Oracle {
  constructor(
    private view: BookView,
    private cells: (sheetId: string, key: string) => Cell | undefined,
    private pointerOf: (sheetId: string, key: string) => Pointer | undefined,
  ) {}

  private liveBetween(
    all: readonly string[],
    index: ReadonlyMap<string, number>,
    x: string,
    y: string,
  ): string[] | null {
    const ix = all.indexOf(x)
    const iy = all.indexOf(y)
    if (ix < 0 || iy < 0) return null
    const [lo, hi] = ix <= iy ? [ix, iy] : [iy, ix]
    return all.slice(lo, hi + 1).filter((id) => index.has(id))
  }

  /** セルの値（式なら、控えた指し先から求める）。 */
  valueOf(sheetId: string, key: string, seen: Set<string>): Val {
    const id = `${sheetId}|${key}`
    if (seen.has(id)) return 'CYCLE'
    const cell = this.cells(sheetId, key)
    if (!cell) return 'EMPTY'
    if ('v' in cell) return typeof cell.v === 'number' ? cell.v : 'EMPTY'
    const p = this.pointerOf(sheetId, key)
    if (!p) return 'NO_POINTER' // 控えの無い式（起きないはず。数えて 0 を確かめる）
    const next = new Set(seen)
    next.add(id)
    return this.evalTarget(p.target, next)
  }

  evalTarget(t: Target, seen: Set<string>): Val {
    const sv = this.view.byId.get(t.sheetId)
    if (!sv) return 'REF'
    const cellVal = (r: string, c: string): Val => this.valueOf(t.sheetId, `${r}:${c}`, seen)
    if (t.k === 'cell') {
      if (!sv.rows.index.has(t.r) || !sv.cols.index.has(t.c)) return 'REF'
      return cellVal(t.r, t.c)
    }
    let rows: string[] | null
    let cols: string[] | null
    if (t.k === 'range') {
      rows = this.liveBetween(sv.rows.all, sv.rows.index, t.r1, t.r2)
      cols = this.liveBetween(sv.cols.all, sv.cols.index, t.c1, t.c2)
    } else if (t.k === 'cols') {
      rows = [...sv.rows.live]
      cols = this.liveBetween(sv.cols.all, sv.cols.index, t.c1, t.c2)
    } else {
      rows = this.liveBetween(sv.rows.all, sv.rows.index, t.r1, t.r2)
      cols = [...sv.cols.live]
    }
    if (!rows || !cols || rows.length === 0 || cols.length === 0) return 'REF'
    let sum = 0
    let any = false
    for (const r of rows)
      for (const c of cols) {
        const v = cellVal(r, c)
        if (v === 'REF' || v === 'CYCLE' || v === 'NO_POINTER') return v
        if (typeof v === 'number') {
          sum += v
          any = true
        }
      }
    return any ? sum : 'EMPTY'
  }
}

/** そのセルに書いたもの（値も式も、`JSON.stringify` した形）。`last` は1人で順に書く場面だけ（最後に書いたもの）。 */
export interface Writes {
  all: ReadonlySet<string>
  last?: string
}

/**
 * 控えた式を全部確かめる。`shown(sheetIndex, row, col)` は IronCalc の表示の値。`writes` はそのセルに書いたもの。
 * 1人の場面（`last` あり）: 今のセルが最後に書いたものと違えば、思わぬ書き換え（古い式に戻る誤りも見つかる）。
 * 同時の場面（`last` なし）: 何人かが同時に書くと、どれか1つが残る。残ったのが誰かが書いたどれでもなければ、思わぬ書き換え。
 */
export function verifyPointers(
  view: BookView,
  pointers: readonly Pointer[],
  cellOf: (sheetId: string, key: string) => Cell | undefined,
  writes: (sheetId: string, key: string) => Writes,
  shown: (sheetIndex: number, row: number, col: number) => string,
  fail: (msg: string) => void,
): Counts {
  const counts = emptyCounts()
  // 今そのセルにある式の控え（最後に残った式の、控え）。
  const byCell = new Map<string, Pointer>()
  for (const p of pointers) {
    const cell = cellOf(p.sheetId, p.key)
    if (cell && 'f' in cell && JSON.stringify(cell) === p.written) byCell.set(`${p.sheetId}|${p.key}`, p)
  }
  const oracle = new Oracle(view, cellOf, (s, k) => byCell.get(`${s}|${k}`))
  const sheetIndex = new Map(view.sheets.map((s, i) => [s.id, i]))
  for (const p of pointers) {
    const sv = view.byId.get(p.sheetId)
    const [r, c] = p.key.split(':')
    const row = sv?.rows.index.get(r)
    const col = sv?.cols.index.get(c)
    if (!sv || row === undefined || col === undefined) {
      counts.skipped.formula_cell_deleted++
      continue
    }
    const cell = cellOf(p.sheetId, p.key)
    const now = cell ? JSON.stringify(cell) : ''
    const w = writes(p.sheetId, p.key)
    const legit = w.last !== undefined ? now === w.last : w.all.has(now)
    if (!legit) {
      counts.skipped.unexpected++
      fail(`unexpected rewrite at ${p.key}: ${now || '(empty)'}`)
      continue
    }
    if (now !== p.written) {
      counts.skipped.overwritten++
      continue
    }
    const want = oracle.evalTarget(p.target, new Set([`${p.sheetId}|${p.key}`]))
    if (want === 'CYCLE') {
      counts.skipped.cycle++
      continue
    }
    if (want === 'NO_POINTER') {
      counts.skipped.no_pointer++
      fail(`a formula reached from ${p.key} has no record`)
      continue
    }
    const got = shown(sheetIndex.get(p.sheetId)!, row, col)
    const expected = want === 'REF' ? '#REF!' : want === 'EMPTY' ? '0' : String(want)
    counts.checks++
    if (typeof want === 'number') counts.nonEmpty++
    else if (want === 'REF') counts.ref++
    else counts.empty++
    if (got !== expected) fail(`${(cell as FormulaCell).f} at ${p.key}: IronCalc ${got}, expected ${expected}`)
  }
  return counts
}
