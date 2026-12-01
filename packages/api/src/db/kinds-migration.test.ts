import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { type DbPicture, legacyOf, picture, rebuildStatements, type RunSql, without } from '../test/kinds-migration'

// 移行 0007（種類の新しい列 kind_v2。TC-1、SPEC v07 3章の TC-1 と 3b 章の V1）を、bun の SQLite で確かめる。
// 0006 までを当てて、全部の表に行を入れ（test/fixtures/pre-0007-rows.sql）、0007 を当てて前後を比べる。
// **同じ確かめを、本物の手元の D1 でも回す**（test/workerd/kinds-migration.test.ts）。ここだけで通しても足りない。

const DRIZZLE_DIR = join(import.meta.dir, '../../drizzle')
const FIXTURE = join(import.meta.dir, '../../test/fixtures/pre-0007-rows.sql')
const MIGRATION = '0007_kinds.sql'
const files = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()

function statementsOf(file: string): string[] {
  return readFileSync(join(DRIZZLE_DIR, file), 'utf8')
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 0006 までを当てて、行を入れたデータベース。 */
function before0007(): Database {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON')
  for (const file of files.filter((f) => f < MIGRATION)) for (const s of statementsOf(file)) db.run(s)
  db.run(readFileSync(FIXTURE, 'utf8'))
  return db
}

const runner =
  (db: Database): RunSql =>
  async (statements) =>
    statements.map((s) => db.query(s).all() as Record<string, unknown>[])

const apply0007 = (db: Database) => {
  db.transaction(() => {
    for (const s of statementsOf(MIGRATION)) db.run(s)
  })()
}

const refusedWith = (fn: () => unknown, message: RegExp) => {
  expect(fn).toThrow(message)
}

describe('0007 does not rebuild a table (SPEC v07 3b V1: on D1 a rebuild deletes child rows through CASCADE)', () => {
  test('no migration file has DROP TABLE, RENAME, PRAGMA foreign_keys, or DELETE FROM (comments aside)', () => {
    for (const file of files)
      expect({ file, found: rebuildStatements(readFileSync(join(DRIZZLE_DIR, file), 'utf8')) }).toEqual({
        file,
        found: [],
      })
  })

  test('the watcher is not blind: it finds the statements drizzle-kit writes for a rebuild', () => {
    const rebuild =
      'PRAGMA foreign_keys=OFF;--> statement-breakpoint\nCREATE TABLE `__new_artifacts` (`id` text);\nINSERT INTO `__new_artifacts` SELECT * FROM `artifacts`;\nDROP TABLE `artifacts`;\nALTER TABLE `__new_artifacts` RENAME TO `artifacts`;'
    expect(rebuildStatements(rebuild)).toEqual(['DROP TABLE', 'RENAME', 'PRAGMA foreign_keys'])
    // 注釈の中の言葉は数えない（0007 の注釈は、なぜ DROP TABLE を使わないかを書いている）。
    expect(rebuildStatements('-- DROP TABLE と RENAME は使わない\nALTER TABLE t ADD c text;')).toEqual([])
  })

  test('0007 is only an ADD COLUMN, one guarded UPDATE, and triggers', () => {
    const kinds = statementsOf(MIGRATION).map((s) => {
      const body = s.replace(/--[^\n]*/g, '').trim()
      return /^\w+(\s+\w+)?/.exec(body)?.[0].toUpperCase()
    })
    expect(kinds).toEqual([
      'ALTER TABLE',
      'UPDATE',
      'CREATE TRIGGER',
      'CREATE TRIGGER',
      'CREATE TRIGGER',
      'CREATE TRIGGER',
    ])
  })
})

describe('0007 on bun SQLite: before and after', () => {
  let shot: { before: DbPicture; after: DbPicture } | null = null
  const pictures = async () => {
    if (shot) return shot
    const db = before0007()
    const before = await picture(runner(db))
    apply0007(db)
    const after = await picture(runner(db))
    shot = { before, after }
    return shot
  }

  test('the fixture puts at least one row in every table (25)', async () => {
    const { before } = await pictures()
    expect(before.tables).toHaveLength(25)
    for (const t of before.tables) expect({ t, n: before.counts[t] }).toEqual({ t, n: expect.any(Number) })
    expect(Object.entries(before.counts).filter(([, n]) => n === 0)).toEqual([])
  })

  test('every table keeps the same number of rows, and every row is unchanged (artifacts: apart from the new column)', async () => {
    const { before, after } = await pictures()
    expect(after.tables).toEqual(before.tables)
    expect(after.counts).toEqual(before.counts)
    for (const t of before.tables) {
      expect(t === 'artifacts' ? without(after.rows[t] ?? [], 'kind_v2') : after.rows[t]).toEqual(before.rows[t] ?? [])
    }
  })

  test('kind_v2 = kind on every artifacts row; copied_from is the same', async () => {
    const { before, after } = await pictures()
    const rows = after.rows.artifacts ?? []
    expect(rows.length).toBe(6)
    for (const r of rows) expect({ id: r.id, v2: r.kind_v2 }).toEqual({ id: r.id, v2: r.kind })
    const copied = (p: DbPicture) =>
      (p.rows.artifacts ?? []).map((r) => [r.id, r.copied_from_artifact_id, r.copied_from_version])
    expect(copied(after)).toEqual(copied(before))
    expect(copied(after).filter(([, from]) => from !== null)).toHaveLength(3)
  })

  test('every foreign key still points where it did (10 CASCADE and 1 SET NULL to artifacts); foreign_key_check is empty', async () => {
    const { before, after } = await pictures()
    expect(after.foreignKeys).toEqual(before.foreignKeys)
    const toArtifacts = after.foreignKeys.filter((f) => f.parent === 'artifacts')
    expect(toArtifacts.filter((f) => f.on_delete === 'CASCADE')).toHaveLength(10)
    expect(toArtifacts.filter((f) => f.on_delete === 'SET NULL').map((f) => [f.child, f.col])).toEqual([
      ['artifacts', 'copied_from_artifact_id'],
    ])
    expect(before.foreignKeyCheck).toEqual([])
    expect(after.foreignKeyCheck).toEqual([])
  })

  test("0001's triggers are still there and still refuse UPDATE; 0007 adds its three", async () => {
    const { after } = await pictures()
    expect(after.triggers).toEqual([
      'artifacts_kind_fixed',
      'artifacts_kind_from_legacy',
      'artifacts_kind_pair_insert',
      'artifacts_kind_pair_update',
      'audit_log_no_update',
      'versions_no_update',
    ])
    const db = before0007()
    apply0007(db)
    refusedWith(() => db.run("UPDATE versions SET rev = rev WHERE artifact_id = 'a-doc'"), /versions are immutable/)
    refusedWith(() => db.run("UPDATE audit_log SET action = action WHERE id = 'al-1'"), /audit_log is append-only/)
  })
})

describe('0007: rows added after the migration', () => {
  const insert = (db: Database, id: string, cols: Record<string, string>) => {
    const names = ['id', 'org_id', 'owner_id', 'title', 'created_at', 'updated_at', ...Object.keys(cols)]
    const values = [
      `'${id}'`,
      "'o-inst'",
      "'u-owner'",
      `'${id}'`,
      '5000',
      '5000',
      ...Object.values(cols).map((v) => `'${v}'`),
    ]
    db.run(`INSERT INTO artifacts (${names.join(', ')}) VALUES (${values.join(', ')})`)
  }
  const kinds = (db: Database, id: string) =>
    db.query('SELECT kind, kind_v2 FROM artifacts WHERE id = ?').get(id) as { kind: string; kind_v2: string }

  test('a sheet or slides row keeps "page" in the old column', () => {
    const db = before0007()
    apply0007(db)
    insert(db, 'n-sheet', { kind_v2: 'sheet', kind: legacyOf('sheet') as string })
    insert(db, 'n-slides', { kind_v2: 'slides', kind: 'page' })
    expect(kinds(db, 'n-sheet')).toEqual({ kind: 'page', kind_v2: 'sheet' })
    expect(kinds(db, 'n-slides')).toEqual({ kind: 'page', kind_v2: 'slides' })
  })

  test('an old-style INSERT (old column only, as old code would do after a rollback) gets the same kind in the new column', () => {
    const db = before0007()
    apply0007(db)
    insert(db, 'old-board', { kind: 'board' })
    insert(db, 'old-page', { kind: 'page' })
    insert(db, 'old-doc', { kind: 'doc' })
    expect(kinds(db, 'old-board')).toEqual({ kind: 'board', kind_v2: 'board' })
    expect(kinds(db, 'old-page')).toEqual({ kind: 'page', kind_v2: 'page' })
    expect(kinds(db, 'old-doc')).toEqual({ kind: 'doc', kind_v2: 'doc' })
  })

  test('rows whose two columns disagree are refused (insert and update), and the row stays as it was', () => {
    const db = before0007()
    apply0007(db)
    refusedWith(() => insert(db, 'bad-1', { kind_v2: 'sheet', kind: 'doc' }), /artifacts\.kind must match kind_v2/)
    refusedWith(() => insert(db, 'bad-2', { kind_v2: 'board', kind: 'doc' }), /artifacts\.kind must match kind_v2/)
    refusedWith(
      () => insert(db, 'bad-3', { kind_v2: 'nope', kind: 'page' }),
      /artifacts\.kind must match kind_v2|CHECK/,
    )
    refusedWith(
      () => insert(db, 'bad-4', { kind_v2: 'doc', kind: 'sheet' }),
      /CHECK constraint failed: artifacts_kind_chk/,
    )
    refusedWith(
      () => db.run("UPDATE artifacts SET kind_v2 = 'sheet' WHERE id = 'a-doc'"),
      /artifacts\.kind must match kind_v2|artifacts kind cannot change/,
    )
    refusedWith(
      () => db.run("UPDATE artifacts SET kind = 'board' WHERE id = 'a-doc'"),
      /artifacts\.kind must match kind_v2/,
    )
    expect(kinds(db, 'a-doc')).toEqual({ kind: 'doc', kind_v2: 'doc' })
    // 種類は変えられない（2つの列を一緒に変えても。レビュー1往復めの指摘 1）。
    for (const [id, v2, legacy] of [
      ['a-doc', 'page', 'page'],
      ['a-doc', 'sheet', 'page'],
      ['a-board', 'doc', 'doc'],
      ['a-page', 'slides', 'page'],
    ] as const) {
      refusedWith(
        () => db.run(`UPDATE artifacts SET kind_v2 = '${v2}', kind = '${legacy}' WHERE id = '${id}'`),
        /artifacts kind cannot change/,
      )
    }
    insert(db, 'n-sheet2', { kind_v2: 'sheet', kind: 'page' })
    refusedWith(
      () => db.run("UPDATE artifacts SET kind_v2 = 'slides', kind = 'page' WHERE id = 'n-sheet2'"),
      /artifacts kind cannot change/,
    )
    expect(kinds(db, 'a-board')).toEqual({ kind: 'board', kind_v2: 'board' })
    // 同じ値への UPDATE は通る（何も変えない）。
    db.run("UPDATE artifacts SET kind_v2 = 'board', kind = 'board' WHERE id = 'a-board'")
    // ほかの列の書き換えは、引き金に触れない。
    db.run("UPDATE artifacts SET title = 'renamed' WHERE id = 'a-board'")
    expect(db.query("SELECT count(*) AS n FROM artifacts WHERE id LIKE 'bad-%'").get()).toEqual({ n: 0 })
  })

  test('the foreign keys still act: deleting an artifact still cascades to its children and clears copies', () => {
    const db = before0007()
    apply0007(db)
    db.run("DELETE FROM artifacts WHERE id = 'a-board-copy'")
    expect(db.query("SELECT count(*) AS n FROM versions WHERE artifact_id = 'a-board-copy'").get()).toEqual({ n: 0 })
    db.run("DELETE FROM artifacts WHERE id = 'a-trash'")
    db.run("DELETE FROM artifacts WHERE id = 'a-doc'")
    expect(db.query("SELECT copied_from_artifact_id AS c FROM artifacts WHERE id = 'a-doc-copy'").get()).toEqual({
      c: null,
    })
    expect(db.query("SELECT count(*) AS n FROM comments WHERE thread_id = 't-1'").get()).toEqual({ n: 0 })
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

describe('0007 run twice', () => {
  test('running the whole file again fails at the first statement and changes nothing', async () => {
    const db = before0007()
    apply0007(db)
    db.run(
      "INSERT INTO artifacts (id, org_id, owner_id, kind, kind_v2, created_at, updated_at) VALUES ('s-1x', 'o-inst', 'u-owner', 'page', 'sheet', 1, 1)",
    )
    const once = await picture(runner(db))
    expect(() => apply0007(db)).toThrow(/duplicate column name: kind_v2/)
    expect(await picture(runner(db))).toEqual(once)
  })

  test('running the UPDATE and the triggers again (one by one) changes nothing, and a sheet stays a sheet', async () => {
    const db = before0007()
    apply0007(db)
    db.run(
      "INSERT INTO artifacts (id, org_id, owner_id, kind, kind_v2, created_at, updated_at) VALUES ('s-1x', 'o-inst', 'u-owner', 'page', 'sheet', 1, 1)",
    )
    const once = await picture(runner(db))
    for (const s of statementsOf(MIGRATION).slice(1)) db.run(s)
    expect(await picture(runner(db))).toEqual(once)
    expect(db.query("SELECT kind_v2 FROM artifacts WHERE id = 's-1x'").get()).toEqual({ kind_v2: 'sheet' })
  })
})

describe('TC-1: nothing reads the old kind column', () => {
  const SRC = join(import.meta.dir, '..')
  const sources = (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.startsWith('test/'))
    .map((f) => ({ file: f, text: readFileSync(join(SRC, f), 'utf8') }))

  test('`kindLegacy` appears only in schema.ts and where rows are added (the create/copy insert and the test seed)', () => {
    const users = sources
      .filter((s) => s.text.includes('kindLegacy'))
      .map((s) => s.file)
      .sort()
    expect(users).toEqual(['db/schema.ts', 'db/seed.ts', 'routes/artifacts.ts'])
    const route = sources.find((s) => s.file === 'routes/artifacts.ts')?.text ?? ''
    // 行を足す1か所（insertArtifactStatement）だけ。値は legacyKind で作る。
    expect(route.match(/kindLegacy/g)?.length).toBe(2)
    expect(route).toMatch(/kindLegacy: sql<StoredArtifact\['kindLegacy'\]>`\$\{legacyKind\(kind\)\}`\.as\('kind'\)/)
  })

  test('no raw SQL names the artifacts kind column (only orgs.kind is named, on lines that say orgs)', () => {
    // SQL の中で列として書いた形: 引用符つき（`"t"."kind"`、`WHERE "kind"`）と、引用符なし（`WHERE kind = …`。
    // oauth/consent.ts の書き方）。SQL の言葉は大文字で書く決まりなので、大文字の言葉の後だけを見る（TS の `row.kind` は数えない）。
    const pattern = /(\.["`]kind["`]|\b(?:WHERE|AND|OR|SELECT|BY|ON|SET)\s+["`]?kind["`]?\b(?!_))/
    // 引用符なしで点の付いた形（`a.kind`）は、TS の `row.kind` と同じ見た目なので、SQL の行（大文字の言葉がある行）だけで見る。
    const dotted = /\b\w+\.kind\b(?!_)/
    const sqlLine = /\b(?:SELECT|FROM|WHERE|JOIN)\b/
    const named = (text: string) => pattern.test(text) || (sqlLine.test(text) && dotted.test(text))
    const hits = sources.flatMap((s) =>
      s.text
        .split('\n')
        .map((line, i) => ({ file: s.file, line: i + 1, text: line }))
        .filter((l) => named(l.text)),
    )
    // orgs の種類（instance・personal・team）は名指ししてよい。artifacts も出てくる行（JOIN）は許さない。それ以外は0。
    const allowed = (text: string) => /\borgs\b/.test(text) && !/\bartifacts\b/.test(text)
    expect(hits.filter((h) => !allowed(h.text)).map((h) => `${h.file}:${h.line}`)).toEqual([])
    expect(hits.map((h) => h.file).sort()).toEqual([
      'db/ensure-user.ts',
      // TK-1d: 本人が抜けるのは、消していないチームの組織だけ（`changeMembership` の `liveTeamOnly`）。
      'db/members.ts',
      // TK-5: 退会の下見（自分が owner の組織の種類）、申し込みの条件（自分だけが owner のチームの組織）、消す組織
      // （人ごとの組織と、選んだチームの組織）。
      'lib/account-deletion.ts',
      'lib/account-deletion.ts',
      'lib/account-deletion.ts',
      'lib/account-deletion.ts',
      // TK-1b: 一覧の答えの `orgs`（組織の名前と種類）。
      'lib/artifact-list.ts',
      'oauth/consent.ts',
      'routes/orgs.ts',
      // TK-1d: 渡す・抜けるの書く条件（消していないチームの組織）。
      'routes/orgs.ts',
    ])
    // 見張りが盲目でないこと: 引用符なしの書き方も拾う。
    expect(pattern.test("SELECT id FROM artifacts WHERE kind = 'doc'")).toBe(true)
    expect(pattern.test('SELECT a."kind" FROM artifacts a')).toBe(true)
    expect(named("SELECT a.kind FROM artifacts a WHERE a.kind = 'doc'")).toBe(true)
    expect(allowed('SELECT o.kind FROM orgs o JOIN artifacts a ON a.org_id = o.id')).toBe(false)
    expect(named('if (row.kind === "doc") return')).toBe(false)
    expect(pattern.test('WHERE kind_v2 = ?')).toBe(false)
  })
})
