// TH-3: 一覧の下見を、後から埋める cron（SPEC_thumbs_v01 5.4 (2)）。本物の手元の SQLite（D1 の代わり）と、偽の R2 で確かめる。

import { describe, expect, test } from 'bun:test'
import { addTab, docModel, tabBody } from '@app/editor'
import { PREVIEW_VERSION } from '@app/shared/preview'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { seedArtifact, seedCast, seedVersion } from '../db/seed'
import { artifactPreviews, artifacts, versions } from '../db/schema'
import { previewUpsert } from '../lib/preview/store'
import { sha256HexOfBytes } from '../lib/storage'
import { makeDb, makeR2 } from '../test/harness'
import { CRON, JOBS, runCron } from './index'
import { previewsSweep, sweepPreviews } from './previews-sweep'

const NOW = 1_800_000_000_000

function docBytes(text: string): Uint8Array {
  const doc = new Y.Doc()
  const id = addTab(doc, 'One')
  docModel.insert(tabBody(doc, id), 0, [{ type: 'paragraph', content: [{ type: 'text', text }] }])
  return Y.encodeStateAsUpdate(doc)
}

async function setup() {
  const db = makeDb()
  const cast = await seedCast(db, { now: NOW })
  const r2 = makeR2()
  const bucket = r2 as unknown as R2Bucket
  /** 版を1つ足す（R2 に中身を置く）。 */
  const version = async (artifactId: string, bytes: Uint8Array, rev: number) => {
    const contentHash = await sha256HexOfBytes(bytes)
    const storageKey = `versions/${contentHash}`
    await bucket.put(storageKey, bytes)
    await seedVersion(db, { artifactId, rev, contentHash, storageKey, sizeBytes: bytes.length })
  }
  const doc = (updatedAt: number) => seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, updatedAt })
  const row = async (id: string) =>
    (await db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, id)))[0] ?? null
  const sweep = (o: { limit?: number; budgetMs?: number; now?: () => number } = {}) =>
    sweepPreviews({ db, bucket, now: o.now ?? (() => NOW), ...o })
  return { db, cast, bucket, version, doc, row, sweep }
}

describe('previews-sweep（TH-3）', () => {
  test('行の無い文書に作る。版の無い文書・ごみ箱の文書は対象にしない', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    await t.version(a, docBytes('版の中身'), 7)
    const noVersion = await t.doc(NOW)
    const trashed = await t.doc(NOW)
    await t.version(trashed, docBytes('ごみ箱'), 1)
    await t.db.update(artifacts).set({ deletedAt: NOW }).where(eq(artifacts.id, trashed))
    const report = await t.sweep()
    expect(report).toMatchObject({ written: 1, failed: 0, skipped: 0 })
    const r = await t.row(a)
    expect(r?.rev).toBe(7)
    expect(r?.v).toBe(PREVIEW_VERSION)
    expect(JSON.parse(r?.json as string)).toEqual({ v: 1, kind: 'doc', blocks: [{ t: 'p', s: '版の中身' }] })
    expect(await t.row(noVersion)).toBeNull()
    expect(await t.row(trashed)).toBeNull()
    // もう1度回しても、書かない（対象が無い）。
    expect((await t.sweep()).written).toBe(0)
  })

  test('部屋が後から書いた新しい行は、上書きしない', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    await t.version(a, docBytes('古い版'), 3)
    // 部屋が、版より新しい中身（rev 9）で書いた。
    await previewUpsert(t.db, { artifactId: a, rev: 9, v: PREVIEW_VERSION, json: '{"room":1}', at: NOW, from: 'room' })
    expect((await t.sweep()).written).toBe(0)
    // 版より古い行でも、部屋の書き込みが先に勝っていれば、「新しい方が勝つ」文で古い版の要約は入らない。
    await previewUpsert(t.db, { artifactId: a, rev: 2, v: PREVIEW_VERSION, json: '{"old":1}', at: NOW, from: 'sweep' })
    expect((await t.row(a))?.json).toBe('{"room":1}')
  })

  test('元にした rev が今の版より古い行と、形の版 v が古い行を作り直す', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    const b = await t.doc(NOW - 1)
    await t.version(a, docBytes('新しい版'), 5)
    await t.version(b, docBytes('Bの版'), 1)
    await previewUpsert(t.db, { artifactId: a, rev: 4, v: PREVIEW_VERSION, json: '{"old":1}', at: NOW, from: 'sweep' })
    await t.db.insert(artifactPreviews).values({ artifactId: b, rev: 99, v: 0, json: '{"v0":1}', updatedAt: NOW })
    expect((await t.sweep()).written).toBe(2)
    expect((await t.row(a))?.json).toContain('新しい版')
    expect(await t.row(b)).toMatchObject({ v: PREVIEW_VERSION, rev: 1 })
    expect((await t.row(b))?.json).toContain('Bの版')
  })

  test('作れないもの（読めない中身）は NULL で印を付け、次の回に作り直さない', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    // Yjs として当てられるが、文書として読めない形（根の型が違う）。
    const bad = new Y.Doc()
    bad.getText('tabs').insert(0, 'x')
    await t.version(a, Y.encodeStateAsUpdate(bad), 2)
    const errors: unknown[] = []
    const orig = console.error
    console.error = (...m: unknown[]) => errors.push(m)
    let report: Awaited<ReturnType<typeof t.sweep>>
    try {
      report = await t.sweep()
    } finally {
      console.error = orig
    }
    const r = await t.row(a)
    expect(r).not.toBeNull()
    expect(r?.json).toBeNull()
    expect(r?.rev).toBe(2)
    expect(report.written).toBe(1)
    expect((await t.sweep()).written).toBe(0)
  })

  test('R2 に無い・ハッシュが合わない版は NULL の印を付け、毎時読み直さない', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    await seedVersion(t.db, { artifactId: a, rev: 1 })
    const b = await t.doc(NOW - 1)
    await t.bucket.put('versions/wrong-hash', docBytes('中身'))
    await seedVersion(t.db, { artifactId: b, rev: 3, storageKey: 'versions/wrong-hash', contentHash: 'f'.repeat(64) })
    const orig = console.error
    console.error = () => {}
    try {
      expect(await t.sweep()).toMatchObject({ written: 2, failed: 2, skipped: 0 })
      expect(await t.sweep()).toMatchObject({ written: 0, failed: 0, skipped: 0 })
    } finally {
      console.error = orig
    }
    expect(await t.row(a)).toMatchObject({ rev: 1, json: null })
    expect(await t.row(b)).toMatchObject({ rev: 3, json: null })
  })

  test('R2 を読む途中の例外（一時の失敗かもしれない）は、印を付けずに次の回へ。ほかの文書は進める', async () => {
    const t = await setup()
    const a = await t.doc(NOW)
    await t.version(a, docBytes('A'), 1)
    const b = await t.doc(NOW - 1)
    await t.version(b, docBytes('B'), 1)
    const keyOfA = (await t.db.select().from(versions).where(eq(versions.artifactId, a)))[0]?.storageKey
    const flaky = {
      get: (key: string) => (key === keyOfA ? Promise.reject(new Error('R2 down')) : t.bucket.get(key)),
    } as unknown as R2Bucket
    const orig = console.error
    console.error = () => {}
    try {
      expect(await sweepPreviews({ db: t.db, bucket: flaky, now: () => NOW })).toMatchObject({
        written: 1,
        skipped: 1,
      })
    } finally {
      console.error = orig
    }
    expect(await t.row(a)).toBeNull()
    expect((await t.row(b))?.json).toContain('B')
    // 次の回（R2 が戻った）に作る。
    expect((await t.sweep()).written).toBe(1)
    expect((await t.row(a))?.json).toContain('A')
  })

  test('1回 200 件（ここでは 3 件）まで。新しく直された順', async () => {
    const t = await setup()
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      const id = await t.doc(NOW + i)
      await t.version(id, docBytes(`文書${i}`), 1)
      ids.push(id)
    }
    const report = await t.sweep({ limit: 3 })
    expect(report).toMatchObject({ written: 3, stopped: true })
    // 新しい 3 つ（4, 3, 2）。
    for (const i of [4, 3, 2]) expect(await t.row(ids[i] as string)).not.toBeNull()
    for (const i of [0, 1]) expect(await t.row(ids[i] as string)).toBeNull()
    // 次の回に残りを埋める。
    expect((await t.sweep({ limit: 3 })).written).toBe(2)
  })

  test('20 秒（時間の上限）で止まる', async () => {
    const t = await setup()
    for (let i = 0; i < 3; i++) await t.version(await t.doc(NOW + i), docBytes(`x${i}`), 1)
    let clock = NOW
    const report = await t.sweep({ now: () => (clock += 15_000) })
    expect(report.stopped).toBe(true)
    expect(report.written).toBeLessThan(3)
  })

  test('毎時に登録してあり、書き込み止めの間は何もしない', async () => {
    expect(JOBS).toContain(previewsSweep)
    expect(previewsSweep.schedule).toBe(CRON.hourly)
    // 束ねが無くても、書き込み止めなら D1 に触らない（触れば失敗する）。
    expect(await runCron(CRON.hourly, { WRITE_FREEZE: '1' } as never, {} as never, [previewsSweep])).toEqual({
      ran: ['previews-sweep'],
      failed: [],
    })
  })
})
