// シートの CSV の書き出し（TS-6。SPEC v07 3b 章 V9）。HTTP の経路 `GET /api/sheets/:id/export.csv`（routes/sheets.ts）が呼ぶ。
//
// - だれができるか: その表を読める人（役割の `artifact.export`。閲覧から。文書の書き出し T2b-10 と同じ）。鍵（エージェント）は、
//   権限の表のとおり（`artifact.export` を持つ鍵だけ）。公開リンクの人は、この道に来られない（`/api/*` はログインの後ろ）。
// - 中身: 1枚のシートの、中身のある範囲の**表示の値**（計算の Worker の値。日付・通貨・パーセントは画面と同じ見え方）。
//   計算できなかった式（印つき・切り分けで外した式）は、式の文字を書く。**部屋の印は書かない**（GET。TS-8）。計算の Worker が無い・あきらめたときは、全部のセルを
//   入力のまま書き（式は文字）、ヘッダーでそう知らせる（`sheet_read` と同じく、失敗にしない）。
// - **守り（V9）**: `@app/sheet` の `toCsv`（`=`・`+`・`-`・`@`・`|`・`%`・全角・タブ・CR・LF・頭の空白の後ろに `'` を付ける）。
// - 大きさ: 中身のある範囲が計算の Worker の1回の範囲の上限（10万マス）を越えるときは断る（画面の書き出しは、ブラウザーの中で
//   計算するので、越えても書き出せる）。
import { type CsvCellKind, csvFileName, csvInputText, toCsv, usedSize } from '@app/sheet'
import { API_STATUS, apiError } from '@app/shared'
import { CALC_MAX_RANGE_CELLS } from '@app/calc/wire'
import { eq } from 'drizzle-orm'
import { authorizeWith } from '../authz'
import { artifacts } from '../db/schema'
import { readRoom } from '../doc/read/room'
import { type ToolOutcome, denied, fail, notFound } from '../mcp/tool'
import { NOT_SHEET, type SheetContext, marksForRead } from '../mcp/tools/sheet-core'
import type { Person } from '../types'
import { evaluateSheet } from './calc'
import type { SheetState } from './content'
import { writeSheetReadHintsRoom } from './ops/room-edit'

export type CsvCalculation = 'ok' | 'not_configured' | 'gave_up' | 'unavailable'

export type SheetCsvResult =
  | { ok: true; csv: string; fileName: string; calculation: CsvCalculation; notCalculated: number }
  | Extract<ToolOutcome, { ok: false }>

export async function exportSheetCsv(
  ctx: SheetContext,
  person: Person,
  input: { id: string; sheet?: string | undefined },
): Promise<SheetCsvResult> {
  const { decision, extras } = await authorizeWith(
    ctx.db,
    person,
    input.id,
    'artifact.export',
    ctx.now(),
    ctx.db
      .select({ kind: artifacts.kind, title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, input.id))
      .limit(1),
  )
  if (!decision.ok) return denied(decision) as Extract<ToolOutcome, { ok: false }>
  const row = extras[0][0]
  if (!row || decision.role === null) return notFound() as Extract<ToolOutcome, { ok: false }>
  if (row.kind !== 'sheet') return NOT_SHEET() as Extract<ToolOutcome, { ok: false }>
  const read = await readRoom(ctx.env, input.id, { userId: person.userId, kind: 'sheet' })
  if (!read.ok)
    return (
      read.status === 404
        ? notFound()
        : fail(
            API_STATUS.unavailable,
            apiError('room_unavailable', 'The sheet could not be opened right now.', 'Try again in a moment.'),
          )
    ) as Extract<ToolOutcome, { ok: false }>
  const st = read as unknown as SheetState
  const sheets = Array.isArray(st.sheets) ? st.sheets : []
  const name = input.sheet
  const index =
    name === undefined
      ? 0
      : (() => {
          const i = sheets.findIndex((s) => s.id === name || s.name === name)
          return i >= 0 ? i : sheets.findIndex((s) => s.name.toUpperCase() === name.toUpperCase())
        })()
  const info = sheets[index]
  const a1 = st.book.sheets[index]
  if (!info || !a1)
    return fail(API_STATUS.notFound, {
      ...apiError(
        'sheet_not_found',
        name === undefined ? 'The book has no sheets.' : `No live sheet is named "${name}".`,
        'Use a name or id from sheet_read, or leave "sheet" out to export the first sheet.',
      ),
    }) as Extract<ToolOutcome, { ok: false }>
  // 中身のある範囲（A1 から）。
  const { rows, cols } = usedSize(a1)
  const fileName = csvFileName(row.title ?? '', info.name)
  if (rows === 0) return { ok: true, csv: toCsv([]), fileName, calculation: 'ok', notCalculated: 0 }
  if (rows * cols > CALC_MAX_RANGE_CELLS)
    return fail(
      API_STATUS.tooLarge,
      apiError(
        'export_too_large',
        `The used range of this sheet (${rows} rows × ${cols} columns) is larger than ${CALC_MAX_RANGE_CELLS} cells.`,
        'Export it from the sheet screen (it calculates in the browser), or read it in parts with sheet_read.',
      ),
    ) as Extract<ToolOutcome, { ok: false }>
  const evaluation = await evaluateSheet(ctx.env, st.book, {
    // 部屋の印と、読むだけの読み取りの控え（TS-8）で先に外す。
    marks: marksForRead(st as SheetState & { readHints?: unknown }, true),
    ranges: [{ sheet: index, row: 0, col: 0, rows, cols }],
    nowMs: ctx.now(),
  })
  // 部屋に印を書かない（GET の道。TS-8。SPEC v07 4.9 の P10）。今回見つけた止まる式は `excluded` に入っていて、
  // この CSV の中だけで式の文字のまま書く。見つけた式は、部屋の文書の外の控えにだけ置く（同じ改訂番号の次の読み取りが探し直さない）。
  if (evaluation.status === 'ok' && evaluation.newMarks.length)
    await writeSheetReadHintsRoom(ctx.env, input.id, (st as SheetState & { rev: number }).rev, evaluation.newMarks)
  const values = evaluation.status === 'ok' ? evaluation.ranges[0] : null
  const excluded = new Set(evaluation.status === 'ok' ? evaluation.excluded : [])
  const marked = new Set(st.marks.filter((m) => m.current).map((m) => m.cell))
  const byPos = new Map(a1.cells.map((c) => [c.row * cols + c.col, c]))
  let notCalculated = 0
  const grid: { text: string; kind?: CsvCellKind }[][] = []
  for (let r = 0; r < rows; r++) {
    const line: { text: string; kind?: CsvCellKind }[] = []
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const cell = byPos.get(i)
      const isFormula =
        !!cell && (cell.input.startsWith('=') || (cell.blocked !== undefined && cell.input.startsWith("'=")))
      const off =
        isFormula && ((cell.id && (excluded.has(cell.id) || marked.has(cell.id))) || cell.blocked !== undefined)
      if (values && !off) {
        line.push({ text: values.values[i] ?? '', kind: values.kinds[i] })
        continue
      }
      if (!cell) {
        line.push({ text: '' })
        continue
      }
      if (off) notCalculated++
      // 式は、人と道具に見せる形（列全体の参照を、書いた形のまま。`sheet_read` と同じ）。
      const shown = isFormula && cell.id ? st.shownFormulas?.[cell.id] : undefined
      if (isFormula)
        line.push({ text: shown ?? (cell.input.startsWith("'") ? cell.input.slice(1) : cell.input), kind: 2 })
      else line.push(csvInputText(cell))
    }
    grid.push(line)
  }
  const calculation: CsvCalculation =
    evaluation.status === 'ok'
      ? 'ok'
      : evaluation.status === 'gave_up'
        ? 'gave_up'
        : evaluation.reason === 'not_configured'
          ? 'not_configured'
          : 'unavailable'
  return { ok: true, csv: toCsv(grid), fileName, calculation, notCalculated }
}
