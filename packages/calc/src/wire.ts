// 計算の Worker（TS-2b。SPEC v07 S3）と本体の間の形。**IronCalc を読み込まない**（本体の Worker がこのファイルを読む。S2）。
//
// 呼び方: 本体の束ね（サービスの束ね。`env.CALC`）の RPC で、`evaluate(要求の JSON の文字)` と `check(要求の JSON の文字)`。
// 答えも JSON の文字。文字にするのは、大きさを、読む前に数えて断れるように（RPC の構造の写しは、数える前に全部読む）。
//
// 失敗の形は、決まった理由の言葉だけ（`CalcFailure`）。誤りの文・式・値・スタックは返さない（中身を漏らさない）。

/** 形の版。本体と計算の Worker で違えば、計算の Worker は `version` で断る（配置の取り違え）。 */
export const CALC_WIRE_VERSION = 1

/**
 * 要求の大きさの上限（UTF-8 のバイト）。部屋の上限（`LIMITS.artifactBytes`、5 MiB）と同じ（TS-2b の判定）。
 * 本体は、送る前に数え、越えたら送らずに「計算できなかった」にする。計算の Worker も、読む前に数えて断る。
 */
export const CALC_MAX_REQUEST_BYTES = 5 * 1024 * 1024

/**
 * 答えの大きさの上限（UTF-8 のバイト。仮の値）。小さな要求から大きな答えを作れる（`=REPT("x",30000)` を指す式を並べる）ので、
 * 計算の Worker は、答えの値の字数を数えながら作り、越えたら `too_large` を返す（止まるとは数えない）。本体も同じ値で断る。
 */
export const CALC_MAX_RESPONSE_BYTES = 8 * 1024 * 1024

/** 1回の `evaluate` で読む範囲のマスの数の合計（仮の値）。シートいっぱい（1万行×200 列）は1回では読めない。 */
export const CALC_MAX_RANGE_CELLS = 100_000
/** 1回の `evaluate` の範囲の数（仮の値）。 */
export const CALC_MAX_RANGES = 32
/** 1回の `check` の式の数（仮の値。エージェントの1回の書き込みの式）。 */
export const CALC_MAX_CHECK_FORMULAS = 1_000

/** セル: [行, 列, IronCalc に渡す入力, 数の形の文字（`numFmtCode`。無ければ標準）]。行と列は 0 始まり。 */
export type WireCell = [row: number, col: number, input: string, numFmt?: string]

export interface WireSheet {
  name: string
  rows: number
  cols: number
  cells: WireCell[]
}

/** 今の値だけの写し（A1 のブック。消した値の記録・セルの ID・印は渡さない。S3）。 */
export interface WireBook {
  timezone: string
  sheets: WireSheet[]
}

/** 範囲（0 始まり。シートの大きさの内）。 */
export interface WireRange {
  sheet: number
  row: number
  col: number
  rows: number
  cols: number
}

export interface EvaluateRequest {
  v: typeof CALC_WIRE_VERSION
  book: WireBook
  /** 計算の時刻（ミリ秒）。時刻の関数には「分に切り下げた今＋30 秒」を渡す（S7・S18。`@app/sheet/engine`）。 */
  nowMs: number
  /** 読む範囲。空なら、計算できたかだけを返す（切り分けの試し）。 */
  ranges: WireRange[]
}

/**
 * セルの種類（IronCalc の `getCellType` の番号。空は 0）: 0 空、1 数、2 文字、4 真偽、16 エラー、64 複合（配列の式の元）。
 * 表示の文字だけでは、数の `1` と文字の `1` を分けられないので、一緒に返す。
 */
export type CellKind = 0 | 1 | 2 | 4 | 16 | 64

export interface RangeValues {
  /** 表示の値（行の順に並べた1列。長さは rows × cols）。日付・時刻の形のセルは、当方で作った表示（numfmt.ts）。 */
  values: string[]
  kinds: CellKind[]
}

export interface EvaluateOk {
  ok: true
  /** 計算に使った分（切り下げ。`sheet_read` の `evaluated_at`）。 */
  evaluatedAt: number
  ranges: RangeValues[]
  /** 列全体・行全体の範囲が残っていたので、文字として入れたセル（[シート, 行, 列]）。 */
  unbounded: [number, number, number][]
  /** IronCalc がシートの名前を受けなかったシートの位置。 */
  nameMismatch: number[]
}

/** 式の検査（S9 の2つめと3つめ）の1つの式。 */
export interface CheckFormula {
  /** 置くシートの位置（`sheets` の位置）。 */
  sheet: number
  /** 置くセル（0 始まり。相対の参照の読み方に効く）。 */
  row: number
  col: number
  /** A1 の式（`=` で始まる）。 */
  input: string
}

export interface CheckRequest {
  v: typeof CALC_WIRE_VERSION
  /** ブックのシート（名前と大きさだけ。値は要らない）。 */
  sheets: { name: string; rows: number; cols: number }[]
  formulas: CheckFormula[]
}

export type CheckProblemCode =
  /** 1つめの検査（`@app/sheet` の `checkFormula`）で断られた。計算の Worker でも、もう一度掛ける。 */
  | 'first_check'
  /** IronCalc の読み取り（`getTokens`）に `Illegal` があった（S9 の2つめ）。 */
  | 'illegal_token'
  /** 一時のモデルに入れて戻した式が、入力と違う（IronCalc が黙って直した。S9 の3つめ）。 */
  | 'changed'

export interface CheckProblem {
  code: CheckProblemCode
  /** 式の中の位置（分かるとき）。 */
  at?: number
  /** `changed` のとき: IronCalc が読んだ形（500 字で切る。入力から作ったもので、ほかの中身は入らない）。 */
  detail?: string
}

export type CheckResult = { ok: true } | { ok: false; problems: CheckProblem[] }

export interface CheckOk {
  ok: true
  results: CheckResult[]
}

/**
 * 失敗の理由（これだけを返す。中身は入れない）。
 *   engine_crash  IronCalc が wasm の中で止まった（Rust の panic、メモリー切れ）。その Instance は捨てた。
 *   too_large     要求か答えが大きすぎる（要求は読む前に、答えは作る間に断った）。
 *   bad_request   形が違う（本体の誤り）。
 *   version       形の版が違う（配置の取り違え）。
 *   internal      そのほかの例外（中身は記録にも出さない）。
 */
export type CalcFailureReason = 'engine_crash' | 'too_large' | 'bad_request' | 'version' | 'internal'

export interface CalcFailure {
  ok: false
  reason: CalcFailureReason
}

export type EvaluateResponse = EvaluateOk | CalcFailure
export type CheckResponse = CheckOk | CalcFailure

/** 本体から見た計算の Worker の束ね（RPC。`packages/calc/src/index.ts` の既定の入口）。 */
export interface CalcService {
  evaluate(request: string): Promise<string>
  check(request: string): Promise<string>
}

export const CALC_FAILURE_REASONS: readonly CalcFailureReason[] = [
  'engine_crash',
  'too_large',
  'bad_request',
  'version',
  'internal',
]

/** UTF-8 のバイト数（読む前に数える）。 */
export function utf8Bytes(s: string): number {
  // TextEncoder で全部を作らずに数える（大きな文字で、記憶を2倍使わないため）。
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4
        i++
      } else n += 3
    } else n += 3
  }
  return n
}

/** 文字の長さだけで、上限を越えないと言えるか（UTF-8 は1字で最大 3 バイト）。越えるかもしれなければ数える。 */
export function withinBytes(s: string, max: number): boolean {
  if (s.length * 3 <= max) return true
  if (s.length > max) return false
  return utf8Bytes(s) <= max
}
