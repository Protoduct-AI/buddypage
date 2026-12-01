import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type DbPicture, legacyOf, picture, type RunSql, without } from '../../src/test/kinds-migration'

// 移行 0007（種類の新しい列 kind_v2。TC-1、SPEC v07 3章の TC-1 と 3b 章の V1）を、**本物の手元の D1** で確かめる。
// bun の SQLite の同じ確かめは src/db/kinds-migration.test.ts。D1 は外部キーを切れず、PRAGMA の扱いも違うので、ここで回す。
//
// 1. 使い捨てのフォルダに、0006 までの移行だけを写した設定を作り、`wrangler d1 migrations apply --local` で当てる。
// 2. 全部の表に行を入れる（test/fixtures/pre-0007-rows.sql を `wrangler d1 execute --local --file`）。写しを撮る。
// 3. 0007 を写して、もう一度 `migrations apply`（本番と同じ道）。写しを撮って、前と比べる。
// 4. 2回目の apply、ファイルの流し直し、0007 の後に足す行、外部キーの効き目を確かめる。
//
// もう1つ（任意）: 環境の変数 `TC1_D1_DUMP` に、検証用の配置の D1 を書き出したファイル（`wrangler d1 export --remote`。
// 読むだけ）を渡すと、その写しを手元の D1 に入れて、同じ前後の比べ方を回す（中身は人のデータなので、リポジトリに置かない）。
// リモートには何も当てない。

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const DRIZZLE_DIR = join(API_DIR, 'drizzle')
const FIXTURE = join(API_DIR, 'test', 'fixtures', 'pre-0007-rows.sql')
const MIGRATION = '0007_kinds.sql'
const ENV = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' }

interface LocalD1 {
  dir: string
  apply(): { exitCode: number; output: string }
  file(path: string): { exitCode: number; output: string }
  run: RunSql
  /** 断られるはずの文。断られたら、その言葉を返す（通ってしまったら null）。 */
  refused(statement: string): Promise<string | null>
  addMigration(name: string): void
}

function localD1(label: string, migrations: readonly string[]): LocalD1 {
  const dir = mkdtempSync(join(tmpdir(), `app-tc1-${label}-`))
  mkdirSync(join(dir, 'migrations'))
  for (const name of migrations) copyFileSync(join(DRIZZLE_DIR, name), join(dir, 'migrations', name))
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: `tc1-${label}`,
      compatibility_date: '2026-11-01',
      d1_databases: [
        {
          binding: 'DB',
          database_name: `tc1-${label}`,
          database_id: '00000000-0000-0000-0000-000000000000',
          migrations_dir: 'migrations',
        },
      ],
    }),
  )
  const wrangler = (args: string[]) => {
    const proc = Bun.spawnSync([WRANGLER, 'd1', ...args, '--local', '--persist-to', join(dir, 'state')], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: ENV,
    })
    return { exitCode: proc.exitCode ?? 1, output: `${proc.stdout.toString()}\n${proc.stderr.toString()}` }
  }
  const execute = (statements: readonly string[]) =>
    wrangler(['execute', 'DB', '--json', '--command', statements.join(';\n')])
  return {
    dir,
    apply: () => wrangler(['migrations', 'apply', 'DB']),
    file: (path) => wrangler(['execute', 'DB', '--file', path]),
    async run(statements) {
      const out = execute(statements)
      if (out.exitCode !== 0) throw new Error(`d1 execute failed:\n${out.output}`)
      const parsed = JSON.parse(out.output.slice(out.output.indexOf('['), out.output.lastIndexOf(']') + 1)) as {
        results: Record<string, unknown>[]
      }[]
      if (parsed.length !== statements.length)
        throw new Error(`expected ${statements.length} results, got ${parsed.length}`)
      return parsed.map((r) => r.results)
    },
    async refused(statement) {
      const out = execute([statement])
      return out.exitCode === 0 ? null : out.output
    },
    addMigration(name) {
      copyFileSync(join(DRIZZLE_DIR, name), join(dir, 'migrations', name))
    },
  }
}

/** 0007 を手で戻す文（セルフホストの手順書 docs/self-host.md と同じ）。表は作り直さない（DROP COLUMN は表を落とさない）。 */
const ROLLBACK_0007 = [
  'DROP TRIGGER IF EXISTS `artifacts_kind_fixed`',
  'DROP TRIGGER IF EXISTS `artifacts_kind_pair_insert`',
  'DROP TRIGGER IF EXISTS `artifacts_kind_from_legacy`',
  'DROP TRIGGER IF EXISTS `artifacts_kind_pair_update`',
  'ALTER TABLE `artifacts` DROP COLUMN `kind_v2`',
  "DELETE FROM d1_migrations WHERE name = '0007_kinds.sql'",
] as const

const migrationsBefore = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql') && f < MIGRATION)
  .sort()

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

/** 前後の写しの比べ方（作り物の行でも、検証用の配置の写しでも同じ）。 */
function expectSameAfter0007(before: DbPicture, after: DbPicture) {
  expect(after.tables).toEqual(before.tables)
  expect(after.counts).toEqual(before.counts)
  for (const t of before.tables) {
    expect(t === 'artifacts' ? without(after.rows[t] ?? [], 'kind_v2') : after.rows[t]).toEqual(before.rows[t] ?? [])
  }
  for (const r of after.rows.artifacts ?? []) expect({ id: r.id, v2: r.kind_v2 }).toEqual({ id: r.id, v2: r.kind })
  const copied = (p: DbPicture) =>
    (p.rows.artifacts ?? []).map((r) => [r.id, r.copied_from_artifact_id, r.copied_from_version])
  expect(copied(after)).toEqual(copied(before))
  expect(after.foreignKeys).toEqual(before.foreignKeys)
  const toArtifacts = after.foreignKeys.filter((f) => f.parent === 'artifacts')
  expect(toArtifacts.filter((f) => f.on_delete === 'CASCADE')).toHaveLength(10)
  expect(toArtifacts.filter((f) => f.on_delete === 'SET NULL').map((f) => [f.child, f.col])).toEqual([
    ['artifacts', 'copied_from_artifact_id'],
  ])
  expect(after.foreignKeyCheck).toEqual([])
  for (const name of ['versions_no_update', 'audit_log_no_update']) expect(after.triggers).toContain(name)
}

describe('0007 on a real local D1 (workerd): before and after, with a row in every table', () => {
  let d1: LocalD1
  let before: DbPicture
  let after: DbPicture
  let applyOutput = ''

  beforeAll(async () => {
    d1 = localD1('fixture', migrationsBefore)
    dirs.push(d1.dir)
    const first = d1.apply()
    if (first.exitCode !== 0) throw new Error(`migrations apply (0000-0006) failed:\n${first.output}`)
    const seeded = d1.file(FIXTURE)
    if (seeded.exitCode !== 0) throw new Error(`seeding failed:\n${seeded.output}`)
    before = await picture(d1.run)
    d1.addMigration(MIGRATION)
    const second = d1.apply()
    applyOutput = second.output
    if (second.exitCode !== 0) throw new Error(`migrations apply (0007) failed:\n${second.output}`)
    after = await picture(d1.run)
  })

  test('`wrangler d1 migrations apply` applies 0007 (the path a self-hosted deploy takes)', () => {
    expect(applyOutput).toContain(MIGRATION)
    expect(applyOutput).not.toContain('0006_notices.sql')
  })

  test('the fixture filled every table (25) before the migration; foreign_key_check was empty', () => {
    expect(before.tables).toHaveLength(25)
    expect(Object.entries(before.counts).filter(([, n]) => n === 0)).toEqual([])
    expect(before.foreignKeyCheck).toEqual([])
  })

  test('same rows in every table; kind_v2 = kind; copied_from unchanged; foreign keys unchanged; foreign_key_check empty', () => {
    expectSameAfter0007(before, after)
    expect((after.rows.artifacts ?? []).map((r) => [r.id, r.kind_v2])).toEqual([
      ['a-board', 'board'],
      ['a-board-copy', 'board'],
      ['a-doc', 'doc'],
      ['a-doc-copy', 'doc'],
      ['a-page', 'page'],
      ['a-trash', 'doc'],
    ])
  })

  test("0001's triggers remain and refuse UPDATE on D1; 0007's three are there", async () => {
    expect(after.triggers).toEqual([
      'artifacts_kind_fixed',
      'artifacts_kind_from_legacy',
      'artifacts_kind_pair_insert',
      'artifacts_kind_pair_update',
      'audit_log_no_update',
      'versions_no_update',
    ])
    expect(await d1.refused("UPDATE versions SET rev = rev WHERE artifact_id = 'a-doc'")).toMatch(
      /versions are immutable/,
    )
    expect(await d1.refused("UPDATE audit_log SET action = action WHERE id = 'al-1'")).toMatch(
      /audit_log is append-only/,
    )
  })

  test('applying again does nothing; running the file again fails at its first statement and changes nothing', async () => {
    const again = d1.apply()
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain('No migrations to apply')
    const rerun = d1.file(join(DRIZZLE_DIR, MIGRATION))
    expect(rerun.exitCode).not.toBe(0)
    expect(rerun.output).toContain('duplicate column name: kind_v2')
    expect(await picture(d1.run)).toEqual(after)
  })

  test('after 0007: a sheet row keeps "page" in the old column; an old-style insert gets its kind; disagreeing rows are refused', async () => {
    const insert = (id: string, cols: Record<string, string>) =>
      `INSERT INTO artifacts (id, org_id, owner_id, title, created_at, updated_at, ${Object.keys(cols).join(', ')}) VALUES ('${id}', 'o-inst', 'u-owner', '${id}', 5000, 5000, ${Object.values(
        cols,
      )
        .map((v) => `'${v}'`)
        .join(', ')})`
    await d1.run([
      insert('n-sheet', { kind_v2: 'sheet', kind: String(legacyOf('sheet')) }),
      insert('n-slides', { kind_v2: 'slides', kind: 'page' }),
      insert('old-board', { kind: 'board' }),
    ])
    const [rows] = await d1.run([
      "SELECT id, kind, kind_v2 FROM artifacts WHERE id IN ('n-sheet', 'n-slides', 'old-board') ORDER BY id",
    ])
    expect(rows).toEqual([
      { id: 'n-sheet', kind: 'page', kind_v2: 'sheet' },
      { id: 'n-slides', kind: 'page', kind_v2: 'slides' },
      { id: 'old-board', kind: 'board', kind_v2: 'board' },
    ])
    expect(await d1.refused(insert('bad-1', { kind_v2: 'sheet', kind: 'doc' }))).toMatch(
      /artifacts\.kind must match kind_v2/,
    )
    expect(await d1.refused("UPDATE artifacts SET kind_v2 = 'sheet' WHERE id = 'a-doc'")).toMatch(
      /artifacts\.kind must match kind_v2|artifacts kind cannot change/,
    )
    // 種類は変えられない（2つの列を一緒に変えても）。
    expect(await d1.refused("UPDATE artifacts SET kind_v2 = 'sheet', kind = 'page' WHERE id = 'a-doc'")).toMatch(
      /artifacts kind cannot change/,
    )
    expect(await d1.refused("UPDATE artifacts SET kind_v2 = 'doc', kind = 'doc' WHERE id = 'a-board'")).toMatch(
      /artifacts kind cannot change/,
    )
    // 0007 の UPDATE だけを流し直しても、sheet は sheet のまま（古い列の 'page' で上書きしない）。
    await d1.run([
      "UPDATE `artifacts` SET `kind_v2` = `kind` WHERE `kind_v2` <> `kind` AND `kind_v2` NOT IN ('sheet', 'slides')",
    ])
    const [still] = await d1.run(["SELECT kind_v2 FROM artifacts WHERE id = 'n-sheet'"])
    expect(still).toEqual([{ kind_v2: 'sheet' }])
  })

  test('the foreign keys still act on D1: deleting an artifact cascades to its children and clears the copies', async () => {
    await d1.run([
      "DELETE FROM artifacts WHERE id IN ('a-trash', 'a-board-copy')",
      "DELETE FROM artifacts WHERE id = 'a-doc'",
    ])
    const [versions, copy, comments, check] = await d1.run([
      "SELECT count(*) AS n FROM versions WHERE artifact_id IN ('a-doc', 'a-board-copy')",
      "SELECT copied_from_artifact_id AS c FROM artifacts WHERE id = 'a-doc-copy'",
      "SELECT count(*) AS n FROM comments WHERE thread_id = 't-1'",
      'PRAGMA foreign_key_check',
    ])
    expect(versions).toEqual([{ n: 0 }])
    expect(copy).toEqual([{ c: null }])
    expect(comments).toEqual([{ n: 0 }])
    expect(check).toEqual([])
  })
})

/**
 * `wrangler d1 export` は、表を名前の順に「作る → 行を入れる」と並べる。親の表より先に子の行が来ると、手元の D1 は
 * `no such table` で断る。読み込むときだけ、PRAGMA → 表 → 行 → 索引・引き金 の順に並べ替える（中身は変えない）。
 */
function reorderExport(text: string): string {
  const statements: string[] = []
  let current = ''
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string
    current += ch
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === ';') {
      const trimmed = current.trim()
      // 引き金の本体の中の `;` では切らない（`END;` まで続ける）。
      if (/^CREATE\s+TRIGGER/i.test(trimmed) && !/\bEND\s*;$/i.test(trimmed)) continue
      statements.push(trimmed)
      current = ''
    }
  }
  if (current.trim()) statements.push(current.trim())
  const rank = (s: string) => (/^PRAGMA/i.test(s) ? 0 : /^CREATE\s+TABLE/i.test(s) ? 1 : /^INSERT/i.test(s) ? 2 : 3)
  return `${statements
    .map((s, i) => ({ s, i }))
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
    .map(({ s }) => s)
    .join('\n')}\n`
}

describe('0007 rolled back by hand on a real local D1 (the steps in docs/self-host.md)', () => {
  test('the column and the triggers go; every row and every foreign key stays; applying again brings 0007 back', async () => {
    const d1 = localD1('rollback', migrationsBefore)
    dirs.push(d1.dir)
    if (d1.apply().exitCode !== 0) throw new Error('migrations apply (0000-0006) failed')
    if (d1.file(FIXTURE).exitCode !== 0) throw new Error('seeding failed')
    const before = await picture(d1.run)
    d1.addMigration(MIGRATION)
    if (d1.apply().exitCode !== 0) throw new Error('migrations apply (0007) failed')
    await d1.run(ROLLBACK_0007)
    const rolledBack = await picture(d1.run)
    expect(rolledBack).toEqual(before)
    const [columns] = await d1.run(["SELECT name FROM pragma_table_info('artifacts') WHERE name = 'kind_v2'"])
    expect(columns).toEqual([])
    // もう一度 apply すると、0007 がまた当たる（記録の行も消したため）。
    const again = d1.apply()
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain(MIGRATION)
    expectSameAfter0007(before, await picture(d1.run))
  })
})

const dump = process.env.TC1_D1_DUMP
describe.skipIf(!dump || !existsSync(dump))(
  '0007 on a local D1 made from an export of the staging D1 (TC1_D1_DUMP)',
  () => {
    test('same rows, kind_v2 = kind, copied_from and foreign keys unchanged, foreign_key_check empty', async () => {
      const d1 = localD1('dump', [])
      dirs.push(d1.dir)
      // 書き出しには、表と移行の記録（d1_migrations）が入っている。足りない移行（0006 まで）を当ててから、前の写しを撮る。
      const ordered = join(d1.dir, 'export-ordered.sql')
      writeFileSync(ordered, reorderExport(readFileSync(dump as string, 'utf8')))
      const loaded = d1.file(ordered)
      if (loaded.exitCode !== 0) throw new Error(`loading the export failed:\n${loaded.output}`)
      for (const name of migrationsBefore) d1.addMigration(name)
      const upTo6 = d1.apply()
      if (upTo6.exitCode !== 0) throw new Error(`migrations apply (to 0006) failed:\n${upTo6.output}`)
      const before = await picture(d1.run)
      d1.addMigration(MIGRATION)
      const applied = d1.apply()
      if (applied.exitCode !== 0) throw new Error(`migrations apply (0007) failed:\n${applied.output}`)
      expect(applied.output).toContain(MIGRATION)
      const after = await picture(d1.run)
      expectSameAfter0007(before, after)
      // 数だけを記録に出す（中身は人のデータなので出さない）。
      const kinds: Record<string, number> = {}
      for (const r of after.rows.artifacts ?? []) kinds[String(r.kind_v2)] = (kinds[String(r.kind_v2)] ?? 0) + 1
      const caughtUp = upTo6.output.includes('No migrations') ? 'none' : 'some'
      console.log(
        `TC1_D1_DUMP: ${JSON.stringify({ migrationsBefore0007Applied: caughtUp, counts: after.counts, kinds })}`,
      )
    })
  },
)
