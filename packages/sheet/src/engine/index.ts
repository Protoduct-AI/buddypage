// IronCalc（`@ironcalc/wasm`、版は version.ts で固定）を包む所。`@app/sheet/engine` として読む。
// **部屋（Durable Object）と本体の Worker は、これを読み込まない**（S2。`@app/sheet` の入口は IronCalc を読まない。テスト）。
// 動かす所: 画面の Web Worker、公開リンクの画面、計算だけの Worker（TS-2b）。
//
// 決まり:
//   - 地域・言語は全員 `en`、時間帯はブックに1つ（S4）。モデルの名前は全員 `Book`（`CELL("filename")` が名前を返すため）。
//   - 時刻（S7）: 計算の間だけ `Date.now` を差し替える。値は「分に切り下げた今」に **30 秒を足したもの**。IronCalc は時刻を
//     表示するとき秒の下を切り捨てるので、ちょうどの分を渡すと、1日の約半分の分で1分前に見える（TS-1 で測った: 1,440 分の
//     うち 704 分。30 秒を足すと 0 分）。全員が同じ分なら同じ値になる。`evaluatedAt` は切り下げた分を返す。
//   - 乱数: 乱数の関数は書く前に断る（S6）。それでも届いたときのために、計算の間だけ `Math.random` を、毎回同じ種から始まる
//     乱数に差し替える（全員で同じ結果にする守りの2つめ）。
//   - 組み立て（S11）: 値は型つきで渡す（文字はいつも `'` 付き。S10）。日付・時刻の形のセルは、IronCalc には小数の形を当て、
//     表示はこちらで作る（numfmt.ts の理由）。
//   - 少しずつ当てる（S11）: 行・列の変更は IronCalc の出し入れで当て（速い）、その後、全部のセルを正の A1 と比べて、違う
//     セルだけ当て直す（IronCalc の消し方は範囲の端で `#REF!` にするが、当方は縮める。正は Yjs）。出し入れの手がかり（hints）は
//     速さのためだけで、無くても、間違っていても、結果は作り直しと同じ（テスト）。

import { getTokens, initSync, Model } from '@ironcalc/wasm'
import type { A1Book, A1Cell } from '../a1book'
import { formatDateTime, isDateTimeKind, type NumFmt, numFmtCode } from '../numfmt'

export { getTokens, Model }

export const ENGINE_LOCALE = 'en'
export const ENGINE_LANGUAGE = 'en'
export const MODEL_NAME = 'Book'

let ready = false
let broken = false

/**
 * IronCalc が wasm の中で止まった（Rust の panic、メモリー切れ。`RuntimeError: Unreachable…`）後の誤り。その後は、同じ
 * wasm の実体の上では、新しいモデルも作れないことがある（TS-1 で確かめた: 止まった後に `new Model` も止まった）。
 * `@ironcalc/wasm` の糊（wasm.js）は実体を1つだけ持つので、**直すには JS の実体ごと作り直す**（画面は Web Worker を作り直す。
 * 計算の Worker は、要求ごとに新しい実体を作る。TS-2b・TS-4）。
 */
export class EngineBrokenError extends Error {
  constructor(cause: unknown) {
    super(`IronCalc stopped inside wasm; restart the worker: ${String(cause)}`)
    this.name = 'EngineBrokenError'
  }
}

/** IronCalc を使えるようにする。画面と workerd は組み立て済みの `WebAssembly.Module`、bun はバイト列を渡す。2回目からは何もしない。 */
export function initEngine(module: WebAssembly.Module | ArrayBufferView | ArrayBuffer): void {
  if (ready) return
  initSync({ module })
  ready = true
}

/** 使えるか（初期化済みで、wasm の中で止まっていない）。 */
export const isEngineReady = () => ready && !broken
export const isEngineBroken = () => broken

/** wasm の中で止まった誤りか（`WebAssembly.RuntimeError`）。 */
function isTrap(e: unknown): boolean {
  return e instanceof WebAssembly.RuntimeError
}

/** IronCalc を呼ぶ。wasm の中で止まったら、壊れた印を付けて `EngineBrokenError` を投げる。 */
function guarded<T>(fn: () => T): T {
  if (broken) throw new EngineBrokenError('the engine already stopped')
  try {
    return fn()
  } catch (e) {
    if (isTrap(e)) {
      broken = true
      throw new EngineBrokenError(e)
    }
    throw e
  }
}

const FULL_ROW = 1_048_576
const FULL_COL = 16_384

/**
 * IronCalc 自身の読み取り（`getTokens`）で、列全体・行全体の範囲が残っていないかを見る（組み立ての守りの2つめ。1つめは
 * a1book.ts がシートの大きさに直すこと）。残っていれば、その式は IronCalc に渡さない（大きな配列でメモリーが尽きて止まる）。
 */
export function hasUnboundedRange(input: string): boolean {
  if (!input.startsWith('=')) return false
  for (const t of getTokens(input)) {
    const tk = t.token as unknown
    if (tk === null || typeof tk !== 'object' || !('Range' in tk)) continue
    const r = (tk as { Range: { left: { row: number; column: number }; right: { row: number; column: number } } }).Range
    const rows = Math.abs(r.right.row - r.left.row) + 1
    const cols = Math.abs(r.right.column - r.left.column) + 1
    if (rows >= FULL_ROW || cols >= FULL_COL) return true
  }
  return false
}

const MINUTE_MS = 60_000
/** 時刻の関数に渡す時刻のずらし（上の決まり）。 */
export const ENGINE_CLOCK_OFFSET_MS = 30_000

/** 計算に使う分（切り下げ）。`sheet_read` の `evaluated_at`。 */
export function evaluationMinute(nowMs: number): number {
  return Math.floor(nowMs / MINUTE_MS) * MINUTE_MS
}

function seeded(): () => number {
  let s = 0x2545f491
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0
    return s / 2 ** 32
  }
}

/** 計算の間だけ、時刻と乱数を差し替えて fn を呼ぶ。終わったら（例外でも）元に戻す。 */
export function withEngineEnv<T>(nowMs: number, fn: () => T): T {
  const realNow = Date.now
  const realRandom = Math.random
  const t = evaluationMinute(nowMs) + ENGINE_CLOCK_OFFSET_MS
  Date.now = () => t
  Math.random = seeded()
  try {
    return fn()
  } finally {
    Date.now = realNow
    Math.random = realRandom
  }
}

/** 日付・時刻の形のセルに、IronCalc 側で当てる形（値をそのまま読めるように、小数9桁。1日の 9桁は約 0.09 ms）。 */
const LOSSLESS_CODE = '0.000000000'

function engineCode(f: NumFmt | undefined): string {
  if (!f) return 'general'
  return isDateTimeKind(f.kind) ? LOSSLESS_CODE : numFmtCode(f)
}

/** 式を比べるための形: 文字列とシート名の外の空白を外し、大文字にする（IronCalc の内容の書き方と比べる）。 */
export function canonicalInput(s: string): string {
  if (!s.startsWith('=')) return s
  let out = ''
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < s.length) {
        if (s[j] === ch) {
          if (s[j + 1] === ch) j += 2
          else break
        } else j++
      }
      out += s.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (!/[\s\u0085]/u.test(ch)) out += ch.toUpperCase()
    i++
  }
  return out
}

export type AxisHint =
  | { sheet: number; axis: 'rows' | 'cols'; op: 'insert'; at: number; count: number }
  | { sheet: number; axis: 'rows' | 'cols'; op: 'delete'; at: number; count: number }
  /** from から count 個を、to（動かす前の並びでの位置。その前に置く）へ。 */
  | { sheet: number; axis: 'rows' | 'cols'; op: 'move'; from: number; count: number; to: number }

/** 手がかりが、長さ n の並びに当てられる形か。 */
export function validHint(h: AxisHint, n: number): boolean {
  const int = (x: number) => Number.isInteger(x) && x >= 0
  if (!int(h.count) || h.count === 0) return false
  if (h.op === 'insert') return int(h.at) && h.at <= n
  if (h.op === 'delete') return int(h.at) && h.at + h.count <= n
  // 動かす: 動かす塊の中（自分の中）へは動かさない。
  return int(h.from) && int(h.to) && h.from + h.count <= n && h.to <= n && (h.to <= h.from || h.to >= h.from + h.count)
}

/** 位置（0 始まり）を、出し入れの後の位置に直す。消えたら -1。 */
export function transformIndex(i: number, h: AxisHint): number {
  if (h.op === 'insert') return i >= h.at ? i + h.count : i
  if (h.op === 'delete') {
    if (i < h.at) return i
    if (i < h.at + h.count) return -1
    return i - h.count
  }
  const target = h.to > h.from ? h.to - h.count : h.to
  const delta = target - h.from
  if (i >= h.from && i < h.from + h.count) return i + delta
  if (delta > 0 && i >= h.from + h.count && i < h.from + h.count + delta) return i - h.count
  if (delta < 0 && i >= h.from + delta && i < h.from) return i + h.count
  return i
}

const pos = (row: number, col: number) => row * 16_384 + col

interface SheetState {
  name: string
  rows: number
  cols: number
  /** 位置 → セル（正の A1）。 */
  cells: Map<number, A1Cell>
}

function stateOf(book: A1Book): SheetState[] {
  return book.sheets.map((s) => ({
    name: s.name,
    rows: s.rows,
    cols: s.cols,
    cells: new Map(s.cells.map((c) => [pos(c.row, c.col), c])),
  }))
}

export interface UpdateResult {
  /** 全部を作り直したか（時間帯・シートの並びや名前が変わったとき）。 */
  rebuilt: boolean
  /** 当て直したセルの数（作り直しのときは全部）。 */
  set: number
  cleared: number
}

/** IronCalc のモデル（写し）。正の A1 のブックから組み立て、少しずつ当てる。 */
export class LiveSheetModel {
  #model: Model
  #timezone: string
  #sheets: SheetState[]
  #evaluatedAt: number
  /** IronCalc がシートの名前を受けなかったシート（Unicode の大文字と小文字の決まりの違いなど。式からは #REF! に見える）。 */
  readonly nameMismatch: string[] = []
  /** 列全体・行全体の範囲が残っていたので、文字として入れたセル（`hasUnboundedRange`）。 */
  readonly unbounded: { sheet: number; row: number; col: number }[] = []

  private constructor(model: Model, timezone: string, sheets: SheetState[], evaluatedAt: number) {
    this.#model = model
    this.#timezone = timezone
    this.#sheets = sheets
    this.#evaluatedAt = evaluatedAt
  }

  /** 作り直す。 */
  static build(book: A1Book, nowMs: number): LiveSheetModel {
    if (!ready) throw new Error('@app/sheet/engine: call initEngine first')
    const sheets = stateOf(book)
    return guarded(() =>
      withEngineEnv(nowMs, () => {
        const model = new Model(MODEL_NAME, ENGINE_LOCALE, book.timezone, ENGINE_LANGUAGE)
        const live = new LiveSheetModel(model, book.timezone, sheets, evaluationMinute(nowMs))
        live.#nameSheets()
        model.pauseEvaluation()
        try {
          sheets.forEach((s, si) => {
            for (const c of s.cells.values()) live.#setCell(si, c)
          })
        } finally {
          model.resumeEvaluation()
        }
        model.evaluate()
        return live
      }),
    )
  }

  #nameSheets() {
    const m = this.#model
    const finals = new Set(this.#sheets.map((s) => s.name.toUpperCase()))
    // 1回目に、最後の名前と重ならない仮の名前を付けてから、最後の名前にする（IronCalc の既定の名前 Sheet2 などとの重なりを避ける）。
    const temp = (i: number) => {
      let t = `tmp${i}`
      while (finals.has(t.toUpperCase())) t += 'x'
      return t
    }
    this.#sheets.forEach((_, i) => {
      if (i > 0) m.newSheet()
      m.renameSheet(i, temp(i))
    })
    this.#sheets.forEach((s, i) => {
      try {
        m.renameSheet(i, s.name)
      } catch {
        this.nameMismatch.push(s.name)
      }
    })
  }

  #setCell(si: number, c: A1Cell) {
    const m = this.#model
    let input = c.input
    if (hasUnboundedRange(input)) {
      input = `'${input}`
      this.unbounded.push({ sheet: si, row: c.row, col: c.col })
    }
    m.setUserInput(si, c.row + 1, c.col + 1, input)
    const code = engineCode(c.numFmt)
    if (m.getCellStyle(si, c.row + 1, c.col + 1).style.num_fmt !== code)
      m.updateRangeStyle({ sheet: si, row: c.row + 1, column: c.col + 1, width: 1, height: 1 }, 'num_fmt', code)
  }

  /**
   * 新しい正の A1 のブックに合わせる。hints は、前の正から新しい正への行・列の出し入れ（分かる範囲で。速さのためだけ）。
   * 時間帯・シートの数・名前が変わったら作り直す（`this` は使えなくなるので、返す方を使う）。
   */
  update(
    book: A1Book,
    nowMs: number,
    hints: readonly AxisHint[] = [],
  ): { model: LiveSheetModel; result: UpdateResult } {
    const sameShape =
      book.timezone === this.#timezone &&
      book.sheets.length === this.#sheets.length &&
      book.sheets.every((s, i) => s.name === this.#sheets[i].name)
    if (!sameShape) {
      this.free()
      const fresh = LiveSheetModel.build(book, nowMs)
      const set = book.sheets.reduce((n, s) => n + s.cells.length, 0)
      return { model: fresh, result: { rebuilt: true, set, cleared: 0 } }
    }
    const m = this.#model
    const next = stateOf(book)
    let set = 0
    let cleared = 0
    guarded(() =>
      withEngineEnv(nowMs, () => {
        m.pauseEvaluation()
        try {
          // 1. 出し入れを IronCalc に当て、前のセルの位置を同じように動かす。
          const prev = this.#sheets.map((s) => new Map(s.cells))
          // 手がかりを当てる間の、各シートの行と列の数（手がかりが今の大きさに合うかを見る。合わない手がかりは捨てる）。
          const size = this.#sheets.map((s) => ({ rows: s.rows, cols: s.cols }))
          for (const h of hints) {
            const si = h.sheet
            if (!Number.isInteger(si) || si < 0 || si >= prev.length) continue
            const isRows = h.axis === 'rows'
            const n = isRows ? size[si].rows : size[si].cols
            if (!validHint(h, n)) continue
            if (h.op === 'insert') size[si][isRows ? 'rows' : 'cols'] += h.count
            if (h.op === 'delete') size[si][isRows ? 'rows' : 'cols'] -= h.count
            if (h.op === 'insert') {
              if (isRows) m.insertRows(si, h.at + 1, h.count)
              else m.insertColumns(si, h.at + 1, h.count)
            } else if (h.op === 'delete') {
              if (isRows) m.deleteRows(si, h.at + 1, h.count)
              else m.deleteColumns(si, h.at + 1, h.count)
            } else {
              const target = h.to > h.from ? h.to - h.count : h.to
              const delta = target - h.from
              if (delta === 0) continue
              if (isRows) m.moveRows(si, h.from + 1, h.count, delta)
              else m.moveColumns(si, h.from + 1, h.count, delta)
            }
            const moved = new Map<number, A1Cell>()
            for (const [p, c] of prev[si]) {
              const row = Math.floor(p / 16_384)
              const col = p % 16_384
              const nr = isRows ? transformIndex(row, h) : row
              const nc = isRows ? col : transformIndex(col, h)
              if (nr >= 0 && nc >= 0) moved.set(pos(nr, nc), c)
            }
            prev[si] = moved
          }
          // 2. 正と違うセルだけ当て直す。正に無いセルは消す。
          next.forEach((s, si) => {
            for (const p of prev[si].keys()) {
              if (s.cells.has(p)) continue
              const row = Math.floor(p / 16_384) + 1
              const col = (p % 16_384) + 1
              m.rangeClearAll(si, row, col, row, col)
              cleared++
            }
            for (const c of s.cells.values()) {
              const content = m.getCellContent(si, c.row + 1, c.col + 1)
              const style = m.getCellStyle(si, c.row + 1, c.col + 1).style.num_fmt
              if (canonicalInput(content) !== canonicalInput(c.input) || style !== engineCode(c.numFmt)) {
                this.#setCell(si, c)
                set++
              }
            }
          })
        } finally {
          m.resumeEvaluation()
        }
        m.evaluate()
      }),
    )
    this.#sheets = next
    this.#evaluatedAt = evaluationMinute(nowMs)
    return { model: this, result: { rebuilt: false, set, cleared } }
  }

  /**
   * **速い道**（6.7 の TS-4 への足し）: 書き換えたセルだけを当てて計算する。`update` は全部のセルを読み比べる（2万セルで
   * 約 99 ms）ので、行・列・シートの形が変わらない書き込み（打つ、貼る、消す）は、こちらを使う。セルは正の A1 の形
   * （`cell` が null なら、そのセルを空にする）。シートの外のセル・知らないシートを含むときは、何もせずに false を返す
   * （呼ぶ側は `update` に替える）。
   */
  patch(changes: readonly { sheet: number; row: number; col: number; cell: A1Cell | null }[], nowMs: number): boolean {
    for (const ch of changes) {
      const s = this.#sheets[ch.sheet]
      if (!s || ch.row < 0 || ch.col < 0 || ch.row >= s.rows || ch.col >= s.cols) return false
      if (ch.cell && (ch.cell.row !== ch.row || ch.cell.col !== ch.col)) return false
    }
    const m = this.#model
    guarded(() =>
      withEngineEnv(nowMs, () => {
        m.pauseEvaluation()
        try {
          for (const ch of changes) {
            const s = this.#sheets[ch.sheet]
            const p = pos(ch.row, ch.col)
            if (ch.cell) {
              s.cells.set(p, ch.cell)
              this.#setCell(ch.sheet, ch.cell)
            } else if (s.cells.delete(p)) {
              m.rangeClearAll(ch.sheet, ch.row + 1, ch.col + 1, ch.row + 1, ch.col + 1)
            }
          }
        } finally {
          m.resumeEvaluation()
        }
        m.evaluate()
      }),
    )
    this.#evaluatedAt = evaluationMinute(nowMs)
    return true
  }

  /** IronCalc のセルの種類（`getCellType`。1 が数）。 */
  cellType(si: number, row: number, col: number): number {
    return guarded(() => this.#model.getCellType(si, row + 1, col + 1))
  }

  /** シートの行と列の数（写しが知っている大きさ）。 */
  size(si: number): { rows: number; cols: number } | null {
    const s = this.#sheets[si]
    return s ? { rows: s.rows, cols: s.cols } : null
  }

  /** 時刻だけを進めて計算し直す（時刻の関数があるシートを1分ごとに。S7）。 */
  reevaluate(nowMs: number): void {
    guarded(() => withEngineEnv(nowMs, () => this.#model.evaluate()))
    this.#evaluatedAt = evaluationMinute(nowMs)
  }

  /** 計算に使った分。 */
  get evaluatedAt(): number {
    return this.#evaluatedAt
  }

  get sheetCount(): number {
    return this.#sheets.length
  }

  /** 表示の値（0 始まり）。日付・時刻の形のセルは、こちらで作った表示（numfmt.ts）。 */
  formatted(si: number, row: number, col: number): string {
    return guarded(() => this.#formatted(si, row, col))
  }

  #formatted(si: number, row: number, col: number): string {
    const m = this.#model
    const raw = m.getFormattedCellValue(si, row + 1, col + 1)
    const fmt = this.#sheets[si]?.cells.get(pos(row, col))?.numFmt
    if (!fmt || !isDateTimeKind(fmt.kind)) return raw
    if (m.getCellType(si, row + 1, col + 1) !== 1) return raw
    const n = Number(raw)
    if (!Number.isFinite(n)) return raw
    return formatDateTime(n, fmt) ?? String(n)
  }

  /** IronCalc の中の入力（比べる・テスト用）。 */
  content(si: number, row: number, col: number): string {
    return guarded(() => this.#model.getCellContent(si, row + 1, col + 1))
  }

  /** シートごとの、行 × 列の表示の値。 */
  values(): string[][][] {
    return this.#sheets.map((s, si) =>
      Array.from({ length: s.rows }, (_, r) => Array.from({ length: s.cols }, (_, c) => this.formatted(si, r, c))),
    )
  }

  /** 時刻を差し替えて、中の IronCalc のモデルで fn を呼ぶ（読むだけの用。書き換えると正と食い違う）。 */
  peek<T>(nowMs: number, fn: (model: Model) => T): T {
    return guarded(() => withEngineEnv(nowMs, () => fn(this.#model)))
  }

  free(): void {
    this.#model.free()
  }
}
