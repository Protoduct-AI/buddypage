// 上げる前と後のデータベースを比べる道具（TO-5。SPEC v08 の 8.3、2a 章 X10）。bun の SQLite（src/db/upgrade-migration.test.ts）と、
// 本物の手元の D1（test/workerd/upgrade-migration.test.ts）が、同じ比べ方を使う。本体のコードからは読まない（テストだけ）。
//
// 決まり（基準の版より後の移行の全部に当てる）:
//   - 基準の版の表は、全部残る。行の数も、前からある列の値も、1つも変わらない（足した列は除いて比べる）。
//   - 基準の版の表の外部キーは、前と同じ。`PRAGMA foreign_key_check` は空。引き金は減らない。
//   - 基準の版の形の INSERT（前の版のコードと同じく、前からある列だけを名指し）が、移行の後のデータベースにそのまま入る。

import type { DbPicture } from './kinds-migration'

/** 前の写しにある列だけを残す（足した列を除く）。 */
function oldColumnsOnly(
  after: Record<string, unknown>[],
  before: Record<string, unknown>[],
): Record<string, unknown>[] {
  const keys = before[0] ? Object.keys(before[0]) : []
  return after.map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])))
}

/** 前と後の写しの食い違い（無ければ空）。人に読める文で返す。 */
export function upgradeDifferences(before: DbPicture, after: DbPicture): string[] {
  const out: string[] = []
  for (const t of before.tables) {
    if (!after.tables.includes(t)) {
      out.push(`表 ${t} が無くなった`)
      continue
    }
    if (after.counts[t] !== before.counts[t])
      out.push(`表 ${t} の行の数が変わった（${before.counts[t]} → ${after.counts[t]}）`)
    const b = before.rows[t] ?? []
    const a = oldColumnsOnly(after.rows[t] ?? [], b)
    const missingCols = b[0]
      ? Object.keys(b[0]).filter((k) => after.rows[t]?.[0] && !(k in (after.rows[t]?.[0] ?? {})))
      : []
    if (missingCols.length) out.push(`表 ${t} の列が無くなった: ${missingCols.join(', ')}`)
    else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`表 ${t} の前からある列の値が変わった`)
  }
  const fk = (p: DbPicture) =>
    p.foreignKeys.filter((f) => before.tables.includes(String(f.child))).map((f) => JSON.stringify(f))
  const fkBefore = fk(before)
  const fkAfter = new Set(fk(after))
  for (const f of fkBefore) if (!fkAfter.has(f)) out.push(`外部キーが変わった: ${f}`)
  if (after.foreignKeyCheck.length) out.push(`foreign_key_check が空でない（${after.foreignKeyCheck.length} 件）`)
  for (const t of before.triggers) if (!after.triggers.includes(t)) out.push(`引き金 ${t} が無くなった`)
  return out
}

/** 見本の SQL を、文ごとに分ける（`;` の行末で区切る。見本の値に `;\n` は無い前提）。 */
export function fixtureStatements(sqlText: string): string[] {
  return sqlText
    .split('\n')
    .filter((l) => !l.startsWith('--'))
    .join('\n')
    .split(/;\s*\n/)
    .map((s) => s.trim().replace(/;$/, ''))
    .filter(Boolean)
}

/** 見本の INSERT の表の名前。 */
export const insertTable = (statement: string) => /^INSERT INTO (\w+)/.exec(statement)?.[1] ?? null
