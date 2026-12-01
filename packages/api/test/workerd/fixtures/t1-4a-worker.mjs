// This worker is only started by the local workerd tests. No fixture endpoints are mounted in the app.
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { ArtifactRoom } from '../../../src/index'
import { onError, primaryDb, withDb } from '../../../src/db/client'
import { artifacts, events, orgMembers, shares } from '../../../src/db/schema'
import { editBoardRoom } from '../../../src/board/ops/room-edit'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../../../src/db/seed'
import { notifyRoom } from '../../../src/room/notify'
import { room } from '../../../src/routes/room'
import { requireSameOrigin } from '../../../src/middleware/csrf'
import { securityHeaders } from '../../../src/middleware/security-headers'
import { writeFreeze } from '../../../src/middleware/write-freeze'

export class RoomFixture extends ArtifactRoom {
  #instance = crypto.randomUUID()
  #failApply = false
  #failSave = false

  tuning() {
    // 部屋の芯のテスト（room.test.ts、room-recovery.test.ts。形に依らない: 券、権限、閉じ方、取引の巻き戻し、休眠、
    // 完全削除、修復、知らせの箱）なので、中身の代わりに段1の素の文字を使い、行き先を段1の形（1）に明示して固定する
    // （T2a-12 で分けた）。本体の既定（エディターの形）は、t2a-2-worker.mjs の EditorRoomFixture が上書きし、
    // room-editor.test.ts・doc-ops.test.ts・mcp-doc.test.ts が回す。エディターの形での保存・当てる失敗の巻き戻しは、
    // bun の src/room/room-faults.editor.test.ts。
    return { ...super.tuning(), recheckMs: 1500, docRulesTarget: 1 }
  }

  applyToDocument(update, origin) {
    if (this.#failApply) throw new Error('fixture apply failure')
    super.applyToDocument(update, origin)
  }

  persist(update, extra) {
    if (this.#failSave) {
      this.#failSave = false
      return super.persist(update, () => {
        throw new Error('fixture save failure')
      })
    }
    return super.persist(update, extra)
  }

  async fetch(request) {
    switch (new URL(request.url).pathname) {
      case '/fixture/inspect':
        await this.__unsafe_ensureInitialized()
        return Response.json({ instance: this.#instance, ...(await this.inspect()) })
      case '/fixture/blob': {
        const bytes = Number(new URL(request.url).searchParams.get('bytes'))
        if (![1_048_576, 2_000_000, 2_097_152, 3_145_728].includes(bytes)) return Response.json({}, { status: 400 })
        const length = this.ctx.storage.transactionSync(() => {
          const sql = this.ctx.storage.sql
          sql.exec('CREATE TABLE IF NOT EXISTS blob_probe (data BLOB NOT NULL)')
          sql.exec('INSERT INTO blob_probe VALUES (?)', new ArrayBuffer(bytes))
          const { length } = sql.exec('SELECT length(data) AS length FROM blob_probe').one()
          sql.exec('DELETE FROM blob_probe')
          return length
        })
        return Response.json({ length })
      }
      case '/fixture/fail-save':
        this.#failSave = true
        return Response.json({ ok: true })
      case '/fixture/fail-apply':
        this.#failApply = true
        return Response.json({ ok: true })
      default:
        return super.fetch(request)
    }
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
  const outsider = await seedUser(db, { id: id() })
  await seedMember(db, orgId, owner)
  const doc = await seedArtifact(db, { id: id(), orgId, ownerId: owner })
  const board = await seedArtifact(db, { id: id(), orgId, ownerId: owner, kind: 'board' })
  const users = {}
  for (const role of ['editor', 'viewer', 'commenter']) {
    const user = await seedUser(db, { id: id() })
    await seedMember(db, orgId, user)
    await seedShare(db, { id: id(), role, artifactId: doc, userId: user, createdBy: owner })
    // T3a-2: ボードにも同じ役割で共有する（test/workerd/board.test.ts。ほかのテストはボードを持ち主だけで使う）。
    await seedShare(db, { id: id(), role, artifactId: board, userId: user, createdBy: owner })
    users[role] = user
  }
  return c.json({ orgId, doc, board, owner, outsider, ...users })
})

app.post('/fixture/:artifact/change', async (c) => {
  const { userId, role, action, orgId, expiresAt } = await c.req.json()
  const id = c.req.param('artifact')
  const db = primaryDb(c.env.DB)
  const now = Date.now()
  if (action === 'remove') {
    await db
      .update(orgMembers)
      .set({ removedAt: now })
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
  } else {
    await db
      .update(shares)
      .set({ role, expiresAt, revokedAt: action === 'revoke' ? now : undefined })
      .where(and(eq(shares.artifactId, id), eq(shares.subjectId, userId)))
  }
  return c.json({ ok: true })
})
app.post('/fixture/:artifact/notify', async (c) =>
  c.json(await notifyRoom(c.env, c.req.param('artifact'), await c.req.json())),
)
app.get('/fixture/:artifact/:op', async (c) => {
  const op = c.req.param('op')
  if (!['inspect', 'fail-save', 'fail-apply', 'blob'].includes(op)) return c.notFound()
  const ns = c.env.ROOM
  const url = new URL(`http://room/fixture/${op}`)
  url.search = new URL(c.req.url).search
  const response = await ns.get(ns.idFromName(c.req.param('artifact'))).fetch(url)
  return new Response(response.body, response)
})

// T3a-3: エージェントのボードの書き込み（本体の board_edit が使う `editBoardRoom` を、そのまま呼ぶ。鍵の「誰か」で）。
app.post('/t3a3/:artifact/edit', async (c) => {
  const person = {
    via: 'api_key',
    userId: c.req.query('user') ?? '',
    credentialId: 'key-t3a3',
    scopes: ['artifacts:write'],
  }
  const answer = await editBoardRoom(c.env, c.req.param('artifact'), person, await c.req.json())
  return c.json(answer.body, answer.status)
})
// T3a-3: 出来事（board.changed）と、最後に直した人の列。
app.get('/t3a3/:artifact/state', async (c) => {
  const db = primaryDb(c.env.DB)
  const id = c.req.param('artifact')
  const rows = await db
    .select({ type: events.type, payload: events.payload, actorVia: events.actorVia, actorUserId: events.actorUserId })
    .from(events)
    .where(eq(events.artifactId, id))
    .orderBy(asc(events.seq))
  const [last] = await db
    .select({ via: artifacts.lastEditorVia, userId: artifacts.lastEditorUserId, at: artifacts.lastEditedAt })
    .from(artifacts)
    .where(eq(artifacts.id, id))
  return c.json({ events: rows, last })
})

app.use('/api/*', writeFreeze, requireSameOrigin, withDb, async (c, next) => {
  const userId = c.req.header('x-fixture-session')
  if (!userId) return c.json({ error: 'no fixture session' }, 401)
  c.set('person', { via: 'session', userId, loginProvider: 'access' })
  return next()
})
app.route('/api', room)

export default app
