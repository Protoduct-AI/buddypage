// TV-1: エージェントが書いた後の版に、エージェントの札を付ける（SPEC_agent_versions_v01 5章・10章のテスト 1〜15）。
// 部屋は偽の実行環境（testing.ts）、D1 は bun:sqlite、R2 は偽物。時刻は部屋の時計を止めて動かす。
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { boardKv } from '@app/board'
import { addSheet } from '@app/sheet'
import { type ArtifactKind, DOC_RULES } from '@app/shared'
import { createDeck, readSlides } from '@app/slides'
import { asc, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { actorOf } from '../db/actor'
import { artifacts, versions } from '../db/schema'
import { seedArtifact, seedCast, seedShare } from '../db/seed'
import { PURGE_CLAIMED } from '../lib/storage'
import { el } from '../test/board'
import { makeDb, makeR2 } from '../test/harness'
import {
  AGENT_DONE_QUIET_MS,
  SNAPSHOT_IDLE_MS,
  SNAPSHOT_MAX_DIRTY_MS,
  type SnapshotBucket,
  snapshotIo,
} from './snapshot'
import { type RoomHarness, editorParagraphText, loadRoomClass, makeRoomHarness, visibleText } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const NOW = 1_800_000_000_000
const SEC = 1000
const realIo = { ...snapshotIo }
const cleanups: (() => void)[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const done of cleanups.splice(0)) done()
})

const session = (userId: string) => ({ userId, via: 'session' as const, loginProvider: 'access' as const })
const agentOf = (userId: string, credentialId = 'key-a') =>
  actorOf({ via: 'api_key', userId, credentialId, scopes: ['artifacts:read', 'artifacts:write'] } as never)

/** R2 の偽物に、置くのを失敗させるつまみを付ける。 */
function faultyBucket() {
  const r2 = makeR2()
  const fail = { put: 0 }
  const bucket = {
    put: async (...args: Parameters<typeof r2.put>) => {
      if (fail.put > 0) {
        fail.put--
        throw new Error('injected R2 put failure')
      }
      return r2.put(...args)
    },
    head: (key: string) => r2.head(key),
    get: (key: string) => r2.get(key),
  }
  return { r2, bucket, fail }
}

async function setup(kind: ArtifactKind = 'doc') {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  let id = cast.doc
  if (kind !== 'doc') {
    id = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind })
    await seedShare(db, { artifactId: id, userId: cast.editor, role: 'editor', createdBy: cast.owner })
  }
  const storage = faultyBucket()
  snapshotIo.db = () => db
  snapshotIo.bucket = () => storage.bucket as unknown as SnapshotBucket
  const harness = makeRoomHarness(Room, {
    artifactId: id,
    db,
    tuning: kind === 'doc' ? { docRulesTarget: DOC_RULES.editor } : {},
  })
  harness.control.now = NOW
  cleanups.push(() => {
    for (const c of harness.clients) {
      c.awareness.destroy()
      c.doc.destroy()
    }
  })
  const h = harness
  const room = () => h.room as unknown as { store: { rev: number; kvGet(key: string): string | null } }
  /** エージェントの書き込み（本体の `editRoom` などが送るのと同じ形）。 */
  const agentEdit = async (body: Record<string, unknown>, credentialId = 'key-a', user = cast.editor) => {
    const res = await h.state.event(
      () =>
        h.room.fetch(
          new Request(`http://room${ROOM_PATH.edit}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [ROOM_HEADER.name]: id,
              [ROOM_HEADER.user]: user,
              [ROOM_HEADER.kind]: kind,
            },
            body: JSON.stringify({
              ...body,
              actor: credentialId === 'session' ? actorOf(session(user)) : agentOf(user, credentialId),
            }),
          }),
        ),
      { reply: true },
    )
    await h.settle()
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  /** 文書の末尾に段落を足す（エージェント）。 */
  const agentWrite = (text: string, credentialId = 'key-a') =>
    agentEdit(
      { base_version: room().store.rev, ops: [{ op: 'insert_after', after: null, markdown: text }] },
      credentialId,
    )
  const snapshot = async (body: unknown) => {
    const res = await h.room.fetch(
      new Request(`http://room${ROOM_PATH.snapshot}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: id },
        body: JSON.stringify(body),
      }),
    )
    await h.settle()
    return (await res.json()) as { ok: boolean }
  }
  /** 時計を `t` にして、部屋のアラームを鳴らす（ほかの用事で鳴ったまねも兼ねる）。 */
  const at = async (t: number) => {
    h.control.now = t
    await h.alarm({ early: true })
  }
  const rows = () => db.select().from(versions).where(eq(versions.artifactId, id)).orderBy(asc(versions.versionNo))
  const textOf = async (key: string) => {
    const object = await storage.r2.get(key)
    if (!object || !('arrayBuffer' in object)) throw new Error(`missing ${key}`)
    const doc = new Y.Doc()
    Y.applyUpdate(doc, new Uint8Array(await object.arrayBuffer()))
    const text = visibleText(doc)
    doc.destroy()
    return text
  }
  const work = () => room().store.kvGet('snapshot:agent-work')
  const agentWake = () => room().store.kvGet('alarm:agent-done')
  return {
    ...cast,
    db,
    id,
    harness: h,
    storage,
    agentEdit,
    agentWrite,
    snapshot,
    at,
    rows,
    textOf,
    work,
    agentWake,
    room,
  }
}

/** 人が文書に打つ。 */
async function personTypes(h: RoomHarness, userId: string, text: string) {
  const c = h.clients.find((x) => x.userId === userId) ?? (await h.connect(userId))
  const t = editorParagraphText(c.doc)
  t.insert(t.length, text)
  await h.settle()
  return c
}

const agentColumns = (userId: string, credentialId = 'key-a') => ({
  actorVia: 'api_key',
  actorUserId: userId,
  actorCredentialId: credentialId,
  requestedBy: userId,
})

describe('TV-1: agent versions', () => {
  test('1. one agent write: nothing at 59 s, one agent_done version by that agent at 60 s', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    await s.at(NOW + AGENT_DONE_QUIET_MS - SEC)
    expect(await s.rows()).toHaveLength(0)
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    // 新しい文書: 部屋が入れた空の中身は版にしない。版 1 が、エージェントの版。
    expect(rows[0]).toMatchObject({ versionNo: 1, trigger: 'agent_done', ...agentColumns(s.editor) })
    expect(await s.textOf(rows[0]!.storageKey)).toContain('agent text')
    expect(s.work()).toBeNull()
    expect(s.agentWake()).toBeNull()
  })

  test('2. unsaved person changes are saved first as an automatic version without the agent change', async () => {
    const s = await setup()
    await personTypes(s.harness, s.owner, 'person text')
    s.harness.control.now = NOW + 10 * SEC
    expect((await s.agentWrite('agent text')).status).toBe(200)
    let rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', actorVia: 'system', actorUserId: null })
    const before = await s.textOf(rows[0]!.storageKey)
    expect(before).toContain('person text')
    expect(before).not.toContain('agent text')
    await s.at(NOW + 10 * SEC + AGENT_DONE_QUIET_MS)
    rows = await s.rows()
    expect(rows.map((r) => r.trigger)).toEqual(['auto', 'agent_done'])
    expect(rows[1]).toMatchObject(agentColumns(s.editor))
    expect(await s.textOf(rows[1]!.storageKey)).toContain('agent text')
  })

  test('3. four writes 30 s apart make one version, 60 s after the last write', async () => {
    const s = await setup()
    for (let i = 0; i < 4; i++) {
      await s.at(NOW + i * 30 * SEC)
      expect((await s.agentWrite(`agent ${i}`)).status).toBe(200)
    }
    const last = NOW + 90 * SEC
    await s.at(last + AGENT_DONE_QUIET_MS - SEC)
    expect(await s.rows()).toHaveLength(0)
    await s.at(last + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', createdAt: last + AGENT_DONE_QUIET_MS })
    expect(await s.textOf(rows[0]!.storageKey)).toContain('agent 3')
  })

  test('4. a person typing during the work does not move the time; the version is agent_done and has both changes', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    const wake = s.agentWake()
    expect(wake).toBe(String(NOW + AGENT_DONE_QUIET_MS))
    s.harness.control.now = NOW + 30 * SEC
    await personTypes(s.harness, s.owner, 'person text')
    s.harness.control.now = NOW + 40 * SEC
    await personTypes(s.harness, s.owner, ' more')
    expect(s.agentWake()).toBe(wake)
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      trigger: 'agent_done',
      createdAt: NOW + AGENT_DONE_QUIET_MS,
      ...agentColumns(s.editor),
    })
    const text = await s.textOf(rows[0]!.storageKey)
    expect(text).toContain('agent text')
    expect(text).toContain('person text more')
  })

  test("5. agent B writing during agent A's work closes A with the content before B, then B gets its own version", async () => {
    const s = await setup()
    expect((await s.agentWrite('from A', 'key-a')).status).toBe(200)
    s.harness.control.now = NOW + 10 * SEC
    expect((await s.agentWrite('from B', 'key-b')).status).toBe(200)
    let rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor, 'key-a') })
    const a = await s.textOf(rows[0]!.storageKey)
    expect(a).toContain('from A')
    expect(a).not.toContain('from B')
    await s.at(NOW + 10 * SEC + AGENT_DONE_QUIET_MS)
    rows = await s.rows()
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor, 'key-b') })
    expect(await s.textOf(rows[1]!.storageKey)).toContain('from B')
  })

  test('6. writing for 30 minutes takes one version at 30 minutes and closes the work', async () => {
    const s = await setup()
    const step = 50 * SEC
    let t = NOW
    for (; t <= NOW + SNAPSHOT_MAX_DIRTY_MS + 2 * step; t += step) {
      s.harness.control.now = t
      expect((await s.agentWrite(`w${(t - NOW) / step}`)).status).toBe(200)
      await s.at(t)
      if (t < NOW + SNAPSHOT_MAX_DIRTY_MS) expect(await s.rows()).toHaveLength(0)
    }
    let rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', createdAt: NOW + SNAPSHOT_MAX_DIRTY_MS })
    const lastWrite = t - step
    await s.at(lastWrite + AGENT_DONE_QUIET_MS)
    rows = await s.rows()
    expect(rows.map((r) => r.trigger)).toEqual(['agent_done', 'agent_done'])
    expect(rows[1]!.createdAt).toBe(lastWrite + AGENT_DONE_QUIET_MS)
  })

  test('7. with storage down the agent write still succeeds; the retry makes the agent_done version by the same agent', async () => {
    const s = await setup()
    s.storage.fail.put = 1
    expect((await s.agentWrite('agent text')).status).toBe(200)
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    expect(await s.rows()).toHaveLength(0)
    expect(s.work()).not.toBeNull()
    // やり直しは 1 分後（自動の写しと同じ間）。
    expect(s.agentWake()).toBe(String(NOW + 2 * AGENT_DONE_QUIET_MS))
    await s.at(NOW + 2 * AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor) })
    expect(s.work()).toBeNull()
  })

  test('8. the work survives hibernation: the version is made at the same time after waking', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    s.harness.wake()
    await s.at(NOW + AGENT_DONE_QUIET_MS - SEC)
    expect(await s.rows()).toHaveLength(0)
    s.harness.wake()
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', createdAt: NOW + AGENT_DONE_QUIET_MS })
    expect(await s.textOf(rows[0]!.storageKey)).toContain('agent text')
  })

  test('9. refused, unchanged, preview and replayed requests open no work and make no version', async () => {
    const s = await setup('board')
    const c = await s.harness.connect(s.owner, { kind: 'board' })
    const e = el('e1')
    boardKv(c.doc).set('e1', e)
    await s.harness.settle()
    const rev = () => s.room().store.rev
    // 断られた（知らない要素）。
    const refused = await s.agentEdit({ base_version: rev(), ops: [{ op: 'move', id: 'nope', x: 0, y: 0 }] })
    expect(refused.status).toBeGreaterThanOrEqual(400)
    // 変わらなかった（同じ位置への move）。
    const same = await s.agentEdit({ base_version: rev(), ops: [{ op: 'move', id: 'e1', x: e.x, y: e.y }] })
    expect(same.status).toBe(200)
    // 下見（承認待ち）。
    const preview = await s.agentEdit({
      base_version: rev(),
      ops: [{ op: 'move', id: 'e1', x: 0, y: 0 }],
      preview: true,
    })
    expect(preview.status).toBe(200)
    expect(s.work()).toBeNull()
    expect(s.agentWake()).toBeNull()
    expect(await s.rows()).toHaveLength(0)
    // 同じ印の送り直し: 1回目は書く（作業が開いて、版ができる）。2回目は作業を開かない。
    const idem = { mark: '1'.padStart(64, '0'), hash: 'a'.repeat(64) }
    const body = { base_version: rev(), ops: [{ op: 'move', id: 'e1', x: 5, y: 5 }], idem }
    expect((await s.agentEdit(body)).status).toBe(200)
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    const done = (await s.rows()).filter((r) => r.trigger === 'agent_done')
    expect(done).toHaveLength(1)
    s.harness.control.now = NOW + 2 * AGENT_DONE_QUIET_MS
    const again = await s.agentEdit(body)
    expect(again.body).toMatchObject({ replayed: true })
    expect(s.work()).toBeNull()
    await s.at(NOW + 4 * AGENT_DONE_QUIET_MS)
    expect((await s.rows()).filter((r) => r.trigger === 'agent_done')).toHaveLength(1)
  })

  test('10. an agent restore_version makes only the restored version, no agent_done', async () => {
    const s = await setup()
    await personTypes(s.harness, s.owner, 'first')
    expect(await s.snapshot({ trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({ ok: true })
    await personTypes(s.harness, s.owner, ' second')
    const restored = await s.snapshot({ trigger: 'restore', actor: agentOf(s.editor), restoredFrom: 1 })
    expect(restored).toMatchObject({ ok: true })
    expect(s.work()).toBeNull()
    await s.at(NOW + 10 * AGENT_DONE_QUIET_MS)
    const triggers = (await s.rows()).map((r) => r.trigger)
    expect(triggers).toContain('restore')
    expect(triggers).not.toContain('agent_done')
  })

  test('11. a person alone: no agent work, the automatic version comes after 5 quiet minutes as before', async () => {
    const s = await setup()
    await personTypes(s.harness, s.owner, 'person only')
    expect(s.agentWake()).toBeNull()
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    expect(await s.rows()).toHaveLength(0)
    await s.at(NOW + SNAPSHOT_IDLE_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', actorVia: 'system', createdAt: NOW + SNAPSHOT_IDLE_MS })
  })

  describe('12. every kind opens the work', () => {
    const cases: {
      kind: ArtifactKind
      seed?: (doc: Y.Doc) => void
      body: (rev: number, doc: Y.Doc) => Record<string, unknown>
    }[] = [
      {
        kind: 'doc',
        body: (rev) => ({ base_version: rev, ops: [{ op: 'insert_after', after: null, markdown: 'a' }] }),
      },
      {
        kind: 'board',
        body: (rev) => ({
          base_version: rev,
          ops: [{ op: 'add_unit', unit: { type: 'section', title: 'a', notes: ['n'] } }],
        }),
      },
      {
        kind: 'slides',
        seed: (doc) => {
          createDeck(doc, [
            { layout: 'title', slots: { title: [{ type: 'paragraph', content: [{ type: 'text', text: 'Deck' }] }] } },
          ])
        },
        body: (rev, doc) => ({
          base_version: rev,
          ops: [{ op: 'set_slot', slide: readSlides(doc)[0]!.id, slot: 'title', markdown: 'agent' }],
        }),
      },
      {
        kind: 'sheet',
        seed: (doc) => {
          addSheet(doc, 'S', 5, 3)
        },
        body: (rev) => ({ base_version: rev, ops: [{ op: 'set_cells', range: 'A1', values: [['agent']] }] }),
      },
      { kind: 'page', body: (rev) => ({ base_version: rev, ops: [{ op: 'rewrite', source: '<p>agent</p>' }] }) },
    ]
    for (const k of cases) {
      test(k.kind, async () => {
        const s = await setup(k.kind)
        const c = await s.harness.connect(s.owner, { kind: k.kind })
        if (k.seed) {
          k.seed(c.doc)
          await s.harness.settle()
        }
        const res = await s.agentEdit(k.body(s.room().store.rev, s.harness.room.document))
        expect([res.status, res.body.ok]).toEqual([200, true])
        expect(s.work()).not.toBeNull()
        await s.at(NOW + AGENT_DONE_QUIET_MS)
        const rows = await s.rows()
        expect(rows.at(-1)).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor) })
        // 人が先に書いていたら（シードした種類）、その中身は「自動」の版として先に残る。
        expect(rows.map((r) => r.trigger)).toEqual(k.seed ? ['auto', 'agent_done'] : ['agent_done'])
      })
    }
  })

  test('13. a manual version during the work, then nobody writes: no agent_done, the work closes', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    s.harness.control.now = NOW + 10 * SEC
    expect(await s.snapshot({ trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({ ok: true })
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    expect((await s.rows()).map((r) => r.trigger)).toEqual(['manual'])
    expect(s.work()).toBeNull()
    expect(s.agentWake()).toBeNull()
  })

  test('14a. in the trash: no version, and the work is forgotten', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    await s.db
      .update(artifacts)
      .set({ deletedAt: NOW + SEC })
      .where(eq(artifacts.id, s.id))
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    expect(await s.rows()).toHaveLength(0)
    expect(s.work()).toBeNull()
    expect(s.agentWake()).toBeNull()
  })

  test('14b. purged: no version, and the room keeps nothing of the work', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    await s.db.update(artifacts).set({ deletedAt: PURGE_CLAIMED }).where(eq(artifacts.id, s.id))
    expect((await s.harness.notify({ kind: 'purged' })).status).toBe(200)
    const kv = s.harness.state.storage.sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'room_kv'")
      .toArray()
    expect(kv).toHaveLength(0)
    expect(await s.rows()).toHaveLength(0)
  })

  test('13b. after a manual version, a person alone typing does not get the Agent label (review 1, must 1)', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    s.harness.control.now = NOW + 10 * SEC
    expect(await s.snapshot({ trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({ ok: true })
    s.harness.control.now = NOW + 20 * SEC
    await personTypes(s.harness, s.owner, 'person only')
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    expect((await s.rows()).map((r) => r.trigger)).toEqual(['manual'])
    expect(s.work()).toBeNull()
    // 人の分は、自動の版になる（札なし）。
    await s.at(NOW + 20 * SEC + SNAPSHOT_IDLE_MS)
    const rows = await s.rows()
    expect(rows.map((r) => r.trigger)).toEqual(['manual', 'auto'])
    expect(rows[1]).toMatchObject({ actorVia: 'system' })
  })

  test('13c. agent B after a manual version and person typing: A gets no version for the person-only change', async () => {
    const s = await setup()
    expect((await s.agentWrite('from A', 'key-a')).status).toBe(200)
    s.harness.control.now = NOW + 5 * SEC
    expect(await s.snapshot({ trigger: 'manual', actor: actorOf(session(s.owner)) })).toMatchObject({ ok: true })
    s.harness.control.now = NOW + 8 * SEC
    await personTypes(s.harness, s.owner, 'person only')
    s.harness.control.now = NOW + 10 * SEC
    expect((await s.agentWrite('from B', 'key-b')).status).toBe(200)
    expect((await s.rows()).filter((r) => r.actorCredentialId === 'key-a')).toHaveLength(0)
  })

  test('2b. content a person put in through the edit path (import, HTTP create) is saved before the agent writes (review 1, must 2)', async () => {
    const s = await setup()
    const imported = await s.agentEdit(
      { base_version: s.room().store.rev, ops: [{ op: 'insert_after', after: null, markdown: 'IMPORTED' }] },
      'session',
      s.owner,
    )
    expect(imported.status).toBe(200)
    // 人の書き込みでは、作業を開かない。
    expect(s.work()).toBeNull()
    expect(s.agentWake()).toBeNull()
    s.harness.control.now = NOW + AGENT_DONE_QUIET_MS
    expect((await s.agentWrite('AGENT')).status).toBe(200)
    let rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'auto', actorVia: 'system' })
    const before = await s.textOf(rows[0]!.storageKey)
    expect(before).toContain('IMPORTED')
    expect(before).not.toContain('AGENT')
    await s.at(NOW + 2 * AGENT_DONE_QUIET_MS)
    rows = await s.rows()
    expect(rows.map((r) => r.trigger)).toEqual(['auto', 'agent_done'])
  })

  test('2c. after a long unsaved person edit, the automatic version is re-planned from the agent write and waits for the agent version', async () => {
    const s = await setup()
    await personTypes(s.harness, s.owner, 'start')
    // 人が29分、打ち続ける（自動の写しは、最初の変更から30分で来る予定）。
    for (let m = 1; m <= 29; m++) {
      s.harness.control.now = NOW + m * 60 * SEC
      await personTypes(s.harness, s.owner, '.')
    }
    const t = NOW + 29 * 60 * SEC + 30 * SEC
    s.harness.control.now = t
    expect((await s.agentWrite('agent text')).status).toBe(200)
    const room = s.room().store
    // 書く前の中身の版ができ、自動の写しの予定は、この書き込みから数え直す。
    expect((await s.rows()).map((r) => r.trigger)).toEqual(['auto'])
    expect(room.kvGet('alarm:snapshot')).toBe(String(t + SNAPSHOT_IDLE_MS))
    await s.at(t + AGENT_DONE_QUIET_MS)
    expect((await s.rows()).map((r) => r.trigger)).toEqual(['auto', 'agent_done'])
  })

  test('6b. the automatic version waits while the agent work is open (review 1, optional 2)', async () => {
    const s = await setup()
    s.storage.fail.put = 3
    expect((await s.agentWrite('agent text')).status).toBe(200)
    // 写しの失敗が続く（1分、2分、4分）。自動の写し（5分）が鳴っても、先に札の無い版を作らない。
    for (const t of [1, 2, 4, 5, 6]) await s.at(NOW + t * 60 * SEC)
    let rows = await s.rows()
    expect(rows.filter((r) => r.trigger === 'auto')).toHaveLength(0)
    await s.at(NOW + 8 * 60 * SEC)
    rows = await s.rows()
    expect(rows.map((r) => r.trigger)).toEqual(['agent_done'])
    expect(rows[0]).toMatchObject(agentColumns(s.editor))
  })

  test("16. storage down while agent B writes during agent A's work: B succeeds, no A version, B's version has A's change later, A is forgotten", async () => {
    const s = await setup()
    expect((await s.agentWrite('from A', 'key-a')).status).toBe(200)
    s.harness.control.now = NOW + 10 * SEC
    s.storage.fail.put = 1
    expect((await s.agentWrite('from B', 'key-b')).status).toBe(200)
    expect(await s.rows()).toHaveLength(0)
    const work = JSON.parse(s.work() ?? 'null') as { actor: { actorCredentialId: string } } | null
    expect(work?.actor.actorCredentialId).toBe('key-b')
    await s.at(NOW + 10 * SEC + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor, 'key-b') })
    const text = await s.textOf(rows[0]!.storageKey)
    expect(text).toContain('from A')
    expect(text).toContain('from B')
    expect(rows.filter((r) => r.actorCredentialId === 'key-a')).toHaveLength(0)
    expect(s.work()).toBeNull()
  })

  test('6c. during a write freeze the automatic version alarm does not spin (review 2, must 1)', async () => {
    const s = await setup()
    expect((await s.agentWrite('agent text')).status).toBe(200)
    s.harness.env.WRITE_FREEZE = '1'
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    await s.at(NOW + SNAPSHOT_IDLE_MS)
    const room = s.room().store
    const autoWake = Number(room.kvGet('alarm:snapshot'))
    // 止めの間は、5分後にまた見る（1ms ごとに鳴らさない）。
    expect(autoWake).toBeGreaterThanOrEqual(NOW + SNAPSHOT_IDLE_MS + 60 * SEC)
    expect(await s.rows()).toHaveLength(0)
    s.harness.env.WRITE_FREEZE = undefined as never
    await s.at(NOW + 2 * SNAPSHOT_IDLE_MS)
    expect((await s.rows()).map((r) => r.trigger)).toEqual(['agent_done'])
  })

  test('15. a write applied after a human approval opens the work; the version belongs to the requesting agent', async () => {
    const s = await setup()
    const [{ metaRev }] = await s.db
      .select({ metaRev: artifacts.metaRev })
      .from(artifacts)
      .where(eq(artifacts.id, s.id))
    // 承認の実行（routes/approvals.ts）と同じ形: 頼んだエージェントの主体、承認に結びつけた meta_rev とブロックの番号。
    const res = await s.agentEdit({
      base_version: s.room().store.rev,
      ops: [{ op: 'insert_after', after: null, markdown: 'approved text' }],
      idem: { mark: '2'.padStart(64, '0'), hash: 'b'.repeat(64) },
      expect_meta_rev: metaRev,
      expect_blocks: {},
    })
    expect([res.status, res.body.ok]).toEqual([200, true])
    await s.at(NOW + AGENT_DONE_QUIET_MS)
    const rows = await s.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ trigger: 'agent_done', ...agentColumns(s.editor) })
    expect(rows[0]!.actorUserId).not.toBe(s.owner)
  })
})
