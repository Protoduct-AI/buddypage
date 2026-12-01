// シートへの更新を、当てる前に、項目（Yjs の Item）1つずつ確かめる（TS-2。SPEC v07 6章 S1・S6・S20・S22・S25、6.2）。
//
// 持ち方（`@app/sheet` の yjs.ts・marks.ts）:
//   根 book         timezone → 時間帯の名前
//   根 sheets       シートの ID → Y.Map { name, order, rows: Y.Map, cols: Y.Map, rowsGone: Y.Map, colsGone: Y.Map,
//                                         cells: Y.Array（`@app/ykv`）, formats: Y.Array（`@app/ykv`）,
//                                         styles: Y.Array（`@app/ykv`。TS-5）, colWidths: Y.Map（列の ID → 幅。TS-5） }
//   根 sheetsGone   シートの ID → true
//   根 crashMarks   Y.Array（`@app/ykv`。セルの ID → 計算できない式の印）
//
// **何を見るか**（ボードの board/check.ts と同じ決め方で、項目ごとに入る場所を求める。入れ子の型があるので、型の役割を、根から
// たどって決める）:
//   1. 中身の種類は、ふつうの値（ContentAny）、消した印（ContentDeleted）、型（ContentType の Y.Map・Y.Array）だけ。
//   2. 入る場所（入れ物の役割と、マップのキー）ごとに、置けるものを決める（`checkPlaced`）。型を置けるのは、`sheets` のシートの
//      ID と、シートのマップの rows・cols・rowsGone・colsGone・colWidths（Y.Map）・cells・formats・styles（Y.Array）だけ。
//      ほかの入れ子は断る。
//   3. 値の形: 時間帯（IANA）、シートの名前（`isValidSheetName`）、順の印（`isOrderKey`）、行・列の ID、消した印（true）、
//      セル（`isCellRecord`。式は `checkStoredFormula`＝S6 の名前と形、S9 の1つめ）、数の形（`parseNumFmtCode`）、書式
//      （`parseStyleCode`。TS-5）、列の幅（`isColWidth`。キーは列の ID）、印（`isCrashMark`）。
//      配列の項目は `{ key, val }` だけで、キーはセルのキー（`行ID:列ID`）か、印のキー（`シートID|行ID:列ID`）。
//   4. **1つの更新が、自分で同じキーの生きた項目を2つ以上足す**なら断る（v07 6.2 の1 の (b)。入れ物ごとに数える）。
//   5. 人の更新に、サーバー用のクライアント番号（`SHEET_SERVER_CLIENT`）の項目があれば断る。
//   6. **入れ物を入れ替えさせない・消させない**: 今あるシート・行と列のマップ・セルの配列などの型を、別の型で上書きする項目と、
//      人の更新がそれを消す印を断る（入れ替えると、ほかの人の行・列の ID とセルが、まとめて見えなくなる）。
//   7. **シートの部屋では「キーを消させない」（ボードの決まり）を外す**（v07 6.8 の TS-2 の足し）: セルを空にする、印を外す、
//      消した行・列・シートを戻す（消した印を消す）、は正しい書き込み。ただし、名前・順の印・行と列の順の印は、上書きはできるが、
//      消すだけ（値が無くなる）はさせない（当てた後の写しで、まだ値があるかを見る）。
//   8. 当てた後の写し（probe）で: 上限（セル・数の形・書式はブック全体の生きた項目の数、行・列はシートごとの生きた数、シートの数、
//      印の数）、式の参照の先（シート・行・列の ID）がブックにあること（S20 の「無い行・列を指す式は、部屋では断る」）、列の幅のキーが
//      そのシートの列にあること（消した列でもよい。同時に列を消す人がいても、幅を書いた人を止めない。片づけで消す）。
//   9. 印（S22）: 人の更新は `by: 'person'` で、`user` は送った人と同じ。`server` を名乗れるのは部屋が作る更新だけ。
// **結果は3通り**（文書・ボードと同じ）: 断る、保留（場所が分からない。当てた後に確かめる）、通す。

import {
  CRASH_MARKS_KEY,
  type CellRecord,
  type FormulaCell,
  isCellRecord,
  isColId,
  isCrashMark,
  isOrderKey,
  isRowId,
  isSheetId,
  isValidSheetName,
  isColWidth,
  isValidTimezone,
  MAX_CELLS,
  MAX_COLS,
  MAX_CRASH_MARKS,
  MAX_ROWS,
  MAX_SHEETS,
  MAX_STYLES,
  parseCellKey,
  parseCrashMarkKey,
  parseNumFmtCode,
  parseStyleCode,
} from '@app/sheet'
import { YKV } from '@app/ykv'
import * as Y from 'yjs'
import type { ClockRange } from '../room/held-rollback'

export type SheetSource = 'person' | 'room'

/** サーバーが作るシートの更新（復元、複製の始まり、TS-3 の書き込み）に使うクライアント番号（ボードと同じ考え）。 */
export const SHEET_SERVER_CLIENT = 1

/** 上限（`@app/sheet` の limits.ts・marks.ts。部屋の数字 tuning で変えられる）。 */
export interface SheetLimits {
  cells: number
  formats: number
  styles: number
  rows: number
  cols: number
  sheets: number
  marks: number
}

export const SHEET_LIMITS: SheetLimits = {
  cells: MAX_CELLS,
  formats: MAX_CELLS,
  styles: MAX_STYLES,
  rows: MAX_ROWS,
  cols: MAX_COLS,
  sheets: MAX_SHEETS,
  marks: MAX_CRASH_MARKS,
}

// Yjs の中身の種類の番号（`content.getRef()`）。
const REF = { deleted: 1, json: 2, binary: 3, string: 4, embed: 5, format: 6, type: 7, any: 8, doc: 9 } as const

export const ROOTS = { book: 'book', sheets: 'sheets', sheetsGone: 'sheetsGone', marks: CRASH_MARKS_KEY } as const
const AXIS_KEYS = ['rows', 'cols'] as const
const GONE_KEYS = { rowsGone: 'rows', colsGone: 'cols' } as const
const KV_KEYS = ['cells', 'formats', 'styles'] as const
/** 列の幅のマップのキー（TS-5）。 */
const WIDTHS_KEY = 'colWidths'
export type AxisName = (typeof AXIS_KEYS)[number]
export type KvName = (typeof KV_KEYS)[number]

/** 入れ物（型）の役割。 */
export type Role =
  | { t: 'book' }
  | { t: 'sheets' }
  | { t: 'sheetsGone' }
  | { t: 'marks' }
  | { t: 'sheet'; sheet: string }
  | { t: 'axis'; sheet: string; axis: AxisName }
  | { t: 'gone'; sheet: string; axis: AxisName }
  | { t: 'kv'; sheet: string; which: KvName }
  | { t: 'widths'; sheet: string }
  | { t: 'bad'; rule: string }

export type Place = { role: Role; key: string | null } | 'gc' | 'unknown'

const BAD_ROOT: Role = { t: 'bad', rule: 'sheet.unknown-root' }
const BAD_NESTED: Role = { t: 'bad', rule: 'sheet.nested' }
/** 入れ子の深さの上限（根 → シート → 行・列・セル。悪い更新の深い入れ子で、呼び出しが深くならないように）。 */
const MAX_DEPTH = 4

export function rootRole(name: string): Role {
  switch (name) {
    case ROOTS.book:
      return { t: 'book' }
    case ROOTS.sheets:
      return { t: 'sheets' }
    case ROOTS.sheetsGone:
      return { t: 'sheetsGone' }
    case ROOTS.marks:
      return { t: 'marks' }
    default:
      return BAD_ROOT
  }
}

const isPlainMap = (t: unknown) => t instanceof Y.Map && !(t instanceof Y.XmlHook)
const isPlainArray = (t: unknown) => t instanceof Y.Array

/** 入れ物の中に置いた型の役割。 */
export function childRole(parent: Role, key: string | null, type: unknown): Role {
  if (parent.t === 'bad') return parent
  if (key === null) return BAD_NESTED
  if (parent.t === 'sheets') return isSheetId(key) && isPlainMap(type) ? { t: 'sheet', sheet: key } : BAD_NESTED
  if (parent.t !== 'sheet') return BAD_NESTED
  if ((AXIS_KEYS as readonly string[]).includes(key))
    return isPlainMap(type) ? { t: 'axis', sheet: parent.sheet, axis: key as AxisName } : BAD_NESTED
  if (key in GONE_KEYS)
    return isPlainMap(type)
      ? { t: 'gone', sheet: parent.sheet, axis: GONE_KEYS[key as keyof typeof GONE_KEYS] }
      : BAD_NESTED
  if ((KV_KEYS as readonly string[]).includes(key))
    return isPlainArray(type) ? { t: 'kv', sheet: parent.sheet, which: key as KvName } : BAD_NESTED
  if (key === WIDTHS_KEY) return isPlainMap(type) ? { t: 'widths', sheet: parent.sheet } : BAD_NESTED
  return BAD_NESTED
}

/** 部屋の文書の型の役割（根までたどる）。 */
export function docTypeRole(doc: Y.Doc, type: Y.AbstractType<unknown>, cache?: Map<unknown, Role>): Role {
  const known = cache?.get(type)
  if (known) return known
  const chain: Y.AbstractType<unknown>[] = []
  let t: Y.AbstractType<unknown> = type
  let role: Role | null = null
  for (let depth = 0; ; depth++) {
    const c = cache?.get(t)
    if (c) {
      role = c
      break
    }
    if (t._item === null) {
      let name: string | null = null
      for (const [n, r] of doc.share) if (r === t) name = n
      role = name === null ? BAD_ROOT : rootRole(name)
      break
    }
    if (depth > MAX_DEPTH) {
      role = BAD_NESTED
      break
    }
    chain.push(t)
    const up = t._item.parent as unknown
    if (!(up instanceof Y.AbstractType)) {
      role = BAD_NESTED
      break
    }
    t = up
  }
  if (t._item === null) cache?.set(t, role)
  for (let i = chain.length - 1; i >= 0; i--) {
    const c = chain[i]!
    role = childRole(role, c._item!.parentSub, c)
    cache?.set(c, role)
  }
  return role
}

/** 入れ物を置くキー（シートの ID、シートの入れ物のキー）か。 */
export function isContainerSlot(role: Role, key: string | null): boolean {
  if (key === null) return false
  if (role.t === 'sheets') return true
  return (
    role.t === 'sheet' &&
    ['rows', 'cols', 'rowsGone', 'colsGone', 'cells', 'formats', 'styles', WIDTHS_KEY].includes(key)
  )
}

/** 上書きはできるが、消すだけはさせないキー（名前・順の印・行と列の順の印）。 */
function isKeptSlot(role: Role, key: string | null): boolean {
  if (key === null) return false
  if (role.t === 'axis') return true
  return role.t === 'sheet' && (key === 'name' || key === 'order')
}

const fail = (rule: string) => rule

/** 配列の1項目の形（`{ key, val }` だけ。ふつうのオブジェクト）。 */
function entryShape(entry: unknown): { key: unknown; val: unknown } | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null
  const proto = Object.getPrototypeOf(entry)
  if (proto !== Object.prototype && proto !== null) return null
  const keys = Object.keys(entry)
  if (keys.length !== 2 || !Object.hasOwn(entry, 'key') || !Object.hasOwn(entry, 'val')) return null
  return entry as { key: unknown; val: unknown }
}

export interface PlaceContext {
  source: SheetSource
  /** 人の更新を送った人（印の `user` と照らす）。 */
  actor?: string | undefined
}

/** 配列（セル・数の形・印）の1つの値を確かめる。 */
export function checkKvValue(role: Role, value: unknown, ctx: PlaceContext): string | null {
  const e = entryShape(value)
  if (!e) return fail('sheet.bad-entry')
  if (role.t === 'marks') {
    if (!parseCrashMarkKey(e.key)) return fail('sheet.bad-key')
    if (!isCrashMark(e.val)) return fail('sheet.bad-mark')
    if (ctx.source === 'person' && (e.val.by !== 'person' || e.val.user !== ctx.actor)) return fail('sheet.mark-author')
    return null
  }
  if (role.t !== 'kv') return fail('sheet.bad-place')
  if (!parseCellKey(e.key)) return fail('sheet.bad-key')
  if (role.which === 'cells') return isCellRecord(e.val) ? null : fail('sheet.bad-cell')
  if (role.which === 'styles') return parseStyleCode(e.val) !== null ? null : fail('sheet.bad-style')
  return typeof e.val === 'string' && parseNumFmtCode(e.val) !== null ? null : fail('sheet.bad-format')
}

/** マップの1つの値を確かめる（型でない値）。 */
function checkMapValue(role: Role, key: string, value: unknown): string | null {
  switch (role.t) {
    case 'book':
      return key === 'timezone' && isValidTimezone(value) ? null : fail('sheet.bad-book')
    case 'sheetsGone':
      return isSheetId(key) && value === true ? null : fail('sheet.bad-gone')
    case 'sheet':
      if (key === 'name') return isValidSheetName(value) ? null : fail('sheet.bad-name')
      if (key === 'order') return isOrderKey(value) ? null : fail('sheet.bad-order')
      return fail('sheet.bad-sheet-key')
    case 'axis':
      if (!(role.axis === 'rows' ? isRowId(key) : isColId(key))) return fail('sheet.bad-id')
      return isOrderKey(value) ? null : fail('sheet.bad-order')
    case 'gone':
      if (!(role.axis === 'rows' ? isRowId(key) : isColId(key))) return fail('sheet.bad-id')
      return value === true ? null : fail('sheet.bad-gone')
    case 'widths':
      if (!isColId(key)) return fail('sheet.bad-id')
      return isColWidth(value) ? null : fail('sheet.bad-width')
    default:
      return fail('sheet.bad-place')
  }
}

/**
 * 1つの項目の中身を、求めた場所で確かめる（当てる前と、保留の確かめの両方で使う）。`values` を渡せば、ふつうの値はそれだけを
 * 見る（保留の確かめで、まとめられた項目の範囲の中の値だけを見る）。
 */
export function checkPlaced(
  content: Y.Item['content'],
  place: { role: Role; key: string | null },
  ctx: PlaceContext,
  values?: readonly unknown[],
): string | null {
  const ref = content.getRef()
  if (ref === REF.deleted) return null
  if (ref !== REF.any && ref !== REF.type) return fail('sheet.content-type')
  const { role, key } = place
  if (role.t === 'bad') return role.rule
  if (ref === REF.type) {
    if (!isContainerSlot(role, key)) return fail('sheet.nested')
    const r = childRole(role, key, (content as Y.ContentType).type)
    return r.t === 'bad' ? r.rule : null
  }
  const arr = values ?? (content as Y.ContentAny).arr
  if (role.t === 'kv' || role.t === 'marks') {
    if (key !== null) return fail('sheet.bad-place')
    for (const v of arr) {
      const rule = checkKvValue(role, v, ctx)
      if (rule) return rule
    }
    return null
  }
  if (key === null) return fail('sheet.bad-place')
  if (role.t === 'sheets' || isContainerSlot(role, key)) return fail('sheet.bad-sheet-key')
  for (const v of arr) {
    const rule = checkMapValue(role, key, v)
    if (rule) return rule
  }
  return null
}

/** 文書にある構造（無い・まだ届いていない番号なら null）。 */
export function docStruct(doc: Y.Doc, id: Y.ID): Y.Item | Y.GC | null {
  if (id.clock >= Y.getState(doc.store, id.client)) return null
  try {
    return Y.getItem(doc.store, id) as unknown as Y.Item | Y.GC
  } catch {
    return null
  }
}

/** 消す印を、利用者ごとに、重ならない [始め, 終わり) の並びにまとめる。 */
export function mergeDeleteSet(ds: Map<number, { clock: number; len: number }[]>): Map<number, [number, number][]> {
  const out = new Map<number, [number, number][]>()
  for (const [client, ranges] of ds) {
    const sorted = ranges
      .filter((r) => r.len > 0)
      .map((r): [number, number] => [r.clock, r.clock + r.len])
      .sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const r of sorted) {
      const last = merged[merged.length - 1]
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
      else merged.push(r)
    }
    out.set(client, merged)
  }
  return out
}

function inRanges(merged: Map<number, [number, number][]>, client: number, clock: number): boolean {
  const list = merged.get(client)
  if (!list) return false
  let lo = 0
  let hi = list.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = list[mid]!
    if (clock < r[0]) hi = mid - 1
    else if (clock >= r[1]) lo = mid + 1
    else return true
  }
  return false
}

/** 当てた後の写しで、名前と ID で引く場所（入れ物の型は写しでは別の物なので、道で覚える）。 */
export type SlotPath =
  | { at: 'sheet'; sheet: string; key: string }
  | { at: 'axis'; sheet: string; axis: AxisName; key: string }

export interface SheetScan {
  reject: string | null
  /** 確かめられない項目の番号の範囲（利用者ごと。両端を含む）。 */
  unresolved: Map<number, { from: number; to: number }>
  /** 当てた後の写しで、値が残っているかを見る場所（消すだけはさせないキー）。 */
  keep: SlotPath[]
  /** 書いた式（当てた後の写しで、参照の先があるかを見る）。 */
  formulas: { sheet: string; cell: FormulaCell }[]
  /** 数を増やすかもしれない（当てた後の写しで、上限を数える）。 */
  grows: { cells: boolean; formats: boolean; styles: boolean; marks: boolean; sheets: boolean; axes: Set<string> }
  /** 書いた列の幅（当てた後の写しで、そのシートに列があるかを見る）。 */
  widths: { sheet: string; col: string }[]
  /** 部屋が待たせている項目があるときの、今の構造（当てた後の写しで、全部残っているかを見る）。 */
  landing?: Structure | null
}

const emptyGrows = () => ({
  cells: false,
  formats: false,
  styles: false,
  marks: false,
  sheets: false,
  axes: new Set<string>(),
})

/** 道から、写しの値を読む（無ければ undefined）。 */
export function readSlot(doc: Y.Doc, p: SlotPath): unknown {
  const sheet = doc.share.has(ROOTS.sheets) ? doc.getMap<unknown>(ROOTS.sheets).get(p.sheet) : undefined
  if (!(sheet instanceof Y.Map)) return undefined
  if (p.at === 'sheet') return sheet.get(p.key)
  const axis = sheet.get(p.axis)
  return axis instanceof Y.Map ? axis.get(p.key) : undefined
}

function slotPath(role: Role, key: string): SlotPath | null {
  if (role.t === 'sheet') return { at: 'sheet', sheet: role.sheet, key }
  if (role.t === 'axis') return { at: 'axis', sheet: role.sheet, axis: role.axis, key }
  return null
}

/** 入れ物のキーに、今、生きた型の項目があるか（文書の型の `_map`）。 */
function liveSlotItem(type: Y.Map<unknown>, key: string): Y.Item | null {
  const it = type._map.get(key)
  return it && !it.deleted ? it : null
}

/** 役割から、部屋の文書の入れ物の型（無ければ null。根を作らない）。 */
function docContainer(doc: Y.Doc, role: Role): Y.Map<unknown> | null {
  const root = (name: string) => (doc.share.has(name) ? doc.getMap<unknown>(name) : null)
  switch (role.t) {
    case 'book':
      return root(ROOTS.book)
    case 'sheets':
      return root(ROOTS.sheets)
    case 'sheetsGone':
      return root(ROOTS.sheetsGone)
    case 'sheet':
    case 'axis':
    case 'gone':
    case 'widths': {
      const s = root(ROOTS.sheets)?.get(role.sheet)
      if (!(s instanceof Y.Map)) return null
      if (role.t === 'sheet') return s
      const m = s.get(role.t === 'widths' ? WIDTHS_KEY : role.t === 'axis' ? role.axis : `${role.axis}Gone`)
      return m instanceof Y.Map ? m : null
    }
    default:
      return null
  }
}

/**
 * 更新を、当てる前に確かめる（部屋の文書は読むだけ。根も作らない）。
 */
export function scanSheetUpdate(
  decoded: { structs: unknown[]; ds: { clients: Map<number, { clock: number; len: number }[]> } },
  doc: Y.Doc,
  ctx: PlaceContext,
): SheetScan {
  const unresolved = new Map<number, { from: number; to: number }>()
  const grows = emptyGrows()
  const keep: SlotPath[] = []
  const formulas: SheetScan['formulas'] = []
  const widths: SheetScan['widths'] = []
  const failWith = (rule: string): SheetScan => ({ reject: rule, unresolved, keep, formulas, grows, widths })
  const items: Y.Item[] = []
  for (const s of decoded.structs) {
    const struct = s as Y.Item | Y.GC
    if (ctx.source === 'person' && struct.id?.client === SHEET_SERVER_CLIENT) return failWith('sheet.server-client')
    if (s instanceof Y.Item) items.push(s)
  }
  const byClient = new Map<number, Y.Item[]>()
  for (const it of items) {
    const list = byClient.get(it.id.client)
    if (list) list.push(it)
    else byClient.set(it.id.client, [it])
  }
  for (const list of byClient.values()) list.sort((a, b) => a.id.clock - b.id.clock)
  const inUpdate = (id: Y.ID): Y.Item | null => {
    const list = byClient.get(id.client)
    if (!list) return null
    let lo = 0
    let hi = list.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const it = list[mid]!
      if (id.clock < it.id.clock) hi = mid - 1
      else if (id.clock >= it.id.clock + it.length) lo = mid + 1
      else return it
    }
    return null
  }
  const isGcNeighbor = (id: Y.ID | null): boolean => {
    if (id === null || inUpdate(id)) return false
    return docStruct(doc, id) instanceof Y.GC
  }
  const roleCache = new Map<unknown, Role>()
  const places = new Map<Y.Item, Place>()
  const resolving = new Set<Y.Item>()

  /** 更新の中の型の項目の、型の役割（その項目の場所から）。 */
  const localTypeRole = (owner: Y.Item, depth: number): Role | 'gc' | 'unknown' => {
    if (!(owner.content instanceof Y.ContentType)) return 'gc'
    if (depth > MAX_DEPTH) return BAD_NESTED
    const p = placeOf(owner, depth + 1)
    if (p === 'gc' || p === 'unknown') return p
    return childRole(p.role, p.key, owner.content.type)
  }

  /** 項目の入る場所（隣の鎖は、くり返しでたどる。入れ子の親は、深さを数えて呼ぶ）。 */
  const placeOf = (start: Y.Item, depth = 0): Place => {
    const chain: Y.Item[] = []
    let it = start
    let out: Place
    for (;;) {
      const known = places.get(it)
      if (known) {
        out = known
        break
      }
      if (resolving.has(it)) {
        out = 'unknown'
        break
      }
      resolving.add(it)
      chain.push(it)
      const parent = it.parent as unknown
      if (isGcNeighbor(it.origin) || isGcNeighbor(it.rightOrigin)) out = 'gc'
      else if (typeof parent === 'string') out = { role: rootRole(parent), key: it.parentSub }
      else if (parent instanceof Y.ID) {
        const local = inUpdate(parent)
        if (local) {
          const r = localTypeRole(local, depth)
          out = r === 'gc' || r === 'unknown' ? r : { role: r, key: it.parentSub }
        } else {
          const stored = docStruct(doc, parent)
          if (stored === null) out = 'unknown'
          else if (stored instanceof Y.GC || !(stored.content instanceof Y.ContentType)) out = 'gc'
          else out = { role: docTypeRole(doc, stored.content.type, roleCache), key: it.parentSub }
        }
      } else {
        const neighbor = it.origin ?? it.rightOrigin
        if (neighbor === null) out = 'gc'
        else {
          const local = inUpdate(neighbor)
          if (local) {
            it = local
            continue
          }
          const stored = docStruct(doc, neighbor)
          if (stored === null) out = 'unknown'
          else if (stored instanceof Y.GC) out = 'gc'
          else {
            const p = stored.parent as unknown
            out = p instanceof Y.AbstractType ? { role: docTypeRole(doc, p, roleCache), key: stored.parentSub } : 'gc'
          }
        }
      }
      break
    }
    for (const c of chain) {
      resolving.delete(c)
      places.set(c, out)
    }
    return out
  }

  // 人の更新の項目は、部屋にある番号か、この更新の中の番号か、自分（同じ利用者の番号）の先の番号にだけ付ける（隣・親）。
  // ほかの利用者の、部屋にまだ無い番号に付けると、その人の項目が届いた時に当たり、その人が作った入れ物やキーを左として消せる
  // （レビュー 2往復めの 1）。正しい画面は、部屋から受けた項目か、自分で作った項目にしか付けない。
  if (ctx.source === 'person') {
    const foreignFuture = (it: Y.Item, ref: Y.ID | null): boolean =>
      ref !== null &&
      ref.client !== it.id.client &&
      ref.clock >= Y.getState(doc.store, ref.client) &&
      inUpdate(ref) === null
    for (const it of items) {
      const parent = it.parent as unknown
      if (
        foreignFuture(it, it.origin) ||
        foreignFuture(it, it.rightOrigin) ||
        (parent instanceof Y.ID && foreignFuture(it, parent))
      )
        return failWith('sheet.future-origin')
    }
  }

  const ownDs = mergeDeleteSet(decoded.ds.clients)
  /** 入れ物ごとの、この更新が足す生きた項目のキー。 */
  const adds = new Map<string, Set<string>>()
  for (const it of items) {
    const ref = it.content.getRef()
    if (ref !== REF.any && ref !== REF.deleted && ref !== REF.type) return failWith('sheet.content-type')
    const place = placeOf(it)
    if (place === 'gc') continue
    if (place === 'unknown') {
      // 消した印の中身の項目も、保留の範囲に入れる（マップのキーに当たると、左の項目を消すため。レビュー 1往復めの 1 (b)）。
      const range = unresolved.get(it.id.client)
      const end = it.id.clock + it.length - 1
      if (range) {
        range.from = Math.min(range.from, it.id.clock)
        range.to = Math.max(range.to, end)
      } else unresolved.set(it.id.client, { from: it.id.clock, to: end })
      continue
    }
    const rule = checkPlaced(it.content, place, ctx)
    if (rule !== null) return failWith(rule)
    const { role, key } = place
    // マップのキーに置く項目は、中身の種類によらず、Yjs が当てる時に、そのキーの今の生きた項目（左）を消す（`Item.integrate`）。
    // この消し方は更新の消す印に載らないので、消す印と同じ決まりで見る（レビュー 1往復めの 1 (a)）。消した印の中身の項目で、
    // 入れ物・名前・順の印を、消す印なしで消す道を塞ぐ。
    if (key !== null && !(ref === REF.type && isContainerSlot(role, key))) {
      const container = docContainer(doc, role)
      const left = container ? liveSlotItem(container, key) : null
      if (left) {
        if (ref === REF.deleted && isContainerSlot(role, key)) return failWith('sheet.container-removed')
        const r = noteRemoved(role, key, left)
        if (r) return failWith(r)
      }
    }
    if (ref === REF.deleted) continue
    // 6. 入れ物の入れ替え: 今ある型のキーに、新しい型を置く項目（どちらが勝っても、片方の中身が見えなくなる）。
    if (ref === REF.type && isContainerSlot(role, key)) {
      const container = docContainer(doc, role)
      if (container && liveSlotItem(container, key!)) return failWith('sheet.container-replaced')
      if (role.t === 'sheets') grows.sheets = true
      continue
    }
    if (role.t === 'kv' || role.t === 'marks') {
      const bucket = role.t === 'marks' ? 'marks' : `${role.sheet}/${role.which}`
      let seen = adds.get(bucket)
      if (!seen) {
        seen = new Set()
        adds.set(bucket, seen)
      }
      const arr = (it.content as Y.ContentAny).arr
      for (let i = 0; i < arr.length; i++) {
        if (inRanges(ownDs, it.id.client, it.id.clock + i)) continue
        const e = arr[i] as { key: string; val: unknown }
        // 4. 1つの更新で、同じキーの生きた項目を2つ足さない。
        if (seen.has(e.key)) return failWith('sheet.duplicate-key')
        seen.add(e.key)
        if (role.t === 'marks') grows.marks = true
        else if (role.which === 'cells') {
          grows.cells = true
          const rec = e.val as CellRecord
          if ('f' in rec) formulas.push({ sheet: role.sheet, cell: rec as FormulaCell })
        } else if (role.which === 'styles') grows.styles = true
        else grows.formats = true
      }
      continue
    }
    if (role.t === 'axis' && key !== null && !inRanges(ownDs, it.id.client, it.id.clock))
      grows.axes.add(`${role.sheet}/${role.axis}`)
    if (role.t === 'widths' && key !== null && !inRanges(ownDs, it.id.client, it.id.clock))
      widths.push({ sheet: role.sheet, col: key })
  }

  // 消す印が、部屋の文書のどの項目を消すか（人の更新: 入れ物を消させない、名前・順の印を消すだけにさせない）。
  // 消した印を消す（消した行・列・シートを戻す）ときは、数が増えるので、上限を数える。
  for (const [client, ranges] of ownDs) {
    const known = Y.getState(doc.store, client)
    // 人の更新は、部屋にまだ無い番号を消せない（この更新が足す項目を除く）。届いていない、ほかの人の項目を、届いたときに
    // 消してしまう道を塞ぐ（部屋に待たせる消す印 pendingDs になる）。正しい画面は、部屋から受けたか自分で作った項目だけを消す。
    if (ctx.source === 'person') {
      const list = byClient.get(client)
      const last = list?.length ? list[list.length - 1]! : null
      const allowed = Math.max(known, last ? last.id.clock + last.length : 0)
      for (const [, to] of ranges) if (to > allowed) return failWith('sheet.future-delete')
    }
    const structs = doc.store.clients.get(client)
    if (!structs) continue
    for (const [from, to] of ranges) {
      const end = Math.min(to, known)
      if (from >= end) continue
      for (let i = Y.findIndexSS(structs as never, from); i < structs.length; i++) {
        const st = structs[i]
        if (!st || st.id.clock >= end) break
        if (!(st instanceof Y.Item) || st.deleted) continue
        const parent = st.parent as unknown
        if (!(parent instanceof Y.AbstractType)) continue
        const r = noteRemoved(docTypeRole(doc, parent, roleCache), st.parentSub, st)
        if (r) return failWith(r)
      }
    }
  }
  // 部屋が待たせている項目・消す印があれば、この更新で当たるかもしれない（保留の項目は、当たる時に左の項目を消す）。当てた後の
  // 写しで、今ある入れ物・名前・順の印・行と列の順の印が、全部そのまま残っているかを見る（レビュー 1往復めの 1 (c)）。
  const landing = mayLand(doc, byClient) ? structureOf(doc) : null
  return { reject: null, unresolved, keep, formulas, grows, widths, landing }

  /** 部屋の文書の生きた項目 `st`（役割 `role` のキー `key`）が、この更新で消える。断るなら決まりの名前。 */
  function noteRemoved(role: Role, key: string | null, st: Y.Item): string | null {
    if (role.t === 'sheetsGone') grows.sheets = grows.cells = grows.formats = grows.styles = true
    if (role.t === 'gone') {
      grows.axes.add(`${role.sheet}/${role.axis}`)
      grows.cells = grows.formats = grows.styles = true
    }
    if (ctx.source !== 'person') return null
    if (st.content instanceof Y.ContentType && isContainerSlot(role, key)) return 'sheet.container-removed'
    if (isKeptSlot(role, key)) {
      const p = slotPath(role, key!)
      if (p) keep.push(p)
    }
    return null
  }
}

/**
 * この更新で、部屋が待たせている項目が当たりうるか（待っている番号を、この更新が持ってくる）か、待たせている消す印があるか。
 * 当たらない保留が残っても、ほかの書き込みのたびに構造を控えないように（レビュー 2往復めの 2）。
 */
function mayLand(doc: Y.Doc, byClient: Map<number, Y.Item[]>): boolean {
  if (doc.store.pendingDs !== null) return true
  const pending = doc.store.pendingStructs as { missing: Map<number, number> } | null
  if (pending === null) return false
  for (const [client, clock] of pending.missing) {
    const list = byClient.get(client)
    if (!list?.length) continue
    const first = list[0]!
    const last = list[list.length - 1]!
    if (first.id.clock <= clock && clock < last.id.clock + last.length) return true
  }
  return false
}

/** 今ある入れ物の項目の ID と、値が無くなってはいけないキー（保留が当たる時の確かめ用）。 */
interface Structure {
  containers: { path: SlotPath | { at: 'sheets'; sheet: string }; id: Y.ID }[]
  kept: SlotPath[]
}

function structureOf(doc: Y.Doc): Structure {
  const out: Structure = { containers: [], kept: [] }
  const sheets = sheetsOf(doc)
  if (!sheets) return out
  for (const [sheetId, item] of sheets._map) {
    if (item.deleted || !(item.content instanceof Y.ContentType)) continue
    out.containers.push({ path: { at: 'sheets', sheet: sheetId }, id: item.id })
    const s = item.content.type as Y.Map<unknown>
    for (const [key, it] of s._map) {
      if (it.deleted) continue
      if (it.content instanceof Y.ContentType)
        out.containers.push({ path: { at: 'sheet', sheet: sheetId, key }, id: it.id })
      else if (key === 'name' || key === 'order') out.kept.push({ at: 'sheet', sheet: sheetId, key })
    }
    for (const axis of AXIS_KEYS) {
      const m = s.get(axis)
      if (m instanceof Y.Map) for (const id of m.keys()) out.kept.push({ at: 'axis', sheet: sheetId, axis, key: id })
    }
  }
  return out
}

/** 写しで、入れ物が同じ項目のまま残り、値が無くなっていないか。 */
function structureKept(probe: Y.Doc, st: Structure): boolean {
  const sheets = sheetsOf(probe)
  for (const c of st.containers) {
    const map = c.path.at === 'sheets' ? sheets : (sheets?.get(c.path.sheet) as Y.Map<unknown> | undefined)
    const key = c.path.at === 'sheets' ? c.path.sheet : c.path.key
    const it = map instanceof Y.Map ? map._map.get(key) : undefined
    if (!it || it.deleted || it.id.client !== c.id.client || it.id.clock !== c.id.clock) return false
  }
  // 値は残っているだけでなく、決まりに合うこと（合わない値は、当たった後に打ち消され、キーが空になるため）。
  for (const p of st.kept) {
    const v = readSlot(probe, p)
    const role: Role = p.at === 'sheet' ? { t: 'sheet', sheet: p.sheet } : { t: 'axis', sheet: p.sheet, axis: p.axis }
    if (v === undefined || checkMapValue(role, p.key, v) !== null) return false
  }
  return true
}

// ---------------------------------------------------------------- 当てた後の写し（probe）で見るもの

const sheetsOf = (doc: Y.Doc): Y.Map<unknown> | null =>
  doc.share.has(ROOTS.sheets) ? doc.getMap<unknown>(ROOTS.sheets) : null
const goneSheets = (doc: Y.Doc): Y.Map<unknown> | null =>
  doc.share.has(ROOTS.sheetsGone) ? doc.getMap<unknown>(ROOTS.sheetsGone) : null

/** 生きたシート（消した印の無いもの）の ID と、マップ。 */
export function* liveSheets(doc: Y.Doc): Generator<[string, Y.Map<unknown>]> {
  const sheets = sheetsOf(doc)
  if (!sheets) return
  const gone = goneSheets(doc)
  for (const [id, s] of sheets.entries()) {
    if (gone?.get(id) === true || !(s instanceof Y.Map)) continue
    yield [id, s]
  }
}

/** シートの配列（セル・数の形）の `YKV`（無い・配列でなければ null）。 */
export function sheetKv(sheet: Y.Map<unknown>, which: KvName): YKV<unknown> | null {
  const arr = sheet.get(which)
  return arr instanceof Y.Array ? YKV.of(arr) : null
}

/** ブック全体の、生きたシートの配列の生きた項目の数（重なりも数える）。 */
export function countLive(doc: Y.Doc, which: KvName): number {
  let n = 0
  for (const [, s] of liveSheets(doc)) n += sheetKv(s, which)?.liveCount() ?? 0
  return n
}

/** シートの生きた行・列の数（順の印があって、消した印の無いもの）。 */
export function countAxis(sheet: Y.Map<unknown>, axis: AxisName): number {
  const m = sheet.get(axis)
  const g = sheet.get(axis === 'rows' ? 'rowsGone' : 'colsGone')
  if (!(m instanceof Y.Map)) return 0
  let n = 0
  for (const id of m.keys()) if (!(g instanceof Y.Map && g.get(id) === true)) n++
  return n
}

export function countSheets(doc: Y.Doc): number {
  let n = 0
  for (const _ of liveSheets(doc)) n++
  return n
}

export function countMarks(doc: Y.Doc): number {
  return doc.share.has(ROOTS.marks) ? YKV.root(doc, ROOTS.marks).liveCount() : 0
}

/** 式の参照の先（シート・行・列の ID）が、ブックにあるか（消した物でもよい。描くときに #REF! になる）。 */
export function refsExist(doc: Y.Doc, sheetId: string, cell: FormulaCell): boolean {
  const sheets = sheetsOf(doc)
  if (!sheets) return false
  for (const r of cell.refs) {
    const s = sheets.get(r.s ?? sheetId)
    if (!(s instanceof Y.Map)) return false
    const rows = s.get('rows')
    const cols = s.get('cols')
    for (const e of r.b ? [r.a, r.b] : [r.a]) {
      if (e.r !== undefined && !(rows instanceof Y.Map && rows.has(e.r))) return false
      if (e.c !== undefined && !(cols instanceof Y.Map && cols.has(e.c))) return false
    }
  }
  return true
}

/** シートの列の表に、その列の ID があるか（消した列でもよい）。 */
export function colExists(doc: Y.Doc, sheetId: string, colId: string): boolean {
  const s = sheetsOf(doc)?.get(sheetId)
  const cols = s instanceof Y.Map ? s.get('cols') : null
  return cols instanceof Y.Map && cols.has(colId)
}

/** 上限を越えていれば、断る決まりの名前。 */
export function limitBreach(doc: Y.Doc, grows: SheetScan['grows'], limits: SheetLimits): string | null {
  if (grows.sheets && countSheets(doc) > limits.sheets) return 'sheet.too-many-sheets'
  if (grows.cells && countLive(doc, 'cells') > limits.cells) return 'sheet.too-many-cells'
  if (grows.formats && countLive(doc, 'formats') > limits.formats) return 'sheet.too-many-formats'
  if (grows.styles && countLive(doc, 'styles') > limits.styles) return 'sheet.too-many-styles'
  if (grows.marks && countMarks(doc) > limits.marks) return 'sheet.too-many-marks'
  const sheets = sheetsOf(doc)
  for (const a of grows.axes) {
    const [sheetId, axis] = a.split('/') as [string, AxisName]
    const s = sheets?.get(sheetId)
    if (!(s instanceof Y.Map)) continue
    if (countAxis(s, axis) > (axis === 'rows' ? limits.rows : limits.cols))
      return axis === 'rows' ? 'sheet.too-many-rows' : 'sheet.too-many-cols'
  }
  return null
}

/** 当てた後の写しの確かめ（上限、消すだけにさせないキー、式の参照の先）。 */
export function sheetProbeCheck(probe: Y.Doc, scan: SheetScan, limits: SheetLimits): string | null {
  for (const p of scan.keep) if (readSlot(probe, p) === undefined) return 'sheet.key-removed'
  if (scan.landing && !structureKept(probe, scan.landing)) return 'sheet.held-removed'
  for (const f of scan.formulas) if (!refsExist(probe, f.sheet, f.cell)) return 'sheet.ref-missing'
  for (const w of scan.widths) if (!colExists(probe, w.sheet, w.col)) return 'sheet.width-col-missing'
  return limitBreach(probe, scan.grows, limits)
}

/** 保留の範囲の確かめで返す、悪い番号（room/held-rollback.ts の形）。 */
export type BadRanges = ClockRange[]
