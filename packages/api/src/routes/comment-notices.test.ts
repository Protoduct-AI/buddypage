// コメントの相手への知らせ（TM-3。SPEC v08 2a 章 X19）: 新しいスレッド（持ち主へ）と、自分が書いたスレッドへの返信。
// 止め置きの元のソース packages/api/src/routes/mentions.test.ts（Glance。MIT）の「コメントの相手」の 14 本
// （TM-3.tsv の `#comment-audience` の行。S2 C1・C4・C7〜C11・C13・C17・C18・C22、members の2本、S-A C15）を、
// X19 の形（行を書きためず、読むときにコメントの表から作る。権限は読むたびに確かめる）で書き直して戻した。
// 名前は元の C 番号を残す。元と意味が変わったものは、テストの名前の後ろに「書き直し」と理由を書いた。
//
// 元との違い（X19 の決め）:
// - 元は、コメントを書く時に「相手」（持ち主・直の共有・前に書いた人）の行を書いた。今は行を書かない。
// - 相手は2つだけ: 新しいスレッド → 持ち主。返信 → そのスレッドに人として書いたことのある人。
//   直の共有があるだけの人・組織の全員あての共有で見られるだけの人は、相手にならない。
// - 中身（スニペット・名前）は返さない。返すのは種類・時刻・文書の ID と題（今の権限で）・スレッドの ID。
import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { artifacts, comments as commentsTable, notifications, orgMembers, shares, users } from '../db/schema'
import { seedMember, seedShare, seedUser } from '../db/seed'
import type { Person } from '../types'
import { json, makeWorld, session, type World } from './comments-kit.test'
import { notificationRoutes } from './notifications'

async function world() {
  const w = await makeWorld()
  w.app.route('/api', notificationRoutes)
  return w
}

const token = (id: string) => `@[x](person:${id})`

async function newThread(w: World, who: Person, body = 'root', artifactId = w.cast.doc): Promise<string> {
  const res = await w.as(who).post(`/api/artifacts/${artifactId}/threads`, { body })
  expect(res.status).toBe(201)
  return (await json(res)).threadId as string
}

async function reply(w: World, who: Person, threadId: string, body = 'reply'): Promise<string> {
  const res = await w.as(who).post(`/api/threads/${threadId}/replies`, { body })
  expect(res.status).toBe(201)
  return (await json(res)).id as string
}

type Item = {
  id: string
  type: string
  threadId: string | null
  read: boolean
  artifact: { id: string; title: string }
}

async function list(w: World, who: Person): Promise<{ items: Item[]; unread: number }> {
  const res = await w.as(who).get('/api/notifications')
  expect(res.status).toBe(200)
  return json(res)
}

const commentItems = async (w: World, who: Person) =>
  (await list(w, who)).items.filter((i) => i.type.startsWith('comment.'))

describe('S2 C1 TRACER — 新しいスレッド（メンションなし）は、持ち主に1つ知らせる', () => {
  test('持ち主に comment.thread が1つ。スレッドの ID つき。中身・名前は返さない', async () => {
    const w = await world()
    const body = 'x'.repeat(205)
    const threadId = await newThread(w, w.people.commenter, body)
    const listed = await list(w, w.people.owner)
    expect(listed.unread).toBe(1)
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]).toMatchObject({ type: 'comment.thread', threadId, read: false })
    expect(listed.items[0]?.artifact.id).toBe(w.cast.doc)
    const text = JSON.stringify(listed)
    expect(text).not.toContain('xxxxx')
    expect(text).not.toContain('snippet')
    expect(Object.keys(listed.items[0] as object).sort()).toEqual(
      ['approvalId', 'artifact', 'createdAt', 'done', 'id', 'read', 'threadId', 'type'].sort(),
    )
  })
})

describe('S2 C4 — 返信は、スレッドを書いた人に知らせる（書き直し: 元は持ち主へ。X19 の (b) は書いた人へ）', () => {
  test('持ち主が書いたスレッドに返信 → 持ち主に comment.reply が1つ。返信した人には無い', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, threadId)
    const items = await commentItems(w, w.people.owner)
    expect(items).toEqual([expect.objectContaining({ type: 'comment.reply', threadId, read: false })])
    expect(await commentItems(w, w.people.commenter)).toEqual([])
  })
})

describe('S2 C7 — メンションとコメントの知らせは、同じコメントを指し、重ならない', () => {
  test('メンションされた人には mention.comment、持ち主には comment.thread', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter, `見て ${token(w.cast.editor)}`)
    const editor = await list(w, w.people.editor)
    expect(editor.items.map((i) => i.type)).toEqual(['mention.comment'])
    expect(editor.items[0]?.threadId).toBe(threadId)
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.thread'])
  })
})

describe('S2 C8 — 直の共有がある人（書き直し: 共有があるだけでは相手にならない。スレッドに書いた人だけ）', () => {
  test('直に共有された人は、書いていなければ何も受けない。書いた後の返信は受ける', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, threadId, 'first')
    // 編集の人（直の共有）は書いていない → 何も無い。
    expect(await commentItems(w, w.people.editor)).toEqual([])
    await reply(w, w.people.editor, threadId, 'me too')
    await reply(w, w.people.guestCommenter, threadId, 'later')
    expect((await commentItems(w, w.people.editor)).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('S2 C9 — 組織の中で見られるだけの人は、相手にならない', () => {
  test('関係のない人（共有なしのメンバー）には何も無い', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter)
    await reply(w, w.people.editor, threadId)
    for (const who of [w.people.member, w.people.admin, w.people.outsider, w.people.viewer])
      expect(await commentItems(w, who)).toEqual([])
  })
})

describe('S2 C10 — 組織の全員あての共有で見られるだけの人は、相手にならない', () => {
  test('書いていないメンバーには何も無い', async () => {
    const w = await world()
    await seedShare(w.db, { artifactId: w.cast.doc, orgId: w.cast.orgId, role: 'commenter', createdBy: w.cast.owner })
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, threadId)
    expect(await commentItems(w, w.people.member)).toEqual([])
  })
})

describe('S2 C11 — 前に書いた人も、返信の相手になる', () => {
  test('前に返信した人と、スレッドを書いた人の両方に comment.reply', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier reply')
    await reply(w, w.people.commenter, threadId, 'new reply')
    expect((await commentItems(w, w.people.editor)).map((i) => i.type)).toEqual(['comment.reply'])
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('S2 — 組織のメンバーであることを、読むたびに確かめる', () => {
  test('組織の全員あての共有で書いた人は、メンバーのうちは返信を受ける', async () => {
    const w = await world()
    await seedShare(w.db, { artifactId: w.cast.doc, orgId: w.cast.orgId, role: 'commenter', createdBy: w.cast.owner })
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.member, threadId, 'earlier reply')
    await reply(w, w.people.owner, threadId, 'new reply')
    expect((await commentItems(w, w.people.member)).map((i) => i.type)).toEqual(['comment.reply'])
  })

  test('組織から外された人は、もう受けない（行が残っていないので、消し忘れも無い）', async () => {
    const w = await world()
    await seedShare(w.db, { artifactId: w.cast.doc, orgId: w.cast.orgId, role: 'commenter', createdBy: w.cast.owner })
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.member, threadId, 'earlier reply')
    await reply(w, w.people.owner, threadId, 'before leaving')
    expect(await commentItems(w, w.people.member)).toHaveLength(1)
    await w.db
      .update(orgMembers)
      .set({ removedAt: Date.now() })
      .where(and(eq(orgMembers.orgId, w.cast.orgId), eq(orgMembers.userId, w.cast.member)))
    await reply(w, w.people.owner, threadId, 'after leaving')
    expect(await commentItems(w, w.people.member)).toHaveLength(0)
    expect((await w.as(w.people.member).get('/api/notifications/count')).status).toBe(200)
    expect((await json(await w.as(w.people.member).get('/api/notifications/count'))).unread).toBe(0)
  })
})

describe('TM-3 — 共有を外された人は、相手から外れる', () => {
  test('共有を取り消された、前に書いた人には出ない。持ち主には出る', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier reply')
    await reply(w, w.people.commenter, threadId, 'new reply')
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.editor))
    expect(await commentItems(w, w.people.editor)).toEqual([])
    expect((await json(await w.as(w.people.editor).get('/api/notifications/count'))).unread).toBe(0)
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('S2 C13 — 知らせのせいで、コメントが失敗しない（書き直し: 知らせの行を書かないので、失敗のしようが無い）', () => {
  test('コメントの経路は、相手への知らせの行を1つも書かない。一覧は読むときに作る', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter, 'still commits')
    await reply(w, w.people.editor, threadId)
    const rows = await w.db.select().from(notifications)
    expect(rows.filter((r) => r.type.startsWith('comment.'))).toEqual([])
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.thread'])
    expect((await commentItems(w, w.people.commenter)).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('S2 C17 — 無効にされた人は相手にならない（書き直し: 元は消された人にも送った。今は無効の人は何もできない）', () => {
  test('無効の人・消したコメントだけの人には出ない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    const editorComment = await reply(w, w.people.editor, threadId, 'mine')
    await reply(w, w.people.commenter, threadId, 'new')
    // 編集の人が自分のコメントを消した → もう相手ではない。
    await w.db.update(commentsTable).set({ deletedAt: Date.now() }).where(eq(commentsTable.id, editorComment))
    expect(await commentItems(w, w.people.editor)).toEqual([])
    // 持ち主を無効にする → 何も読めない（一覧にも出ない）。
    await w.db.update(users).set({ isActive: false }).where(eq(users.id, w.cast.owner))
    expect(await commentItems(w, w.people.owner)).toEqual([])
  })
})

describe('S2 C18 — 組織の全員あての共有で書いた人は、相手になる', () => {
  test('前に書いた、組織の共有の人に、後の返信が届く', async () => {
    const w = await world()
    const groupUser = await seedUser(w.db)
    await seedMember(w.db, w.cast.orgId, groupUser)
    await seedShare(w.db, { artifactId: w.cast.doc, orgId: w.cast.orgId, role: 'commenter', createdBy: w.cast.owner })
    const threadId = await newThread(w, session(groupUser))
    await reply(w, w.people.editor, threadId)
    expect((await commentItems(w, session(groupUser))).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('S2 C22 — 1つの返信で、相手のだれもが1つずつ受ける', () => {
  test('書いた人・前に書いた人に comment.reply、メンションされた人に mention.comment。だれも2つ受けない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier')
    await reply(w, w.people.commenter, threadId, `${token(w.cast.editor)} ${token(w.cast.guestCommenter)}`)
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.reply'])
    // 編集の人は、メンションが先（同じコメントの comment.reply は出ない）。
    const editor = (await list(w, w.people.editor)).items.map((i) => i.type)
    expect(editor).toEqual(['mention.comment'])
    const guest = (await list(w, w.people.guestCommenter)).items.map((i) => i.type)
    expect(guest).toEqual(['mention.comment'])
  })
})

describe('TF-8 — 同じミリ秒のコメントは、書いた順で前後を決める（重いときに、余計な返信の知らせが出ていた）', () => {
  const sameTime = async (w: World, threadId: string, at: number) =>
    w.db.update(commentsTable).set({ createdAt: at }).where(eq(commentsTable.threadId, threadId))

  test('持ち主のスレッドと編集の人の返信が同じミリ秒でも、編集の人に持ち主のコメントを「返信」として出さない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier')
    await sameTime(w, threadId, Date.now() - 1000)
    expect(await commentItems(w, w.people.editor)).toEqual([])
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.reply'])
  })

  test('自分のコメントと同じミリ秒に後から来た返信は、知らせる', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'mine')
    await reply(w, w.people.commenter, threadId, 'after')
    await sameTime(w, threadId, Date.now() - 1000)
    expect((await commentItems(w, w.people.editor)).map((i) => i.type)).toEqual(['comment.reply'])
  })

  test('S2 C22 を同じミリ秒で: だれも2つ受けない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier')
    await reply(w, w.people.commenter, threadId, `${token(w.cast.editor)} ${token(w.cast.guestCommenter)}`)
    await sameTime(w, threadId, Date.now() - 1000)
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.reply'])
    expect((await list(w, w.people.editor)).items.map((i) => i.type)).toEqual(['mention.comment'])
    expect((await list(w, w.people.guestCommenter)).items.map((i) => i.type)).toEqual(['mention.comment'])
  })

  test('ほかの人のスレッドに持ち主が同じミリ秒で返信しても、持ち主に新しいスレッドの知らせが出る', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter)
    await reply(w, w.people.owner, threadId, 'same ms')
    await sameTime(w, threadId, Date.now() - 1000)
    expect((await commentItems(w, w.people.owner)).map((i) => i.type)).toEqual(['comment.thread'])
  })
})

describe('S-A + S2 C15 — 種類が混ざらない（エージェントの返信は、送った人には agent.replied だけ）', () => {
  test('送った人には agent.replied の1つ（comment.reply に重ねない）。前に書いたほかの人には comment.reply', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.editor, threadId, 'earlier')
    // 持ち主は、編集の人の返信の知らせを読んでおく。
    expect((await w.as(w.people.owner).post(`/api/notifications/cr-${threadId}/read`)).status).toBe(200)
    expect((await w.as(w.people.owner).post(`/api/threads/${threadId}/send-to-agent`, {})).status).toBe(200)
    await new Promise((r) => setTimeout(r, 2))
    await reply(w, w.people.keyCommenter, threadId, 'agent answer')
    const owner = await list(w, w.people.owner)
    // エージェントの返信は agent.replied だけで知らせる（comment.reply は既読のまま。読んでいないのは1つ）。
    expect(owner.unread).toBe(1)
    expect(owner.items.filter((i) => !i.read).map((i) => i.type)).toEqual(['agent.replied'])
    const editor = (await list(w, w.people.editor)).items.map((i) => i.type)
    expect(editor).toEqual(['comment.reply'])
  })
})

// ---------------------------------------------------------------------------------------------
// TM-3 で足した確かめ（元のソースに無いもの）
// ---------------------------------------------------------------------------------------------

describe('TM-3 — 自分のしたことは、自分に知らせない', () => {
  test('持ち主が自分の文書にスレッドを作り、自分で返信しても、何も出ない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.owner, threadId)
    expect(await commentItems(w, w.people.owner)).toEqual([])
  })

  test('自分が最後に書いた後の返信だけ。自分で返信したら、それより前の返信は既読と同じ', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.editor)
    await reply(w, w.people.commenter, threadId, 'a')
    expect(await commentItems(w, w.people.editor)).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 2))
    await reply(w, w.people.editor, threadId, 'mine')
    expect(await commentItems(w, w.people.editor)).toEqual([])
  })

  test('自分の鍵のエージェントの返信は、エージェントのしたこととして知らせる', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter)
    await reply(w, w.people.owner, threadId)
    expect((await w.as(w.people.owner).post(`/api/threads/${threadId}/send-to-agent`, {})).status).toBe(200)
    // コメントの人の鍵のエージェントが返信 → コメントの人（スレッドを書いた人）に comment.reply。
    await reply(w, w.people.keyCommenter, threadId, 'agent')
    expect((await commentItems(w, w.people.commenter)).map((i) => i.type)).toEqual(['comment.reply'])
  })
})

describe('TM-3 — 1つのスレッドに1つ。既読の印', () => {
  test('返信が何件来ても1つ。既読にすると消えず read、次の返信で読んでいないに戻る', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, threadId, '1')
    await reply(w, w.people.editor, threadId, '2')
    let items = await commentItems(w, w.people.owner)
    expect(items).toHaveLength(1)
    expect(items[0]?.id).toBe(`cr-${threadId}`)
    expect((await w.as(w.people.owner).post(`/api/notifications/${items[0]?.id}/read`)).status).toBe(200)
    items = await commentItems(w, w.people.owner)
    expect(items[0]?.read).toBe(true)
    expect((await list(w, w.people.owner)).unread).toBe(0)
    await new Promise((r) => setTimeout(r, 2))
    await reply(w, w.people.commenter, threadId, '3')
    items = await commentItems(w, w.people.owner)
    expect(items[0]?.read).toBe(false)
    expect((await list(w, w.people.owner)).unread).toBe(1)
  })

  test('すべて既読にすると、コメントの知らせも既読。ほかの人の知らせの ID では既読にできない', async () => {
    const w = await world()
    await newThread(w, w.people.commenter)
    const threadId = await newThread(w, w.people.owner)
    await reply(w, w.people.commenter, threadId)
    expect((await list(w, w.people.owner)).unread).toBe(2)
    // コメントの人は、持ち主の知らせ（新しいスレッド）を既読にできない（見えないものは 404）。
    const ownerItems = await commentItems(w, w.people.owner)
    const threadItem = ownerItems.find((i) => i.type === 'comment.thread')
    expect((await w.as(w.people.commenter).post(`/api/notifications/${threadItem?.id}/read`)).status).toBe(404)
    expect((await list(w, w.people.owner)).unread).toBe(2)
    expect((await w.as(w.people.owner).post('/api/notifications/read-all')).status).toBe(200)
    expect((await list(w, w.people.owner)).unread).toBe(0)
    // 印の行は、一覧に出ない。
    expect((await list(w, w.people.owner)).items.every((i) => i.type !== 'comment.seen')).toBe(true)
  })

  test('ごみ箱の中の文書・消したコメントの新しいスレッドは出ない', async () => {
    const w = await world()
    const threadId = await newThread(w, w.people.commenter)
    expect(await commentItems(w, w.people.owner)).toHaveLength(1)
    const root = await w.db.select().from(commentsTable).where(eq(commentsTable.threadId, threadId))
    await w.db.update(commentsTable).set({ deletedAt: Date.now() }).where(eq(commentsTable.id, root[0]!.id))
    expect(await commentItems(w, w.people.owner)).toHaveLength(0)
    await newThread(w, w.people.commenter, 'again')
    expect(await commentItems(w, w.people.owner)).toHaveLength(1)
    await w.db.update(artifacts).set({ deletedAt: Date.now() }).where(eq(artifacts.id, w.cast.doc))
    expect(await commentItems(w, w.people.owner)).toHaveLength(0)
  })
})
