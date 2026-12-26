import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// drizzle/0022_projects.sql（SPEC_projects v06 の5章。T2）。前からあるフォルダの `project_id` が、本当のいちばん上の先祖になること。
// 0021 までの形に、いろいろな深さのフォルダ（2つの組織。入れる順はばらばら）を入れ、0022 を当てて、JS で親をたどった答えと比べる。

const DRIZZLE_DIR = join(import.meta.dir, '../../drizzle')
const files = readdirSync(DRIZZLE_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
const MIGRATION = '0022_projects.sql'

function apply(db: Database, names: readonly string[]) {
  for (const name of names) {
    const text = readFileSync(join(DRIZZLE_DIR, name), 'utf8')
    db.transaction(() => {
      for (const s of text.split('--> statement-breakpoint').map((x) => x.trim())) if (s) db.run(s)
    })()
  }
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

type F = { id: string; org: string; parent: string | null }

/** 親をたどって、いちばん上の先祖（輪になっていれば null）。 */
function top(byId: Map<string, F>, id: string): string | null {
  const seen = new Set<string>()
  let at = byId.get(id)
  while (at) {
    if (seen.has(at.id)) return null
    seen.add(at.id)
    if (at.parent === null) return at.id
    at = byId.get(at.parent)
  }
  return null
}

function before() {
  const db = new Database(':memory:')
  db.run('PRAGMA foreign_keys = ON')
  apply(
    db,
    files.filter((f) => f < MIGRATION),
  )
  db.run(readFileSync(join(import.meta.dir, '../../test/fixtures/baseline-rows.sql'), 'utf8'))
  return db
}

test('the backfill sets project_id to the true top ancestor at every depth (top folders get their own id)', () => {
  const db = before()
  const random = rng(21)
  const made: F[] = db.query('SELECT id, org_id AS org, parent_id AS parent FROM folders').all() as F[]
  // 深さ 1〜8 の木を、2つの組織に。親は、同じ組織のもう作ったフォルダから選ぶ（深さ 8 まで）。
  const depth = new Map<string, number>(made.map((f) => [f.id, f.parent === null ? 1 : 2]))
  for (let i = 0; i < 400; i++) {
    const org = random() < 0.5 ? 'o-inst' : 'o-team'
    const candidates = made.filter((f) => f.org === org && (depth.get(f.id) ?? 1) < 8)
    const parent =
      random() < 0.2 || candidates.length === 0 ? null : candidates[Math.floor(random() * candidates.length)]
    const f: F = { id: `fx-${i}`, org, parent: parent?.id ?? null }
    made.push(f)
    depth.set(f.id, parent ? (depth.get(parent.id) ?? 1) + 1 : 1)
  }
  // 入れる順をばらばらにする（親より先に子を入れる。外部キーは文の終わりではなく、取引の終わりまで待たせる）。
  const shuffled = [...made.filter((f) => f.id.startsWith('fx-'))].sort(() => random() - 0.5)
  db.run('PRAGMA defer_foreign_keys = ON')
  db.transaction(() => {
    for (const f of shuffled) {
      db.run(
        `INSERT INTO folders (id, org_id, name, parent_id, created_by, created_at, updated_at)
         VALUES (?, ?, 'F', ?, 'u-owner', 1000, 1000)`,
        [f.id, f.org, f.parent],
      )
    }
  })()
  // 輪（親をたどっても上に着かない。CHECK は自分を親にすることしか止めない）。壊れた行も、空のまま（役割なし）になること。
  db.run(`INSERT INTO folders (id, org_id, name, parent_id, created_by, created_at, updated_at)
    VALUES ('loop-a','o-inst','A',NULL,'u-owner',1000,1000), ('loop-b','o-inst','B','loop-a','u-owner',1000,1000)`)
  db.run(`UPDATE folders SET parent_id = 'loop-b' WHERE id = 'loop-a'`)
  made.push({ id: 'loop-a', org: 'o-inst', parent: 'loop-b' }, { id: 'loop-b', org: 'o-inst', parent: 'loop-a' })
  expect(Math.max(...depth.values())).toBe(8)

  const columnsBefore = db.query('SELECT * FROM folders ORDER BY id').all()
  apply(db, [MIGRATION])

  const byId = new Map(made.map((f) => [f.id, f]))
  const rows = db.query('SELECT id, project_id FROM folders ORDER BY id').all() as {
    id: string
    project_id: string | null
  }[]
  expect(rows.length).toBe(made.length)
  let nested = 0
  for (const r of rows) {
    expect({ id: r.id, project: r.project_id }).toEqual({ id: r.id, project: top(byId, r.id) })
    if (r.project_id !== null && r.project_id !== r.id) nested++
  }
  expect(nested).toBeGreaterThan(200)
  expect(rows.find((r) => r.id === 'f-2')?.project_id).toBe('f-1')
  expect(rows.find((r) => r.id === 'loop-a')?.project_id).toBeNull()
  // 前からある列は、変わらない。
  expect(
    (db.query('SELECT * FROM folders ORDER BY id').all() as Record<string, unknown>[]).map(
      ({ project_id, ...rest }) => rest,
    ),
  ).toEqual(columnsBefore)
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])

  // 前の版のコードの INSERT（新しい列を知らない）は、そのまま入る（空 = プロジェクトの役割なし。狭い側）。
  db.run(`INSERT INTO folders (id, org_id, name, parent_id, created_by, created_at, updated_at)
    VALUES ('f-old','o-inst','Old','f-1','u-owner',1000,1000)`)
  expect(db.query(`SELECT project_id FROM folders WHERE id = 'f-old'`).get()).toEqual({ project_id: null })
})

test('the new tables hang off the top folder: deleting it removes the project rows; CHECKs hold the shapes', () => {
  const db = before()
  apply(db, [MIGRATION])
  db.run(`INSERT INTO folders (id, org_id, name, parent_id, created_by, created_at, updated_at, project_id)
    VALUES ('p-1','o-team','P',NULL,'u-owner',1000,1000,'p-1')`)
  db.run(`INSERT INTO projects (folder_id, description, shared_at, shared_by, org_role, created_at, updated_at)
    VALUES ('p-1','about',2000,'u-owner','viewer',1000,1000)`)
  db.run(`INSERT INTO project_members (project_id, user_id, role, added_by, created_at)
    VALUES ('p-1','u-member','manager','u-owner',1000)`)
  db.run(`INSERT INTO project_pins (project_id, artifact_id, position, pinned_by, created_at)
    VALUES ('p-1','a-board',0,'u-owner',1000)`)
  const hash = (c: string) => c.repeat(64)
  db.run(`INSERT INTO project_invitations (id, org_id, project_id, role, email, email_hash, token_hash, invited_by,
    created_at, expires_at) VALUES ('pi-1','o-team','p-1','editor','x@example.test','${hash('a')}','${hash('b')}','u-owner',1000,2000)`)

  // 形の CHECK。
  const fails = (q: string) => expect(() => db.run(q)).toThrow()
  fails(`UPDATE projects SET org_role = 'manager' WHERE folder_id = 'p-1'`)
  fails(`UPDATE projects SET description = '${'x'.repeat(501)}' WHERE folder_id = 'p-1'`)
  fails(`UPDATE project_members SET role = 'owner' WHERE project_id = 'p-1'`)
  fails(`UPDATE project_invitations SET role = 'manager' WHERE id = 'pi-1'`)
  fails(`UPDATE project_invitations SET token_hash = 'nothex' WHERE id = 'pi-1'`)
  fails(`UPDATE project_invitations SET revoked_at = 3000 WHERE id = 'pi-1'`)
  fails(`UPDATE project_invitations SET expires_at = 500 WHERE id = 'pi-1'`)
  // 生きている招待は、同じプロジェクト・同じ宛先に1つ。
  fails(`INSERT INTO project_invitations (id, org_id, project_id, role, email, email_hash, token_hash, invited_by,
    created_at, expires_at) VALUES ('pi-2','o-team','p-1','viewer','x@example.test','${hash('a')}','${hash('c')}','u-owner',1000,2000)`)

  const count = (t: string) => (db.query(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n
  expect(count('project_pins')).toBe(1)
  db.run(`DELETE FROM folders WHERE id = 'p-1'`)
  expect([count('projects'), count('project_members'), count('project_pins'), count('project_invitations')]).toEqual([
    0, 0, 0, 0,
  ])
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
})
