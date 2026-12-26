// 一覧のカードの「下見」の要約（SPEC_thumbs_v01 5.2）。サーバー（部屋・cron）が本物の中身から作り、一覧の画面が自前の部品で描く。
//
// 型と確かめの関数はここに1つ。**サーバーの書く前と、画面の描く前の両方で `checkPreview` を通す**。
// 決まり:
//   - 字は Unicode のコードポイントで数える。切ったら末尾に「…」。
//   - 文字から、制御文字と、向きを変える制御文字（U+202A〜202E、U+2066〜2069）を除く。改行・タブは空白にする。
//   - 色は `#rrggbb` だけ（合わなければ付けない）。位置と大きさは 0〜1000 の整数に収める。
//   - 知らない `t`・知らない項目は捨てる（形の版が上がっても、古い画面が壊れない）。知らない `v`・知らない `kind` は null（飾り）。
//   - 全体は UTF-8 で `PREVIEW_MAX_BYTES` まで。超えたら後ろから削る（`fitPreview`）。削っても収まらなければ null。
// 形を変えるときは `PREVIEW_VERSION` を上げる（cron が古い `v` の行を作り直す）。

/** 要約の形の版。 */
export const PREVIEW_VERSION = 1
/** 形の版の型（版を上げるときは、上の数だけを変えれば、作る側と描く側の型がそろって変わる）。 */
export type PreviewVersion = typeof PREVIEW_VERSION
/** 要約1件の大きさの上限（UTF-8 のバイト）。 */
export const PREVIEW_MAX_BYTES = 4096
/** 下見の口に1回で頼める ID の数。 */
export const PREVIEW_BATCH_MAX = 24

export const PREVIEW_LIMITS = {
  docBlocks: 14,
  docChars: 120,
  slideLineChars: 80,
  slideLinesPerSlot: 6,
  boardItems: 60,
  boardChars: 24,
  sheetRows: 8,
  sheetCols: 6,
  sheetChars: 24,
  pageLines: 8,
  pageChars: 80,
  /** 位置と大きさの範囲（0〜この数）。 */
  boardSpan: 1000,
  /** スライドの欄の名前・型の名前の長さ（確かめるだけ。名前の一覧は `@app/slides` が持つ）。 */
  nameChars: 32,
} as const

export const DOC_LINE_TYPES = [
  'h1',
  'h2',
  'h3',
  'p',
  'li',
  'ol',
  'todo',
  'quote',
  'code',
  'table',
  'image',
  'file',
  'callout',
  'rule',
  'other',
] as const
export type DocLineType = (typeof DOC_LINE_TYPES)[number]

export const BOARD_ITEM_TYPES = [
  'rect',
  'ellipse',
  'diamond',
  'line',
  'arrow',
  'draw',
  'text',
  'image',
  'frame',
] as const
export type BoardItemType = (typeof BOARD_ITEM_TYPES)[number]

export const PAGE_PREVIEW_FORMATS = ['html', 'react', 'svg', 'mermaid'] as const
export type PagePreviewFormat = (typeof PAGE_PREVIEW_FORMATS)[number]

export interface DocLine {
  t: DocLineType
  s?: string
  done?: boolean
}
export interface SlideSlot {
  slot: string
  lines?: { s: string; level: number }[]
  image?: true
}
export interface BoardItem {
  t: BoardItemType
  x: number
  y: number
  w: number
  h: number
  c?: string
  f?: string
  s?: string
}
export interface SheetCell {
  s?: string
  n?: true
  f?: true
}
export interface PageLine {
  t: 'h' | 'p'
  s: string
}

export type Preview =
  | { v: PreviewVersion; kind: 'doc'; blocks: DocLine[] }
  | { v: PreviewVersion; kind: 'slides'; layout: string; slots: SlideSlot[]; count: number }
  | { v: PreviewVersion; kind: 'board'; items: BoardItem[]; more: boolean }
  | { v: PreviewVersion; kind: 'sheet'; rows: SheetCell[][] }
  | { v: PreviewVersion; kind: 'page'; format: PagePreviewFormat; title?: string; lines: PageLine[] }

export type PreviewKind = Preview['kind']

// ---------------------------------------------------------------- 文字

// 制御文字（C0・DEL・C1）と、向きを変える制御文字。改行・タブは先に空白にする。
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を除くための式
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g
const SPACE_RE = /[\t\n\r\f\v\u2028\u2029]+/g

/**
 * 下見に置く文字にする: 改行を空白に、制御文字を除き、前後の空白を除き、`max` 字（コードポイント）で切る（切ったら末尾に「…」。
 * 「…」も1字に数える）。
 */
export function previewText(raw: unknown, max: number): string {
  if (typeof raw !== 'string' || max < 1) return ''
  const cleaned = raw.replace(SPACE_RE, ' ').replace(CONTROL_RE, '').replace(/ {2,}/g, ' ').trim()
  const chars = Array.from(cleaned)
  if (chars.length <= max) return cleaned
  return `${chars
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/

/** `#rrggbb` なら小文字にして返す。違えば undefined。 */
export function previewColor(raw: unknown): string | undefined {
  return typeof raw === 'string' && COLOR_RE.test(raw) ? raw.toLowerCase() : undefined
}

/** 0〜1000 の整数に収める（数でなければ null）。 */
function span(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return Math.min(PREVIEW_LIMITS.boardSpan, Math.max(0, Math.round(raw)))
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const includes = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v)

// ---------------------------------------------------------------- 確かめ

function checkDocLine(raw: unknown): DocLine | null {
  if (!isObj(raw) || !includes(DOC_LINE_TYPES, raw.t)) return null
  const line: DocLine = { t: raw.t }
  const s = previewText(raw.s, PREVIEW_LIMITS.docChars)
  if (s) line.s = s
  if (raw.t === 'todo' && raw.done === true) line.done = true
  return line
}

const NAME_RE = /^[a-z][a-z0-9_-]*$/

function checkName(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length <= PREVIEW_LIMITS.nameChars && NAME_RE.test(raw) ? raw : null
}

function checkSlot(raw: unknown): SlideSlot | null {
  if (!isObj(raw)) return null
  const slot = checkName(raw.slot)
  if (!slot) return null
  const out: SlideSlot = { slot }
  if (raw.image === true) out.image = true
  if (Array.isArray(raw.lines)) {
    const lines: { s: string; level: number }[] = []
    for (const l of raw.lines) {
      if (lines.length >= PREVIEW_LIMITS.slideLinesPerSlot) break
      if (!isObj(l)) continue
      const s = previewText(l.s, PREVIEW_LIMITS.slideLineChars)
      if (!s) continue
      const level = typeof l.level === 'number' && Number.isInteger(l.level) ? Math.min(3, Math.max(0, l.level)) : 0
      lines.push({ s, level })
    }
    if (lines.length > 0) out.lines = lines
  }
  return out
}

function checkBoardItem(raw: unknown): BoardItem | null {
  if (!isObj(raw) || !includes(BOARD_ITEM_TYPES, raw.t)) return null
  const x = span(raw.x)
  const y = span(raw.y)
  const w = span(raw.w)
  const h = span(raw.h)
  if (x === null || y === null || w === null || h === null) return null
  const item: BoardItem = { t: raw.t, x, y, w, h }
  const c = previewColor(raw.c)
  if (c) item.c = c
  const f = previewColor(raw.f)
  if (f) item.f = f
  const s = previewText(raw.s, PREVIEW_LIMITS.boardChars)
  if (s) item.s = s
  return item
}

function checkSheetCell(raw: unknown): SheetCell {
  if (!isObj(raw)) return {}
  const cell: SheetCell = {}
  if (raw.f === true) {
    cell.f = true
    return cell
  }
  const s = previewText(raw.s, PREVIEW_LIMITS.sheetChars)
  if (s) cell.s = s
  if (raw.n === true && s) cell.n = true
  return cell
}

function checkPageLine(raw: unknown): PageLine | null {
  if (!isObj(raw) || (raw.t !== 'h' && raw.t !== 'p')) return null
  const s = previewText(raw.s, PREVIEW_LIMITS.pageChars)
  return s ? { t: raw.t, s } : null
}

function list<T>(raw: unknown, max: number, check: (v: unknown) => T | null): T[] {
  const out: T[] = []
  if (!Array.isArray(raw)) return out
  for (const v of raw) {
    if (out.length >= max) break
    const ok = check(v)
    if (ok !== null) out.push(ok)
  }
  return out
}

/**
 * 要約を確かめて、決まりの形だけを残した写しを返す。知らない `v`・知らない `kind`・形の壊れたものは null。
 * 知らない `t`・知らない項目は黙って捨てる。大きさ（4096 バイト）はここでは見ない（`fitPreview`）。
 */
export function checkPreview(raw: unknown): Preview | null {
  if (!isObj(raw) || raw.v !== PREVIEW_VERSION) return null
  switch (raw.kind) {
    case 'doc':
      return { v: PREVIEW_VERSION, kind: 'doc', blocks: list(raw.blocks, PREVIEW_LIMITS.docBlocks, checkDocLine) }
    case 'slides': {
      const layout = checkName(raw.layout)
      if (!layout) return null
      const count =
        typeof raw.count === 'number' && Number.isInteger(raw.count) ? Math.min(9999, Math.max(0, raw.count)) : 0
      return { v: PREVIEW_VERSION, kind: 'slides', layout, slots: list(raw.slots, 8, checkSlot), count }
    }
    case 'board':
      return {
        v: PREVIEW_VERSION,
        kind: 'board',
        items: list(raw.items, PREVIEW_LIMITS.boardItems, checkBoardItem),
        more: raw.more === true,
      }
    case 'sheet': {
      const rows: SheetCell[][] = []
      if (Array.isArray(raw.rows))
        for (const r of raw.rows.slice(0, PREVIEW_LIMITS.sheetRows))
          rows.push(Array.isArray(r) ? r.slice(0, PREVIEW_LIMITS.sheetCols).map(checkSheetCell) : [])
      return { v: PREVIEW_VERSION, kind: 'sheet', rows }
    }
    case 'page': {
      if (!includes(PAGE_PREVIEW_FORMATS, raw.format)) return null
      const out: Preview = {
        v: PREVIEW_VERSION,
        kind: 'page',
        format: raw.format,
        lines: list(raw.lines, PREVIEW_LIMITS.pageLines, checkPageLine),
      }
      const title = previewText(raw.title, PREVIEW_LIMITS.pageChars)
      if (title) out.title = title
      return out
    }
    default:
      return null
  }
}

// ---------------------------------------------------------------- 大きさ

const encoder = new TextEncoder()

/** 要約の JSON の UTF-8 のバイト数。 */
export function previewBytes(p: Preview): number {
  return encoder.encode(JSON.stringify(p)).length
}

/**
 * 4096 バイトに収める。超えたら後ろから削る（文書は末尾のブロック、スライドは後ろの欄の後ろの行、ボードは小さい要素（`more` を立てる）、
 * シートは下の行、ページは末尾の行）。削っても収まらなければ null。渡した値は変えない。
 */
export function fitPreview(input: Preview): Preview | null {
  const p = structuredClone(input) as Preview
  for (let guard = 0; guard < 512; guard++) {
    if (previewBytes(p) <= PREVIEW_MAX_BYTES) return p
    if (!shrink(p)) return null
  }
  return null
}

function shrink(p: Preview): boolean {
  switch (p.kind) {
    case 'doc':
      return p.blocks.pop() !== undefined
    case 'slides': {
      for (let i = p.slots.length - 1; i >= 0; i--) {
        const slot = p.slots[i] as SlideSlot
        if (slot.lines && slot.lines.length > 0) {
          slot.lines.pop()
          if (slot.lines.length === 0) delete slot.lines
          return true
        }
      }
      return p.slots.pop() !== undefined
    }
    case 'board': {
      if (p.items.length === 0) return false
      let smallest = 0
      for (let i = 1; i < p.items.length; i++) {
        const a = p.items[i] as BoardItem
        const b = p.items[smallest] as BoardItem
        if (a.w * a.h < b.w * b.h) smallest = i
      }
      p.items.splice(smallest, 1)
      p.more = true
      return true
    }
    case 'sheet':
      return p.rows.pop() !== undefined
    case 'page':
      if (p.lines.length > 0) {
        p.lines.pop()
        return true
      }
      if (p.title !== undefined) {
        delete p.title
        return true
      }
      return false
  }
}

/** 下見の口・設定の ID の形（文書の ID と同じ。英数字と `_`・`-`、1〜64 字）。 */
export const PREVIEW_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
