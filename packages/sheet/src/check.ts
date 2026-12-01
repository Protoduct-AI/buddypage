// 式の検査の1つめ（SPEC v07 S9）: 自前の読み取りの問題と、S6 の断る名前・形。IronCalc を使わない（部屋でも動く）。
// 2つめ（IronCalc の `getTokens` の `Illegal`）と3つめ（一時のモデルに入れて戻した式との比べ）は、計算の Worker（TS-2b）。
// 人の入力と部屋の検査はこの1つめだけ、エージェントの書き込みは3つとも（S9）。

import { forbiddenNames } from './forbidden'
import { MAX_CELL_CHARS } from './limits'
import { type ProblemCode as ScanProblemCode, type Scan, scanFormula } from './refs'

export type FormulaProblemCode = ScanProblemCode | 'not_formula' | 'too_long' | 'forbidden_function'

export interface FormulaProblem {
  code: FormulaProblemCode
  /** 式の文字列の中の位置（分かるとき）。 */
  at?: number
  /** 断った名前、シートの名前など。 */
  detail?: string
}

export type FormulaCheck = { ok: true; scan: Scan } | { ok: false; problems: FormulaProblem[]; scan?: Scan }

/** 理由の短い説明（画面と道具の答えに使う。日本語）。 */
export const FORMULA_PROBLEM_TEXT: Readonly<Record<FormulaProblemCode, string>> = {
  not_formula: '式は = で始めます',
  too_long: `式が長すぎます（${MAX_CELL_CHARS} 字まで）`,
  unclosed_string: '文字列の " が閉じていません',
  unclosed_sheet_name: "シート名の ' が閉じていません",
  unclosed_paren: 'かっこが閉じていません',
  extra_close_paren: '閉じかっこが多すぎます',
  bracket: '角かっこ（ほかのブックの参照、表の参照）は使えません',
  sheet_without_ref: 'シート名の後に参照がありません',
  bad_sheet_name: 'シート名に使えない文字があります',
  three_d: 'いくつものシートにまたがる参照（Sheet1:Sheet3!A1）は使えません',
  range_with_sheet:
    '範囲の両側にシート名を書く形（Sheet2!A1:Sheet2!B2、A1:Sheet2!B2）は使えません。Sheet2!A1:B2 と書きます',
  r1c1: 'R1C1 の形の参照は使えません。A1 の形で書きます',
  reserved_char: '式に使えない文字があります',
  forbidden_function: 'この関数は使えません（乱数、INFO、INDIRECT、OFFSET、外を読む関数）',
}

/** 人やエージェントが打った A1 の式（先頭の = を含む）を検査する。 */
export function checkFormula(input: string, opts: { maxChars?: number } = {}): FormulaCheck {
  if (!input.startsWith('=')) return { ok: false, problems: [{ code: 'not_formula' }] }
  if (input.length > (opts.maxChars ?? MAX_CELL_CHARS)) return { ok: false, problems: [{ code: 'too_long' }] }
  const scan = scanFormula(input)
  const problems: FormulaProblem[] = scan.problems.map((p) => ({ code: p.code, at: p.at, detail: p.detail }))
  for (const name of forbiddenNames(scan)) problems.push({ code: 'forbidden_function', detail: name })
  return problems.length ? { ok: false, problems, scan } : { ok: true, scan }
}
