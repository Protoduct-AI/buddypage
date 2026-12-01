// TC-9 の判定（SPEC v08 2e 章 E5）を、文書・ボード・スライド・シートの4つで見る。
//   - B が A の番号で先の通し番号の項目を送る → 断られ、A のその後の編集（切れていた間の分も）が全員に届く。
//   - B が、だれも使っていない番号で書く → 通る。
//   - A の2つのタブ、つなぎ直し、エージェントの書き込み（文書・ボード・スライド）、休眠・立て直し、版に戻す、複製の後も動く。
//   - 結び付けの表は、開き直しを 1,000 回しても、部屋の上限（保存の大きさ・構造の数）に効かない。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { boardKv, readElements } from '@app/board'
import { type DocNode, listTabs, tabBody } from '@app/editor'
import { addSheet, readA1Book, readBookView, setInput } from '@app/sheet'
import { DOC_RULES, type ArtifactKind } from '@app/shared'
import { addSlide, createDeck, readSlides, readSlotNodes } from '@app/slides'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { el } from '../test/board'
import { makeDb, makeR2 } from '../test/harness'
import {
  CURSOR_CLAIM_KEEP_MS,
  KV_CLIENT_OWNER,
  KV_CURSOR_CLAIMS,
  MAX_CURSOR_CLAIMS,
  MAX_CURSOR_CLAIMS_HARD,
  parseClaims,
} from './client-ids'
import type { RoomTuning } from './room'
import { type SnapshotBucket, snapshotIo } from './snapshot'
import { countStructs } from './structs'
import { type FakeClient, type RoomHarness, editorParagraphText, loadRoomClass, makeRoomHarness } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const walk = (n: DocNode): string => (typeof n.text === 'string' ? n.text : (n.content ?? []).map(walk).join(''))

/** 種類ごとの、最初の書き込み・n 番めの書き込み・見える中身（書いた印の並び）。 */
interface Kind {
  kind: ArtifactKind
  seed(doc: Y.Doc): void
  write(doc: Y.Doc, n: number): void
  marks(doc: Y.Doc): string[]
  /** エージェントの書き込み（無ければ null）。 */
  agent: ((rev: number, doc: Y.Doc) => Record<string, unknown>) | null
}

const KINDS: Kind[] = [
  {
    kind: 'doc',
    seed: () => {},
    write: (doc, n) => {
      const t = editorParagraphText(doc)
      t.insert(t.length, `<${n}>`)
    },
    marks: (doc) =>
      listTabs(doc).flatMap((t) =>
        [
          ...tabBody(doc, t.id)
            .toString()
            .matchAll(/&lt;(\d+)&gt;|<(\d+)>/g),
        ].map((m) => (m[1] ?? m[2])!),
      ),
    agent: (rev) => ({ base_version: rev, ops: [{ op: 'insert_after', after: null, markdown: 'agent' }] }),
  },
  {
    kind: 'board',
    seed: () => {},
    write: (doc, n) => boardKv(doc).set(`e${n}`, el(`e${n}`)),
    marks: (doc) =>
      readElements(doc)
        .map((e) => e.id)
        .filter((id) => /^e\d+$/.test(id))
        .map((id) => id.slice(1)),
    agent: (rev) => ({
      base_version: rev,
      ops: [{ op: 'add_unit', unit: { type: 'section', title: 'agent', notes: ['a'] } }],
    }),
  },
  {
    kind: 'slides',
    seed: (doc) => {
      createDeck(doc, [{ layout: 'title', slots: { title: [para('Deck')] } }])
    },
    write: (doc, n) => {
      addSlide(doc, { layout: 'section', slots: { title: [para(`<${n}>`)] } })
    },
    marks: (doc) =>
      readSlides(doc)
        .map((s) => readSlotNodes(doc, s.id, 'title').map(walk).join(''))
        .flatMap((t) => [...t.matchAll(/<(\d+)>/g)].map((m) => m[1]!)),
    agent: (rev, doc) => ({
      base_version: rev,
      ops: [{ op: 'set_slot', slide: readSlides(doc)[0]!.id, slot: 'title', markdown: 'agent' }],
    }),
  },
  {
    kind: 'sheet',
    seed: (doc) => {
      addSheet(doc, 'Sheet1', 200, 3)
    },
    write: (doc, n) => setInput(doc, readBookView(doc).sheets[0]!.id, n, 0, `<${n}>`),
    marks: (doc) =>
      readA1Book(doc)
        .sheets.flatMap((s) => s.cells.map((c) => c.input))
        .flatMap((t) => [...String(t).matchAll(/<(\d+)>/g)].map((m) => m[1]!)),
    agent: null, // シートのエージェントの書き込みは TS-3（まだ無い）
  },
]

const sorted = (xs: string[]) => [...xs].sort((a, b) => Number(a) - Number(b))
const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const agentOf = (userId: string) =>
  actorOf({ via: 'api_key', userId, credentialId: 'key-abc', scopes: ['artifacts:read', 'artifacts:write'] } as never)

async function setup(k: Kind, tuning: Partial<RoomTuning> = {}) {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  let id = cast.doc
  if (k.kind !== 'doc') {
    id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: k.kind })
    for (const [who, role] of [
      [cast.editor, 'editor'],
      [cast.viewer, 'viewer'],
    ] as const)
      await seedShare(db, { artifactId: id, userId: who, role, createdBy: cast.owner })
  }
  const r2 = makeR2()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => r2 as unknown as SnapshotBucket
  const open = (artifactId: string) => {
    const h = makeRoomHarness(Room, {
      artifactId,
      db,
      tuning: { ...(k.kind === 'doc' ? { docRulesTarget: DOC_RULES.editor } : {}), ...tuning },
    })
    h.control.now = NOW
    cleanups.push(() => {
      for (const c of h.clients) {
        c.awareness.destroy()
        c.doc.destroy()
      }
    })
    return h
  }
  const harness = open(id)
  const connect = (h: RoomHarness, user: string, doc?: Y.Doc) =>
    h.connect(user, { kind: k.kind, ...(doc ? { doc } : {}) })
  const look = async (h: RoomHarness, user = cast.viewer) => {
    const c = await connect(h, user)
    const out = sorted(k.marks(c.doc))
    await h.close(c)
    return out
  }
  const snapshot = async (h: RoomHarness, artifactId: string, body: unknown) => {
    const res = await h.room.fetch(
      new Request(`http://room${ROOM_PATH.snapshot}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: artifactId },
        body: JSON.stringify(body),
      }),
    )
    await h.settle()
    expect(res.status).toBe(200)
    return (await res.json()) as { ok: boolean }
  }
  const agentEdit = async (h: RoomHarness, artifactId: string, body: Record<string, unknown>) => {
    const res = await h.state.event(
      () =>
        h.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: artifactId,
              [ROOM_HEADER.user]: cast.editor,
              [ROOM_HEADER.kind]: k.kind,
            },
            body: JSON.stringify({ ...body, actor: agentOf(cast.editor) }),
          }),
        ),
      { reply: true },
    )
    await h.settle()
    return { status: res.status, body: (await res.json()) as unknown }
  }
  return { ...cast, db, id, harness, open, connect, look, snapshot, agentEdit }
}

/** `from` の今の中身から、番号 `clientID` で書いた更新を作る（行儀の悪い画面のまね）。 */
function forge(k: Kind, from: Y.Doc, clientID: number, n: number): Uint8Array {
  const scratch = new Y.Doc()
  cleanups.push(() => scratch.destroy())
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(from))
  scratch.clientID = clientID
  const sv = Y.encodeStateVector(scratch)
  k.write(scratch, n)
  return Y.encodeStateAsUpdate(scratch, sv)
}

const detail = (c: FakeClient) => c.rejections().map((r) => r.detail)
const refusedAll = (cs: FakeClient[]) => cs.flatMap((c) => c.rejections().map((r) => `${c.userId}:${r.detail}`))
const stored = async (h: RoomHarness) => {
  const st = (await h.room.look()).store as { snapshotBytes: number; updateBytes: number }
  return st.snapshotBytes + st.updateBytes
}
const ownerRows = (h: RoomHarness) =>
  (h.room as unknown as { store: { kvList(p: string): { key: string; value: string }[] } }).store.kvList(
    KV_CLIENT_OWNER,
  )

for (const k of KINDS) {
  describe(`TC-9 の判定: ${k.kind}`, () => {
    test('B が A の番号で先の通し番号を書くと断られ、A の切れていた間の編集とその後の編集が全員に届く。B の新しい番号は通る', async () => {
      const s = await setup(k)
      const a = await s.connect(s.harness, s.owner)
      k.seed(a.doc)
      k.write(a.doc, 1)
      await s.harness.settle()
      await s.harness.drop(a)
      k.write(a.doc, 2) // 切れている間

      const b = await s.connect(s.harness, s.editor)
      b.sendUpdate(forge(k, b.doc, a.doc.clientID, 99))
      await s.harness.settle()
      expect(detail(b)).toEqual(['room.client-taken'])
      // B が、だれも使っていない番号で書く → 通る（B の、つなぎ直した新しい画面）。
      const b2 = await s.connect(s.harness, s.editor)
      k.write(b2.doc, 50)
      await s.harness.settle()
      expect(b2.rejections()).toEqual([])

      const back = await s.connect(s.harness, s.owner, a.doc)
      k.write(back.doc, 3)
      await s.harness.settle()
      expect(back.rejections()).toEqual([])
      expect(await s.look(s.harness)).toEqual(['1', '2', '3', '50'])
    })

    test('A の2つのタブ・つなぎ直し・休眠の後・版に戻した後・エージェントの書き込みの後も、書ける', async () => {
      const s = await setup(k)
      const a1 = await s.connect(s.harness, s.owner)
      k.seed(a1.doc)
      k.write(a1.doc, 1)
      await s.harness.settle()
      expect((await s.snapshot(s.harness, s.id, { trigger: 'manual', actor: actorOf(session(s.owner)) })).ok).toBe(true)
      const a2 = await s.connect(s.harness, s.owner) // 2つめのタブ（別の番号）
      k.write(a2.doc, 2)
      k.write(a1.doc, 3)
      await s.harness.settle()
      // つなぎ直し（同じ文書・同じ番号）。
      await s.harness.drop(a1)
      k.write(a1.doc, 4)
      const a1b = await s.connect(s.harness, s.owner, a1.doc)
      await s.harness.settle()
      // 休眠から起きる（部屋の実体が替わる）。
      s.harness.wake()
      k.write(a1b.doc, 5)
      k.write(a2.doc, 6)
      await s.harness.settle()
      expect(await s.look(s.harness)).toEqual(['1', '2', '3', '4', '5', '6'])
      // 版に戻す（部屋が値を書く）。その後も、同じ画面で書ける。
      const restored = await s.snapshot(s.harness, s.id, {
        trigger: 'restore',
        actor: actorOf(session(s.owner)),
        restoredFrom: 1,
      })
      expect(restored.ok).toBe(true)
      expect(await s.look(s.harness)).toEqual(['1'])
      k.write(a1b.doc, 7)
      k.write(a2.doc, 8)
      await s.harness.settle()
      // エージェントの書き込み（部屋が新しい番号で書く）。その後も書ける。
      if (k.agent) {
        const rev = (await s.harness.room.look()).store.rev as number
        const res = await s.agentEdit(s.harness, s.id, k.agent(rev, s.harness.room.document))
        expect(res.status).toBe(200)
        k.write(a1b.doc, 9)
        await s.harness.settle()
      }
      expect(refusedAll([a1, a2, a1b])).toEqual([])
      expect(await s.look(s.harness)).toEqual(k.agent ? ['1', '7', '8', '9'] : ['1', '7', '8'])
    })

    test('複製の後: 写しの部屋でも書け、写しでも A の番号は B に使わせない', async () => {
      const s = await setup(k)
      const a = await s.connect(s.harness, s.owner)
      k.seed(a.doc)
      k.write(a.doc, 1)
      await s.harness.settle()
      expect((await s.snapshot(s.harness, s.id, { trigger: 'manual', actor: actorOf(session(s.owner)) })).ok).toBe(true)
      const [source] = await s.db.select().from(versions).where(eq(versions.artifactId, s.id))
      const target = await seedArtifact(s.db, { orgId: s.orgId, ownerId: s.owner, kind: k.kind })
      await seedShare(s.db, { artifactId: target, userId: s.editor, role: 'editor', createdBy: s.owner })
      await seedShare(s.db, { artifactId: target, userId: s.viewer, role: 'viewer', createdBy: s.owner })
      await s.db.insert(versions).values({ ...source!, artifactId: target, versionNo: 1, rev: 0 })
      await s.db
        .update(artifacts)
        .set({ currentVersion: 1, copiedFromArtifactId: s.id, copiedFromVersion: 1 })
        .where(eq(artifacts.id, target))
      const copy = s.open(target)
      const c = await s.connect(copy, s.owner)
      k.write(c.doc, 2)
      await copy.settle()
      expect(c.rejections()).toEqual([])
      await copy.drop(c)
      k.write(c.doc, 3)
      const b = await s.connect(copy, s.editor)
      b.sendUpdate(forge(k, b.doc, c.doc.clientID, 99))
      await copy.settle()
      expect(detail(b)).toEqual(['room.client-taken'])
      await s.connect(copy, s.owner, c.doc)
      expect(sorted(await s.look(copy))).toEqual(['1', '2', '3'])
    })
  })
}

describe('結び付けの表の大きさ（開き直し 1,000 回）', () => {
  test('書かずに開き直す: 表は利用者ごとに歯止めの数で止まり、30 日で戻る。保存の大きさも構造の数も変わらない', async () => {
    const k = KINDS[0]!
    const s = await setup(k)
    const first = await s.connect(s.harness, s.owner)
    k.write(first.doc, 1)
    await s.harness.settle()
    await s.harness.close(first)
    const before = await stored(s.harness)
    const structs = countStructs(s.harness.room.document)
    for (let i = 0; i < 1000; i++) {
      const c = await s.connect(s.harness, s.editor)
      c.awareness.setLocalStateField('cursor', { i })
      await s.harness.settle()
      await s.harness.drop(c)
      c.awareness.destroy()
      c.doc.destroy()
    }
    const rows = ownerRows(s.harness)
    const after = await stored(s.harness)
    const store = (s.harness.room as unknown as { store: { kvGet(k: string): string | null } }).store
    const list = store.kvGet(`${KV_CURSOR_CLAIMS}${s.editor}`)!
    const bytes = rows.reduce((n, r) => n + r.key.length + r.value.length, 0) + list.length
    console.log(`TC-9 1,000 reopens without a write (same day): ${rows.length} rows, ${bytes} bytes`)
    // 30 日の間は外さない（切れて未送信の編集を持つ画面のため）。上限 MAX_CURSOR_CLAIMS_HARD で止まる。
    expect(rows.filter((r) => r.value === s.editor).length).toBeLessThanOrEqual(MAX_CURSOR_CLAIMS_HARD)
    expect(bytes).toBeLessThan(128 * 1024)
    // 保存の大きさも構造の数も変わらない（表は部屋の上限に入らない）。
    expect(before).toBeGreaterThan(0)
    expect(after).toBe(before)
    expect(countStructs(s.harness.room.document)).toBe(structs)
    // 30 日を過ぎて1度開くと、使っていない古い番号は外れ、上限の数に戻る。
    s.harness.control.now = NOW + CURSOR_CLAIM_KEEP_MS + 60_000
    const late = await s.connect(s.harness, s.editor)
    late.awareness.setLocalStateField('cursor', null)
    await s.harness.settle()
    expect(ownerRows(s.harness).filter((r) => r.value === s.editor)).toHaveLength(MAX_CURSOR_CLAIMS)
    expect(parseClaims(store.kvGet(`${KV_CURSOR_CLAIMS}${s.editor}`))).toHaveLength(MAX_CURSOR_CLAIMS)
  }, 120_000)

  test('開き直すたびに1字書く: 表は書いた番号の数（文書に残る番号の数と同じ）で、部屋の上限に入らない', async () => {
    const k = KINDS[0]!
    const s = await setup(k)
    for (let i = 0; i < 1000; i++) {
      const c = await s.connect(s.harness, s.editor)
      c.awareness.setLocalStateField('cursor', { i })
      const t = editorParagraphText(c.doc)
      t.insert(t.length, 'x')
      await s.harness.settle()
      await s.harness.drop(c)
      c.awareness.destroy()
      c.doc.destroy()
    }
    const rows = ownerRows(s.harness)
    const clients = s.harness.room.document.store.clients.size
    const bytes = rows.reduce((n, r) => n + r.key.length + r.value.length, 0)
    // 1行は、文書に残る番号1つに当たる（書かなかった番号は、カーソルの上限の分だけ）。
    expect(rows.length).toBeLessThanOrEqual(clients + MAX_CURSOR_CLAIMS)
    // 表は部屋の上限の数に入らない（保存の大きさは y_log だけ。構造の数は文書だけ）。表の大きさを記録に残す。
    console.log(
      `TC-9 1,000 reopens with a write: ${rows.length} rows, ${bytes} bytes; doc clients ${clients}; structs ${countStructs(s.harness.room.document)}; stored ${await stored(s.harness)} bytes`,
    )
    expect(bytes).toBeLessThan(64 * 1024)
    expect(await s.look(s.harness)).toEqual([])
  }, 120_000)
})
