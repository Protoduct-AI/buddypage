// 画面の側の、計算の Web Worker を動かす所（SPEC v07 S2、6.2「画面の計算」、6.8 の TS-4。TS-4）。
//
// - 正（SheetMirror）が変わったら、速い道（`patch`）か、組み立て直し（`build`）を Worker に頼み、見えている範囲の値を受ける。
// - **止める決まり**（6.2）: 答えが 5 秒来なければ「計算中」（止めるボタン）。30 秒（仮）で Worker ごと止める。時間は、Worker が
//   IronCalc を読み込み終えた後から数える（読み込みの遅さで止めない）。
// - **止まった・止めたとき**（6.8 の TS-4）: Worker を作り直し、式を半分ずつ外して試す（`findCrashingCells`。1回の試しに
//   新しい Worker）。見つけた式は、画面に知らせる（編集の人なら部屋に印を付ける。ほかは手元だけで外す）。見つからなければ
//   （あきらめた）、式を全部外して「このシートの式は計算できませんでした」と、外した式の数。切り分けの最中に止めたら、式を全部
//   外して「止めました」（式は文字として見え、直せる）。
// - 時刻の関数があれば、分が替わるたびに計算し直す（S7）。
import {
  type A1Book,
  type A1Cell,
  cellPos,
  excludeCells,
  findCrashingCells,
  UI_CALC_ABORT_MS,
  UI_CALC_BUSY_MS,
} from '@app/sheet'
import type { MirrorChange } from '../mirror'
import {
  type CalcReply,
  type CalcRequest,
  type CalcValues,
  type CalcView,
  MAX_VIEW_CELLS,
  type PatchCell,
} from './protocol'

export interface WorkerLike {
  postMessage(msg: CalcRequest): void
  terminate(): void
  onmessage: ((ev: MessageEvent<CalcReply>) => void) | null
  onerror: ((ev: unknown) => void) | null
}

export type WorkerFactory = () => WorkerLike

/** 計算に渡すブックの出どころ（直す画面は SheetMirror、公開リンクの画面は読むだけの写し）。 */
export interface CalcSource {
  toA1Book(): A1Book
  cellAt(si: number, row: number, col: number): A1Cell | undefined
  /** この画面だけで外す式（セルの ID → 指紋）。 */
  readonly localExcluded: Map<string, string>
  excludeAll: boolean
  /** 式を全部外す・戻す（描き直しの知らせを出す）。 */
  setExcludeAll(on: boolean): void
  readonly usesTime: boolean
  subscribe(fn: (change: MirrorChange) => void): () => void
}

/** 切り分けの試しの上限（計算の Worker の S24 と同じ 24 回。1回は止める時間まで）。 */
export const ISOLATE_MAX_TRIES = 24
/** 部屋の印にする前に、1つずつ確かめる式の数の上限（越えた分は、この画面だけで外す）。 */
export const CONFIRM_MAX_CELLS = 5
/** 計算できないまま続けて切り分ける回数の上限（越えたら式を全部外す）。 */
export const MAX_ISOLATIONS_IN_A_ROW = 3
/** 見えている範囲の外に、先に読んでおく行と列。 */
export const VIEW_MARGIN_ROWS = 40
export const VIEW_MARGIN_COLS = 8

export type CalcStatus =
  /** まだ1度も計算していない。 */
  | { kind: 'loading' }
  | { kind: 'ready' }
  /** 答えが `busyMs` 来ない（止めるボタンを出す）。 */
  | { kind: 'busy' }
  /** 計算できない式を探している。 */
  | { kind: 'isolating'; tries: number }
  /** 人が止めた（式を全部外した）。 */
  | { kind: 'stopped' }
  /** IronCalc を読み込めない。 */
  | { kind: 'unavailable' }
  /** 式を全部外しても止まる（式のせいではない）。計算をやめる（値と式は文字として見える）。 */
  | { kind: 'failed' }

export interface CalcClientOptions {
  mirror: CalcSource
  createWorker: WorkerFactory
  busyMs?: number
  abortMs?: number
  /** 切り分けで見つけた、計算できない式のセル（正の A1。`id`・`mark` つき）。 */
  onFound?: (cells: A1Cell[]) => void
  now?: () => number
  /** 時計（テストが差し替える）。 */
  timers?: {
    setInterval(fn: () => void, ms: number): unknown
    clearInterval(id: unknown): void
  }
}

interface Pending {
  req: CalcRequest
  /** 答えの値を置く所: 見えている範囲か、選んだ範囲（コピーに使う）か。 */
  slot: 'view' | 'sel' | 'csv'
  /** 送った時刻（Worker が読み込み中なら、読み込み終えた時刻）。 */
  sentAt: number | null
}

export class CalcClient {
  readonly #mirror: CalcSource
  readonly #create: WorkerFactory
  readonly #busyMs: number
  readonly #abortMs: number
  readonly #onFound?: (cells: A1Cell[]) => void
  readonly #now: () => number
  readonly #timers: NonNullable<CalcClientOptions['timers']>
  #worker: WorkerLike | null = null
  #ready = false
  #seq = 0
  #pending = new Map<number, Pending>()
  #status: CalcStatus = { kind: 'loading' }
  #values: CalcValues | null = null
  #selValues: CalcValues | null = null
  /** 選んだ範囲（見えている範囲の外にはみ出すときだけ。コピーの値に使う）。 */
  #sel: CalcView | null = null
  /** Worker に頼んだ範囲（余白つき）。 */
  #window: CalcView | null = null
  #listeners = new Set<() => void>()
  #ticker: unknown = null
  #lastMinute = 0
  #isoToken = 0
  #isoWorker: WorkerLike | null = null
  #unsubscribe: () => void
  #destroyed = false
  /** CSV の書き出しの頼み（番号 → 答えを渡す先）。Worker を捨てたら null を渡す。 */
  #csvWaiters = new Map<number, (text: string | null) => void>()
  /** 計算できた答えが無いまま、続けて切り分けた回数。 */
  #isolations = 0
  /** あきらめたときの、外した式の数。 */
  gaveUp: { count: number } | null = null
  /** 最後に計算した分（`evaluatedAt`）。 */
  evaluatedAt = 0
  /** 最後の答えの、Worker の中の時間と、頼んでから答えまでの時間（測る用）。 */
  lastWorkerMs = 0
  lastRoundTripMs = 0

  constructor(opts: CalcClientOptions) {
    this.#mirror = opts.mirror
    this.#create = opts.createWorker
    this.#busyMs = opts.busyMs ?? UI_CALC_BUSY_MS
    this.#abortMs = opts.abortMs ?? UI_CALC_ABORT_MS
    this.#onFound = opts.onFound
    this.#now = opts.now ?? (() => Date.now())
    this.#timers = opts.timers ?? {
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    }
    this.#unsubscribe = opts.mirror.subscribe((c) => this.#onMirror(c))
    this.#ticker = this.#timers.setInterval(() => this.#tick(), 250)
    this.#lastMinute = Math.floor(this.#now() / 60_000)
    this.#start()
  }

  destroy(): void {
    this.#destroyed = true
    this.#unsubscribe()
    this.#timers.clearInterval(this.#ticker)
    this.#isoToken++
    this.#isoWorker?.terminate()
    this.#worker?.terminate()
    this.#worker = null
    this.#listeners.clear()
    this.#dropCsv()
  }

  /**
   * CSV の書き出し（TS-6）: 計算の Worker が、シートの左上から rows × cols の表示の値を CSV にして返す。計算できない
   * （止まった・読み込めない・作り直した）ときは null（呼ぶ側は、入力のままの CSV にする）。
   */
  csv(sheet: number, rows: number, cols: number): Promise<string | null> {
    if (!this.#calculating() || this.#status.kind === 'stopped') return Promise.resolve(null)
    return new Promise((resolve) => {
      const seq = this.#seq + 1
      this.#csvWaiters.set(seq, resolve)
      this.#send({ type: 'csv', seq: 0, sheet, rows, cols }, 'csv')
      if (!this.#pending.has(seq)) {
        this.#csvWaiters.delete(seq)
        resolve(null)
      }
    })
  }

  #dropCsv() {
    for (const done of this.#csvWaiters.values()) done(null)
    this.#csvWaiters.clear()
  }

  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  get status(): CalcStatus {
    return this.#status
  }

  /** 見えている範囲の値（無ければ null）。 */
  get values(): CalcValues | null {
    return this.#values
  }

  /** (row, col) の計算の値（範囲の外、まだなら undefined）。 */
  valueAt(sheet: number, row: number, col: number): { text: string; kind: number } | undefined {
    for (const v of [this.#values, this.#selValues]) {
      if (!v || v.sheet !== sheet || row < v.r1 || row > v.r2 || col < v.c1 || col > v.c2) continue
      return { text: v.text[row - v.r1][col - v.c1], kind: v.kind[row - v.r1][col - v.c1] }
    }
    return undefined
  }

  /**
   * 選んだ範囲を知らせる（コピーで、見えていないセルの値も出すため）。見えている範囲の内なら何もしない。大きすぎる
   * 範囲（`MAX_VIEW_CELLS` を越える）は頼まない（コピーは、そう知らせる）。
   */
  setSelection(view: CalcView | null): void {
    const w = this.#window
    if (!view || (w && contains(w, view))) {
      this.#sel = null
      this.#selValues = null
      return
    }
    if ((view.r2 - view.r1 + 1) * (view.c2 - view.c1 + 1) > MAX_VIEW_CELLS) {
      this.#sel = null
      this.#selValues = null
      return
    }
    if (this.#sel && sameView(this.#sel, view)) return
    this.#sel = view
    this.#selValues = null
    if (this.#calculating()) this.#send({ type: 'view', seq: 0, view }, 'sel')
  }

  /** 範囲の値が全部そろっているか（コピーの前に見る）。 */
  hasValues(view: CalcView): boolean {
    return [this.#values, this.#selValues].some((v) => v !== null && v.sheet === view.sheet && contains(v, view))
  }

  /** 見えている範囲を知らせる。頼んだ範囲の外へ出たら、余白つきで頼み直す。 */
  setView(view: CalcView): void {
    const w = this.#window
    if (w && contains(w, view)) return
    this.#window = withMargin(view)
    if (this.#calculating()) this.#send({ type: 'view', seq: 0, view: this.#window })
  }

  /** 人が止める（「計算中」の止めるボタン。切り分けの最中なら、式を全部外して止める）。 */
  stop(): void {
    if (this.#status.kind === 'isolating') {
      this.#isoToken++
      this.#isoWorker?.terminate()
      this.#isoWorker = null
      this.#mirror.setExcludeAll(true)
      this.#setStatus({ kind: 'stopped' })
      this.#start()
      return
    }
    if (this.#pending.size) this.#abort()
  }

  /** 計算し直す（止めた・あきらめた後。この画面で外した式と「全部外す」を戻す）。 */
  restart(): void {
    this.#isoToken++
    this.#isoWorker?.terminate()
    this.#isoWorker = null
    this.gaveUp = null
    this.#isolations = 0
    this.#mirror.localExcluded.clear()
    this.#mirror.excludeAll = false
    this.#setStatus({ kind: 'loading' })
    this.#start()
  }

  // ---------------------------------------------------------------- 内側

  #calculating() {
    const k = this.#status.kind
    return k !== 'isolating' && k !== 'unavailable' && k !== 'failed' && this.#worker !== null
  }

  #setStatus(s: CalcStatus) {
    this.#status = s
    this.#notify()
  }

  #notify() {
    for (const fn of this.#listeners) fn()
  }

  #start() {
    this.#worker?.terminate()
    this.#pending.clear()
    this.#dropCsv()
    this.#ready = false
    const w = this.#create()
    this.#worker = w
    w.onmessage = (ev) => {
      if (this.#worker === w) this.#onReply(ev.data)
    }
    w.onerror = () => {
      if (this.#worker === w) this.#crashed()
    }
    this.#sendFull()
  }

  #sendFull() {
    this.#send({ type: 'build', seq: 0, book: this.#mirror.toA1Book(), now: this.#now(), view: this.#window })
  }

  #send(req: CalcRequest, slot: Pending['slot'] = 'view') {
    const w = this.#worker
    if (!w) return
    const seq = ++this.#seq
    const msg = { ...req, seq } as CalcRequest
    this.#pending.set(seq, { req: msg, slot, sentAt: this.#ready ? this.#now() : null })
    w.postMessage(msg)
  }

  #onMirror(change: MirrorChange) {
    if (!this.#calculating()) return
    if (change.full) this.#sendFull()
    else this.#sendPatch(change.patch)
  }

  #sendPatch(patch: PatchCell[]) {
    this.#send({ type: 'patch', seq: 0, changes: patch, now: this.#now(), view: this.#window })
  }

  #onReply(reply: CalcReply) {
    if (reply.type === 'ready') {
      this.#ready = true
      const now = this.#now()
      for (const p of this.#pending.values()) p.sentAt = now
      return
    }
    const p = this.#pending.get(reply.seq)
    this.#pending.delete(reply.seq)
    if (reply.type === 'csv' || p?.slot === 'csv') {
      const done = this.#csvWaiters.get(reply.seq)
      this.#csvWaiters.delete(reply.seq)
      done?.(reply.type === 'csv' ? reply.text : null)
      if (reply.type === 'failed') {
        if (reply.reason === 'need_full' || reply.reason === 'no_model') return this.#sendFull()
        if (reply.reason === 'unavailable') return
        return this.#crashed()
      }
      if (this.#pending.size === 0 && this.#status.kind === 'busy') this.#setStatus({ kind: 'ready' })
      return
    }
    if (reply.type === 'failed') {
      if (reply.reason === 'need_full' || reply.reason === 'no_model') return this.#sendFull()
      if (reply.reason === 'unavailable') {
        this.#worker?.terminate()
        this.#worker = null
        this.#pending.clear()
        return this.#setStatus({ kind: 'unavailable' })
      }
      return this.#crashed()
    }
    this.#isolations = 0
    if (p?.sentAt != null) this.lastRoundTripMs = this.#now() - p.sentAt
    this.lastWorkerMs = reply.ms
    this.evaluatedAt = reply.evaluatedAt
    if (p?.slot === 'sel') {
      if (reply.values && this.#sel && reply.values.sheet === this.#sel.sheet) this.#selValues = reply.values
    } else {
      if (reply.values && (!this.#window || reply.values.sheet === this.#window.sheet)) this.#values = reply.values
      // 中身が変わった（組み立て・書き換え・時刻）: 選んだ範囲の値も読み直す。
      if (p && p.req.type !== 'view' && this.#sel) this.#send({ type: 'view', seq: 0, view: this.#sel }, 'sel')
    }
    if (this.#pending.size === 0 && this.#status.kind !== 'stopped') this.#status = { kind: 'ready' }
    else if (this.#status.kind === 'loading') this.#status = { kind: 'ready' }
    this.#notify()
  }

  #tick() {
    if (this.#destroyed) return
    const now = this.#now()
    let oldest: number | null = null
    for (const p of this.#pending.values())
      if (p.sentAt !== null && (oldest === null || p.sentAt < oldest)) oldest = p.sentAt
    if (oldest !== null) {
      const waited = now - oldest
      if (waited >= this.#abortMs) return this.#abort()
      if (waited >= this.#busyMs && this.#status.kind !== 'busy') this.#setStatus({ kind: 'busy' })
    }
    // 時刻の関数（S7）: 分が替わったら計算し直す。
    const minute = Math.floor(now / 60_000)
    if (minute !== this.#lastMinute) {
      this.#lastMinute = minute
      if (this.#mirror.usesTime && this.#calculating()) this.#send({ type: 'tick', seq: 0, now, view: this.#window })
    }
  }

  /** 時間切れ・止めるボタン: Worker ごと止めて、切り分ける。 */
  #abort() {
    this.#worker?.terminate()
    this.#worker = null
    this.#pending.clear()
    this.#dropCsv()
    // 式を全部外しても止まるなら、式のせいではない。計算をやめる（切り分けをくり返さない）。
    if (this.#mirror.excludeAll) return this.#setStatus({ kind: 'failed' })
    // 切り分けた後も、計算できないまま止まり続けるなら、式を全部外す。
    if (++this.#isolations > MAX_ISOLATIONS_IN_A_ROW) {
      this.gaveUp = { count: countFormulas(this.#mirror.toA1Book()) }
      this.#mirror.excludeAll = true
      this.#setStatus({ kind: 'loading' })
      return this.#start()
    }
    void this.#isolate()
  }

  /** Worker の中で IronCalc が止まった。 */
  #crashed() {
    this.#abort()
  }

  async #isolate() {
    const token = ++this.#isoToken
    const book = this.#mirror.toA1Book()
    this.#setStatus({ kind: 'isolating', tries: 0 })
    let tries = 0
    const result = await findCrashingCells(
      book,
      async (b) => {
        if (token !== this.#isoToken) return true
        tries++
        this.#setStatus({ kind: 'isolating', tries })
        return this.#tryBook(b, token)
      },
      { maxTries: ISOLATE_MAX_TRIES },
    )
    if (token !== this.#isoToken || this.#destroyed) return
    const positions = new Set(result.excluded)
    const found: { cell: A1Cell; pos: string }[] = []
    book.sheets.forEach((s, si) => {
      for (const c of s.cells) {
        const pos = cellPos(si, c.row, c.col)
        if (!positions.has(pos)) continue
        const orig = this.#mirror.cellAt(si, c.row, c.col)
        if (orig?.id && orig.mark && orig.input.startsWith('=')) found.push({ cell: orig, pos })
      }
    })
    if (result.gaveUp) {
      this.gaveUp = { count: countFormulas(book) }
      this.#mirror.excludeAll = true
    } else if (found.length) {
      // この画面では、見つけた式を全部外す（計算を続けるため）。
      for (const { cell } of found) if (cell.id && cell.mark) this.#mirror.localExcluded.set(cell.id, cell.mark)
      // 部屋の印（全員に効く）は、確かめたものだけ: **その式だけを残し、ほかの式を全部外した形で、続けて2回止まる**
      // とき（TS-2b の計算の Worker と同じ決まり。レビュー 1往復めの中1: 一度きりの遅れ・落ちで、良い式に全員に効く
      // 印を付けない）。1回でも通れば、この画面だけで外したままにする。
      const confirmed: A1Cell[] = []
      for (const { cell, pos } of found.slice(0, CONFIRM_MAX_CELLS)) {
        const only = onlyFormula(book, pos)
        if (token !== this.#isoToken || this.#destroyed) return
        if (await this.#tryBook(only, token)) continue
        if (token !== this.#isoToken || this.#destroyed) return
        if (await this.#tryBook(only, token)) continue
        confirmed.push(cell)
      }
      if (token !== this.#isoToken || this.#destroyed) return
      if (confirmed.length) this.#onFound?.(confirmed)
    }
    this.#status = { kind: 'loading' }
    this.#start()
    this.#notify()
  }

  /** 新しい Worker で組み立てて、計算できたら true（止まった・時間切れ・読めないは false）。 */
  #tryBook(book: A1Book, token: number): Promise<boolean> {
    return new Promise((resolve) => {
      const w = this.#create()
      this.#isoWorker = w
      const created = this.#now()
      let started: number | null = null
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        this.#timers.clearInterval(timer)
        w.terminate()
        if (this.#isoWorker === w) this.#isoWorker = null
        resolve(ok)
      }
      const timer = this.#timers.setInterval(() => {
        if (token !== this.#isoToken) return finish(true)
        // 読み込みが終わらない Worker も、止める時間の2倍で見切る（読み込みは、計算の時間に数えない）。
        if (started === null && this.#now() - created >= 2 * this.#abortMs) finish(false)
        if (started !== null && this.#now() - started >= this.#abortMs) finish(false)
      }, 100)
      w.onmessage = (ev) => {
        const r = ev.data
        if (r.type === 'ready') started = this.#now()
        else if (r.type === 'done') finish(true)
        else finish(false)
      }
      w.onerror = () => finish(false)
      w.postMessage({ type: 'build', seq: 1, book, now: this.#now(), view: null })
    })
  }
}

const contains = (outer: CalcView, inner: CalcView) =>
  outer.sheet === inner.sheet &&
  inner.r1 >= outer.r1 &&
  inner.r2 <= outer.r2 &&
  inner.c1 >= outer.c1 &&
  inner.c2 <= outer.c2

const sameView = (a: CalcView, b: CalcView) =>
  a.sheet === b.sheet && a.r1 === b.r1 && a.r2 === b.r2 && a.c1 === b.c1 && a.c2 === b.c2

function withMargin(v: CalcView): CalcView {
  return {
    sheet: v.sheet,
    r1: Math.max(0, v.r1 - VIEW_MARGIN_ROWS),
    r2: v.r2 + VIEW_MARGIN_ROWS,
    c1: Math.max(0, v.c1 - VIEW_MARGIN_COLS),
    c2: v.c2 + VIEW_MARGIN_COLS,
  }
}

/** pos の式だけを残し、ほかの式を全部外した形。 */
function onlyFormula(book: A1Book, pos: string): A1Book {
  const others = new Set<string>()
  book.sheets.forEach((s, si) => {
    for (const c of s.cells) {
      const p = cellPos(si, c.row, c.col)
      if (p !== pos && c.input.startsWith('=')) others.add(p)
    }
  })
  return excludeCells(book, others)
}

function countFormulas(book: A1Book): number {
  let n = 0
  for (const s of book.sheets) for (const c of s.cells) if (c.input.startsWith('=')) n++
  return n
}
