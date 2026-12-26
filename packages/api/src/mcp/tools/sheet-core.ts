// シートを読む・直す・作る中身（TS-3。SPEC v07 6.3、6.8 の TS-3、S6〜S9・S16・S18・S20・S22〜S24）。MCP の道具（sheet-read.ts、
// sheet-edit.ts、sheet-create.ts）と、同じことをする HTTP の経路（routes/sheets.ts）が、両方ともここを呼ぶ（スライドの
// slides-core.ts と同じ形）。
//
// 読む（sheet_read）:
//   1. 権限（`artifacts:read`、役割）と種類。
//   2. 部屋の読む口（今の値だけの写し・番号・印）。**人が画面を開いていなくても読める**（部屋が文書を持つ）。
//   3. 計算の Worker（TS-2b）で、ブック全体を計算して、範囲の値を読む。止まる式は、部屋の印を先に外し、無ければ限られた回数
//      だけ探す（S24。calc.ts の `evaluateSheet`）。見つけて確かめた式には、部屋にサーバーの印を書く（S22）。
//      **印を書くのは、編集の役割（と書ける鍵）が MCP の sheet_read で読んだときだけ**（TS-8。SPEC v07 4.9 の P10）。HTTP の
//      GET、閲覧・コメントの役割、読むだけの鍵は書かず、この答えの中だけで外す（`SheetReadMarks`）。
//      **計算できないとき（置いていない・大きすぎる・あきらめた）も失敗にしない**: 式と入力された値だけを返し、そう書く。
//   4. 答え（データの枠に入る。tool.ts）: セルごとの値・式・形・番号、時刻の関数の印と `evaluated_at`、計算できない式の印、
//      リンクは http・https だけ。大きい範囲は上限で切り、続きの範囲を返す。
//
// 直す・作る（sheet_edit・sheet_create）:
//   1. 権限・公開共有中（承認）・種類（スライドと同じ）。
//   2. **式の検査の2つめと3つめ**（S9。IronCalc の読み取りと、入れて戻した式との比べ）を、計算の Worker で、部屋に頼む前に掛ける。
//      だめなら書く前に断って、どの操作のどのセルかと理由を返す。計算の Worker が無いときは、1つめ（部屋の計画が掛ける）だけで
//      書き、答えにそう書く（TS-2b の申し送り (a)。仮の決め）。
//   3. 部屋の書く口（`#editSheet`。照らす・当てる・1つの更新）。

import {
  type A1Sheet,
  checkFormula,
  DEFAULT_SHEET_COLS,
  DEFAULT_SHEET_ROWS,
  isValidTimezone,
  MAX_COLS,
  MAX_ROWS,
  numberToCol,
  parseStyleCode,
} from '@app/sheet'
import { API_STATUS, type ApiErrorBody, apiError } from '@app/shared'
import { CALC_MAX_RANGES, CALC_WIRE_VERSION, type CheckFormula, type WireBook, type WireCell } from '@app/calc/wire'
import { eq } from 'drizzle-orm'
import { type AccessDecision, authorizeWith, collectFacts, decideArtifact, decideOrg } from '../../authz'
import { actorOf } from '../../db/actor'
import { sha256Hex } from '../../db/hash'
import { artifacts, folders } from '../../db/schema'
import { readRoom } from '../../doc/read/room'
import { InputError, parseTitle } from '../../lib/artifact-input'
import { artifactUrl } from '../../lib/artifact-list'
import { auditWhenStatement } from '../../lib/audit'
import { batchAll } from '../../lib/d1'
import {
  IDEMPOTENCY_REPLAY_HEADER,
  canonicalJson,
  idempotentCore,
  isIdempotencyKey,
  requestHashOf,
  requestMarkOf,
} from '../../lib/idempotency'
import { APPROVAL_PREVIEW_MAX_CHARS, type IdemBinding, requestContentApproval } from '../../routes/approvals'
import { defaultOrgIdIn, entryRecheck, insertArtifactStatement } from '../../routes/artifacts'
import { entryDecision } from '../../lib/projects'
import { checkLimits, limitProblem } from '../../lib/limits'
import { CALC_CALL_TIMEOUT_MS, callCalc, checkFormulas, evaluateSheet, type SheetEvaluation } from '../../sheet/calc'
import type { SheetState } from '../../sheet/content'
import { formulaProblems, type SheetChangeRow, type SheetSummary } from '../../sheet/ops/plan'
import {
  type CellInput,
  cellName,
  parseRange,
  type RangeAddr,
  rangeName,
  readCreateSheets,
  readSheetOps,
  SHEET_EDIT_MAX_OPS,
  type SheetOp,
  type SheetProblem,
} from '../../sheet/ops/request'
import { editSheetRoom, writeSheetMarksRoom, writeSheetReadHintsRoom } from '../../sheet/ops/room-edit'
import type { Bindings, Person } from '../../types'
import { MAINTENANCE, type ToolOutcome, denied, fail, isWriteFrozen, notFound, ok, deniedEntry } from '../tool'
import { type DocContext, JUDGE_ATTEMPTS, SHARING_CHANGING, needsContentApproval } from './doc-core'

export type SheetContext = Omit<DocContext, 'env'> & { env: DocContext['env'] & Pick<Bindings, 'CALC'> }

/** sheet_read で1回に返すセルの数（範囲のマス）の上限。越えたら行の切れ目で切り、続きの範囲を返す。 */
export const SHEET_READ_MAX_CELLS = 10_000
/** 承認に結びつける単位の数の上限（部屋の `expect_sheet` も 1,000 まで）。 */
export const SHEET_APPROVAL_MAX_BOUND = 1000
/** 承認の画面に並べる行の上限。 */
export const SHEET_APPROVAL_MAX_ROWS = 1000

const refuse = (status: number, body: ApiErrorBody | (ApiErrorBody & Record<string, unknown>)): ToolOutcome =>
  fail(status, body as ApiErrorBody)

export const NOT_SHEET = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'not_a_sheet',
      'This item is not a sheet.',
      'Use doc_read for documents, board_read for boards and slides_read for slide decks.',
    ),
  )

const ROOM_UNAVAILABLE = (): ToolOutcome =>
  refuse(
    API_STATUS.unavailable,
    apiError('room_unavailable', 'The sheet could not be opened right now.', 'Try again in a moment.'),
  )

const BAD_KEY = (): ToolOutcome =>
  refuse(
    API_STATUS.unprocessable,
    apiError(
      'invalid_idempotency_key',
      'The idempotency key is not valid.',
      'Use 1 to 255 printable ASCII characters, for example a UUID.',
    ),
  )

const PREVIEW_TOO_LARGE = (what: string): ToolOutcome =>
  refuse(
    API_STATUS.tooLarge,
    apiError(
      'approval_too_large',
      `This change is too large for the owner to check on the approval screen (${what}). Nothing was written and no approval was asked for.`,
      'Split the change into smaller requests, or ask the owner to stop the public link first.',
    ),
  )

export const SHEET_APPROVAL_REQUIRED_MESSAGE =
  'This sheet is shared through a public link, so the owner has to approve this change first. Nothing was written ' +
  'yet. Give "approvalUrl" to the person and ask them to open it and decide. The owner sees which cells change and ' +
  'from what to what, and the rows, columns and sheets that are added or removed. After they approve, the change is ' +
  'made unless a cell you write, the rows or columns of a sheet you use, or the sharing changed in between (then ' +
  'read the sheet again and send a new change). Check the result with sheet_read.'

export const SHEET_WRITTEN_NOTE =
  'Written. A person editing the same cells at the same moment can still change them: check with sheet_read.'

const BASIC_CHECK_NOTE =
  'The calculation service is not available here, so formulas were only checked for syntax, refused functions and ' +
  'references; read the sheet with sheet_read to see the results (an error value such as #ERROR! means the formula ' +
  'needs fixing).'

/** 部屋の書く口の答えを、道具の答えに直す。 */
function fromRoom(answer: { status: number; body: Record<string, unknown> | null }): ToolOutcome {
  const { status, body } = answer
  if (status === 200 && body?.ok === true) {
    const { ok: _ok, ...rest } = body
    return ok(rest)
  }
  if (status === 404 && (!body || !Array.isArray(body.problems))) return notFound()
  if (!body || typeof body.error !== 'string' || typeof body.message !== 'string') return ROOM_UNAVAILABLE()
  const { ok: _ok, ...rest } = body
  return refuse(status, rest as ApiErrorBody & Record<string, unknown>)
}

type FormulaCheckLevel = 'full' | 'basic'

function written(outcome: ToolOutcome, level: FormulaCheckLevel | null): ToolOutcome {
  if (!outcome.ok) return outcome
  const data = outcome.data as Record<string, unknown>
  if (data.status === 'approval_required') return outcome
  return ok({
    ...data,
    ...(level ? { formula_check: level } : {}),
    note: [SHEET_WRITTEN_NOTE, ...(level === 'basic' ? [BASIC_CHECK_NOTE] : [])].join(' '),
  })
}

// ---------------------------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------------------------

export type SheetReadMode = 'values' | 'formulas' | 'both'

export interface SheetReadInput {
  id: string
  /** シートの名前か ID（無ければ最初のシート）。 */
  sheet?: string | undefined
  /** A1 の範囲（無ければ、中身のある範囲）。 */
  range?: string | undefined
  /** 返す形（既定 both）。 */
  values?: SheetReadMode | undefined
  /** `markdown` なら、範囲を Markdown の表でも返す。 */
  as?: 'json' | 'markdown' | undefined
}

interface SheetRoomRead extends SheetState {
  ok: true
  rev: number
  frozen: boolean
  capacity: { structs: number; limit: number; level: 'ok' | 'near' | 'full' }
  /** 読むだけの読み取りの控え（TS-8。部屋が今の改訂番号のものだけ返す）。 */
  readHints?: { cell: string; mark: string }[]
}

/**
 * 計算の前に外す式（セルの ID → 指紋）。部屋の印（効いているもの）と、印を書かない読み取りでは控え（TS-8）も。
 * 指紋が今の式と違うものは、計算の側（`evaluateSheet`）が使わない。
 */
export function marksForRead(
  st: Pick<SheetState, 'marks'> & { readHints?: unknown },
  withHints: boolean,
): Map<string, string> {
  const marks = new Map(st.marks.filter((m) => m.current).map((m) => [m.cell, m.mark]))
  if (withHints && Array.isArray(st.readHints))
    for (const h of st.readHints as { cell?: unknown; mark?: unknown }[])
      if (typeof h?.cell === 'string' && typeof h.mark === 'string' && !marks.has(h.cell)) marks.set(h.cell, h.mark)
  return marks
}

const CAPACITY_NOTES = {
  near: 'The sheet is nearly full (80% of the history one sheet can hold). Writes still work.',
  full: 'Writes to this sheet are refused now. Ask a person to duplicate the sheet and continue on the copy.',
} as const

/** IronCalc の種類の番号 → 答えの言葉。 */
const KIND_NAMES: Record<number, string> = { 1: 'number', 2: 'text', 4: 'boolean', 16: 'error', 64: 'array' }

const HYPERLINK = /HYPERLINK\s*\(\s*"((?:[^"]|"")*)"/iu

/**
 * リンク（`HYPERLINK`）の行き先（S8）: 最初の引数が文字の定数で、http・https の URL のときだけ返す。ほか（`javascript:`、
 * `mailto:`、参照や計算で作る行き先）はリンクにしない（文字のまま）。
 */
export function safeLink(formula: string): string | null {
  const m = HYPERLINK.exec(formula)
  if (!m) return null
  const raw = m[1].replaceAll('""', '"').trim()
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/** シートの中身のある範囲（無ければ A1 だけ）。 */
function usedRange(s: A1Sheet): RangeAddr {
  let bottom = 0
  let right = 0
  for (const c of s.cells) {
    if (c.row > bottom) bottom = c.row
    if (c.col > right) right = c.col
  }
  return { top: 0, left: 0, bottom, right }
}

const mdCell = (s: string) =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r\n|\r|\n/g, ' ')

/** 書式を道具の答えの形にする（TS-5。無ければ undefined）。 */
function styleOut(code: string | undefined): Record<string, unknown> | undefined {
  const st = code ? parseStyleCode(code) : null
  if (!st) return undefined
  return {
    ...(st.bold ? { bold: true } : {}),
    ...(st.italic ? { italic: true } : {}),
    ...(st.color ? { text_color: st.color } : {}),
    ...(st.fill ? { fill_color: st.fill } : {}),
    ...(st.align ? { align: st.align } : {}),
  }
}

/**
 * 読む道が、計算で見つけた止まる式の印を部屋に書くか（TS-8。SPEC v07 4.9 の P10）。
 * - `'never'`: 書かない。HTTP の GET（`GET /api/sheets/:id`）。答えの中だけで外す。
 * - `'if_editor'`: 編集の役割の人（か、その人の鍵・許可で、範囲に書く権限があるもの）のときだけ書く。MCP の `sheet_read`。
 *   閲覧・コメントの役割と、読むだけの鍵は書かない。
 */
export type SheetReadMarks = 'never' | 'if_editor'

/**
 * `content.edit` の判定から「印を書いてよいか」。役割と範囲が足りていればよい（公開共有中の承認待ち `needs_approval` も、
 * 役割と範囲は足りている。印は中身ではないので、承認を待たない。TS-8 以前の編集の人の読み取りと同じ）。
 */
export function canWriteSheetMarks(decision: AccessDecision): boolean {
  return decision.ok || decision.outcome === 'needs_approval'
}

export async function readSheetContent(
  ctx: SheetContext,
  person: Person,
  input: SheetReadInput,
  opts: { marks: SheetReadMarks },
): Promise<ToolOutcome> {
  const now = ctx.now()
  const { facts, extras } = await collectFacts(
    ctx.db,
    { principals: [person], artifactIds: [input.id] },
    ctx.db
      .select({ kind: artifacts.kind, title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  const decision = decideArtifact(facts, person, input.id, 'artifact.read', now)
  if (!decision.ok) return denied(decision)
  // 印を書いてよいか（同じ問い合わせの中身で、編集の判定をもう1回。TS-8）。
  const mayMark =
    opts.marks === 'if_editor' && canWriteSheetMarks(decideArtifact(facts, person, input.id, 'content.edit', now))
  const row = extras[0][0]
  if (!row || decision.role === null) return notFound()
  if (row.kind !== 'sheet') return NOT_SHEET()
  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'sheet' })
  if (!read.ok) return read.status === 404 ? notFound() : ROOM_UNAVAILABLE()
  const st = read as unknown as SheetRoomRead
  const sheets = Array.isArray(st.sheets) ? st.sheets : []
  const base = {
    id: input.id,
    title: row.title,
    role: decision.role,
    version: st.rev,
    timezone: st.timezone,
    sheets: sheets.map((s) => ({ id: s.id, name: s.name, number: s.number, rows: s.rows, cols: s.cols })),
  }
  const capacity = {
    capacity: {
      level: st.capacity?.level ?? 'ok',
      structs: st.capacity?.structs ?? 0,
      limit: st.capacity?.limit ?? 0,
    },
    ...(st.capacity?.level === 'near' || st.capacity?.level === 'full'
      ? { capacity_note: CAPACITY_NOTES[st.capacity.level] }
      : {}),
    ...(st.frozen ? { editing_paused: true } : {}),
  }
  if (sheets.length === 0) {
    return ok({
      ...base,
      cells: [],
      note: 'The sheet has no sheets yet. Add one with sheet_edit (add_sheet).',
      ...capacity,
    })
  }
  // シートを選ぶ（ID、名前、大文字小文字を見ない名前）。
  const name = input.sheet
  const index =
    name === undefined
      ? 0
      : (() => {
          const i = sheets.findIndex((s) => s.id === name || s.name === name || s.storedName === name)
          return i >= 0 ? i : sheets.findIndex((s) => s.name.toUpperCase() === name.toUpperCase())
        })()
  if (index < 0) {
    return refuse(API_STATUS.notFound, {
      ...apiError(
        'sheet_not_found',
        `No live sheet is named "${name}".`,
        'Use a name or id from "sheets", or leave "sheet" out to read the first sheet.',
      ),
      sheets: base.sheets,
    })
  }
  const info = sheets[index]
  const a1 = st.book.sheets[index]
  const look = Array.isArray(st.looks) ? st.looks[index] : undefined
  const columnWidths: Record<string, number> = {}
  for (const [col, w] of Object.entries(look?.widths ?? {})) columnWidths[numberToCol(Number(col) + 1)] = w
  // 範囲（シートの大きさで切る）。
  let range: RangeAddr
  if (input.range !== undefined) {
    const r = parseRange(input.range)
    if (!r)
      return refuse(
        API_STATUS.unprocessable,
        apiError('invalid', '"range" is not an A1 cell or range.', 'Write it like "B2" or "A1:D20".'),
      )
    range = r
  } else range = usedRange(a1)
  range = {
    top: range.top,
    left: range.left,
    bottom: Math.min(range.bottom, info.rows - 1),
    right: Math.min(range.right, info.cols - 1),
  }
  const empty = range.top > range.bottom || range.left > range.right
  const width = empty ? 0 : range.right - range.left + 1
  let truncated: RangeAddr | null = null
  if (!empty) {
    const maxRows = Math.max(1, Math.floor(SHEET_READ_MAX_CELLS / width))
    if (range.bottom - range.top + 1 > maxRows) {
      truncated = { ...range, top: range.top + maxRows }
      range = { ...range, bottom: range.top + maxRows - 1 }
    }
  }
  const mode: SheetReadMode = input.values ?? 'both'
  // 計算（値を返すときだけ）。
  let evaluation: SheetEvaluation | null = null
  let marksWritten = 0
  if (mode !== 'formulas' && !empty) {
    // 印を書く読み取りは控えを使わない（自分で探して印を書く。TS-8 の前と同じ）。書かない読み取りは控えで先に外す。
    evaluation = await evaluateSheet(ctx.env, st.book, {
      marks: marksForRead(st, !mayMark),
      ranges: [{ sheet: index, row: range.top, col: range.left, rows: range.bottom - range.top + 1, cols: width }],
      nowMs: ctx.now(),
    })
    // 書かないときも、見つけた式は `excluded` に入っていて、この答えの中では「計算できない式」と出る。
    if (evaluation.status === 'ok' && evaluation.newMarks.length) {
      if (mayMark) marksWritten = await writeSheetMarksRoom(ctx.env, input.id, evaluation.newMarks)
      // 書けない読み取りは、部屋の文書の外の控えにだけ置く（同じ改訂番号の次の読み取りが、探し直さない。TS-8）。
      else await writeSheetReadHintsRoom(ctx.env, input.id, st.rev, evaluation.newMarks)
    }
  }
  const values = evaluation?.status === 'ok' ? evaluation.ranges[0] : null
  const excluded = new Set(evaluation?.status === 'ok' ? evaluation.excluded : [])
  const marked = new Set(st.marks.filter((m) => m.current).map((m) => m.cell))
  const byPos = new Map(a1.cells.map((c) => [`${c.row}:${c.col}`, c]))
  const out: Record<string, unknown>[] = []
  const grid: string[][] = []
  let usesTime = false
  let notCalculated = 0
  if (!empty) {
    for (let row = range.top; row <= range.bottom; row++) {
      const line: string[] = []
      for (let col = range.left; col <= range.right; col++) {
        const c = byPos.get(`${row}:${col}`)
        const i = (row - range.top) * width + (col - range.left)
        const value = values ? values.values[i] : undefined
        const kind = values ? values.kinds[i] : undefined
        const style = styleOut(look?.styles[`${row}:${col}`])
        if (!c && (value === undefined || value === '') && !style) {
          line.push('')
          continue
        }
        const entry: Record<string, unknown> = { cell: cellName(row, col) }
        let formula: string | null = null
        if (c) {
          const isFormula = c.input.startsWith('=') || (c.blocked !== undefined && c.input.startsWith("'="))
          if (isFormula) {
            formula = (c.id && st.shownFormulas?.[c.id]) || (c.input.startsWith("'") ? c.input.slice(1) : c.input)
          }
          if (mode !== 'values' || !values) {
            if (formula !== null) entry.formula = formula
            else entry.input = c.input.startsWith("'") ? c.input.slice(1) : c.input
          } else if (formula !== null) entry.formula = formula
          if (c.numFmt) entry.format = c.numFmt.kind === 'general' ? undefined : c.numFmt
          if (c.id) entry.version = st.cellRevs[c.id]?.value ?? 0
          if (c.usesTime) {
            entry.uses_time = true
            usesTime = true
          }
          const off = (c.id && (excluded.has(c.id) || marked.has(c.id))) || c.blocked !== undefined
          if (formula !== null && off) {
            entry.not_calculated = true
            notCalculated++
          }
          if (formula !== null) {
            const link = safeLink(formula)
            if (link) entry.link = link
          }
        }
        if (mode !== 'formulas' && values && !(entry.not_calculated === true)) {
          entry.value = value
          if (kind !== undefined && KIND_NAMES[kind]) entry.type = KIND_NAMES[kind]
        }
        if (entry.format === undefined) delete entry.format
        if (style) entry.style = style
        out.push(entry)
        line.push(
          mode === 'formulas'
            ? ((entry.formula ?? entry.input ?? '') as string)
            : ((entry.value ?? entry.formula ?? entry.input ?? '') as string),
        )
      }
      grid.push(line)
    }
  }
  const calculation = calculationOf(evaluation, mode, usesTime, notCalculated, marksWritten)
  let markdown: string | undefined
  if (input.as === 'markdown' && !empty) {
    const head = ['', ...Array.from({ length: width }, (_, k) => numberToCol(range.left + k + 1))]
    markdown = [
      `| ${head.join(' | ')} |`,
      `|${head.map(() => '---').join('|')}|`,
      ...grid.map((l, k) => `| ${[String(range.top + k + 1), ...l.map(mdCell)].join(' | ')} |`),
    ].join('\n')
  }
  return ok({
    ...base,
    sheet: {
      id: info.id,
      name: info.name,
      ...(Object.keys(columnWidths).length ? { column_widths: columnWidths } : {}),
    },
    range: empty ? null : rangeName(range),
    cells: out,
    ...(markdown !== undefined ? { markdown } : {}),
    ...(truncated
      ? {
          truncated: true,
          next_range: rangeName(truncated),
          truncated_note: `The range has more than ${SHEET_READ_MAX_CELLS} cells, so "cells" stops early. Read the rest with "range": "${rangeName(truncated)}".`,
        }
      : {}),
    calculation,
    ...capacity,
  })
}

function calculationOf(
  e: SheetEvaluation | null,
  mode: SheetReadMode,
  usesTime: boolean,
  notCalculated: number,
  marksWritten: number,
): Record<string, unknown> {
  if (mode === 'formulas') return { status: 'not_asked' }
  if (e === null) return { status: 'ok' }
  if (e.status === 'unavailable') {
    return {
      status: 'unavailable',
      reason: e.reason,
      note:
        e.reason === 'not_configured'
          ? 'The calculation service is not set up here, so only the typed values and formulas are returned (no results).'
          : 'The sheet could not be calculated right now, so only the typed values and formulas are returned (no results).',
    }
  }
  if (e.status === 'gave_up') {
    return {
      status: 'gave_up',
      gaveUp: true,
      note:
        'Some formula stops the calculator and could not be found in time, so only the typed values and formulas are ' +
        'returned (no results). Formulas that multiply very large ranges with each other are a common cause.',
    }
  }
  return {
    status: 'ok',
    evaluated_at: new Date(e.evaluatedAt).toISOString(),
    ...(usesTime
      ? {
          uses_time: true,
          time_note:
            'Some formulas use NOW or TODAY: they were calculated at "evaluated_at" (the minute; NOW shows 30 seconds past it).',
        }
      : {}),
    ...(notCalculated
      ? {
          not_calculated: notCalculated,
          not_calculated_note:
            'Cells with "not_calculated" hold a formula that cannot be calculated (it stops the calculator or is not ' +
            'allowed); their formula is returned without a value. Fix or clear the formula; "clear_marks" in sheet_edit ' +
            'lets the server try it again.',
        }
      : {}),
    ...(marksWritten ? { marked: marksWritten } : {}),
  }
}

// ---------------------------------------------------------------------------------------------
// 式の検査の2つめと3つめ（計算の Worker。S9）
// ---------------------------------------------------------------------------------------------

interface CheckTarget {
  op: number
  sheet: string
  cell: string
  formula: CheckFormula
}

/** 依頼に入っている式と、それを置くシート（今のシートの並びに、依頼の中の足す・名前・消すを当てた並び）と位置。 */
function formulasOf(
  ops: readonly SheetOp[],
  current: readonly { id: string; name: string; storedName?: string }[],
): { sheets: { name: string; rows: number; cols: number }[]; targets: CheckTarget[] } {
  const live = current.map((s) => ({ id: s.id, name: s.name, stored: s.storedName ?? s.name }))
  const names: { name: string; rows: number; cols: number }[] = []
  const indexOf = new Map<string, number>()
  const nameIndex = (n: string): number => {
    let i = indexOf.get(n.toUpperCase())
    if (i === undefined) {
      i = names.length
      names.push({ name: n, rows: MAX_ROWS, cols: MAX_COLS })
      indexOf.set(n.toUpperCase(), i)
    }
    return i
  }
  for (const s of live) nameIndex(s.name)
  const resolve = (sheet: string | undefined): string | null => {
    if (sheet === undefined) return live[0]?.name ?? null
    const s = live.find((x) => x.id === sheet || x.name === sheet || x.stored === sheet)
    return s?.name ?? live.find((x) => x.name.toUpperCase() === sheet.toUpperCase())?.name ?? null
  }
  const targets: CheckTarget[] = []
  ops.forEach((op, at) => {
    if (op.op === 'add_sheet') {
      live.push({ id: '', name: op.name, stored: op.name })
      nameIndex(op.name)
      return
    }
    if (op.op === 'rename_sheet') {
      const n = resolve(op.sheet)
      const s = live.find((x) => x.name === n)
      if (s) {
        s.name = op.name
        s.stored = op.name
        nameIndex(op.name)
      }
      return
    }
    if (op.op !== 'set_cells') return
    const sheetName = resolve(op.sheet)
    if (sheetName === null) return
    const si = nameIndex(sheetName)
    for (const [r, row] of op.values.entries()) {
      for (const [c, x] of row.entries()) {
        if (typeof x !== 'string' || !x.startsWith('=') || x.length < 2) continue
        // 1つめで断られる式は、部屋が理由をつけて断る（ここでは送らない）。
        if (!checkFormula(x).ok) continue
        targets.push({
          op: at,
          sheet: sheetName,
          cell: cellName(op.at.row + r, op.at.col + c),
          formula: { sheet: si, row: op.at.row + r, col: op.at.col + c, input: x },
        })
      }
    }
  })
  return { sheets: names, targets }
}

/** シートの名前の引用符（`'Data'!`）を外した形（引用符の中の `''` は `'` に戻す）。 */
const unquoteSheets = (f: string) =>
  f.replace(/'((?:[^']|'')+)'!/g, (_, name: string) => `${name.replaceAll("''", "'")}!`)

/** 2つの式が、シートの名前の引用符の有る無しだけで違うか（大文字と小文字も見ない。関数名・参照は IronCalc が大文字にする）。 */
export function sameButQuotes(a: string, b: string): boolean {
  return upperOutsideStrings(unquoteSheets(a)) === upperOutsideStrings(unquoteSheets(b))
}

/** 文字列（`"…"`）の外だけを大文字にする（文字列の中の大文字・小文字の違いは、違いとして残す。レビュー 1往復めの軽4）。 */
const upperOutsideStrings = (f: string) =>
  f
    .split('"')
    .map((part, i) => (i % 2 === 0 ? part.toUpperCase() : part))
    .join('"')

/**
 * 式の検査の2つめと3つめ。だめな式があれば断りの答え、無ければ null と、掛けた深さ（`full`・計算の Worker が使えなければ
 * `basic`）。式が無ければ深さは null。
 */
async function checkWithCalc(
  ctx: SheetContext,
  ops: readonly SheetOp[],
  current: readonly { id: string; name: string; storedName?: string }[],
): Promise<{ refusal: ToolOutcome | null; level: FormulaCheckLevel | null }> {
  const { sheets, targets } = formulasOf(ops, current)
  if (targets.length === 0) return { refusal: null, level: null }
  const problems: SheetProblem[] = []
  for (let i = 0; i < targets.length; i += 1000) {
    const chunk = targets.slice(i, i + 1000)
    const answer = await checkFormulas(
      ctx.env,
      sheets,
      chunk.map((t) => t.formula),
    )
    if (answer.status === 'unavailable') return { refusal: null, level: 'basic' }
    answer.results.forEach((r, k) => {
      if (r.ok) return
      const t = chunk[k]
      // IronCalc は、要らない引用符（`'Data'!B4` → `Data!B4`）を外して読む。意味は同じなので、それだけの違いは通す。
      if (
        r.problems.every(
          (p) => p.code === 'changed' && p.detail !== undefined && sameButQuotes(p.detail, t.formula.input),
        )
      )
        return
      problems.push({
        op: t.op,
        sheet: t.sheet,
        cell: t.cell,
        reason: 'formula_invalid',
        problems: formulaProblems(
          r.problems.map((p) => ({
            code: p.code as never,
            ...(p.at !== undefined ? { at: p.at } : {}),
            ...(p.detail !== undefined ? { detail: `read as ${p.detail}` } : {}),
          })),
        ),
      })
    })
  }
  // 4つめ（TS-2b の申し送り (c)。仮の決め）: 依頼の式だけを置いた空のブックで計算し、式そのものが `#ERROR!`（種類 16。IronCalc が
  // 式を読めなかった印。`=1+`・`=A1:`・`=IF(1,2,3,4)`・`=SUM(1;2)`）になる式を断る。ほかのエラー（#DIV/0!・#REF!・#NAME? など）
  // は、ふつうの結果として通す。計算できなければ（止まった・大きすぎる）、この確かめは飛ばす（断らない）。
  if (problems.length === 0) problems.push(...(await notCompleteFormulas(ctx, sheets, targets)))
  if (problems.length === 0) return { refusal: null, level: 'full' }
  return {
    refusal: refuse(API_STATUS.unprocessable, {
      ...apiError(
        'invalid',
        'Some formulas are not valid. Nothing was written.',
        'Fix the formulas named in "problems" and send the request again.',
      ),
      problems: problems.slice(0, 50),
    }),
    level: 'full',
  }
}

/** 式だけを置いた空のブックで計算して、`#ERROR!` になる式（1回の呼び出しは、範囲 32・10万マスまで）。 */
async function notCompleteFormulas(
  ctx: SheetContext,
  sheets: readonly { name: string }[],
  targets: readonly CheckTarget[],
): Promise<SheetProblem[]> {
  const size = sheets.map(() => ({ rows: DEFAULT_SHEET_ROWS, cols: DEFAULT_SHEET_COLS }))
  const cells = sheets.map(() => [] as WireCell[])
  const seen = new Set<string>()
  const placed: CheckTarget[] = []
  for (const t of targets) {
    const { sheet, row, col, input } = t.formula
    const key = `${sheet}:${row}:${col}`
    if (seen.has(key)) continue
    seen.add(key)
    size[sheet].rows = Math.min(MAX_ROWS, Math.max(size[sheet].rows, row + 1))
    size[sheet].cols = Math.min(MAX_COLS, Math.max(size[sheet].cols, col + 1))
    cells[sheet].push([row, col, input])
    placed.push(t)
  }
  const book: WireBook = {
    timezone: 'UTC',
    sheets: sheets.map((s, i) => ({ name: s.name, rows: size[i].rows, cols: size[i].cols, cells: cells[i] })),
  }
  // 1つのセルを1つの範囲で読む（32 個ずつ）。
  const out: SheetProblem[] = []
  for (let i = 0; i < placed.length; i += CALC_MAX_RANGES) {
    const chunk = placed.slice(i, i + CALC_MAX_RANGES)
    const r = await callCalc(
      ctx.env,
      'evaluate',
      {
        v: CALC_WIRE_VERSION,
        book,
        nowMs: ctx.now(),
        ranges: chunk.map((t) => ({
          sheet: t.formula.sheet,
          row: t.formula.row,
          col: t.formula.col,
          rows: 1,
          cols: 1,
        })),
      },
      CALC_CALL_TIMEOUT_MS,
    )
    if (!r.ok) return out
    const ranges = r.value.ranges as { values?: unknown[]; kinds?: unknown[] }[] | undefined
    if (!Array.isArray(ranges) || ranges.length !== chunk.length) return out
    chunk.forEach((t, k) => {
      if (ranges[k]?.kinds?.[0] === 16 && ranges[k]?.values?.[0] === '#ERROR!')
        out.push({
          op: t.op,
          sheet: t.sheet,
          cell: t.cell,
          reason: 'formula_incomplete',
          problems: formulaProblems([{ code: 'gives_error' as never }]),
        })
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 直す
// ---------------------------------------------------------------------------------------------

export interface SheetEditInput {
  id: string
  base_version: number
  ops: Record<string, unknown>[]
  idempotency_key?: string | undefined
}

async function roomMark(person: Person, operation: string, key: string, payload: unknown): Promise<IdemBinding> {
  const mark = await requestMarkOf(person.userId, await requestHashOf(person, operation, null), key)
  const hash = await sha256Hex(canonicalJson(payload))
  return { mark, hash }
}

const shapeRefusal = (problems: SheetProblem[]): ToolOutcome => {
  const big = problems.some((p) => ['too_many_cells', 'too_long', 'too_many_ops', 'too_many_sheets'].includes(p.reason))
  return refuse(big ? API_STATUS.tooLarge : API_STATUS.unprocessable, {
    ...apiError(
      big ? 'too_large' : 'invalid',
      'The request does not apply. Nothing was written.',
      big ? 'Split it into several smaller requests.' : 'Fix the parts named in "problems" and send it again.',
    ),
    problems: problems.slice(0, 50),
  })
}

export async function editSheetContent(ctx: SheetContext, person: Person, input: SheetEditInput): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  if (input.ops.length === 0 || input.ops.length > SHEET_EDIT_MAX_OPS) {
    return refuse(
      input.ops.length === 0 ? API_STATUS.unprocessable : API_STATUS.tooLarge,
      apiError(
        input.ops.length === 0 ? 'invalid' : 'too_large',
        `"ops" must have 1 to ${SHEET_EDIT_MAX_OPS} operations. Nothing was written.`,
        'Split the operations into several smaller requests.',
      ),
    )
  }
  const shape = readSheetOps(input.ops)
  if ('problems' in shape) return shapeRefusal(shape.problems)
  const request = { base_version: input.base_version, ops: input.ops }
  const idem =
    input.idempotency_key === undefined
      ? null
      : await roomMark(person, `sheet_edit ${input.id}`, input.idempotency_key, request)
  return writeWithJudgment(ctx, person, input.id, request, idem, shape.ops)
}

export type SheetRequestBody =
  | { base_version: number; ops: Record<string, unknown>[] }
  | { create: { sheets: Record<string, unknown>[]; timezone?: string } }

async function writeWithJudgment(
  ctx: SheetContext,
  person: Person,
  id: string,
  request: SheetRequestBody,
  idem: IdemBinding | null,
  ops: readonly SheetOp[],
): Promise<ToolOutcome> {
  let level: FormulaCheckLevel | null = null
  for (let attempt = 0; attempt < JUDGE_ATTEMPTS; attempt++) {
    const { decision, extras } = await authorizeWith(
      ctx.db,
      person,
      id,
      'content.edit',
      ctx.now(),
      ctx.db
        .select({ kind: artifacts.kind, metaRev: artifacts.metaRev, orgId: artifacts.orgId })
        .from(artifacts)
        .where(eq(artifacts.id, id))
        .limit(1),
    )
    const asks = needsContentApproval(decision)
    if (!decision.ok && !asks) return denied(decision as Exclude<AccessDecision, { ok: true }>)
    const row = extras[0][0]
    if (!row) return notFound()
    if (row.kind !== 'sheet') return NOT_SHEET()
    if (attempt === 0) {
      // 式の検査の2つめと3つめ（S9）。シートの名前は、今の部屋から読む（作るときは空）。
      let current: { id: string; name: string; storedName?: string }[] = []
      if ('base_version' in request && ops.some((o) => o.op === 'set_cells')) {
        const read = await readRoom(ctx.env, id, { userId: person.userId, kind: 'sheet' })
        if (read.ok) current = ((read as unknown as SheetRoomRead).sheets ?? []).map((s) => ({ ...s }))
      }
      const checked = await checkWithCalc(ctx, ops, current)
      if (checked.refusal) return checked.refusal
      level = checked.level
    }
    if (asks) {
      if (person.via === 'session') return denied(decision as Exclude<AccessDecision, { ok: true }>)
      const asked = await askForSheetEdit(ctx, person, id, row, request, idem, level)
      if (asked === 'retry') continue
      return asked
    }
    const answer = await editSheetRoom(ctx.env, id, person, {
      ...request,
      ...(idem ? { idem } : {}),
      ...(person.via === 'session' ? {} : { expect_meta_rev: row.metaRev }),
    })
    if (answer.status === 409 && answer.body?.error === 'sharing_changed') continue
    return written(fromRoom(answer), level)
  }
  return SHARING_CHANGING()
}

/** 承認の画面に出す文字の数（前と後の合計）。 */
export function previewChars(rows: readonly SheetChangeRow[]): number {
  let n = 0
  for (const r of rows) n += (r.before?.length ?? 0) + (r.after?.length ?? 0)
  return n
}

async function askForSheetEdit(
  ctx: SheetContext,
  person: Extract<Person, { via: 'api_key' | 'oauth' }>,
  id: string,
  row: { metaRev: number; orgId: string },
  request: SheetRequestBody,
  idem: IdemBinding | null,
  level: FormulaCheckLevel | null,
): Promise<ToolOutcome | 'retry'> {
  const preview = await editSheetRoom(ctx.env, id, person, { ...request, ...(idem ? { idem } : {}), preview: true })
  const body = preview.body
  if (!(preview.status === 200 && body?.ok === true)) return fromRoom(preview)
  // 同じキーの1回目（承認の実行）がもう済んでいる: その結果を返す。
  if (body.preview !== true) return written(fromRoom(preview), level)
  const changes = (Array.isArray(body.changes) ? body.changes : []) as SheetChangeRow[]
  const summary = body.summary as SheetSummary
  const sheetRevs = (body.sheet_revs ?? {}) as Record<string, number>
  if (changes.length === 0) {
    return ok({ version: body.version, results: body.results, summary, unchanged: true })
  }
  if (changes.length > SHEET_APPROVAL_MAX_ROWS)
    return PREVIEW_TOO_LARGE(`${changes.length} changes; up to ${SHEET_APPROVAL_MAX_ROWS}`)
  const bound = Object.keys(sheetRevs).length
  if (bound > SHEET_APPROVAL_MAX_BOUND)
    return PREVIEW_TOO_LARGE(`${bound} cells, rows and columns to check; up to ${SHEET_APPROVAL_MAX_BOUND}`)
  const chars = previewChars(changes)
  if (chars > APPROVAL_PREVIEW_MAX_CHARS)
    return PREVIEW_TOO_LARGE(`${chars} characters; up to ${APPROVAL_PREVIEW_MAX_CHARS}`)
  const asked = await requestContentApproval({
    db: ctx.db,
    requester: person,
    artifactId: id,
    orgId: row.orgId,
    metaRev: row.metaRev,
    change: { kind: 'sheet.edit', request, idem, sheetRevs, preview: changes, summary },
    origin: ctx.origin,
    now: ctx.now(),
  })
  if (!asked.ok) {
    if (asked.status === API_STATUS.conflict && asked.body.error === 'meta_rev_conflict') return 'retry'
    if (asked.status === API_STATUS.notFound) return notFound()
    return fail(asked.status, asked.body)
  }
  return ok({
    status: 'approval_required',
    message: SHEET_APPROVAL_REQUIRED_MESSAGE,
    approvalId: asked.approvalId,
    approvalUrl: asked.url,
    expiresAt: asked.expiresAt,
    approvalState: asked.state,
    version: body.version,
    summary,
    ...(level ? { formula_check: level } : {}),
  })
}

// ---------------------------------------------------------------------------------------------
// 作る
// ---------------------------------------------------------------------------------------------

export interface SheetCreateInput {
  title?: string | undefined
  sheets?: Record<string, unknown>[] | undefined
  timezone?: string | undefined
  orgId?: string | undefined
  folderId?: string | null | undefined
  idempotency_key?: string | undefined
}

function fillFailed(outcome: Extract<ToolOutcome, { ok: false }>, made: { id: string; url: string }): ToolOutcome {
  return fail(outcome.status, {
    ...outcome.body,
    message: `The sheet was created, but its content was not written: ${outcome.body.message}`,
    fix:
      `Do not create it again. Read it with sheet_read (id "${made.id}") and write with sheet_edit, ` +
      `or send the same request with the same "idempotency_key". ${outcome.body.fix ?? ''}`,
    created: made,
  } as ApiErrorBody)
}

export async function createSheetContent(
  ctx: SheetContext,
  person: Person,
  input: SheetCreateInput,
): Promise<ToolOutcome> {
  if (isWriteFrozen(ctx.env)) return fail(API_STATUS.unavailable, MAINTENANCE)
  if (input.idempotency_key !== undefined && !isIdempotencyKey(input.idempotency_key)) return BAD_KEY()
  let title: string
  try {
    title = input.title === undefined ? '' : parseTitle(input.title)
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  if (input.timezone !== undefined && !isValidTimezone(input.timezone)) {
    return refuse(
      API_STATUS.unprocessable,
      apiError('invalid', '"timezone" is not a known time zone.', 'Use an IANA name such as "Asia/Tokyo" or "UTC".'),
    )
  }
  // 中身を先に確かめる（形・上限・式。空のファイルだけが残らないように）。部屋も、置くときにもう1度確かめる。
  const shape = readCreateSheets(input.sheets)
  if ('problems' in shape) return shapeRefusal(shape.problems)
  const asOps: SheetOp[] = []
  for (const s of shape.sheets) {
    asOps.push({ op: 'add_sheet', name: s.name })
    if (s.values.length)
      asOps.push({ op: 'set_cells', sheet: s.name, at: { row: 0, col: 0 }, values: s.values as CellInput[][] })
  }
  const checked = await checkWithCalc(ctx, asOps, [])
  if (checked.refusal) return checked.refusal
  let orgId: string
  const folderId = input.folderId ?? null
  try {
    orgId = input.orgId ?? (await defaultOrgIdIn(ctx.db, person))
  } catch (err) {
    if (err instanceof InputError) return fail(err.status, err.body)
    throw err
  }
  const now = ctx.now()
  const { facts, extras } = await collectFacts(
    ctx.db,
    { principals: [person], orgIds: [orgId], folderIds: folderId === null ? [] : [folderId] },
    ctx.db
      .select({ id: folders.id, orgId: folders.orgId })
      .from(folders)
      .where(eq(folders.id, folderId ?? ''))
      .limit(1),
  )
  const decision = decideOrg(facts, person, orgId, 'artifact.create', now)
  if (!decision.ok) return denied(decision as Exclude<AccessDecision, { ok: true }>)
  const folderMissing = () =>
    refuse(
      API_STATUS.unprocessable,
      apiError(
        'folder_not_found',
        'That folder does not exist in this organization.',
        'Choose a folder from the list.',
      ),
    )
  if (folderId !== null && extras[0][0]?.orgId !== orgId) return folderMissing()
  // 共有のプロジェクトの中に作るなら、そのプロジェクトの決まり（SPEC_projects 5.3、7章。道具からは人の承認が要る）。
  const entry = entryDecision(facts, person, folderId, null, now, ctx.placementProjectId ?? null)
  if (entry && !entry.decision.ok) return deniedEntry(entry.decision, folderMissing)

  const sheetsIn = input.sheets ?? []
  // 上限（TC-4）。数えて足すのは、書く文（insertArtifactStatement）の中で。
  const allowance = await checkLimits(ctx.env, ctx.db, orgId, { artifact: 'sheet' })
  if (!allowance.ok) return refuse(allowance.status, allowance.body)
  const key = input.idempotency_key
  const created = await idempotentCore<ToolOutcome>(
    { db: ctx.db, person, key },
    {
      operation: 'POST /api/sheets',
      payload: { title, sheets: sheetsIn, timezone: input.timezone ?? null, orgId, folderId },
    },
    async (idem) => {
      const id = crypto.randomUUID()
      const answer = { id, url: artifactUrl(ctx.origin, 'sheet', id), title }
      const guard = idem.guard()
      const results = await batchAll(ctx.db, [
        ...guard,
        insertArtifactStatement(ctx.db, {
          id,
          orgId,
          ownerId: person.userId,
          kind: 'sheet',
          title,
          folderId,
          createdAt: now,
          updatedAt: now,
          createdBy: actorOf(person),
          limits: allowance.limits,
          folderShape: entry?.shape ?? null,
        }),
        auditWhenStatement(
          ctx.db,
          {
            orgId,
            actor: actorOf(person),
            action: 'artifact.create',
            targetType: 'artifact',
            targetId: id,
            artifactId: id,
            detail: { kind: 'sheet' },
            now,
          },
          artifacts,
          eq(artifacts.id, id),
        ),
        ...idem.commit(201, answer, { artifactId: id, action: 'artifact.read' }, true),
      ])
      if ((results[guard.length] as { id: string }[]).length === 0) {
        // 同時に作った分で、上限に当たった（TC-4）。
        const hit = await limitProblem(ctx.db, orgId, allowance.limits, { artifact: 'sheet' })
        if (hit) return refuse(API_STATUS.forbidden, hit)
        const again = await entryRecheck(ctx.db, person, folderId, null, ctx.placementProjectId ?? null)
        if (again) return deniedEntry(again, folderMissing)
        return folderId !== null ? folderMissing() : notFound()
      }
      return ok(answer)
    },
    {
      statusOf: (o) => (o.ok ? 201 : o.status),
      reply: (status, body, headers) =>
        status >= 200 && status < 300
          ? ok({ ...(body as object), replayed: headers?.[IDEMPOTENCY_REPLAY_HEADER] === 'true' })
          : fail(status, body as ApiErrorBody),
    },
  )
  if (!created.ok) return created
  const row = created.data as { id: string; url: string; title: string; replayed?: boolean }
  const made = { id: row.id, url: row.url }
  const replayedRow = row.replayed === true
  const base = { ...made, title: row.title, ...(replayedRow ? { replayed: true } : {}) }
  const create = { sheets: sheetsIn, ...(input.timezone !== undefined ? { timezone: input.timezone } : {}) }
  const idem = key === undefined ? null : await roomMark(person, `sheet_create ${row.id}`, key, { create })
  const answer = await writeWithJudgment(ctx, person, row.id, { create }, idem, [])
  if (!answer.ok) {
    // 同じキーの送り直しで、もう中身が入っていた（`not_empty`）: 作り直さずに、読んで続けてもらう。
    if (replayedRow && answer.body.error === 'not_empty') {
      const read = await readRoom(ctx.env, row.id, { userId: person.userId, kind: 'sheet' })
      const st = read.ok ? (read as unknown as SheetRoomRead) : null
      return ok({
        ...base,
        version: st?.rev ?? 0,
        sheets: (st?.sheets ?? []).map((s) => ({ id: s.id, name: s.name, number: s.number })),
        replayed: true,
      })
    }
    return fillFailed(answer, made)
  }
  const data = answer.data as Record<string, unknown>
  if (data.status === 'approval_required') {
    return ok({
      ...base,
      status: 'approval_required',
      message:
        "The sheet was created, but it is shared through a public link, so its content waits for the owner's " +
        `approval. Do not create it again. ${SHEET_APPROVAL_REQUIRED_MESSAGE}`,
      approvalId: data.approvalId,
      approvalUrl: data.approvalUrl,
      expiresAt: data.expiresAt,
      approvalState: data.approvalState,
    })
  }
  const results = (data.results as { sheet?: string }[] | undefined) ?? []
  const addIds = results.filter((_, i) => asOps[i]?.op === 'add_sheet').map((r) => r.sheet)
  return ok({
    ...base,
    version: data.version,
    sheets: shape.sheets.map((s, i) => ({ id: addIds[i], name: s.name, number: i + 1 })),
    ...(replayedRow || data.replayed === true ? { replayed: true } : {}),
    ...(checked.level ? { formula_check: checked.level } : {}),
    note: [SHEET_WRITTEN_NOTE, ...(checked.level === 'basic' ? [BASIC_CHECK_NOTE] : [])].join(' '),
  })
}
