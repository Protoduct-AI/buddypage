// シートの下見（SPEC_thumbs_v01 4.2・5.3）: 最初のシートの左上、6 列 × 8 行。文字は左、数は右。数式のセルは印だけ（値は入れない）。
//
// 読むのは並びの最初のシートの、生きた行・列の先頭 8 × 6 のセルだけ（`readSheetState` は全部のセルを A1 に直すので使わず、同じ下の
// 関数 `readBookView`・`cellsKv` で、そのセルだけを引く。消した行・列・シートは入らない＝同じ決まり）。

import { PREVIEW_LIMITS, type Preview, type SheetCell, previewText, PREVIEW_VERSION } from '@app/shared/preview'
import { cellKey, cellsKv, isCellRecord, readBookView, sheetsMap } from '@app/sheet'
import type * as Y from 'yjs'
import { ROOTS } from '../../sheet/check'

function cellOf(rec: unknown): SheetCell {
  if (!isCellRecord(rec)) return {}
  if ('f' in rec) return { f: true }
  const v = (rec as { v: unknown }).v
  if (typeof v === 'number') {
    const s = previewText(String(v), PREVIEW_LIMITS.sheetChars)
    return s ? { s, n: true } : {}
  }
  if (typeof v === 'boolean') return { s: v ? 'TRUE' : 'FALSE' }
  const s = previewText(v, PREVIEW_LIMITS.sheetChars)
  return s ? { s } : {}
}

export function sheetPreview(doc: Y.Doc): Preview | null {
  // 根を作らない。
  if (!doc.share.has(ROOTS.sheets)) return null
  if (sheetsMap(doc).size === 0) return null
  const view = readBookView(doc)
  const first = view.sheets[0]
  if (!first) return null
  const kv = cellsKv(doc, first.id)
  const rowIds = first.rows.live.slice(0, PREVIEW_LIMITS.sheetRows)
  const colIds = first.cols.live.slice(0, PREVIEW_LIMITS.sheetCols)
  let filled = false
  const rows: SheetCell[][] = rowIds.map((r) =>
    colIds.map((c) => {
      const cell = cellOf(kv.get(cellKey(r, c)))
      if (cell.s || cell.f) filled = true
      return cell
    }),
  )
  if (!filled) return null
  // 下の空の行と、右の空の列は落とす（紙の上に、中身のある所だけを描く）。
  while (rows.length > 0 && (rows.at(-1) as SheetCell[]).every((c) => !c.s && !c.f)) rows.pop()
  let width = 0
  for (const row of rows)
    for (let i = 0; i < row.length; i++) if (row[i]?.s || row[i]?.f) width = Math.max(width, i + 1)
  return { v: PREVIEW_VERSION, kind: 'sheet', rows: rows.map((r) => r.slice(0, width)) }
}
