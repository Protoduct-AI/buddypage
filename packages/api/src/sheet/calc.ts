// 本体から計算の Worker（TS-2b。`packages/calc`）を呼ぶ所。**IronCalc を読み込まない**（S2。形は `@app/calc/wire` だけ）。
//
//   callCalc        1回の呼び出し。時間の上限つき。答えの形を確かめる（束ねの先が別の Worker でも、変な答えを通さない）。
//   evaluateSheet   範囲の値を計算する。止まったら、止める式のセルを切り分ける（S24）: 部屋の印を先に使い、無ければ、1回の
//                   読み取りの中で、限られた回数（試し 24 回・合わせて 20 秒。仮の値）だけ探す。1回の試し＝1回の呼び出し
//                   （計算の Worker の中で、落ちたことを捕まえられる前提にしない）。**呼び出しが落ちた・時間切れ・止まった・
//                   答えが変、は全部「止まる」と数える**。見つけたセルは、そのセルだけを式として残した形で続けて2回止まった
//                   ときだけ、印の候補（`newMarks`）として返す（部屋に書くのは呼ぶ側。TS-3）。
//   checkFormulas   式の検査の2つめと3つめ（S9）。
//
// 置かないとき（束ね `CALC` が無い）: どれも `unavailable`（`not_configured`）を返す。失敗にしない（道具は、式と入力の値を返す。
// TS-3 の判定）。

import { type A1Book, cellPos, excludeCells, findCrashingCells, knownCrashPositions, numFmtCode } from '@app/sheet'
import {
  CALC_FAILURE_REASONS,
  CALC_MAX_REQUEST_BYTES,
  CALC_MAX_RESPONSE_BYTES,
  CALC_WIRE_VERSION,
  type CalcService,
  type CellKind,
  type CheckFormula,
  type CheckRequest,
  type CheckResult,
  type EvaluateOk,
  type EvaluateRequest,
  type RangeValues,
  type WireBook,
  type WireRange,
  withinBytes,
} from '@app/calc/wire'

/** 切り分けの試しの回数の上限（仮の値。S24）。最初の1回を含む。 */
export const CALC_MAX_TRIES = 24
/** 1回の読み取りの中で、計算の Worker に使う時間の合計の上限（ms。仮の値。S24）。 */
export const CALC_BUDGET_MS = 20_000
/** 印の候補にするのに要る、続けての「止まる」の数（そのセルだけを式として残した形で）。 */
export const CONFIRM_STOPS = 2
/** 1回の呼び出しを待つ上限（ms。仮の値）。CPU の上限（5 秒）より長く、待ちの合計より短い。 */
export const CALC_CALL_TIMEOUT_MS = 10_000

export type CallFailure =
  /** 束ねが無い（計算の Worker を置いていない）。 */
  | 'not_configured'
  /** 呼び出しが落ちた・時間切れ・IronCalc が止まった・答えが変（切り分けでは「止まる」と数える）。 */
  | 'stopped'
  /** 送らずに断った・計算の Worker が断った（大きすぎる）。止まるとは数えない。 */
  | 'too_large'
  /** 形の版が違う・形が違うと断られた（配置の取り違えか、本体の誤り）。止まるとは数えない。 */
  | 'mismatch'

type Call<T> = { ok: true; value: T } | { ok: false; failure: CallFailure }

export interface CalcEnv {
  CALC?: CalcService
}

/** 時間の上限つきで、1回だけ呼ぶ。答えは JSON として読み、形を見るのは呼ぶ側。 */
export async function callCalc(
  env: CalcEnv,
  op: 'evaluate' | 'check',
  request: unknown,
  timeoutMs: number,
): Promise<Call<Record<string, unknown>>> {
  const calc = env.CALC
  if (!calc || typeof calc[op] !== 'function') return { ok: false, failure: 'not_configured' }
  const text = JSON.stringify(request)
  if (!withinBytes(text, CALC_MAX_REQUEST_BYTES)) return { ok: false, failure: 'too_large' }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const answer = await Promise.race([
      calc[op](text),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), Math.max(1, timeoutMs))
      }),
    ])
    // 答えの大きさも見る（範囲の上限から、ありうる大きさより十分大きい値）。
    // 答えの大きさ（計算の Worker の上限と同じ。UTF-16 の字数で見る。JSON は ASCII の囲みが多いので、上から見積もった値）。
    // 越えた答えは読まない。止まるとは数えない（形の違う答えと同じく、使えない）。
    if (typeof answer !== 'string') return { ok: false, failure: 'stopped' }
    if (answer.length > CALC_MAX_RESPONSE_BYTES) return { ok: false, failure: 'too_large' }
    const v: unknown = JSON.parse(answer)
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, failure: 'stopped' }
    const o = v as Record<string, unknown>
    if (o.ok === true) return { ok: true, value: o }
    if (o.ok !== false || !CALC_FAILURE_REASONS.includes(o.reason as never)) return { ok: false, failure: 'stopped' }
    if (o.reason === 'too_large') return { ok: false, failure: 'too_large' }
    if (o.reason === 'bad_request' || o.reason === 'version') return { ok: false, failure: 'mismatch' }
    return { ok: false, failure: 'stopped' }
  } catch {
    // 中身（誤りの文）は答えにも記録にも出さない。
    return { ok: false, failure: 'stopped' }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

// ---------------------------------------------------------------- 形

/** A1 のブックから、計算の Worker に渡す形（今の値だけ。セルの ID・印・理由は渡さない。S3）。 */
export function toWireBook(book: A1Book): WireBook {
  return {
    timezone: book.timezone,
    sheets: book.sheets.map((s) => ({
      name: s.name,
      rows: s.rows,
      cols: s.cols,
      cells: s.cells.map((c) => (c.numFmt ? [c.row, c.col, c.input, numFmtCode(c.numFmt)] : [c.row, c.col, c.input])),
    })),
  }
}

const KINDS = new Set<number>([0, 1, 2, 4, 16, 64])

/** 答えの形を見る（範囲の数と大きさが頼んだとおり、値は文字、種類は決まった番号）。違えば null。 */
function readEvaluateOk(v: Record<string, unknown>, ranges: readonly WireRange[]): EvaluateOk | null {
  if (!Number.isSafeInteger(v.evaluatedAt)) return null
  if (!Array.isArray(v.ranges) || v.ranges.length !== ranges.length) return null
  for (let i = 0; i < ranges.length; i++) {
    const r = v.ranges[i] as Partial<RangeValues> | null
    const n = ranges[i].rows * ranges[i].cols
    if (!r || !Array.isArray(r.values) || !Array.isArray(r.kinds) || r.values.length !== n || r.kinds.length !== n)
      return null
    for (let j = 0; j < n; j++) {
      if (typeof r.values[j] !== 'string' || !KINDS.has(r.kinds[j] as number)) return null
    }
  }
  const triples = (x: unknown) =>
    Array.isArray(x) && x.every((t) => Array.isArray(t) && t.length === 3 && t.every((n) => Number.isSafeInteger(n)))
  if (!triples(v.unbounded)) return null
  if (!Array.isArray(v.nameMismatch) || !v.nameMismatch.every((n) => Number.isSafeInteger(n))) return null
  return {
    ok: true,
    evaluatedAt: v.evaluatedAt as number,
    ranges: (v.ranges as RangeValues[]).map((r) => ({ values: r.values, kinds: r.kinds as CellKind[] })),
    unbounded: v.unbounded as [number, number, number][],
    nameMismatch: v.nameMismatch as number[],
  }
}

// ---------------------------------------------------------------- 範囲の値と切り分け

export interface CrashMarkCandidate {
  /** セルの ID（`シートID|行ID:列ID`）。 */
  cell: string
  /** 式の指紋（`crashMark`）。 */
  mark: string
}

export type SheetEvaluation =
  | {
      status: 'ok'
      evaluatedAt: number
      ranges: RangeValues[]
      /** 計算の前に外した式のセルの ID（部屋の印で外したもの＋今回見つけたもの）。画面と道具は「計算できない式」と出す。 */
      excluded: string[]
      /** 今回見つけて、確かめた止める式（部屋に `by: 'server'` で書く候補。TS-3）。 */
      newMarks: CrashMarkCandidate[]
      tries: number
      unbounded: [number, number, number][]
      nameMismatch: number[]
    }
  /** 上限までに見つからなかった（か、式を全部外しても止まった）。式と入力された値だけを返す（失敗にしない。S24）。 */
  | { status: 'gave_up'; tries: number }
  /** 計算の Worker を使えない（置いていない・大きすぎる・配置の取り違え）。式と入力された値だけを返す。 */
  | { status: 'unavailable'; reason: Exclude<CallFailure, 'stopped'> }

export interface EvaluateOptions {
  /** 部屋の印（セルの ID → 指紋。今の式と同じ指紋の印だけが効く）。 */
  marks?: ReadonlyMap<string, string>
  ranges: readonly WireRange[]
  nowMs: number
  maxTries?: number
  budgetMs?: number
  callTimeoutMs?: number
  /** 時計（テスト用）。 */
  clock?: () => number
}

class OutOfBudget extends Error {}
class NotACrash extends Error {
  constructor(readonly failure: Exclude<CallFailure, 'stopped'>) {
    super(failure)
  }
}

export async function evaluateSheet(env: CalcEnv, book: A1Book, opts: EvaluateOptions): Promise<SheetEvaluation> {
  if (!env.CALC) return { status: 'unavailable', reason: 'not_configured' }
  const clock = opts.clock ?? Date.now
  const deadline = clock() + (opts.budgetMs ?? CALC_BUDGET_MS)
  const maxTries = opts.maxTries ?? CALC_MAX_TRIES
  const callTimeout = opts.callTimeoutMs ?? CALC_CALL_TIMEOUT_MS
  let tries = 0
  const results = new Map<A1Book, EvaluateOk>()

  /** 1回の試し。計算できたら true、止まったら false。止まるとは数えない失敗は、切り分けを止める。 */
  const tryBook = async (b: A1Book): Promise<boolean> => {
    const left = deadline - clock()
    if (left <= 0 || tries >= maxTries) throw new OutOfBudget()
    tries++
    const req: EvaluateRequest = {
      v: CALC_WIRE_VERSION,
      book: toWireBook(b),
      nowMs: opts.nowMs,
      ranges: [...opts.ranges],
    }
    const r = await callCalc(env, 'evaluate', req, Math.min(callTimeout, left))
    if (!r.ok) {
      if (r.failure === 'stopped') return false
      throw new NotACrash(r.failure)
    }
    const ok = readEvaluateOk(r.value, opts.ranges)
    if (!ok) return false
    results.set(b, ok)
    return true
  }

  const positionToCell = new Map<string, { id?: string; mark?: string }>()
  book.sheets.forEach((s, si) => {
    for (const c of s.cells) positionToCell.set(cellPos(si, c.row, c.col), { id: c.id, mark: c.mark })
  })
  const known = opts.marks ? knownCrashPositions(book, opts.marks) : []
  const knownSet = new Set(known)

  try {
    // 切り分けは `maxTries` を自分で数える（上の tryBook）。findCrashingCells の上限は、それより大きくして使わない。
    const search = await findCrashingCells(book, tryBook, { known, maxTries: Number.MAX_SAFE_INTEGER })
    if (search.gaveUp) return { status: 'gave_up', tries }
    const excluded = new Set(search.excluded)
    // 確かめ（印の候補にするか）: 今回見つけたセルだけを式として残し、ほかの式を全部外した形で、**続けて2回**止まるか
    // （レビュー 1往復めの1）。ほかの式（CPU の上限の際で、通る回と止まる回がある重い式など）や、一時の落ち（混んだ時の時間切れ、
    // 呼び出しの例外）で、良い式に消えない印を付けないため。1回でも通れば、印の候補にしない（この読み取りでは外したまま。
    // 次の読み取りで、もう一度計算する）。時間か回数が尽きたら、残りは印の候補にしない。
    const allFormulas: string[] = []
    book.sheets.forEach((s, si) => {
      for (const c of s.cells) if (c.input.startsWith('=')) allFormulas.push(cellPos(si, c.row, c.col))
    })
    const confirmed: string[] = []
    confirm: for (const p of search.excluded) {
      if (knownSet.has(p)) continue
      const solo = excludeCells(book, new Set(allFormulas.filter((q) => q !== p)))
      for (let k = 0; k < CONFIRM_STOPS; k++) {
        try {
          if (await tryBook(solo)) continue confirm
        } catch (e) {
          if (e instanceof OutOfBudget) break confirm
          throw e
        }
      }
      confirmed.push(p)
    }
    let final = [...results.entries()].find(([b]) => sameExcluded(b, book, excluded))?.[1]
    if (!final) {
      const b = excludeCells(book, excluded)
      if (!(await tryBook(b))) return { status: 'gave_up', tries }
      final = results.get(b)
    }
    if (!final) return { status: 'gave_up', tries }
    const ids = (ps: Iterable<string>) => [...ps].map((p) => positionToCell.get(p)?.id).filter((x): x is string => !!x)
    return {
      status: 'ok',
      evaluatedAt: final.evaluatedAt,
      ranges: final.ranges,
      excluded: ids(excluded),
      newMarks: confirmed
        .filter((p) => excluded.has(p))
        .map((p) => positionToCell.get(p))
        .filter((c): c is { id: string; mark: string } => !!c?.id && !!c.mark)
        .map((c) => ({ cell: c.id, mark: c.mark })),
      tries,
      unbounded: final.unbounded,
      nameMismatch: final.nameMismatch,
    }
  } catch (e) {
    if (e instanceof OutOfBudget) return { status: 'gave_up', tries }
    if (e instanceof NotACrash) return { status: 'unavailable', reason: e.failure }
    throw e
  }
}

/** b が、book から excluded だけを外した形か（外した式のセルが同じ）。 */
function sameExcluded(b: A1Book, book: A1Book, excluded: ReadonlySet<string>): boolean {
  for (let si = 0; si < book.sheets.length; si++) {
    const orig = book.sheets[si].cells
    const cur = b.sheets[si]?.cells
    if (!cur || cur.length !== orig.length) return false
    for (let i = 0; i < orig.length; i++) {
      const c = orig[i]
      if (!c.input.startsWith('=')) continue
      const out = excluded.has(cellPos(si, c.row, c.col))
      if (out !== !cur[i].input.startsWith('=')) return false
    }
  }
  return true
}

// ---------------------------------------------------------------- 式の検査

/** 検査の答えの `detail` の字数の上限（計算の Worker の core.ts と同じ）。 */
const CHECK_DETAIL_CHARS = 500

export type FormulaCheckAnswer =
  | { status: 'ok'; results: CheckResult[] }
  | { status: 'unavailable'; reason: CallFailure }

/** 式の検査の2つめと3つめ（S9）。エージェントの書き込みの前に呼ぶ（TS-3）。使えないときは `unavailable`（呼ぶ側が決める）。 */
export async function checkFormulas(
  env: CalcEnv,
  sheets: CheckRequest['sheets'],
  formulas: readonly CheckFormula[],
  timeoutMs = CALC_CALL_TIMEOUT_MS,
): Promise<FormulaCheckAnswer> {
  const req: CheckRequest = { v: CALC_WIRE_VERSION, sheets: [...sheets], formulas: [...formulas] }
  const r = await callCalc(env, 'check', req, timeoutMs)
  if (!r.ok) return { status: 'unavailable', reason: r.failure }
  const results = r.value.results
  if (!Array.isArray(results) || results.length !== formulas.length) return { status: 'unavailable', reason: 'stopped' }
  const codes = new Set(['first_check', 'illegal_token', 'changed'])
  for (const x of results as unknown[]) {
    const o = x as { ok?: unknown; problems?: unknown } | null
    if (!o || (o.ok !== true && o.ok !== false)) return { status: 'unavailable', reason: 'stopped' }
    if (o.ok === false) {
      if (!Array.isArray(o.problems) || o.problems.length === 0) return { status: 'unavailable', reason: 'stopped' }
      for (const p of o.problems as { code?: unknown; detail?: unknown }[]) {
        if (!p || !codes.has(p.code as string)) return { status: 'unavailable', reason: 'stopped' }
        if (p.detail !== undefined && (typeof p.detail !== 'string' || p.detail.length > CHECK_DETAIL_CHARS))
          return { status: 'unavailable', reason: 'stopped' }
      }
    }
  }
  return { status: 'ok', results: results as CheckResult[] }
}
