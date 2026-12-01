// シートの上限（SPEC v07 6.2）。部屋（TS-2）、道具（TS-3）、画面（TS-4）が同じ数を読む。
// 値は仮のもの（6.2 の表）。セルは 2026-11-28 に 2万から 5万に上げた（v07 6.2。TS-2 の計測: 配列の形で、5万セルは 2.0 MB・
// 構造 2,532）。条件: 計算の Worker（TS-2b）と画面（TS-4）で5万セルを測り、決めた時間に入らなければ 1.0 は 2万に戻す。

/** 新しいシートの行と列の数（S20。仮の値）。シートの外へ書くときは、上限の内なら行・列を足してから書く。 */
export const DEFAULT_SHEET_ROWS = 100
export const DEFAULT_SHEET_COLS = 26

/** 中身のあるセルの数（ブック全体。生きた項目の数で数える。6.2 の1の (b)）。 */
export const MAX_CELLS = 50_000
/** 1つのシートの行の数（消した行は数えない）。 */
export const MAX_ROWS = 10_000
/** 1つのシートの列の数（消した列は数えない）。 */
export const MAX_COLS = 200
/** ブックのシートの数（消したシートは数えない）。 */
export const MAX_SHEETS = 20
/** 1セルの字数（値の文字、式の文字。UTF-16 の単位で数える）。 */
export const MAX_CELL_CHARS = 8_000
/** 1つの式の参照の数（式の文字の上限から、ありうる数より大きくしてある。部屋の検査の手間の上限）。 */
export const MAX_REFS_PER_FORMULA = 2_000
/** シートの名前の字数（Excel と IronCalc の上限）。 */
export const MAX_SHEET_NAME_CHARS = 31

/** 計算だけの Worker の CPU の上限（ms。`limits.cpu_ms`。仮。TS-2b）。 */
export const CALC_WORKER_CPU_MS = 5_000
/** 画面の計算: これを越えたら「計算中」を出す（ms）。 */
export const UI_CALC_BUSY_MS = 5_000
/** 画面の計算: これを越えたら Web Worker を止めて「計算できませんでした」（ms。仮）。 */
export const UI_CALC_ABORT_MS = 30_000
/** 入力から2人の画面に出るまでの目安（ms。成功の条件3）。 */
export const UI_PROPAGATION_TARGET_MS = 100

/** IronCalc（と Excel）の格子の大きさ。参照の読み取りが、これを越える番号を参照と見なさない。 */
export const ENGINE_MAX_ROW = 1_048_576
export const ENGINE_MAX_COL = 16_384

/** 書式（太字・色・そろえ）の項目の数（ブック全体。セル・数の形と別に数える。TS-5。空のセルに何万もの書式を書かせない）。 */
export const MAX_STYLES = MAX_CELLS
