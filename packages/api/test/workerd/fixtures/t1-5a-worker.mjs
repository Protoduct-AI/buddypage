// Separate local worker. Published entry points cannot use these fixture identities.
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { runTrashPurge } from '../../../src/cron/trash-purge.ts'
import { onError, primaryDb } from '../../../src/db/client.ts'
import { artifacts, auditLog, folders, idempotencyKeys, orgMembers, pins, versions } from '../../../src/db/schema.ts'
import { SYSTEM_ACTOR } from '../../../src/db/actor.ts'
import { seedArtifact, seedAttachment, seedCast, seedFolder, seedMember, seedVersion } from '../../../src/db/seed.ts'
import { contentKey, putContent } from '../../../src/lib/storage.ts'
import { TRASH_RETENTION_MS } from '../../../src/lib/trash.ts'
import { createArtifactRoutes } from '../../../src/routes/artifacts.ts'
import { folders as folderRoutes } from '../../../src/routes/folders.ts'

const now = 1_800_000_000_000
const app = new Hono()
app.onError(onError)
app.use('/api/*', async (c, next) => {
  const db = primaryDb(c.env.DB)
  const userId = c.req.header('X-Test-User')
  const raceOrgId = c.req.header('X-Test-Remove-Membership-In')
  const discardedKey = c.req.header('X-Test-Discard-Claim')
  if (raceOrgId || discardedKey) {
    const realBatch = db.batch.bind(db)
    let fired = false
    db.batch = async (statements) => {
      if (!fired && statements.some((stmt) => stmt.toSQL?.().sql.startsWith('insert into "artifacts"'))) {
        fired = true
        if (raceOrgId) {
          await db
            .update(orgMembers)
            .set({ removedAt: now })
            .where(and(eq(orgMembers.orgId, raceOrgId), eq(orgMembers.userId, userId)))
        }
        if (discardedKey) await db.delete(idempotencyKeys).where(eq(idempotencyKeys.key, discardedKey))
      }
      return realBatch(statements)
    }
  }
  c.set('db', db)
  c.set('person', { via: 'session', userId, loginProvider: 'access' })
  await next()
})
const notices = []
const notifyRoom = async (_, id, notice) => {
  notices.push({ id, notice })
  return { delivered: true }
}
// 複製の前の写し（直し L）の、部屋の代わり。版があれば「変わっていない」、無ければ自動の写しを1つ作る。
const requestSnapshot = async (env, id) => {
  const db = primaryDb(env.DB)
  const [row] = await db.select({ n: sql`COUNT(*)` }).from(versions).where(eq(versions.artifactId, id))
  if (Number(row?.n ?? 0) > 0) return { ok: true, unchanged: true, rev: 1 }
  const versionNo = await seedVersion(db, { artifactId: id, trigger: 'auto', ...SYSTEM_ACTOR })
  return { ok: true, versionNo, rev: versionNo }
}
app.route('/api', createArtifactRoutes({ now: () => now, notifyRoom, requestSnapshot }))
app.route('/api', folderRoutes)

app.get('/api/health', (c) => c.json({ ok: true }))
app.post('/fixtures/seed', async (c) => {
  const db = primaryDb(c.env.DB)
  const cast = await seedCast(db, { now })
  await seedMember(db, cast.otherOrgId, cast.viewer)
  const firstFolder = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner })
  const secondFolder = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner })
  return c.json({ ...cast, firstFolder, secondFolder })
})
app.get('/fixtures/state/:id', async (c) => {
  const db = primaryDb(c.env.DB)
  const id = c.req.param('id')
  return c.json({
    artifacts: await db.select().from(artifacts).where(eq(artifacts.id, id)),
    audit: await db.select().from(auditLog).where(eq(auditLog.targetId, id)),
    folders: await db.select().from(folders).where(eq(folders.id, id)),
    notices: notices.filter((entry) => entry.id === id),
    pins: await db.select().from(pins).where(eq(pins.artifactId, id)),
  })
})
app.post('/fixtures/audit-failure/:setting', async (c) => {
  const db = primaryDb(c.env.DB)
  if (c.req.param('setting') === 'on') {
    await db.run(sql`CREATE TRIGGER IF NOT EXISTS fixture_fail_audit BEFORE INSERT ON audit_log
      WHEN NEW.action = 'artifact.create' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`)
  } else {
    await db.run(sql`DROP TRIGGER IF EXISTS fixture_fail_audit`)
  }
  return c.json({ ok: true })
})
app.post('/fixtures/purge', async (c) => {
  const db = primaryDb(c.env.DB)
  const { orgId, owner } = await seedCast(db, { now })
  const deletedAt = now - TRASH_RETENTION_MS
  const old = await seedArtifact(db, { orgId, ownerId: owner, deletedAt, deletedBy: owner })
  const young = await seedArtifact(db, {
    orgId,
    ownerId: owner,
    deletedAt: now - TRASH_RETENTION_MS + 1,
    deletedBy: owner,
  })
  const ob = await putContent(c.env.FILES, new TextEncoder().encode(old))
  const sh = await putContent(c.env.FILES, new TextEncoder().encode(young))
  await seedVersion(db, { artifactId: old, storageKey: ob.key, contentHash: ob.contentHash })
  await seedVersion(db, { artifactId: old, storageKey: sh.key, contentHash: sh.contentHash })
  await seedVersion(db, { artifactId: young, storageKey: sh.key, contentHash: sh.contentHash })
  const attachment = await seedAttachment(db, { artifactId: old, versionNo: 1 })
  await c.env.FILES.put(contentKey(attachment.contentHash), new Uint8Array([1, 2, 3]))
  await db.insert(pins).values({ artifactId: old, userId: owner, createdAt: now })

  let attempts = 0
  const failingBucket = {
    async delete(keys) {
      await c.env.FILES.delete(keys[0])
      attempts++
      throw new Error('fixture failed R2 delete after the first object')
    },
  }
  const inspect = async () => ({
    old: (await db.select().from(artifacts).where(eq(artifacts.id, old))).length,
    young: (await db.select().from(artifacts).where(eq(artifacts.id, young))).length,
    pin: (
      await db
        .select()
        .from(pins)
        .where(and(eq(pins.artifactId, old), eq(pins.userId, owner)))
    ).length,
    objects: await Promise.all(
      [ob.key, sh.key, contentKey(attachment.contentHash)].map(async (key) => (await c.env.FILES.head(key)) !== null),
    ),
  })
  const failedNotice = await runTrashPurge(c.env, {
    now,
    notify: async () => {
      throw new Error('fixture room notification failed')
    },
  })
  const afterFailedNotice = await inspect()
  const failed = await runTrashPurge({ ...c.env, FILES: failingBucket }, { now, notify: notifyRoom })
  const afterFailure = await inspect()
  const retry = await runTrashPurge(c.env, { now, notify: notifyRoom })
  const afterRetry = await inspect()
  const repeated = await runTrashPurge(c.env, { now, notify: notifyRoom })
  return c.json({
    old,
    young,
    attempts,
    failedNotice,
    afterFailedNotice,
    failed,
    afterFailure,
    retry,
    afterRetry,
    repeated,
    notices: notices.filter((entry) => entry.id === old || entry.id === young),
    audit: await db.select().from(auditLog).where(eq(auditLog.targetId, old)),
  })
})

export default app
