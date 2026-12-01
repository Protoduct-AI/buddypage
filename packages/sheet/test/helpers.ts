// テスト用の、Yjs を使わないブック（持ち方 S1 は `@app/ykv` が入ってから）。BookView と、セルの並びを作れる。
// 行・列の出し入れ・動かし方は、試作の `sheet.ts` と同じ決まり（順の印に乱数の尾、消した印は別の集まり）。

import { type A1Book, renderBook, type StoredCellEntry } from '../src/a1book'
import { type BookView, makeAxis, makeBookView } from '../src/book'
import { type Cell, storeFormula } from '../src/formula'
import { cellKey, newId, type Random } from '../src/ids'
import { interpretInput } from '../src/input'
import type { NumFmt } from '../src/numfmt'
import { initialKeys, keyBetween, keysBetween } from '../src/order'

export function seededRandom(seed: number): Random {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 2 ** 32
  }
}

interface TSheet {
  id: string
  name: string
  order: string
  rows: Map<string, string>
  cols: Map<string, string>
  rowsGone: Set<string>
  colsGone: Set<string>
}

export type Axis = 'rows' | 'cols'

export class TestBook {
  sheets: TSheet[] = []
  /** `シートID|行ID:列ID` → セル */
  cells = new Map<string, { cell: Cell; numFmt?: NumFmt }>()
  timezone = 'Asia/Tokyo'
  readonly random: Random

  constructor(seed = 1) {
    this.random = seededRandom(seed)
  }

  view(): BookView {
    return makeBookView(
      this.sheets.map((s) => ({
        id: s.id,
        name: s.name,
        order: s.order,
        rows: makeAxis(s.rows.entries(), (id) => s.rowsGone.has(id)),
        cols: makeAxis(s.cols.entries(), (id) => s.colsGone.has(id)),
      })),
    )
  }

  addSheet(name: string, nRows: number, nCols: number): string {
    const id = newId('s', this.random)
    const last = this.sheets.length ? this.view().sheets.at(-1) : undefined
    const lastOrder = last ? this.sheets.find((s) => s.id === last.id)!.order : null
    const s: TSheet = {
      id,
      name,
      order: keyBetween(lastOrder, null, this.random),
      rows: new Map(),
      cols: new Map(),
      rowsGone: new Set(),
      colsGone: new Set(),
    }
    for (const k of initialKeys(nRows)) s.rows.set(newId('r', this.random), k)
    for (const k of initialKeys(nCols)) s.cols.set(newId('c', this.random), k)
    this.sheets.push(s)
    return id
  }

  sheet(id: string): TSheet {
    const s = this.sheets.find((x) => x.id === id)
    if (!s) throw new Error('no sheet')
    return s
  }

  /** at（0 始まり）の前に count 個を入れる。 */
  insert(sheetId: string, axis: Axis, at: number, count: number): string[] {
    const ax = this.view().byId.get(sheetId)![axis]
    const s = this.sheet(sheetId)
    const m = s[axis]
    const key = (id: string | undefined) => (id === undefined ? null : m.get(id)!)
    // 前の生きた項目と次の生きた項目の間（消した項目の印は飛ばしてよい）。
    const before = key(ax.live[at - 1])
    const after = key(ax.live[at])
    const ids: string[] = []
    for (const k of keysBetween(before, after, count, this.random)) {
      const id = newId(axis === 'rows' ? 'r' : 'c', this.random)
      m.set(id, k)
      ids.push(id)
    }
    return ids
  }

  remove(sheetId: string, axis: Axis, at: number, count: number): string[] {
    const ax = this.view().byId.get(sheetId)![axis]
    const s = this.sheet(sheetId)
    const ids = ax.live.slice(at, at + count)
    const gone = axis === 'rows' ? s.rowsGone : s.colsGone
    for (const id of ids) gone.add(id)
    // その行・列のセルも消す（部屋を小さく保つ。試作と同じ）。
    for (const k of [...this.cells.keys()]) {
      const [sid, key] = k.split('|')
      if (sid !== sheetId) continue
      const [r, c] = key.split(':')
      if (ids.includes(axis === 'rows' ? r : c)) this.cells.delete(k)
    }
    return ids
  }

  /** from から count 個を、to（動かす前の並びでの位置。その前に置く）へ動かす。 */
  move(sheetId: string, axis: Axis, from: number, count: number, to: number) {
    const ax = this.view().byId.get(sheetId)![axis]
    const m = this.sheet(sheetId)[axis]
    if (to > from && to < from + count) return // 自分の中へは動かさない（何もしない）
    const moving = ax.live.slice(from, from + count)
    const rest = ax.live.filter((id) => !moving.includes(id))
    const target = to > from ? to - count : to
    const before = target > 0 ? m.get(rest[target - 1])! : null
    const after = target < rest.length ? m.get(rest[target])! : null
    const keys = keysBetween(before, after, moving.length, this.random)
    moving.forEach((id, i) => {
      m.set(id, keys[i])
    })
  }

  idAt(sheetId: string, row: number, col: number): string {
    const sv = this.view().byId.get(sheetId)!
    return cellKey(sv.rows.live[row], sv.cols.live[col])
  }

  /** 人が打つのと同じ入力。式は検査して ID の形にする。失敗したら投げる。 */
  setInput(sheetId: string, row: number, col: number, input: string) {
    const key = this.idAt(sheetId, row, col)
    const it = interpretInput(input)
    if (it.kind === 'empty') {
      this.cells.delete(`${sheetId}|${key}`)
      return
    }
    if (it.kind === 'formula') {
      const r = storeFormula(this.view(), sheetId, it.text)
      if (!r.ok) throw new Error(`storeFormula ${input}: ${JSON.stringify(r.error)}`)
      this.cells.set(`${sheetId}|${key}`, { cell: r.cell })
      return
    }
    this.cells.set(`${sheetId}|${key}`, { cell: { v: it.value }, numFmt: it.format })
  }

  setCell(sheetId: string, key: string, cell: Cell, numFmt?: NumFmt) {
    this.cells.set(`${sheetId}|${key}`, { cell, numFmt })
  }

  entries(): StoredCellEntry[] {
    return [...this.cells].map(([k, { cell, numFmt }]) => {
      const [sheetId, key] = k.split('|')
      const [rowId, colId] = key.split(':')
      return { sheetId, rowId, colId, cell, numFmt }
    })
  }

  a1(): A1Book {
    return renderBook(this.view(), this.entries(), this.timezone)
  }
}
