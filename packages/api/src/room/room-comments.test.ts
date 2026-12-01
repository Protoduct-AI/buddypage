// コメントの合図（T2a-8。SPEC v05 6章「コメントの配信」）: 部屋は、受け取る人ごとにコメントを読む権限を確かめ、
// 権限が下がった人には送らない（部屋の聞き直しと同じ決まり）。中身は送らない。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { CLOSE_CODES } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import { shares } from '../db/schema'
import { seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import { isRoomNotice, nudgeComments } from './notify'
import { type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'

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

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, harness }
}

const shareFor = (artifactId: string, userId: string) =>
  and(eq(shares.artifactId, artifactId), eq(shares.subjectId, userId))
const comments = (notices: unknown[]) => notices.filter((n) => (n as { type?: string }).type === 'comments')

describe('comment signal through the room (T2a-8)', () => {
  test('the notice shape is accepted', () => {
    expect(isRoomNotice({ kind: 'comments-changed' })).toBe(true)
  })

  // 止め置きの comments-realtime.test.ts の「SITE_ROOM unbound」を書き直して戻した（T2a-8。(イ)）: 部屋の束ねが無くても、
  // 合図は例外にならず、送らない。部屋が答えなくても、例外にならない。
  test('without a room binding, or when the room throws, the signal is skipped without throwing', async () => {
    expect(await nudgeComments({} as never, 'd1')).toBe(false)
    const broken = {
      ROOM: {
        idFromName: () => {
          throw new Error('down')
        },
      },
    }
    expect(await nudgeComments(broken as never, 'd1')).toBe(false)
    expect(await nudgeComments({ ROOM: {} } as never, 'not a valid id!')).toBe(false)
  })

  test('only connections whose role can read comments get the signal, and it carries no content', async () => {
    const { harness, owner, editor, commenter, viewer } = await setup()
    const people = {
      owner: await harness.connect(owner),
      editor: await harness.connect(editor),
      commenter: await harness.connect(commenter),
      viewer: await harness.connect(viewer),
    }
    const res = await harness.notify({ kind: 'comments-changed' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { sent: number }).sent).toBe(3)
    for (const who of ['owner', 'editor', 'commenter'] as const) {
      expect(comments(people[who].notices)).toEqual([{ type: 'comments' }])
    }
    expect(comments(people.viewer.notices)).toEqual([])
  })

  test('a commenter lowered to viewer stops getting the signal (after the room is told)', async () => {
    const { harness, db, doc, commenter } = await setup()
    const a = await harness.connect(commenter)
    await db.update(shares).set({ role: 'viewer' }).where(shareFor(doc, commenter))
    await harness.notify({ kind: 'access-changed' })
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
    const again = await harness.connect(commenter)
    expect(again.hello()?.role).toBe('viewer')
    await harness.notify({ kind: 'comments-changed' })
    expect(comments(a.notices)).toEqual([])
    expect(comments(again.notices)).toEqual([])
  })

  test('without an access notice, the room re-checks a stale connection before sending (lowered → nothing sent)', async () => {
    const { harness, db, doc, commenter } = await setup()
    const a = await harness.connect(commenter)
    await db.update(shares).set({ role: 'viewer' }).where(shareFor(doc, commenter))
    // 聞き直しの間（30秒）を過ぎた。知らせが欠けても、送る前に聞き直す。
    harness.control.now = NOW + 31_000
    const res = await harness.notify({ kind: 'comments-changed' })
    expect(((await res.json()) as { sent: number }).sent).toBe(0)
    expect(comments(a.notices)).toEqual([])
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
  })

  test('a revoked commenter gets no signal and the socket is closed', async () => {
    const { harness, db, doc, commenter, editor } = await setup()
    const a = await harness.connect(commenter)
    const b = await harness.connect(editor)
    await db.update(shares).set({ revokedAt: NOW }).where(shareFor(doc, commenter))
    harness.control.now = NOW + 31_000
    await harness.notify({ kind: 'comments-changed' })
    expect(comments(a.notices)).toEqual([])
    expect(a.closeCode).toBe(CLOSE_CODES.forbidden)
    expect(comments(b.notices)).toEqual([{ type: 'comments' }])
  })

  test('the signal does not touch the document (no revision, no snapshot mark)', async () => {
    const { harness, owner } = await setup()
    await harness.connect(owner)
    const before = (await harness.room.look()).store.rev
    await harness.notify({ kind: 'comments-changed' })
    expect((await harness.room.look()).store.rev).toBe(before)
  })
})
