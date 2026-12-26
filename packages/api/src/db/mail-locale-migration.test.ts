import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// drizzle/0017_mail_locale.sql（SPEC_i18n_v01 5章・10章 TI-5「移行の前後で、送り待ちの行が残る」）。
// 0016 までの形に、送り待ち・送り中・送った行を入れ（test/fixtures/baseline-rows.sql）、0017 を当てて比べる。

const DRIZZLE_DIR = join(import.meta.dir, '../../drizzle')
const files = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
const MIGRATION = '0017_mail_locale.sql'

function apply(db: Database, names: readonly string[]) {
  for (const name of names) {
    const text = readFileSync(join(DRIZZLE_DIR, name), 'utf8')
    db.transaction(() => {
      for (const s of text.split('--> statement-breakpoint').map((x) => x.trim())) if (s) db.run(s)
    })()
  }
}

const rows = (db: Database) => db.query('SELECT * FROM "mail_outbox" ORDER BY "id"').all() as Record<string, unknown>[]

test('rows waiting to send (and all other rows) survive the migration unchanged; the new column is empty', () => {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON')
  apply(
    db,
    files.filter((f) => f < MIGRATION),
  )
  db.run(readFileSync(join(import.meta.dir, '../../test/fixtures/baseline-rows.sql'), 'utf8'))
  const before = rows(db)
  expect(before.some((r) => r.status === 'pending')).toBe(true)
  apply(db, [MIGRATION])
  const after = rows(db)
  expect(after.map(({ locale_v2, ...rest }) => rest)).toEqual(before)
  expect(after.every((r) => r.locale_v2 === null)).toBe(true)

  // 前の版のコードの INSERT（新しい列を知らない）は、そのまま入る。新しいコードは、新しい列に 10 の言語を入れられる。
  db.run(`INSERT INTO mail_outbox (id, org_id, purpose, template, category, locale, recipient_email, recipient_email_hash,
    actor_user_id, check_user_id, check_action, link_path, dedupe_key, priority, status, attempts, next_attempt_at, created_at)
    VALUES ('mo-old','o-inst','invite','invite.org','invite','ja','x@example.test','${'c'.repeat(64)}','u-owner','u-owner',
    'org.members.manage','/invite','invite:old',0,'pending',0,1,1)`)
  db.run(`INSERT INTO mail_outbox (id, org_id, purpose, template, category, locale, locale_v2, recipient_email,
    recipient_email_hash, actor_user_id, check_user_id, check_action, link_path, dedupe_key, priority, status, attempts,
    next_attempt_at, created_at)
    VALUES ('mo-new','o-inst','invite','invite.org','invite','en','zh-Hant','y@example.test','${'d'.repeat(64)}','u-owner',
    'u-owner','org.members.manage','/invite','invite:new',0,'pending',0,1,1)`)
  expect(
    db.query(`SELECT locale, locale_v2 FROM mail_outbox WHERE id IN ('mo-old','mo-new') ORDER BY id`).all(),
  ).toEqual([
    { locale: 'en', locale_v2: 'zh-Hant' },
    { locale: 'ja', locale_v2: null },
  ])
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
})

test('people who were here before get Japanese mail when they had no mail language (the old default); others keep theirs', () => {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON')
  apply(
    db,
    files.filter((f) => f < MIGRATION),
  )
  db.run(readFileSync(join(import.meta.dir, '../../test/fixtures/baseline-rows.sql'), 'utf8'))
  const ids = (db.query('SELECT "id" FROM "users" ORDER BY "id"').all() as { id: string }[]).map((r) => r.id)
  expect(ids.length).toBeGreaterThanOrEqual(2)
  const [a, b, ...rest] = ids
  db.run(`UPDATE "users" SET "preferences" = '{"mailLocale":"en","theme":"dark"}' WHERE "id" = ?`, [a as string])
  db.run(`UPDATE "users" SET "preferences" = '{"theme":"light"}' WHERE "id" = ?`, [b as string])
  for (const id of rest) db.run(`UPDATE "users" SET "preferences" = NULL WHERE "id" = ?`, [id])
  apply(db, [MIGRATION])
  const prefs = (id: string) =>
    JSON.parse((db.query('SELECT "preferences" AS p FROM "users" WHERE "id" = ?').get(id) as { p: string }).p)
  expect(prefs(a as string)).toEqual({ mailLocale: 'en', theme: 'dark' })
  expect(prefs(b as string)).toEqual({ mailLocale: 'ja', theme: 'light' })
  for (const id of rest) expect(prefs(id)).toEqual({ mailLocale: 'ja' })
})
