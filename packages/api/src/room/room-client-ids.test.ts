// TC-9: クライアント番号の持ち主。ほかの人の番号で先に書くと、その人の書き込みが知らせのないまま落ちる穴を、部屋が塞ぐ。
// 部屋の芯の道（形に依らない）なので、段1の素の文字で見る（room-faults.test.ts と同じ）。エディターの形とエージェントの
// 書き込みは room-client-ids.editor.test.ts。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { DOC_RULES } from '@app/shared'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'
import { seedCast } from '../db/seed'
import { makeDb } from '../test/harness'
import { and, eq } from 'drizzle-orm'
import { shares } from '../db/schema'
import {
  CURSOR_CLAIM_KEEP_MS,
  KV_CLIENT_OWNER,
  MAX_CURSOR_CLAIMS,
  MAX_NEW_CLIENTS_PER_UPDATE,
  MAX_WAITING_CLIENTS_PER_USER,
  RESERVED_ROOM_CLIENT,
  ROOM_CLIENT_OWNER,
  checkClientIds,
} from './client-ids'
import { type FakeClient, type RoomHarness, loadRoomClass, makeRoomHarness } from './testing'

const Room = await loadRoomClass(mock.module)
const CORE_FORM = { docRulesTarget: DOC_RULES.plainText } as const
const NOW = 1_800_000_000_000
const rooms: RoomHarness[] = []
const docs: Y.Doc[] = []

afterEach(() => {
  for (const harness of rooms.splice(0)) {
    for (const client of harness.clients) {
      client.awareness.destroy()
      client.doc.destroy()
    }
  }
  for (const doc of docs.splice(0)) doc.destroy()
})

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const harness = makeRoomHarness(Room, { artifactId: cast.doc, db, tuning: CORE_FORM })
  harness.control.now = NOW
  rooms.push(harness)
  return { ...cast, db, harness }
}

/** `from` の今の中身から、番号 `clientID` で書いた更新を作る（行儀の悪い画面のまね）。 */
function forge(from: Y.Doc, clientID: number, write: (text: Y.Text) => void): Uint8Array {
  const scratch = new Y.Doc()
  docs.push(scratch)
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(from))
  scratch.clientID = clientID
  const before = Y.encodeStateVector(scratch)
  write(scratch.getText('body'))
  return Y.encodeStateAsUpdate(scratch, before)
}

const detail = (c: FakeClient) => c.rejections().map((r) => r.detail)
const owners = (h: RoomHarness) =>
  Object.fromEntries(
    (h.room as unknown as { store: { kvList(p: string): { key: string; value: string }[] } }).store
      .kvList(KV_CLIENT_OWNER)
      .map((r) => [r.key.slice(KV_CLIENT_OWNER.length), r.value]),
  )

describe('ほかの人のクライアント番号で書く（TC-9）', () => {
  test('つながっていない間の編集: 先にほかの人が同じ番号・同じ通し番号で書いても、本人の編集は落ちない', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const victim = await harness.connect(owner)
    victim.text.insert(0, 'a')
    await harness.settle()
    await harness.drop(victim)
    victim.text.insert(1, 'b') // 切れている間の編集（番号 victim、通し番号 1）

    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, victim.doc.clientID, (t) => t.insert(1, 'X')))
    await harness.settle()

    // 本人がつなぎ直すと、切れていた間の編集が部屋に入り、ほかの人にも見える。
    const back = await harness.connect(owner, { doc: victim.doc })
    expect(await harness.readText(viewer)).toBe('ab')
    expect(back.rejections()).toEqual([])
    // 断られる: 番号は先に書いた owner のもの。
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })

  test('送っている途中の更新（まだ部屋に届いていない番号）でも同じ', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const victim = await harness.connect(owner)
    victim.text.insert(0, 'a')
    await harness.settle()
    victim.text.insert(1, 'b') // 出す箱にある（まだ部屋が受けていない）
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, victim.doc.clientID, (t) => t.insert(1, 'X')))
    // 先に attacker の箱を渡す。
    while (attacker.outbox.length > 0) {
      const m = attacker.outbox.shift() as Uint8Array
      await harness.state.event(() => harness.room.webSocketMessage(attacker.ws as never, m), { reply: false })
    }
    await harness.settle()
    expect(await harness.readText(viewer)).toBe('ab')
    expect(victim.rejections()).toEqual([])
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })

  test('部屋にまだ無い、ほかの人の番号を消す印と、それを指す項目は断る', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const victim = await harness.connect(owner)
    victim.text.insert(0, 'a')
    await harness.settle()
    const id = victim.doc.clientID
    const known = Y.getState(victim.doc.store, id)

    // 消す印だけの更新（番号 id の、まだ無い通し番号 known..known+4）。
    const ds = encoding.createEncoder()
    encoding.writeVarUint(ds, 0) // 構造なし
    encoding.writeVarUint(ds, 1)
    encoding.writeVarUint(ds, id)
    encoding.writeVarUint(ds, 1)
    encoding.writeVarUint(ds, known)
    encoding.writeVarUint(ds, 5)
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(encoding.toUint8Array(ds))
    await harness.settle()

    // まだ無い通し番号を隣に指す項目（自分の番号で）。
    const attacker2 = await harness.connect(editor)
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, 1)
    encoding.writeVarUint(e, 1)
    encoding.writeVarUint(e, attacker2.doc.clientID)
    encoding.writeVarUint(e, 0)
    encoding.writeUint8(e, 0x80 | 4)
    encoding.writeVarUint(e, id)
    encoding.writeVarUint(e, known + 3)
    encoding.writeVarString(e, 'x')
    encoding.writeVarUint(e, 0)
    attacker2.sendUpdate(encoding.toUint8Array(e))
    await harness.settle()

    victim.text.insert(1, 'bcdef')
    await harness.settle()
    expect(await harness.readText(viewer)).toBe('abcdef')
    expect(victim.rejections()).toEqual([])
    expect(detail(attacker)).toEqual(['room.future-delete'])
    expect(detail(attacker2)).toEqual(['room.future-origin'])
  })

  test('片づけた印（GC）で、ほかの人の番号の先を埋めるのも断る', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const victim = await harness.connect(owner)
    victim.text.insert(0, 'a')
    await harness.settle()
    await harness.drop(victim)
    victim.text.insert(1, 'b')
    const e = encoding.createEncoder()
    encoding.writeVarUint(e, 1)
    encoding.writeVarUint(e, 1)
    encoding.writeVarUint(e, victim.doc.clientID)
    encoding.writeVarUint(e, 1)
    encoding.writeUint8(e, 0) // GC
    encoding.writeVarUint(e, 3)
    encoding.writeVarUint(e, 0)
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(encoding.toUint8Array(e))
    await harness.settle()
    await harness.connect(owner, { doc: victim.doc })
    expect(await harness.readText(viewer)).toBe('ab')
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })

  test('カーソルで見えた番号（まだ1字も書いていない人）で先に書いても、その人の最初の編集は落ちない', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const victim = await harness.connect(owner)
    victim.awareness.setLocalStateField('cursor', null)
    await harness.settle()
    await harness.drop(victim)
    victim.text.insert(0, 'a') // 切れている間の最初の編集（番号 victim、通し番号 0）
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, victim.doc.clientID, (t) => t.insert(0, 'X')))
    await harness.settle()
    const back = await harness.connect(owner, { doc: victim.doc })
    expect(await harness.readText(viewer)).toBe('a')
    expect(back.rejections()).toEqual([])
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })

  // レビュー 1往復めの重い1: 持ち主の無い番号を、ほかの編集の人がカーソルで先に取る道。
  test('閲覧の間に見せたカーソルの番号も本人のもの。後で編集の人になって、切れていた間の編集を送れる', async () => {
    const { db, doc, harness, owner, editor, viewer } = await setup()
    const seed = await harness.connect(owner)
    seed.text.insert(0, 'a')
    await harness.settle()
    const victim = await harness.connect(viewer)
    victim.awareness.setLocalStateField('cursor', null)
    await harness.settle()
    expect(owners(harness)[String(victim.doc.clientID)]).toBe(viewer)
    await harness.drop(victim)
    // 本人が切れた後に、攻める側が本人の番号を名乗り、その番号で書く。
    const attacker = await harness.connect(editor)
    attacker.sendRawAwareness([{ clientID: victim.doc.clientID, clock: 99, state: { cursor: null } }])
    await harness.settle()
    expect(owners(harness)[String(victim.doc.clientID)]).toBe(viewer)
    attacker.sendUpdate(forge(attacker.doc, victim.doc.clientID, (t) => t.insert(1, 'X')))
    await harness.settle()
    expect(detail(attacker)).toEqual(['room.client-taken'])
    // 本人が編集の人になり、同じ画面の文書で切れていた間の編集を送る。
    await db
      .update(shares)
      .set({ role: 'editor' })
      .where(and(eq(shares.artifactId, doc), eq(shares.subjectId, viewer)))
    victim.text.insert(1, 'OFFLINE')
    const back = await harness.connect(viewer, { doc: victim.doc })
    expect(back.hello()?.role).toBe('editor')
    expect(back.rejections()).toEqual([])
    expect(await harness.readText(owner)).toBe('aOFFLINE')
  })

  test('書かずに 21 回開き直しても、切れて未送信の編集を持つ古い画面の番号は外れない（30 日の間）', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const old = await harness.connect(owner)
    old.awareness.setLocalStateField('cursor', null)
    await harness.settle()
    await harness.drop(old)
    old.text.insert(0, 'OFFLINE')
    for (let i = 0; i < MAX_CURSOR_CLAIMS + 1; i++) {
      harness.control.now = NOW + (i + 1) * 60_000
      const c = await harness.connect(owner)
      c.awareness.setLocalStateField('cursor', { i })
      await harness.settle()
      await harness.drop(c)
    }
    expect(owners(harness)[String(old.doc.clientID)]).toBe(owner)
    const attacker = await harness.connect(editor)
    attacker.sendRawAwareness([{ clientID: old.doc.clientID, clock: 99, state: { cursor: null } }])
    attacker.sendUpdate(forge(attacker.doc, old.doc.clientID, (t) => t.insert(0, 'X')))
    await harness.settle()
    expect(detail(attacker)).toEqual(['room.client-taken'])
    const back = await harness.connect(owner, { doc: old.doc })
    expect(back.rejections()).toEqual([])
    expect(await harness.readText(viewer)).toBe('OFFLINE')
  })

  test('30 日を過ぎ、今だれも使っていない・文書に無いカーソルの番号だけが外れる（表は育たない）', async () => {
    const { harness, owner } = await setup()
    const live = await harness.connect(owner)
    live.awareness.setLocalStateField('cursor', null)
    await harness.settle()
    const ids: number[] = []
    for (let i = 0; i < MAX_CURSOR_CLAIMS + 10; i++) {
      const c = await harness.connect(owner)
      c.awareness.setLocalStateField('cursor', { i })
      await harness.settle()
      ids.push(c.doc.clientID)
      await harness.drop(c)
    }
    harness.control.now = NOW + CURSOR_CLAIM_KEEP_MS + 60_000
    const late = await harness.connect(owner)
    late.awareness.setLocalStateField('cursor', null)
    await harness.settle()
    const rows = owners(harness)
    // 今つながっている2つ（live と late）は残る。古い番号は外れ、表は上限の数に戻る。
    expect(rows[String(live.doc.clientID)]).toBe(owner)
    expect(rows[String(late.doc.clientID)]).toBe(owner)
    expect(Object.values(rows).filter((v) => v === owner)).toHaveLength(MAX_CURSOR_CLAIMS)
    expect(ids.filter((id) => rows[String(id)] === undefined).length).toBeGreaterThan(0)
  })

  test('1通に新しい番号が 256 を越えると、確かめる前に断る（上限ちょうどは通る）', async () => {
    const { harness, editor, viewer } = await setup()
    const many = (first: number, n: number) => {
      const e = encoding.createEncoder()
      encoding.writeVarUint(e, n)
      for (let i = 0; i < n; i++) {
        encoding.writeVarUint(e, 1)
        encoding.writeVarUint(e, first + i)
        encoding.writeVarUint(e, 0)
        encoding.writeUint8(e, 4) // 文字（親は根）
        encoding.writeVarUint(e, 1)
        encoding.writeVarString(e, 'body')
        encoding.writeVarString(e, 'x')
      }
      encoding.writeVarUint(e, 0)
      return encoding.toUint8Array(e)
    }
    const a = await harness.connect(editor)
    a.sendUpdate(many(10_000, MAX_NEW_CLIENTS_PER_UPDATE))
    await harness.settle()
    expect(a.rejections()).toEqual([])
    const b = await harness.connect(editor)
    b.sendUpdate(many(20_000, MAX_NEW_CLIENTS_PER_UPDATE + 1))
    await harness.settle()
    expect(detail(b)).toEqual(['room.too-many-clients'])
    expect((await harness.readText(viewer)).length).toBe(MAX_NEW_CLIENTS_PER_UPDATE)
  })

  // レビュー 3往復めの重い1: 部屋が待たせている分（当たらない待ち）は、上限の数に入れない。待ちの数は、1人ごとに上限。
  test('当たらない待ちを受け取った画面が、切れた間に打ってつなぎ直しても断られない。待ちは1人 64 番号まで', async () => {
    const { harness, owner, editor, viewer } = await setup()
    /** n 個の番号の、当たらない待ち（番号 i の項目は、番号 i+1 のまだ無い通し番号 100 を隣に指す。輪にする）。 */
    const stuck = (first: number, n: number) => {
      const e = encoding.createEncoder()
      encoding.writeVarUint(e, n)
      for (let i = 0; i < n; i++) {
        encoding.writeVarUint(e, 1)
        encoding.writeVarUint(e, first + i)
        encoding.writeVarUint(e, 0)
        encoding.writeUint8(e, 0x80 | 4)
        encoding.writeVarUint(e, first + ((i + 1) % n))
        encoding.writeVarUint(e, 100)
        encoding.writeVarString(e, 'w')
      }
      encoding.writeVarUint(e, 0)
      return encoding.toUint8Array(e)
    }
    const seed = await harness.connect(owner)
    seed.text.insert(0, 'a')
    await harness.settle()
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(stuck(40_000, MAX_WAITING_CLIENTS_PER_USER))
    await harness.settle()
    expect(attacker.rejections()).toEqual([])
    expect((await harness.room.look()).hasPending).toBe(true)
    // 待ちを、もう1つ増やす更新は断る。
    const attacker2 = await harness.connect(editor)
    attacker2.sendUpdate(stuck(50_000, 1))
    await harness.settle()
    expect(detail(attacker2)).toEqual(['room.too-many-waiting'])
    // 待ちを受け取った正しい画面（同期の返事に、待ちが入る）が、切れた間に打ち、つなぎ直す。
    const victim = await harness.connect(owner)
    await harness.drop(victim)
    victim.text.insert(1, 'OFFLINE')
    const back = await harness.connect(owner, { doc: victim.doc })
    expect(back.rejections()).toEqual([])
    expect(await harness.readText(viewer)).toBe('aOFFLINE')
  })

  test('決まりだけ: 部屋が待たせている 300 の番号の送り返しは、新しい番号に数えない', () => {
    const n = 300
    /** 待ち（番号 60,000〜）の項目を書く。`withMine` なら、番号 7 の新しい字も1つ足す（正しい画面の送り返しと編集）。 */
    const build = (withMine: boolean) => {
      const e = encoding.createEncoder()
      encoding.writeVarUint(e, n + (withMine ? 1 : 0))
      if (withMine) {
        encoding.writeVarUint(e, 1)
        encoding.writeVarUint(e, 7)
        encoding.writeVarUint(e, 0)
        encoding.writeUint8(e, 4)
        encoding.writeVarUint(e, 1)
        encoding.writeVarString(e, 'body')
        encoding.writeVarString(e, 'x')
      }
      for (let i = 0; i < n; i++) {
        encoding.writeVarUint(e, 1)
        encoding.writeVarUint(e, 60_000 + i)
        encoding.writeVarUint(e, 0)
        encoding.writeUint8(e, 0x80 | 4)
        encoding.writeVarUint(e, 60_000 + ((i + 1) % n))
        encoding.writeVarUint(e, 100)
        encoding.writeVarString(e, 'w')
      }
      encoding.writeVarUint(e, 0)
      return encoding.toUint8Array(e)
    }
    const room = new Y.Doc()
    docs.push(room)
    Y.applyUpdate(room, build(false))
    expect(room.store.pendingStructs).not.toBeNull()
    const relay = Y.decodeUpdate(build(true))
    expect(new Set(relay.structs.map((x) => x.id.client)).size).toBe(n + 1)
    const owners = new Map<number, string>()
    for (let i = 0; i < n; i++) owners.set(60_000 + i, 'attacker')
    expect(checkClientIds(relay, room, 'me', (c) => owners.get(c) ?? null)).toEqual({
      ok: true,
      claims: [7],
      owner: 'me',
    })
    // 部屋に無い 300 の番号（待ちでもない）は、上限で断る。
    expect(checkClientIds(relay, new Y.Doc(), 'me', () => null)).toEqual({ ok: false, rule: 'room.too-many-clients' })
  })

  test('1人の6万の鎖（項目ごとに前の項目を隣に指す）でも、確かめは 1 秒の内', () => {
    const room = new Y.Doc()
    docs.push(room)
    const e = encoding.createEncoder()
    const n = 60_000
    encoding.writeVarUint(e, 1)
    encoding.writeVarUint(e, n)
    encoding.writeVarUint(e, 4242)
    encoding.writeVarUint(e, 0)
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        encoding.writeUint8(e, 4)
        encoding.writeVarUint(e, 1)
        encoding.writeVarString(e, 'body')
      } else {
        // 右の隣を、前の項目に（隣の続きにならないので、Yjs はまとめない）。
        encoding.writeUint8(e, 0x40 | 4)
        encoding.writeVarUint(e, 4242)
        encoding.writeVarUint(e, i - 1)
      }
      encoding.writeVarString(e, 'x')
    }
    encoding.writeVarUint(e, 0)
    const decoded = Y.decodeUpdate(encoding.toUint8Array(e))
    expect(decoded.structs.length).toBe(n)
    const t0 = performance.now()
    const v = checkClientIds(decoded, room, 'me', () => null)
    const ms = performance.now() - t0
    expect(v.ok).toBe(true)
    expect(ms).toBeLessThan(1000)
  })

  test('サーバー用の番号（1）は、人には使わせない', async () => {
    const { harness, editor } = await setup()
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, RESERVED_ROOM_CLIENT, (t) => t.insert(0, 'X')))
    await harness.settle()
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })

  test('持ち主は休眠と立て直しの後も残る', async () => {
    const { harness, owner, editor } = await setup()
    const victim = await harness.connect(owner)
    victim.text.insert(0, 'a')
    await harness.settle()
    expect(owners(harness)[String(victim.doc.clientID)]).toBe(owner)
    harness.wake()
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, victim.doc.clientID, (t) => t.insert(1, 'X')))
    await harness.settle()
    expect(detail(attacker)).toEqual(['room.client-taken'])
  })
})

describe('正しい使い方は止めない（TC-9）', () => {
  test('同じ人のつなぎ直し・別のタブ・前の画面の番号（手元に残った編集）', async () => {
    const { harness, owner, viewer } = await setup()
    const tab1 = await harness.connect(owner)
    tab1.text.insert(0, 'a')
    await harness.settle()
    await harness.drop(tab1)
    tab1.text.insert(1, 'b')
    // 読み直した画面: 手元の保存（前の番号の、まだ送っていない編集）を、新しい番号の文書に読み込む。
    const restored = new Y.Doc()
    docs.push(restored)
    Y.applyUpdate(restored, Y.encodeStateAsUpdate(tab1.doc))
    expect(restored.clientID).not.toBe(tab1.doc.clientID)
    const tab2 = await harness.connect(owner, { doc: restored })
    tab2.text.insert(2, 'c')
    await harness.settle()
    // 同じ人の、もう1つのタブが、前の番号の文書のまま、つなぎ直す。
    const tab3 = await harness.connect(owner, { doc: tab1.doc })
    tab3.text.insert(0, '0')
    await harness.settle()
    for (const c of [tab2, tab3]) expect(c.rejections()).toEqual([])
    expect(await harness.readText(viewer)).toBe('0abc')
  })

  test('2人の同時の編集・逆順・取り消し', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const a = await harness.connect(owner)
    const b = await harness.connect(editor)
    a.text.insert(0, 'hello')
    await harness.settle()
    const undo = new Y.UndoManager(b.text, { captureTimeout: 0 })
    b.text.insert(5, ' world')
    a.text.insert(0, '>')
    await harness.settle()
    undo.undo()
    await harness.settle()
    undo.redo()
    a.text.delete(0, 1)
    await harness.settle()
    // b が切れている間に a が消した字を、b が戻してつなぎ直す（取り消しの戻しは新しい項目）。
    await harness.drop(b)
    undo.undo()
    const b2 = await harness.connect(editor, { doc: b.doc })
    await harness.settle()
    for (const c of [a, b, b2]) expect(c.rejections()).toEqual([])
    expect(await harness.readText(viewer)).toBe('hello')
    undo.destroy()
  })

  test('前からある中身の番号（持ち主の記録が無い）: 最初に続きを書いた人のものになる', async () => {
    const { harness, owner, editor, viewer } = await setup()
    const old = await harness.connect(owner)
    old.text.insert(0, 'a')
    await harness.settle()
    // この直しの前の部屋のまね: 持ち主の記録を消す。
    const store = (harness.room as unknown as { store: { kvDelete(k: string): void } }).store
    store.kvDelete(`${KV_CLIENT_OWNER}${old.doc.clientID}`)
    harness.wake()
    await harness.drop(old)
    old.text.insert(1, 'b')
    const back = await harness.connect(owner, { doc: old.doc })
    expect(back.rejections()).toEqual([])
    expect(owners(harness)[String(old.doc.clientID)]).toBe(owner)
    const attacker = await harness.connect(editor)
    attacker.sendUpdate(forge(attacker.doc, old.doc.clientID, (t) => t.insert(0, 'X')))
    await harness.settle()
    expect(detail(attacker)).toEqual(['room.client-taken'])
    expect(await harness.readText(viewer)).toBe('ab')
  })
})

describe('checkClientIds（決まりだけ）', () => {
  test('部屋が作る更新は断らず、番号の持ち主も書かない', () => {
    const doc = new Y.Doc()
    docs.push(doc)
    const scratch = new Y.Doc()
    docs.push(scratch)
    scratch.clientID = 77
    scratch.getText('body').insert(0, 'x')
    const update = Y.encodeStateAsUpdate(scratch)
    const v = checkClientIds(Y.decodeUpdate(update), doc, null, () => 'someone')
    expect(v).toEqual({ ok: true, claims: [], owner: ROOM_CLIENT_OWNER })
    // 部屋が作る更新の番号は1回きり。持ち主を書かない。
    const w = checkClientIds(Y.decodeUpdate(update), doc, null, () => null)
    expect(w).toEqual({ ok: true, claims: [], owner: ROOM_CLIENT_OWNER })
    // 部屋の番号を人が使う。
    expect(checkClientIds(Y.decodeUpdate(update), doc, 'u1', () => ROOM_CLIENT_OWNER)).toEqual({
      ok: false,
      rule: 'room.client-taken',
    })
  })

  test('部屋がもう持っている分だけの構造は、だれの番号でも通す（正しい送り直し）', () => {
    const doc = new Y.Doc()
    docs.push(doc)
    const scratch = new Y.Doc()
    docs.push(scratch)
    scratch.clientID = 42
    scratch.getText('body').insert(0, 'abc')
    const update = Y.encodeStateAsUpdate(scratch)
    Y.applyUpdate(doc, update)
    expect(checkClientIds(Y.decodeUpdate(update), doc, 'u2', () => 'u1')).toEqual({ ok: true, claims: [], owner: 'u2' })
  })
})
