// TH-2: 本物の部屋（偽の実行環境の上）が、中身が変わって 30 秒後のアラームで、一覧の下見を D1 に書く（SPEC_thumbs_v01 5.4 (1)、S1）。
// エージェントの書き込みも人の打鍵も拾う。同じ要約なら書かない。打鍵ごとにアラームを書き直さない。書き込み止めの間は書かない。

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { checkPreview } from '@app/shared/preview'
import { eq } from 'drizzle-orm'
import { artifactPreviews, versions } from '../db/schema'
import { type DocScene, openDocScene } from '../test/doc-ops'
import { makeR2 } from '../test/harness'
import { PREVIEW_DELAY_MS } from './preview-wake'
import { type SnapshotBucket, snapshotIo } from './snapshot'
import { loadRoomClass } from './testing'

const Room = await loadRoomClass(mock.module)
const realIo = { ...snapshotIo }
const scenes: DocScene[] = []

afterEach(() => {
  snapshotIo.db = realIo.db
  snapshotIo.bucket = realIo.bucket
  for (const s of scenes.splice(0)) s.destroy()
})

async function open(): Promise<DocScene> {
  const s = await openDocScene(Room, { tuning: { lastEditSameMs: 0, lastEditSwitchMs: 0 } })
  scenes.push(s)
  snapshotIo.db = () => s.db
  const bucket = makeR2() as unknown as SnapshotBucket
  snapshotIo.bucket = () => bucket
  s.harness.control.now = Date.now()
  return s
}

async function rows(s: DocScene) {
  return s.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, s.ids.doc))
}

/** 下見の予定の時刻まで時計を進めて、アラームを鳴らす（ほかの用事のアラームは、その後に鳴る）。 */
async function firePreview(s: DocScene): Promise<void> {
  const c = s.harness.control
  c.now = (c.now as number) + PREVIEW_DELAY_MS
  await s.harness.alarm({ early: true })
}

describe('一覧の下見を部屋が書く（TH-2）', () => {
  test('エージェントの書き込み → 30 秒後のアラーム → 行がある（中身の先頭の要約）', async () => {
    const s = await open()
    expect(await rows(s)).toHaveLength(0)
    await s.fill('# 売上の報告\n\n本文の段落')
    // 30 秒たつ前は、まだ無い。
    await s.harness.alarm({ early: true })
    expect(await rows(s)).toHaveLength(0)
    await firePreview(s)
    const [row] = await rows(s)
    if (!row) throw new Error('no preview row')
    expect(row.v).toBe(1)
    expect(row.rev).toBe(await s.rev())
    expect(checkPreview(JSON.parse(row.json as string))).toEqual({
      v: 1,
      kind: 'doc',
      blocks: [
        { t: 'h1', s: '売上の報告' },
        { t: 'p', s: '本文の段落' },
      ],
    })
  })

  test('人の打鍵: 打鍵ごとに部屋のアラームを書き直さない。同じ要約なら D1 に書かない', async () => {
    const s = await open()
    await s.fill('最初の文')
    await firePreview(s)
    const writes = s.harness.control.previewWrites
    expect(writes).toBe(1)
    const p = await s.join(s.ids.owner, '持ち主')
    p.human.typeAfter('最初の文', '。')
    await s.settle()
    const alarm = s.harness.state.storage.alarm
    for (let i = 0; i < 5; i++) {
      ;(s.harness.control as { now: number }).now += 500
      p.human.typeAfter('最初の文', 'あ')
      await s.settle()
    }
    // 最初の打鍵で置いた予定のまま（打鍵ごとに先へ延ばさない）。
    expect(s.harness.state.storage.alarm).toBe(alarm)
    s.harness.control.now = (s.harness.control.now as number) + 60_000
    await s.harness.alarm({ early: true })
    expect(s.harness.control.previewWrites).toBe(writes + 1)
    const [row] = await rows(s)
    expect(JSON.parse(row?.json as string).blocks[0].s).toContain('最初の文')
  })

  test('D1 に書けなければ、60 秒後にもう1度', async () => {
    const s = await open()
    await s.fill('段落')
    s.harness.control.failPreview = 1
    const errors: unknown[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => errors.push(a)
    try {
      await firePreview(s)
    } finally {
      console.error = orig
    }
    expect(await rows(s)).toHaveLength(0)
    // 送り直しのアラームがかかっている（下見の予定の時刻）。
    expect(s.harness.state.storage.alarm).toBe((s.harness.control.now as number) + 60_000)
    s.harness.control.now = (s.harness.control.now as number) + 60_000
    await s.harness.alarm({ early: true })
    expect(await rows(s)).toHaveLength(1)
  })

  test('既定（下見あり）のまま、写しの予定と両立する: 30 秒後に下見 → 次のアラームは写しの予定 → 版が 0 から 1', async () => {
    const s = await open()
    const versionCount = async () =>
      (await s.db.select().from(versions).where(eq(versions.artifactId, s.ids.doc))).length
    await s.fill('写しと下見')
    expect(await versionCount()).toBe(0)
    const start = s.harness.control.now as number
    await firePreview(s)
    expect(await rows(s)).toHaveLength(1)
    expect(await versionCount()).toBe(0)
    // 下見の予定は消え、次のアラームは写しの予定（30 秒より先）。
    const next = s.harness.state.storage.alarm as number
    expect(next).toBeGreaterThan(start + PREVIEW_DELAY_MS)
    s.harness.control.now = next
    await s.harness.alarm({ early: true })
    expect(await versionCount()).toBe(1)
    // 下見の行は残ったまま（写しで消えない・書き直さない）。
    expect(await rows(s)).toHaveLength(1)
    expect(s.harness.control.previewWrites).toBe(1)
  })
})
