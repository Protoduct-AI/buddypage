// CSV の取り込みと書き出し（SPEC v07 TS-6、3b 章 V9）。IronCalc を使わない（部屋・本体の Worker・画面が同じものを読む）。
//
// **書き出しの守り（V9。OWASP の CSV Injection の勧め、監査の CSV（TC-3）と同じ形）**: 表計算ソフトが式として読まないように、
// 頭が `=`・`+`・`-`・`@`・`|`・`%`（全角の ＝＋－＠ も）、タブ・改行（CR・LF）で始まる文字、**頭の空白の後ろ**にそれらがある文字
// には、前に `'` を付ける。`'` が続いた後ろにそれらがある文字（`'=1`）にも、もう1つ付ける（取り込みで1つだけ外すので、往復で
// 同じに戻る）。数・真偽のセルは、表示が数の形（`-1,000`・`-¥1,000`・`50%`・`2026/11/26`）のときだけ、付けない。
//
// **取り込み（V9）**: `=` で始まる値は、**文字として入れる**（式にするのは、人が「式として取り込む」を選んだときだけ。そのときも、
// ふつうの式の検査（S6・S9 の1つめ。外のブック `[x.xlsx]Sheet1!A1` など）を通らなければ、何も書かずに断る）。数・日付などは、
// 打った文字と同じ読み替え（S4。input.ts の `parseValueText`）。頭の `'` は、その後ろが守りの字のときだけ1つ外して文字にする
// （書き出しの逆）。ほかの `'` は、そのまま残す（`'abc` は `'abc`）。
//
// 文字コードは UTF-8 だけ（BOM あり・なし）。**Shift_JIS・UTF-16 は最初の範囲に入れない**（読めなければ、何も書かずに断る。画面に
// そう書く）。区切りは `,`（`.tsv` はタブ）。行の終わりは CRLF・LF・CR。`"` で囲んだ中の改行・区切りは、そのまま値（改行は LF に
// そろえる）。閉じていない `"` は断る。`"` の途中の `"`（`ab"c`）、閉じた後ろの字（`"ab"c`）は、そのまま字として読む（Excel と同じ
// 寛い読み方）。

import type { A1Sheet } from './a1book'
import { parseValueText, type Interpreted } from './input'
import { formatDateTime, isDateTimeKind, type NumFmt } from './numfmt'
import { MAX_CELL_CHARS, MAX_CELLS, MAX_COLS, MAX_ROWS } from './limits'

/** 取り込める CSV の大きさ（バイト。仮の値。文書1つの保存の上限 5 MiB より小さく）。 */
export const MAX_CSV_BYTES = 4 * 1024 * 1024

/** 書き出しの守りが要る文字か（`'` が続いた後ろも見る）。 */
// 頭の空白には、幅の無い字・向きの印（U+200B〜U+200F、U+2060、U+061C）も入れる（\s に入らない。レビュー TS-6 の気づき3）。
const GUARD_AFTER_QUOTES = /^'*(?:[\s​-‏⁠؜]*[=+\-@|%＝＋－＠]|[\t\r\n])/u
/** 取り込みで `'` を1つ外す形（書き出しで付けたもの）。 */
const GUARDED = /^'(?:'*(?:[\s​-‏⁠؜]*[=+\-@|%＝＋－＠]|[\t\r\n]))/u

/** 書き出しで、前に `'` を付けるか（V9）。 */
export function needsCsvGuard(text: string): boolean {
  return GUARD_AFTER_QUOTES.test(text)
}

/** 書き出しの守り（`'` を付ける）だけをした文字。囲み（`"`）はしない。 */
export function guardCsvText(text: string): string {
  return needsCsvGuard(text) ? `'${text}` : text
}

/**
 * 数・真偽のセルの表示として、守りを外してよい形（当方の7つの数の形と標準の出す字だけ）。これ以外は、数のセルでも守る
 * （表示に思わぬ字が入っても、式にさせない）。
 */
const SAFE_SHOWN =
  /^(?:-?[¥]?\d[\d,]*(?:\.\d+)?(?:[eE][+-]?\d+)?%?|-?¥?\.\d+|\d{1,4}\/\d{1,2}\/\d{1,2}(?: \d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2}(?::\d{2})?|TRUE|FALSE)$/

/** セルの種類（IronCalc の番号。1 数、2 文字、4 真偽、16 誤り。0 は空か分からない）。 */
export type CsvCellKind = number

/** 書き出しの1つの欄（守りと囲み）。 */
export function csvField(text: string, kind?: CsvCellKind): string {
  const safe = (kind === 1 || kind === 4) && SAFE_SHOWN.test(text)
  const t = safe ? text : guardCsvText(text)
  return /[",\r\n]/.test(t) || /^\s|\s$/.test(t) ? `"${t.replaceAll('"', '""')}"` : t
}

/** 書き出しの CSV（頭に BOM。行の終わりは CRLF。表計算ソフトが UTF-8 として開くため）。 */
export function toCsv(rows: readonly (readonly { text: string; kind?: CsvCellKind }[])[]): string {
  return `﻿${rows.map((r) => r.map((c) => csvField(c.text, c.kind)).join(',')).join('\r\n')}\r\n`
}

export type CsvErrorCode =
  | 'too_large'
  | 'encoding'
  | 'binary'
  | 'empty'
  | 'unclosed_quote'
  | 'too_many_rows'
  | 'too_many_cols'
  | 'cell_too_long'
  | 'too_many_cells'

export interface CsvError {
  code: CsvErrorCode
  /** 1 始まりの行（分かるとき）。 */
  row?: number
  /** 1 始まりの列（分かるとき）。 */
  col?: number
  /** 上限（数のとき）。 */
  limit?: number
}

export type CsvParse = { ok: true; rows: string[][]; cells: number } | { ok: false; error: CsvError }

/**
 * ファイルのバイトを文字にする（UTF-8 だけ。BOM は外す）。UTF-16 の BOM、UTF-8 として読めないバイト（Shift_JIS など）、
 * NUL を含むものは断る。
 */
export function decodeCsvBytes(bytes: Uint8Array): { ok: true; text: string } | { ok: false; error: CsvError } {
  if (bytes.byteLength > MAX_CSV_BYTES) return { ok: false, error: { code: 'too_large', limit: MAX_CSV_BYTES } }
  if (bytes.byteLength >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)))
    return { ok: false, error: { code: 'encoding' } }
  let text: string
  try {
    // ignoreBOM: false（既定）で、頭の UTF-8 の BOM を外す。
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    return { ok: false, error: { code: 'encoding' } }
  }
  if (text.includes('\u0000')) return { ok: false, error: { code: 'binary' } }
  return { ok: true, text }
}

export interface CsvParseOptions {
  /** 区切り（既定 `,`）。 */
  delimiter?: ',' | '\t'
  maxRows?: number
  maxCols?: number
  maxCellChars?: number
  /** 中身のあるセルの数の上限（既定 `MAX_CELLS`。画面は、ブックの残りを渡す）。 */
  maxCells?: number
}

/**
 * CSV を読む（RFC 4180 に、寛い読み方を足したもの）。上限を越えたら、そこで止めて断る（全部を読んでから数えない）。
 * 終わりの空の行は数えない。行ごとに欄の数が違ってよい。
 */
export function parseCsv(text: string, opts: CsvParseOptions = {}): CsvParse {
  const d = opts.delimiter ?? ','
  const maxRows = opts.maxRows ?? MAX_ROWS
  const maxCols = opts.maxCols ?? MAX_COLS
  const maxChars = opts.maxCellChars ?? MAX_CELL_CHARS
  const maxCells = opts.maxCells ?? MAX_CELLS
  if (text.startsWith('\uFEFF')) text = text.slice(1)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let cells = 0
  /** 今の行に欄が始まっているか（空の行と、`a,` の終わりの空の欄を分ける）。 */
  let started = false
  /** 今の欄が `"` で囲んで始まったか（閉じた後ろの字は、字として足す）。 */
  let quoted = false
  const at = () => ({ row: rows.length + 1, col: row.length + 1 })

  const endField = (): CsvError | null => {
    // 終わりの空の欄は数えない（表計算ソフトの書き出しは、空の欄を右に並べることがある）。
    if (row.length >= maxCols && field !== '') return { code: 'too_many_cols', ...at(), limit: maxCols }
    if (field.length > maxChars) return { code: 'cell_too_long', ...at(), limit: maxChars }
    if (field !== '' && ++cells > maxCells) return { code: 'too_many_cells', row: rows.length + 1, limit: maxCells }
    row.push(field)
    field = ''
    quoted = false
    return null
  }
  const endRow = (): CsvError | null => {
    if (rows.length >= maxRows) return { code: 'too_many_rows', row: rows.length + 1, limit: maxRows }
    // 終わりの空の欄は落とす（`a,b,,` は2つ）。
    let k = row.length
    while (k > 0 && row[k - 1] === '') k--
    if (k > maxCols) return { code: 'too_many_cols', row: rows.length + 1, col: k, limit: maxCols }
    rows.push(k === row.length ? row : row.slice(0, k))
    row = []
    started = false
    return null
  }

  let i = 0
  const n = text.length
  while (i < n) {
    const ch = text[i]
    if (ch === '"' && field === '' && !quoted) {
      const where = at()
      i++
      let closed = false
      while (i < n) {
        const c = text[i]
        if (c === '"') {
          if (text[i + 1] === '"') {
            field += '"'
            i += 2
            continue
          }
          i++
          closed = true
          break
        }
        if (c === '\r') {
          field += '\n'
          i += text[i + 1] === '\n' ? 2 : 1
        } else {
          field += c
          i++
        }
        if (field.length > maxChars) return { ok: false, error: { code: 'cell_too_long', ...where, limit: maxChars } }
      }
      if (!closed) return { ok: false, error: { code: 'unclosed_quote', ...where } }
      started = true
      quoted = true
      continue
    }
    if (ch === d) {
      const e = endField()
      if (e) return { ok: false, error: e }
      started = true
      i++
      continue
    }
    if (ch === '\r' || ch === '\n') {
      // 空の行（何も無い行）も、行の位置を変えないために、空の行として残す。
      const e = started || row.length > 0 ? (endField() ?? endRow()) : endRow()
      if (e) return { ok: false, error: e }
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1
      continue
    }
    field += ch
    started = true
    i++
    if (field.length > maxChars) return { ok: false, error: { code: 'cell_too_long', ...at(), limit: maxChars } }
  }
  if (started || row.length > 0) {
    const e = endField() ?? endRow()
    if (e) return { ok: false, error: e }
  }
  // 終わりの空の行を落とす。
  while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop()
  if (rows.length === 0) return { ok: false, error: { code: 'empty' } }
  return { ok: true, rows, cells }
}

export interface CsvImportOptions {
  /** `=` で始まる値を式として入れる（人が選んだときだけ。既定は文字）。 */
  formulas?: boolean
}

/**
 * CSV の1つの欄を、セルの中身として読む（V9）。`=` で始まる値は、`formulas` を選んだときだけ式（検査は呼ぶ側の
 * `storeFormula`）。ほかは文字か、数・日付など（S4）。
 */
export function interpretCsvField(field: string, opts: CsvImportOptions = {}): Interpreted {
  if (field === '') return { kind: 'empty' }
  // 書き出しの守り（`'` を1つ付けたもの）は、1つ外して文字のまま。
  if (GUARDED.test(field)) return { kind: 'value', value: field.slice(1) }
  if (field.startsWith('=')) {
    if (opts.formulas && field.length > 1) return { kind: 'formula', text: field }
    return { kind: 'value', value: field }
  }
  if (field.startsWith("'")) return { kind: 'value', value: field }
  const parsed = parseValueText(field)
  if (parsed) return { kind: 'value', value: parsed.value, format: parsed.format }
  return { kind: 'value', value: field }
}

/** ファイルの名前から、区切りを決める（`.tsv`・`.tab` はタブ。ほかは `,`）。 */
export function csvDelimiterFor(fileName: string): ',' | '\t' {
  return /\.(tsv|tab)$/i.test(fileName) ? '\t' : ','
}

/**
 * 計算しないで書き出すときの、セルの字と種類（計算の Worker が無い・止まったときの代わり）。入力（IronCalc に渡す形）から:
 * 式・`'` 付きの文字は文字（式の文字に守りが付く）、数は数（日付・時刻の形なら当方の表示）、真偽は真偽。
 */
export function csvInputText(c: { input: string; numFmt?: NumFmt }): { text: string; kind: CsvCellKind } {
  const s = c.input
  if (s.startsWith("'")) return { text: s.slice(1), kind: 2 }
  if (s.startsWith('=')) return { text: s, kind: 2 }
  if (s === 'TRUE' || s === 'FALSE') return { text: s, kind: 4 }
  const n = Number(s)
  if (s !== '' && Number.isFinite(n)) {
    if (c.numFmt && isDateTimeKind(c.numFmt.kind)) return { text: formatDateTime(n, c.numFmt) ?? s, kind: 1 }
    return { text: s, kind: 1 }
  }
  return { text: s, kind: 2 }
}

/** シートの中身のある範囲（行・列の数。空なら 0）。 */
export function usedSize(sheet: Pick<A1Sheet, 'cells'>): { rows: number; cols: number } {
  let rows = 0
  let cols = 0
  for (const c of sheet.cells) {
    if (c.row + 1 > rows) rows = c.row + 1
    if (c.col + 1 > cols) cols = c.col + 1
  }
  return { rows, cols }
}

/** 計算しないで、シートを CSV にする（入力のまま。式は守りの付いた文字）。 */
export function sheetCsvFromInputs(sheet: Pick<A1Sheet, 'cells'>): string {
  const { rows, cols } = usedSize(sheet)
  const grid = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({ text: '' }) as { text: string; kind?: CsvCellKind }),
  )
  for (const c of sheet.cells) grid[c.row][c.col] = csvInputText(c)
  return toCsv(grid)
}

/** 書き出すファイルの名前（題とシートの名前。ファイルの名前に使えない字を外す。100 字まで）。 */
export function csvFileName(title: string, sheet: string): string {
  const clean = (s: string) =>
    controlsTo(s, ' ')
      .replace(/["\\/:*?<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const base = [clean(title), clean(sheet)].filter(Boolean).join(' - ') || 'sheet'
  return `${[...base].slice(0, 100).join('').trim()}.csv`
}

/** 制御文字（U+0000〜U+001F・U+007F）と、式の保存の印（U+E000・U+E001）を、`to` に置き換える（名前を作るとき）。 */
export function controlsTo(s: string, to: string): string {
  let out = ''
  for (const ch of s) {
    const code = ch.charCodeAt(0)
    out += code < 0x20 || code === 0x7f || code === 0xe000 || code === 0xe001 ? to : ch
  }
  return out
}
