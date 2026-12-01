// 行・列・シートの ID と、セルのキー（SPEC v07 S1）。部屋の検査（TS-2）が `isRowId` などで形を見る。
// ID は短くする（試作は `r`＋乱数6字＋数で、5万セルで 1セル約 64 B。キーの長さが大きさの主な理由だった。試作の 6章）。

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
/** 頭の1字（r 行、c 列、s シート）の後ろの乱数の字数。62^8 ≒ 2.2×10^14。 */
export const ID_RANDOM_CHARS = 8

export type IdKind = 'r' | 'c' | 's'

/** 乱数（0 以上 1 未満）を返す関数。テストで差し替える。既定は暗号の乱数。 */
export type Random = () => number

export const cryptoRandom: Random = () => {
  const a = new Uint32Array(1)
  crypto.getRandomValues(a)
  return a[0] / 2 ** 32
}

export function newId(kind: IdKind, random: Random = cryptoRandom): string {
  let s = kind
  for (let i = 0; i < ID_RANDOM_CHARS; i++) s += ALPHABET[Math.floor(random() * 62)]
  return s
}

const ID_RE = { r: /^r[0-9A-Za-z]{8}$/, c: /^c[0-9A-Za-z]{8}$/, s: /^s[0-9A-Za-z]{8}$/ } as const

export const isRowId = (v: unknown): v is string => typeof v === 'string' && ID_RE.r.test(v)
export const isColId = (v: unknown): v is string => typeof v === 'string' && ID_RE.c.test(v)
export const isSheetId = (v: unknown): v is string => typeof v === 'string' && ID_RE.s.test(v)

/** セルのキー（`行ID:列ID`）。 */
export function cellKey(rowId: string, colId: string): string {
  return `${rowId}:${colId}`
}

/** セルのキーを分ける。形が違えば null。 */
export function parseCellKey(key: unknown): { rowId: string; colId: string } | null {
  if (typeof key !== 'string' || key.length !== 19 || key[9] !== ':') return null
  const rowId = key.slice(0, 9)
  const colId = key.slice(10)
  return isRowId(rowId) && isColId(colId) ? { rowId, colId } : null
}
