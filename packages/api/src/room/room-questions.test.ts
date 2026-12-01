// 質問のカードの合図（T2a-10。SPEC v05 6章「質問のカード」）: 部屋は、受け取る人ごとに権限を確かめ、文書を編集できる
// 接続にだけ、中身の無い合図を送る（閲覧・コメントの人には、カードがあることも知らせない）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { CLOSE_CODES } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import { shares } from '../db/schema'
import { seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import { isRoomNotice, nudgeQuestions } from './notify'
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

const signals = (notices: unknown[]) => notices.filter((n) => (n as { type?: string }).type === 'questions')

describe('questions signal through the room (T2a-10)', () => {
  test('the notice shape is accepted; without a room binding the signal is skipped without throwing', async () => {
    expect(isRoomNotice({ kind: 'questions-changed' })).toBe(true)
    expect(await nudgeQuestions({} as never, 'd1')).toBe(false)
    expect(await nudgeQuestions({ ROOM: {} } as never, 'not a valid id!')).toBe(false)
  })

  test('only connections that can edit get the signal (not commenters or viewers), and it carries no content', async () => {
    const { harness, owner, editor, commenter, viewer, guestEditor } = await setup()
    const people = {
      owner: await harness.connect(owner),
      editor: await harness.connect(editor),
      guestEditor: await harness.connect(guestEditor),
      commenter: await harness.connect(commenter),
      viewer: await harness.connect(viewer),
    }
    const res = await harness.notify({ kind: 'questions-changed' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { sent: number }).sent).toBe(3)
    for (const who of ['owner', 'editor', 'guestEditor'] as const) {
      expect(signals(people[who].notices)).toEqual([{ type: 'questions' }])
    }
    expect(signals(people.commenter.notices)).toEqual([])
    expect(signals(people.viewer.notices)).toEqual([])
  })

  test('an editor lowered to commenter gets no signal, even without an access notice (stale connection re-checked)', async () => {
    const { harness, db, doc, editor } = await setup()
    const a = await harness.connect(editor)
    await db
      .update(shares)
      .set({ role: 'commenter' })
      .where(and(eq(shares.artifactId, doc), eq(shares.subjectId, editor)))
    harness.control.now = NOW + 31_000
    const res = await harness.notify({ kind: 'questions-changed' })
    expect(((await res.json()) as { sent: number }).sent).toBe(0)
    expect(signals(a.notices)).toEqual([])
    expect(a.closeCode).toBe(CLOSE_CODES.roleChanged)
  })

  test('the signal does not touch the document', async () => {
    const { harness, owner } = await setup()
    await harness.connect(owner)
    const before = (await harness.room.look()).store.rev
    await harness.notify({ kind: 'questions-changed' })
    expect((await harness.room.look()).store.rev).toBe(before)
  })
})
