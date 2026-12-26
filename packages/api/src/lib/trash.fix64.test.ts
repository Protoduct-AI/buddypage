// 直しの一覧の 64（lib/trash.ts）。
//   (a) 1つの文書に使える数が小さすぎると、R2 を1つも消さずに `partial` で返っていた。今は `PURGE_MIN_CALLS` より
//       小さければ始めない（`deferred`。何も書かない）。
//   (b) 削除中に、続きの位置より前の ID の添付が足されると、R2 に残りうる。段1には添付を受け取る経路が無く、
//       添付の行を足すのは複製（新しい ID の文書に足す）だけであることを、ソースで見張る。複製が削除中の文書を
//       元にできないことは routes/purge-closes.test.ts で確かめる。
// 手元の SQLite（本物の移行）と偽の R2。時刻は固定。

import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { SYSTEM_ACTOR } from '../db/actor'
import { artifacts, auditLog, versions } from '../db/schema'
import { seedArtifact, seedCast, seedVersion } from '../db/seed'
import { makeDb, makeR2 } from '../test/harness'
import { PURGE_FIXED_CALLS, PURGE_MIN_CALLS, TRASH_RETENTION_MS, purgeArtifact } from './trash'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const doc = await seedArtifact(db, {
    orgId: cast.orgId,
    ownerId: cast.owner,
    deletedAt: NOW - TRASH_RETENTION_MS - DAY,
    deletedBy: cast.owner,
  })
  // 版 6 個（どれも、この文書だけの中身）。
  for (let i = 0; i < 6; i++) {
    const versionNo = await seedVersion(db, { artifactId: doc })
    const [v] = await db
      .select({ storageKey: versions.storageKey })
      .from(versions)
      .where(and(eq(versions.artifactId, doc), eq(versions.versionNo, versionNo)))
    await r2.put(v.storageKey, new Uint8Array([1]))
  }
  let notified = 0
  const deps = {
    db,
    bucket: r2 as unknown as R2Bucket,
    notifyPurged: async () => {
      notified++
      return { delivered: true }
    },
    now: NOW,
  }
  const left = () => r2.store.size
  return { db, cast, r2, doc, deps, left, notified: () => notified }
}

describe('fix 64 (a): a purge does not start with a budget that cannot delete one page', () => {
  test('the minimum is the fixed calls plus one page (read and delete)', () => {
    expect(PURGE_MIN_CALLS).toBe(PURGE_FIXED_CALLS + 2)
  })

  test('below the minimum: deferred, nothing written, the room is not told, R2 untouched', async () => {
    const t = await setup()
    const before = t.left()
    expect(before).toBe(6)
    const [row] = await t.db.select().from(artifacts).where(eq(artifacts.id, t.doc))
    const outcome = await purgeArtifact(t.deps, { id: t.doc, orgId: t.cast.orgId }, SYSTEM_ACTOR, 'retention', {
      maxCalls: PURGE_MIN_CALLS - 1,
      pageSize: 2,
    })
    expect(outcome).toBe('deferred')
    expect(t.notified()).toBe(0)
    expect(t.left()).toBe(before)
    const [after] = await t.db.select().from(artifacts).where(eq(artifacts.id, t.doc))
    expect(after).toEqual(row) // 削除中の印も、続きの位置も書いていない
    expect(await t.db.select().from(auditLog).where(eq(auditLog.targetId, t.doc))).toEqual([])
  })

  test('at the minimum: the run deletes at least one page before it stops (progress every run)', async () => {
    const t = await setup()
    const outcome = await purgeArtifact(t.deps, { id: t.doc, orgId: t.cast.orgId }, SYSTEM_ACTOR, 'retention', {
      maxCalls: PURGE_MIN_CALLS,
      pageSize: 2,
    })
    expect(outcome).toBe('partial')
    expect(t.left()).toBeLessThan(6)
    // 何回か回せば、消し終える。
    let last = outcome
    for (let i = 0; i < 10 && last !== 'purged'; i++) {
      last = await purgeArtifact(t.deps, { id: t.doc, orgId: t.cast.orgId }, SYSTEM_ACTOR, 'retention', {
        maxCalls: PURGE_MIN_CALLS,
        pageSize: 2,
      })
    }
    expect(last).toBe('purged')
    expect(t.left()).toBe(0)
  })
})

describe('fix 64 (b), turned into a guard by T2a-7: every insert into attachments refuses trashed and purging items', () => {
  // 段1では「添付の行を足すのは複製だけ」を見張っていた。T2a-7 で添付を足す経路（上げる、版の写しの引き継ぎ）が
  // 入ったので、「足す文は、どれも、ごみ箱・削除中の文書に足さない守り（同じ文の中の deleted_at IS NULL）を持つ。
  // 守りを持たないのは、複製が**新しく作る**文書に足す行だけ」を見張る。新しい経路を足すと、ここが落ちる。
  // 動きの確かめは routes/attachments.test.ts と room/snapshot.test.ts（T2a-7 の版の添付の文）。
  const src = join(import.meta.dir, '..')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) files.push(path)
    }
  }
  walk(src)
  // 別名で読み込んだ表（attachmentsTable など）、schema.attachments、生の SQL の INSERT も見逃さない。
  const PATTERN = /insert\(\s*[\w.]*attachments\w*\s*\)|(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\s+"?attachments\b/gi
  type Hit = { file: string; statement: string }
  const hits: Hit[] = []
  for (const file of files) {
    const rel = relative(src, file)
    if (rel === 'db/seed.ts') continue // テストの種まき（本体からは使わない）
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(PATTERN)) {
      // 文の終わり: 次の「足す文」か、空行の手前まで（どの文も、空行をはさまずに書いてある）。
      const rest = text.slice(m.index)
      const end = rest.slice(1).search(/\n\s*\n|insert\(\s*[\w.]*attachments/)
      hits.push({ file: rel, statement: end === -1 ? rest : rest.slice(0, end + 1) })
    }
  }

  test('the places that add attachment rows are exactly these', () => {
    expect(hits.map((h) => h.file).sort()).toEqual([
      'lib/attachment-rows.ts', // 上げる（画像の経路と、ファイルの経路（TD-1）が同じ文を使う）
      'room/snapshot.ts', // 版の写しが、前の版の添付を引き継ぐ（版の中身が指す分）
      'routes/artifacts.ts', // 複製（写しの版1の行）
      'routes/artifacts.ts', // 複製（写しの下書きの行）
      'routes/attachments.ts', // 取り消しの行き違いで、消した行を戻す（T2b-5）
    ])
  })

  test('each one checks deleted_at IS NULL in the same statement, except the duplicate that writes to the new item', () => {
    for (const hit of hits) {
      if (hit.file === 'routes/artifacts.ts') {
        // 複製の行は、新しく作る文書の ID（`${id}`）に付ける（テンプレートの `${…}` と読まれないよう、分けて書く）。
        expect(hit.statement).toContain(['artifactId: sql<string>`$', '{id}`'].join(''))
        continue
      }
      expect({ file: hit.file, guarded: /"deleted_at" IS NULL/.test(hit.statement) }).toEqual({
        file: hit.file,
        guarded: true,
      })
    }
  })
})
