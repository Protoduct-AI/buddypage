// メンション（T2b-7。SPEC v08 3章の T2b-7 の行）の経路と、コメントの中のメンション。
// 止め置きの元のソース packages/api/src/routes/mentions.test.ts（Glance。MIT）の、メンションの分（C8〜C13、C15、C16、
// S2 C2・C3・C12・C14・C16・C19・C20）を、今の表・権限・経路で書き直して戻した（stage2b.tsv の `#mentions` の行）。
// 名前は元の C 番号を残す。音声のコメントと「コメントの相手」の知らせの分は、仕様に無い（台帳の別の行）。
//
// 判定の言葉: 見られない人が候補に出ない・ID を直に書いても断られる。共有を外された人のチップは、名前を出さずに
// 「見られない人」と出る。エージェントは、頼んだ人が見られる人だけをメンションできる。メンションで、勝手に共有が広がらない。
import { beforeEach, describe, expect, test } from 'bun:test'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { DocNode } from '@app/editor'
import { comments as commentsTable, commentThreads, events, notifications, shares, users } from '../db/schema'
import type { Person } from '../types'
import { session } from './approvals.fixture.test'
import { json, makeWorld, type World } from './comments-kit.test'
import { MENTION_ROOM, mentionRoutes } from './mentions'
import { notificationRoutes } from './notifications'

const NAMES: Record<string, string> = {
  owner: '持ち主の織田',
  editor: '編集の江藤',
  commenter: 'コメントの小森',
  viewer: '閲覧の伊藤',
  admin: '管理の安達',
  member: 'メンバーの目黒',
  guestEditor: 'ゲストの源',
  guestCommenter: 'ゲストの小池',
  guestViewer: 'ゲストの伊勢',
  guestNoShare: 'ゲストの野々村',
  removed: '外された人',
  inactive: '無効の人',
}

/** 部屋の今の中身（POST /mentions が確かめる）。テストが書き換える。 */
let roomNodes: DocNode[] = []

beforeEach(() => {
  roomNodes = []
  MENTION_ROOM.read = (async () => ({
    ok: true,
    kind: 'doc',
    rev: 1,
    rulesVersion: 2,
    frozen: false,
    role: 'editor',
    form: 'editor',
    tabs: [{ id: 't1', title: '', nodes: roomNodes }],
  })) as never
})

async function world() {
  const w = await makeWorld()
  w.app.route('/api', mentionRoutes)
  w.app.route('/api', notificationRoutes)
  for (const [who, name] of Object.entries(NAMES)) {
    await w.db
      .update(users)
      .set({ name })
      .where(eq(users.id, (w.cast as unknown as Record<string, string>)[who]!))
  }
  return w
}

const token = (id: string, label = 'x') => `@[${label}](person:${id})`
const chipDoc = (...ids: string[]): DocNode[] => [
  { type: 'paragraph', content: ids.map((person) => ({ type: 'mention', attrs: { person } })) },
]

async function mentionNotices(w: World, recipient: string) {
  return w.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.recipientId, recipient)))
    .then((rows) => rows.filter((r) => r.type.startsWith('mention.')))
}

const thread = (w: World, who: Person, body: string) => w.as(who).post(`/api/artifacts/${w.cast.doc}/threads`, { body })

async function shareCount(w: World) {
  return (await w.db.select().from(shares).where(isNull(shares.revokedAt))).length
}

describe('C8 — GET /mentionable: その文書を今見られる人だけ。権限の無い人には無いのと同じ', () => {
  test('編集の人に、本文の候補（見られる人）を返す。名前だけ、メールは無い。自分は入らない', async () => {
    const w = await world()
    const res = await w.as(w.people.editor).get(`/api/artifacts/${w.cast.doc}/mentionable?in=body`)
    expect(res.status).toBe(200)
    const body = await json(res)
    const ids = new Set(body.people.map((p: { id: string }) => p.id))
    // 見られる人: 持ち主、コメント・閲覧の人、ゲストの3人（自分＝編集の人は除く）。
    expect(ids).toEqual(
      new Set([
        w.cast.owner,
        w.cast.commenter,
        w.cast.viewer,
        w.cast.guestEditor,
        w.cast.guestCommenter,
        w.cast.guestViewer,
      ]),
    )
    // 共有の無い人、組織から外された人、無効の人、組織の管理者（共有なし）、共有の無いゲストは出ない。
    for (const no of [w.cast.admin, w.cast.member, w.cast.removed, w.cast.inactive, w.cast.guestNoShare, w.cast.editor])
      expect(ids.has(no)).toBe(false)
    const text = JSON.stringify(body)
    expect(text).not.toContain('@example.com')
    for (const p of body.people) expect(Object.keys(p).sort()).toEqual(['id', 'name'])
  })

  test('権限の無い人・閲覧の人（本文に書けない）・エージェントには出さない', async () => {
    const w = await world()
    for (const who of [w.people.member, w.people.outsider, w.people.guestNoShare, w.people.removed]) {
      const res = await w.as(who).get(`/api/artifacts/${w.cast.doc}/mentionable`)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain(NAMES.owner!)
    }
    // 閲覧の人・コメントの人は本文に書けない（本文の候補は出ない）。コメントの人はコメントの候補なら出る。
    expect((await w.as(w.people.viewer).get(`/api/artifacts/${w.cast.doc}/mentionable`)).status).toBe(404)
    expect((await w.as(w.people.commenter).get(`/api/artifacts/${w.cast.doc}/mentionable`)).status).toBe(404)
    expect((await w.as(w.people.commenter).get(`/api/artifacts/${w.cast.doc}/mentionable?in=comment`)).status).toBe(200)
    expect((await w.as(w.people.viewer).get(`/api/artifacts/${w.cast.doc}/mentionable?in=comment`)).status).toBe(404)
    const agent = await w.as(w.people.keyEditor).get(`/api/artifacts/${w.cast.doc}/mentionable`)
    expect(agent.status).toBe(403)
    expect((await json(agent)).error).toBe('people_only')
  })

  test('コメントの候補は、コメントを見られる人だけ（閲覧の人は入らない）。名前で絞れる', async () => {
    const w = await world()
    const all = await json(await w.as(w.people.owner).get(`/api/artifacts/${w.cast.doc}/mentionable?in=comment`))
    const ids = new Set(all.people.map((p: { id: string }) => p.id))
    expect(ids).toEqual(new Set([w.cast.editor, w.cast.commenter, w.cast.guestEditor, w.cast.guestCommenter]))
    const some = await json(
      await w
        .as(w.people.owner)
        .get(`/api/artifacts/${w.cast.doc}/mentionable?in=comment&q=${encodeURIComponent('小')}`),
    )
    expect(some.people.map((p: { name: string }) => p.name).sort()).toEqual(['ゲストの小池', 'コメントの小森'])
    // LIKE の記号は文字として探す（全部に当たらない）。
    const pct = await json(await w.as(w.people.owner).get(`/api/artifacts/${w.cast.doc}/mentionable?in=comment&q=%25`))
    expect(pct.people).toEqual([])
  })

  test('ごみ箱の文書（S2 C20 の元: 止めた文書）では、だれも候補に出ない', async () => {
    const w = await world()
    const res = await w.as(w.people.owner).get(`/api/artifacts/${w.cast.trashed}/mentionable`)
    expect(res.status).toBe(404)
  })
})

describe('C9 — コメントのメンション: 相手に1つ。自分を入れても、自分には出ない', () => {
  test('one target, self ignored', async () => {
    const w = await world()
    const res = await thread(w, w.people.owner, `見て ${token(w.cast.commenter)} と ${token(w.cast.owner)}`)
    expect(res.status).toBe(201)
    expect((await mentionNotices(w, w.cast.commenter)).length).toBe(1)
    expect((await mentionNotices(w, w.cast.owner)).length).toBe(0)
    const [n] = await mentionNotices(w, w.cast.commenter)
    expect(n).toMatchObject({ type: 'mention.comment', artifactId: w.cast.doc, snippet: null })
    expect(n!.commentId).toBeTruthy()
  })
})

describe('C10 — 同じ人を何度書いても、知らせは1つ', () => {
  test('dedup', async () => {
    const w = await world()
    const id = w.cast.editor
    expect((await thread(w, w.people.owner, `${token(id)} ${token(id, 'y')} ${token(id)}`)).status).toBe(201)
    expect((await mentionNotices(w, id)).length).toBe(1)
  })
})

describe('C11 — 見られない人の ID を直に書くと、断られる（何も書かない）。共有は広がらない', () => {
  test('見られない人（共有なし、組織の外、外された人、閲覧の人はコメントを見られない）', async () => {
    const w = await world()
    const before = await shareCount(w)
    for (const no of [
      w.cast.member,
      w.cast.admin,
      w.cast.outsider,
      w.cast.removed,
      w.cast.inactive,
      w.cast.guestNoShare,
      w.cast.viewer,
      w.cast.guestViewer,
      'no-such-person',
    ]) {
      const res = await thread(w, w.people.owner, `hi ${token(no)}`)
      expect(`${no}: ${res.status}`).toBe(`${no}: 422`)
      const body = await json(res)
      expect(body.error).toBe('mention_not_allowed')
      // 断りの答えに、その人の名前を出さない。
      expect(JSON.stringify(body)).not.toMatch(/伊藤|目黒|安達|野々村|伊勢/)
    }
    expect((await w.db.select().from(commentThreads)).length).toBe(0)
    expect((await w.db.select().from(notifications)).length).toBe(0)
    expect(await shareCount(w)).toBe(before)
  })

  test('見られる人と見られない人が混ざっても、全部を断る', async () => {
    const w = await world()
    const res = await thread(w, w.people.owner, `${token(w.cast.editor)} ${token(w.cast.member)}`)
    expect(res.status).toBe(422)
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(0)
  })
})

describe('C12 — メンションの無いコメント: 知らせ0、コメントはできる', () => {
  test('no mentions', async () => {
    const w = await world()
    expect((await thread(w, w.people.owner, 'ふつうのコメント @小森 さん')).status).toBe(201)
    expect((await w.db.select().from(notifications)).length).toBe(0)
  })

  test('メンションの形に見えて、ID の形が合わないもの（空白入り）は、ただの文字', async () => {
    const w = await world()
    expect((await thread(w, w.people.owner, '@[x](person:a b) と @[y](person:)')).status).toBe(201)
    expect((await w.db.select().from(notifications)).length).toBe(0)
  })
})

describe('C13 — 返信のメンションも知らせる', () => {
  test('reply notifies', async () => {
    const w = await world()
    const t = await json(await thread(w, w.people.owner, '最初'))
    const res = await w.as(w.people.commenter).post(`/api/threads/${t.threadId}/replies`, {
      body: `${token(w.cast.guestCommenter)} どう思う？`,
    })
    expect(res.status).toBe(201)
    expect((await mentionNotices(w, w.cast.guestCommenter)).length).toBe(1)
  })
})

describe('C15 — 知らせを書けなくても、コメントは入る', () => {
  test('a throwing notifications insert still commits the comment + 201', async () => {
    const w = await world()
    // 知らせの表に書けなくする（D1 が断る形）。
    await w.db.run(
      sql`CREATE TRIGGER notices_down BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'notifications down'); END`,
    )
    const res = await thread(w, w.people.owner, `${token(w.cast.editor)} 見て`)
    expect(res.status).toBe(201)
    expect((await w.db.select().from(commentsTable)).length).toBe(1)
    expect((await w.db.select().from(notifications)).length).toBe(0)
  })
})

describe('C16 — 知らせの一覧は自分あてだけ。既読にできる。全部既読（S2 C16）にもメンションが入る', () => {
  test('list is caller-scoped and read marks flip', async () => {
    const w = await world()
    await thread(w, w.people.owner, `${token(w.cast.editor)} と ${token(w.cast.commenter)}`)
    const mine = await json(await w.as(w.people.editor).get('/api/notifications'))
    expect(mine.items.length).toBe(1)
    expect(mine.unread).toBe(1)
    expect(mine.items[0]).toMatchObject({ type: 'mention.comment', read: false })
    expect(mine.items[0].threadId).toBeTruthy()
    // 中身（コメントの本文）を入れない。
    expect(JSON.stringify(mine)).not.toContain('person:')
    const other = await json(await w.as(w.people.commenter).get('/api/notifications'))
    expect(other.items.length).toBe(1)
    expect(other.items[0].id).not.toBe(mine.items[0].id)
    // ほかの人の知らせは既読にできない。
    expect((await w.as(w.people.commenter).post(`/api/notifications/${mine.items[0].id}/read`)).status).toBe(404)
    expect((await w.as(w.people.editor).post(`/api/notifications/${mine.items[0].id}/read`)).status).toBe(200)
    expect((await json(await w.as(w.people.editor).get('/api/notifications'))).unread).toBe(0)
    expect((await w.as(w.people.commenter).post('/api/notifications/read-all')).status).toBe(200)
    expect((await json(await w.as(w.people.commenter).get('/api/notifications'))).unread).toBe(0)
  })
})

describe('S2 C2・C3・C19 — 持ち主のメンション、持ち主へのメンション、重複', () => {
  test('S2 C2: 持ち主が書いたメンションは相手に1つ、持ち主には無い', async () => {
    const w = await world()
    await thread(w, w.people.owner, token(w.cast.editor))
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(1)
    expect((await mentionNotices(w, w.cast.owner)).length).toBe(0)
  })

  test('S2 C3: 持ち主をメンションすると、持ち主に1つ', async () => {
    const w = await world()
    await thread(w, w.people.editor, `${token(w.cast.owner)} ${token(w.cast.owner)}`)
    expect((await mentionNotices(w, w.cast.owner)).length).toBe(1)
  })

  test('S2 C19: 指名の共有の人を2回メンションしても1つ', async () => {
    const w = await world()
    await thread(w, w.people.owner, `${token(w.cast.guestEditor)}、もう一度 ${token(w.cast.guestEditor)}`)
    expect((await mentionNotices(w, w.cast.guestEditor)).length).toBe(1)
  })
})

describe('S2 C14 — 直し・解決で、知らせを増やさない（新しく足した人だけ知らせる）', () => {
  test('同じメンションのまま直す・解決する → 増えない。新しい人を足して直す → その人に1つ', async () => {
    const w = await world()
    const t = await json(await thread(w, w.people.owner, `${token(w.cast.editor)} 見て`))
    const path = `/api/threads/${t.threadId}/comments/${t.openingCommentId}`
    expect((await w.as(w.people.owner).patch(path, { body: `${token(w.cast.editor)} 見てください` })).status).toBe(200)
    expect((await w.as(w.people.owner).patch(`/api/threads/${t.threadId}`, { status: 'resolved' })).status).toBe(200)
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(1)
    await w.as(w.people.owner).patch(`/api/threads/${t.threadId}`, { status: 'open' })
    expect(
      (await w.as(w.people.owner).patch(path, { body: `${token(w.cast.editor)} ${token(w.cast.commenter)}` })).status,
    ).toBe(200)
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(1)
    expect((await mentionNotices(w, w.cast.commenter)).length).toBe(1)
  })

  test('共有を外された人のメンションは、直しで残せる（新しく足すのではない）。足すのは断る', async () => {
    const w = await world()
    const t = await json(await thread(w, w.people.owner, `${token(w.cast.commenter)} 見て`))
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.commenter))
    const path = `/api/threads/${t.threadId}/comments/${t.openingCommentId}`
    expect((await w.as(w.people.owner).patch(path, { body: `${token(w.cast.commenter)} 見てね` })).status).toBe(200)
    const again = await thread(w, w.people.owner, `${token(w.cast.commenter)} 新しく`)
    expect(again.status).toBe(422)
  })
})

describe('S2 C20 — ごみ箱の文書には書けず、知らせも出ない', () => {
  test('trashed', async () => {
    const w = await world()
    const res = await w
      .as(w.people.owner)
      .post(`/api/artifacts/${w.cast.trashed}/threads`, { body: token(w.cast.editor) })
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(0)
  })
})

describe('S2 C12 — 共有を外された人: 知らせは見えなくなり、名前は「見られない人」（名前を返さない）', () => {
  test('外す前の知らせは、外した後は一覧にも数にも出ない。一覧の people に名前が入らない', async () => {
    const w = await world()
    await thread(w, w.people.owner, `${token(w.cast.commenter)} 見て`)
    expect((await json(await w.as(w.people.commenter).get('/api/notifications'))).unread).toBe(1)
    const list = await json(await w.as(w.people.owner).get(`/api/artifacts/${w.cast.doc}/threads`))
    expect(list.people).toEqual([{ id: w.cast.commenter, name: NAMES.commenter }])
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.commenter))
    expect((await json(await w.as(w.people.commenter).get('/api/notifications/count'))).unread).toBe(0)
    const after = await w.as(w.people.owner).get(`/api/artifacts/${w.cast.doc}/threads`)
    const text = await after.clone().text()
    expect((await json(after)).people).toEqual([])
    expect(text).not.toContain(NAMES.commenter!)
  })
})

describe('T2b-7: 保存する形に名前を残さない', () => {
  test('本文の名前は空にして持つ（表にも出来事にも名前が残らない）', async () => {
    const w = await world()
    await thread(w, w.people.owner, `@[偽の名前](person:${w.cast.editor}) 見て`)
    const [c] = await w.db.select().from(commentsTable)
    expect(c!.body).toBe(`@[](person:${w.cast.editor}) 見て`)
    const evs = await w.db.select().from(events)
    expect(JSON.stringify(evs)).not.toContain('偽の名前')
    const added = evs.find((e) => e.type === 'mention.added')
    expect(added?.payload).toEqual({
      people: [w.cast.editor],
      in: 'comment',
      thread_id: expect.any(String),
      comment_id: c!.id,
    })
  })

  test('消したコメントのメンションの知らせは出ない', async () => {
    const w = await world()
    const t = await json(await thread(w, w.people.owner, `${token(w.cast.editor)} 見て`))
    await w.as(w.people.owner).post(`/api/threads/${t.threadId}/replies`, { body: 'もう1つ' })
    expect((await json(await w.as(w.people.editor).get('/api/notifications/count'))).unread).toBe(1)
    await w.as(w.people.owner).del(`/api/threads/${t.threadId}/comments/${t.openingCommentId}`)
    expect((await json(await w.as(w.people.editor).get('/api/notifications/count'))).unread).toBe(0)
  })
})

describe('T2b-7: エージェントは、頼んだ人が見られる人だけをメンションできる', () => {
  async function sent(w: World, sender: string) {
    const t = await json(await thread(w, session(sender), '頼みます'))
    await w.db
      .update(commentThreads)
      .set({ sentToAgentAt: Date.now(), sentToAgentBy: sender })
      .where(eq(commentThreads.id, t.threadId))
    return t.threadId as string
  }

  test('送られたスレッドへの返信: コメントを見られる人は通り、見られない人は断られる。頼んだ人には知らせない', async () => {
    const w = await world()
    const threadId = await sent(w, w.cast.editor)
    const agent = w.as(w.people.keyEditor)
    const no = await agent.post(`/api/threads/${threadId}/replies`, { body: `${token(w.cast.member)} さん` })
    expect(no.status).toBe(422)
    expect((await json(no)).error).toBe('mention_not_allowed')
    const ok = await agent.post(`/api/threads/${threadId}/replies`, {
      body: `${token(w.cast.commenter)} と ${token(w.cast.editor)}`,
    })
    expect(ok.status).toBe(201)
    expect((await mentionNotices(w, w.cast.commenter)).length).toBe(1)
    // 頼んだ人（鍵の持ち主）には、メンションの知らせを出さない（自分のしたこと）。
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(0)
  })
})

describe('T2b-7: GET /people（チップの名前）', () => {
  test('今その文書を見られる人の名前だけ。見られない人は答えに入らない', async () => {
    const w = await world()
    const ids = [w.cast.editor, w.cast.member, w.cast.guestNoShare, w.cast.viewer, 'nobody', 'bad id'].join(',')
    const res = await w.as(w.people.viewer).get(`/api/artifacts/${w.cast.doc}/people?ids=${encodeURIComponent(ids)}`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.people).toEqual([
      { id: w.cast.editor, name: NAMES.editor },
      { id: w.cast.viewer, name: NAMES.viewer },
    ])
    expect(JSON.stringify(body)).not.toMatch(/目黒|野々村|example\.com/)
    // 文書を見られない人は、名前を引けない。
    expect((await w.as(w.people.member).get(`/api/artifacts/${w.cast.doc}/people?ids=${w.cast.editor}`)).status).toBe(
      404,
    )
  })
})

describe('T2b-7: POST /mentions（本文にチップを入れた人の知らせ）', () => {
  test('部屋の今の中身に、その人のチップがあるときだけ。見られない人・自分には出ない。同じ文書は1つにまとまる', async () => {
    const w = await world()
    const post = (people: string[]) => w.as(w.people.editor).post(`/api/artifacts/${w.cast.doc}/mentions`, { people })
    // チップの無い人の知らせは出ない。
    expect(await json(await post([w.cast.viewer]))).toEqual({ notified: 0 })
    roomNodes = chipDoc(w.cast.viewer, w.cast.member, w.cast.editor)
    expect(await json(await post([w.cast.viewer, w.cast.member, w.cast.editor]))).toEqual({ notified: 1 })
    expect((await mentionNotices(w, w.cast.viewer)).length).toBe(1)
    expect((await mentionNotices(w, w.cast.member)).length).toBe(0)
    expect((await mentionNotices(w, w.cast.editor)).length).toBe(0)
    // 何度頼んでも、読んでいない知らせは1つ（時刻だけ進む）。
    await post([w.cast.viewer])
    await post([w.cast.viewer])
    expect((await mentionNotices(w, w.cast.viewer)).length).toBe(1)
    const list = await json(await w.as(w.people.viewer).get('/api/notifications'))
    expect(list.items[0]).toMatchObject({ type: 'mention.body', artifact: { id: w.cast.doc } })
  })

  test('編集できない人・エージェントは頼めない。形の悪い頼みは断る', async () => {
    const w = await world()
    roomNodes = chipDoc(w.cast.editor)
    expect(
      (await w.as(w.people.commenter).post(`/api/artifacts/${w.cast.doc}/mentions`, { people: [w.cast.editor] }))
        .status,
    ).toBe(404)
    expect(
      (await w.as(w.people.keyEditor).post(`/api/artifacts/${w.cast.doc}/mentions`, { people: [w.cast.owner] })).status,
    ).toBe(403)
    for (const bad of [{}, { people: [] }, { people: ['a b'] }, { people: [w.cast.owner], extra: 1 }, []]) {
      expect((await w.as(w.people.editor).post(`/api/artifacts/${w.cast.doc}/mentions`, bad)).status).toBe(422)
    }
  })

  test('本文のメンションの知らせも、共有を外されたら見えない', async () => {
    const w = await world()
    roomNodes = chipDoc(w.cast.viewer)
    await w.as(w.people.editor).post(`/api/artifacts/${w.cast.doc}/mentions`, { people: [w.cast.viewer] })
    expect((await json(await w.as(w.people.viewer).get('/api/notifications/count'))).unread).toBe(1)
    await w.db.update(shares).set({ revokedAt: Date.now() }).where(eq(shares.subjectId, w.cast.viewer))
    expect((await json(await w.as(w.people.viewer).get('/api/notifications/count'))).unread).toBe(0)
    expect((await json(await w.as(w.people.viewer).get('/api/notifications'))).items).toEqual([])
  })
})

describe('T2b-7（レビュー1の軽2）: 同じ人・同じ文書の本文の知らせは、10分の間は一覧の上に出し直さない', () => {
  test('読んでいない知らせの時刻は、10分より前のものだけ進む', async () => {
    const w = await world()
    roomNodes = chipDoc(w.cast.viewer)
    const post = () => w.as(w.people.editor).post(`/api/artifacts/${w.cast.doc}/mentions`, { people: [w.cast.viewer] })
    await post()
    const first = (await mentionNotices(w, w.cast.viewer))[0]!
    await post()
    expect((await mentionNotices(w, w.cast.viewer))[0]!.createdAt).toBe(first.createdAt)
    // 11分前の知らせにすると、次の頼みで時刻が進む（1つのまま）。
    const old = Date.now() - 11 * 60 * 1000
    await w.db.update(notifications).set({ createdAt: old }).where(eq(notifications.id, first.id))
    await post()
    const after = await mentionNotices(w, w.cast.viewer)
    expect(after.length).toBe(1)
    expect(after[0]!.createdAt).toBeGreaterThan(old)
  })
})

