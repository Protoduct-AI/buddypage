// T2a-2 の workerd のテスト（test/workerd/room-editor.test.ts）だけが立てる Worker。本体の入口からは読み込まない。
// T1-4a の Worker（接続券・部屋の経路・配役）をそのまま使い、部屋のクラスだけを、行き先の形を切り替えられるものにする。
//   - 行き先の形（`docRulesTarget`）: 部屋の SQLite の `fixture_target` に置いた値（既定は 2 = エディターの形）。
//     段1の文書を作るときだけ 1 にする（本体の既定は、画面のエディターが入るまで 1）。
//   - 読む口（本体の `readRoom`）と、版の行を読む入口を足す。
import { asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { primaryDb } from '../../../src/db/client'
import { versions } from '../../../src/db/schema'
import { readRoom } from '../../../src/doc/read/room'
import base, { RoomFixture } from './t1-4a-worker.mjs'

export class EditorRoomFixture extends RoomFixture {
  tuning() {
    let target = 2
    try {
      const row = this.ctx.storage.sql.exec('SELECT v FROM fixture_target').toArray()[0]
      if (row) target = Number(row.v)
    } catch {
      // 表が無い: 既定
    }
    return { ...super.tuning(), docRulesTarget: target }
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/fixture/target') {
      const v = Number(url.searchParams.get('v'))
      if (v !== 1 && v !== 2) return Response.json({}, { status: 400 })
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS fixture_target (v INTEGER NOT NULL)')
      this.ctx.storage.sql.exec('DELETE FROM fixture_target')
      this.ctx.storage.sql.exec('INSERT INTO fixture_target VALUES (?)', v)
      return Response.json({ ok: true })
    }
    return super.fetch(request)
  }
}

const app = new Hono()
app.post('/t2a2/:artifact/target', async (c) => {
  const ns = c.env.ROOM
  const res = await ns
    .get(ns.idFromName(c.req.param('artifact')))
    .fetch(`http://room/fixture/target?v=${c.req.query('v')}`)
  return new Response(res.body, res)
})
app.get('/t2a2/:artifact/read', async (c) =>
  c.json(await readRoom(c.env, c.req.param('artifact'), { userId: c.req.query('user') ?? '', kind: 'doc' })),
)
app.get('/t2a2/:artifact/versions', async (c) => {
  const rows = await primaryDb(c.env.DB)
    .select({
      versionNo: versions.versionNo,
      trigger: versions.trigger,
      contentFormat: versions.contentFormat,
      storageKey: versions.storageKey,
    })
    .from(versions)
    .where(eq(versions.artifactId, c.req.param('artifact')))
    .orderBy(asc(versions.versionNo))
  return c.json(rows)
})
app.get('/t2a2/object', async (c) => {
  const object = await c.env.FILES.get(c.req.query('key') ?? '')
  if (!object) return c.json({}, 404)
  return new Response(object.body)
})
app.all('*', (c) => base.fetch(c.req.raw, c.env, c.executionCtx))

export default app
