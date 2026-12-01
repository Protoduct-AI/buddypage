// コピー・貼り付け（TS-4）。
// - **外へは値**: 表示の値をタブ区切り（TSV。表計算の形。タブ・改行・" を含むセルは " で囲む）で `text/plain` に入れる。
// - **アプリの中は式**: 同じ画面の中でコピーしたもの（覚えた TSV と、貼る文字が同じとき）は、式を持ち運び、**相対の参照を
//   ずらす**（`$` の付いた所は動かさない）。ずれて 1 行目・A 列より前へ出る参照は `#REF!`。
// - 外から貼った文字は、打った文字と同じに読む（数・日付・円）。ただし `=` で始まる文字は式にしない（文字として入れる。
//   V9 の取り込みと同じ守り。外から持ち込んだ式を、気づかずに動かさない）。
import { ENGINE_MAX_COL, ENGINE_MAX_ROW, type A1End, quoteSheet, renderEnd, scanFormula } from '@app/sheet'

/** TSV の1つのセル。 */
function tsvField(s: string): string {
  return /[\t\n\r"]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

export function toTsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(tsvField).join('\t')).join('\n')
}

/** TSV を読む（" で囲んだセルの中のタブ・改行を通す）。終わりの改行は1つ外す。 */
export function parseTsv(text: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const rows: string[][] = []
  let row: string[] = []
  let i = 0
  let field = ''
  let quoted = false
  let start = true
  while (i < src.length) {
    const ch = src[i]
    if (start && ch === '"') {
      quoted = true
      start = false
      i++
      continue
    }
    start = false
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      field += ch
      i++
      continue
    }
    if (ch === '\t') {
      row.push(field)
      field = ''
      start = true
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      start = true
    } else field += ch
    i++
  }
  row.push(field)
  rows.push(row)
  return rows
}

function shiftEnd(e: A1End, dr: number, dc: number): A1End | null {
  const out = { ...e }
  if (e.row !== undefined && !e.absRow) out.row = e.row + dr
  if (e.col !== undefined && !e.absCol) out.col = e.col + dc
  if (out.row !== undefined && (out.row < 1 || out.row > ENGINE_MAX_ROW)) return null
  if (out.col !== undefined && (out.col < 1 || out.col > ENGINE_MAX_COL)) return null
  return out
}

/** 式の相対の参照を (dr, dc) だけずらす。読めない式（閉じていない文字列など）は、そのまま返す。 */
export function shiftFormula(text: string, dr: number, dc: number): string {
  if (!text.startsWith('=') || (dr === 0 && dc === 0)) return text
  const scan = scanFormula(text)
  if (scan.problems.length) return text
  let out = ''
  let at = 0
  for (const ref of [...scan.refs].sort((x, y) => x.start - y.start)) {
    out += text.slice(at, ref.start)
    const a = shiftEnd(ref.a, dr, dc)
    const b = ref.b ? shiftEnd(ref.b, dr, dc) : undefined
    if (!a || b === null) out += '#REF!'
    else {
      const prefix = ref.sheet === null ? '' : `${quoteSheet(ref.sheet)}!`
      out += prefix + renderEnd(a) + (b ? `:${renderEnd(b)}` : '')
    }
    at = ref.end
  }
  return out + text.slice(at)
}

/** この画面の中でコピーしたもの（貼るときに、同じ TSV なら式を持ち運ぶ）。 */
export interface InternalCopy {
  tsv: string
  /** 写した範囲の左上（0 始まり）。 */
  row: number
  col: number
  /** セルごとの打ち直せる文字（式の欄と同じ形）。 */
  texts: string[][]
}

let lastCopy: InternalCopy | null = null

export const rememberCopy = (copy: InternalCopy | null) => {
  lastCopy = copy
}

export interface PasteCell {
  row: number
  col: number
  text: string
  literal?: boolean
}

/** 貼る文字を、書くセルの並びにする（左上が (row, col)）。 */
export function pasteCells(text: string, row: number, col: number): PasteCell[] {
  const copy = lastCopy
  const out: PasteCell[] = []
  if (copy && normalize(copy.tsv) === normalize(text)) {
    const dr = row - copy.row
    const dc = col - copy.col
    copy.texts.forEach((r, i) => {
      r.forEach((t, j) => {
        out.push({ row: row + i, col: col + j, text: t.startsWith('=') ? shiftFormula(t, dr, dc) : t })
      })
    })
    return out
  }
  parseTsv(text).forEach((r, i) => {
    r.forEach((t, j) => {
      out.push({ row: row + i, col: col + j, text: t, literal: t.startsWith('=') })
    })
  })
  return out
}

const normalize = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n$/, '')
