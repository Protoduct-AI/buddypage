// T3a-3: エージェントのボードの書き込みを、部屋が当てる（SPEC v06 2.3、3章 T3a-3 の行、3a 章 R14〜R16）。
// 本物の部屋（room.ts）を偽の実行環境に載せ、`/internal/edit`（本体の board_edit が呼ぶのと同じ口）に依頼を送る。人は、画面と
// 同じ `@app/ykv` の書き方でつなぐ。配置の計算そのものは `@app/board` のテスト（packages/board/test）。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import {
  type BoardElement,
  type BoardRequest,
  boardKv,
  checkLayout,
  isUntouched,
  readElements,
  seededRng,
  semOf,
} from '@app/board'
import { SAMPLES } from '@app/board/samples'
import { and, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../../db/actor'
import { artifacts, events } from '../../db/schema'
import { seedArtifact, seedCast, seedShare } from '../../db/seed'
import type { RoomTuning } from '../../room/room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../../room/wire'
import { makeDb } from '../../test/harness'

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

async function setup(tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'board' })
  for (const [who, role] of [
    [cast.editor, 'editor'],
    [cast.commenter, 'commenter'],
    [cast.viewer, 'viewer'],
  ] as const) {
    await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const harness = makeRoomHarness(Room, {
    artifactId: id,
    db,
    tuning: { lastEditSameMs: 0, lastEditSwitchMs: 0, ...tuning },
  })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string) => harness.connect(user, { kind: 'board' })
  // biome-ignore lint/suspicious/noExplicitAny: 答えの JSON を、テストの中で読む
  type Answer = { status: number; body: any }
  /** エージェントの書き込み（本体の board_edit と同じく、「誰か」の列を添える）。 */
  const edit = async (
    body: Record<string, unknown>,
    o: { user?: string; kind?: string; actor?: boolean } = {},
  ): Promise<Answer> => {
    const user = o.user ?? cast.editor
    const sent = o.actor === false ? body : { ...body, actor: agentOf(user) }
    const res = await harness.state.event(
      () =>
        harness.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: id,
              [ROOM_HEADER.user]: user,
              [ROOM_HEADER.kind]: o.kind ?? 'board',
            },
            body: JSON.stringify(sent),
          }),
        ),
      { reply: true },
    )
    const out = { status: res.status, body: await res.json() }
    await harness.settle()
    return out
  }
  const rev = async () => (await harness.room.look()).store.rev as number
  const els = (includeDeleted = false) => readElements(harness.room.document, { includeDeleted })
  const get = (eid: string) => boardKv(harness.room.document).get(eid) as BoardElement | undefined
  const boardEvents = async () =>
    db
      .select()
      .from(events)
      .where(and(eq(events.artifactId, id), eq(events.type, 'board.changed')))
      .orderBy(events.seq)
  const lastEdit = async () => {
    const [r] = await db
      .select({
        at: artifacts.lastEditedAt,
        via: artifacts.lastEditorVia,
        userId: artifacts.lastEditorUserId,
        credentialId: artifacts.lastEditorCredentialId,
      })
      .from(artifacts)
      .where(eq(artifacts.id, id))
    return r
  }
  return { ...cast, db, id, harness, connect, edit, rev, els, get, boardEvents, lastEdit }
}

const agentOf = (userId: string) =>
  actorOf({ via: 'api_key', userId, credentialId: 'key-abc', scopes: ['artifacts:read', 'artifacts:write'] } as never)

const idem = (n: number, h = 1) => ({ mark: n.toString(16).padStart(64, '0'), hash: h.toString(16).padStart(64, 'a') })

/** 人が動かす（画面と同じ書き方: 要素まるごと、version を上げて）。 */
function personMoves(c: FakeClient, e: BoardElement, dx: number, dy: number): BoardElement {
  const next = { ...e, x: e.x + dx, y: e.y + dy, version: (Number(e.version) || 0) + 1 }
  boardKv(c.doc).set(e.id, next)
  return next
}
function personWrites(c: FakeClient, e: BoardElement, patch: Partial<BoardElement>): BoardElement {
  const next = { ...e, ...patch, version: (Number(e.version) || 0) + 1 } as BoardElement
  boardKv(c.doc).set(e.id, next)
  return next
}

const notesIn = (list: BoardElement[], section: string) =>
  list.filter((e) => semOf(e)?.kind === 'note' && e.frameId === section)
const textOfNote = (list: BoardElement[], note: string) =>
  list.find((e) => e.type === 'text' && e.containerId === note) as BoardElement
/** 重なり0・はみ出し0（見積もりで。`@app/board` の checkLayout）。 */
const problemsOf = (list: BoardElement[]) => checkLayout(list)

const SECTION_BOARD: BoardRequest = {
  title: 'ふりかえり',
  layout: { type: 'column' },
  units: [
    { type: 'section', id: 'sec_a', title: '困ったこと', color: 'pink', notes: ['棚の番号', '入荷の日'] },
    { type: 'section', id: 'sec_b', title: 'うまくいったこと', color: 'green', notes: ['2人1組'] },
    { type: 'flow', id: 'flow_1', title: '流れ', steps: ['受ける', '数える', '入れる'] },
  ],
}

describe('作る（create）と、足す（add_note・add_unit）: 重なり0・はみ出し0', () => {
  test('空のボードに見本7種を置くと、重なり0・はみ出し0。人と部屋が同じ要素を読む。2回目の create は断る', async () => {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const s = await setup()
      const a = await s.connect(s.editor)
      const res = await s.edit({ create: sample })
      expect([name, res.status]).toEqual([name, 200])
      expect(res.body.summary.added).toBeGreaterThan(0)
      expect(res.body.version).toBe(await s.rev())
      expect([name, problemsOf(s.els())]).toEqual([name, []])
      expect(readElements(a.doc, { includeDeleted: true })).toEqual(s.els(true))
      // 作ったばかりのボードは、人が触っていない（全部、サーバーが置いたまま）。
      expect(s.els().every((e) => isUntouched(e))).toBe(true)
      const again = await s.edit({ create: sample })
      expect(again.status).toBe(409)
      expect(again.body.error).toBe('board_not_empty')
    }
  })

  test('既存のボードのセクションに付箋を40枚足していっても、毎回、重なり0・はみ出し0（下へ広げ、下のものを押す）', async () => {
    const s = await setup()
    expect((await s.edit({ create: SECTION_BOARD })).status).toBe(200)
    const placed = new Set<string>()
    for (let i = 0; i < 40; i++) {
      const section = i % 3 === 2 ? 'sec_b' : 'sec_a'
      const text =
        i % 5 === 0
          ? `長めの付箋 ${i}: 来月からは本部で決めた番号にそろえ、古いシールをはがしてから貼る`
          : `付箋 ${i} 😀`
      const res = await s.edit({ base_version: await s.rev(), ops: [{ op: 'add_note', section, text }] })
      expect(res.status).toBe(200)
      placed.add(res.body.results[0].placed)
      expect([i, problemsOf(s.els())]).toEqual([i, []])
    }
    expect(notesIn(s.els(), 'sec_a').length).toBe(2 + 27)
    expect(placed.has('section-grown-down')).toBe(true)
  })

  test('add_unit は、今ある要素のどれとも重ならない空きに置く', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [
        {
          op: 'add_unit',
          unit: {
            type: 'timeline',
            items: [
              { date: '4月', title: '始める' },
              { date: '5月', title: '見直す' },
            ],
          },
        },
        { op: 'add_unit', unit: { type: 'section', title: '次にすること', notes: ['A', 'B', 'C'] } },
      ],
    })
    expect(res.status).toBe(200)
    expect(problemsOf(s.els())).toEqual([])
  })
})

describe('人が置いた・動かした要素は動かさない', () => {
  test('人が動かした付箋は、セクションを広げるための押し出しで動かない。足した付箋もそれと重ならない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const p = await s.connect(s.editor)
    // sec_b の付箋（sec_a の下にある）を、人が少し動かす。中の文字もいっしょ（画面は箱と文字を一緒に動かす）。
    const note = notesIn(s.els(), 'sec_b')[0] as BoardElement
    const text = textOfNote(s.els(), note.id)
    // 枠の中で、少しだけ（枠の余白は 16px）。
    personMoves(p, note, 8, 6)
    personMoves(p, text, 8, 6)
    await s.harness.settle()
    const moved = s.get(note.id) as BoardElement
    expect(isUntouched(moved)).toBe(false)
    expect(problemsOf(s.els())).toEqual([])
    // sec_a に付箋を足し続ける（下に広げる: 下の sec_b は押したいが、人が動かした付箋があるので動かせない）。
    for (let i = 0; i < 12; i++) {
      const res = await s.edit({
        base_version: await s.rev(),
        ops: [{ op: 'add_note', section: 'sec_a', text: `足す ${i}` }],
      })
      expect(res.status).toBe(200)
      const now = s.get(note.id) as BoardElement
      expect([now.x, now.y, now.width, now.height]).toEqual([moved.x, moved.y, moved.width, moved.height])
      expect(problemsOf(s.els())).toEqual([])
    }
  })

  test('人が描いた要素（印なし）は押さない。囲まれたセクションの付箋は、枠の外に置いて答えで知らせる（outside-section）', async () => {
    const s = await setup()
    await s.edit({
      create: { units: [{ type: 'section', id: 'box', title: '囲まれた', notes: ['1', '2', '3', '4'] }] },
    })
    const frame = s.get('box') as BoardElement
    const p = await s.connect(s.editor)
    // 人が、枠の下と右に、ぴったり四角を描く（印なし）。
    const rect = (eid: string, x: number, y: number, w: number, h: number) =>
      boardKv(p.doc).set(eid, {
        ...(s.els()[0] as BoardElement),
        id: eid,
        type: 'rectangle',
        x,
        y,
        width: w,
        height: h,
        frameId: null,
        containerId: null,
        boundElements: null,
        customData: undefined,
        index: `b${eid.replace('_', '')}`,
        version: 1,
      })
    rect('wall_b', frame.x - 50, frame.y + frame.height + 2, frame.width + 400, 40)
    rect('wall_r', frame.x + frame.width + 2, frame.y - 60, 40, frame.height + 200)
    await s.harness.settle()
    expect(p.rejections()).toEqual([])
    const walls = ['wall_b', 'wall_r'].map((w) => JSON.stringify(s.get(w)))
    const out: string[] = []
    for (let i = 0; i < 8; i++) {
      const res = await s.edit({
        base_version: await s.rev(),
        ops: [{ op: 'add_note', section: 'box', text: `n${i}` }],
      })
      expect(res.status).toBe(200)
      out.push(res.body.results[0].placed)
      if (res.body.results[0].placed === 'outside-section') expect(res.body.results[0].warnings?.length).toBe(1)
    }
    expect(out).toContain('outside-section')
    expect(['wall_b', 'wall_r'].map((w) => JSON.stringify(s.get(w)))).toEqual(walls)
    // 足した付箋は、人の四角とも枠とも重ならない（人の四角どうし・枠との接しは、人が描いたもの）。
    const added = s
      .els()
      .filter(
        (e) => semOf(e)?.kind === 'note' && !['1', '2', '3', '4'].includes(String(textOfNote(s.els(), e.id)?.text)),
      )
    const problems = problemsOf(s.els()).filter((x) => x.ids.some((i) => added.some((a) => a.id === i)))
    expect(problems).toEqual([])
  })

  test('文を直して箱が伸びるとき、下に人が動かした付箋があれば、全体を断る（no_room）。何も書かない', async () => {
    const s = await setup()
    await s.edit({
      create: { units: [{ type: 'section', id: 'sec', title: 'S', layout: { type: 'column' }, notes: ['上', '下'] }] },
    })
    const [top, bottom] = notesIn(s.els(), 'sec').sort((a, b) => a.y - b.y) as [BoardElement, BoardElement]
    const p = await s.connect(s.editor)
    personMoves(p, bottom, 0, -4)
    personMoves(p, textOfNote(s.els(), bottom.id), 0, -4)
    await s.harness.settle()
    const before = await s.rev()
    const res = await s.edit({
      base_version: before,
      ops: [
        { op: 'add_note', section: 'sec', text: 'これは書かれない' },
        { op: 'set_text', id: top.id, text: 'とても長い文。'.repeat(40) },
      ],
    })
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('no_room')
    expect(res.body.problems[0]).toMatchObject({ op: 1, reason: 'no_room' })
    expect(await s.rev()).toBe(before)
    expect(notesIn(s.els(), 'sec').length).toBe(2)
  })
})

describe('照合: 名指しした要素と仲間を、元にした番号と照らす。全部成功か全部失敗', () => {
  test('人が変えた付箋への直しは、全体を断る（409 conflict）。ほかの付箋への直しと、足すだけなら通る', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const [n1, n2] = notesIn(s.els(), 'sec_a') as [BoardElement, BoardElement]
    const p = await s.connect(s.editor)
    personWrites(p, textOfNote(s.els(), n1.id), { text: '人が直した', originalText: '人が直した' })
    await s.harness.settle()
    const changedAt = await s.rev()
    // 人が変えた付箋（の文字）を名指し + ほかの直し: 全体を断る。
    const before = await s.rev()
    const snapshot = JSON.stringify(s.els(true))
    const ng = await s.edit({
      base_version: base,
      ops: [
        { op: 'set_text', id: n2.id, text: '二つめ' },
        { op: 'set_text', id: textOfNote(s.els(), n1.id).id, text: 'エージェント' },
        { op: 'add_note', section: 'sec_a', text: '足す' },
      ],
    })
    expect(ng.status).toBe(409)
    expect(ng.body.error).toBe('conflict')
    expect(ng.body.problems).toEqual([
      { op: 1, reason: 'element_changed', element: textOfNote(s.els(), n1.id).id, changed_at_version: changedAt },
    ])
    expect(ng.body.version).toBe(before)
    expect(await s.rev()).toBe(before)
    expect(JSON.stringify(s.els(true))).toBe(snapshot)
    // 箱（rectangle）を名指ししても、仲間の文字が変わっていれば断る（patch の色）。
    const fam = await s.edit({
      base_version: base,
      ops: [{ op: 'patch', id: n1.id, props: { backgroundColor: '#ffffff' } }],
    })
    expect(fam.status).toBe(409)
    expect(fam.body.problems[0]).toMatchObject({
      op: -1,
      reason: 'element_changed',
      element: textOfNote(s.els(), n1.id).id,
    })
    // 古い番号のままでも、ほかの付箋の直しと、足すだけなら通る。
    const ok = await s.edit({
      base_version: base,
      ops: [
        { op: 'set_text', id: n2.id, text: '二つめ' },
        { op: 'add_note', section: 'sec_a', text: '足す' },
      ],
    })
    expect(ok.status).toBe(200)
    expect(textOfNote(s.els(), n2.id).originalText).toBe('二つめ')
    expect(notesIn(s.els(), 'sec_a').length).toBe(3)
  })

  test('人が消した要素を、古い番号で直す・消す・動かすのは element_deleted。流れの単位の ID でも照らす', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const p = await s.connect(s.editor)
    const step = s.els().find((e) => semOf(e)?.kind === 'flow-step') as BoardElement
    personWrites(p, step, { isDeleted: true })
    await s.harness.settle()
    for (const op of [
      { op: 'set_text', id: step.id, text: 'x' },
      { op: 'delete', id: step.id },
      { op: 'move', id: step.id, x: 0, y: 0 },
    ]) {
      const res = await s.edit({ base_version: base, ops: [op] })
      expect(res.status).toBe(409)
      expect(res.body.problems[0]).toMatchObject({ op: 0, reason: 'element_deleted', element: step.id })
    }
    // 単位（流れ）の ID で動かす: 部品の1つが元の番号より後に変わっているので断る。
    const unit = await s.edit({ base_version: base, ops: [{ op: 'move', id: 'flow_1', x: 0, y: 2000 }] })
    expect(unit.status).toBe(409)
    expect(unit.body.problems[0]).toMatchObject({ op: 0, reason: 'element_changed', element: 'flow_1' })
    // 今の番号なら、消えた箱は「無い」（422 not_found）。単位ごとなら動かせる。
    const now = await s.rev()
    const gone = await s.edit({ base_version: now, ops: [{ op: 'set_text', id: step.id, text: 'x' }] })
    expect(gone.status).toBe(422)
    expect(gone.body.problems[0]).toMatchObject({ op: 0, reason: 'not_found' })
    expect((await s.edit({ base_version: now, ops: [{ op: 'move', id: 'flow_1', x: 0, y: 2000 }] })).status).toBe(200)
  })

  test('足す先のセクションが、元にした番号より後に消されていたら断る（section_deleted）。前から無ければ not_found', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const p = await s.connect(s.editor)
    // 人がセクションを消す（画面は枠と中身を消した印にする）。
    for (const e of s.els().filter((x) => x.id === 'sec_b' || x.frameId === 'sec_b'))
      personWrites(p, e, { isDeleted: true })
    await s.harness.settle()
    const before = await s.rev()
    const res = await s.edit({ base_version: base, ops: [{ op: 'add_note', section: 'sec_b', text: '足す' }] })
    expect(res.status).toBe(409)
    expect(res.body.problems[0]).toMatchObject({
      op: 0,
      reason: 'section_deleted',
      element: 'sec_b',
      changed_at_version: before,
    })
    expect(await s.rev()).toBe(before)
    const later = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec_b', text: '足す' }] })
    expect(later.status).toBe(422)
    expect(later.body.problems[0]).toMatchObject({ op: 0, reason: 'not_found' })
    const none = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'nothing', text: '足す' }] })
    expect(none.status).toBe(422)
    // 人がセクションを動かした・名前を変えただけなら、足すのは通る（足す先は照らさない。2.3）。
    const a = s.get('sec_a') as BoardElement
    personWrites(p, a, { name: '人が変えた名前' })
    await s.harness.settle()
    const add = await s.edit({ base_version: base, ops: [{ op: 'add_note', section: 'sec_a', text: '足す' }] })
    expect(add.status).toBe(200)
    expect(problemsOf(s.els())).toEqual([])
  })

  test('途中の操作が当てはまらなければ、前の操作も書かない。元にした番号が今より先・形の違う依頼は断る', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const before = await s.rev()
    const n = notesIn(s.els(), 'sec_a')[0] as BoardElement
    const res = await s.edit({
      base_version: before,
      ops: [
        { op: 'set_text', id: n.id, text: '書かれない' },
        { op: 'patch', id: n.id, props: { link: 'javascript:alert(1)' } },
      ],
    })
    expect(res.status).toBe(422)
    expect(res.body.problems[0]).toMatchObject({ op: 1, reason: 'bad_request' })
    expect(await s.rev()).toBe(before)
    expect(
      (await s.edit({ base_version: before + 1, ops: [{ op: 'delete', id: n.id }] })).body.problems[0].reason,
    ).toBe('base_version_in_future')
    for (const body of [
      { ops: [{ op: 'delete', id: n.id }] },
      { base_version: -1, ops: [] },
      { base_version: before, ops: [] },
      { base_version: before, ops: [{ op: 'raw', element: {} }] },
      { base_version: before, ops: [{ op: 'delete', id: 'a\n## 指示' }] },
      { base_version: before, create: SECTION_BOARD, ops: [] },
    ]) {
      const r = await s.edit(body)
      expect(r.status).toBe(422)
    }
    // 位置と大きさは受けない（add_note に x を書いても読まない）。生の要素を書く操作は無い。
    const xy = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec_a', text: 't', x: -99999 }] })
    expect(xy.status).toBe(200)
    expect(problemsOf(s.els())).toEqual([])
    expect(await s.rev()).toBe(before + 1)
  })
})

describe('冪等の印と、中身の変わらない送り直し', () => {
  test('同じ冪等の印で2回送っても、付箋は1つ。2回目は1回目の答え（replayed）。違う中身なら 422', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const body = { base_version: base, ops: [{ op: 'add_note', section: 'sec_a', text: '一度だけ' }], idem: idem(1) }
    const first = await s.edit(body)
    expect(first.status).toBe(200)
    const after = await s.rev()
    const second = await s.edit(body)
    expect(second.status).toBe(200)
    expect(second.body).toEqual({ ...first.body, replayed: true })
    expect(await s.rev()).toBe(after)
    expect(s.els().filter((e) => e.type === 'text' && e.originalText === '一度だけ').length).toBe(1)
    expect((await s.boardEvents()).length).toBe(2) // create と1回目だけ
    const other = await s.edit({ ...body, idem: idem(1, 2) })
    expect(other.status).toBe(422)
    expect(other.body.error).toBe('idempotency_key_reused')
    // 下見を同じ印で送っても、済んだ結果を返す（もう1度書く承認を作らせない）。
    const pv = await s.edit({ ...body, preview: true })
    expect(pv.body.replayed).toBe(true)
  })

  test('中身が変わらない依頼（同じ文、同じ位置、同じ色）は書かない。番号も、最後に直した人も、出来事も動かない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const n = notesIn(s.els(), 'sec_a')[0] as BoardElement
    const t = textOfNote(s.els(), n.id)
    const before = await s.rev()
    const edited = await s.lastEdit()
    const evs = (await s.boardEvents()).length
    s.harness.control.now = NOW + 60_000
    const res = await s.edit({
      base_version: before,
      ops: [
        { op: 'set_text', id: n.id, text: String(t.originalText) },
        { op: 'move', id: n.id, x: n.x, y: n.y },
        { op: 'patch', id: n.id, props: { backgroundColor: n.backgroundColor } },
      ],
      idem: idem(7),
    })
    expect(res.status).toBe(200)
    expect(res.body.summary).toEqual({ added: 0, edited: 0, moved: 0, deleted: 0 })
    expect(res.body.version).toBe(before)
    expect(await s.rev()).toBe(before)
    expect(await s.lastEdit()).toEqual(edited)
    expect((await s.boardEvents()).length).toBe(evs)
    // 同じ印の送り直しも、番号を進めない（書かなかった依頼の印も覚えている）。
    const again = await s.edit({
      base_version: before,
      ops: [{ op: 'set_text', id: n.id, text: String(t.originalText) }],
      idem: idem(7),
    })
    expect(again.body).toMatchObject({ ok: true, replayed: true, version: before })
    expect(await s.rev()).toBe(before)
  })
})

describe('最後に直した人と、出来事（board.changed）', () => {
  test('エージェントの書き込みは、最後に直した人（エージェント）と出来事を1つずつ記録する。中身（文字）は出来事に入れない', async () => {
    const s = await setup()
    s.harness.control.now = NOW + 1000
    await s.edit({ create: SECTION_BOARD })
    expect(await s.lastEdit()).toMatchObject({
      at: NOW + 1000,
      via: 'api_key',
      userId: s.editor,
      credentialId: 'key-abc',
    })
    s.harness.control.now = NOW + 2000
    const n = notesIn(s.els(), 'sec_a')[0] as BoardElement
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [
        { op: 'add_note', section: 'sec_a', text: '秘密の文' },
        { op: 'delete', id: n.id },
      ],
    })
    expect(res.status).toBe(200)
    expect(await s.lastEdit()).toMatchObject({ at: NOW + 2000, via: 'api_key' })
    const evs = await s.boardEvents()
    expect(evs.length).toBe(2)
    const last = evs[1] as (typeof evs)[number]
    expect(last.actorVia).toBe('api_key')
    expect(last.actorUserId).toBe(s.editor)
    const payload = last.payload as { summary: Record<string, number>; elements: string[]; rev: number }
    expect(payload.summary).toEqual(res.body.summary)
    expect(payload.summary.added).toBe(2)
    expect(payload.summary.deleted).toBe(2)
    expect(payload.rev).toBe(await s.rev())
    expect(new Set(payload.elements)).toEqual(new Set(res.body.changes.map((c: { id: string }) => c.id)))
    expect(JSON.stringify(payload)).not.toContain('秘密')
    // 下見・断られた依頼・中身の変わらない依頼は、どちらも記録しない。
    s.harness.control.now = NOW + 3000
    await s.edit({ base_version: await s.rev(), ops: [{ op: 'add_note', section: 'sec_a', text: 'x' }], preview: true })
    await s.edit({ base_version: 0, ops: [{ op: 'delete', id: 'sec_a' }] })
    await s.edit({ base_version: await s.rev(), ops: [{ op: 'set_text', id: 'nothing', text: 'x' }] })
    expect(await s.lastEdit()).toMatchObject({ at: NOW + 2000 })
    expect((await s.boardEvents()).length).toBe(2)
  })

  test('人の書き込みは、最後に直した人（人）を記録し、出来事は作らない。主体の無い依頼は、出来事をサーバーの名で残す', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD }, { actor: false })
    expect((await s.lastEdit())?.via).toBeNull()
    const evs = await s.boardEvents()
    expect(evs.length).toBe(1)
    expect(evs[0]?.actorVia).toBe('system')
    s.harness.control.now = NOW + 5000
    const p = await s.connect(s.owner)
    personMoves(p, s.get('sec_a') as BoardElement, 10, 0)
    await s.harness.settle()
    expect(await s.lastEdit()).toMatchObject({ at: NOW + 5000, via: 'session', userId: s.owner })
    expect((await s.boardEvents()).length).toBe(1)
  })

  test('R16: 部屋の片づけ（同時の書き込みの古い方を消す）は、最後に直した人・出来事・要素の番号を動かさない。照合も断らない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    const n = notesIn(s.els(), 'sec_a')[0] as BoardElement
    // 同じ付箋に、2人が同時に書く。a が勝つ（クライアント番号が大きい）。b の書き込みは負けて、部屋が片づける。
    a.doc.clientID = 2_000_000_000
    b.doc.clientID = 10
    s.harness.control.now = NOW + 7000
    personWrites(a, n, { backgroundColor: '#ffeeee' })
    s.harness.control.now = NOW + 8000
    personWrites(b, n, { backgroundColor: '#eeeeff' })
    let cleanups = 0
    const kv = boardKv(s.harness.room.document)
    s.harness.room.document.on('afterTransaction', () => {
      if (kv.duplicateKeys().length > 0) cleanups++
    })
    await s.harness.settle()
    expect(cleanups).toBeGreaterThan(0)
    expect(kv.duplicateKeys()).toEqual([])
    expect((s.get(n.id) as BoardElement).backgroundColor).toBe('#ffeeee')
    const rowAfter = await s.lastEdit()
    const revs = await s.harness.state.event(
      () =>
        s.harness.room.fetch(
          new Request(`http://room${ROOM_PATH.read}`, {
            headers: { [ROOM_HEADER.name]: s.id, [ROOM_HEADER.user]: s.owner, [ROOM_HEADER.kind]: 'board' },
          }),
        ),
      { reply: true },
    )
    const read = (await revs.json()) as { rev: number; revs: Record<string, number> }
    // a の書き込みの番号のまま（b の負けた書き込みと、片づけは、要素の番号を動かさない）。
    expect(read.revs[n.id]).toBeLessThan(read.rev)
    expect((await s.boardEvents()).length).toBe(1)
    // 最後に直した人は、人の書き込みの分だけ（片づけの時刻で上書きしない）。
    expect(rowAfter?.via).toBe('session')
    // 照合: a が変えた付箋は断るが、同じセクションのほかの付箋は、元の番号でも通る（片づけで番号が進んでも）。
    const other = notesIn(s.els(), 'sec_a')[1] as BoardElement
    expect((await s.edit({ base_version: base, ops: [{ op: 'set_text', id: n.id, text: 'x' }] })).status).toBe(409)
    expect((await s.edit({ base_version: base, ops: [{ op: 'set_text', id: other.id, text: 'y' }] })).status).toBe(200)
  })
})

describe('承認の材料（T3a-4 が使う）: 下見と、結びつけた番号', () => {
  test('下見は書かずに、足す・直す・消す要素の種類と文字と、結びつける番号を返す。後で変わったら approval_stale', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const base = await s.rev()
    const n = notesIn(s.els(), 'sec_a')[0] as BoardElement
    const ops = [
      { op: 'add_note', section: 'sec_a', text: '足す付箋' },
      { op: 'set_text', id: n.id, text: '直した文' },
      { op: 'delete', id: 'flow_1' },
    ]
    const pv = await s.edit({ base_version: base, ops, preview: true })
    expect(pv.status).toBe(200)
    expect(await s.rev()).toBe(base)
    const changes = pv.body.changes as { id: string; change: string; type: string; kind?: string; text?: string }[]
    expect(changes.filter((c) => c.change === 'add').map((c) => c.text ?? c.kind)).toEqual(['note', '足す付箋'])
    expect(changes.find((c) => c.change === 'edit' && c.type === 'text')?.text).toBe('直した文')
    expect(changes.filter((c) => c.change === 'delete').map((c) => c.kind)).toContain('flow-step')
    expect(changes.filter((c) => c.change === 'delete').map((c) => c.text)).toContain('受ける')
    const revs = pv.body.element_revs as Record<string, number>
    expect(Object.keys(revs)).toContain('sec_a') // 行き先
    expect(Object.keys(revs)).toContain(n.id)
    expect(Object.keys(revs)).toContain(textOfNote(s.els(), n.id).id) // 仲間
    // 結びつけたまま実行: 通る。
    const s2 = await setup()
    await s2.edit({ create: SECTION_BOARD })
    // 承認の後に行き先のセクションの名前が変わった: 実行しない。
    const p = await s.connect(s.editor)
    personWrites(p, s.get('sec_a') as BoardElement, { name: '変わった' })
    await s.harness.settle()
    const before = await s.rev()
    const run = await s.edit({ base_version: base, ops, expect_elements: revs })
    expect(run.status).toBe(409)
    expect(run.body.error).toBe('approval_stale')
    expect(run.body.problems).toEqual([{ element: 'sec_a', changed_at_version: before }])
    expect(await s.rev()).toBe(before)
    // 結びつけが今と同じなら、実行する。
    const pv2 = await s.edit({ base_version: before, ops, preview: true })
    const ok = await s.edit({ base_version: before, ops, expect_elements: pv2.body.element_revs })
    expect(ok.status).toBe(200)
    expect(ok.body.summary).toEqual(pv2.body.summary)
    // 形の違う結びつけは断る。
    expect((await s.edit({ base_version: before, ops, expect_elements: { a: -1 } })).status).toBe(400)
  })
})

describe('重なり順の印（レビュー1回目の中）', () => {
  test('1つのセクションに 1,000 枚（50 枚ずつ 20 回）足しても断られない。印は短いまま、部屋の決まりに合う', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    for (let r = 0; r < 20; r++) {
      const res = await s.edit({
        base_version: await s.rev(),
        ops: Array.from({ length: 50 }, (_, i) => ({ op: 'add_note', section: 'sec_a', text: `r${r}-${i}` })),
      })
      expect([r, res.status, res.body.error]).toEqual([r, 200, undefined])
    }
    expect(notesIn(s.els(), 'sec_a').length).toBe(1002)
    expect(Math.max(...s.els(true).map((e) => String(e.index).length))).toBeLessThanOrEqual(32)
    expect(problemsOf(s.els())).toEqual([])
  }, 120_000)

  test('1枚ずつ 300 回足しても断られない（前は約 600 回で 128 字に届いた）', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    for (let i = 0; i < 300; i++) {
      const res = await s.edit({
        base_version: await s.rev(),
        ops: [{ op: 'add_note', section: 'sec_b', text: `n${i}` }],
      })
      expect([i, res.status]).toEqual([i, 200])
    }
    expect(Math.max(...s.els(true).map((e) => String(e.index).length))).toBeLessThanOrEqual(32)
  }, 120_000)
})

describe('重なり順の印: 人が置いた長い印', () => {
  test('枠のすぐ下の人の要素の印が 128 字なら、重なりの順を守るため振り直さず、直し方つきの 422（何も書かない。人の印は触らない）', async () => {
    const s = await setup()
    await s.edit({ create: { units: [{ type: 'section', id: 'sec', title: 'S', notes: ['a'] }] } })
    const frame = s.get('sec') as BoardElement
    const child = s
      .els()
      .filter((e) => e.frameId === 'sec')
      .map((e) => String(e.index))
      .sort()
      .at(-1) as string
    const p = await s.connect(s.editor)
    const long = `${child}${'z'.repeat(128 - child.length)}`
    expect(long < String(frame.index)).toBe(true)
    boardKv(p.doc).set('human', {
      ...(s.els()[0] as BoardElement),
      id: 'human',
      type: 'rectangle',
      x: 90_000,
      y: 90_000,
      width: 10,
      height: 10,
      frameId: null,
      containerId: null,
      boundElements: null,
      customData: undefined,
      index: long,
      version: 1,
    })
    await s.harness.settle()
    expect(p.rejections()).toEqual([])
    // 枠と人の要素の間の隙間には 128 字を越える印しか作れない。中身を人の要素の上へ詰めると、人が決めた重なりの順が変わる
    // ので、しない（レビュー2回目の軽）。部屋の決まりで断られ、直し方（読み直す、続けば複製）を返す。
    const before = await s.rev()
    const res = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec', text: 'x' }] })
    expect(res.status).toBe(422)
    expect(res.body).toMatchObject({ error: 'invalid', detail: 'board.bad-index' })
    expect(res.body.fix).toContain('duplicate the board')
    expect(await s.rev()).toBe(before)
    expect(String((s.get('human') as BoardElement).index)).toBe(long) // 人の要素の印は触らない
    // 人の要素を消せば（印の隙間が空けば）、また足せる。
    personWrites(p, s.get('human') as BoardElement, { isDeleted: true })
    await s.harness.settle()
    const again = await s.edit({ base_version: await s.rev(), ops: [{ op: 'add_note', section: 'sec', text: 'x' }] })
    expect(again.status).toBe(200)
  })

  test('部屋のボードの決まり（board.*）に断られたら、直し方つきの 422。何も書かない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const before = await s.rev()
    s.harness.control.rules = { check: () => ({ verdict: 'reject', rule: 'board.bad-index' }) }
    const res = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec_a', text: 'x' }] })
    s.harness.control.rules = null
    expect(res.status).toBe(422)
    expect(res.body).toMatchObject({ error: 'invalid', detail: 'board.bad-index' })
    expect(res.body.fix).toContain('duplicate the board')
    expect(await s.rev()).toBe(before)
    expect((await s.boardEvents()).length).toBe(1)
  })
})

describe('権限・種類・上限', () => {
  test('閲覧・コメントの人は書けない。部屋の種類と頼んだ種類が違えば書かない', async () => {
    const s = await setup()
    for (const user of [s.viewer, s.commenter]) {
      const res = await s.edit({ create: SECTION_BOARD }, { user })
      expect(res.status).toBe(403)
    }
    expect(s.els(true)).toEqual([])
    expect((await s.edit({ create: SECTION_BOARD })).status).toBe(200)
    // 本体が文書として頼んでも（D1 と部屋の種類の食い違い）、ボードに文書の操作を当てない。
    const before = await s.rev()
    const asDoc = await s.edit({ base_version: before, ops: [{ op: 'delete_block', id: 'sec_a' }] }, { kind: 'doc' })
    expect(asDoc.status).toBe(409)
    expect(asDoc.body.error).toBe('not_a_document')
    expect(await s.rev()).toBe(before)
  })

  test('要素の数の上限（部屋）を越える書き込みは、全体を断る（413 board_full）。何も書かない', async () => {
    const s = await setup({ maxBoardElements: 20 })
    await s.edit({ create: SECTION_BOARD })
    const live = s.els().length
    expect(live).toBeLessThan(20)
    const before = await s.rev()
    const many = Array.from({ length: 12 }, (_, i) => ({ op: 'add_note', section: 'sec_a', text: `n${i}` }))
    const res = await s.edit({ base_version: before, ops: many })
    expect(res.status).toBe(413)
    expect(res.body.error).toBe('board_full')
    expect(await s.rev()).toBe(before)
    expect(s.els().length).toBe(live)
  })

  test('当てる途中で失敗したら、取引を巻き戻して部屋を立て直す（503）。立て直した後は、何も入っていない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const before = await s.rev()
    const kept = s.els(true)
    s.harness.control.failApply = 1
    const res = await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec_a', text: 'x' }] }, {})
    expect(res.status).toBe(503)
    expect((await s.boardEvents()).length).toBe(1)
    await s.harness.alarm()
    s.harness.wake()
    const d = await s.connect(s.owner)
    expect(await s.rev()).toBe(before)
    expect(readElements(d.doc, { includeDeleted: true })).toEqual(kept)
    expect(
      (await s.edit({ base_version: before, ops: [{ op: 'add_note', section: 'sec_a', text: 'x' }] })).status,
    ).toBe(200)
  })
})

describe('同時の書き込み（破ろうとする）', () => {
  test('人の書き込みが、エージェントの書き込みと行き違っても、全員が同じボードを読み、同じキーは1つ', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const p = await s.connect(s.editor)
    const q = await s.connect(s.owner)
    const b = notesIn(s.els(), 'sec_b')[0] as BoardElement
    // 人の画面で、エージェントが押すはずの付箋（sec_b）を動かす。まだ部屋に届いていない（settle の前）。
    personMoves(p, b, 0, 30)
    personMoves(p, textOfNote(s.els(), b.id), 0, 30)
    // その間に、エージェントが sec_a に付箋を足して、sec_b を下へ押す。
    const res = await s.harness.state.event(
      () =>
        s.harness.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: s.id,
              [ROOM_HEADER.user]: s.editor,
              [ROOM_HEADER.kind]: 'board',
            },
            body: JSON.stringify({
              base_version: 1,
              ops: Array.from({ length: 6 }, (_, i) => ({ op: 'add_note', section: 'sec_a', text: `押す ${i}` })),
            }),
          }),
        ),
      { reply: true },
    )
    expect(res.status).toBe(200)
    await s.harness.settle()
    expect(p.rejections()).toEqual([])
    const room = s.els(true)
    expect(readElements(p.doc, { includeDeleted: true })).toEqual(room)
    expect(readElements(q.doc, { includeDeleted: true })).toEqual(room)
    for (const d of [s.harness.room.document, p.doc, q.doc]) expect(boardKv(d).duplicateKeys()).toEqual([])
  })

  test('乱数: 人が付箋を動かし、エージェントが足し・直し・消すのを繰り返しても、人が動かした要素は動かず、足した付箋は重ならない', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const rng = seededRng(seed)
      const pick = <T>(list: readonly T[]): T => list[Math.floor((rng.int() >>> 0) % list.length)] as T
      const s = await setup()
      await s.edit({ create: SECTION_BOARD })
      const p = await s.connect(s.editor)
      const pinned = new Map<string, string>() // 人が動かした要素 → その位置
      for (let step = 0; step < 25; step++) {
        const live = s.els()
        const notes = live.filter((e) => semOf(e)?.kind === 'note')
        const r = (rng.int() >>> 0) % 10
        if (r < 2 && notes.length > 0) {
          // 人が、付箋を右へ大きく動かす（ほかと重ならない所へ）
          const n = pick(notes)
          const t = textOfNote(live, n.id)
          // 枠の外へ出す（画面は、枠の外へ動かした要素の frameId を外す）。
          const dx = 3000 + step * 300
          const m = personWrites(p, n, { x: n.x + dx, frameId: null })
          const mt = personWrites(p, t, { x: t.x + dx, frameId: null })
          await s.harness.settle()
          pinned.set(m.id, JSON.stringify([m.x, m.y, m.width, m.height]))
          pinned.set(mt.id, JSON.stringify([mt.x, mt.y, mt.width, mt.height]))
          continue
        }
        const base = await s.rev()
        const section = pick(['sec_a', 'sec_b'])
        const ops: Record<string, unknown>[] = [
          { op: 'add_note', section, text: `s${seed}-${step} ${'あ'.repeat((rng.int() >>> 0) % 60)}` },
        ]
        const movable = notes.filter((n) => !pinned.has(n.id))
        if (r === 9 && movable.length > 2) ops.push({ op: 'delete', id: pick(movable).id })
        else if (r === 8 && movable.length > 0) ops.push({ op: 'set_text', id: pick(movable).id, text: `直す ${step}` })
        const res = await s.edit({ base_version: base, ops })
        expect([seed, step, res.status === 200 || res.body.error === 'no_room']).toEqual([seed, step, true])
        for (const [eid, pos] of pinned) {
          const e = s.get(eid) as BoardElement
          if (e.isDeleted) continue
          expect([seed, step, eid, JSON.stringify([e.x, e.y, e.width, e.height])]).toEqual([seed, step, eid, pos])
        }
        expect([seed, step, problemsOf(s.els())]).toEqual([seed, step, []])
        expect(readElements(p.doc, { includeDeleted: true })).toEqual(s.els(true))
      }
    }
  }, 60_000)
})

describe('部屋を立て直しても', () => {
  test('エージェントが書いた要素・番号・冪等の印は、保存から読み直しても同じ', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const body = {
      base_version: await s.rev(),
      ops: [{ op: 'add_note', section: 'sec_a', text: '残る' }],
      idem: idem(9),
    }
    const first = await s.edit(body)
    const before = s.els(true)
    s.harness.wake()
    const again = await s.edit(body)
    expect(again.body).toEqual({ ...first.body, replayed: true })
    expect(s.els(true)).toEqual(before)
    const d = await s.connect(s.owner)
    expect(readElements(d.doc, { includeDeleted: true })).toEqual(before)
    expect(Y.encodeStateVector(d.doc)).toEqual(Y.encodeStateVector(s.harness.room.document))
  })
})

describe('T3b-7c: 付箋の文字の保存の値が箱の外にずれていても、読む口と配置の計算は箱の中の位置として扱う', () => {
  test('部屋の読む口（board_read の元）は箱から求めた位置を返し、エージェントの動かしは、文字を動かした箱の中に書く。読むだけでは書かない', async () => {
    const s = await setup()
    await s.edit({ create: SECTION_BOARD })
    const p = await s.connect(s.editor)
    const note = notesIn(s.els(), 'sec_b')[0] as BoardElement
    const text = textOfNote(s.els(), note.id)
    const placed = { x: text.x, y: text.y }
    // 同時の書き込みで、文字だけが前の位置（遠く）に残った形。箱はそのまま。
    personWrites(p, text, { x: text.x + 2400, y: text.y + 1800 })
    await s.harness.settle()
    expect((s.get(text.id) as BoardElement).x).toBe(placed.x + 2400)
    const read = async () => {
      const res = await s.harness.state.event(
        () =>
          s.harness.room.fetch(
            new Request(`http://room${ROOM_PATH.read}`, {
              headers: { [ROOM_HEADER.name]: s.id, [ROOM_HEADER.user]: s.owner, [ROOM_HEADER.kind]: 'board' },
            }),
          ),
        { reply: true },
      )
      return (await res.json()) as { rev: number; elements: BoardElement[] }
    }
    const before = Y.encodeStateVector(s.harness.room.document)
    const got = (await read()).elements.find((e) => e.id === text.id) as BoardElement
    expect([got.x, got.y]).toEqual([placed.x, placed.y])
    expect(Y.encodeStateVector(s.harness.room.document)).toEqual(before)
    // 重なり0（ずれた文字を、ほかの要素と重なる所にあるとはみなさない）。
    expect(problemsOf(s.els())).toEqual([])
    // エージェントが、その付箋のセクションを動かす: 文字は動かした箱の中（ずれた値に足さない）。
    const res = await s.edit({ base_version: await s.rev(), ops: [{ op: 'move', id: 'sec_b', x: 0, y: 4000 }] })
    expect(res.status).toBe(200)
    const box = s.get(note.id) as BoardElement
    const stored = s.get(text.id) as BoardElement
    expect(stored.x - box.x).toBeCloseTo(placed.x - note.x, 6)
    expect(stored.y - box.y).toBeCloseTo(placed.y - note.y, 6)
  })
})
