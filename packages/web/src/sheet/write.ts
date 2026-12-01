// 画面からの書き込み（打つ・貼る・消す）と、取り消し（自分の分だけ。TS-4）。
//
// - 打った文字は `@app/sheet` の読み替え（interpretInput、storeFormula）で、部屋・道具と同じに読む（S4・S14）。
// - **1回の操作は、1つの取引**（1つの更新）。シートの外へ書く・式が外を指すときは、上限（1万行・200 列）の内なら、同じ取引で
//   行・列を足してから書く（S20）。越えるなら書かない。
// - 書くのは、セルの値か数の形の配列だけ（`@app/ykv`。自分が知っている生きた項目を消して終わりに足す。片づけはしない）。
//   見え方（BookView）は、画面が持っているもの（SheetMirror）を使う（書くたびに1万行を並べ直さない）。
// - **取り消しは、自分の書き込みだけ**: 書く前と後のセルを ID で控え、取り消すときは、今の中身が自分の書いた後のままの
//   セルだけを、前に戻す（ほかの人が後から書いたセルは戻さない。戻せなかった数を返す）。消えた行・列のセルは戻さない。
import {
  type BookView,
  type CellRecord,
  type CellValue,
  cellKey,
  cellsKv,
  formatsKv,
  growSheet,
  interpretInput,
  MAX_COLS,
  MAX_ROWS,
  type NumFmt,
  numFmtCode,
  readBookView,
  sheetsMap,
  type StoreError,
  storeFormula,
  applyStylePatch,
  parseStyleCode,
  styleCode,
  type StylePatch,
  stylesKv,
} from '@app/sheet'
import * as Y from 'yjs'

export interface TextWrite {
  row: number
  col: number
  text: string
  /** 外から貼った文字: `=` で始まっても式にしない（文字として入れる）。 */
  literal?: boolean
}

export type WriteError =
  | { code: 'ref_out_of_range'; detail: string; row?: number; col?: number }
  | { code: 'formula'; error: StoreError; row: number; col: number }

export type WriteResult = { ok: true; entry: HistoryEntry | null } | { ok: false; error: WriteError }

interface Planned {
  row: number
  col: number
  /** undefined は値に触らない。null は空にする。 */
  cell?: CellRecord | null
  numFmt?: NumFmt | null
  /** 書式の文字（TS-5）。'' は外す。undefined は触らない。 */
  style?: string
}

/** 書く前・後の1つのセル（ID で持つ）。値と数の形は、配列に入っている形のまま。 */
export interface CellSnap {
  rowId: string
  colId: string
  cell: CellRecord | undefined
  fmt: string | undefined
  /** 書式（TS-5）。 */
  style?: string | undefined
}

/** セルの書き込みの取り消しの項目。 */
export interface CellEntry {
  kind?: 'cells'
  sheetId: string
  before: CellSnap[]
  after: CellSnap[]
}

/**
 * 行・列・シート・列の幅の操作の取り消しの項目（TS-5。structure.ts）。`undo`・`redo` は、今の中身がこの画面の操作の後の
 * ままのときだけ戻し、戻せたかを返す（ほかの人が後から変えていたら、何もしない）。
 */
export interface OpEntry {
  kind: 'op'
  sheetId: string
  undo(): boolean
  redo(): boolean
}

export type HistoryEntry = CellEntry | OpEntry

function plan(view: BookView, sheetId: string, writes: readonly TextWrite[]) {
  const out: Planned[] = []
  const grow = new Map<string, { rows: number; cols: number }>()
  for (const w of writes) {
    const it = w.literal
      ? w.text === ''
        ? ({ kind: 'empty' } as const)
        : ({ kind: 'value', value: w.text, format: undefined } as const)
      : interpretInput(w.text)
    if (it.kind === 'empty') out.push({ row: w.row, col: w.col, cell: null })
    else if (it.kind === 'formula') {
      const r = storeFormula(view, sheetId, it.text)
      if (r.ok) out.push({ row: w.row, col: w.col, cell: r.cell })
      else if (r.error.code === 'needs_growth') {
        for (const g of r.error.grow) {
          const cur = grow.get(g.sheetId) ?? { rows: 0, cols: 0 }
          grow.set(g.sheetId, { rows: Math.max(cur.rows, g.rows), cols: Math.max(cur.cols, g.cols) })
        }
        out.push({ row: w.row, col: w.col })
      } else return { error: { code: 'formula', error: r.error, row: w.row, col: w.col } as WriteError }
    } else {
      const v: CellValue = it.value
      // 打った文字から形が決まるとき（¥1,000、10:30）は、値と形を一緒に書く。決まらないときは、形に触らない。
      out.push({ row: w.row, col: w.col, cell: { v }, numFmt: it.format })
    }
  }
  return { planned: out, grow }
}

/**
 * 打った・貼った文字を書く。1つの取引。式の間違い・断る関数は、何も書かずに返す（どのセルか）。
 * view は、今の見え方（SheetMirror.view）。広げたときは、読み直す。
 */
export function writeTexts(
  doc: Y.Doc,
  sheetId: string,
  view: BookView,
  writes: readonly TextWrite[],
  origin: unknown,
): WriteResult {
  if (writes.length === 0) return { ok: true, entry: null }
  let sv = view.byId.get(sheetId)
  if (!sv) return { ok: false, error: { code: 'ref_out_of_range', detail: 'no sheet' } }
  // 書くセルがシートの外なら、先に広げる大きさを決める（S20）。
  let rows = sv.rows.live.length
  let cols = sv.cols.live.length
  for (const w of writes) {
    if (w.row >= MAX_ROWS || w.col >= MAX_COLS || w.row < 0 || w.col < 0)
      return {
        ok: false,
        error: { code: 'ref_out_of_range', detail: `${MAX_ROWS}×${MAX_COLS}`, row: w.row, col: w.col },
      }
    rows = Math.max(rows, w.row + 1)
    cols = Math.max(cols, w.col + 1)
  }
  // 先に、今の見え方で読んでみる（式の間違いなら、広げる前に何も書かずに返す）。
  const first = plan(view, sheetId, writes)
  if ('error' in first) return { ok: false, error: first.error! }
  let result: WriteResult = { ok: true, entry: null }
  doc.transact(() => {
    let v = view
    if (rows > sv!.rows.live.length || cols > sv!.cols.live.length) {
      growSheet(doc, sheetId, rows, cols)
      v = readBookView(doc)
      sv = v.byId.get(sheetId)!
    }
    let p = plan(v, sheetId, writes)
    if ('error' in p) {
      result = { ok: false, error: p.error! }
      return
    }
    if (p.grow.size) {
      // 式が外を指す: 指す先のシートを広げて、もう一度読む（広げた後は、needs_growth は出ない）。
      for (const [sid, g] of p.grow) growSheet(doc, sid, g.rows, g.cols)
      v = readBookView(doc)
      sv = v.byId.get(sheetId)!
      p = plan(v, sheetId, writes)
      if ('error' in p) {
        result = { ok: false, error: p.error! }
        return
      }
    }
    result = { ok: true, entry: put(doc, sheetId, v, p.planned, origin) }
  }, origin)
  return result
}

/** 選んだセルの書式を変える（TS-5。太字だけ、色だけ。ほかの項目はセルごとのまま）。 */
export function styleCells(
  doc: Y.Doc,
  sheetId: string,
  view: BookView,
  cells: readonly { row: number; col: number }[],
  patch: StylePatch,
  origin: unknown,
): HistoryEntry | null {
  const sv = view.byId.get(sheetId)
  if (!sv) return null
  const sk = stylesKv(doc, sheetId)
  let entry: HistoryEntry | null = null
  doc.transact(() => {
    entry = put(
      doc,
      sheetId,
      view,
      cells.map(({ row, col }) => {
        const rowId = sv.rows.live[row]
        const colId = sv.cols.live[col]
        const cur = rowId && colId ? parseStyleCode(sk?.get(cellKey(rowId, colId))) : null
        return { row, col, style: styleCode(applyStylePatch(cur, patch)) }
      }),
      origin,
    )
  }, origin)
  return entry
}

/** 選んだセルの数の形を変える（TS-5。null は標準）。値に触らない。 */
export function formatCells(
  doc: Y.Doc,
  sheetId: string,
  view: BookView,
  cells: readonly { row: number; col: number }[],
  numFmt: NumFmt | null,
  origin: unknown,
): HistoryEntry | null {
  let entry: HistoryEntry | null = null
  doc.transact(() => {
    entry = put(
      doc,
      sheetId,
      view,
      cells.map(({ row, col }) => ({ row, col, numFmt })),
      origin,
    )
  }, origin)
  return entry
}

/** セルを空にする（Delete）。 */
export function clearCells(
  doc: Y.Doc,
  sheetId: string,
  view: BookView,
  cells: readonly { row: number; col: number }[],
  origin: unknown,
): HistoryEntry | null {
  let entry: HistoryEntry | null = null
  doc.transact(() => {
    entry = put(
      doc,
      sheetId,
      view,
      cells.map((c) => ({ row: c.row, col: c.col, cell: null })),
      origin,
    )
  }, origin)
  return entry
}

function snap(doc: Y.Doc, sheetId: string, rowId: string, colId: string): CellSnap {
  const key = cellKey(rowId, colId)
  const cell = cellsKv(doc, sheetId).get(key)
  const fmt = formatsKv(doc, sheetId)?.get(key)
  const style = stylesKv(doc, sheetId)?.get(key)
  return { rowId, colId, cell: cell === undefined ? undefined : structuredClone(cell), fmt, style }
}

function ensureStyles(doc: Y.Doc, sheetId: string) {
  let sk = stylesKv(doc, sheetId)
  if (!sk) {
    sheetsMap(doc).get(sheetId)!.set('styles', new Y.Array())
    sk = stylesKv(doc, sheetId)!
  }
  return sk
}

function ensureFormats(doc: Y.Doc, sheetId: string) {
  let fk = formatsKv(doc, sheetId)
  if (!fk) {
    sheetsMap(doc).get(sheetId)!.set('formats', new Y.Array())
    fk = formatsKv(doc, sheetId)!
  }
  return fk
}

function put(doc: Y.Doc, sheetId: string, view: BookView, planned: Planned[], origin: unknown): HistoryEntry | null {
  const sv = view.byId.get(sheetId)
  if (!sv) return null
  const kv = cellsKv(doc, sheetId)
  const set = new Map<string, CellRecord>()
  const clear = new Set<string>()
  const fset = new Map<string, string>()
  const fclear = new Set<string>()
  const sset = new Map<string, string>()
  const sclear = new Set<string>()
  const ids = new Map<string, { rowId: string; colId: string }>()
  for (const p of planned) {
    const rowId = sv.rows.live[p.row]
    const colId = sv.cols.live[p.col]
    if (!rowId || !colId) continue
    const key = cellKey(rowId, colId)
    ids.set(key, { rowId, colId })
    if (p.cell === null) {
      set.delete(key)
      if (kv.has(key)) clear.add(key)
    } else if (p.cell !== undefined) {
      clear.delete(key)
      set.set(key, p.cell)
    }
    if (p.numFmt === null) {
      fset.delete(key)
      fclear.add(key)
    } else if (p.numFmt !== undefined) {
      fclear.delete(key)
      fset.set(key, numFmtCode(p.numFmt))
    }
    if (p.style === '') {
      sset.delete(key)
      sclear.add(key)
    } else if (p.style !== undefined) {
      sclear.delete(key)
      sset.set(key, p.style)
    }
  }
  const before = [...ids.values()].map((k) => snap(doc, sheetId, k.rowId, k.colId))
  kv.deleteMany(clear, origin)
  kv.setMany(set, origin)
  if (fset.size || fclear.size) {
    const fk = fset.size ? ensureFormats(doc, sheetId) : formatsKv(doc, sheetId)
    fk?.deleteMany(fclear, origin)
    fk?.setMany(fset, origin)
  }
  if (sset.size || sclear.size) {
    const sk = sset.size ? ensureStyles(doc, sheetId) : stylesKv(doc, sheetId)
    // 変わらないセルは書かない（構造を増やさない）。
    sk?.deleteMany(
      [...sclear].filter((k) => sk.has(k)),
      origin,
    )
    sk?.setMany(
      [...sset].filter(([k, v]) => sk.get(k) !== v),
      origin,
    )
  }
  const after = [...ids.values()].map((k) => snap(doc, sheetId, k.rowId, k.colId))
  const changed = before.filter((b, i) => !sameSnap(b, after[i]))
  if (changed.length === 0) return null
  const keep = new Set(changed.map((c) => cellKey(c.rowId, c.colId)))
  return {
    sheetId,
    before: before.filter((b) => keep.has(cellKey(b.rowId, b.colId))),
    after: after.filter((a) => keep.has(cellKey(a.rowId, a.colId))),
  }
}

const sameSnap = (a: CellSnap, b: CellSnap) =>
  JSON.stringify([a.cell, a.fmt, a.style ?? null]) === JSON.stringify([b.cell, b.fmt, b.style ?? null])

/** 自分の書き込みの取り消し・やり直し（この画面が行った書き込みだけ）。 */
export class SheetHistory {
  readonly #doc: Y.Doc
  readonly #origin: unknown
  #undo: HistoryEntry[] = []
  #redo: HistoryEntry[] = []
  static readonly MAX = 100

  constructor(doc: Y.Doc, origin: unknown) {
    this.#doc = doc
    this.#origin = origin
  }

  get canUndo() {
    return this.#undo.length > 0
  }
  get canRedo() {
    return this.#redo.length > 0
  }

  push(entry: HistoryEntry | null) {
    if (!entry) return
    this.#undo.push(entry)
    if (this.#undo.length > SheetHistory.MAX) this.#undo.shift()
    this.#redo = []
  }

  /** 取り消す。戻したセルの数と、ほかの人が後から書いたので戻さなかった数。 */
  undo(): { applied: number; skipped: number; sheetId: string; first?: CellSnap; op?: true } | null {
    const e = this.#undo.pop()
    if (!e) return null
    const r =
      e.kind === 'op'
        ? e.undo()
          ? { applied: 1, skipped: 0, sheetId: e.sheetId, op: true as const }
          : { applied: 0, skipped: 1, sheetId: e.sheetId, op: true as const }
        : this.#apply(e.sheetId, e.after, e.before)
    this.#redo.push(e)
    return r
  }

  redo(): { applied: number; skipped: number; sheetId: string; first?: CellSnap; op?: true } | null {
    const e = this.#redo.pop()
    if (!e) return null
    const r =
      e.kind === 'op'
        ? e.redo()
          ? { applied: 1, skipped: 0, sheetId: e.sheetId, op: true as const }
          : { applied: 0, skipped: 1, sheetId: e.sheetId, op: true as const }
        : this.#apply(e.sheetId, e.before, e.after)
    this.#undo.push(e)
    return r
  }

  /** `expect` のままのセルだけを `to` にする。 */
  #apply(sheetId: string, expect: CellSnap[], to: CellSnap[]) {
    const doc = this.#doc
    let applied = 0
    let skipped = 0
    let first: CellSnap | undefined
    const view = readBookView(doc)
    const sv = view.byId.get(sheetId)
    if (!sv) return { applied: 0, skipped: expect.length, sheetId }
    doc.transact(() => {
      const kv = cellsKv(doc, sheetId)
      expect.forEach((exp, i) => {
        const target = to[i]
        // 消えた行・列のセルは戻さない（見えないセルを作らない）。
        if (!sv.rows.index.has(exp.rowId) || !sv.cols.index.has(exp.colId)) {
          skipped++
          return
        }
        const now = snap(doc, sheetId, exp.rowId, exp.colId)
        if (!sameSnap(now, exp)) {
          skipped++
          return
        }
        const key = cellKey(exp.rowId, exp.colId)
        // 値が同じなら書かない（書式・数の形だけの取り消しで、値の構造を増やさない）。
        if (JSON.stringify(now.cell) !== JSON.stringify(target.cell)) {
          if (target.cell === undefined) kv.deleteMany([key], this.#origin)
          else kv.setMany([[key, structuredClone(target.cell)]], this.#origin)
        }
        if (now.fmt !== target.fmt) {
          if (target.fmt === undefined) formatsKv(doc, sheetId)?.deleteMany([key], this.#origin)
          else ensureFormats(doc, sheetId).setMany([[key, target.fmt]], this.#origin)
        }
        if ((now.style ?? undefined) !== (target.style ?? undefined)) {
          if (target.style === undefined) stylesKv(doc, sheetId)?.deleteMany([key], this.#origin)
          else ensureStyles(doc, sheetId).setMany([[key, target.style]], this.#origin)
        }
        applied++
        first ??= target
      })
    }, this.#origin)
    return { applied, skipped, sheetId, first }
  }
}
