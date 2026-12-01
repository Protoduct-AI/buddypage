// シートの CSV の取り込みと書き出し（TS-6。SPEC v07 3b 章 V9）。
//
// - **書き出し**: 開いているシートの、中身のある範囲の表示の値（計算の Web Worker が CSV にする。日付・通貨は画面と同じ見え方）。
//   計算が止まっている・読み込めないときは、入力のまま（式は文字）にして、そう知らせる。守り（`'` 付け）は `@app/sheet` の
//   `toCsv`。ファイルは、ブラウザーの中で作る（サーバーに送らない。文書の書き出し T2b-10 と同じ）。読める人（閲覧から）。
// - **取り込み**: ファイルを読んで（UTF-8 だけ）、`@app/sheet` の `planCsvImport` で全部を決めてから、ブックの終わりに新しい
//   シートを足して Yjs に書く（`applyCsvImport`。IronCalc の貼り付けは使わない）。`=` で始まる値は文字（人が選んだときだけ式）。
//   直せる人だけ。取り消すと、足したシートを消す。
// - 上の帯の「…」（shell/topbar）が項目を出す。シートの画面が、ここに手を載せる（`usePublishSheetCsv`）。
import {
  applyCsvImport,
  type CsvImportError,
  csvDelimiterFor,
  csvFileName,
  csvSheetName,
  decodeCsvBytes,
  deleteSheet,
  isImportUntouched,
  MAX_CSV_BYTES,
  parseCsv,
  planCsvImport,
  readBookView,
  restoreSheet,
  sheetCsvFromInputs,
  sheetsGone,
  toCsv,
  usedSize,
  MAX_SHEETS,
} from '@app/sheet'
import { LIMITS } from '@app/shared'
import { useEffect, useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import type { CalcClient } from './calc/client'
import type { SheetMirror } from './mirror'
import type { OpEntry } from './write'

// ---------------------------------------------------------------- 上の帯との受け渡し

export interface SheetCsvHandlers {
  /** 開いているシートを書き出す。 */
  exportCsv(): Promise<void>
  /** 取り込みの窓を開く（直せる人だけ。null なら出さない）。`returnTo` は閉じた後に焦点を戻す先（「…」のボタン）。 */
  openImport: ((returnTo: HTMLElement | null) => void) | null
}

const handlers = new Map<string, SheetCsvHandlers>()
const listeners = new Set<() => void>()
const emit = () => {
  for (const fn of listeners) fn()
}

/** シートの画面が、書き出し・取り込みの手を載せる。null で外す。 */
export function usePublishSheetCsv(artifactId: string, h: SheetCsvHandlers | null): void {
  useEffect(() => {
    if (!h) return
    handlers.set(artifactId, h)
    emit()
    return () => {
      if (handlers.get(artifactId) === h) handlers.delete(artifactId)
      emit()
    }
  }, [artifactId, h])
}

/** 上の帯が読む（シートを読み終えるまでは null）。 */
export function useSheetCsv(artifactId: string): SheetCsvHandlers | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => handlers.get(artifactId) ?? null,
    () => null,
  )
}

// ---------------------------------------------------------------- 書き出し

/**
 * ファイルを手元に保存させる（`<a download>`。blob の URL は、すぐ捨てる）。文書の書き出しの `saveBlob` と同じ形（あちらの束は
 * Word の部品を持つので、読み込まない）。
 */
export function saveFile(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.append(a)
  try {
    a.click()
  } finally {
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

export interface CsvExportResult {
  file: string
  /** 計算した値か（false なら、入力のまま。式は文字）。 */
  calculated: boolean
}

/** 開いているシートの CSV を作る（保存はしない）。 */
export async function buildSheetCsv(
  mirror: SheetMirror,
  calc: CalcClient,
  sheetIndex: number,
): Promise<{ text: string; calculated: boolean } | null> {
  const book = mirror.toA1Book()
  const sheet = book.sheets[sheetIndex]
  if (!sheet) return null
  const { rows, cols } = usedSize(sheet)
  if (rows === 0) return { text: toCsv([]), calculated: true }
  const text = await calc.csv(sheetIndex, rows, cols)
  if (text !== null) return { text, calculated: true }
  return { text: sheetCsvFromInputs(sheet), calculated: false }
}

export async function exportSheetCsv(
  mirror: SheetMirror,
  calc: CalcClient,
  sheetIndex: number,
  title: string,
): Promise<CsvExportResult | null> {
  const built = await buildSheetCsv(mirror, calc, sheetIndex)
  const name = mirror.sheets[sheetIndex]?.name
  if (!built || name === undefined) return null
  const file = csvFileName(title, name)
  saveFile(file, new Blob([built.text], { type: 'text/csv;charset=utf-8' }))
  return { file, calculated: built.calculated }
}

// ---------------------------------------------------------------- 取り込み

/** 取り込みの断り（画面の言葉のキーは `sheet.csv.error.<code>`）。 */
export type CsvImportProblem = CsvImportError | { code: 'too_large_for_book' } | { code: 'read_failed' }

export type CsvImportOutcome =
  | {
      ok: true
      sheetId: string
      name: string
      cells: number
      formulas: number
      formulaTexts: number
      entry: OpEntry
    }
  | { ok: false; problem: CsvImportProblem }

/** 文書1つの保存の上限に対して、取り込みの後に残しておく余り（仮の値。上限の 9 割で止める）。 */
const BOOK_BYTES_LIMIT = Math.floor(LIMITS.artifactBytes * 0.9)

/**
 * ファイルを読んで、新しいシートとして書く。読めない・上限を越える・式が検査を通らないときは、何も書かずに返す。
 */
export async function importCsvFile(
  doc: Y.Doc,
  file: File,
  opts: { formulas: boolean; origin: unknown },
): Promise<CsvImportOutcome> {
  if (file.size > MAX_CSV_BYTES) return { ok: false, problem: { code: 'too_large', limit: MAX_CSV_BYTES } }
  if (readBookView(doc).sheets.length >= MAX_SHEETS)
    return { ok: false, problem: { code: 'too_many_sheets', limit: MAX_SHEETS } }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { ok: false, problem: { code: 'read_failed' } }
  }
  const decoded = decodeCsvBytes(bytes)
  if (!decoded.ok) return { ok: false, problem: decoded.error }
  const parsed = parseCsv(decoded.text, { delimiter: csvDelimiterFor(file.name) })
  if (!parsed.ok) return { ok: false, problem: parsed.error }
  const name = csvSheetName(file.name, readBookView(doc))
  const planned = planCsvImport(doc, parsed.rows, { name, formulas: opts.formulas })
  if (!planned.ok) return { ok: false, problem: planned.error }
  const plan = planned.plan
  // 文書1つの保存の上限（部屋が断ると、その接続が止まる。書く前に止める）。見積もりは大きめ（字は UTF-8 で3バイトと見る）。
  const estimate =
    JSON.stringify(plan.cells).length * 3 +
    JSON.stringify(plan.formats).length +
    (plan.rows.length + plan.cols.length) * 40
  if (Y.encodeStateAsUpdate(doc).byteLength + estimate > BOOK_BYTES_LIMIT)
    return { ok: false, problem: { code: 'too_large_for_book' } }
  applyCsvImport(doc, plan, opts.origin)
  const id = plan.sheetId
  const entry: OpEntry = {
    kind: 'op',
    sheetId: id,
    undo: () => {
      if (sheetsGone(doc).get(id) === true || readBookView(doc).sheets.length < 2) return false
      // 取り込んだ後に、だれかがこのシートの中身を変えていたら、消さない（ほかの人の書き込みごと見えなくしない）。
      if (!isImportUntouched(doc, plan)) return false
      deleteSheet(doc, id, opts.origin)
      return true
    },
    redo: () => {
      if (sheetsGone(doc).get(id) !== true || readBookView(doc).sheets.length >= MAX_SHEETS) return false
      restoreSheet(doc, id, opts.origin)
      return true
    },
  }
  return {
    ok: true,
    sheetId: id,
    name: plan.name,
    cells: plan.cells.length,
    formulas: plan.formulas,
    formulaTexts: plan.formulaTexts,
    entry,
  }
}
