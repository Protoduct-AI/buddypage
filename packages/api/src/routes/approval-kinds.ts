// 承認の「変更の種類」のうち、部屋の書く口へ依頼をそのまま送る種類（ボード・スライド・シート TS-3・ページ TP-3。この後のページ TP-3）を、
// 1か所に並べる（SPEC v07 8章「承認の『変更の種類』を足す形を1つにそろえる」。TL-3 で作った）。
//
// 種類を足すときは、この表に1つ足すだけでよい（承認の経路 approvals.ts は、表を引くだけ）:
//   parse   保存した中身（`approvals.change`）を、形を全部確かめて読む。違えば null（その承認は無効になる）。
//   view    承認の画面に渡す形（`ApprovalView['change']` の1つ）。画面は packages/web/src/shell/approval/ の同じ種類の部品。
//   bound   承認に結びつける番号の表（`approvals.base_block_revs` に入れる。記録と、実行の時の照らし合わせ）。
//   run     実行: 部屋の書く口に、依頼そのまま＋冪等の印＋`expect_meta_rev`＋結びつけた番号を送る。部屋は書く直前に照らし、
//           違えば書かない（`approval_stale`・`sharing_changed`）。
//   audit   実行した記録の操作の名前。
// 文書の書き込み（doc.edit）と版の復元（version.restore）は、前からの形のまま approvals.ts にある（流す書き込み・版の写しが
// 違うため）。

import { type RoomBoardEditAnswer, editBoardRoom } from '../board/ops/room-edit'
import { DECK_BOUND_ID, type DeckChange, layoutRemoved, type SlideChangeRow } from '../slides/ops/plan'
import { layoutRemovedProblems } from '../slides/ops/request'
import { workerHtmlOnly } from '../slides/gate'
import { editSlidesRoom } from '../slides/ops/room-edit'
import { SHEET_UNIT_RE, type SheetChangeRow, type SheetSummary, SUMMARY_KEYS } from '../sheet/ops/plan'
import { editSheetRoom } from '../sheet/ops/room-edit'
import { editPageRoom } from '../page/ops/room-edit'
import type { PageHunk } from '../page/ops/diff'
import { type PageAnchor, readPageAnchors } from '../page/ops/request'
import { isLayoutName, isSlideId, isSlideLayout, isTabSlot, TAB_SLOTS, THEME_KEYS, type ThemeKey } from '@app/slides'
import { isPageFormat, type PageFormat } from '@app/shared'
import type { Bindings, Person } from '../types'

export interface IdemBinding {
  mark: string
  hash: string
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const HEX64 = /^[0-9a-f]{64}$/

export function parseIdem(v: unknown): IdemBinding | null | undefined {
  if (v === null) return null
  if (!isRecord(v) || typeof v.mark !== 'string' || !HEX64.test(v.mark)) return undefined
  if (typeof v.hash !== 'string' || !HEX64.test(v.hash)) return undefined
  return { mark: v.mark, hash: v.hash }
}

function parseRevs(v: unknown, max: number): Record<string, number> | null {
  if (!isRecord(v)) return null
  const out: Record<string, number> = {}
  const rows = Object.entries(v)
  if (rows.length > max) return null
  for (const [id, ver] of rows) {
    if (!isCount(ver)) return null
    out[id] = ver
  }
  return out
}

function parseSummary(v: unknown): { added: number; edited: number; moved: number; deleted: number } | null {
  if (!isRecord(v) || !isCount(v.added) || !isCount(v.edited) || !isCount(v.moved) || !isCount(v.deleted)) return null
  return { added: v.added, edited: v.edited, moved: v.moved, deleted: v.deleted }
}

// ---------------------------------------------------------------------------------------------
// ボード（T3a-4。ここへ移した。中身は変えていない）
// ---------------------------------------------------------------------------------------------

/** ボードの要素1つの下見の行（承認の画面に、種類と文字を並べる。board/ops/plan.ts の `BoardChange` と同じ形）。 */
export interface BoardChangeRow {
  id: string
  change: 'add' | 'edit' | 'move' | 'delete'
  /** Excalidraw の要素の種類（rectangle・text・frame・arrow など）。 */
  type: string
  /** 意味の単位の印の種類（note・section など）。人が描いた要素には無い。 */
  kind?: string
  /** 文字（文字の要素か、セクションの名前）。消すときは消す前の文字。人やエージェントが書いた文字。 */
  text?: string
}

/** ボードの書き込み（T3a-4）。部屋への依頼の全部と、見せた要素の一覧、結びつける要素ごとの番号。 */
export interface BoardEditChange {
  kind: 'board.edit'
  /** 部屋に送る依頼（board_edit は `{ base_version, ops }`、board_create の中身は `{ create }`）。実行のとき、そのまま送る。 */
  request: { base_version: number; ops: Record<string, unknown>[] } | { create: Record<string, unknown> }
  idem: IdemBinding | null
  /** 承認に結びつける要素ごとの番号（R3。部屋の下見の `element_revs`）。 */
  elementRevs: Record<string, number>
  preview: BoardChangeRow[]
  summary: { added: number; edited: number; moved: number; deleted: number }
}

const BOARD_CHANGE_KINDS = new Set(['add', 'edit', 'move', 'delete'])
const SHORT_NAME = /^[a-z][a-z0-9-]{0,31}$/

function parseBoardChange(value: Record<string, unknown>): BoardEditChange | null {
  const idem = parseIdem(value.idem)
  if (idem === undefined || !isRecord(value.request) || !isRecord(value.elementRevs) || !isRecord(value.summary))
    return null
  const req = value.request
  let request: BoardEditChange['request']
  if (req.create !== undefined) {
    if (!isRecord(req.create) || Object.keys(req).length !== 1) return null
    request = { create: req.create }
  } else {
    if (!isCount(req.base_version) || !Array.isArray(req.ops) || req.ops.length === 0 || req.ops.length > 100)
      return null
    if (!req.ops.every((op) => isRecord(op) && typeof op.op === 'string') || Object.keys(req).length !== 2) return null
    request = { base_version: req.base_version, ops: req.ops as Record<string, unknown>[] }
  }
  const elementRevs = parseRevs(value.elementRevs, Number.POSITIVE_INFINITY)
  if (!elementRevs) return null
  if (!Array.isArray(value.preview) || value.preview.length > 10_000) return null
  const preview: BoardChangeRow[] = []
  for (const r of value.preview) {
    if (!isRecord(r) || typeof r.id !== 'string' || typeof r.change !== 'string' || !BOARD_CHANGE_KINDS.has(r.change))
      return null
    if (typeof r.type !== 'string' || !SHORT_NAME.test(r.type)) return null
    if (r.kind !== undefined && (typeof r.kind !== 'string' || !SHORT_NAME.test(r.kind))) return null
    if (r.text !== undefined && typeof r.text !== 'string') return null
    preview.push({
      id: r.id,
      change: r.change as BoardChangeRow['change'],
      type: r.type,
      ...(r.kind !== undefined ? { kind: r.kind as string } : {}),
      ...(r.text !== undefined ? { text: r.text as string } : {}),
    })
  }
  const summary = parseSummary(value.summary)
  if (!summary) return null
  return { kind: 'board.edit', request, idem, elementRevs, preview, summary }
}

export interface BoardEditView {
  kind: 'board.edit'
  create: boolean
  baseVersion: number | null
  changes: BoardChangeRow[]
  summary: BoardEditChange['summary']
}

// ---------------------------------------------------------------------------------------------
// スライド（TL-3）
// ---------------------------------------------------------------------------------------------

/** スライドの書き込み（TL-3）。部屋への依頼の全部と、スライドごとの「どの欄が、何から何に」、結びつける番号。 */
export interface SlidesEditChange {
  kind: 'slides.edit'
  /** 部屋に送る依頼（slides_edit は `{ base_version, ops }`、slides_create の中身は `{ create: { slides } }`）。 */
  request:
    | { base_version: number; ops: Record<string, unknown>[] }
    | { create: { slides: Record<string, unknown>[]; theme?: Record<string, unknown>; css?: string } }
  idem: IdemBinding | null
  /** 承認に結びつける番号（スライドの ID・欄のタブの ID → 番号。部屋の下見の `slide_revs`）。 */
  slideRevs: Record<string, number>
  preview: SlideChangeRow[]
  summary: { added: number; edited: number; moved: number; deleted: number }
  /** テーマ・共通の CSS の変化（TG-3。無ければ無い）。 */
  deck?: DeckChange
}

export interface SlidesEditView {
  kind: 'slides.edit'
  create: boolean
  baseVersion: number | null
  changes: SlideChangeRow[]
  summary: SlidesEditChange['summary']
  deck?: DeckChange
}

const SLIDE_CHANGES = new Set(['add', 'edit', 'move', 'delete'])
const SLOT_TAB = /^l[0-9A-Za-z]{10}-(title|subtitle|body|body2|image|notes)$/

const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

/** ソースの「違う所」の並び（HTML のスライド・共通の CSS。TG-3）。形が違えば null。 */
function parseHunks(v: unknown): PageHunk[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 500) return null
  const out: PageHunk[] = []
  for (const h of v) {
    const hunk = parseHunk(h)
    if (!hunk) return null
    out.push(hunk)
  }
  return out
}

function parseDeckChange(v: unknown): DeckChange | null {
  if (!isRecord(v) || Object.keys(v).some((k) => k !== 'theme' && k !== 'css')) return null
  const out: DeckChange = {}
  if (v.theme !== undefined) {
    if (!Array.isArray(v.theme) || v.theme.length === 0 || v.theme.length > THEME_KEYS.length) return null
    const theme: NonNullable<DeckChange['theme']> = []
    for (const t of v.theme) {
      if (!isRecord(t) || !(THEME_KEYS as readonly unknown[]).includes(t.key)) return null
      if (!(t.before === null || typeof t.before === 'string') || !(t.after === null || typeof t.after === 'string'))
        return null
      theme.push({ key: t.key as ThemeKey, before: t.before as string | null, after: t.after as string | null })
    }
    out.theme = theme
  }
  if (v.css !== undefined) {
    const css = parseHunks(v.css)
    if (!css) return null
    out.css = css
  }
  return out.theme || out.css ? out : null
}

function parseSlideRow(r: unknown): SlideChangeRow | null {
  if (!isRecord(r) || !isSlideId(r.slide) || typeof r.change !== 'string' || !SLIDE_CHANGES.has(r.change)) return null
  if (!(isCount(r.number) && r.number >= 1) || !isSlideLayout(r.layout)) return null
  if (r.layoutBefore !== undefined && !isLayoutName(r.layoutBefore)) return null
  if (r.moved !== undefined && r.moved !== true) return null
  if (!Array.isArray(r.slots) || r.slots.length > TAB_SLOTS.length) return null
  const slots: SlideChangeRow['slots'] = []
  for (const s of r.slots) {
    if (!isRecord(s) || !isTabSlot(s.name)) return null
    if (!(s.before === null || typeof s.before === 'string') || !(s.after === null || typeof s.after === 'string'))
      return null
    if (s.hidden !== undefined && s.hidden !== true) return null
    slots.push({
      name: s.name,
      before: s.before as string | null,
      after: s.after as string | null,
      ...(s.hidden === true ? { hidden: true as const } : {}),
    })
  }
  // 章の印の変化（TQ-11）。
  let chapter: SlideChangeRow['chapter']
  if (r.chapter !== undefined) {
    const c = r.chapter
    if (!isRecord(c) || !isTextOrNull(c.before) || !isTextOrNull(c.after) || Object.keys(c).length !== 2) return null
    chapter = { before: c.before, after: c.after }
  }
  let html: PageHunk[] | null = null
  if (r.html !== undefined) {
    html = parseHunks(r.html)
    if (!html) return null
  }
  return {
    slide: r.slide,
    change: r.change as SlideChangeRow['change'],
    number: r.number,
    layout: r.layout,
    ...(r.layoutBefore !== undefined
      ? { layoutBefore: r.layoutBefore as NonNullable<SlideChangeRow['layoutBefore']> }
      : {}),
    ...(r.moved === true ? { moved: true as const } : {}),
    slots,
    ...(chapter ? { chapter } : {}),
    ...(html ? { html } : {}),
  }
}

function parseSlidesChange(value: Record<string, unknown>): SlidesEditChange | null {
  const idem = parseIdem(value.idem)
  if (idem === undefined || !isRecord(value.request)) return null
  const req = value.request
  let request: SlidesEditChange['request']
  if (req.create !== undefined) {
    if (!isRecord(req.create) || Object.keys(req).length !== 1) return null
    const slides = req.create.slides
    const { theme, css } = req.create
    if (
      !Array.isArray(slides) ||
      slides.length > 200 ||
      !slides.every(isRecord) ||
      Object.keys(req.create).some((k) => k !== 'slides' && k !== 'theme' && k !== 'css') ||
      (theme !== undefined && !isRecord(theme)) ||
      (css !== undefined && typeof css !== 'string')
    )
      return null
    request = {
      create: {
        slides: slides as Record<string, unknown>[],
        ...(theme !== undefined ? { theme: theme as Record<string, unknown> } : {}),
        ...(css !== undefined ? { css: css as string } : {}),
      },
    }
  } else {
    if (!isCount(req.base_version) || !Array.isArray(req.ops) || req.ops.length === 0 || req.ops.length > 100)
      return null
    if (!req.ops.every((op) => isRecord(op) && typeof op.op === 'string') || Object.keys(req).length !== 2) return null
    request = { base_version: req.base_version, ops: req.ops as Record<string, unknown>[] }
  }
  const slideRevs = parseRevs(value.slideRevs, 1000)
  if (!slideRevs || !Object.keys(slideRevs).every((id) => isSlideId(id) || SLOT_TAB.test(id) || id === DECK_BOUND_ID))
    return null
  if (!Array.isArray(value.preview) || value.preview.length > 400) return null
  const preview: SlideChangeRow[] = []
  for (const r of value.preview) {
    const row = parseSlideRow(r)
    if (!row) return null
    preview.push(row)
  }
  const summary = parseSummary(value.summary)
  if (!summary) return null
  let deck: DeckChange | null = null
  if (value.deck !== undefined) {
    deck = parseDeckChange(value.deck)
    if (!deck) return null
  }
  return { kind: 'slides.edit', request, idem, slideRevs, preview, summary, ...(deck ? { deck } : {}) }
}

// ---------------------------------------------------------------------------------------------
// シート（TS-3）
// ---------------------------------------------------------------------------------------------

/** シートの書き込み（TS-3）。部屋への依頼の全部と、「どのセルが、何から何に」と行・列・シートの変化、結びつける番号。 */
export interface SheetEditChange {
  kind: 'sheet.edit'
  /** 部屋に送る依頼（sheet_edit は `{ base_version, ops }`、sheet_create の中身は `{ create: { sheets, timezone? } }`）。 */
  request:
    | { base_version: number; ops: Record<string, unknown>[] }
    | { create: { sheets: Record<string, unknown>[]; timezone?: string } }
  idem: IdemBinding | null
  /** 承認に結びつける番号（単位の名前 → 番号。部屋の下見の `sheet_revs`）。 */
  sheetRevs: Record<string, number>
  preview: SheetChangeRow[]
  summary: SheetSummary
}

export interface SheetEditView {
  kind: 'sheet.edit'
  create: boolean
  baseVersion: number | null
  changes: SheetChangeRow[]
  summary: SheetSummary
}

const SHEET_WHATS = new Set([
  'value',
  'format',
  'style',
  'column_width',
  'insert_rows',
  'delete_rows',
  'insert_columns',
  'delete_columns',
  'add_sheet',
  'rename_sheet',
  'delete_sheet',
  'clear_marks',
])

function parseSheetRow(r: unknown): SheetChangeRow | null {
  if (!isRecord(r) || typeof r.sheet !== 'string' || r.sheet.length > 100) return null
  if (typeof r.what !== 'string' || !SHEET_WHATS.has(r.what)) return null
  if (r.cell !== undefined && (typeof r.cell !== 'string' || !/^[A-Z0-9:]{1,24}$/.test(r.cell))) return null
  const text = (v: unknown) => v === undefined || v === null || typeof v === 'string'
  if (!text(r.before) || !text(r.after)) return null
  if (r.cells !== undefined && !isCount(r.cells)) return null
  return {
    sheet: r.sheet,
    what: r.what as SheetChangeRow['what'],
    ...(r.cell !== undefined ? { cell: r.cell as string } : {}),
    ...(r.before !== undefined ? { before: r.before as string | null } : {}),
    ...(r.after !== undefined ? { after: r.after as string | null } : {}),
    ...(r.cells !== undefined ? { cells: r.cells as number } : {}),
  }
}

function parseSheetSummary(v: unknown): SheetSummary | null {
  if (!isRecord(v)) return null
  // TS-5 で足した数（styles・column_widths）は、前に保存した承認には無い（無ければ 0）。
  const num = (k: string) => (v[k] === undefined && (k === 'styles' || k === 'column_widths') ? 0 : v[k])
  if (!SUMMARY_KEYS.every((k) => isCount(num(k)))) return null
  return Object.fromEntries(SUMMARY_KEYS.map((k) => [k, num(k) as number])) as unknown as SheetSummary
}

function parseSheetChange(value: Record<string, unknown>): SheetEditChange | null {
  const idem = parseIdem(value.idem)
  if (idem === undefined || !isRecord(value.request)) return null
  const req = value.request
  let request: SheetEditChange['request']
  if (req.create !== undefined) {
    if (!isRecord(req.create) || Object.keys(req).length !== 1) return null
    const { sheets, timezone } = req.create
    if (!Array.isArray(sheets) || sheets.length > 20 || !sheets.every(isRecord)) return null
    if (timezone !== undefined && typeof timezone !== 'string') return null
    if (Object.keys(req.create).some((k) => k !== 'sheets' && k !== 'timezone')) return null
    request = {
      create: {
        sheets: sheets as Record<string, unknown>[],
        ...(timezone !== undefined ? { timezone: timezone as string } : {}),
      },
    }
  } else {
    if (!isCount(req.base_version) || !Array.isArray(req.ops) || req.ops.length === 0 || req.ops.length > 100)
      return null
    if (!req.ops.every((op) => isRecord(op) && typeof op.op === 'string') || Object.keys(req).length !== 2) return null
    request = { base_version: req.base_version, ops: req.ops as Record<string, unknown>[] }
  }
  const sheetRevs = parseRevs(value.sheetRevs, 1000)
  if (!sheetRevs || !Object.keys(sheetRevs).every((u) => SHEET_UNIT_RE.test(u))) return null
  if (!Array.isArray(value.preview) || value.preview.length > 1000) return null
  const preview: SheetChangeRow[] = []
  for (const r of value.preview) {
    const row = parseSheetRow(r)
    if (!row) return null
    preview.push(row)
  }
  const summary = parseSheetSummary(value.summary)
  if (!summary) return null
  return { kind: 'sheet.edit', request, idem, sheetRevs, preview, summary }
}

// ---------------------------------------------------------------------------------------------
// ページ（TP-3。SPEC v07 3b 章の V7）
// ---------------------------------------------------------------------------------------------

export interface PageEditSummary {
  replaced: number
  rewritten: number
  format_set: number
}

/** ページの書き込みの下見: 形の前と後（変わるときだけ）と、ソースの「違う所だけ」（page/ops/diff.ts）。 */
export interface PageEditPreview {
  format: { before: PageFormat; after: PageFormat } | null
  hunks: PageHunk[]
}

/**
 * ページの書き込み（TP-3）。部屋への依頼の全部と、下見と、結びつける番号。
 * **結びつけ（V7）**: いつも `meta_rev`。rewrite・set_format（と作る）があるときは、ページの番号（`pageRev`。ソースか形が
 * 1字でも変われば進む）も。replace だけなら null（実行の時に、部屋が「前の文字列が今もちょうど1か所」を確かめる）。
 */
export interface PageEditChange {
  kind: 'page.edit'
  /** 部屋に送る依頼（page_edit は `{ base_version, ops }`、page_create の中身は `{ create: { format, source } }`）。 */
  request: { base_version: number; ops: Record<string, unknown>[] } | { create: { format: PageFormat; source: string } }
  idem: IdemBinding | null
  pageRev: number | null
  /**
   * replace ごとの、その1か所の前後の字（TP-3 のレビュー1往復めの必ず直す1）。実行の時、ちょうど1か所の前後がこれと同じで
   * なければ、部屋が書かない（承認した人が見た場所と違う所を書き換えない）。
   */
  anchors: PageAnchor[]
  preview: PageEditPreview
  summary: PageEditSummary
}

export interface PageEditView {
  kind: 'page.edit'
  create: boolean
  baseVersion: number | null
  /** 承認の後にページが変わったら実行しないか（rewrite・set_format）。false なら、replace の「ちょうど1か所」だけを見る。 */
  boundToVersion: boolean
  format: PageEditPreview['format']
  hunks: PageHunk[]
  summary: PageEditSummary
}

const HUNK_TEXT = ['context_before', 'removed', 'added', 'context_after'] as const

function parseHunk(r: unknown): PageHunk | null {
  if (!isRecord(r) || !(isCount(r.line) && r.line >= 1) || !(isCount(r.lineAfter) && r.lineAfter >= 1)) return null
  if (!HUNK_TEXT.every((k) => typeof r[k] === 'string')) return null
  if (r.clipped_before !== undefined && r.clipped_before !== true) return null
  if (r.clipped_after !== undefined && r.clipped_after !== true) return null
  if (r.coarse !== undefined && r.coarse !== true) return null
  return {
    line: r.line,
    lineAfter: r.lineAfter,
    context_before: r.context_before as string,
    removed: r.removed as string,
    added: r.added as string,
    context_after: r.context_after as string,
    ...(r.clipped_before === true ? { clipped_before: true as const } : {}),
    ...(r.clipped_after === true ? { clipped_after: true as const } : {}),
    ...(r.coarse === true ? { coarse: true as const } : {}),
  }
}

function parsePageChange(value: Record<string, unknown>): PageEditChange | null {
  const idem = parseIdem(value.idem)
  if (idem === undefined || !isRecord(value.request) || !isRecord(value.preview) || !isRecord(value.summary))
    return null
  const req = value.request
  let request: PageEditChange['request']
  if (req.create !== undefined) {
    if (!isRecord(req.create) || Object.keys(req).length !== 1) return null
    const c = req.create
    if (!isPageFormat(c.format) || typeof c.source !== 'string' || Object.keys(c).length !== 2) return null
    request = { create: { format: c.format, source: c.source } }
  } else {
    if (!isCount(req.base_version) || !Array.isArray(req.ops) || req.ops.length === 0 || req.ops.length > 100)
      return null
    if (!req.ops.every((op) => isRecord(op) && typeof op.op === 'string') || Object.keys(req).length !== 2) return null
    request = { base_version: req.base_version, ops: req.ops as Record<string, unknown>[] }
  }
  if (!(value.pageRev === null || isCount(value.pageRev))) return null
  const anchors = readPageAnchors(value.anchors)
  if (!anchors) return null
  // replace ごとに前後の字が1つずつあること（無い replace は、場所に結びつかないまま実行されてしまう）。
  if ('ops' in request) {
    const replaces = request.ops.flatMap((op, i) => (op.op === 'replace' ? [i] : []))
    if (replaces.length !== anchors.length || replaces.some((i, k) => anchors[k]?.op !== i)) return null
  } else if (anchors.length) return null
  // 作る・書き換え・形があるなら、番号に結びついていること（下見と実行の間に、ページが変わったら止める）。
  const needsRev = 'create' in request || request.ops.some((op) => op.op === 'rewrite' || op.op === 'set_format')
  if (needsRev && value.pageRev === null) return null
  const p = value.preview
  let format: PageEditPreview['format'] = null
  if (p.format !== null) {
    if (!isRecord(p.format) || !isPageFormat(p.format.before) || !isPageFormat(p.format.after)) return null
    format = { before: p.format.before, after: p.format.after }
  }
  if (!Array.isArray(p.hunks) || p.hunks.length > 500) return null
  const hunks: PageHunk[] = []
  for (const h of p.hunks) {
    const hunk = parseHunk(h)
    if (!hunk) return null
    hunks.push(hunk)
  }
  const sm = value.summary
  if (!isCount(sm.replaced) || !isCount(sm.rewritten) || !isCount(sm.format_set)) return null
  return {
    kind: 'page.edit',
    request,
    idem,
    pageRev: value.pageRev as number | null,
    anchors,
    preview: { format, hunks },
    summary: { replaced: sm.replaced, rewritten: sm.rewritten, format_set: sm.format_set },
  }
}

// ---------------------------------------------------------------------------------------------
// 表
// ---------------------------------------------------------------------------------------------

export type RoomEditChange = BoardEditChange | SlidesEditChange | SheetEditChange | PageEditChange
export type RoomEditView = BoardEditView | SlidesEditView | SheetEditView | PageEditView
export type RoomEditAction = RoomEditChange['kind']

export interface RoomEditDeps {
  editBoardRoom?: typeof editBoardRoom
  editSlidesRoom?: typeof editSlidesRoom
  editSheetRoom?: typeof editSheetRoom
  editPageRoom?: typeof editPageRoom
}

export interface RoomEditRun {
  env: Bindings
  artifactId: string
  requester: Person
  idem: IdemBinding
  baseMetaRev: number
  /** 書いている印（T3a-6）に出すエージェントの名前（approvals.ts の cursorNameOf。無ければ部屋が「Agent」）。 */
  agentName?: string | null
  deps: RoomEditDeps
}

interface KindSpec<C extends RoomEditChange> {
  parse(value: Record<string, unknown>): C | null
  view(change: C): RoomEditView
  bound(change: C): Record<string, number>
  run(change: C, o: RoomEditRun): Promise<RoomBoardEditAnswer>
  /** 実行した記録の操作の名前（`audit_log.action`）。 */
  audit: string
}

const isCreate = (r: object): boolean => 'create' in r

export const ROOM_EDIT_KINDS: { [K in RoomEditAction]: KindSpec<Extract<RoomEditChange, { kind: K }>> } = {
  'board.edit': {
    parse: parseBoardChange,
    view: (c) => ({
      kind: 'board.edit',
      create: isCreate(c.request),
      baseVersion: 'base_version' in c.request ? c.request.base_version : null,
      changes: c.preview,
      summary: c.summary,
    }),
    bound: (c) => c.elementRevs,
    run: (c, o) =>
      (o.deps.editBoardRoom ?? editBoardRoom)(o.env, o.artifactId, o.requester, {
        ...c.request,
        ...(o.agentName ? { agent: { name: o.agentName } } : {}),
        idem: o.idem,
        expect_meta_rev: o.baseMetaRev,
        expect_elements: c.elementRevs,
      }),
    audit: 'board.edit',
  },
  'slides.edit': {
    parse: parseSlidesChange,
    view: (c) => ({
      kind: 'slides.edit',
      create: isCreate(c.request),
      baseVersion: 'base_version' in c.request ? c.request.base_version : null,
      changes: c.preview,
      summary: c.summary,
      ...(c.deck ? { deck: c.deck } : {}),
    }),
    bound: (c) => c.slideRevs,
    run: async (c, o) => {
      // TJ-11（7.7）: 版 5（M4 の後）に、型と欄の形の操作が残った承認待ちは、部屋に頼まずに断る（何も書かない）。
      // 承認は使えなくなり（`approval_invalid`、cause `layout_removed`）、人には AI にもう一度頼むよう出る。
      const gone = layoutRemovedProblems('create' in c.request ? c.request.create : c.request, workerHtmlOnly())
      if (gone.length) {
        // 人に出る文は、承認の経路（approvals.ts）が一般の approval_invalid の文に替える。画面の出し分けは cause で（TJ-12）。
        const no = layoutRemoved(gone)
        return {
          status: no.status,
          body: { ok: false, error: no.error, message: no.message, fix: no.fix, problems: no.problems },
        }
      }
      return (o.deps.editSlidesRoom ?? editSlidesRoom)(o.env, o.artifactId, o.requester, {
        ...c.request,
        idem: o.idem,
        expect_meta_rev: o.baseMetaRev,
        expect_slides: c.slideRevs,
      })
    },
    audit: 'slides.edit',
  },
  'sheet.edit': {
    parse: parseSheetChange,
    view: (c) => ({
      kind: 'sheet.edit',
      create: isCreate(c.request),
      baseVersion: 'base_version' in c.request ? c.request.base_version : null,
      changes: c.preview,
      summary: c.summary,
    }),
    bound: (c) => c.sheetRevs,
    run: (c, o) =>
      (o.deps.editSheetRoom ?? editSheetRoom)(o.env, o.artifactId, o.requester, {
        ...c.request,
        idem: o.idem,
        expect_meta_rev: o.baseMetaRev,
        expect_sheet: c.sheetRevs,
      }),
    audit: 'sheet.edit',
  },
  'page.edit': {
    parse: parsePageChange,
    view: (c) => ({
      kind: 'page.edit',
      create: isCreate(c.request),
      baseVersion: 'base_version' in c.request ? c.request.base_version : null,
      boundToVersion: c.pageRev !== null,
      format: c.preview.format,
      hunks: c.preview.hunks,
      summary: c.summary,
    }),
    // 記録（`approvals.base_block_revs`）には、ページの番号を「page」の名前で入れる。replace だけなら空。
    bound: (c): Record<string, number> => (c.pageRev === null ? {} : { page: c.pageRev }),
    run: (c, o) =>
      (o.deps.editPageRoom ?? editPageRoom)(o.env, o.artifactId, o.requester, {
        ...c.request,
        idem: o.idem,
        expect_meta_rev: o.baseMetaRev,
        ...(c.pageRev === null ? {} : { expect_page_rev: c.pageRev }),
        expect_anchors: c.anchors,
      }),
    audit: 'page.edit',
  },
}

export const isRoomEditAction = (action: unknown): action is RoomEditAction =>
  typeof action === 'string' && Object.hasOwn(ROOM_EDIT_KINDS, action)

/** 保存した中身を、その種類の決まりで読む。 */
export function parseRoomEditChange(action: RoomEditAction, value: Record<string, unknown>): RoomEditChange | null {
  if (value.kind !== action) return null
  return (ROOM_EDIT_KINDS[action] as KindSpec<RoomEditChange>).parse(value)
}

export const roomEditSpec = (change: RoomEditChange): KindSpec<RoomEditChange> =>
  ROOM_EDIT_KINDS[change.kind] as KindSpec<RoomEditChange>
