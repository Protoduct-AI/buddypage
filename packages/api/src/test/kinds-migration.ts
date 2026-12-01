// 移行 0007（種類の新しい列 kind_v2。TC-1）の前後を比べる道具。bun の SQLite（src/db/kinds-migration.test.ts）と、本物の手元の
// D1（test/workerd/kinds-migration.test.ts。`wrangler d1 execute --local`）が、同じ問い合わせと同じ比べ方を使う。
// 本体のコードからは読まない（テストだけ）。

/** 文を順に流し、文ごとの行を返す。断られたら例外（D1 では wrangler が失敗を返す）。 */
export type RunSql = (statements: readonly string[]) => Promise<Record<string, unknown>[][]>

export interface DbPicture {
  /** 表の名前（D1 の内部の表と、移行の記録の表は除く）。 */
  tables: string[]
  /** 表ごとの全部の行（主キーなどで並べた写し）。 */
  rows: Record<string, Record<string, unknown>[]>
  /** 表ごとの行の数。 */
  counts: Record<string, number>
  /** 全部の表の外部キー（`pragma_foreign_key_list`）。 */
  foreignKeys: Record<string, unknown>[]
  /** `PRAGMA foreign_key_check` の結果（空であるべき）。 */
  foreignKeyCheck: Record<string, unknown>[]
  /** 引き金の名前。 */
  triggers: string[]
}

const TABLES_SQL =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations' ORDER BY name"

const FOREIGN_KEYS_SQL = `SELECT m.name AS child, p."id" AS fk, p."seq" AS seq, p."table" AS parent, p."from" AS col, p."to" AS ref,
  p.on_update AS on_update, p.on_delete AS on_delete
  FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) p
  WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND m.name <> 'd1_migrations'
  ORDER BY child, fk, seq`

/** 今のデータベースの写しを撮る（読むだけ）。 */
export async function picture(run: RunSql): Promise<DbPicture> {
  const [tableRows] = await run([TABLES_SQL])
  const tables = (tableRows ?? []).map((r) => String(r.name))
  // 並びを決めるため、全部の列で並べる（ROWID の無い表もあるので、列の番号で ORDER BY）。
  // D1 は UNION の数に上限があるので、1つの JOIN で数える。
  const [columnsPerTable] = await run([
    `SELECT m.name AS t, count(*) AS n FROM sqlite_master m JOIN pragma_table_info(m.name) p
      WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND m.name <> 'd1_migrations'
      GROUP BY m.name`,
  ])
  const width = new Map((columnsPerTable ?? []).map((r) => [String(r.t), Number(r.n)]))
  const order = (t: string) => Array.from({ length: width.get(t) ?? 1 }, (_, i) => String(i + 1)).join(', ')
  const results = await run([
    ...tables.map((t) => `SELECT * FROM "${t}" ORDER BY ${order(t)}`),
    FOREIGN_KEYS_SQL,
    'PRAGMA foreign_key_check',
    "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
  ])
  const rows: DbPicture['rows'] = {}
  const counts: DbPicture['counts'] = {}
  tables.forEach((t, i) => {
    rows[t] = results[i] ?? []
    counts[t] = rows[t].length
  })
  return {
    tables,
    rows,
    counts,
    foreignKeys: results[tables.length] ?? [],
    foreignKeyCheck: results[tables.length + 1] ?? [],
    triggers: (results[tables.length + 2] ?? []).map((r) => String(r.name)),
  }
}

/** 行から1つの列を除く（移行の後の artifacts から kind_v2 を除いて、前と比べる）。 */
export function without(rows: Record<string, unknown>[], column: string): Record<string, unknown>[] {
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== column)))
}

/** 古い列の値（sheet・slides は 'page'）。0007 の引き金と、schema.ts の `legacyKind` と同じ決まり。 */
export const legacyOf = (kind: unknown): unknown => (kind === 'sheet' || kind === 'slides' ? 'page' : kind)

/** SQL の注釈（`-- …` の行末まで）を除く。文字の中の `--` は、移行には無い前提（見張りのテストが使う）。 */
export function stripSqlComments(text: string): string {
  return text.replace(/--[^\n]*/g, '')
}

/** 移行が、表を作り直していないか（D1 では親の表を落とすと、子の行が CASCADE で消える。SPEC v07 3b 章 V1）。 */
export function rebuildStatements(sqlText: string): string[] {
  const body = stripSqlComments(sqlText)
  const found: string[] = []
  for (const [pattern, name] of [
    [/\bDROP\s+TABLE\b/i, 'DROP TABLE'],
    [/\bRENAME\b/i, 'RENAME'],
    [/\bPRAGMA\s+foreign_keys\b/i, 'PRAGMA foreign_keys'],
    [/\bDELETE\s+FROM\b/i, 'DELETE FROM'],
  ] as const) {
    if (pattern.test(body)) found.push(name)
  }
  return found
}
