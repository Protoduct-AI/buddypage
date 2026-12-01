// 計算の Web Worker の中身（Worker の糊 calc.worker.ts から呼ぶ。bun のテストからも、そのまま呼べる）。
// IronCalc（`@app/sheet/engine`）の写しを1つ持ち、頼みを1つずつ当てる。止まった（EngineBrokenError）ら、それを答えて、
// 以後は何もしない（画面が Worker ごと捨てて作り直す。S16 の守りの3つめ）。
import { toCsv } from '@app/sheet'
import { EngineBrokenError, LiveSheetModel } from '@app/sheet/engine'
import { type CalcReply, type CalcRequest, type CalcValues, type CalcView, MAX_VIEW_CELLS } from './protocol'

export class CalcCore {
  #model: LiveSheetModel | null = null
  #broken = false
  readonly #clock: () => number

  constructor(clock: () => number = () => performance.now()) {
    this.#clock = clock
  }

  get broken(): boolean {
    return this.#broken
  }

  handle(req: CalcRequest): CalcReply {
    const t0 = this.#clock()
    if (this.#broken) return { type: 'failed', seq: req.seq, reason: 'crashed' }
    try {
      switch (req.type) {
        case 'build': {
          if (this.#model) {
            const { model } = this.#model.update(req.book, req.now)
            this.#model = model
          } else {
            this.#model = LiveSheetModel.build(req.book, req.now)
          }
          break
        }
        case 'patch': {
          if (!this.#model) return { type: 'failed', seq: req.seq, reason: 'no_model' }
          if (!this.#model.patch(req.changes, req.now)) return { type: 'failed', seq: req.seq, reason: 'need_full' }
          break
        }
        case 'tick': {
          if (!this.#model) return { type: 'failed', seq: req.seq, reason: 'no_model' }
          this.#model.reevaluate(req.now)
          break
        }
        case 'view':
          if (!this.#model) return { type: 'failed', seq: req.seq, reason: 'no_model' }
          break
        case 'csv':
          if (!this.#model) return { type: 'failed', seq: req.seq, reason: 'no_model' }
          return { type: 'csv', seq: req.seq, text: readCsv(this.#model, req.sheet, req.rows, req.cols) }
      }
      const model = this.#model
      const values = model && 'view' in req && req.view ? readView(model, req.view) : null
      return { type: 'done', seq: req.seq, values, evaluatedAt: model?.evaluatedAt ?? 0, ms: this.#clock() - t0 }
    } catch (e) {
      if (e instanceof EngineBrokenError) {
        this.#broken = true
        return { type: 'failed', seq: req.seq, reason: 'crashed' }
      }
      // 正の形が IronCalc に合わない（読む側の取り違え）など。画面は「止まった」と同じに扱う（作り直して切り分ける）。
      return { type: 'failed', seq: req.seq, reason: 'error' }
    }
  }
}

/** 範囲の表示の値を読む（シートの大きさと上限で切る）。 */
export function readView(model: LiveSheetModel, view: CalcView): CalcValues | null {
  const size = model.size(view.sheet)
  if (!size) return null
  if (size.rows === 0 || size.cols === 0) return { sheet: view.sheet, r1: 0, r2: -1, c1: 0, c2: -1, text: [], kind: [] }
  const r1 = Math.max(0, Math.min(view.r1, size.rows - 1))
  const c1 = Math.max(0, Math.min(view.c1, size.cols - 1))
  let r2 = Math.max(r1, Math.min(view.r2, size.rows - 1))
  const c2 = Math.max(c1, Math.min(view.c2, size.cols - 1))
  const width = c2 - c1 + 1
  if ((r2 - r1 + 1) * width > MAX_VIEW_CELLS) r2 = r1 + Math.floor(MAX_VIEW_CELLS / width) - 1
  const text: string[][] = []
  const kind: number[][] = []
  for (let r = r1; r <= r2; r++) {
    const tr: string[] = []
    const kr: number[] = []
    for (let c = c1; c <= c2; c++) {
      tr.push(model.formatted(view.sheet, r, c))
      kr.push(model.cellType(view.sheet, r, c))
    }
    text.push(tr)
    kind.push(kr)
  }
  return { sheet: view.sheet, r1, r2, c1, c2, text, kind }
}

/** シートの左上から rows × cols の表示の値を、CSV にする（TS-6。数・真偽は種類も渡して、守りの要否を決める）。 */
export function readCsv(model: LiveSheetModel, sheet: number, rows: number, cols: number): string | null {
  const size = model.size(sheet)
  if (!size) return null
  const nr = Math.min(rows, size.rows)
  const nc = Math.min(cols, size.cols)
  const grid: { text: string; kind: number }[][] = []
  for (let r = 0; r < nr; r++) {
    const line: { text: string; kind: number }[] = []
    for (let c = 0; c < nc; c++) line.push({ text: model.formatted(sheet, r, c), kind: model.cellType(sheet, r, c) })
    grid.push(line)
  }
  return toCsv(grid)
}
