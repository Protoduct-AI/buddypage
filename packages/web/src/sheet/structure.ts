// 行・列・シート・列の幅の操作（TS-5）と、その取り消し（自分の分だけ）。
//
// - 1回の操作は1つの取引（1つの更新）。並びは ID で持つ（行を入れても、式は ID を指すのでずれない。S1）。
// - **取り消しは、今の中身がこの画面の操作の後のままのときだけ**（write.ts のセルと同じ考え）。たとえば、入れた行を取り消す時に、
//   ほかの人がもうその行を消していたら、何もしない。消した行を戻すときは、消した印を外し（同じ ID で生き返るので、そこを指して
//   いた式も戻る）、一緒に消えたセルの値・数の形・書式を、まだ空のキーにだけ書き戻す（部屋は、消した行のセルをすぐ片づける。
//   TS-2 の申し送り）。
// - 同時の操作: 消すのと動かすのが同時なら、消した印は別のマップなので、消すが勝つ（S1）。
import {
  type AxisName,
  type CellRecord,
  cellsKv,
  deleteAxis,
  deleteSheet,
  formatsKv,
  insertAxis,
  MAX_COLS,
  MAX_ROWS,
  MAX_SHEETS,
  moveAxis,
  moveSheet,
  parseCellKey,
  readBookView,
  readColWidths,
  renameSheet,
  restoreSheet,
  setColumnWidths,
  sheetsGone,
  sheetsMap,
  stylesKv,
} from '@app/sheet'
import { addSheet } from '@app/sheet'
import * as Y from 'yjs'
import type { OpEntry } from './write'

const goneKey = (axis: AxisName) => (axis === 'rows' ? 'rowsGone' : 'colsGone')

function sheetMap(doc: Y.Doc, sheetId: string): Y.Map<unknown> | null {
  const s = sheetsMap(doc).get(sheetId)
  return s instanceof Y.Map ? s : null
}

function axisMaps(doc: Y.Doc, sheetId: string, axis: AxisName) {
  const s = sheetMap(doc, sheetId)
  const order = s?.get(axis)
  const gone = s?.get(goneKey(axis))
  return order instanceof Y.Map && gone instanceof Y.Map
    ? { order: order as Y.Map<string>, gone: gone as Y.Map<true> }
    : null
}

const isLive = (doc: Y.Doc, sheetId: string, axis: AxisName, id: string) => {
  const m = axisMaps(doc, sheetId, axis)
  return !!m && m.order.has(id) && m.gone.get(id) !== true
}

/** 行・列の中のセル（値・数の形・書式）と列の幅を控える（消す前）。 */
interface AxisSnap {
  cells: [string, CellRecord][]
  formats: [string, string][]
  styles: [string, string][]
  widths: [string, number][]
}

function snapAxis(doc: Y.Doc, sheetId: string, axis: AxisName, ids: readonly string[]): AxisSnap {
  const set = new Set(ids)
  const inIds = (key: string) => {
    const k = parseCellKey(key)
    return !!k && set.has(axis === 'rows' ? k.rowId : k.colId)
  }
  const take = <V>(entries: Iterable<[string, V]> | undefined) =>
    [...(entries ?? [])].filter(([k]) => inIds(k)).map(([k, v]) => [k, structuredClone(v)] as [string, V])
  return {
    cells: take(cellsKv(doc, sheetId).entries()),
    formats: take(formatsKv(doc, sheetId)?.entries()),
    styles: take(stylesKv(doc, sheetId)?.entries()),
    widths: axis === 'cols' ? [...readColWidths(doc, sheetId)].filter(([c]) => set.has(c)) : [],
  }
}

/**
 * 戻す・やり直すと、上限（シート 20、行 1万、列 200）を越えるか。越える書き込みは部屋が断り、接続が止まるので、取り消しの
 * 中でも書く前に止める（レビュー 2往復めの軽2）。
 */
function overAxis(doc: Y.Doc, sheetId: string, axis: AxisName, adding: number): boolean {
  const sv = readBookView(doc).byId.get(sheetId)
  return !sv || sv[axis].live.length + adding > (axis === 'rows' ? MAX_ROWS : MAX_COLS)
}
const overSheets = (doc: Y.Doc) => readBookView(doc).sheets.length + 1 > MAX_SHEETS

/** 行・列の中に、値・数の形・書式・列の幅のどれかがあるか。 */
function hasContent(doc: Y.Doc, sheetId: string, axis: AxisName, ids: readonly string[]): boolean {
  const snap = snapAxis(doc, sheetId, axis, ids)
  return snap.cells.length + snap.formats.length + snap.styles.length + snap.widths.length > 0
}

/** 消した印を付け、その中のセル・数の形・書式・列の幅を消す（ID で）。 */
function markGone(doc: Y.Doc, sheetId: string, axis: AxisName, ids: readonly string[], origin: unknown) {
  const m = axisMaps(doc, sheetId, axis)
  if (!m) return
  const set = new Set(ids)
  const inIds = (key: string) => {
    const k = parseCellKey(key)
    return !!k && set.has(axis === 'rows' ? k.rowId : k.colId)
  }
  doc.transact(() => {
    for (const id of ids) m.gone.set(id, true)
    const kv = cellsKv(doc, sheetId)
    kv.deleteMany([...kv.keys()].filter(inIds), origin)
    for (const k of [formatsKv(doc, sheetId), stylesKv(doc, sheetId)])
      k?.deleteMany([...k.keys()].filter(inIds), origin)
    if (axis === 'cols') {
      const w = sheetMap(doc, sheetId)?.get('colWidths')
      if (w instanceof Y.Map) for (const id of ids) if (w.has(id)) w.delete(id)
    }
  }, origin)
}

/** 消した印を外し、控えたセルを、まだ空のキーにだけ書き戻す。 */
function unmarkGone(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  ids: readonly string[],
  snap: AxisSnap | null,
  origin: unknown,
) {
  const m = axisMaps(doc, sheetId, axis)
  if (!m) return
  doc.transact(() => {
    for (const id of ids) if (m.gone.has(id)) m.gone.delete(id)
    if (!snap) return
    const kv = cellsKv(doc, sheetId)
    kv.setMany(
      snap.cells.filter(([k]) => !kv.has(k)),
      origin,
    )
    const s = sheetMap(doc, sheetId)!
    const ensure = (name: 'formats' | 'styles') => {
      if (!(s.get(name) instanceof Y.Array)) s.set(name, new Y.Array())
      return name === 'formats' ? formatsKv(doc, sheetId)! : stylesKv(doc, sheetId)!
    }
    if (snap.formats.length) {
      const fk = ensure('formats')
      fk.setMany(
        snap.formats.filter(([k]) => !fk.has(k)),
        origin,
      )
    }
    if (snap.styles.length) {
      const sk = ensure('styles')
      sk.setMany(
        snap.styles.filter(([k]) => !sk.has(k)),
        origin,
      )
    }
    if (snap.widths.length) {
      let w = s.get('colWidths')
      if (!(w instanceof Y.Map)) {
        w = new Y.Map()
        s.set('colWidths', w)
      }
      for (const [c, px] of snap.widths) if (!(w as Y.Map<number>).has(c)) (w as Y.Map<number>).set(c, px)
    }
  }, origin)
}

/** at（0 始まり）の前に count 個の行・列を入れる。 */
export function insertLines(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  at: number,
  count: number,
  origin: unknown,
): OpEntry | null {
  const ids = insertAxis(doc, sheetId, axis, at, count, undefined, origin)
  if (ids.length === 0) return null
  return {
    kind: 'op',
    sheetId,
    undo: () => {
      if (!ids.every((id) => isLive(doc, sheetId, axis, id))) return false
      // 入れた後に、だれかがその行・列に書いていたら（値・数の形・書式・幅）、取り消さない（ほかの人の書き込みを消さない。
      // レビュー 1往復めの中1）。入れた直後のまま空なら、消してよい。
      if (hasContent(doc, sheetId, axis, ids)) return false
      markGone(doc, sheetId, axis, ids, origin)
      return true
    },
    redo: () => {
      const m = axisMaps(doc, sheetId, axis)
      if (!m || !ids.every((id) => m.order.has(id) && m.gone.get(id) === true)) return false
      if (overAxis(doc, sheetId, axis, ids.length)) return false
      unmarkGone(doc, sheetId, axis, ids, null, origin)
      return true
    },
  }
}

/** at から count 個の行・列を消す（中のセルも）。 */
export function deleteLines(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  at: number,
  count: number,
  origin: unknown,
): OpEntry | null {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) return null
  const live = sv[axis].live
  const n = Math.min(count, live.length - at)
  // 最後の1行・1列は消さない（格子が描けなくなる）。
  if (n <= 0 || n >= live.length) return null
  const ids = live.slice(at, at + n)
  let snap = snapAxis(doc, sheetId, axis, ids)
  deleteAxis(doc, sheetId, axis, at, n, origin)
  return {
    kind: 'op',
    sheetId,
    undo: () => {
      const m = axisMaps(doc, sheetId, axis)
      if (!m || !ids.every((id) => m.order.has(id) && m.gone.get(id) === true)) return false
      if (overAxis(doc, sheetId, axis, ids.length)) return false
      unmarkGone(doc, sheetId, axis, ids, snap, origin)
      return true
    },
    redo: () => {
      if (!ids.every((id) => isLive(doc, sheetId, axis, id))) return false
      snap = snapAxis(doc, sheetId, axis, ids)
      markGone(doc, sheetId, axis, ids, origin)
      return true
    },
  }
}

/** from から count 個を、to（動かす前の並びでの位置。その前に置く）へ動かす。 */
export function moveLines(
  doc: Y.Doc,
  sheetId: string,
  axis: AxisName,
  from: number,
  count: number,
  to: number,
  origin: unknown,
): OpEntry | null {
  const sv = readBookView(doc).byId.get(sheetId)
  const m = axisMaps(doc, sheetId, axis)
  if (!sv || !m) return null
  const ids = sv[axis].live.slice(from, from + count)
  if (ids.length === 0 || (to >= from && to <= from + count)) return null
  const before = ids.map((id) => m.order.get(id)!)
  moveAxis(doc, sheetId, axis, from, count, to, undefined, origin)
  const after = ids.map((id) => m.order.get(id)!)
  const swap = (expect: string[], target: string[]) => {
    if (!ids.every((id, i) => m.order.get(id) === expect[i])) return false
    doc.transact(() => {
      ids.forEach((id, i) => {
        m.order.set(id, target[i]!)
      })
    }, origin)
    return true
  }
  return { kind: 'op', sheetId, undo: () => swap(after, before), redo: () => swap(before, after) }
}

/** 列の幅（列の位置の範囲。null は既定）。 */
export function setWidths(
  doc: Y.Doc,
  sheetId: string,
  cols: readonly number[],
  width: number | null,
  origin: unknown,
): OpEntry | null {
  const sv = readBookView(doc).byId.get(sheetId)
  if (!sv) return null
  const ids = cols.map((c) => sv.cols.live[c]).filter((x): x is string => !!x)
  const now = readColWidths(doc, sheetId)
  const before = ids.map((id) => now.get(id) ?? null)
  if (before.every((w) => w === width)) return null
  setColumnWidths(
    doc,
    sheetId,
    cols.map((col) => ({ col, width })),
    origin,
  )
  const put = (expect: (number | null)[], target: (number | null)[]) => {
    const cur = readColWidths(doc, sheetId)
    if (!ids.every((id, i) => (cur.get(id) ?? null) === expect[i])) return false
    const view = readBookView(doc).byId.get(sheetId)
    if (!view) return false
    const writes = ids.flatMap((id, i) => {
      const col = view.cols.index.get(id)
      return col === undefined ? [] : [{ col, width: target[i]! }]
    })
    setColumnWidths(doc, sheetId, writes, origin)
    return true
  }
  const after = ids.map(() => width)
  return { kind: 'op', sheetId, undo: () => put(after, before), redo: () => put(before, after) }
}

/** 使われていない「SheetN」の名前。 */
export function nextSheetName(doc: Y.Doc): string {
  const names = new Set(readBookView(doc).sheets.map((s) => s.name.toUpperCase()))
  for (let n = 1; ; n++) if (!names.has(`SHEET${n}`)) return `Sheet${n}`
}

/** シートを最後に足す。 */
export function addSheetOp(doc: Y.Doc, origin: unknown): { id: string; entry: OpEntry } {
  let id = ''
  doc.transact(() => {
    id = addSheet(doc, nextSheetName(doc))
  }, origin)
  return {
    id,
    entry: {
      kind: 'op',
      sheetId: id,
      undo: () => {
        if (sheetsGone(doc).get(id) === true || readBookView(doc).sheets.length < 2) return false
        deleteSheet(doc, id, origin)
        return true
      },
      redo: () => {
        if (sheetsGone(doc).get(id) !== true || overSheets(doc)) return false
        restoreSheet(doc, id, origin)
        return true
      },
    },
  }
}

/** シートを消す（最後の1枚は消さない。null）。中身は残る（版と取り消しで戻せる）。 */
export function deleteSheetOp(doc: Y.Doc, sheetId: string, origin: unknown): OpEntry | null {
  if (readBookView(doc).sheets.length < 2 || sheetsGone(doc).get(sheetId) === true) return null
  deleteSheet(doc, sheetId, origin)
  return {
    kind: 'op',
    sheetId,
    undo: () => {
      if (sheetsGone(doc).get(sheetId) !== true || overSheets(doc)) return false
      restoreSheet(doc, sheetId, origin)
      return true
    },
    redo: () => {
      if (sheetsGone(doc).get(sheetId) === true || readBookView(doc).sheets.length < 2) return false
      deleteSheet(doc, sheetId, origin)
      return true
    },
  }
}

export function renameSheetOp(doc: Y.Doc, sheetId: string, name: string, origin: unknown): OpEntry | null {
  const s = sheetMap(doc, sheetId)
  const before = s?.get('name')
  if (!s || typeof before !== 'string' || before === name) return null
  doc.transact(() => renameSheet(doc, sheetId, name), origin)
  const put = (expect: string, target: string) => {
    if (s.get('name') !== expect) return false
    doc.transact(() => renameSheet(doc, sheetId, target), origin)
    return true
  }
  return { kind: 'op', sheetId, undo: () => put(name, before), redo: () => put(before, name) }
}

export function moveSheetOp(doc: Y.Doc, sheetId: string, to: number, origin: unknown): OpEntry | null {
  const s = sheetMap(doc, sheetId)
  const view = readBookView(doc)
  const from = view.sheets.findIndex((x) => x.id === sheetId)
  if (!s || from < 0 || from === to || to < 0 || to >= view.sheets.length) return null
  const before = s.get('order') as string
  moveSheet(doc, sheetId, to, origin)
  const after = s.get('order') as string
  const put = (expect: string, target: string) => {
    if (s.get('order') !== expect) return false
    doc.transact(() => s.set('order', target), origin)
    return true
  }
  return { kind: 'op', sheetId, undo: () => put(after, before), redo: () => put(before, after) }
}
