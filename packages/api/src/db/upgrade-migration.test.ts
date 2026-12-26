import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { type DbPicture, picture, type RunSql } from '../test/kinds-migration'
import { fixtureStatements, insertTable, upgradeDifferences } from '../test/upgrade-check'

// 上げる手順の見張り（TO-5。SPEC v08 の 8.3 と 8.4 の TO-5、12章「上げる手順」）を、bun の SQLite で確かめる。
// 基準の版（drizzle/released.json）までの移行を当て、その形の見本の行（test/fixtures/baseline-rows.sql）を入れ、基準より後の
// 移行を全部当てて、前後を比べる。**同じ確かめを本物の手元の D1 でも回す**（test/workerd/upgrade-migration.test.ts）。
// 前の版の**コード**で読める・書けるかは、前の版の木で前の版のテストを回す `bun run check:upgrade` が見る（ここでは見ない）。

const DRIZZLE_DIR = join(import.meta.dir, '../../drizzle')
const FIXTURE = join(import.meta.dir, '../../test/fixtures/baseline-rows.sql')
const released = JSON.parse(readFileSync(join(DRIZZLE_DIR, 'released.json'), 'utf8')) as {
  baseline: { lastMigration: string }
  migrations: Record<string, string>
}
const files = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
const baselineFiles = files.filter((f) => f <= released.baseline.lastMigration)
const newerFiles = files.filter((f) => f > released.baseline.lastMigration)
const fixtureText = readFileSync(FIXTURE, 'utf8')

type Migration = { name: string; text: string }
const fromDisk = (name: string): Migration => ({ name, text: readFileSync(join(DRIZZLE_DIR, name), 'utf8') })
const statementsOf = (m: Migration) =>
  m.text
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)

const runner =
  (db: Database): RunSql =>
  async (statements) =>
    statements.map((s) => db.query(s).all() as Record<string, unknown>[])

function apply(db: Database, migrations: readonly Migration[]) {
  // D1 の `migrations apply` と同じく、1つの移行を1つのまとまりで当てる。
  for (const m of migrations)
    db.transaction(() => {
      for (const s of statementsOf(m)) db.run(s)
    })()
}

function fresh(migrations: readonly Migration[]): Database {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON')
  apply(db, migrations)
  return db
}

/** 基準の版の形に見本を入れ、`newer` を当てて、前後の写しを撮る。 */
async function upgrade(newer: readonly Migration[]): Promise<{ before: DbPicture; after: DbPicture; db: Database }> {
  const db = fresh(baselineFiles.map(fromDisk))
  db.run(fixtureText)
  const before = await picture(runner(db))
  apply(db, newer)
  const after = await picture(runner(db))
  return { before, after, db }
}

/** 前の版のコードの INSERT（見本の文。前からある列だけを名指し）を、`newer` を当てた空のデータベースに入れる。断られた文の表。 */
function oldInsertsRefused(newer: readonly Migration[]): { table: string | null; error: string }[] {
  const db = fresh([...baselineFiles.map(fromDisk), ...newer])
  const refused: { table: string | null; error: string }[] = []
  for (const s of fixtureStatements(fixtureText)) {
    try {
      db.run(s)
    } catch (e) {
      refused.push({ table: insertTable(s), error: String((e as Error).message) })
    }
  }
  return refused
}

const newerOnDisk = () => newerFiles.map(fromDisk)

describe('TO-5: the baseline sample data', () => {
  test('released.json lists exactly the migrations up to its lastMigration', () => {
    expect(Object.keys(released.migrations).sort()).toEqual(baselineFiles)
  })

  test('the sample fills every table of the baseline shape (30 at 0016, 1.0.0), one row or more each', async () => {
    const { before } = await upgrade([])
    expect(before.tables.length).toBeGreaterThanOrEqual(30)
    expect(Object.entries(before.counts).filter(([, n]) => n === 0)).toEqual([])
    expect(before.foreignKeyCheck).toEqual([])
  })

  test('every INSERT names its columns (the shape old code writes); one INSERT per table', () => {
    const statements = fixtureStatements(fixtureText)
    const tables = statements.map(insertTable)
    expect(tables.every((t) => t !== null)).toBe(true)
    expect(new Set(tables).size).toBe(tables.length)
    for (const s of statements) expect(s).toMatch(/^INSERT INTO \w+ \([\w, ]+\) VALUES/)
  })
})

describe('TO-5: the migrations after the baseline, on bun SQLite', () => {
  test(`applying them keeps every row, column value, foreign key and trigger of the baseline (newer: ${newerFiles.join(', ') || 'none yet'})`, async () => {
    const { before, after } = await upgrade(newerOnDisk())
    expect(upgradeDifferences(before, after)).toEqual([])
  })

  test('the old code’s INSERT shape still goes in after them (every table)', () => {
    expect(oldInsertsRefused(newerOnDisk())).toEqual([])
  })
})

// 見張りが見えているか（作り物の移行で）。`9990_` の番号はここだけ（ファイルには書かない）。
describe('TO-5: the watcher is not blind (made-up migrations)', () => {
  const additive: Migration = {
    name: '9990_additive.sql',
    text: "ALTER TABLE `artifacts` ADD `extra` text DEFAULT 'x' NOT NULL;--> statement-breakpoint\nCREATE TABLE `things` (`id` text PRIMARY KEY NOT NULL, `artifact_id` text NOT NULL REFERENCES `artifacts`(`id`) ON DELETE cascade);--> statement-breakpoint\nCREATE INDEX `artifacts_extra` ON `artifacts` (`extra`);",
  }

  test('an additive migration (a column with a default, a new table, an index) passes', async () => {
    const { before, after } = await upgrade([additive])
    expect(upgradeDifferences(before, after)).toEqual([])
    expect(oldInsertsRefused([additive])).toEqual([])
  })

  test('a drizzle-kit style rebuild of artifacts is caught: child rows are gone through CASCADE', async () => {
    // drizzle-kit が CHECK を変えるときに出す形（PRAGMA foreign_keys=OFF は D1 で効かないので、ここでも外部キーは ON のまま）。
    const ddl = (
      fresh(baselineFiles.map(fromDisk))
        .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'artifacts'")
        .get() as { sql: string }
    ).sql
      .replace(/^CREATE TABLE [`"]?artifacts[`"]?/, 'CREATE TABLE `__new_artifacts`')
      .replaceAll('"artifacts".', '')
    const rebuild: Migration = {
      name: '9990_rebuild.sql',
      text: [
        ddl,
        'INSERT INTO `__new_artifacts` SELECT * FROM `artifacts`',
        'DROP TABLE `artifacts`',
        'ALTER TABLE `__new_artifacts` RENAME TO `artifacts`',
      ].join(';--> statement-breakpoint\n'),
    }
    const { before, after } = await upgrade([rebuild])
    const diff = upgradeDifferences(before, after)
    expect(diff).toContain('表 versions の行の数が変わった（6 → 0）')
    expect(diff).toContain('引き金 artifacts_kind_fixed が無くなった')
  })

  test('dropping a column the old code reads is caught', async () => {
    const drop: Migration = { name: '9990_drop.sql', text: 'ALTER TABLE `artifacts` DROP COLUMN `page_width`' }
    const { before, after } = await upgrade([drop])
    expect(upgradeDifferences(before, after)).toContain('表 artifacts の列が無くなった: page_width')
  })

  test('a migration that refuses the old code’s INSERT shape is caught (a trigger that needs a new column)', () => {
    const strict: Migration = {
      name: '9990_strict.sql',
      text: "ALTER TABLE `shares` ADD `scope` text;--> statement-breakpoint\nCREATE TRIGGER `shares_scope_needed` BEFORE INSERT ON `shares` WHEN NEW.`scope` IS NULL BEGIN SELECT RAISE(ABORT, 'scope needed'); END;",
    }
    expect(oldInsertsRefused([strict])).toEqual([{ table: 'shares', error: expect.stringContaining('scope needed') }])
  })

  test('an UPDATE that rewrites old values is caught', async () => {
    const rewrite: Migration = { name: '9990_rewrite.sql', text: "UPDATE `orgs` SET `name` = 'renamed'" }
    const { before, after } = await upgrade([rewrite])
    expect(upgradeDifferences(before, after)).toContain('表 orgs の前からある列の値が変わった')
  })

  test('the one allowed fill (an empty mail language becomes "ja", 0017) is narrow: other values or keys are caught', async () => {
    const fill = (
      name: string,
      value: string,
      where = "json_extract(`preferences`, '$.mailLocale') IS NULL",
    ): Migration => ({
      name,
      text: `UPDATE \`users\` SET \`preferences\` = json_set(coalesce(\`preferences\`, '{}'), ${value}) WHERE ${where}`,
    })
    const ok = await upgrade([fill('9990_ja.sql', "'$.mailLocale', 'ja'")])
    expect(upgradeDifferences(ok.before, ok.after)).toEqual([])
    for (const m of [
      fill('9990_en.sql', "'$.mailLocale', 'en'"),
      fill('9990_other.sql', "'$.theme', 'dark'"),
      fill('9990_both.sql', "'$.mailLocale', 'ja', '$.theme', 'dark'"),
    ]) {
      const { before, after } = await upgrade([m])
      expect(upgradeDifferences(before, after)).toContain('表 users の前からある列の値が変わった')
    }
  })
})
