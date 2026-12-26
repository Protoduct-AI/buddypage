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

/** 理由の短い説明（英語。エージェントにも届く。人の画面の文は、画面の辞書が持つ）。 */
export const FORMULA_PROBLEM_TEXT: Readonly<Record<FormulaProblemCode, string>> = {
  not_formula: 'A formula starts with =.',
  too_long: `The formula is too long (up to ${MAX_CELL_CHARS} characters).`,
  unclosed_string: 'A " is not closed.',
  unclosed_sheet_name: "A sheet name's ' is not closed.",
  unclosed_paren: 'A parenthesis is not closed.',
  extra_close_paren: 'There are more closing parentheses than opening ones.',
  bracket: 'Square brackets (other workbooks, table references) are not supported.',
  sheet_without_ref: 'A sheet name is not followed by a reference.',
  bad_sheet_name: 'A sheet name has a character that is not allowed.',
  three_d: 'References across several sheets (Sheet1:Sheet3!A1) are not supported.',
  range_with_sheet: 'Write Sheet2!A1:B2, not Sheet2!A1:Sheet2!B2 or A1:Sheet2!B2.',
  r1c1: 'R1C1 references are not supported; use A1 references.',
  reserved_char: 'The formula has a character that is not allowed.',
  forbidden_function:
    'This function is not available (random numbers, INFO, INDIRECT, OFFSET and functions that read outside data).',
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
