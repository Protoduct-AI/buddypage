// シートの中身を、部屋の文書・版の写しから読む所と、部屋が作る更新（TS-2。SPEC v07 6章）。
//
//   touchedOf / sheetCleanupUpdate  当てた後の片づけ: 重なりの古い方（セル・数の形・書式・印）と、消した行・列（と、無い行・列）に
//                         残ったセル・数の形・書式と列の幅を、**項目の ID で**消す（消す印だけ。後から同じキーに書かれた別の項目は消さない）。
//   SheetRevWatch         更新を当てる間に、単位ごとの番号を書くものを拾う: セル（値 `cell:`、数の形 `fmt:`）、行の並び `rows:`、
//                         列の並び `cols:`、シートの並び（名前・順・消した印）`sheets`、時間帯 `book`。
//   readSheetState        部屋の読むだけの口: 今の値だけの写し（A1 のブック。計算の Worker と道具が使う）、シートの並び、単位
//                         ごとの番号、印。
//   sheetRestoreUpdate    版への復元の更新（値で書く。キーを消さない形）。
//   sheetFreshStartUpdate 複製したばかりの写しを、今の値・数の形・並びだけから始める更新（6.2 の2「10 割の後は複製して続ける」）。

import {
  type A1Book,
  bookMap,
  type CrashMark,
  crashMark,
  crashMarksKv,
  isCellRecord,
  isCrashMark,
  parseCellKey,
  parseCrashMarkKey,
  isColId,
  isColWidth,
  parseNumFmtCode,
  parseStyleCode,
  readBookView,
  readCells,
  readColWidths,
  readStyles,
  styleCode,
  readTimezone,
  renderBook,
  renderFormula,
  sheetsGone,
  sheetsMap,
  type StoredRef,
} from '@app/sheet'
import { deleteSetUpdate, YKV } from '@app/ykv'
import * as Y from 'yjs'
import { type ClockRange, heldItems, valuesInRange } from '../room/held-rollback'
import {
  type AxisName,
  docStruct,
  docTypeRole,
  type KvName,
  ROOTS,
  type Role,
  SHEET_SERVER_CLIENT,
  sheetKv,
} from './check'

// ---------------------------------------------------------------- 片づけ

/** シートの配列（セル・数の形・書式）。 */
const KV_NAMES: readonly KvName[] = ['cells', 'formats', 'styles']

export interface Touched {
  /** シートの ID → 見るキー（`full` なら全部）。 */
  sheets: Map<string, { full: boolean; widths: boolean; keys: Record<KvName, Set<string>> }>
  marks: boolean
}

function sheetEntry(t: Touched, sheet: string) {
  let e = t.sheets.get(sheet)
  if (!e) {
    e = { full: false, widths: false, keys: { cells: new Set(), formats: new Set(), styles: new Set() } }
    t.sheets.set(sheet, e)
  }
  return e
}

function noteTouch(t: Touched, role: Role, values: readonly unknown[]): void {
  if (role.t === 'gone') sheetEntry(t, role.sheet).full = true
  else if (role.t === 'kv') {
    const keys = sheetEntry(t, role.sheet).keys[role.which]
    for (const v of values) {
      const k = (v as { key?: unknown } | null)?.key
      if (typeof k === 'string') keys.add(k)
    }
  } else if (role.t === 'widths') sheetEntry(t, role.sheet).widths = true
  else if (role.t === 'marks') t.marks = true
}

/**
 * 当てた更新（か、当たった保留の範囲）が触ったシートとキー。場所は、当たった後の文書の型からたどる。
 */
export function touchedOf(doc: Y.Doc, update: Uint8Array | null, range?: ClockRange, acc?: Touched): Touched {
  const t: Touched = acc ?? { sheets: new Map(), marks: false }
  const cache = new Map<unknown, Role>()
  if (update) {
    let structs: unknown[] = []
    try {
      structs = Y.decodeUpdate(update).structs
    } catch {
      return t
    }
    for (const s of structs) {
      if (!(s instanceof Y.Item)) continue
      const stored = docStruct(doc, s.id)
      if (!(stored instanceof Y.Item)) continue
      const parent = stored.parent as unknown
      if (!(parent instanceof Y.AbstractType)) continue
      noteTouch(t, docTypeRole(doc, parent, cache), s.content instanceof Y.ContentAny ? s.content.arr : [])
    }
  }
  if (range) {
    for (const { item } of heldItems(doc, range.client, range)) {
      const parent = item.parent as unknown
      if (!(parent instanceof Y.AbstractType)) continue
      noteTouch(
        t,
        docTypeRole(doc, parent, cache),
        valuesInRange(item, range).map((v) => v.value),
      )
    }
  }
  return t
}

/** 片づけの更新（消す印だけ）。消すものが無ければ null。 */
export function sheetCleanupUpdate(doc: Y.Doc, touched: Touched): Uint8Array | null {
  const byClient = new Map<number, number[]>()
  const drop = (ids: Iterable<Y.ID>) => {
    for (const { client, clock } of ids) {
      const list = byClient.get(client)
      if (list) list.push(clock)
      else byClient.set(client, [clock])
    }
  }
  /** 重なりの古い方（勝たない生きた項目）。 */
  const dups = (kv: YKV<unknown>, keys?: Iterable<string>) => {
    for (const key of keys ?? kv.duplicateKeys()) {
      const ids = kv.liveIds(key)
      if (ids.length < 2) continue
      const w = kv.winnerId(key)
      drop(ids.filter((id) => !(w && id.client === w.client && id.clock === w.clock)))
    }
  }
  const sheets = doc.share.has(ROOTS.sheets) ? doc.getMap<unknown>(ROOTS.sheets) : null
  for (const [sheetId, want] of touched.sheets) {
    const s = sheets?.get(sheetId)
    if (!(s instanceof Y.Map)) continue
    const rows = s.get('rows')
    const cols = s.get('cols')
    const rowsGone = s.get('rowsGone')
    const colsGone = s.get('colsGone')
    if (!(rows instanceof Y.Map && cols instanceof Y.Map)) continue
    const orphan = (key: string) => {
      const k = parseCellKey(key)
      if (!k) return true
      if (!rows.has(k.rowId) || !cols.has(k.colId)) return true
      return (
        (rowsGone instanceof Y.Map && rowsGone.get(k.rowId) === true) ||
        (colsGone instanceof Y.Map && colsGone.get(k.colId) === true)
      )
    }
    // 列の幅: 消した列（と、無い列）の幅（TS-5）。
    const widths = s.get('colWidths')
    if ((want.full || want.widths) && widths instanceof Y.Map) {
      for (const [colId, it] of (widths as Y.Map<unknown>)._map) {
        if (it.deleted) continue
        if (!cols.has(colId) || (colsGone instanceof Y.Map && colsGone.get(colId) === true)) drop([it.id])
      }
    }
    for (const which of KV_NAMES) {
      const kv = sheetKv(s, which)
      if (!kv) continue
      const keys = want.full ? [...kv.keys()] : [...want.keys[which]]
      const gone = keys.filter((k) => kv.has(k) && orphan(k))
      for (const k of gone) drop(kv.liveIds(k))
      const goneSet = new Set(gone)
      dups(
        kv,
        kv.duplicateKeys().filter((k) => !goneSet.has(k)),
      )
    }
  }
  if (touched.marks && doc.share.has(ROOTS.marks)) dups(YKV.root(doc, ROOTS.marks))
  return byClient.size === 0 ? null : deleteSetUpdate(byClient)
}

// ---------------------------------------------------------------- 単位ごとの番号

/** 単位の番号の名前（部屋の block_ver の `block_id`）。 */
export const sheetUnit = {
  cell: (sheetId: string, key: string) => `cell:${sheetId}:${key}`,
  format: (sheetId: string, key: string) => `fmt:${sheetId}:${key}`,
  /** 書式（太字・色・そろえ。TS-5）。値・数の形と別の番号（書式だけの変更で、値の照らしを古くしない）。 */
  style: (sheetId: string, key: string) => `sty:${sheetId}:${key}`,
  axis: (sheetId: string, axis: AxisName) => `${axis}:${sheetId}`,
  sheets: 'sheets',
  book: 'book',
} as const

/**
 * 更新を当てる間に、単位ごとの番号を書くものを拾う（ボードの要素ごとの番号と同じ考え。値は、勝つ値が変わったキーだけ。
 * 負けた同時の書き込みと、重なりの片づけは拾わない）。`stop` を必ず呼ぶ。`changed` は単位の名前 → 消えたか。
 */
export class SheetRevWatch {
  readonly changed = new Map<string, boolean>()
  readonly #doc: Y.Doc
  readonly #watched = new Map<Y.Array<unknown>, { kv: YKV<unknown>; fn: (c: Map<string, unknown>) => void }>()
  readonly #onTx = (tr: Y.Transaction) => {
    if (tr.changed.size === 0) return
    const cache = new Map<unknown, Role>()
    for (const [type, keys] of tr.changed) {
      const role = docTypeRole(this.#doc, type as Y.AbstractType<unknown>, cache)
      switch (role.t) {
        case 'axis':
        case 'gone':
          this.changed.set(sheetUnit.axis(role.sheet, role.axis), false)
          break
        case 'sheet':
          if (keys.has('name') || keys.has('order')) this.changed.set(sheetUnit.sheets, false)
          break
        case 'sheets':
          this.changed.set(sheetUnit.sheets, false)
          // この更新で足したシート（TS-3）: 中のセル・数の形・並びの配列とマップは、この更新で作られたので `tr.changed` に
          // 出ない（Yjs は、取引の前からあった型だけを入れる）。全部の単位に番号を書く。
          for (const key of keys) {
            if (key === null) continue
            // 根は、部屋ではまだ `Y.Map` に直されていない（`AbstractType` のまま）ことがあるので、中の表を直に読む。
            const item = (type as unknown as { _map: Map<string, Y.Item> })._map.get(key)
            const s = item && !item.deleted ? item.content.getContent()[0] : undefined
            if (!(s instanceof Y.Map) || this.#knownSheets.has(key)) continue
            for (const axis of ['rows', 'cols'] as const) this.changed.set(sheetUnit.axis(key, axis), false)
            for (const which of KV_NAMES) {
              const arr = s.get(which)
              if (!(arr instanceof Y.Array)) continue
              const role: Role = { t: 'kv', sheet: key, which }
              // `YKV.of` は文書の取引を見張りに足すので、取引の後の知らせの中では使わない。項目の `key` を直に読む。
              for (const e of arr.toArray()) {
                const k = (e as { key?: unknown } | null)?.key
                if (typeof k === 'string') this.changed.set(this.#unit(role, k), false)
              }
            }
          }
          break
        case 'sheetsGone':
          this.changed.set(sheetUnit.sheets, false)
          break
        case 'book':
          this.changed.set(sheetUnit.book, false)
          break
        case 'kv': {
          // この更新で作られた配列（新しいシート）: 見張っていなかったので、全部のキーを書く。
          if (this.#watched.has(type as Y.Array<unknown>)) break
          const kv = YKV.of(type as Y.Array<unknown>)
          for (const key of kv.keys()) this.changed.set(this.#unit(role, key), false)
          break
        }
      }
    }
  }

  /** 見張りを始めた時にあったシート。 */
  readonly #knownSheets = new Set<string>()

  constructor(doc: Y.Doc) {
    this.#doc = doc
    if (doc.share.has(ROOTS.sheets))
      for (const id of doc.getMap<unknown>(ROOTS.sheets).keys()) this.#knownSheets.add(id)
    if (!doc.share.has(ROOTS.sheets)) {
      doc.on('afterTransaction', this.#onTx)
      return
    }
    for (const [sheetId, s] of doc.getMap<unknown>(ROOTS.sheets).entries()) {
      if (!(s instanceof Y.Map)) continue
      for (const which of KV_NAMES) {
        const arr = s.get(which)
        if (!(arr instanceof Y.Array)) continue
        const kv = YKV.of(arr)
        const role: Role = { t: 'kv', sheet: sheetId, which }
        const fn = (changes: Map<string, unknown>) => {
          for (const [key, value] of changes) this.changed.set(this.#unit(role, key), value === undefined)
        }
        kv.observe(fn)
        this.#watched.set(arr, { kv, fn })
      }
    }
    doc.on('afterTransaction', this.#onTx)
  }

  #unit(role: Extract<Role, { t: 'kv' }>, key: string): string {
    if (role.which === 'cells') return sheetUnit.cell(role.sheet, key)
    return role.which === 'styles' ? sheetUnit.style(role.sheet, key) : sheetUnit.format(role.sheet, key)
  }

  stop(): void {
    for (const { kv, fn } of this.#watched.values()) kv.unobserve(fn)
    this.#doc.off('afterTransaction', this.#onTx)
  }
}

// ---------------------------------------------------------------- 読む口

export interface SheetSummary {
  id: string
  /** 式と IronCalc に使う名前（同じ名前が重なったら ` (2)` を付けたもの）。 */
  name: string
  /** 保存してある名前。 */
  storedName: string
  /** 並びの番号（1から）。 */
  number: number
  rows: number
  cols: number
  /** 行の並び・列の並びの最後の改訂番号。 */
  rowsRev: number
  colsRev: number
}

export interface SheetState {
  timezone: string
  sheets: SheetSummary[]
  /** シートの並び（名前・順・消した印）の最後の改訂番号。 */
  sheetsRev: number
  /**
   * 今の値だけの写し（A1 のブック。消した値・消した行と列の残りを含まない）。計算の Worker（TS-2b）と道具（TS-3）が使う。
   * 各セルの `id`（`シートID|行ID:列ID`）と、式の指紋 `mark`。
   */
  book: A1Book
  /** セルの ID → 値と数の形の最後の改訂番号（まだ書いたことが無ければ 0）。 */
  cellRevs: Record<string, { value: number; format: number }>
  /** 計算できない式の印。`current` は、今の式と指紋が同じ（効いている）か。 */
  marks: { cell: string; mark: string; by: CrashMark['by']; at: number; current: boolean }[]
  /** 消したシートの数。 */
  deletedSheets: number
  /**
   * 人と道具に見せる形の式（セルの ID → 式）。`book` の式は IronCalc に渡す形（列全体 `A:A` をシートの大きさに直したもの。
   * S16）なので、それと違うセルだけを入れる（TS-3。sheet_read は、書いた形のまま見せる）。
   */
  shownFormulas: Record<string, string>
  /**
   * 書式と列の幅（TS-5）。`book.sheets` と同じ並び。書式は位置（`行:列`、0 始まり）→ 書式の文字、幅は列の位置 → px（既定と
   * 違う列だけ）。消した行・列の残りは入れない。
   */
  looks: { styles: Record<string, string>; widths: Record<string, number> }[]
}

export function readSheetState(doc: Y.Doc, revOf: (unit: string) => number | null): SheetState {
  const view = readBookView(doc)
  const timezone = readTimezone(doc)
  const stored = readCells(doc, view)
  const book = renderBook(view, stored, timezone)
  const shownFormulas: Record<string, string> = {}
  for (const e of stored) {
    if (!('f' in e.cell)) continue
    const shown = renderFormula(view, e.sheetId, e.cell)
    if (shown !== renderFormula(view, e.sheetId, e.cell, { engine: true }))
      shownFormulas[`${e.sheetId}|${e.rowId}:${e.colId}`] = shown
  }
  const cellRevs: SheetState['cellRevs'] = {}
  const live = new Map<string, string | undefined>()
  for (const s of book.sheets) {
    for (const c of s.cells) {
      if (!c.id) continue
      live.set(c.id, c.mark)
      const [sheetId, key] = c.id.split('|') as [string, string]
      cellRevs[c.id] = {
        value: revOf(sheetUnit.cell(sheetId, key)) ?? 0,
        format: revOf(sheetUnit.format(sheetId, key)) ?? 0,
      }
    }
  }
  const marks: SheetState['marks'] = []
  if (doc.share.has(ROOTS.marks)) {
    for (const [cell, v] of crashMarksKv(doc).entries()) {
      if (!parseCrashMarkKey(cell) || !isCrashMark(v)) continue
      marks.push({ cell, mark: v.mark, by: v.by, at: v.at, current: live.get(cell) === v.mark })
    }
    marks.sort((a, b) => (a.cell < b.cell ? -1 : a.cell > b.cell ? 1 : 0))
  }
  const gone = doc.share.has(ROOTS.sheetsGone) ? sheetsGone(doc) : null
  let deletedSheets = 0
  if (gone && doc.share.has(ROOTS.sheets))
    for (const id of sheetsMap(doc).keys()) if (gone.get(id) === true) deletedSheets++
  const looks: SheetState['looks'] = view.sheets.map((sv) => {
    const styles: Record<string, string> = {}
    for (const [k, st] of readStyles(doc, sv.id)) {
      const c = parseCellKey(k)!
      const row = sv.rows.index.get(c.rowId)
      const col = sv.cols.index.get(c.colId)
      if (row !== undefined && col !== undefined) styles[`${row}:${col}`] = styleCode(st)
    }
    const widths: Record<string, number> = {}
    for (const [colId, w] of readColWidths(doc, sv.id)) {
      const col = sv.cols.index.get(colId)
      if (col !== undefined) widths[String(col)] = w
    }
    return { styles, widths }
  })
  return {
    timezone,
    looks,
    sheets: view.sheets.map((s, i) => ({
      id: s.id,
      name: s.name,
      storedName: s.storedName,
      number: i + 1,
      rows: s.rows.live.length,
      cols: s.cols.live.length,
      rowsRev: revOf(sheetUnit.axis(s.id, 'rows')) ?? 0,
      colsRev: revOf(sheetUnit.axis(s.id, 'cols')) ?? 0,
    })),
    sheetsRev: revOf(sheetUnit.sheets) ?? 0,
    book,
    cellRevs,
    marks,
    deletedSheets,
    shownFormulas,
  }
}

// ---------------------------------------------------------------- 版の値を読む

interface SheetValues {
  name: unknown
  order: unknown
  rows: Map<string, unknown>
  cols: Map<string, unknown>
  rowsGone: Set<string>
  colsGone: Set<string>
  cells: Map<string, unknown>
  formats: Map<string, string>
  styles: Map<string, string>
  widths: Map<string, number>
}

function mapEntries(m: unknown): Map<string, unknown> {
  return m instanceof Y.Map ? new Map(m.entries()) : new Map()
}
function trueKeys(m: unknown): Set<string> {
  const out = new Set<string>()
  if (m instanceof Y.Map) for (const [k, v] of m.entries()) if (v === true) out.add(k)
  return out
}

/** シートの値（勝つ値。形の合わないセル・数の形は入れない）。 */
function sheetValues(s: Y.Map<unknown>): SheetValues {
  const cells = new Map<string, unknown>()
  const formats = new Map<string, string>()
  for (const [k, v] of sheetKv(s, 'cells')?.entries() ?? []) if (parseCellKey(k) && isCellRecord(v)) cells.set(k, v)
  for (const [k, v] of sheetKv(s, 'formats')?.entries() ?? [])
    if (parseCellKey(k) && typeof v === 'string' && parseNumFmtCode(v)) formats.set(k, v)
  const styles = new Map<string, string>()
  for (const [k, v] of sheetKv(s, 'styles')?.entries() ?? [])
    if (parseCellKey(k) && typeof v === 'string' && parseStyleCode(v)) styles.set(k, v)
  const widths = new Map<string, number>()
  const wm = s.get('colWidths')
  if (wm instanceof Y.Map) for (const [k, v] of wm.entries()) if (isColId(k) && isColWidth(v)) widths.set(k, v)
  return {
    name: s.get('name'),
    order: s.get('order'),
    rows: mapEntries(s.get('rows')),
    cols: mapEntries(s.get('cols')),
    rowsGone: trueKeys(s.get('rowsGone')),
    colsGone: trueKeys(s.get('colsGone')),
    cells,
    formats,
    styles,
    widths,
  }
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, (x as Record<string, unknown>)[k]]),
        )
      : x,
  )

function readVersion(bytes: Uint8Array): { sheets: Map<string, SheetValues>; gone: Set<string>; tz: unknown } {
  const v = new Y.Doc()
  try {
    Y.applyUpdate(v, bytes)
    const sheets = new Map<string, SheetValues>()
    if (v.share.has(ROOTS.sheets))
      for (const [id, s] of sheetsMap(v).entries()) if (s instanceof Y.Map) sheets.set(id, sheetValues(s))
    const gone = v.share.has(ROOTS.sheetsGone) ? trueKeys(sheetsGone(v)) : new Set<string>()
    const tz = v.share.has('book') ? bookMap(v).get('timezone') : undefined
    return { sheets, gone, tz }
  } finally {
    v.destroy()
  }
}

/** 新しいシートのマップを、値から作る（部屋の文書に入れる前の型）。 */
function buildSheet(target: Y.Map<unknown>, sv: SheetValues, keepRows?: Set<string>, keepCols?: Set<string>): void {
  if (sv.name !== undefined) target.set('name', sv.name)
  if (sv.order !== undefined) target.set('order', sv.order)
  const rows = new Y.Map<unknown>()
  const cols = new Y.Map<unknown>()
  const rowsGone = new Y.Map<unknown>()
  const colsGone = new Y.Map<unknown>()
  const cells = new Y.Array<unknown>()
  const formats = new Y.Array<unknown>()
  const styles = new Y.Array<unknown>()
  const widths = new Y.Map<unknown>()
  target.set('rows', rows)
  target.set('cols', cols)
  target.set('rowsGone', rowsGone)
  target.set('colsGone', colsGone)
  target.set('cells', cells)
  target.set('formats', formats)
  target.set('styles', styles)
  target.set('colWidths', widths)
  for (const [id, k] of sv.rows) {
    const g = sv.rowsGone.has(id)
    if (g && keepRows && !keepRows.has(id)) continue
    rows.set(id, k)
    if (g) rowsGone.set(id, true)
  }
  for (const [id, k] of sv.cols) {
    const g = sv.colsGone.has(id)
    if (g && keepCols && !keepCols.has(id)) continue
    cols.set(id, k)
    if (g) colsGone.set(id, true)
  }
  const liveCell = (key: string) => {
    const c = parseCellKey(key)!
    return sv.rows.has(c.rowId) && sv.cols.has(c.colId) && !sv.rowsGone.has(c.rowId) && !sv.colsGone.has(c.colId)
  }
  YKV.of(cells).setMany([...sv.cells].filter(([k]) => liveCell(k)))
  YKV.of(formats).setMany([...sv.formats].filter(([k]) => liveCell(k)))
  YKV.of(styles).setMany([...sv.styles].filter(([k]) => liveCell(k)))
  for (const [colId, w] of sv.widths) if (sv.cols.has(colId) && !sv.colsGone.has(colId)) widths.set(colId, w)
}

// ---------------------------------------------------------------- 復元

/**
 * シートを、古い版（Yjs の状態）の中身に戻す更新を作る。戻すものが無ければ null。`current` は読むだけ。
 *
 * ボードと同じく、**値で書く**（取り消しで戻すと、入れ物のキーが消え、そのシートに打っていた人の更新が、場所の分からない・
 * 断られる更新になる）:
 *   - 版にあるシート: 名前・順の印を版の値に。行・列は、版の順の印に戻し、版の後に足した行・列は消した印で消し、版の後に消した
 *     行・列は消した印を消して戻す（同じ ID で生き返る。式の参照も戻る）。セルと数の形は、版の勝つ値をキーごとに書き、版に無い
 *     キーは消す。版の後に消したシートは、消した印を消して戻す。部屋に無いシート（ありえないが）は、版から作る。
 *   - 版の後に足したシート: 消した印で消す（キーは消さない）。
 *   - 時間帯は版の値に。計算できない式の印は、そのまま（中身ではない。指紋が合わなくなった印は効かない）。
 */
export function sheetRestoreUpdate(current: Y.Doc, old: Uint8Array): Uint8Array | null {
  const version = readVersion(old)
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(current))
    scratch.clientID = SHEET_SERVER_CLIENT
    const before = Y.encodeStateVector(scratch)
    scratch.transact(() => {
      const sheets = sheetsMap(scratch)
      const gone = sheetsGone(scratch)
      for (const [id, sv] of version.sheets) {
        const cur = sheets.get(id)
        if (!(cur instanceof Y.Map)) {
          const m = new Y.Map<unknown>()
          sheets.set(id, m)
          buildSheet(m, sv)
        } else {
          if (sv.name !== undefined && cur.get('name') !== sv.name) cur.set('name', sv.name)
          if (sv.order !== undefined && cur.get('order') !== sv.order) cur.set('order', sv.order)
          for (const axis of ['rows', 'cols'] as const) {
            const m = cur.get(axis)
            const g = cur.get(axis === 'rows' ? 'rowsGone' : 'colsGone')
            if (!(m instanceof Y.Map && g instanceof Y.Map)) continue
            const want = sv[axis]
            const wantGone = axis === 'rows' ? sv.rowsGone : sv.colsGone
            for (const [rid, k] of want) if (m.get(rid) !== k) m.set(rid, k)
            for (const rid of m.keys()) {
              const shouldBeGone = !want.has(rid) || wantGone.has(rid)
              const isGone = g.get(rid) === true
              if (shouldBeGone && !isGone) g.set(rid, true)
              if (!shouldBeGone && isGone) g.delete(rid)
            }
          }
          // 列の幅（TS-5）: 版の値に。版に無い列の幅は消す。版に幅のマップが無く、今も無ければ作らない。
          const wantWidths = sv.widths
          let wm = cur.get('colWidths')
          if (!(wm instanceof Y.Map) && wantWidths.size > 0 && !cur.has('colWidths')) {
            wm = new Y.Map<unknown>()
            cur.set('colWidths', wm)
          }
          if (wm instanceof Y.Map) {
            const m = wm as Y.Map<unknown>
            for (const [colId, w] of wantWidths) if (m.get(colId) !== w) m.set(colId, w)
            for (const colId of [...m.keys()]) if (!wantWidths.has(colId)) m.delete(colId)
          }
          for (const which of KV_NAMES) {
            let arr = cur.get(which)
            if (!(arr instanceof Y.Array)) {
              if (cur.has(which) || sv[which].size === 0) continue
              arr = new Y.Array<unknown>()
              cur.set(which, arr)
            }
            const kv = YKV.of(arr as Y.Array<unknown>)
            const target: Map<string, unknown> = sv[which]
            const writes: [string, unknown][] = []
            for (const [k, v] of target) if (stable(kv.get(k)) !== stable(v)) writes.push([k, v])
            kv.setMany(writes)
            kv.deleteMany([...kv.keys()].filter((k) => !target.has(k)))
          }
        }
        if (version.gone.has(id) && gone.get(id) !== true) gone.set(id, true)
        if (!version.gone.has(id) && gone.has(id)) gone.delete(id)
      }
      for (const id of [...sheets.keys()]) if (!version.sheets.has(id) && gone.get(id) !== true) gone.set(id, true)
      const book = bookMap(scratch)
      if (version.tz === undefined) {
        if (book.has('timezone')) book.delete('timezone')
      } else if (book.get('timezone') !== version.tz) book.set('timezone', version.tz)
    })
    const update = Y.encodeStateAsUpdate(scratch, before)
    const decoded = Y.decodeUpdate(update)
    return decoded.structs.length === 0 && decoded.ds.clients.size === 0 ? null : update
  } finally {
    scratch.destroy()
  }
}

// ---------------------------------------------------------------- TS-5 より前のシートの入れ物

/**
 * 書式の配列 `styles` と列の幅のマップ `colWidths` が無いシート（TS-5 より前に作ったもの。消したシートも）に、部屋の更新で
 * 入れ物を足す（部屋が開くとき）。画面が初めて書く時に作ると、2人が同時に作ったとき後の人の更新が丸ごと断られるため
 * （`sheet.container-replaced`。レビュー 1往復めの軽2）。足すものが無ければ null。
 */
export function sheetLooksContainersUpdate(current: Y.Doc): Uint8Array | null {
  if (!current.share.has(ROOTS.sheets)) return null
  const missing = [...sheetsMap(current).entries()].some(
    ([, s]) => s instanceof Y.Map && (!s.has('styles') || !s.has('colWidths')),
  )
  if (!missing) return null
  const scratch = new Y.Doc()
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(current))
    scratch.clientID = SHEET_SERVER_CLIENT
    const before = Y.encodeStateVector(scratch)
    scratch.transact(() => {
      for (const [, s] of sheetsMap(scratch).entries()) {
        if (!(s instanceof Y.Map)) continue
        if (!s.has('styles')) s.set('styles', new Y.Array())
        if (!s.has('colWidths')) s.set('colWidths', new Y.Map())
      }
    })
    return Y.encodeStateAsUpdate(scratch, before)
  } finally {
    scratch.destroy()
  }
}

// ---------------------------------------------------------------- 複製の始まり

/**
 * 複製したばかりの写しを始める更新（ボードの `boardFreshStartUpdate` と同じ考え。v07 6.2 の2）: **今の値・数の形・並びだけ**を、
 * 同じ ID で新しく書く（消した値の記録、消したシート・行・列を引き継がない。構造の数が「今の中身の数」まで減る）。
 * 生きた式が指している、消した行・列・シートだけは、ID と消した印を残す（式の参照の先がブックにあること。部屋の検査）。
 * 計算できない式の印は、今の式と指紋が合うものだけ。シートが無ければ null（空のまま始める）。
 */
export function sheetFreshStartUpdate(bytes: Uint8Array): Uint8Array | null {
  const version = readVersion(bytes)
  const liveIds = [...version.sheets.keys()].filter((id) => !version.gone.has(id))
  if (liveIds.length === 0) return null
  // 生きたシートの、生きたセルの式が指す先。
  const keepRows = new Map<string, Set<string>>()
  const keepCols = new Map<string, Set<string>>()
  const keepSheets = new Set<string>(liveIds)
  const need = (m: Map<string, Set<string>>, s: string, id: string) => {
    let set = m.get(s)
    if (!set) {
      set = new Set()
      m.set(s, set)
    }
    set.add(id)
  }
  const cellIsLive = (sv: SheetValues, key: string) => {
    const c = parseCellKey(key)!
    return sv.rows.has(c.rowId) && sv.cols.has(c.colId) && !sv.rowsGone.has(c.rowId) && !sv.colsGone.has(c.colId)
  }
  for (const id of liveIds) {
    const sv = version.sheets.get(id)!
    for (const [key, rec] of sv.cells) {
      if (!cellIsLive(sv, key) || !rec || typeof rec !== 'object' || !('refs' in rec)) continue
      for (const r of (rec as { refs: StoredRef[] }).refs) {
        const target = r.s ?? id
        keepSheets.add(target)
        for (const e of r.b ? [r.a, r.b] : [r.a]) {
          if (e.r) need(keepRows, target, e.r)
          if (e.c) need(keepCols, target, e.c)
        }
      }
    }
  }
  const fresh = new Y.Doc()
  fresh.clientID = SHEET_SERVER_CLIENT
  try {
    fresh.transact(() => {
      if (version.tz !== undefined) bookMap(fresh).set('timezone', version.tz)
      const sheets = sheetsMap(fresh)
      for (const id of keepSheets) {
        const sv = version.sheets.get(id)
        if (!sv) continue
        const m = new Y.Map<unknown>()
        sheets.set(id, m)
        if (version.gone.has(id)) {
          // 消したシートで、式が指しているもの: 指されている行・列の ID だけを持つ、空のシート（消した印つき）。
          const rows = keepRows.get(id) ?? new Set()
          const cols = keepCols.get(id) ?? new Set()
          buildSheet(
            m,
            {
              ...sv,
              rows: new Map([...sv.rows].filter(([r]) => rows.has(r))),
              cols: new Map([...sv.cols].filter(([c]) => cols.has(c))),
              cells: new Map(),
              formats: new Map(),
              styles: new Map(),
              widths: new Map(),
            },
            rows,
            cols,
          )
          sheetsGone(fresh).set(id, true)
        } else buildSheet(m, sv, keepRows.get(id) ?? new Set(), keepCols.get(id) ?? new Set())
      }
    })
    // 印: 今の式と指紋が合うもの（読み直してから。版の写しの勝つ値で）。
    const v = new Y.Doc()
    try {
      Y.applyUpdate(v, bytes)
      if (v.share.has(ROOTS.marks)) {
        const view = readBookView(fresh)
        const formulas = new Map<string, string>()
        for (const e of readCells(fresh, view))
          if ('f' in e.cell) formulas.set(`${e.sheetId}|${e.rowId}:${e.colId}`, crashMark(e.cell))
        const keep: [string, CrashMark][] = []
        for (const [k, m] of crashMarksKv(v).entries())
          if (isCrashMark(m) && formulas.get(k) === m.mark) keep.push([k, { ...m }])
        if (keep.length) crashMarksKv(fresh).setMany(keep)
      }
    } finally {
      v.destroy()
    }
    return Y.encodeStateAsUpdate(fresh)
  } finally {
    fresh.destroy()
  }
}
