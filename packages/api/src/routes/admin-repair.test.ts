// T1-4b: POST /api/admin/artifacts/:id/room/repair（部屋の点検と修復。組織の管理者だけ）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { API_STATUS, apiError } from '@app/shared'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifacts, auditLog } from '../db/schema'
import { seedCast } from '../db/seed'
import type { RoomLogCheck } from '../room/repair'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { admin } from './admin'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
})

const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })

async function world() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db })
  harness.control.now = NOW
  rooms.push(harness)
  const a = await harness.connect(cast.owner)
  a.text.insert(0, 'secret body text')
  await harness.settle()
  harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
  harness.wake()

  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('*', async (c, next) => {
    c.set('db', db)
    const header = c.req.header('x-test-person')
    if (!header) return c.json(apiError('unauthorized', 'Sign in to continue.'), API_STATUS.unauthorized)
    c.set('person', JSON.parse(header) as Person)
    await next()
  })
  app.route('/api', admin)
  const roomCalls: string[] = []
  const env = {
    ROOM: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (r: Request) => {
          roomCalls.push(new URL(r.url).pathname)
          return harness.room.fetch(r)
        },
      }),
    },
  } as unknown as AppEnv['Bindings']
  const post = (person: Person | null, body: unknown, id: string = cast.doc) =>
    app.request(
      `https://app.example.com/api/admin/artifacts/${id}/room/repair`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(person ? { 'x-test-person': JSON.stringify(person) } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    )
  return { db, cast, harness, post, roomCalls }
}

describe('POST /api/admin/artifacts/:id/room/repair', () => {
  test('only an organization admin or owner, signed in, can use it; everyone else sees the same 404 and the room is not touched', async () => {
    const w = await world()
    const refused: Person[] = [
      session(w.cast.owner),
      session(w.cast.editor),
      session(w.cast.member),
      session(w.cast.outsider),
      session(w.cast.removed),
      { via: 'api_key', userId: w.cast.admin, scopes: ['artifacts:read', 'artifacts:write'], credentialId: 'k1' },
    ]
    for (const person of refused) {
      const res = await w.post(person, { mode: 'check' })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(apiError('not_found', 'There is nothing at this address.'))
    }
    expect((await w.post(session(w.cast.admin), { mode: 'check' }, 'missing')).status).toBe(404)
    expect(w.roomCalls).toEqual([])
    expect((await w.post(null, { mode: 'check' })).status).toBe(401)
    expect((await w.post(session(w.cast.admin), { mode: 'wipe' })).status).toBe(400)
    expect((await w.post(session(w.cast.admin), { mode: 'quarantine', expectHash: 'short' })).status).toBe(400)
  })

  test('a document in the trash cannot be repaired (the same 404, and the room is not touched)', async () => {
    const w = await world()
    await w.db
      .update(artifacts)
      .set({ deletedAt: NOW - 1000 })
      .where(eq(artifacts.id, w.cast.doc))
    for (const who of [w.cast.admin, w.cast.orgOwner]) {
      const res = await w.post(session(who), { mode: 'check' })
      expect(res.status).toBe(404)
    }
    expect(w.roomCalls).toEqual([])
  })

  test('an admin checks and repairs; every use is audited with counts and a hash, never the content', async () => {
    const w = await world()
    for (const who of [w.cast.admin, w.cast.orgOwner]) {
      const res = await w.post(session(who), { mode: 'check' })
      expect(res.status).toBe(200)
      expect(await res.clone().text()).not.toContain('secret')
    }
    const { check } = (await (await w.post(session(w.cast.admin), { mode: 'check' })).json()) as {
      check: RoomLogCheck
    }
    // 記録は3つ: 部屋が新しい文書に入れた空の段落（本体の既定のエディターの形。T2a-12 で既定にそろえた）、打った字、壊れた行。
    expect(check).toMatchObject({ records: 3, bad: [{ reason: 'apply' }] })
    const refused = await w.post(session(w.cast.admin), { mode: 'quarantine', expectHash: '0'.repeat(64) })
    expect(refused.status).toBe(409)
    const res = await w.post(session(w.cast.admin), { mode: 'quarantine', expectHash: check.hash })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, quarantined: 1 })
    expect(w.roomCalls.every((p) => p === '/internal/repair')).toBe(true)

    const audits = await w.db.select().from(auditLog).where(eq(auditLog.targetId, w.cast.doc))
    const uses = audits.filter((a) => a.action.startsWith('room.repair.'))
    expect(uses.map((a) => a.action)).toEqual([
      'room.repair.check',
      'room.repair.check',
      'room.repair.check',
      'room.repair.quarantine',
      'room.repair.quarantine',
    ])
    expect(uses.at(-1)).toMatchObject({
      actorVia: 'session',
      actorUserId: w.cast.admin,
      detail: { status: 200, ok: true, quarantined: 1, records: 3, bad: 1, hash: check.hash },
    })
    expect(uses[3]).toMatchObject({ detail: { status: 409, ok: false, error: 'hash_mismatch' } })
    expect(JSON.stringify(audits)).not.toContain('secret')
    w.harness.wake()
    expect(await w.harness.readText(w.cast.owner)).toBe('secret body text')
  })
})
