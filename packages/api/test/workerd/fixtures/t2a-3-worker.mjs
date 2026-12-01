// T2a-3 の workerd のテスト（test/workerd/doc-ops.test.ts）だけが立てる Worker。本体の入口からは読み込まない。
// T2a-2 の Worker（行き先の形を切り替えられる部屋。既定はエディターの形）に、次を足す:
//   - 文字を救う仕組みの入り切り（部屋の SQLite の `fixture_rescue`。既定は入り。0 で切る）
//   - エージェントの書き込みの入口（本体の doc_edit が呼ぶのと同じ、部屋の `/internal/edit`。T2a-4 の経路の代わり）
//   - 出来事（D1 の events）を読む入口
import { asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { primaryDb } from '../../../src/db/client'
import { events } from '../../../src/db/schema'
import { ROOM_HEADER, ROOM_PATH, roomRequest } from '../../../src/room/wire'
import base, { EditorRoomFixture } from './t2a-2-worker.mjs'

export class DocOpsRoomFixture extends EditorRoomFixture {
  tuning() {
    let ttl = 60_000
    try {
      const row = this.ctx.storage.sql.exec('SELECT v FROM fixture_rescue').toArray()[0]
      if (row) ttl = Number(row.v)
    } catch {
      // 表が無い: 既定
    }
    return { ...super.tuning(), rescueTtlMs: ttl }
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/fixture/rescue') {
      const v = Number(url.searchParams.get('ttl'))
      if (!Number.isFinite(v) || v < 0) return Response.json({}, { status: 400 })
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_rescue (v INTEGER NOT NULL)')
      this.ctx.storage.sql.exec('DELETE FROM fixture_rescue')
      this.ctx.storage.sql.exec('INSERT INTO fixture_rescue VALUES (?)', v)
      return Response.json({ ok: true })
    }
    return super.fetch(request)
  }
}

const stub = (c) => c.env.ROOM.get(c.env.ROOM.idFromName(c.req.param('artifact')))

const app = new Hono()
app.post('/t2a3/:artifact/rescue', async (c) => {
  const res = await stub(c).fetch(`http://room/fixture/rescue?ttl=${c.req.query('ttl')}`)
  return new Response(res.body, res)
})
app.post('/t2a3/:artifact/edit', async (c) => {
  const id = c.req.param('artifact')
  const res = await stub(c).fetch(
    roomRequest(id, ROOM_PATH.edit, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [ROOM_HEADER.user]: c.req.query('user') ?? '',
        [ROOM_HEADER.kind]: 'doc',
      },
      body: await c.req.text(),
    }),
  )
  return new Response(res.body, res)
})
app.get('/t2a3/:artifact/events', async (c) => {
  const rows = await primaryDb(c.env.DB)
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(eq(events.artifactId, c.req.param('artifact')))
    .orderBy(asc(events.seq))
  return c.json(rows)
})
app.all('*', (c) => base.fetch(c.req.raw, c.env, c.executionCtx))

export default app
