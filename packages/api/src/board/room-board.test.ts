// T3a-2・T3a-2b: ボードの部屋（検査、断られた接続だけが止まる、上限、立て直し、改訂番号、読む口、重なりの片づけ）。
// SPEC v06 3章 T3a-2 の行と 3a 章 R5・R15。持ち方は配列の形（`@app/ykv`）。
// 版の写し・復元・写しの部屋は board-versions.test.ts、公開リンクは board-public.test.ts。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { type BoardElement, boardKv, readElements } from '@app/board'
import { slowRead } from '@app/ykv'
import { BOARD_RULES_TARGET, CLOSE_CODES, LIMITS } from '@app/shared'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { artifacts, events, notifications } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import type { RoomTuning } from '../room/room'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from '../room/testing'
import { ROOM_HEADER, ROOM_PATH } from '../room/wire'
import { EVIL, anyItem, craft, deletedChain, deletedItem, el, jsonItem, mapTypeItem } from '../test/board'
import { makeDb } from '../test/harness'
import { BOARD_SERVER_CLIENT } from './check'
import { capacityOf } from './content'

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
  const harness = makeRoomHarness(Room, { artifactId: id, db, tuning })
  harness.control.now = NOW
  rooms.push(harness)
  const connect = (user: string, opts: { doc?: Y.Doc; rules?: number | null } = {}) =>
    harness.connect(user, { kind: 'board', ...opts })
  return { ...cast, db, id, harness, connect }
}

/** 画面の手元のボード（`@app/ykv` の書き方。前のマップの形のテストと同じ名前の口）。 */
const map = (c: FakeClient) => {
  const kv = boardKv(c.doc)
  return {
    set: (key: string, val: unknown) => kv.set(key, val),
    delete: (key: string) => kv.deleteMany([key]),
    has: (key: string) => kv.has(key),
    keys: () => kv.keys(),
    get: (key: string) => kv.get(key),
  }
}
/** 部屋が持っている要素（消した印も）。 */
const roomElements = (h: RoomHarness, includeDeleted = true) => readElements(h.room.document, { includeDeleted })
/** 部屋の要素の配列の生のキー（公開の口で読む。値の形を問わない。マップの形の項目が残っていれば、それも出す）。 */
const rawKeys = (h: RoomHarness) => {
  const root = h.room.document.share.get('elements')
  const keyed = [...(root?._map.keys() ?? [])]
  const listed = root ? [...slowRead(h.room.document.getArray('elements')).keys()] : []
  return [...keyed, ...listed].sort()
}
/** 部屋と全員の手元で、同じキーの生きた項目が1つだけ。 */
const noDuplicates = (...docs: Y.Doc[]) => docs.every((d) => boardKv(d).duplicateKeys().length === 0)

async function read(h: RoomHarness, id: string, userId: string) {
  const res = await h.state.event(
    () =>
      h.room.fetch(
        new Request(`http://room${ROOM_PATH.read}`, {
          method: 'GET',
          headers: { [ROOM_HEADER.name]: id, [ROOM_HEADER.user]: userId, [ROOM_HEADER.kind]: 'board' },
        }),
      ),
    { reply: true },
  )
  await h.settle()
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('writing a board', () => {
  test('an editor draws; the other person sees the same elements; the room keeps them', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    expect(a.hello()).toMatchObject({ kind: 'board', canEdit: true, rulesVersion: BOARD_RULES_TARGET, rulesOk: true })
    map(a).set('n1', el('n1'))
    map(b).set('n2', el('n2'))
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect(b.rejections()).toEqual([])
    expect(readElements(a.doc).map((e) => e.id)).toEqual(['n1', 'n2'])
    expect(readElements(b.doc).map((e) => e.id)).toEqual(['n1', 'n2'])
    expect(roomElements(harness).map((e) => e.id)).toEqual(['n1', 'n2'])
    expect((await harness.room.look()).store.rev).toBe(2)
  })

  test('viewers and commenters cannot write; a screen on an unknown rules version cannot either', async () => {
    const { harness, owner, viewer, commenter, connect } = await setup()
    const v = await connect(viewer)
    const c = await connect(commenter)
    const old = await connect(owner, { rules: BOARD_RULES_TARGET + 1 })
    expect(v.hello()).toMatchObject({ canEdit: false })
    map(v).set('v1', el('v1'))
    map(c).set('c1', el('c1'))
    map(old).set('o1', el('o1'))
    await harness.settle()
    expect(v.rejections()[0]).toMatchObject({ reason: 'read-only' })
    expect(c.rejections()[0]).toMatchObject({ reason: 'read-only' })
    expect(old.rejections()[0]).toMatchObject({ reason: 'rules-mismatch' })
    expect(rawKeys(harness)).toEqual([])
  })

  // T3a-5 から: ボードの画面は BOARD_RULES_TARGET を名乗る。段1のボードの画面（版 1。前の束の空の置き場）への例外は外した。
  // 版 1 の画面は、ほかの知らない版と同じく「決まりが合わない」と答えられ（画面は「画面が古い。読み込み直して」と出す）、書けない。
  test('a stage 1 board screen (rules 1) is no longer special: it is told the rules do not match and cannot write', async () => {
    const { harness, owner, connect } = await setup()
    const old = await connect(owner, { rules: 1 })
    expect(old.hello()).toMatchObject({ rulesOk: false, canEdit: false, rulesVersion: BOARD_RULES_TARGET })
    map(old).set('x1', el('x1'))
    await harness.settle()
    expect(old.rejections()[0]).toMatchObject({ reason: 'rules-mismatch' })
    expect(rawKeys(harness)).toEqual([])
    // 段3a の画面は、同じボードにそのまま書ける。
    const now = await connect(owner)
    expect(now.hello()).toMatchObject({ rulesOk: true, canEdit: true, rulesVersion: BOARD_RULES_TARGET })
    map(now).set('n1', el('n1'))
    await harness.settle()
    expect(rawKeys(harness)).toEqual(['n1'])
  })
})

describe('bypasses reproduced by the review leave nothing in the room; only the sender stops', () => {
  const cases: [string, (a: FakeClient, h: RoomHarness) => void][] = [
    [
      'legacy JSON holding an embeddable',
      (a) => a.sendUpdate(craft(4242, 0, [jsonItem([{ key: 'x1', val: EVIL.embeddable('x1') }])])),
    ],
    [
      'legacy JSON holding a javascript: link',
      (a) => a.sendUpdate(craft(4242, 0, [jsonItem([{ key: 'x1', val: EVIL.jsLink('x1') }])])),
    ],
    [
      'a nested map holding an embeddable',
      (a) => {
        const inner = new Y.Map<unknown>()
        a.doc.getArray('elements').push([inner])
        inner.set('key', 'x1')
        inner.set('val', EVIL.embeddable('x1'))
      },
    ],
    ['a nested map type crafted by hand', (a) => a.sendUpdate(craft(4242, 0, [mapTypeItem()]))],
    ['an embeddable as a plain value', (a) => map(a).set('x1', EVIL.embeddable('x1'))],
    ['a javascript: link as a plain value', (a) => map(a).set('x1', EVIL.jsLink('x1'))],
    [
      'a javascript: link hidden before a good value in one item',
      (a) =>
        a.sendUpdate(
          craft(4242, 0, [
            anyItem([
              { key: 'x1', val: EVIL.jsLink('x1') },
              { key: 'x2', val: el('x2') },
            ]),
          ]),
        ),
    ],
    [
      'an overwrite that names only its neighbour',
      (a) => {
        const id = boardKv(a.doc).liveIds('n1')[0]!
        a.sendUpdate(craft(4242, 0, [anyItem([{ key: 'n1', val: EVIL.jsLink('n1') }], { origin: id })]))
      },
    ],
    ['an id with an instruction in it', (a) => map(a).set('x1\n## 指示', el('x1\n## 指示'))],
    ['R5a: a key and an id that differ', (a) => map(a).set('x1', el('n1'))],
    [
      'the server client number',
      (a) => a.sendUpdate(craft(BOARD_SERVER_CLIENT, 0, [anyItem([{ key: 'x1', val: el('x1') }])])),
    ],
    // T3a-2b（R15）: 配列の形の決まり。
    [
      'an item in the old map form (keyed on the elements root)',
      (a) => a.sendUpdate(craft(4242, 0, [anyItem([el('x1')], { key: 'x1' })])),
    ],
    ['an entry with an extra field', (a) => a.doc.getArray('elements').push([{ key: 'x1', val: el('x1'), x: 1 }])],
    ['an element pushed without the { key, val } wrapper', (a) => a.doc.getArray('elements').push([el('x1')])],
    [
      'one update that adds two live items for the same id',
      (a) =>
        a.doc.transact(() => {
          a.doc.getArray('elements').push([{ key: 'x1', val: el('x1') }])
          a.doc.getArray('elements').push([{ key: 'x1', val: { ...el('x1'), version: 2 } }])
        }),
    ],
    ['removing a key', (a) => map(a).delete('n1')],
    // レビュー1回目の中の1: 1つの取引で上書きしてすぐ消す（新しい項目は消えた形で届き、同じキーを書いたように見えた）。
    [
      'removing a key with a set and a delete in one transaction',
      (a) =>
        a.doc.transact(() => {
          map(a).set('n1', { ...el('n1'), version: 9 })
          map(a).delete('n1')
        }),
    ],
    [
      'removing a key with a set, a delete and a set of another key in one transaction',
      (a) =>
        a.doc.transact(() => {
          map(a).set('n1', { ...el('n1'), version: 9 })
          map(a).delete('n1')
          map(a).set('other', el('other'))
        }),
    ],
  ]

  test.each(cases)('%s', async (_name, attack) => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    map(b).set('n1', el('n1'))
    await harness.settle()
    const before = Y.encodeStateAsUpdate(harness.room.document)
    const rev = (await harness.room.look()).store.rev
    attack(a, harness)
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'content' })
    expect(Y.encodeStateAsUpdate(harness.room.document)).toEqual(before)
    expect((await harness.room.look()).store.rev).toBe(rev)
    expect(rawKeys(harness)).toEqual(['n1'])
    // 断った接続は、つなぎ直すまで書けない。ほかの人は続けられ、どちらの接続も閉じていない。
    map(a).set('later', el('later'))
    map(b).set('n2', el('n2'))
    await harness.settle()
    expect(b.rejections()).toEqual([])
    expect(b.closeCode).toBeNull()
    expect(rawKeys(harness)).toEqual(['n1', 'n2'])
    // 保存にも残っていない（読み込み直しても同じ）。
    harness.wake()
    const c = await connect(editor)
    expect([...map(c).keys()].sort()).toEqual(['n1', 'n2'])
    expect(readElements(c.doc).every((e) => e.link === null || e.link === undefined)).toBe(true)
    expect(noDuplicates(harness.room.document, c.doc)).toBe(true)
  })
})

describe('limits: the update is refused and only that connection stops', () => {
  test('the number of live elements: new elements over the limit are refused; moves, tombstones and replacing are not', async () => {
    const { harness, owner, editor, connect } = await setup({ maxBoardElements: 3 })
    const a = await connect(owner)
    const b = await connect(editor)
    for (const id of ['e1', 'e2', 'e3']) map(a).set(id, el(id))
    await harness.settle()
    map(b).set('e4', el('e4'))
    await harness.settle()
    expect(b.rejections()[0]).toMatchObject({ reason: 'content', detail: 'board.too-many-elements' })
    expect(rawKeys(harness)).toEqual(['e1', 'e2', 'e3'])
    // a は続けられる: 動かす、消して足す（数は変わらない）。
    map(a).set('e1', { ...el('e1'), x: 500, version: 2 })
    a.doc.transact(() => {
      map(a).set('e2', { ...el('e2'), isDeleted: true, version: 2 })
      map(a).set('e5', el('e5'))
    })
    await harness.settle()
    expect(a.rejections()).toEqual([])
    expect(
      roomElements(harness, false)
        .map((e) => e.id)
        .sort(),
    ).toEqual(['e1', 'e3', 'e5'])
  })

  test('an element over 64 KiB is refused', async () => {
    const { harness, owner, connect } = await setup()
    const a = await connect(owner)
    // 文字は上限（10,000字）の中。日本語の 10,000字を2つで約 60 KB。ほかの項目で 64 KiB を越える。
    const big = el('t1', {
      type: 'text',
      text: 'あ'.repeat(10_000),
      originalText: 'い'.repeat(10_000),
      extra: 'z'.repeat(6_000),
    })
    map(a).set('t1', big)
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'content', detail: 'board.too-large' })
    expect(rawKeys(harness)).toEqual([])
  })

  test('a message over 1 MiB closes only that connection (1009)', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    a.doc.transact(() => {
      for (let i = 0; i < 70; i++)
        map(a).set(`big${i}`, el(`big${i}`, { type: 'text', text: 'x'.repeat(9_000), originalText: 'y'.repeat(9_000) }))
    })
    expect(LIMITS.messageBytes).toBeLessThan(70 * 18_000)
    await harness.settle()
    expect(a.closeCode).toBe(CLOSE_CODES.tooLarge)
    expect(b.closeCode).toBeNull()
    expect(rawKeys(harness)).toEqual([])
    map(b).set('ok', el('ok'))
    await harness.settle()
    expect(rawKeys(harness)).toEqual(['ok'])
  })

  test('the board size limit (the document limit) refuses the update', async () => {
    const { harness, owner, connect } = await setup({ maxDocBytes: 20_000 })
    const a = await connect(owner)
    for (let i = 0; i < 3; i++) map(a).set(`t${i}`, el(`t${i}`, { type: 'text', text: 'x'.repeat(8_000) }))
    await harness.settle()
    expect(a.rejections()[0]).toMatchObject({ reason: 'too-large' })
    expect(rawKeys(harness)).toEqual(['t0', 't1'])
  })
})

describe('a hostile update cannot stall the room or the other screens (T3a-2b review round 1)', () => {
  // TC-9 から: 人の1通が持てる新しいクライアント番号は 256 まで（`MAX_NEW_CLIENTS_PER_UPDATE`）。2万・6万の番号の鎖は、確かめる前に
  // 断る（部屋は止まらず、rev は進まない）。上限の中の、長い消した印の鎖は、今までどおり早く通り、ほかの画面に届く。
  test('long deleted marks from 20,000 clients, and a 60,000-deep chain: refused quickly (TC-9 cap); a long-mark chain within the cap is accepted quickly and reaches the other screen', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    // 部屋と画面の索引に、キーを 1,000（消した印の要素）。前の作りでは、消す印を 4×キーの数＋16 までは番号1つずつたどった。
    for (let k = 0; k < 5; k++) {
      a.doc.transact(() => {
        for (let i = 0; i < 200; i++) map(a).set(`g${k}-${i}`, { ...el(`g${k}-${i}`), isDeleted: true })
      })
      await harness.settle()
    }
    expect(a.rejections()).toEqual([])
    const rev = (await harness.room.look()).store.rev
    for (const [clients, len] of [
      [20_000, 4 * 1000 + 15],
      [60_000, 1],
    ] as const) {
      const first = clients === 20_000 ? 500_000 : 700_000
      const u = deletedChain('elements', first, clients, len)
      expect(u.byteLength).toBeLessThan(LIMITS.messageBytes)
      const p = await connect(owner)
      const t0 = performance.now()
      p.sendUpdate(u)
      await harness.settle()
      const ms = performance.now() - t0
      if (process.env.SHOW_MS) console.log('chain', clients, len, ms)
      expect(ms).toBeLessThan(5000)
      expect(p.rejections().map((r) => r.detail)).toEqual(['room.too-many-clients'])
      expect((await harness.room.look()).store.rev).toBe(rev)
    }
    // 上限の中（200 の番号 × 長い消した印）。
    const u = deletedChain('elements', 900_000, 200, 4 * 1000 + 15)
    const t0 = performance.now()
    a.sendUpdate(u)
    await harness.settle()
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(a.rejections()).toEqual([])
    expect(Y.getState(b.doc.store, 900_000 + 199)).toBe(4 * 1000 + 15) // ほかの画面にも届いた
    expect((await harness.room.look()).store.rev).toBe(rev + 1)
    expect(boardKv(harness.room.document).liveCount()).toBe(1000)
    expect(boardKv(b.doc).liveCount()).toBe(1000)
    // 書き込みは続けられる。
    map(b).set('after', el('after'))
    await harness.settle()
    expect(readElements(a.doc).map((e) => e.id)).toEqual(['after'])
  }, 120_000)
})

describe('restarting the room keeps the elements, the stacking order and the tombstones', () => {
  test.each([
    ['from the update log', {}],
    ['after compaction', { compactAfterUpdates: 2 }],
  ])('%s', async (_name, tuning) => {
    const { harness, id, owner, editor, connect } = await setup(tuning)
    const a = await connect(owner)
    const b = await connect(editor)
    // 重なりの順（index）を、書いた順と違う順にする。
    map(a).set('top', el('top', { index: 'a9' }))
    map(b).set('bottom', el('bottom', { index: 'a1' }))
    map(a).set('mid', el('mid', { index: 'a5' }))
    map(b).set('gone', el('gone', { index: 'a3' }))
    await harness.settle()
    map(a).set('gone', { ...el('gone', { index: 'a3' }), isDeleted: true, version: 2 })
    map(b).set('mid', { ...el('mid', { index: 'a5' }), x: 777, version: 3 })
    await harness.settle()
    const before = roomElements(harness)
    const revs = (await read(harness, id, owner)).body.revs
    // settle は a の送り分を先に渡す: top 1、mid 2、bottom 3、gone 4、gone の消した印 5、mid の直し 6。
    expect(revs).toEqual({ top: 1, mid: 6, bottom: 3 })
    harness.wake()
    const c = await connect(editor)
    const after = readElements(c.doc, { includeDeleted: true })
    expect(after).toEqual(before)
    expect(after.map((e) => e.id)).toEqual(['bottom', 'gone', 'mid', 'top'])
    expect(after.find((e) => e.id === 'gone')?.isDeleted).toBe(true)
    expect(after.find((e) => e.id === 'mid')?.x).toBe(777)
    expect(roomElements(harness)).toEqual(before)
    // 要素ごとの番号も同じ。
    expect((await read(harness, id, owner)).body.revs).toEqual(revs)
  })
})

describe('revision numbers: the room counter and the last revision of each element', () => {
  test('each element keeps the revision that last changed it; a losing concurrent write does not move it', async () => {
    const { harness, id, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    map(a).set('p', el('p'))
    await harness.settle() // rev 1
    map(b).set('q', el('q'))
    await harness.settle() // rev 2
    map(a).set('p', { ...el('p'), x: 1, version: 2 })
    await harness.settle() // rev 3
    const r = await read(harness, id, owner)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({
      ok: true,
      kind: 'board',
      rev: 3,
      rulesVersion: BOARD_RULES_TARGET,
      revs: { p: 3, q: 2 },
    })
    // p は直したときに重なりの順の印も新しくした（テストの el が毎回新しい index を付ける）ので、上に来る。
    expect((r.body.elements as BoardElement[]).map((e) => e.id)).toEqual(['q', 'p'])
    // 消した要素は elements と revs に出ない（数だけ）。
    map(b).set('q', { ...el('q'), isDeleted: true, version: 2 })
    await harness.settle()
    const r2 = await read(harness, id, owner)
    expect(r2.body).toMatchObject({ rev: 4, revs: { p: 3 }, deleted: 1, skipped: 0 })
  })

  test('a concurrent write that loses (Yjs keeps the other value) does not move the element revision', async () => {
    const { harness, id, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    map(a).set('p', el('p'))
    await harness.settle() // rev 1
    // 同じキーに同時に書く（配列の同じ所に、2人が足す）。Yjs は、クライアント番号の大きいほうを右に置く（並びで後ろが勝つ）。
    // a を大きくし、b が後に届いて負けるようにする。
    a.doc.clientID = 2_000_000_000
    b.doc.clientID = 10
    map(a).set('p', { ...el('p'), x: 111, version: 2 })
    map(b).set('p', { ...el('p'), x: 222, version: 2 })
    await harness.settle() // a: rev 2、b: rev 3（値は変わらない）、部屋の片づけ: rev 4（b の項目を消す。値は変わらない）
    expect((boardKv(harness.room.document).get('p') as BoardElement).x).toBe(111)
    expect((readElements(b.doc)[0] as BoardElement).x).toBe(111)
    const r = await read(harness, id, owner)
    expect(r.body).toMatchObject({ rev: 4, revs: { p: 2 } })
    // R15: 部屋が重なりの古い方を消し、全員の手元にも届いている。
    expect(noDuplicates(harness.room.document, a.doc, b.doc)).toBe(true)
    expect(boardKv(harness.room.document).liveCount()).toBe(1)
  })

  // R15: 同時に同じ要素を書くと、部屋で一時的に2つ以上生きる。部屋は当てた後に古い方を消し、全員が同じ要素を読む。
  test('R15: three people write the same elements at once; the room deletes the older items and everyone reads the same', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    const c = await connect(owner) // 同じ人の2つめの画面（別のクライアント番号）
    map(a).set('p', el('p'))
    map(a).set('q', el('q'))
    await harness.settle()
    // 部屋で重なりが本当に起きたか（テストが弱くないこと）を数える。
    let dupSeen = 0
    const roomKv = boardKv(harness.room.document)
    harness.room.document.on('afterTransaction', () => {
      if (roomKv.duplicateKeys().length > 0) dupSeen++
    })
    for (let round = 0; round < 20; round++) {
      // 3人が、互いを見ずに同じ要素を書く（settle の前に全部書く）。
      a.doc.transact(() => {
        map(a).set('p', { ...el('p'), x: round, version: 10 + round })
        map(a).set('q', { ...el('q'), x: round, version: 10 + round })
      })
      map(b).set('p', { ...el('p'), y: round, version: 10 + round })
      map(c).set('q', { ...el('q'), y: round, version: 10 + round })
      await harness.settle()
      expect([...a.rejections(), ...b.rejections(), ...c.rejections()]).toEqual([])
      const room = readElements(harness.room.document, { includeDeleted: true })
      for (const x of [a, b, c]) expect(readElements(x.doc, { includeDeleted: true })).toEqual(room)
      expect(noDuplicates(harness.room.document, a.doc, b.doc, c.doc)).toBe(true)
      expect(boardKv(harness.room.document).liveCount()).toBe(2)
    }
    expect(dupSeen).toBeGreaterThanOrEqual(20)
    // 読み込み直しても同じ。
    const before = readElements(harness.room.document, { includeDeleted: true })
    harness.wake()
    const d = await connect(editor)
    expect(readElements(d.doc, { includeDeleted: true })).toEqual(before)
    expect(noDuplicates(d.doc)).toBe(true)
  })

  // T3a-2b レビュー3回目（中）: 打ち消し（保留の確かめ）と重なりの片づけを、同じ当てる前の状態から作ると、勝つ方の悪い値を
  // 打ち消しが消し、片づけが古い方（正しい値）も消して、キーごと無くなった。今は、打ち消しがある回は片づけを作らず、打ち消しを
  // 当てた後の状態で片づける。
  test('a held bad value that lands as the winner is removed, and the key keeps its earlier value (not removed by the clean-up)', async () => {
    const { harness, owner, editor, connect } = await setup()
    const a = await connect(owner)
    const b = await connect(editor)
    map(a).set('e1', el('e1', { x: 11 }))
    await harness.settle()
    map(a).set('e2', el('e2'))
    await harness.settle()
    const A = boardKv(a.doc).liveIds('e1')[0]!
    // 1. 左の隣（X:0）がまだ無い、決まりに合わない e1 の値。保留で通る。
    a.sendUpdate(
      craft(4243, 1, [anyItem([{ key: 'e1', val: EVIL.jsLink('e1') }], { origin: { client: 4243, clock: 0 } })]),
    )
    await harness.settle()
    expect(a.rejections()).toEqual([])
    // 2. X:0 を、A を左の隣にした消した印で送る。保留の項目は A の右（勝つ方）に入る。
    a.sendUpdate(craft(4243, 0, [deletedItem(1, { origin: A })]))
    await harness.settle()
    expect(a.rejections()).toEqual([])
    for (const doc of [harness.room.document, b.doc]) {
      expect(boardKv(doc).has('e1')).toBe(true)
      expect((boardKv(doc).get('e1') as BoardElement).x).toBe(11)
      expect((boardKv(doc).get('e1') as BoardElement).link ?? null).toBeNull()
      expect(boardKv(doc).duplicateKeys()).toEqual([])
      expect(boardKv(doc).has('e2')).toBe(true)
    }
  })

  // R5b: 改訂番号の値が、画面を何回開いても長くならない（試作C は状態ベクトルの文字で、開いた画面の数だけ伸びた）。
  test('R5b: after 1,000 connections that each wrote once, the revision is still a plain number', async () => {
    const { harness, id, owner, connect } = await setup()
    const first = await connect(owner)
    map(first).set('m', el('m'))
    await harness.settle()
    await harness.close(first)
    // hello の大きさから、番号の桁を引いたもの。
    const helloSize = (c: FakeClient) => JSON.stringify(c.hello()).length - String(c.hello()?.rev).length
    const sizes: number[] = []
    for (let i = 0; i < 1000; i++) {
      const c = await connect(owner) // 毎回、新しい手元の文書（新しいクライアント番号）
      if (i === 0 || i === 999) sizes.push(helloSize(c))
      map(c).set('m', { ...el('m'), x: i, version: i + 2 })
      await harness.settle()
      expect(c.rejections()).toEqual([])
      await harness.close(c)
    }
    const r = await read(harness, id, owner)
    expect(r.body.rev).toBe(1001)
    expect(Number.isSafeInteger(r.body.rev)).toBe(true)
    expect(r.body.revs).toEqual({ m: 1001 })
    // hello の大きさは、番号の桁が増えた分だけ。接続の回数に比例しない。
    expect(sizes[1]).toBe(sizes[0] as number)
    // Yjs の状態ベクトル（試作C の版の文字のもと）は、接続の数だけ伸びている（比べのため）。
    expect(Y.encodeStateVector(harness.room.document).byteLength).toBeGreaterThan(1000 * 5)
  }, 120_000)

  // R14: 構造の数を、読む口で知らせる（8割で near、10割で full。エージェントの道具 T3a-4 が使う）。
  test('the read path reports the struct capacity: ok, near at 80%, full at the limit', async () => {
    const { harness, id, owner, editor, connect } = await setup({ maxStructs: 100 })
    const a = await connect(owner)
    const b = await connect(editor)
    const level = async () =>
      (await read(harness, id, owner)).body.capacity as { structs: number; limit: number; level: string }
    map(a).set('e0', el('e0'))
    map(a).set('e1', el('e1'))
    await harness.settle()
    expect(await level()).toMatchObject({ limit: 100, level: 'ok' })
    // 配列の形では、1人が書き続けても構造はほとんど増えない（R15）。2人が交互に同じ要素を書くと、書いた分だけ増える。
    const writers = [a, b]
    let k = 0
    while ((await level()).structs < 80) {
      map(writers[k % 2]!).set('e0', { ...el('e0'), x: k, version: k + 2 })
      await harness.settle()
      k++
    }
    expect((await level()).level).toBe('near')
    while (a.rejections().length === 0 && b.rejections().length === 0) {
      map(writers[k % 2]!).set('e0', { ...el('e0'), x: k, version: k + 2 })
      await harness.settle()
      k++
    }
    expect([...a.rejections(), ...b.rejections()][0]).toMatchObject({ reason: 'too-many-parts' })
    // 断られた時点で、部屋はちょうど上限（当てると上限を越える更新を断るため）。
    expect(await level()).toMatchObject({ structs: 100, level: 'full' })
    expect(capacityOf(79, 100).level).toBe('ok')
  })

  test('the read path does not answer people without access, and does not write', async () => {
    const { harness, id, outsider: stranger, owner, connect } = await setup()
    const a = await connect(owner)
    map(a).set('s', el('s'))
    await harness.settle()
    const before = (await harness.room.look()).store.rev
    expect((await read(harness, id, stranger)).status).toBe(404)
    expect((await read(harness, id, owner)).status).toBe(200)
    expect((await harness.room.look()).store.rev).toBe(before)
  })
})

// SPEC v06 3a 章 R16: T3a-2b の残りの確かめ（上限ちょうどの重なり、片づけが中身の変更として数えられないこと）。
describe('R16: the element limit with duplicates, and the clean-up is not a content change', () => {
  const LIMIT = 3
  /** 上限ちょうど（3つ）のボード。 */
  async function full() {
    const s = await setup({ maxBoardElements: LIMIT, lastEditSameMs: 0, lastEditSwitchMs: 0 })
    const a = await s.connect(s.owner)
    const b = await s.connect(s.editor)
    a.doc.transact(() => {
      for (const id of ['e1', 'e2', 'e3']) map(a).set(id, el(id))
    })
    await s.harness.settle()
    expect(boardKv(s.harness.room.document).liveCount()).toBe(LIMIT)
    return { ...s, a, b }
  }

  test('(a) at the limit, two people write the same element at once: both pass, and after the clean-up the live items are at the limit', async () => {
    const { harness, a, b } = await full()
    let dupSeen = 0
    harness.room.document.on('afterTransaction', () => {
      if (boardKv(harness.room.document).duplicateKeys().length > 0) dupSeen++
    })
    a.doc.clientID = 2_000_000_000
    b.doc.clientID = 10
    map(a).set('e1', { ...el('e1'), x: 111, version: 2 })
    map(b).set('e1', { ...el('e1'), x: 222, version: 2 })
    await harness.settle()
    expect([...a.rejections(), ...b.rejections()]).toEqual([])
    expect(dupSeen).toBeGreaterThan(0) // 部屋で、本当に一時的に上限を越えた（4つ生きた）
    const kv = boardKv(harness.room.document)
    expect(kv.liveCount()).toBe(LIMIT)
    expect(kv.duplicateKeys()).toEqual([])
    for (const doc of [a.doc, b.doc]) expect(readElements(doc)).toEqual(readElements(harness.room.document))
  })

  test('(b) at the limit, an update that adds a new key is refused (only that connection stops)', async () => {
    const { harness, a, b } = await full()
    map(b).set('e4', el('e4'))
    await harness.settle()
    expect(b.rejections()[0]).toMatchObject({ reason: 'content', detail: 'board.too-many-elements' })
    expect(boardKv(harness.room.document).has('e4')).toBe(false)
    expect(boardKv(harness.room.document).liveCount()).toBe(LIMIT)
    // a は書ける（今ある要素を動かす）。
    map(a).set('e2', { ...el('e2'), x: 77, version: 2 })
    await harness.settle()
    expect(a.rejections()).toEqual([])
  })

  test('(c) at the limit, one update adds an item for every live key without deleting the old ones: after the clean-up no key is over, nothing is over the limit, and the room keeps working', async () => {
    const { harness, a, b } = await full()
    // 公開の口で、消さずに終わりに足す（`@app/ykv` を通さない作り物の画面）。1つの更新で、違うキー3つに1つずつ。
    a.doc.getArray('elements').push([
      { key: 'e1', val: { ...el('e1'), x: 901, version: 5 } },
      { key: 'e2', val: { ...el('e2'), x: 902, version: 5 } },
      { key: 'e3', val: { ...el('e3'), x: 903, version: 5 } },
    ])
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const kv = boardKv(harness.room.document)
    expect(kv.duplicateKeys()).toEqual([])
    expect(kv.liveCount()).toBe(LIMIT)
    // 足した方（並びで後ろ）が勝つ。全員が同じ。
    expect(readElements(harness.room.document).map((e) => e.x)).toEqual([901, 902, 903])
    for (const doc of [a.doc, b.doc]) expect(readElements(doc)).toEqual(readElements(harness.room.document))
    // 部屋は止まらない: 続けて書ける。新しいキーは、まだ断る。
    map(b).set('e1', { ...el('e1'), x: 5, version: 6 })
    await harness.settle()
    expect(b.rejections()).toEqual([])
    map(b).set('e9', el('e9'))
    await harness.settle()
    expect(b.rejections()[0]).toMatchObject({ detail: 'board.too-many-elements' })
    expect(kv.liveCount()).toBe(LIMIT)
  })

  async function sideEffects(s: Awaited<ReturnType<typeof full>>) {
    const [row] = await s.db
      .select({ at: artifacts.lastEditedAt, userId: artifacts.lastEditorUserId, via: artifacts.lastEditorVia })
      .from(artifacts)
      .where(eq(artifacts.id, s.id))
    const evs = await s.db.select().from(events).where(eq(events.artifactId, s.id))
    const notes = await s.db.select().from(notifications)
    const store = (s.harness.room as unknown as { store: { kvGet(k: string): string | null; rev: number } }).store
    return {
      lastEdit: row,
      events: evs.length,
      notifications: notes.length,
      dirty: store.kvGet('snapshot:dirty'),
      rev: store.rev,
    }
  }

  test('3: the room’s clean-up write moves the revision but not the last editor, events, notifications or the automatic version trigger', async () => {
    const s = await full()
    const { harness, a, b } = s
    // 1) ふつうの同時の書き込み: 人の書き込みの後に、部屋の片づけ（通し番号が1つ進む）。片づけは「最後に直した人」を
    //    部屋にしない（人のまま）。出来事・知らせは増えない。
    const before = await sideEffects(s)
    a.doc.clientID = 2_000_000_000
    b.doc.clientID = 10
    map(a).set('e1', { ...el('e1'), x: 111, version: 2 })
    map(b).set('e1', { ...el('e1'), x: 222, version: 2 })
    await harness.settle()
    const after = await sideEffects(s)
    expect(after.rev).toBe(before.rev + 3) // a、b（負け）、片づけ
    expect(after.lastEdit?.via).toBe('session')
    expect([s.owner, s.editor]).toContain(after.lastEdit?.userId)
    expect(after.events).toBe(before.events)
    expect(after.notifications).toBe(before.notifications)

    // 2) 片づけだけの書き込み: 前の片づけが入らなかった（重なりが部屋に残った）後に、中身を変えない更新（隣がまだ無いので
    //    保留になる項目）が来て、部屋が片づけだけをする。版の自動の写しのきっかけ（まだ版になっていない変更の印）を付けない。
    let n = 0
    const arm = () => {
      n++
      if (n === 2) harness.control.failProbe = 1 // 2つ目の人の更新（b）の後の、片づけの写しへの当てを落とす
    }
    harness.room.document.on('update', arm)
    map(a).set('e2', { ...el('e2'), x: 1, version: 3 })
    map(b).set('e2', { ...el('e2'), x: 2, version: 3 })
    await harness.settle()
    harness.room.document.off('update', arm)
    expect(boardKv(harness.room.document).duplicateKeys()).toEqual(['e2'])
    const store = (harness.room as unknown as { store: { kvDelete(k: string): void } }).store
    store.kvDelete('snapshot:dirty') // 版にしたばかり、とする
    harness.control.now = NOW + 60_000
    const mid = await sideEffects(s)
    expect(mid.dirty).toBeNull()
    // 隣は、送った人（a）の番号の、まだ部屋に無い通し番号（ほかの人のまだ無い番号は、部屋が断る。TC-9）。
    const ahead = Y.getState(harness.room.document.store, a.doc.clientID) + 7
    a.sendUpdate(
      craft(424_242, 0, [
        anyItem([{ key: 'e3', val: { ...el('e3'), version: 9 } }], {
          origin: { client: a.doc.clientID, clock: ahead },
        }),
      ]),
    )
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const end = await sideEffects(s)
    expect(boardKv(harness.room.document).duplicateKeys()).toEqual([]) // 片づけは入った
    expect(end.rev).toBe(mid.rev + 1) // 保留は番号を進めず、片づけが1つ進めた
    expect(end.dirty).toBeNull() // 版の自動の写しのきっかけを付けない
    expect(end.lastEdit).toEqual(mid.lastEdit)
    expect(end.events).toBe(mid.events)
    expect(end.notifications).toBe(mid.notifications)
  })
})
