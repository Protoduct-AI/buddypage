// 画面と、計算の Web Worker（calc.worker.ts）のやり取りの形（SPEC v07 S2。TS-4）。
//
// - 正は Yjs（画面の SheetMirror が持つ）。Worker は IronCalc の写しを1つ持ち、言われたとおりに当てて計算し、見えている
//   範囲（view）の表示の値だけを返す（全部のセルを毎回返さない。5万セルでも、1回の答えは数百セル）。
// - 頼みには番号（seq）を付け、Worker は届いた順に1つずつ答える。答えが来ないまま時間が過ぎたら、画面は Worker ごと止める
//   （wasm の中の計算は途中で止められないため。6.2「画面の計算」）。
import type { A1Book, A1Cell } from '@app/sheet'

/** 1回に返す範囲の上限（行 × 列）。画面は見えている所と少しの余白だけを頼むので、ふつうは数百。 */
export const MAX_VIEW_CELLS = 20_000

/** 見えている範囲（0 始まり、両端を含む）。 */
export interface CalcView {
  sheet: number
  r1: number
  r2: number
  c1: number
  c2: number
}

/** 書き換えたセル（速い道）。cell が null なら空にする。 */
export interface PatchCell {
  sheet: number
  row: number
  col: number
  cell: A1Cell | null
}

export type CalcRequest =
  | { type: 'build'; seq: number; book: A1Book; now: number; view: CalcView | null }
  | { type: 'patch'; seq: number; changes: PatchCell[]; now: number; view: CalcView | null }
  | { type: 'view'; seq: number; view: CalcView }
  | { type: 'tick'; seq: number; now: number; view: CalcView | null }
  /** CSV の書き出し（TS-6）: シートの左上から rows × cols の表示の値を、守り（V9）を付けた CSV にして返す。 */
  | { type: 'csv'; seq: number; sheet: number; rows: number; cols: number }

/** 範囲の表示の値。`text[i][j]` は (r1 + i, c1 + j)。`kind` は IronCalc の種類（1 数、2 文字、4 真偽、16 誤り、ほか）。 */
export interface CalcValues extends CalcView {
  text: string[][]
  kind: number[][]
}

export type CalcReply =
  | { type: 'ready' }
  | { type: 'done'; seq: number; values: CalcValues | null; evaluatedAt: number; ms: number }
  /** CSV の書き出しの答え（シートが無ければ null）。 */
  | { type: 'csv'; seq: number; text: string | null }
  /**
   * `crashed`: IronCalc が wasm の中で止まった（この Worker はもう使えない）。`need_full`: 速い道が当てられなかった
   * （組み立て直しを頼む）。`no_model`: まだ組み立てていない。`error`: そのほか（画面は止まったと同じに扱う）。
   * `unavailable`: IronCalc を読み込めなかった（配りの失敗、CSP）。切り分けはしない（どの式でも同じため）。
   */
  | { type: 'failed'; seq: number; reason: 'crashed' | 'need_full' | 'no_model' | 'error' | 'unavailable' }
