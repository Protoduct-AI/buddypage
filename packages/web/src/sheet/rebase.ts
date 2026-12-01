// シートの当て直し（「軽くする」TC-2。TS-2c。lib/rebase.ts の種類ごとの所）。単位は**セル**（v07 6.5）。
//   - セルの値・数の形・書式は、別々のキー（`c|cells|<シート>|<行:列>`、`c|formats|…`、`c|styles|…`）。手元の今の値を、新しい
//     世代の文書に書く（無ければ消す）。新しい文書の値と同じなら書かない。
//   - **行・列の出し入れ、シートの足す・消す・名前、列の幅は、当て直さずに捨てて、数を知らせる**（v07 6.5「行・列の出し入れは、
//     当て直さずに捨てて、そう知らせる」）。キーは `x|…`。出し入れした行・列のセルも捨てる（行を消した時にセルも消すので、
//     セルの消しだけを当て直すと、残った行が空になる）。
//   - 新しい文書に無い（消えた）シート・行・列のセル、参照の先が新しい文書に無い式も、捨てて数える（部屋が断ると、
//     当て直しの全部が断られるため）。
import {
  cellsKv,
  formatsKv,
  parseCellKey,
  readBookView,
  type StoredRef,
  sheetsMap,
  stylesKv,
} from '@app/sheet'
import type { YKV } from '@app/ykv'
import * as Y from 'yjs'
import { changedItems, entryKeys, parentOf, placeOf, type RebaseAdapter, rootName, sameValue } from '@/lib/rebase'
import type { YType } from '@/lib/rebase'

const CELL_FIELDS = ['cells', 'formats', 'styles'] as const
type CellField = (typeof CELL_FIELDS)[number]
const isCellField = (v: string | null): v is CellField => (CELL_FIELDS as readonly (string | null)[]).includes(v)
/** 行・列の並びのマップ（ここが変わったら、その行・列のセルは当て直さない）。 */
const AXIS_FIELDS = new Set(['rows', 'cols', 'rowsGone', 'colsGone'])

/** 型が、シート（根 `sheets` の値の Y.Map）なら、その ID。 */
function sheetIdOf(doc: Y.Doc, type: YType | null): string | null {
  if (!(type instanceof Y.Map)) return null
  const place = placeOf(type)
  if (!place?.sub || rootName(doc, place.parent) !== 'sheets') return null
  return place.sub
}

/** 項目1つから、当て直しのキー。 */
function keysOf(doc: Y.Doc, item: Y.Item): string[] {
  const parent = parentOf(item)
  if (!parent) return []
  const root = rootName(doc, parent)
  if (root === 'sheets' || root === 'sheetsGone' || root === 'book')
    return item.parentSub ? [`x|${root}|${item.parentSub}`] : []
  if (root !== null) return [] // 計算できない式の印など（人の編集ではない）
  // シートの中身（名前・順の印・入れ物）。
  const sheet = sheetIdOf(doc, parent)
  if (sheet !== null) return item.parentSub ? [`x|sheet|${sheet}|${item.parentSub}`] : []
  const place = placeOf(parent)
  const sheetId = place ? sheetIdOf(doc, place.parent) : null
  if (!place || sheetId === null) return []
  if (parent instanceof Y.Array && isCellField(place.sub))
    return entryKeys(item).map((k) => `c|${place.sub}|${sheetId}|${k}`)
  if (parent instanceof Y.Map && place.sub && item.parentSub) return [`x|${place.sub}|${sheetId}|${item.parentSub}`]
  return []
}

function kvOf(doc: Y.Doc, field: CellField, sheetId: string): YKV<unknown> | null {
  const s = sheetsMap(doc).get(sheetId)
  if (!(s instanceof Y.Map)) return null
  if (field === 'cells') return s.get('cells') instanceof Y.Array ? (cellsKv(doc, sheetId) as YKV<unknown>) : null
  return field === 'formats' ? (formatsKv(doc, sheetId) as YKV<unknown> | null) : (stylesKv(doc, sheetId) as YKV<unknown> | null)
}

/** 式の参照の先（シート・行・列の ID）が、文書にあるか（消した印つきでもよい。部屋の検査と同じ）。 */
function refsExist(doc: Y.Doc, sheetId: string, rec: unknown): boolean {
  if (rec === null || typeof rec !== 'object' || !('refs' in rec)) return true
  const refs = (rec as { refs: unknown }).refs
  if (!Array.isArray(refs)) return false
  for (const r of refs as StoredRef[]) {
    const target = sheetsMap(doc).get(r.s ?? sheetId)
    if (!(target instanceof Y.Map)) return false
    const rows = target.get('rows')
    const cols = target.get('cols')
    if (!(rows instanceof Y.Map) || !(cols instanceof Y.Map)) return false
    for (const end of r.b ? [r.a, r.b] : [r.a]) {
      if (end?.r && !rows.has(end.r)) return false
      if (end?.c && !cols.has(end.c)) return false
    }
  }
  return true
}

export const sheetRebase: RebaseAdapter = {
  touched(tr) {
    const out = new Set<string>()
    const { added, deleted } = changedItems(tr)
    for (const item of [...added, ...deleted]) for (const k of keysOf(tr.doc, item)) out.add(k)
    return out
  },
  apply(from, to, keys, origin) {
    // 出し入れした行・列（そのセルは当て直さない）。
    const axisTouched = new Set<string>()
    let dropped = 0
    for (const key of keys) {
      if (!key.startsWith('x|')) continue
      dropped++
      const [, field, , id] = key.split('|')
      if (field && AXIS_FIELDS.has(field) && id) axisTouched.add(id)
    }
    const view = readBookView(to)
    const sets = new Map<YKV<unknown>, [string, unknown][]>()
    const dels = new Map<YKV<unknown>, string[]>()
    let reapplied = 0
    for (const key of keys) {
      if (!key.startsWith('c|')) continue
      const [, field, sheetId, cell] = key.split('|') as [string, string, string, string]
      if (!isCellField(field)) continue
      const at = parseCellKey(cell)
      const sv = view.byId.get(sheetId)
      if (!at || !sv || axisTouched.has(at.rowId) || axisTouched.has(at.colId)) {
        dropped++
        continue
      }
      if (!sv.rows.index.has(at.rowId) || !sv.cols.index.has(at.colId)) {
        dropped++
        continue
      }
      const mineKv = kvOf(from, field, sheetId)
      const theirKv = kvOf(to, field, sheetId)
      if (!theirKv) {
        dropped++
        continue
      }
      const mine = mineKv?.get(cell)
      const theirs = theirKv.get(cell)
      if (sameValue(mine, theirs)) continue
      if (mine === undefined) {
        if (theirs === undefined) continue
        const list = dels.get(theirKv) ?? []
        list.push(cell)
        dels.set(theirKv, list)
      } else {
        if (field === 'cells' && !refsExist(to, sheetId, mine)) {
          dropped++
          continue
        }
        const list = sets.get(theirKv) ?? []
        list.push([cell, JSON.parse(JSON.stringify(mine)) as unknown])
        sets.set(theirKv, list)
      }
      reapplied++
    }
    if (sets.size > 0 || dels.size > 0) {
      to.transact(() => {
        for (const [kv, list] of dels) kv.deleteMany(list, origin)
        for (const [kv, list] of sets) kv.setMany(list, origin)
      }, origin)
    }
    return { reapplied, dropped }
  },
}
