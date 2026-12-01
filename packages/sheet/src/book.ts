// ブックの「見え方」（BookView）。正（Yjs。持ち方は S1、`@app/ykv` の上に TS-1 の後半で作る）から作る、読むだけの形。
// 参照の ID への直し・戻し（formula.ts）と、IronCalc への組み立て（engine/）は、この形だけを読む（持ち方に縛られない）。
//
// 並び: 行・列・シートは (順の印, ID) で並べる。**消した印は別の集まり**（同じ値に入れると、動かすほうが勝って生き返る）。
// 消した行・列も `all` に残す（範囲の端が消えたとき、範囲を内側へ縮めるのに使う。formula.ts）。

import { BAD_SHEET_CHARS } from './refs'
import { MAX_SHEET_NAME_CHARS } from './limits'
import { compareOrder } from './order'

export interface Axis {
  /** 消していない ID（並び順）。 */
  readonly live: readonly string[]
  /** 消したものも含む ID（並び順）。 */
  readonly all: readonly string[]
  /** 消していない ID → 位置（0 始まり）。 */
  readonly index: ReadonlyMap<string, number>
  /** 消したものも含む ID → `all` の位置。 */
  readonly allIndex: ReadonlyMap<string, number>
}

/** ID → 順の印の組と、消したかどうかから、並びを作る。 */
export function makeAxis(entries: Iterable<readonly [string, string]>, isGone: (id: string) => boolean): Axis {
  const sorted = [...entries].sort((x, y) => compareOrder(x[1], x[0], y[1], y[0]))
  const all = sorted.map(([id]) => id)
  const live = all.filter((id) => !isGone(id))
  return {
    live,
    all,
    index: new Map(live.map((id, i) => [id, i])),
    allIndex: new Map(all.map((id, i) => [id, i])),
  }
}

export interface SheetView {
  readonly id: string
  /** 正に入っている名前。 */
  readonly storedName: string
  /** 式と IronCalc に使う名前（重なり・使えない名前を直したもの。`assignSheetNames`）。 */
  readonly name: string
  readonly rows: Axis
  readonly cols: Axis
}

export interface BookView {
  readonly sheets: readonly SheetView[]
  readonly byId: ReadonlyMap<string, SheetView>
  /** 名前（大文字にしたもの）→ シート。 */
  readonly byName: ReadonlyMap<string, SheetView>
}

/** シートの名前として使えるか（Excel と IronCalc の決まり。IronCalc の `renameSheet` で確かめた）。 */
export function isValidSheetName(name: unknown): name is string {
  if (typeof name !== 'string') return false
  if (name.length === 0 || name.length > MAX_SHEET_NAME_CHARS) return false
  if (BAD_SHEET_CHARS.test(name)) return false
  if (name.startsWith("'") || name.endsWith("'")) return false
  if (name !== name.trim()) return false
  // 制御文字、式の保存の印（U+E000・U+E001）は入れない。
  for (const ch of name) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f || code === 0xe000 || code === 0xe001) return false
  }
  return true
}

const nameKey = (name: string) => name.toUpperCase()

/**
 * 並び順に、式と IronCalc に使う名前を決める。正の名前が使えなければ `Sheet`、前のシートと同じ名前（大文字と小文字を
 * 区別しない）なら ` (2)`、` (3)` … を付ける。同時に2人が同じ名前のシートを足すと、正には同じ名前が2つ入るので、これが要る。
 * 全員が同じ並びから同じ名前を出す（決まった手順）。
 */
export function assignSheetNames(stored: readonly string[]): string[] {
  const taken = new Set<string>()
  const out: string[] = []
  for (const s of stored) {
    const base = isValidSheetName(s) ? s : 'Sheet'
    let name = base
    for (let n = 2; taken.has(nameKey(name)); n++) {
      const suffix = ` (${n})`
      name = base.slice(0, MAX_SHEET_NAME_CHARS - suffix.length).trimEnd() + suffix
    }
    taken.add(nameKey(name))
    out.push(name)
  }
  return out
}

export interface SheetInput {
  id: string
  name: string
  order: string
  rows: Axis
  cols: Axis
}

/** シートの並び（消したシートは入れない）から、BookView を作る。 */
export function makeBookView(sheets: readonly SheetInput[]): BookView {
  const sorted = [...sheets].sort((a, b) => compareOrder(a.order, a.id, b.order, b.id))
  const names = assignSheetNames(sorted.map((s) => s.name))
  const views: SheetView[] = sorted.map((s, i) => ({
    id: s.id,
    storedName: s.name,
    name: names[i],
    rows: s.rows,
    cols: s.cols,
  }))
  return {
    sheets: views,
    byId: new Map(views.map((s) => [s.id, s])),
    byName: new Map(views.map((s) => [nameKey(s.name), s])),
  }
}

/** 名前でシートを探す（大文字と小文字を区別しない）。 */
export function sheetByName(book: BookView, name: string): SheetView | undefined {
  return book.byName.get(nameKey(name))
}
