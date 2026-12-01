// 正（Yjs）を見張って、計算の写し（Web Worker の IronCalc）に渡す形を作る所（SPEC v07 S11。TS-4）。
//
// - **少しずつ当てる**: セルの値・数の形だけが変わった取引は、変わったキーだけを A1 の形にして「速い道」（`patch`）で渡す
//   （6.7 の足し: 全部を読み比べる `update` は2万セルで約 99 ms）。行・列・シート・名前・時間帯・印が変わった取引は、全部を
//   組み立て直して渡す（Worker の `update` が、違うセルだけを当て直す。正は Yjs）。
// - **式の検査の結果を覚える**（6.8 の TS-4: 読むたびに全部を検査し直すと、1万式で 64〜81 ms）。キーは式の文字。
// - **計算できない式**（S22）: 部屋の印（今の式と指紋が同じもの）と、この画面で見つけた式（閲覧の人は印を書けないので、手元
//   だけで外す）は、IronCalc に式として渡さない（式の文字を、文字の値として渡す）。
// - 取引の知らせは、Yjs の取引が全部終わった後（マイクロタスク）にまとめて出す（`@app/ykv` の知らせより後に読むため。
//   同じ時に来た取引は1回にまとまる）。
import {
  type A1Book,
  type A1Cell,
  type BookView,
  CRASH_MARKS_KEY,
  type Cell,
  cellsKv,
  engineInputForValue,
  formatDateTime,
  formatsKv,
  interpretInput,
  isCellRecord,
  isDateTimeKind,
  isFormulaCell,
  parseCellKey,
  parseNumFmtCode,
  readBookView,
  readCells,
  readCrashMarks,
  readTimezone,
  renderCell,
  type RenderCheckCache,
  renderFormula,
  type StoredCellEntry,
  sheetsGone,
  sheetsMap,
  bookMap,
  type CellStyle,
  DEFAULT_COL_WIDTH,
  readColWidths,
  readStyles,
} from '@app/sheet'
import type { YKV } from '@app/ykv'
import * as Y from 'yjs'
import type { PatchCell } from './calc/protocol'

/** 位置の数（IronCalc の写しと同じ。列は 16,384 まで）。 */
export const posOf = (row: number, col: number) => row * 16_384 + col

export interface MirrorSheet {
  id: string
  name: string
  rows: number
  cols: number
  /** 位置 → 正の A1 のセル（印を当てる前）。 */
  cells: Map<number, A1Cell>
  /** 位置 → 正のセル（式の欄に出す文字を作る）。 */
  entries: Map<number, StoredCellEntry>
}

export type MirrorChange = { full: true } | { full: false; patch: PatchCell[] }

/** 書式と列の幅（TS-5。計算に関わらないので、変わっても計算し直さない）。 */
export interface SheetLooks {
  /** 位置（posOf）→ 書式。 */
  styles: Map<number, CellStyle>
  /** 列の位置 → 幅（px）。 */
  widths: number[]
}

/** 書式と列の幅を入れるシートのキー（変わっても組み立て直さない）。 */
const LOOK_KEYS = new Set(['styles', 'colWidths'])

/** 外した式の理由（画面の表示に使う）。 */
export type ExcludedWhy = 'mark' | 'local' | 'all'

export class SheetMirror {
  readonly doc: Y.Doc
  view!: BookView
  timezone = ''
  sheets: MirrorSheet[] = []
  /** 部屋の印（セルの ID → 指紋）。 */
  marks: Map<string, string> = new Map()
  /** この画面で見つけた、計算できない式のセル（ID → 指紋。式が替われば効かない）。 */
  readonly localExcluded = new Map<string, string>()
  /** 式を全部外す（切り分けをあきらめた・止めた）。 */
  excludeAll = false
  /** 正が変わるたびに進む番号（描き直しの合図）。 */
  version = 0
  readonly #cache: RenderCheckCache = new Map()
  readonly #listeners = new Set<(change: MirrorChange) => void>()
  #pendingFull = false
  #pendingKeys = new Map<string, Set<string>>()
  #scheduled = false
  #subs: (() => void)[] = []
  #timeCells = new Set<string>()
  #destroyed = false
  readonly #looks = new Map<string, SheetLooks>()
  readonly #lookListeners = new Set<() => void>()
  #looksScheduled = false
  /** 書式・幅が変わるたびに進む番号。 */
  looksVersion = 0

  constructor(doc: Y.Doc) {
    this.doc = doc
    this.#rebuild()
    sheetsMap(doc).observeDeep(this.#onSheets)
    bookMap(doc).observe(this.#onStructure)
    sheetsGone(doc).observe(this.#onStructure)
    doc.getArray(CRASH_MARKS_KEY).observe(this.#onStructure)
    doc.on('afterTransaction', this.#onAfter)
  }

  destroy(): void {
    this.#destroyed = true
    sheetsMap(this.doc).unobserveDeep(this.#onSheets)
    bookMap(this.doc).unobserve(this.#onStructure)
    sheetsGone(this.doc).unobserve(this.#onStructure)
    this.doc.getArray(CRASH_MARKS_KEY).unobserve(this.#onStructure)
    this.doc.off('afterTransaction', this.#onAfter)
    for (const off of this.#subs) off()
    this.#subs = []
    this.#listeners.clear()
  }

  /** 書式・列の幅が変わった（描き直すだけ）。 */
  subscribeLooks(fn: () => void): () => void {
    this.#lookListeners.add(fn)
    return () => this.#lookListeners.delete(fn)
  }

  /** シートの書式と列の幅（覚えておき、変わったら読み直す）。 */
  looks(si: number): SheetLooks {
    const ms = this.sheets[si]
    if (!ms) return { styles: new Map(), widths: [] }
    const known = this.#looks.get(ms.id)
    if (known) return known
    const sv = this.view.byId.get(ms.id)
    const styles = new Map<number, CellStyle>()
    const widths = new Array<number>(ms.cols).fill(DEFAULT_COL_WIDTH)
    if (sv) {
      for (const [k, st] of readStyles(this.doc, ms.id)) {
        const c = parseCellKey(k)!
        const row = sv.rows.index.get(c.rowId)
        const col = sv.cols.index.get(c.colId)
        if (row !== undefined && col !== undefined) styles.set(posOf(row, col), st)
      }
      for (const [colId, w] of readColWidths(this.doc, ms.id)) {
        const col = sv.cols.index.get(colId)
        if (col !== undefined) widths[col] = w
      }
    }
    const out = { styles, widths }
    this.#looks.set(ms.id, out)
    return out
  }

  #lookChanged() {
    this.#looks.clear()
    if (this.#looksScheduled || this.#destroyed) return
    this.#looksScheduled = true
    queueMicrotask(() => {
      this.#looksScheduled = false
      if (this.#destroyed) return
      this.looksVersion++
      for (const fn of this.#lookListeners) fn()
    })
  }

  subscribe(fn: (change: MirrorChange) => void): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  /** 時刻の関数（NOW・TODAY）を使う式があるか（S7: 1分ごとに計算し直す）。 */
  get usesTime(): boolean {
    return this.#timeCells.size > 0
  }

  // ---------------------------------------------------------------- 読む

  /** 計算の写しに渡す、今の A1 のブック（印と、この画面で外した式を当てた後）。 */
  toA1Book(): A1Book {
    let usesTime = false
    const sheets = this.sheets.map((s) => {
      const cells = [...s.cells.values()].map((c) => this.engineCell(c)).sort((x, y) => x.row - y.row || x.col - y.col)
      if (cells.some((c) => c.usesTime)) usesTime = true
      return { name: s.name, rows: s.rows, cols: s.cols, cells }
    })
    return usesTime ? { timezone: this.timezone, sheets, usesTime: true } : { timezone: this.timezone, sheets }
  }

  /** 計算できない式として外すか（外すなら、その理由）。 */
  excludedWhy(cell: A1Cell): ExcludedWhy | null {
    if (!cell.mark || !cell.id || !cell.input.startsWith('=')) return null
    if (this.marks.get(cell.id) === cell.mark) return 'mark'
    if (this.localExcluded.get(cell.id) === cell.mark) return 'local'
    if (this.excludeAll) return 'all'
    return null
  }

  /** IronCalc に渡す形（外す式は、式の文字を文字の値にする）。 */
  engineCell(cell: A1Cell): A1Cell {
    if (!this.excludedWhy(cell)) return cell
    return { ...cell, input: engineInputForValue(cell.input), blocked: ['engine_crash'] }
  }

  cellAt(si: number, row: number, col: number): A1Cell | undefined {
    return this.sheets[si]?.cells.get(posOf(row, col))
  }

  entryAt(si: number, row: number, col: number): StoredCellEntry | undefined {
    return this.sheets[si]?.entries.get(posOf(row, col))
  }

  /** 式の欄・セルの直しに出す文字（打ち直すと同じ値になる形）。空のセルは ''。 */
  editText(si: number, row: number, col: number): string {
    const e = this.entryAt(si, row, col)
    return e ? editTextOf(this.view, e) : ''
  }

  /** 外した式の数（印・この画面・全部）。 */
  excludedCount(): number {
    let n = 0
    for (const s of this.sheets) for (const c of s.cells.values()) if (this.excludedWhy(c)) n++
    return n
  }

  /** 外した式のセル（印のもの）の ID（編集の人の「印を外して、計算し直す」）。 */
  markedIds(): string[] {
    const out: string[] = []
    for (const s of this.sheets)
      for (const c of s.cells.values()) if (c.id && this.excludedWhy(c) === 'mark') out.push(c.id)
    return out
  }

  /** この画面だけで外す式を足す・空にする（閲覧の人、印の上限の後）。全部を組み立て直す。 */
  setLocalExcluded(cells: Iterable<A1Cell>, replace = false): void {
    if (replace) this.localExcluded.clear()
    for (const c of cells) if (c.id && c.mark) this.localExcluded.set(c.id, c.mark)
    this.#emitFull()
  }

  setExcludeAll(on: boolean): void {
    if (this.excludeAll === on) return
    this.excludeAll = on
    this.#emitFull()
  }

  // ---------------------------------------------------------------- 見張り

  readonly #onSheets = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    let full = false
    for (const ev of events) {
      // セルと数の形の配列の中の変化は、`@app/ykv` の知らせで拾う（速い道）。書式と列の幅は計算に関わらないので、描き直す
      // だけ（TS-5）。ほかは全部、組み立て直し。
      const t = ev.target
      if (
        (t instanceof Y.Array || t instanceof Y.Map) &&
        t.parent instanceof Y.Map &&
        t.parent.parent instanceof Y.Map
      ) {
        const key = keyInParent(t)
        if (key === 'cells' || key === 'formats') continue
        if (key !== null && LOOK_KEYS.has(key)) {
          this.#lookChanged()
          continue
        }
      }
      // シートのマップに書式・幅の入れ物だけを足した（TS-5 より前のシートに、初めて書いた）。
      const keys = (ev as Y.YMapEvent<unknown>).keysChanged
      if (t instanceof Y.Map && keys?.size > 0 && [...keys].every((k) => LOOK_KEYS.has(k))) {
        this.#lookChanged()
        continue
      }
      full = true
    }
    if (full) this.#pendingFull = true
    this.#schedule()
  }

  readonly #onStructure = () => {
    this.#pendingFull = true
    this.#schedule()
  }

  readonly #onAfter = () => {
    if (this.#pendingFull || this.#pendingKeys.size) this.#schedule()
  }

  #schedule() {
    if (this.#scheduled || this.#destroyed) return
    this.#scheduled = true
    queueMicrotask(() => {
      this.#scheduled = false
      if (!this.#destroyed) this.#flush()
    })
  }

  #flush() {
    if (this.#pendingFull) {
      this.#pendingFull = false
      this.#pendingKeys.clear()
      this.#rebuild()
      this.#emit({ full: true })
      return
    }
    if (this.#pendingKeys.size === 0) return
    const pending = this.#pendingKeys
    this.#pendingKeys = new Map()
    const patch: PatchCell[] = []
    for (const [sheetId, keys] of pending) {
      const si = this.sheets.findIndex((s) => s.id === sheetId)
      if (si < 0) continue
      const ms = this.sheets[si]
      const sv = this.view.byId.get(sheetId)
      if (!sv) continue
      const cells = cellsKv(this.doc, sheetId)
      const fmts = formatsKv(this.doc, sheetId)
      for (const key of keys) {
        const k = parseCellKey(key)
        if (!k) continue
        const row = sv.rows.index.get(k.rowId)
        const col = sv.cols.index.get(k.colId)
        if (row === undefined || col === undefined) continue
        const p = posOf(row, col)
        const rec = cells.get(key)
        const numFmt = parseNumFmtCode(fmts?.get(key)) ?? undefined
        let next: A1Cell | null = null
        if (rec !== undefined && isCellRecord(rec)) {
          const entry: StoredCellEntry = { sheetId, rowId: k.rowId, colId: k.colId, cell: rec as Cell, numFmt }
          const r = renderCell(this.view, entry, { cache: this.#cache })
          ms.entries.set(p, entry)
          next = r?.cell ?? null
        } else {
          ms.entries.delete(p)
        }
        const before = ms.cells.get(p)
        if (before?.id) this.#timeCells.delete(before.id)
        if (next) {
          ms.cells.set(p, next)
          if (next.usesTime && next.id) this.#timeCells.add(next.id)
        } else if (!before) {
          continue
        } else {
          ms.cells.delete(p)
        }
        patch.push({ sheet: si, row, col, cell: next ? this.engineCell(next) : null })
      }
    }
    if (patch.length) this.#emit({ full: false, patch })
  }

  #emit(change: MirrorChange) {
    this.version++
    for (const fn of this.#listeners) fn(change)
  }

  #emitFull() {
    this.version++
    for (const fn of this.#listeners) fn({ full: true })
  }

  /** 全部を読み直す（行・列・シートの変化の後）。セルの配列の見張りも付け直す。 */
  #rebuild() {
    for (const off of this.#subs) off()
    this.#subs = []
    this.#looks.clear()
    this.view = readBookView(this.doc)
    this.timezone = readTimezone(this.doc)
    this.marks = readCrashMarks(this.doc)
    this.#timeCells.clear()
    this.sheets = this.view.sheets.map((sv) => ({
      id: sv.id,
      name: sv.name,
      rows: sv.rows.live.length,
      cols: sv.cols.live.length,
      cells: new Map(),
      entries: new Map(),
    }))
    for (const e of readCells(this.doc, this.view)) {
      const r = renderCell(this.view, e, { cache: this.#cache })
      if (!r) continue
      const ms = this.sheets[r.sheet]
      const p = posOf(r.cell.row, r.cell.col)
      ms.cells.set(p, r.cell)
      ms.entries.set(p, e)
      if (r.cell.usesTime && r.cell.id) this.#timeCells.add(r.cell.id)
    }
    for (const sv of this.view.sheets) {
      this.#watch(sv.id, cellsKv(this.doc, sv.id))
      const f = formatsKv(this.doc, sv.id)
      if (f) this.#watch(sv.id, f)
    }
  }

  #watch<V>(sheetId: string, kv: YKV<V>) {
    const fn = (changes: Map<string, V | undefined>) => {
      let set = this.#pendingKeys.get(sheetId)
      if (!set) {
        set = new Set()
        this.#pendingKeys.set(sheetId, set)
      }
      for (const key of changes.keys()) set.add(key)
      this.#schedule()
    }
    kv.observe(fn)
    this.#subs.push(() => kv.unobserve(fn))
  }
}

function keyInParent(t: { parent: unknown }): string | null {
  const parent = t.parent
  if (!(parent instanceof Y.Map)) return null
  for (const [k, v] of parent.entries()) if (v === t) return k
  return null
}

/** 数を、打ち直せる短い形にする（浮動小数の誤差を 15 桁で丸める）。 */
const plain = (n: number) => String(Number(n.toPrecision(15)))

/** セルを、打ち直すと同じ値になる文字にする（式の欄・直すときの中身）。 */
export function editTextOf(view: BookView, e: StoredCellEntry): string {
  const cell = e.cell
  if (isFormulaCell(cell)) return renderFormula(view, e.sheetId, cell)
  const v = cell.v
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') {
    const f = e.numFmt
    if (f && isDateTimeKind(f.kind)) return formatDateTime(v, f) ?? plain(v)
    if (f?.kind === 'percent') return `${plain(v * 100)}%`
    if (f?.kind === 'currency') return v < 0 ? `-¥${plain(-v)}` : `¥${plain(v)}`
    return plain(v)
  }
  // 文字: 打ち直すと文字のまま入らない（数・式・日付などに読まれる、' で始まる）なら、前に ' を付ける。
  const it = interpretInput(v)
  return it.kind === 'value' && it.value === v && it.format === undefined ? v : `'${v}`
}
