// 台帳が使う、D1 の小さな道具。D1 の束ねは `primaryOnly(env.DB)` で包んだもの（主のデータベースだけを読む。
// db/client.ts の決まり）を受け取る。Drizzle を通さないのは、台帳の文が「1文で決める」条件つきの UPDATE・
// INSERT … SELECT と RETURNING でできていて、文そのものを見せたほうが確かめやすいため（試作D と同じ）。
//
// 変えた行の数は、D1 の `meta.changes` に頼らず、`RETURNING` の行の数で数える（D1 でも、テストの SQLite でも
// 同じに数えられるため）。

/** D1 の束ねのうち、ここで使う部分。 */
export type D1Like = Pick<D1Database, 'prepare' | 'batch'>

export interface Statement {
  sql: string
  params: unknown[]
}

export interface Sql {
  /** 1つの文。行を返す（UPDATE・DELETE は RETURNING の行）。 */
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>
  /** 1つの取引（D1 の batch）。文ごとの行（RETURNING の行）を返す。途中で失敗したら、全部が戻る。 */
  batch(statements: Statement[]): Promise<Record<string, unknown>[][]>
}

export function sqlOf(d1: D1Like): Sql {
  const prepare = (s: Statement) => d1.prepare(s.sql).bind(...s.params)
  return {
    async all<T>(sql: string, ...params: unknown[]): Promise<T[]> {
      const result = await prepare({ sql, params }).all<T>()
      return result.results ?? []
    },
    async batch(statements: Statement[]) {
      if (statements.length === 0) return []
      const results = await d1.batch<Record<string, unknown>>(statements.map(prepare))
      return results.map((r) => r.results ?? [])
    },
  }
}
