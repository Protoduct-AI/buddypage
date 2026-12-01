// 式の小さな読み取り（SPEC v07 S1・S6・S9 の1つめ）。式の意味（演算の順など）は読まない。拾うのは3つ:
//   - 参照: A1、$A$1、A1:B3、A:A、1:1、Sheet1!A1、'名前 空白'!A1、売上!A1（引用符なしの日本語）
//   - 語（参照でない名前）: 関数名、名前、数。断る関数の名前を見るのに使う（forbidden.ts）
//   - 問題: 閉じていない文字列・シート名・かっこ、S6 の断る参照の形
// 元は試作 TS-0 の `proto/ts0/src/refs.ts`（自分で書いたもの）。TS-1 で直したこと:
//   - 語の文字を Unicode の文字・数字・結合文字にした（試作は U+00C0 以上を全部、語の文字にしていて、全角の空白 U+3000 や
//     U+2003 を語の中に入れていた。IronCalc はそれらを空白として読むので、`RAND　()` が名前の検査をすり抜けた）。
//   - S6 の形（3D、`Sheet2!A1:Sheet2!B2`、`A1:Sheet2!B2`、R1C1、角かっこ）を問題として返す。

import { ENGINE_MAX_COL, ENGINE_MAX_ROW } from './limits'

export interface A1End {
  /** 1 始まり。無いのは、行全体（`1:1`）の列。 */
  col?: number
  /** 1 始まり。無いのは、列全体（`A:A`）の行。 */
  row?: number
  absCol: boolean
  absRow: boolean
}

export type RefKind = 'cell' | 'range' | 'cols' | 'rows'

export interface A1Ref {
  /** 書いてあったシートの名前（引用符を外したもの）。無ければ null（式のあるシート）。 */
  sheet: string | null
  kind: RefKind
  a: A1End
  b?: A1End
  /** 式の文字列の中の位置（シート名を含む）。 */
  start: number
  end: number
}

export interface Word {
  text: string
  start: number
  end: number
}

export type ProblemCode =
  | 'unclosed_string'
  | 'unclosed_sheet_name'
  | 'unclosed_paren'
  | 'extra_close_paren'
  | 'bracket'
  | 'sheet_without_ref'
  | 'bad_sheet_name'
  | 'three_d'
  | 'range_with_sheet'
  | 'r1c1'
  | 'reserved_char'

export interface Problem {
  code: ProblemCode
  /** 式の文字列の中の位置。 */
  at: number
  detail?: string
}

export interface Scan {
  refs: A1Ref[]
  words: Word[]
  problems: Problem[]
}

/** 語の文字（Unicode の文字・数字・結合文字と `_` `.` `\`）。空白（全角を含む）は語の文字ではない。 */
export const WORD_CHAR = /[\p{L}\p{N}\p{M}_.\\]/u
const WORD_RUN = /[\p{L}\p{N}\p{M}_.\\$]+/uy
const WORD_START = /[\p{L}\p{N}\p{M}_.\\$]/u
/** 空白（IronCalc は Unicode の空白を全部、空白として読む。JavaScript の \s に無い U+0085 も足す）。 */
export const SPACE = /[\s\u0085]/u

/** 式の中で使えない文字（保存の形の印。formula.ts）。 */
export const PH_OPEN = '\uE000'
export const PH_CLOSE = '\uE001'

const CELL = /(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})/y
const COLS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y
const ROWS = /(\$?)([0-9]{1,7}):(\$?)([0-9]{1,7})/y
const UNQUOTED_SHEET = /([\p{L}_][\p{L}\p{N}\p{M}_.]*)!/uy
const R1C1_WORD = /^R[0-9]*C[0-9]*$/i
/** シートの名前に使えない文字（Excel と IronCalc）。 */
export const BAD_SHEET_CHARS = /[[\]:\\/?*]/

export function colToNumber(s: string): number {
  let n = 0
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

export function numberToCol(n: number): string {
  let s = ''
  let x = n
  while (x > 0) {
    const m = (x - 1) % 26
    s = String.fromCharCode(65 + m) + s
    x = Math.floor((x - 1) / 26)
  }
  return s
}

/**
 * 参照の後ろの字が、参照の終わりとして読める字か。セルの参照（`A1`）の後ろの `(` は、名前の呼び出し（`LOG10(`）なので
 * 参照にしない。列全体・行全体（`A:B`、`1:2`）の後ろの `(` は、参照にする（IronCalc は `=A:B()` を `A:B` と読んで `()` を
 * 捨てる。参照と見ないと、組み立ての時にシートの大きさに直せず、`=R:AND()` のような形が IronCalc を止めた。TS-1）。
 */
function boundaryOk(f: string, end: number, parenEnds = false): boolean {
  const next = f[end]
  if (next === undefined) return true
  if (next === '!' || next === '[') return false
  if (next === '(') return parenEnds
  return !WORD_CHAR.test(next)
}

function matchCell(f: string, p: number): { end: A1End; to: number } | null {
  CELL.lastIndex = p
  const m = CELL.exec(f)
  if (!m) return null
  const col = colToNumber(m[2])
  const row = Number(m[4])
  if (col > ENGINE_MAX_COL || row < 1 || row > ENGINE_MAX_ROW) return null
  return { end: { col, row, absCol: m[1] === '$', absRow: m[3] === '$' }, to: CELL.lastIndex }
}

/** p から参照の本体（シート名の後ろ）を読む。読めなければ null。 */
function matchBody(f: string, p: number): { kind: RefKind; a: A1End; b?: A1End; to: number } | null {
  const c1 = matchCell(f, p)
  if (c1) {
    if (f[c1.to] === ':') {
      const c2 = matchCell(f, c1.to + 1)
      if (c2 && boundaryOk(f, c2.to)) return { kind: 'range', a: c1.end, b: c2.end, to: c2.to }
    }
    if (boundaryOk(f, c1.to)) return { kind: 'cell', a: c1.end, to: c1.to }
  }
  COLS.lastIndex = p
  let m = COLS.exec(f)
  if (m && boundaryOk(f, COLS.lastIndex, true)) {
    const a = colToNumber(m[2])
    const b = colToNumber(m[4])
    if (a <= ENGINE_MAX_COL && b <= ENGINE_MAX_COL)
      return {
        kind: 'cols',
        a: { col: a, absCol: m[1] === '$', absRow: false },
        b: { col: b, absCol: m[3] === '$', absRow: false },
        to: COLS.lastIndex,
      }
  }
  ROWS.lastIndex = p
  m = ROWS.exec(f)
  if (m && boundaryOk(f, ROWS.lastIndex, true)) {
    const a = Number(m[2])
    const b = Number(m[4])
    if (a >= 1 && b >= 1 && a <= ENGINE_MAX_ROW && b <= ENGINE_MAX_ROW)
      return {
        kind: 'rows',
        a: { row: a, absRow: m[1] === '$', absCol: false },
        b: { row: b, absRow: m[3] === '$', absCol: false },
        to: ROWS.lastIndex,
      }
  }
  return null
}

/** 空白を飛ばして、start の前の文字の位置（無ければ -1）。 */
function prevNonSpace(f: string, start: number): number {
  let k = start - 1
  while (k >= 0 && SPACE.test(f[k])) k--
  return k
}

/** 式（先頭の = を含む）を読む。 */
export function scanFormula(f: string): Scan {
  const refs: A1Ref[] = []
  const words: Word[] = []
  const problems: Problem[] = []
  let depth = 0

  /** シート名つきの参照の前に `:` があれば、S6 の形（3D か、両側にシート名のある範囲）。 */
  const colonBefore = (start: number) => {
    const k = prevNonSpace(f, start)
    if (k < 0 || f[k] !== ':') return
    const before = prevNonSpace(f, k)
    const last = refs[refs.length - 1]
    if (last && last.end === before + 1) problems.push({ code: 'range_with_sheet', at: k })
    else problems.push({ code: 'three_d', at: k })
  }

  let i = 0
  while (i < f.length) {
    const ch = f[i]
    if (ch === PH_OPEN || ch === PH_CLOSE) {
      problems.push({ code: 'reserved_char', at: i })
      i++
      continue
    }
    if (ch === '"') {
      let j = i + 1
      for (;;) {
        if (j >= f.length) {
          problems.push({ code: 'unclosed_string', at: i })
          return { refs, words, problems }
        }
        if (f[j] === PH_OPEN || f[j] === PH_CLOSE) problems.push({ code: 'reserved_char', at: j })
        if (f[j] === '"') {
          if (f[j + 1] === '"') j += 2
          else break
        } else j++
      }
      i = j + 1
      continue
    }
    if (ch === '[' || ch === ']') {
      problems.push({ code: 'bracket', at: i })
      i++
      continue
    }
    if (ch === "'") {
      let j = i + 1
      let name = ''
      for (;;) {
        if (j >= f.length) {
          problems.push({ code: 'unclosed_sheet_name', at: i })
          return { refs, words, problems }
        }
        if (f[j] === "'") {
          if (f[j + 1] === "'") {
            name += "'"
            j += 2
          } else break
        } else name += f[j++]
      }
      if (name.includes(PH_OPEN) || name.includes(PH_CLOSE)) problems.push({ code: 'reserved_char', at: i })
      if (name.includes(':')) problems.push({ code: 'three_d', at: i, detail: name })
      if (BAD_SHEET_CHARS.test(name.replaceAll(':', '')) || name === '')
        problems.push({ code: 'bad_sheet_name', at: i, detail: name })
      if (f[j + 1] !== '!') {
        problems.push({ code: 'sheet_without_ref', at: i, detail: name })
        i = j + 1
        continue
      }
      const body = matchBody(f, j + 2)
      if (!body) {
        problems.push({ code: 'sheet_without_ref', at: i, detail: name })
        i = j + 2
        continue
      }
      colonBefore(i)
      refs.push({ sheet: name, kind: body.kind, a: body.a, b: body.b, start: i, end: body.to })
      i = body.to
      continue
    }
    if (ch === '(') depth++
    if (ch === ')') {
      depth--
      if (depth < 0) {
        problems.push({ code: 'extra_close_paren', at: i })
        depth = 0
      }
    }
    if (WORD_START.test(ch)) {
      // シート名つき（引用符なし）
      UNQUOTED_SHEET.lastIndex = i
      const sm = UNQUOTED_SHEET.exec(f)
      if (sm) {
        const after = UNQUOTED_SHEET.lastIndex
        const body = matchBody(f, after)
        if (body) {
          colonBefore(i)
          refs.push({ sheet: sm[1], kind: body.kind, a: body.a, b: body.b, start: i, end: body.to })
          i = body.to
          continue
        }
        // `#REF!` などのエラーの値は、シート名ではない。
        if (f[i - 1] !== '#') {
          problems.push({ code: 'sheet_without_ref', at: i, detail: sm[1] })
          words.push({ text: sm[1], start: i, end: after - 1 })
          i = after
          continue
        }
      }
      const body = matchBody(f, i)
      if (body) {
        refs.push({ sheet: null, kind: body.kind, a: body.a, b: body.b, start: i, end: body.to })
        i = body.to
        continue
      }
      // 参照でない語（関数名、名前、数）は丸ごと飛ばす（途中から参照を拾わない）。
      WORD_RUN.lastIndex = i
      const wm = WORD_RUN.exec(f)
      const end = wm ? WORD_RUN.lastIndex : i + 1
      const text = f.slice(i, end)
      if (R1C1_WORD.test(text.replaceAll('$', ''))) problems.push({ code: 'r1c1', at: i, detail: text })
      words.push({ text, start: i, end })
      i = end
      continue
    }
    i++
  }
  if (depth > 0) problems.push({ code: 'unclosed_paren', at: f.length })
  return { refs, words, problems }
}

const PLAIN_SHEET_NAME = /^[\p{L}_][\p{L}\p{N}\p{M}_.]*$/u

/** 式に書くシート名。引用符が要らない名前（文字で始まる語で、参照・R1C1・TRUE/FALSE に見えない）だけ、そのまま。 */
export function quoteSheet(name: string): string {
  if (
    PLAIN_SHEET_NAME.test(name) &&
    !/^[A-Za-z]{1,3}[0-9]+$/.test(name) &&
    !/^(TRUE|FALSE)$/i.test(name) &&
    !R1C1_WORD.test(name)
  )
    return name
  return `'${name.replaceAll("'", "''")}'`
}

export function renderEnd(e: A1End): string {
  const col = e.col !== undefined ? (e.absCol ? '$' : '') + numberToCol(e.col) : ''
  const row = e.row !== undefined ? (e.absRow ? '$' : '') + e.row : ''
  return col + row
}
