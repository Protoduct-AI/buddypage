// 計算の Worker の中身（TS-2b）。**このファイルは、1回の呼び出しごとに、まるごと作り直される**（scripts/build-core.ts が、
// これと `@app/sheet/engine`（IronCalc の糊を含む）を1つの関数 `createCore()` に包む。呼ぶたびに、糊の中の wasm の実体・
// 文字の変換の表・「止まった」の印が、新しくなる）。S3「要求ごとに、組み立て済みの Module から新しい Instance を作る」の手当て:
// IronCalc の糊（wasm.js）は wasm の実体を1つしか持たず、作り直す口も無い（`initSync` は2回目に何もしない）。workerd では
// モジュールを読み直せず、`eval` も使えないので、組み立ての時に糊ごと関数に包む（v07 6.7「作業に足すこと」の TS-2b の方法）。
//
// 中で読むのは、要求の形の検査、IronCalc への組み立て、範囲の読み出し、式の検査（S9 の2つめと3つめ）。保存・通信はしない。

import {
  CALC_MAX_CHECK_FORMULAS,
  CALC_MAX_RANGE_CELLS,
  CALC_MAX_RANGES,
  CALC_MAX_RESPONSE_BYTES,
  CALC_WIRE_VERSION,
  type CalcFailure,
  type CellKind,
  type CheckProblem,
  type CheckRequest,
  type CheckResponse,
  type CheckResult,
  type EvaluateRequest,
  type EvaluateResponse,
  type RangeValues,
} from './wire'
// @app/sheet の入口は Yjs を読み込む（部屋の持ち方）。この束には要らないので、要る所だけを、ファイルの道で読む。
import { type A1Book, type A1Cell, isValidTimezone } from '../../sheet/src/a1book'
import { isValidSheetName } from '../../sheet/src/book'
import { checkFormula } from '../../sheet/src/check'
import { MAX_CELL_CHARS, MAX_CELLS, MAX_COLS, MAX_ROWS, MAX_SHEETS } from '../../sheet/src/limits'
import { parseNumFmtCode } from '../../sheet/src/numfmt'
import {
  canonicalInput,
  ENGINE_LANGUAGE,
  ENGINE_LOCALE,
  EngineBrokenError,
  getTokens,
  initEngine,
  LiveSheetModel,
  MODEL_NAME,
  Model,
} from '@app/sheet/engine'

/** 形が違う。答えは `bad_request` だけ（どこが違うかは返さない）。 */
class BadRequest extends Error {}

const fail = (reason: CalcFailure['reason']): CalcFailure => ({ ok: false, reason })

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
function need(cond: boolean): asserts cond {
  if (!cond) throw new BadRequest()
}

/** 時刻の上限（2200 年。ずれた時計の値で、IronCalc の日付の範囲を越えないように）。 */
const MAX_NOW_MS = Date.UTC(2200, 0, 1)

function readBook(v: unknown): A1Book {
  need(isObj(v))
  need(isValidTimezone(v.timezone))
  need(Array.isArray(v.sheets) && v.sheets.length >= 1 && v.sheets.length <= MAX_SHEETS)
  let total = 0
  const names = new Set<string>()
  const sheets = v.sheets.map((s: unknown) => {
    need(isObj(s))
    need(isValidSheetName(s.name))
    const key = (s.name as string).toUpperCase()
    need(!names.has(key))
    names.add(key)
    need(isInt(s.rows, 1, MAX_ROWS) && isInt(s.cols, 1, MAX_COLS))
    const rows = s.rows as number
    const cols = s.cols as number
    need(Array.isArray(s.cells))
    total += s.cells.length
    need(total <= MAX_CELLS)
    const seen = new Set<number>()
    const cells: A1Cell[] = s.cells.map((c: unknown) => {
      need(Array.isArray(c) && (c.length === 3 || c.length === 4))
      const [row, col, input, fmt] = c as unknown[]
      need(isInt(row, 0, rows - 1) && isInt(col, 0, cols - 1))
      need(typeof input === 'string' && input.length > 0 && input.length <= MAX_CELL_CHARS + 1)
      const p = (row as number) * MAX_COLS + (col as number)
      need(!seen.has(p))
      seen.add(p)
      const cell: A1Cell = { row: row as number, col: col as number, input: input as string }
      if (c.length === 4) {
        const nf = parseNumFmtCode(fmt)
        need(nf !== null)
        cell.numFmt = nf
      }
      return cell
    })
    return { name: s.name as string, rows, cols, cells }
  })
  return { timezone: v.timezone as string, sheets }
}

// ---------------------------------------------------------------- 範囲の値

function readEvaluate(text: string): EvaluateRequest & { a1: A1Book } {
  const v: unknown = JSON.parse(text)
  need(isObj(v))
  if (v.v !== CALC_WIRE_VERSION) throw new VersionMismatch()
  need(isInt(v.nowMs, 0, MAX_NOW_MS))
  const a1 = readBook(v.book)
  need(Array.isArray(v.ranges) && v.ranges.length <= CALC_MAX_RANGES)
  let cellsAsked = 0
  for (const r of v.ranges as unknown[]) {
    need(isObj(r))
    need(isInt(r.sheet, 0, a1.sheets.length - 1))
    const s = a1.sheets[r.sheet as number]
    need(isInt(r.row, 0, s.rows - 1) && isInt(r.col, 0, s.cols - 1))
    need(isInt(r.rows, 1, s.rows - (r.row as number)) && isInt(r.cols, 1, s.cols - (r.col as number)))
    cellsAsked += (r.rows as number) * (r.cols as number)
    need(cellsAsked <= CALC_MAX_RANGE_CELLS)
  }
  return { ...(v as unknown as EvaluateRequest), a1 }
}

class VersionMismatch extends Error {}
/** 検査の答えの `detail` の字数の上限（1,000 式でも答えが大きくならないように）。 */
const CHECK_DETAIL_CHARS = 500
/** 答えが大きすぎる（`CALC_MAX_RESPONSE_BYTES`）。 */
class TooLarge extends Error {}

const KINDS = new Set<number>([1, 2, 4, 16, 64])

function evaluate(text: string): EvaluateResponse {
  const req = readEvaluate(text)
  const live = LiveSheetModel.build(req.a1, req.nowMs)
  try {
    // 答えの大きさ: 値の字を UTF-16 の単位で数え、1単位を 6 バイトに見る（上から見積もる。JSON では制御の字が `\u0001` の
    // 6 字になり、多バイトの字は UTF-8 で最大 3 バイト）。1マスあたり、JSON の囲みと種類の番号の分として 8 バイトを足す。
    let budget = CALC_MAX_RESPONSE_BYTES - 1024
    const ranges: RangeValues[] = req.ranges.map((r) => {
      const n = r.rows * r.cols
      const values = new Array<string>(n)
      const kinds = new Array<CellKind>(n)
      live.peek(req.nowMs, (m) => {
        let i = 0
        for (let row = r.row; row < r.row + r.rows; row++) {
          for (let col = r.col; col < r.col + r.cols; col++) {
            const value = live.formatted(r.sheet, row, col)
            const t = m.getCellType(r.sheet, row + 1, col + 1)
            const empty = value === '' && m.getCellContent(r.sheet, row + 1, col + 1) === ''
            budget -= value.length * 6 + 8
            if (budget < 0) throw new TooLarge()
            values[i] = value
            kinds[i] = (empty || !KINDS.has(t) ? 0 : t) as CellKind
            i++
          }
        }
      })
      return { values, kinds }
    })
    const sheetIndex = new Map(req.a1.sheets.map((s, i) => [s.name, i]))
    return {
      ok: true,
      evaluatedAt: live.evaluatedAt,
      ranges,
      unbounded: live.unbounded.map((u) => [u.sheet, u.row, u.col]),
      nameMismatch: live.nameMismatch.map((n) => sheetIndex.get(n) ?? -1),
    }
  } finally {
    live.free()
  }
}

// ---------------------------------------------------------------- 式の検査（S9 の2つめと3つめ）

function readCheck(text: string): CheckRequest {
  const v: unknown = JSON.parse(text)
  need(isObj(v))
  if (v.v !== CALC_WIRE_VERSION) throw new VersionMismatch()
  need(Array.isArray(v.sheets) && v.sheets.length >= 1 && v.sheets.length <= MAX_SHEETS)
  const names = new Set<string>()
  for (const s of v.sheets as unknown[]) {
    need(isObj(s) && isValidSheetName(s.name) && isInt(s.rows, 1, MAX_ROWS) && isInt(s.cols, 1, MAX_COLS))
    const key = (s.name as string).toUpperCase()
    need(!names.has(key))
    names.add(key)
  }
  need(Array.isArray(v.formulas) && v.formulas.length <= CALC_MAX_CHECK_FORMULAS)
  for (const f of v.formulas as unknown[]) {
    need(isObj(f) && isInt(f.sheet, 0, (v.sheets as unknown[]).length - 1))
    const s = (v.sheets as { rows: number; cols: number }[])[f.sheet as number]
    need(isInt(f.row, 0, s.rows - 1) && isInt(f.col, 0, s.cols - 1))
    need(typeof f.input === 'string' && f.input.length <= MAX_CELL_CHARS)
  }
  return v as unknown as CheckRequest
}

function hasIllegal(input: string): number | undefined {
  for (const t of getTokens(input)) {
    const tk = t.token as unknown
    if (tk !== null && typeof tk === 'object' && 'Illegal' in tk) return (t as { start?: number }).start ?? 0
  }
  return undefined
}

const PAREN = new Set(['LeftParenthesis', 'RightParenthesis'])

/**
 * かっこを除いた、IronCalc の読み取りの並び（大文字にそろえてから）。IronCalc は、意味を変えずに、かっこを足したり外したりして
 * 書き直す（`=2^3^2` → `=(2^3)^2`、`=1+(2*3)` → `=1+2*3`、`=(-A1)^2` → `=-A1^2`。0.9.1 で確かめた。どれも Excel と同じ意味）。
 * かっこだけの違いは「直された」としない（TS-2b の仮の決め）。字や参照が落ちた・増えた（`=A1 B1` → `=A1`）は断る。
 * 「入力のかっこは全部残る」とまで締めると、上の `=1+(2*3)` のような良い式を断るので、締めない（レビュー 1往復めの3への答え）。
 */
function tokenSignature(input: string): string {
  return JSON.stringify(
    getTokens(canonicalInput(input))
      .map((t) => t.token as unknown)
      .filter((t) => !(typeof t === 'string' && PAREN.has(t))),
  )
}

function check(text: string): CheckResponse {
  const req = readCheck(text)
  // 一時のモデル: シートの名前だけをそろえる（値は入れない）。計算はしない（`pauseEvaluation` のまま捨てる）。重い式・列全体の
  // 範囲でも、入れて戻すだけなら止まらない（止まっても、この呼び出しの Instance ごと捨てる）。
  const model = new Model(MODEL_NAME, ENGINE_LOCALE, 'UTC', ENGINE_LANGUAGE)
  try {
    // 仮の名前は、最後の名前と重ならないものにする（LiveSheetModel と同じ。名前が `tmp1` のシートがあっても止まらない）。
    const finals = new Set(req.sheets.map((s) => s.name.toUpperCase()))
    const temp = (i: number) => {
      let t = `tmp${i}`
      while (finals.has(t.toUpperCase())) t += 'x'
      return t
    }
    for (let i = 0; i < req.sheets.length; i++) {
      if (i > 0) model.newSheet()
      model.renameSheet(i, temp(i))
    }
    for (let i = 0; i < req.sheets.length; i++) model.renameSheet(i, req.sheets[i].name)
    model.pauseEvaluation()
    const results: CheckResult[] = req.formulas.map((f) => {
      const problems: CheckProblem[] = []
      const first = checkFormula(f.input)
      if (!first.ok) {
        for (const p of first.problems)
          problems.push(p.at === undefined ? { code: 'first_check' } : { code: 'first_check', at: p.at })
        return { ok: false, problems }
      }
      const illegal = hasIllegal(f.input)
      if (illegal !== undefined) problems.push({ code: 'illegal_token', at: illegal })
      model.setUserInput(f.sheet, f.row + 1, f.col + 1, f.input)
      const back = model.getCellContent(f.sheet, f.row + 1, f.col + 1)
      model.rangeClearAll(f.sheet, f.row + 1, f.col + 1, f.row + 1, f.col + 1)
      if (canonicalInput(back) !== canonicalInput(f.input) && tokenSignature(back) !== tokenSignature(f.input))
        problems.push({ code: 'changed', detail: back.slice(0, CHECK_DETAIL_CHARS) })
      return problems.length ? { ok: false, problems } : { ok: true }
    })
    return { ok: true, results }
  } finally {
    model.free()
  }
}

// ---------------------------------------------------------------- 入口

function isEngineStop(e: unknown): boolean {
  return e instanceof EngineBrokenError || e instanceof WebAssembly.RuntimeError
}

function answer(fn: () => EvaluateResponse | CheckResponse): string {
  try {
    return JSON.stringify(fn())
  } catch (e) {
    if (e instanceof BadRequest || e instanceof SyntaxError) return JSON.stringify(fail('bad_request'))
    if (e instanceof VersionMismatch) return JSON.stringify(fail('version'))
    if (e instanceof TooLarge) return JSON.stringify(fail('too_large'))
    if (isEngineStop(e)) return JSON.stringify(fail('engine_crash'))
    return JSON.stringify(fail('internal'))
  }
}

/** `createCore()` が返すもの（scripts/build-core.ts）。 */
export interface CalcCore {
  /** 組み立て済みの Module から、この呼び出しの Instance を作る。 */
  init(module: WebAssembly.Module | ArrayBufferView | ArrayBuffer): void
  evaluate(request: string): string
  check(request: string): string
  /** この Instance の wasm のメモリーの大きさ（バイト。測る用）。 */
  wasmBytes(): number
}

let memory: WebAssembly.Memory | null = null

export const core: CalcCore = {
  init(module) {
    initEngine(module)
  },
  evaluate: (request) => answer(() => evaluate(request)),
  check: (request) => answer(() => check(request)),
  wasmBytes: () => memory?.buffer.byteLength ?? 0,
}

/** 糊の外から、この Instance のメモリーを渡す口（build-core.ts の包みが呼ぶ）。 */
export function setMemory(m: WebAssembly.Memory | null): void {
  memory = m
}
