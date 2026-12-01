// 「計算できない式」の印（SPEC v07 S22。TS-2 で置き場と形を決めた）。
//
//   doc.getArray('crashMarks')   `@app/ykv` の形。キー = セルの ID（`シートID|行ID:列ID`。a1book.ts の `A1Cell.id`）、
//                                値 = `CrashMark`（式の指紋 `crashMark(cell)`、だれが付けたか、時刻）
//
// - 印の付いたセルは、指紋が今の式と同じ間だけ効く（`knownCrashPositions`）。式が書き換わると、効かなくなる。
// - 書けるのは、本体（計算の Worker の結果。部屋が作る更新で `by: 'server'`）と、編集の人の画面（`by: 'person'`、`user` は
//   その人の ID）。部屋が確かめる（`packages/api/src/sheet/`）: 人の更新は `server` を名乗れず、`user` は送った人と同じ。
// - 編集の人は、印を外せる（キーの生きた項目を消す。ほかの人の良い式に、わざと付けられた印の直し）。
// - 数は `MAX_CRASH_MARKS` まで（生きた項目の数で数える）。
// このファイルは IronCalc を読み込まない。

import { YKV } from '@app/ykv'
import type * as Y from 'yjs'
import { isColId, isRowId, isSheetId } from './ids'

export const CRASH_MARKS_KEY = 'crashMarks'
/** 印の数の上限（仮の値。S22）。 */
export const MAX_CRASH_MARKS = 200
/** 利用者の ID の字数の上限（形は見ない。部屋が送った人と同じかを見る）。 */
const MAX_USER_ID_CHARS = 128

export interface CrashMark {
  /** `crashMark(cell)`（FNV-1a 32 ビット、16 進 8 字）。 */
  mark: string
  by: 'person' | 'server'
  /** `by: 'person'` のとき、付けた人の ID。 */
  user?: string
  /** 付けた時刻（ミリ秒）。 */
  at: number
}

/** セルの ID（`シートID|行ID:列ID`）。 */
export const crashMarkKey = (sheetId: string, rowId: string, colId: string) => `${sheetId}|${rowId}:${colId}`

/** セルの ID を分ける。形が違えば null。 */
export function parseCrashMarkKey(key: unknown): { sheetId: string; rowId: string; colId: string } | null {
  if (typeof key !== 'string' || key.length !== 29 || key[9] !== '|' || key[19] !== ':') return null
  const sheetId = key.slice(0, 9)
  const rowId = key.slice(10, 19)
  const colId = key.slice(20)
  return isSheetId(sheetId) && isRowId(rowId) && isColId(colId) ? { sheetId, rowId, colId } : null
}

/** 印の値の形か（ふつうのオブジェクトで、知っている項目だけ）。 */
export function isCrashMark(v: unknown): v is CrashMark {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const proto = Object.getPrototypeOf(v)
  if (proto !== Object.prototype && proto !== null) return false
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o)) if (!['mark', 'by', 'user', 'at'].includes(k)) return false
  if (typeof o.mark !== 'string' || !/^[0-9a-f]{8}$/.test(o.mark)) return false
  if (typeof o.at !== 'number' || !Number.isSafeInteger(o.at) || o.at < 0) return false
  if (o.by === 'server') return o.user === undefined
  if (o.by !== 'person') return false
  return typeof o.user === 'string' && o.user.length > 0 && o.user.length <= MAX_USER_ID_CHARS
}

/** 印の `YKV`（無ければ根を作る）。 */
export const crashMarksKv = (doc: Y.Doc): YKV<CrashMark> => YKV.root<CrashMark>(doc, CRASH_MARKS_KEY)

/** 部屋に残った印（セルの ID → 指紋）。形の合わない値は読み飛ばす。根を作らない。 */
export function readCrashMarks(doc: Y.Doc): Map<string, string> {
  const out = new Map<string, string>()
  if (!doc.share.has(CRASH_MARKS_KEY)) return out
  for (const [key, v] of crashMarksKv(doc).entries()) {
    if (parseCrashMarkKey(key) && isCrashMark(v)) out.set(key, v.mark)
  }
  return out
}

/** 印を付ける（画面・部屋）。 */
export function setCrashMarks(doc: Y.Doc, marks: Iterable<readonly [string, CrashMark]>, origin?: unknown): void {
  crashMarksKv(doc).setMany(
    [...marks].map(([k, v]) => [k, { ...v }] as const),
    origin,
  )
}

/** 印を外す（編集の人の「印を外して、計算し直す」）。 */
export function clearCrashMarks(doc: Y.Doc, keys: Iterable<string>, origin?: unknown): void {
  if (!doc.share.has(CRASH_MARKS_KEY)) return
  crashMarksKv(doc).deleteMany(keys, origin)
}
