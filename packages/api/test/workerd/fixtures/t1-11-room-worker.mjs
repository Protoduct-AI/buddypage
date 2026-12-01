// This worker is only started by the local workerd tests (room-recovery.test.ts). It is not the product entry
// point and is never bundled for distribution (test/bundle.test.ts). It reuses the T1-4a room fixture and adds
// a few probes: write a broken final chunk into the room log, queue a room notice, list the quarantine bucket.
import { count, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { runCron } from '../../../src/cron'
import { onError, primaryDb, withDb } from '../../../src/db/client'
import { auditLog, roomOutbox } from '../../../src/db/schema'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../../../src/db/seed'
import { requireSameOrigin } from '../../../src/middleware/csrf'
import { securityHeaders } from '../../../src/middleware/security-headers'
import { writeFreeze } from '../../../src/middleware/write-freeze'
import { enqueueNotice, notifyRoom, sendNoticeOnce } from '../../../src/room/notify'
import { admin } from '../../../src/routes/admin'
import { room } from '../../../src/routes/room'
import { RoomFixture } from './t1-4a-worker.mjs'

/** How long the room holds a purge answer (shorter than DROP_AFTER_REPLY_MS in room.ts). */
const PURGE_ANSWER_HOLD_MS = 300

export class RecoveryRoom extends RoomFixture {
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === '/fixture/break-tail') {
      // A final chunk that says "more follows" but nothing follows (the same damage as room-faults.test.ts).
      this.ctx.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 1, X'FF')")
      await this.ctx.storage.sync()
      return Response.json({ ok: true })
    }
    if (pathname === '/fixture/restart') {
      // Start again from storage, as after an eviction. The caller does not get this answer.
      this.ctx.abort('fixture restart')
    }
    if (pathname === '/internal/notice' && request.method === 'POST') {
      // TF-10: on real Cloudflare the purge answer takes a while to leave the object, and the drop alarm used to
      // fire first. Locally the answer leaves at once, so hold it for a moment, as a slow way back would.
      const { kind } = await request.clone().json()
      const response = await super.fetch(request)
      if (kind === 'purged') await scheduler.wait(PURGE_ANSWER_HOLD_MS)
      return response
    }
    return super.fetch(request)
  }
}

const app = new Hono()
app.onError(onError)
app.use('*', securityHeaders)
app.get('/api/health', (c) => c.json({ status: 'ok' }))

app.post('/fixture/cast', async (c) => {
  const db = primaryDb(c.env.DB)
  const id = () => crypto.randomUUID()
  const orgId = await seedOrg(db, { id: id() })
  const owner = await seedUser(db, { id: id() })
  await seedMember(db, orgId, owner, 'owner')
  const doc = await seedArtifact(db, { id: id(), orgId, ownerId: owner })
  const users = {}
  for (const role of ['editor', 'viewer']) {
    const user = await seedUser(db, { id: id() })
    await seedMember(db, orgId, user)
    await seedShare(db, { id: id(), role, artifactId: doc, userId: user, createdBy: owner })
    users[role] = user
  }
  return c.json({ orgId, doc, owner, ...users })
})
app.post('/fixture/:artifact/notify', async (c) =>
  c.json(await notifyRoom(c.env, c.req.param('artifact'), await c.req.json())),
)
// One send only, without the retries of notifyRoom (TF-10: the first purge notice must reach its caller).
app.post('/fixture/:artifact/notify-once', async (c) =>
  c.json(await sendNoticeOnce(c.env, c.req.param('artifact'), await c.req.json())),
)
// Queue a notice as notify.ts does after three failed sends, already due (the time is given, not waited for).
app.post('/fixture/:artifact/enqueue', async (c) => {
  const queued = await enqueueNotice(c.env, c.req.param('artifact'), await c.req.json(), 503, {
    now: Date.now() - 120_000,
  })
  return c.json({ queued })
})
app.get('/fixture/:artifact/outbox', async (c) => {
  const [row] = await primaryDb(c.env.DB)
    .select({ n: count() })
    .from(roomOutbox)
    .where(eq(roomOutbox.artifactId, c.req.param('artifact')))
  return c.json(row)
})
app.get('/fixture/:artifact/audit', async (c) => {
  const rows = await primaryDb(c.env.DB)
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(eq(auditLog.targetId, c.req.param('artifact')))
  return c.json(rows.map((r) => r.action))
})
// The audit rows with their detail (fix G: the repair answer reaches the route, so the audit says ok).
app.get('/fixture/:artifact/audit-detail', async (c) => {
  const rows = await primaryDb(c.env.DB)
    .select({ action: auditLog.action, detail: auditLog.detail })
    .from(auditLog)
    .where(eq(auditLog.targetId, c.req.param('artifact')))
  return c.json(rows)
})
app.get('/fixture/:artifact/quarantine', async (c) => {
  const listed = await c.env.FILES.list({ prefix: `room-quarantine/${c.req.param('artifact')}/` })
  return c.json(listed.objects.map((o) => ({ key: o.key, size: o.size })))
})
app.get('/fixture/:artifact/:op', async (c) => {
  const op = c.req.param('op')
  if (!['inspect', 'break-tail', 'restart'].includes(op)) return c.notFound()
  const ns = c.env.ROOM
  try {
    const response = await ns.get(ns.idFromName(c.req.param('artifact'))).fetch(`http://room/fixture/${op}`)
    return new Response(response.body, response)
  } catch {
    // restart: the room was aborted while answering.
    return c.json({ restarted: op === 'restart' })
  }
})

app.use('/api/*', writeFreeze, requireSameOrigin, withDb, async (c, next) => {
  const userId = c.req.header('x-fixture-session')
  if (!userId) return c.json({ error: 'no fixture session' }, 401)
  c.set('person', { via: 'session', userId, loginProvider: 'access' })
  return next()
})
app.route('/api', room)
app.route('/api', admin)

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async scheduled(controller, env, ctx) {
    await runCron(controller.cron, env, ctx)
  },
}
