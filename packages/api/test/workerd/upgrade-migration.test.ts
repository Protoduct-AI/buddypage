import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type DbPicture, picture, type RunSql } from '../../src/test/kinds-migration'
import { upgradeDifferences } from '../../src/test/upgrade-check'

// 上げる手順の見張り（TO-5）を、**本物の手元の D1** で確かめる。bun の SQLite の同じ確かめは src/db/upgrade-migration.test.ts。
// D1 は外部キーを切れず（PRAGMA foreign_keys が効かない）、親の表を落とすと子の行が CASCADE で消える（SPEC v07 3b 章 V1）。
//
// 1. 使い捨てのフォルダに、基準の版（drizzle/released.json）までの移行を写し、`wrangler d1 migrations apply --local` で当てる。
// 2. 見本の行（test/fixtures/baseline-rows.sql。全部の表）を `d1 execute --local --file` で入れ、写しを撮る。
// 3. 基準より後の移行を写して、もう一度 `migrations apply`（本番と同じ道）。写しを撮って比べる。
// 4. 全部の移行を当てた空の D1 に、見本（前の版のコードと同じ、前からある列だけの INSERT）がそのまま入る。
// 5. 見張りが見えているか: drizzle-kit の作り直しの形の移行を足すと、D1 でも子の行が消え、比べ方が落とす。
// リモートには何も当てない。

const API_DIR = join(import.meta.dir, '..', '..')
const WRANGLER = join(API_DIR, '..', '..', 'node_modules', '.bin', 'wrangler')
const DRIZZLE_DIR = join(API_DIR, 'drizzle')
const FIXTURE = join(API_DIR, 'test', 'fixtures', 'baseline-rows.sql')
const ENV = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' }
const TMP = '/tmp'

const released = JSON.parse(readFileSync(join(DRIZZLE_DIR, 'released.json'), 'utf8')) as {
  baseline: { lastMigration: string }
}
const files = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
const baselineFiles = files.filter((f) => f <= released.baseline.lastMigration)
const newerFiles = files.filter((f) => f > released.baseline.lastMigration)

interface LocalD1 {
  dir: string
  apply(): { exitCode: number; output: string }
  file(path: string): { exitCode: number; output: string }
  run: RunSql
  add(name: string, text?: string): void
}

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function localD1(label: string, migrations: readonly string[]): LocalD1 {
  const dir = mkdtempSync(join(TMP, `app-to5-${label}-`))
  dirs.push(dir)
  mkdirSync(join(dir, 'migrations'))
  writeFileSync(
    join(dir, 'wrangler.jsonc'),
    JSON.stringify({
      name: `to5-${label}`,
      compatibility_date: '2026-11-01',
      d1_databases: [
        {
          binding: 'DB',
          database_name: `to5-${label}`,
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
  const d1: LocalD1 = {
    dir,
    apply: () => wrangler(['migrations', 'apply', 'DB']),
    file: (path) => wrangler(['execute', 'DB', '--file', path]),
    async run(statements) {
      const out = wrangler(['execute', 'DB', '--json', '--command', statements.join(';\n')])
      if (out.exitCode !== 0) throw new Error(`d1 execute failed:\n${out.output}`)
      const parsed = JSON.parse(out.output.slice(out.output.indexOf('['), out.output.lastIndexOf(']') + 1)) as {
        results: Record<string, unknown>[]
      }[]
      if (parsed.length !== statements.length)
        throw new Error(`expected ${statements.length} results, got ${parsed.length}`)
      return parsed.map((r) => r.results)
    },
    add(name, text) {
      if (text === undefined) copyFileSync(join(DRIZZLE_DIR, name), join(dir, 'migrations', name))
      else writeFileSync(join(dir, 'migrations', name), text)
    },
  }
  for (const name of migrations) d1.add(name)
  return d1
}

function mustApply(d1: LocalD1, what: string) {
  const r = d1.apply()
  if (r.exitCode !== 0) throw new Error(`migrations apply (${what}) failed:\n${r.output}`)
  return r.output
}

describe('TO-5 on a real local D1: the migrations after the baseline keep the baseline data', () => {
  let before: DbPicture
  let after: DbPicture

  beforeAll(async () => {
    const d1 = localD1('upgrade', baselineFiles)
    mustApply(d1, `0000-${released.baseline.lastMigration}`)
    const loaded = d1.file(FIXTURE)
    if (loaded.exitCode !== 0) throw new Error(`fixture failed:\n${loaded.output}`)
    before = await picture(d1.run)
    for (const name of newerFiles) d1.add(name)
    mustApply(d1, 'newer')
    after = await picture(d1.run)
  }, 180_000)

  test('the sample fills every table of the baseline (one row or more each)', () => {
    expect(before.tables.length).toBeGreaterThanOrEqual(29)
    expect(Object.entries(before.counts).filter(([, n]) => n === 0)).toEqual([])
  })

  test(`rows, old column values, foreign keys and triggers are all kept (newer: ${newerFiles.join(', ') || 'none yet'})`, () => {
    expect(upgradeDifferences(before, after)).toEqual([])
  })
})

describe('TO-5 on a real local D1: the old code’s INSERT shape goes in after every migration', () => {
  test('the baseline sample loads into an empty D1 with all migrations applied', async () => {
    const d1 = localD1('old-inserts', files)
    mustApply(d1, 'all')
    const loaded = d1.file(FIXTURE)
    expect({ exitCode: loaded.exitCode, output: loaded.exitCode === 0 ? '' : loaded.output }).toEqual({
      exitCode: 0,
      output: '',
    })
    const shot = await picture(d1.run)
    expect(Object.entries(shot.counts).filter(([t, n]) => n === 0 && !newerTables(shot).includes(t))).toEqual([])
    expect(shot.foreignKeyCheck).toEqual([])
  }, 180_000)
})

/** 基準の版より後に足した表（見本に行が無くてよい）。 */
function newerTables(shot: DbPicture): string[] {
  return shot.tables.filter((t) => !new RegExp(`INSERT INTO ${t} \\(`).test(readFileSync(FIXTURE, 'utf8')))
}

describe('TO-5 on a real local D1: the watcher is not blind', () => {
  test('a drizzle-kit style rebuild of artifacts deletes child rows on D1, and the comparison catches it', async () => {
    const d1 = localD1('rebuild', baselineFiles)
    mustApply(d1, 'baseline')
    expect(d1.file(FIXTURE).exitCode).toBe(0)
    const before = await picture(d1.run)
    const [ddlRow] = (await d1.run(["SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'artifacts'"]))[0]
    const ddl = String(ddlRow.sql)
      .replace(/^CREATE TABLE [`"]?artifacts[`"]?/, 'CREATE TABLE `__new_artifacts`')
      .replaceAll('"artifacts".', '')
    // drizzle-kit が出す形（PRAGMA foreign_keys=OFF は D1 で効かないので書かない）。
    const statements = [
      ddl,
      'INSERT INTO `__new_artifacts` SELECT * FROM `artifacts`',
      'DROP TABLE `artifacts`',
      'ALTER TABLE `__new_artifacts` RENAME TO `artifacts`',
    ]
    d1.add('9990_rebuild.sql', `${statements.join(';\n')};`)
    const applied = d1.apply()
    // D1 は断らずに当てる（外部キーを切れないので、DROP TABLE が子の行を CASCADE で消す）。比べ方が、それを落とす。
    expect({ exitCode: applied.exitCode, output: applied.exitCode === 0 ? '' : applied.output }).toEqual({
      exitCode: 0,
      output: '',
    })
    const diff = upgradeDifferences(before, await picture(d1.run))
    expect(diff).toContain('表 versions の行の数が変わった（6 → 0）')
    expect(diff).toContain('表 comments の行の数が変わった（3 → 0）')
  }, 180_000)
})
