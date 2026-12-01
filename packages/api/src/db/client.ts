import { drizzle } from 'drizzle-orm/d1'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import type { ErrorHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { API_STATUS, apiError } from '@app/shared'
import type { AppEnv } from '../types'

// D1 のつなぎ。**D1 を開くのは、このファイルだけ**（client.test.ts が、ほかの場所で開いていないことを見張る）。
//
// 読み取りの複製（read replication）は使わない（SPEC 5.1）。複製は、取り消しや共有の変更の前の値を返しうる。
// 権限・共有・失効の判定が古い値を読む道を、コードに残さない:
//
//   - D1 の複製は、Sessions API（`withSession()`）を使ったときだけ読まれる。使わなければ、問い合わせは全部、
//     主のデータベースで動く（Cloudflare の公式の資料: "To use read replication, you must use the D1
//     Sessions API, otherwise all queries will continue to be executed only by the primary database."
//     https://developers.cloudflare.com/d1/best-practices/read-replication/ 2026-11-24 に確かめた）。
//   - `withSession('first-primary')` でも足りない。主に行くと決まっているのは、セッションの最初の問い合わせ
//     だけで、2つ目からは複製に行きうる（同じ資料と、試作D の3回目のレビュー）。
//   - だから、ここでは `withSession()` を1度も呼ばない。束ね（`env.DB`）を、時間切れの守りで包むだけ。
//     包んだものの `withSession` は、呼ぶと例外になる。
//
// Glance の元の作り（ブラウザーと印をやり取りして、複製から読む）は外した。

/** D1 calls normally finish in well under a second. During Cloudflare-side D1 incidents a call
 *  hangs ~20-30s and then fails "Network connection lost". Failing the call at this deadline (mapped
 *  to 503 by onError) turns that into a fast error. Carried over from Glance. */
export const D1_DEADLINE_MS = 8000

export class D1DeadlineError extends Error {}

/** 複製を読む道（Sessions API）を開こうとした。 */
export class D1ReplicaReadError extends Error {
  constructor() {
    super('D1 sessions are not used here: every query runs on the primary database (SPEC 5.1)')
  }
}

function deadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new D1DeadlineError(`D1 call exceeded ${ms}ms`)), ms)
  })
  // null を渡さない形にしてある: Node の型（クラウド版が読む外のライブラリの型が連れてくる）とも合う。
  return Promise.race([p, expired]).finally(() => {
    if (timer !== null) clearTimeout(timer)
  })
}

// D1 の失敗の見分け（fix 43。SPEC 6.1「D1・通信の失敗は 503。制約の違反などプログラムの誤りは 500」）。
//
// D1 の失敗は、どれも `D1_ERROR` で始まる文で来る。そのうち、**プログラムの誤り**（制約の違反、SQL の書き間違い、
// 型の食い違い、無い列）は、やり直しても直らないので 500 のまま。それ以外の `D1_ERROR` と、通信の失敗は 503
// （少し待てば通りうる）。Cloudflare の公式の資料（2026-11-25 に確かめた）:
//   - 失敗の一覧と、やり直してよい文: https://developers.cloudflare.com/d1/observability/debug-d1/
//     （"Network connection lost."、"… storage caused object to be reset."、"D1 DB reset because its code was
//     updated."、"D1 DB is overloaded. …"、"Replica disconnected from primary."、"Cannot resolve D1 DB due to
//     transient issue on remote node." など。`D1_TYPE_ERROR`・`D1_COLUMN_NOTFOUND`・`D1_EXEC_ERROR` は誤り）
//   - やり直しの例の判定: https://developers.cloudflare.com/d1/best-practices/retry-queries/
// 制約の違反の文は資料に無いので、SQLite の文（"… constraint failed"、`SQLITE_CONSTRAINT`）で見る。
//
// **大きさの上限**（fix 57）も、やり直しでは直らないので 500 の側。資料の文: "Exceeded maximum DB size."、
// "Your account has exceeded D1's maximum account storage limit, …"、"D1 query result exceeded the maximum response
// size limit of 50 MB"（同じ debug-d1 の資料。2026-11-25 に確かめた。どれも「やり直す」とは書かれていない）。
// 1つの文字・BLOB・行の上限（2 MB。https://developers.cloudflare.com/d1/platform/limits/ ）を越えたときの D1 の文は
// 資料に無いので、SQLite の文（"string or blob too big"、`SQLITE_TOOBIG`）と、満杯（"database or disk is full"、
// `SQLITE_FULL`）で見る。
// Drizzle は D1 の失敗を DrizzleQueryError（文に SQL と値を含む）で包むので、その文は見ずに、原因（cause）をたどる。

/** やり直しても直らない（プログラムの誤り）。500 のまま。 */
const PROGRAM_ERROR =
  /constraint failed|SQLITE_CONSTRAINT|SQLITE_MISMATCH|SQLITE_AUTH|syntax error|no such (table|column|function)|D1_TYPE_ERROR|D1_COLUMN_NOTFOUND|D1_EXEC_ERROR|too many SQL variables|datatype mismatch|string or blob too big|SQLITE_TOOBIG|database or disk is full|SQLITE_FULL|Exceeded maximum DB size|maximum account storage limit|maximum response size limit/i
/** D1 の失敗・通信の失敗（待てば通りうる）。503。 */
const D1_UNAVAILABLE =
  /D1_ERROR|Network connection lost|storage caused object to be reset|reset because its code was updated|D1 DB is overloaded|Replica disconnected from primary|transient issue on remote node|client disconnected/i

/** 失敗の種類: `deadline`（時間切れ）、`unavailable`（D1・通信の失敗）、`program`（それ以外）。 */
export function classifyDbError(err: unknown): 'deadline' | 'unavailable' | 'program' {
  let unavailable = false
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (e instanceof D1DeadlineError) return 'deadline'
    // DrizzleQueryError の文は SQL と値（利用者の文字）を含むので、見ない。
    if (e.name === 'DrizzleQueryError') continue
    if (PROGRAM_ERROR.test(e.message)) return 'program'
    if (D1_UNAVAILABLE.test(e.message)) unavailable = true
  }
  return unavailable ? 'unavailable' : 'program'
}

/** Hono's default handler, plus a 503 for a D1 deadline and for a D1 / connection failure (fix 43).
 *  Drizzle rethrows driver errors wrapped in DrizzleQueryError, so the cause chain is walked. */
export const onError: ErrorHandler = (err, c) => {
  const kind = classifyDbError(err)
  if (kind === 'deadline')
    return c.json(
      apiError('database_unavailable', 'The database did not answer in time.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  if (kind === 'unavailable') {
    console.error('database unavailable:', err instanceof Error ? err.name : typeof err)
    return c.json(
      apiError('database_unavailable', 'The database could not be reached.', 'Try again in a moment.'),
      API_STATUS.unavailable,
    )
  }
  if (err instanceof HTTPException) return err.getResponse()
  // Log the error class only: messages can carry document text, emails or tokens (SPEC 6.1).
  console.error('unhandled error:', err instanceof Error ? err.name : typeof err)
  return c.json(apiError('internal_error', 'Something went wrong on the server.', 'Try again in a moment.'), 500)
}

// batch() must receive the native statements, so each wrapper remembers the one it wraps.
const unwrapped = new WeakMap<object, D1PreparedStatement>()

/** D1 への呼び出し（1つの文、または1つの batch）ごとに呼ばれる。外へ出す要求の数を数えるため（fix 3）。 */
export type D1CallMeter = () => void

function deadlineStatement(stmt: D1PreparedStatement, ms: number, meter?: D1CallMeter): D1PreparedStatement {
  const call = <T>(run: () => Promise<T>) => {
    meter?.()
    return deadline(run(), ms)
  }
  const wrapped = {
    bind: (...values: unknown[]) => deadlineStatement(stmt.bind(...values), ms, meter),
    first: (column?: string) => call(() => (column === undefined ? stmt.first() : stmt.first(column))),
    all: () => call(() => stmt.all()),
    run: () => call(() => stmt.run()),
    raw: (options?: { columnNames?: boolean }) => call(() => stmt.raw(options as { columnNames: true })),
  } as unknown as D1PreparedStatement
  unwrapped.set(wrapped, stmt)
  return wrapped
}

/** D1 の束ねのうち、ここで使う部分（問い合わせと、まとめての問い合わせ）。 */
type D1Queryable = Pick<D1Database, 'prepare' | 'batch'>

/**
 * 束ねを、時間切れの守りで包む。**主のデータベースにしか行かない**: `withSession` は呼ばず、包んだものの
 * `withSession` は例外にする（複製を読む道を、ここから先に渡さない）。
 */
export function primaryOnly(binding: D1Queryable, ms = D1_DEADLINE_MS, meter?: D1CallMeter): D1Database {
  const refuse = () => {
    throw new D1ReplicaReadError()
  }
  return {
    prepare: (query: string) => deadlineStatement(binding.prepare(query), ms, meter),
    batch: <T>(statements: D1PreparedStatement[]) => {
      meter?.()
      return deadline(binding.batch<T>(statements.map((s) => unwrapped.get(s) ?? s)), ms)
    },
    withSession: refuse,
    // drizzle は呼ばない。使う所が出たら、ここで時間切れの守りを付けてから開ける。
    exec: () => {
      throw new Error('D1 exec is not available through this client')
    },
    dump: () => {
      throw new Error('D1 dump is not available through this client')
    },
  } as unknown as D1Database
}

/**
 * Drizzle のクライアント（主のデータベースだけを読む）。Hono の外（部屋、OAuth の層、定期実行）で D1 を
 * 使うときは、これを呼ぶ。`drizzle(env.DB)` を自分で書かない。
 * D1 の束ねは要求ごとのものなので、クライアントを要求をまたいで覚えておかない。
 */
export function primaryDb(binding: D1Queryable, ms = D1_DEADLINE_MS, meter?: D1CallMeter): DrizzleD1Database {
  return drizzle(primaryOnly(binding, ms, meter))
}

/** 要求ごとの Drizzle のクライアントを `c.get('db')` に付ける。経路のファイルは、これを読む。 */
export const withDb = createMiddleware<AppEnv>(async (c, next) => {
  c.set('db', primaryDb(c.env.DB))
  await next()
})
