// T2a-11: 本物の部屋（偽の実行環境の上）が、「最後に直した人」を D1 の文書の行に記録する。
// エージェントの書き込み・人の打鍵・版の復元は記録し、サーバーの手当てと、主体の無い依頼は記録しない。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { actorOf } from '../db/actor'
import { artifacts } from '../db/schema'
import { type DocScene, openDocScene } from '../test/doc-ops'
import { makeR2 } from '../test/harness'
import { type SnapshotBucket, type SnapshotResult, snapshotIo } from './snapshot'
import { loadRoomClass } from './testing'
import { ROOM_HEADER, ROOM_PATH } from './wire'

const Room = await loadRoomClass(mock.module)
const realIo = { ...snapshotIo }
const scenes: DocScene[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const s of scenes.splice(0)) s.destroy()
})

async function open(tuning: Parameters<typeof openDocScene>[1]['tuning'] = {}): Promise<DocScene> {
  // 既定は間引きを切る（打鍵ごとに送る）。間引きそのものは last-edit.test.ts で確かめる。
  const s = await openDocScene(Room, { tuning: { lastEditSameMs: 0, lastEditSwitchMs: 0, ...tuning } })
  scenes.push(s)
  snapshotIo.db = () => s.db
  const bucket = makeR2() as unknown as SnapshotBucket
  snapshotIo.bucket = () => bucket
  return s
}

async function row(s: DocScene) {
  const [r] = await s.db
    .select({
      updatedAt: artifacts.updatedAt,
      at: artifacts.lastEditedAt,
      via: artifacts.lastEditorVia,
      userId: artifacts.lastEditorUserId,
      credentialId: artifacts.lastEditorCredentialId,
      requestedBy: artifacts.lastEditorRequestedBy,
    })
    .from(artifacts)
    .where(eq(artifacts.id, s.ids.doc))
  if (!r) throw new Error('no row')
  return r
}

const agentOf = (userId: string) =>
  actorOf({ via: 'api_key', userId, credentialId: 'key-abc', scopes: ['artifacts:read', 'artifacts:write'] } as never)

async function snapshot(s: DocScene, body: unknown): Promise<SnapshotResult> {
  const res = await s.harness.state.event(
    () =>
      s.harness.room.fetch(
        new Request(`http://room${ROOM_PATH.snapshot}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [ROOM_HEADER.name]: s.ids.doc },
          body: JSON.stringify(body),
        }),
      ),
    { reply: true },
  )
  await s.settle()
  return (await res.json()) as SnapshotResult
}

describe('最後に直した人（T2a-11）', () => {
  test('部屋が開いて新しい形で始めただけ（サーバーの手当て）では、記録しない', async () => {
    const s = await open()
    const r = await row(s)
    expect(r.via === null).toBe(true)
    expect(r.at === null).toBe(true)
  })

  test('エージェントの書き込みは、エージェント（鍵の ID と頼んだ人）として記録し、更新の時刻も進める', async () => {
    const s = await open()
    const before = await row(s)
    s.harness.control.now = before.updatedAt + 10_000
    const first = s.blocks()[0]?.id as string
    const res = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: first, markdown: 'エージェントが書いた' }],
      actor: agentOf(s.ids.editor),
    })
    expect(res.status).toBe(200)
    const r = await row(s)
    expect(r.via).toBe('api_key')
    expect(r.userId).toBe(s.ids.editor)
    expect(r.credentialId).toBe('key-abc')
    expect(r.requestedBy).toBe(s.ids.editor)
    expect(r.at).toBe(before.updatedAt + 10_000)
    expect(r.updatedAt).toBe(before.updatedAt + 10_000)
  })

  test('その後に人が打てば、人に替わる（エージェントの印が残り続けない）', async () => {
    const s = await open()
    await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: '一つめ' }],
      actor: agentOf(s.ids.editor),
    })
    expect((await row(s)).via).toBe('api_key')
    const p = await s.join(s.ids.owner, '持ち主')
    p.human.typeAfter('一つめ', '人')
    await s.settle()
    const r = await row(s)
    expect(r.via).toBe('session')
    expect(r.userId).toBe(s.ids.owner)
    expect(r.credentialId === null).toBe(true)
    expect(r.requestedBy === null).toBe(true)
  })

  test('主体の無い依頼は書くが記録しない。頼んだ人と違う主体・形の崩れた主体は断り、何も書かない', async () => {
    const s = await open()
    const first = s.blocks()[0]?.id as string
    const plain = await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: first, markdown: 'a' }],
    })
    expect(plain.status).toBe(200)
    expect((await row(s)).via === null).toBe(true)
    const rev = await s.rev()
    const text = s.text()
    for (const actor of [
      agentOf(s.ids.owner), // ヘッダーの人（editor）と違う
      { actorVia: 'system', actorUserId: null, actorCredentialId: null, requestedBy: null },
      { actorVia: 'api_key', actorUserId: s.ids.editor, actorCredentialId: null, requestedBy: null },
      { actorVia: 'session', actorUserId: s.ids.editor, actorCredentialId: 'k', requestedBy: null },
      // 頼んだ人が、ヘッダーの人と違う（T2a-9 までは、いつも同じ）。
      { actorVia: 'api_key', actorUserId: s.ids.editor, actorCredentialId: 'k', requestedBy: s.ids.owner },
    ]) {
      const bad = await s.edit({
        base_version: rev,
        ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: 'b' }],
        actor,
      })
      expect(bad.status).toBe(400)
    }
    expect(await s.rev()).toBe(rev)
    expect(s.text()).toBe(text)
    expect((await row(s)).via === null).toBe(true)
  })

  test('冪等キーの送り直し（書かずに前の答え）は、記録し直さない', async () => {
    const s = await open()
    s.harness.control.now = Date.now()
    const t0 = s.harness.control.now
    const body = {
      base_version: await s.rev(),
      ops: [{ op: 'insert_after', after: null, markdown: '足した' }],
      actor: agentOf(s.ids.editor),
      idem: { mark: 'a'.repeat(64), hash: 'b'.repeat(64) },
    }
    expect((await s.edit(body)).status).toBe(200)
    expect((await row(s)).at).toBe(t0)
    s.harness.control.now = t0 + 60_000
    const again = await s.edit(body)
    expect(again.body.replayed).toBe(true)
    expect((await row(s)).at).toBe(t0)
  })

  test('版の復元は、頼んだ人を記録する', async () => {
    const s = await open()
    await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: '版1の中身' }],
    })
    const v1 = await snapshot(s, {
      trigger: 'manual',
      actor: actorOf({ via: 'session', userId: s.ids.owner } as never),
    })
    expect(v1.ok).toBe(true)
    await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: '変えた' }],
      actor: agentOf(s.ids.editor),
    })
    expect((await row(s)).via).toBe('api_key')
    const restored = await snapshot(s, {
      trigger: 'restore',
      restoredFrom: (v1 as { versionNo: number }).versionNo,
      actor: actorOf({ via: 'session', userId: s.ids.owner } as never),
    })
    expect(restored.ok).toBe(true)
    expect(s.text()).toBe('版1の中身')
    const r = await row(s)
    expect(r.via).toBe('session')
    expect(r.userId).toBe(s.ids.owner)
  })

  test('D1 に書けなかった記録は、部屋の保存に残り、アラームで送り直す', async () => {
    const s = await open()
    const t0 = Date.now()
    s.harness.control.now = t0
    s.harness.control.failLastEdit = 1
    await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: 'x' }],
      actor: agentOf(s.ids.editor),
    })
    expect((await row(s)).via === null).toBe(true)
    // 送り直しの時刻（60秒後）にアラームが鳴ると、送る。
    s.harness.control.now = t0 + 60_000
    await s.harness.alarm()
    const r = await row(s)
    expect(r.via).toBe('api_key')
    expect(r.at).toBe(t0)
  })

  test('間引きあり（既定の数字）: エージェントの直後に人が打つと、5秒後のアラームで人に替わる', async () => {
    const s = await open({ lastEditSameMs: 60_000, lastEditSwitchMs: 5_000 })
    const t0 = Date.now()
    s.harness.control.now = t0
    await s.edit({
      base_version: await s.rev(),
      ops: [{ op: 'replace_block', id: s.blocks()[0]?.id as string, markdown: '一つめ' }],
      actor: agentOf(s.ids.editor),
    })
    expect((await row(s)).via).toBe('api_key')
    const p = await s.join(s.ids.owner, '持ち主')
    s.harness.control.now = t0 + 1_000
    p.human.typeAfter('一つめ', '人')
    await s.settle()
    // まだ5秒たっていない: エージェントのまま。
    expect((await row(s)).via).toBe('api_key')
    expect((await s.harness.room.look()).alarm).toBeLessThanOrEqual(t0 + 5_000)
    s.harness.control.now = t0 + 5_000
    await s.harness.alarm()
    const r = await row(s)
    expect(r.via).toBe('session')
    expect(r.userId).toBe(s.ids.owner)
    expect(r.at).toBe(t0 + 1_000)
  })
})
