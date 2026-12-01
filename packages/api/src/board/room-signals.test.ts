// T3a-6: 部屋から画面への2つの知らせ。
// (1) 構造の数の段（SPEC v06 R14 の (5)。T3a-2 の報告 5b）: 8割で `near`、上限で `full` を、段が変わったときだけ全員に送る。
//     つないだ直後にも、`ok` でなければ1通。文書の部屋も同じ上限なので、同じ知らせ。
// (2) エージェントがボードに書いた印（W18「Done」）: 部屋の awareness に、エージェントのカーソル（`user.kind === 'agent'`）を
//     書いた要素の真ん中に置き、`boardAgentLingerMs` の後に消す。人の書き込みでは出さない。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { boardKv } from '@app/board'
import type { RoomMessage } from '@app/shared'
import { actorOf } from '../db/actor'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { el } from '../test/board'
import { makeDb } from '../test/harness'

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

async function setup(tuning: Partial<RoomTuning> = {}, kind: 'board' | 'doc' = 'board') {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind })
  for (const [who, role] of [
    [cast.editor, 'editor'],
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
  const connect = (user: string) => harness.connect(user, { kind })
  /** 本体の board_edit と同じ口に送る。`settle` しない（印が消える前を見るため）。 */
  const send = async (body: Record<string, unknown>, actor: 'agent' | 'person' = 'agent', user = cast.editor) => {
    const who =
      actor === 'agent'
        ? actorOf({ via: 'api_key', userId: user, credentialId: 'key-abc', scopes: [] } as never)
        : actorOf({ via: 'session', userId: user } as never)
    const res = await harness.state.event(
      () =>
        harness.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: id,
              [ROOM_HEADER.user]: user,
              [ROOM_HEADER.kind]: kind,
            },
            body: JSON.stringify({ ...body, actor: who }),
          }),
        ),
      { reply: true },
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  return { ...cast, id, harness, connect, send }
}

const capacities = (c: FakeClient) =>
  c.notices.filter((n): n is Extract<RoomMessage, { type: 'capacity' }> => n.type === 'capacity').map((n) => n.level)

/** 相手の awareness のうち、エージェントの状態。 */
const agentsSeenBy = (c: FakeClient) =>
  [...c.awareness.getStates()]
    .filter(([clientId]) => clientId !== c.awareness.clientID)
    .map(([, s]) => s as { user?: { kind?: string; name?: string; id?: string }; pointer?: { x: number; y: number } })
    .filter((s) => s.user?.kind === 'agent')

describe('the struct capacity signal (T3a-6, SPEC v06 R14 (5))', () => {
  test('a board room tells everyone once when the level reaches near and once when it reaches full; a new screen hears it after hello', async () => {
    const { harness, owner, editor, viewer, connect } = await setup({ maxStructs: 100 })
    const a = await connect(owner)
    const b = await connect(editor)
    const watcher = await connect(viewer)
    boardKv(a.doc).set('e0', el('e0'))
    await harness.settle()
    expect(capacities(a)).toEqual([])
    // 2人が交互に同じ要素を書くと、書いた分だけ構造が増える（R15 の計測のとおり）。
    const writers = [a, b]
    let k = 0
    while (capacities(a).length === 0 && k < 500) {
      boardKv((writers[k % 2] as FakeClient).doc).set('e0', { ...el('e0'), x: k, version: k + 2 })
      await harness.settle()
      k++
    }
    // 8割で1通。読むだけの人にも届く（中身は段だけ）。
    expect(capacities(a)).toEqual(['near'])
    expect(capacities(b)).toEqual(['near'])
    expect(capacities(watcher)).toEqual(['near'])
    // 段が変わらない間は、もう送らない。
    for (let i = 0; i < 3; i++) {
      boardKv((writers[k % 2] as FakeClient).doc).set('e0', { ...el('e0'), x: k, version: k + 2 })
      await harness.settle()
      k++
    }
    expect(capacities(a)).toEqual(['near'])
    // 後からつないだ画面は、hello の後に今の段を受け取る。
    const late = await connect(owner)
    const types = late.noticeTypes()
    expect(types.indexOf('capacity')).toBeGreaterThan(types.indexOf('hello'))
    expect(capacities(late)).toEqual([capacities(a).at(-1) as string])
    // 上限まで書く: ちょうど上限なら `full` が届く。越える書き込みは `too-many-parts` で断られる（画面は「複製して続ける」）。
    while (a.rejections().length === 0 && b.rejections().length === 0 && k < 1000) {
      boardKv((writers[k % 2] as FakeClient).doc).set('e0', { ...el('e0'), x: k, version: k + 2 })
      await harness.settle()
      k++
    }
    expect([...a.rejections(), ...b.rejections()][0]).toMatchObject({ reason: 'too-many-parts' })
    expect(capacities(watcher)).toEqual(['near', 'full'])
    expect(capacities(late)).toEqual(['near', 'full'])
  })

  test('a board below 80 % sends no capacity signal at all, not even on connect', async () => {
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    for (let i = 0; i < 20; i++) boardKv(a.doc).set(`e${i}`, el(`e${i}`))
    await harness.settle()
    const b = await connect(owner)
    expect(capacities(a)).toEqual([])
    expect(capacities(b)).toEqual([])
  })

  test('a document room sends the same signal (the struct limit is shared)', async () => {
    const { harness, owner, connect } = await setup({ maxStructs: 60 }, 'doc')
    const a = await connect(owner)
    // 1文字ずつ、別々の取引で、先頭に打つ（続けて後ろに打つと、Yjs が1つの構造にまとめる）。
    let i = 0
    while (capacities(a).length === 0 && i < 200) {
      a.text.insert(0, 'x')
      await harness.settle()
      i++
    }
    expect(capacities(a)).toEqual(['near'])
    const b = await connect(owner)
    expect(capacities(b)).toEqual(['near'])
  })
})

describe('the agent writing mark on a board (T3a-6, SPEC v06 W18)', () => {
  test('an agent write puts an agent cursor in the middle of what it wrote, keeps it while it writes on, and removes it afterwards', async () => {
    const { harness, owner, connect, send } = await setup({ boardAgentLingerMs: 2500 })
    const a = await connect(owner)
    await harness.settle()
    let release: () => void = () => {}
    harness.control.pauseGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = await send({
      create: {
        title: 'ふりかえり',
        layout: { type: 'column' },
        units: [{ type: 'section', id: 'sec_a', title: '困ったこと', color: 'pink', notes: ['棚の番号'] }],
      },
    })
    expect(first.status).toBe(200)
    // 書いた直後: エージェントのカーソルが1つ。名前は部屋が入れたもの（依頼に名前が無ければ 'Agent'）。位置は数。
    let seen = agentsSeenBy(a)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.user).toMatchObject({ kind: 'agent', name: 'Agent' })
    expect(typeof seen[0]?.pointer?.x).toBe('number')
    expect(typeof seen[0]?.pointer?.y).toBe('number')
    expect(harness.control.pauses).toContain(2500)
    // 続けて書く（名前つき）: 同じカーソルが動く（2つにならない）。
    const second = await send({
      base_version: (first.body.version as number) ?? 0,
      ops: [{ op: 'add_note', section: 'sec_a', text: '入荷の日' }],
      agent: { name: '整理係' },
    })
    expect(second.status).toBe(200)
    seen = agentsSeenBy(a)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.user?.name).toBe('整理係')
    // 待ちが済む: 1回目の待ちは、2回目の書き込みがあるので消さない。2回目の待ちの後に消す。
    release()
    harness.control.pauseGate = null
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.settle()
    expect(agentsSeenBy(a)).toHaveLength(0)
  })

  test('a screen that echoes the agent cursor back (as the y-partyserver provider does) cannot take it over or remove it', async () => {
    const { harness, owner, editor, connect, send } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    await harness.settle()
    harness.control.pauseGate = new Promise<void>(() => {})
    const made = await send({
      create: {
        title: 't',
        layout: { type: 'column' },
        units: [{ type: 'section', id: 'sec_a', title: 'a', color: 'pink', notes: ['n'] }],
      },
    })
    expect(made.status).toBe(200)
    await harness.settle()
    const agentId = [...b.awareness.getStates()].find(
      ([, s]) => (s as { user?: { kind?: string } }).user?.kind === 'agent',
    )?.[0] as number
    expect(agentId).toBeGreaterThan(0)
    const clock = b.awareness.meta.get(agentId)?.clock ?? 0
    const state = b.awareness.getStates().get(agentId)
    // b の画面が、受け取ったエージェントの状態をそのまま送り返す（同じ clock と、1つ上の clock）。消す知らせも送る。
    b.sendRawAwareness([{ clientID: agentId, clock, state }])
    b.sendRawAwareness([{ clientID: agentId, clock: clock + 1, state: { ...state, pointer: { x: 1, y: 1 } } }])
    b.sendRawAwareness([{ clientID: agentId, clock: clock + 2, state: null }])
    await harness.settle()
    // a には、エージェントのまま（名前も種類も、b に書き換わらない）。部屋にも。
    const seenByA = agentsSeenBy(a)
    expect(seenByA).toHaveLength(1)
    expect(seenByA[0]?.user).toMatchObject({ kind: 'agent', name: 'Agent' })
    expect(seenByA[0]?.pointer).not.toEqual({ x: 1, y: 1 })
    const inRoom = harness.room.document.awareness.getStates().get(agentId) as { user?: { kind?: string } }
    expect(inRoom?.user?.kind).toBe('agent')
    // エージェントの番号は、b のカーソルとして数えられていない（b の名前の人の状態は、あっても b の本人の番号だけ。エージェントの
    // `user.id` は頼んだ人＝ editor だが、種類は agent のまま）。
    expect(
      [...a.awareness.getStates()]
        .filter(([, s]) => (s as { user?: { id?: string; kind?: string } }).user?.kind !== 'agent')
        .filter(([, s]) => (s as { user?: { id?: string } }).user?.id === editor)
        .map(([id]) => id)
        .filter((id) => id !== b.awareness.clientID),
    ).toEqual([])
    harness.control.pauseGate = null
  })

  test('review 1 light 1: after the room restarts (its memory of the agent cursor is gone), an echoed agent cursor still cannot become the sender’s', async () => {
    const { harness, owner, editor, connect, send } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    await harness.settle()
    harness.control.pauseGate = new Promise<void>(() => {})
    const made = await send({
      create: {
        title: 't',
        layout: { type: 'column' },
        units: [{ type: 'section', id: 'sec_a', title: 'a', color: 'pink', notes: ['n'] }],
      },
    })
    expect(made.status).toBe(200)
    await harness.settle()
    const [agentId, state] = [...b.awareness.getStates()].find(
      ([, s]) => (s as { user?: { kind?: string } }).user?.kind === 'agent',
    ) as [number, Record<string, unknown>]
    // 部屋が立て直された（メモリーの #roomCursorIds も awareness も空）。画面はつなぎ直す。
    harness.wake()
    a.start()
    b.start()
    await harness.settle()
    const clock = b.awareness.meta.get(agentId)?.clock ?? 0
    b.sendRawAwareness([{ clientID: agentId, clock: clock + 1, state }])
    await harness.settle()
    // 部屋も a も、その番号を b のカーソルとして持たない。
    expect(harness.room.document.awareness.getStates().has(agentId)).toBe(false)
    const forA = a.awareness.getStates().get(agentId) as { user?: { id?: string; kind?: string } } | undefined
    expect(forA === undefined || forA.user?.kind === 'agent').toBe(true)
    // b の本人の正しい送信は通る。
    b.awareness.setLocalState({ pointer: { x: 5, y: 6 } })
    await harness.settle()
    expect(a.awareness.getStates().get(b.awareness.clientID)).toMatchObject({
      pointer: { x: 5, y: 6 },
      user: { id: editor },
    })
    harness.control.pauseGate = null
  })

  test('review 1 light 2: the cursor of a person who just left, echoed back by another screen, does not become that screen’s cursor', async () => {
    const { harness, owner, editor, viewer, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    const c = await connect(viewer)
    c.awareness.setLocalState({ pointer: { x: 9, y: 9 } })
    await harness.settle()
    const cId = c.awareness.clientID
    const cState = b.awareness.getStates().get(cId) as Record<string, unknown>
    expect(cState).toMatchObject({ user: { id: viewer } })
    const clock = b.awareness.meta.get(cId)?.clock ?? 0
    await harness.drop(c)
    // c が切れたと伝わる前の、b の送り返し（部屋が c に入れた user のまま）。
    b.sendRawAwareness([{ clientID: cId, clock: clock + 1, state: cState }])
    await harness.settle()
    expect(harness.room.document.awareness.getStates().has(cId)).toBe(false)
    expect(a.awareness.getStates().has(cId)).toBe(false)
  })

  test('a person writing through the same route (a session) gets no agent mark; nor does a refused or unchanged write', async () => {
    const { harness, owner, connect, send } = await setup()
    const a = await connect(owner)
    await harness.settle()
    harness.control.pauseGate = new Promise<void>(() => {})
    const made = await send(
      {
        create: {
          title: 't',
          layout: { type: 'column' },
          units: [{ type: 'section', id: 'sec_a', title: 'a', color: 'pink', notes: ['n'] }],
        },
      },
      'person',
    )
    expect(made.status).toBe(200)
    expect(agentsSeenBy(a)).toHaveLength(0)
    // 断られる書き込み（もう中身がある）: 印を出さない。
    const refused = await send({
      create: { title: 't', layout: { type: 'column' }, units: [{ type: 'section', id: 's2', title: 'b', notes: [] }] },
    })
    expect(refused.status).toBe(409)
    expect(agentsSeenBy(a)).toHaveLength(0)
    expect(harness.control.pauses).toEqual([])
    harness.control.pauseGate = null
  })
})
