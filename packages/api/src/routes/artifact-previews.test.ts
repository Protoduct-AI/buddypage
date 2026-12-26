// TH-4: 一覧のカードの下見を配る口（SPEC_thumbs_v01 6.1〜6.2、S2）。
// 読める人の分だけが答えに入る（他人の ID・でたらめの ID・ごみ箱の ID を混ぜても、「無い」と「読めない」は同じ答え）。
// 一覧の行には番号 `previewRev` だけ（中身は読まない）。MCP の答えには入れない。

import { describe, expect, test } from 'bun:test'
import { PREVIEW_VERSION } from '@app/shared/preview'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { artifactPreviews, artifacts } from '../db/schema'
import { seedArtifact } from '../db/seed'
import { listArtifacts } from '../lib/artifact-list'
import { previewUpsert } from '../lib/preview/store'
import type { AppEnv, Person } from '../types'
import { NOW, ORIGIN, routeFixture, session } from './artifacts.fixture.test'
import { createArtifactPreviewRoutes, parsePreviewIds } from './artifact-previews'

const DOC_PREVIEW = { v: 1, kind: 'doc', blocks: [{ t: 'h1', s: '見出し' }] }

async function setup() {
  const t = await routeFixture()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  let who: Person = session(t.cast.owner)
  app.use('/api/*', async (c, next) => {
    c.set('db', t.db)
    c.set('person', who)
    return next()
  })
  app.route('/api', createArtifactPreviewRoutes({ now: () => t.clock.now }))
  const get = async (query: string, as: Person | string = t.cast.owner) => {
    who = typeof as === 'string' ? session(as) : as
    const res = await app.request(`${ORIGIN}/api/artifact-previews${query}`, {}, t.env)
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> }
  }
  const put = (
    artifactId: string,
    json: string | null = JSON.stringify(DOC_PREVIEW),
    rev = 3,
    v = PREVIEW_VERSION,
    from: 'room' | 'sweep' = 'sweep',
  ) => previewUpsert(t.db, { artifactId, rev, v, json, at: NOW, from })
  return { ...t, get, put }
}

describe('GET /api/artifact-previews（TH-4）', () => {
  test('読める分だけ返す。他人の ID・でたらめの ID・ごみ箱の ID・下見の無い ID は答えに入らない', async () => {
    const t = await setup()
    const { cast } = t
    const mine = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    const others = await seedArtifact(t.db, { orgId: cast.otherOrgId, ownerId: cast.outsider })
    const trashed = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, deletedAt: NOW - 1000 })
    const bare = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    for (const id of [mine, others, trashed, cast.doc]) await t.put(id)
    const res = await t.get(`?ids=${[mine, others, trashed, bare, 'nope_does_not_exist', cast.doc].join(',')}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(Object.keys(res.body.previews as object).sort()).toEqual([mine, cast.doc].sort())
    expect((res.body.previews as Record<string, unknown>)[mine]).toEqual({ rev: 3, data: DOC_PREVIEW })
    // 他人（組織の外）からは、何も見えない。「無い」と同じ答え。
    const outsider = await t.get(`?ids=${mine},${cast.doc}`, cast.outsider)
    expect(outsider).toMatchObject({ status: 200, body: { previews: {} } })
    const nothing = await t.get('?ids=nope_does_not_exist')
    expect(outsider.body).toEqual(nothing.body)
    // 共有された人（閲覧）は、その文書の下見を見られる。
    expect(Object.keys((await t.get(`?ids=${cast.doc}`, cast.viewer)).body.previews as object)).toEqual([cast.doc])
  })

  test('作れなかった行（json が NULL）・古い形の版・壊れた要約は返さない', async () => {
    const t = await setup()
    const { cast } = t
    const a = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    const b = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    const c = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    const d = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner })
    await t.put(a, null)
    await t.db
      .insert(artifactPreviews)
      .values({ artifactId: b, rev: 1, v: 0, json: JSON.stringify(DOC_PREVIEW), updatedAt: NOW })
    await t.put(c, '{not json')
    await t.put(d, JSON.stringify({ v: 1, kind: 'video' }))
    expect((await t.get(`?ids=${a},${b},${c},${d}`)).body).toEqual({ previews: {} })
  })

  test('意地の悪い要約は、決まりの形に洗ってから返す', async () => {
    const t = await setup()
    const a = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await t.put(
      a,
      JSON.stringify({
        v: 1,
        kind: 'doc',
        blocks: [{ t: 'p', s: 'x', href: 'javascript:1', style: 'x' }, { t: 'iframe' }],
      }),
    )
    expect((await t.get(`?ids=${a}`)).body).toEqual({
      previews: { [a]: { rev: 3, data: { v: 1, kind: 'doc', blocks: [{ t: 'p', s: 'x' }] } } },
    })
  })

  test('25 個以上・形の違う ID・重なり・空は 400', async () => {
    const t = await setup()
    const many = Array.from({ length: 25 }, (_, i) => `id${i}`).join(',')
    for (const q of [`?ids=${many}`, '?ids=a,b c', '?ids=a,a', '?ids=', '', '?ids=a,,b', `?ids=${'x'.repeat(65)}`]) {
      const res = await t.get(q)
      expect(res.status).toBe(400)
      expect(res.headers.get('cache-control')).toBe('private, no-store')
    }
    expect((await t.get(`?ids=${Array.from({ length: 24 }, (_, i) => `id${i}`).join(',')}`)).status).toBe(200)
  })

  test('API キーの人も、一覧と同じ条件（読む許しの無い鍵には何も見えない）', async () => {
    const t = await setup()
    await t.put(t.cast.doc)
    const reader = await t.apiKey(['artifacts:read'])
    expect(Object.keys((await t.get(`?ids=${t.cast.doc}`, reader)).body.previews as object)).toEqual([t.cast.doc])
  })

  test('版からの書き込み（cron）は新しい方が勝つ: 古い rev は負け、同じ rev は後の方が勝ち、新しい形の版 v は rev が小さくても勝つ', async () => {
    const t = await setup()
    const a = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const json = (s: string) => JSON.stringify({ v: 1, kind: 'doc', blocks: [{ t: 'p', s }] })
    const row = async () => (await t.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, a)))[0]
    await t.put(a, json('five'), 5)
    await t.put(a, json('four'), 4)
    expect(await row()).toMatchObject({ rev: 5, json: json('five') })
    await t.put(a, json('same'), 5)
    expect(await row()).toMatchObject({ rev: 5, json: json('same') })
    await t.put(a, json('next-v'), 1, PREVIEW_VERSION + 1)
    expect(await row()).toMatchObject({ rev: 1, v: PREVIEW_VERSION + 1 })
    await t.put(a, json('old-v'), 99, PREVIEW_VERSION)
    expect((await row())?.json).toBe(json('next-v'))
  })

  test('部屋の書き込みは必ず勝ち、番号は下がらずに進む（部屋の保存が消えて rev が 0 から数え直しても、下見が古いまま残らない）', async () => {
    const t = await setup()
    const a = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const json = (s: string) => JSON.stringify({ v: 1, kind: 'doc', blocks: [{ t: 'p', s }] })
    const row = async () => (await t.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, a)))[0]
    await t.put(a, json('v20'), 20)
    // 部屋が rev 1 から数え直した。
    await t.put(a, json('room1'), 1, PREVIEW_VERSION, 'room')
    expect(await row()).toMatchObject({ rev: 21, json: json('room1') })
    await t.put(a, json('room2'), 2, PREVIEW_VERSION, 'room')
    expect(await row()).toMatchObject({ rev: 22, json: json('room2') })
    // その後に作られた版（rev 2）から cron が作っても、部屋の新しい中身を上書きしない。
    await t.put(a, json('version2'), 2)
    expect((await row())?.json).toBe(json('room2'))
    // ふだん（部屋の番号の方が大きい）は、部屋の番号がそのまま入る。
    await t.put(a, json('room30'), 30, PREVIEW_VERSION, 'room')
    expect(await row()).toMatchObject({ rev: 30 })
    // 古い形の版の部屋（配り替えの途中）は、新しい形の行を上書きしない。
    await t.put(a, json('next'), 31, PREVIEW_VERSION + 1, 'room')
    await t.put(a, json('stale-code'), 40, PREVIEW_VERSION, 'room')
    expect(await row()).toMatchObject({ v: PREVIEW_VERSION + 1, json: json('next') })
  })

  test('GET では何も書かない（P13）', async () => {
    const t = await setup()
    const a = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await t.get(`?ids=${a}`)
    expect(await t.db.select().from(artifactPreviews)).toHaveLength(0)
  })
})

describe('一覧の行の previewRev（TH-4。6.1）', () => {
  test('HTTP の一覧は番号だけを返す。NULL・古い形の版は null。中身は返さない', async () => {
    const t = await setup()
    const { cast } = t
    const a = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, title: 'A' })
    const b = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, title: 'B' })
    const c = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, title: 'C' })
    const d = await seedArtifact(t.db, { orgId: cast.orgId, ownerId: cast.owner, title: 'D' })
    await t.put(a, JSON.stringify(DOC_PREVIEW), 7)
    await t.put(b, null, 4)
    // 古い形の版（v が今より小さい）の行は、中身があっても番号を返さない（画面が取りに来ても、口は返さないため）。
    await t.db
      .insert(artifactPreviews)
      .values({ artifactId: d, rev: 9, v: PREVIEW_VERSION - 1, json: JSON.stringify(DOC_PREVIEW), updatedAt: NOW })
    const res = await t.request('GET', '/artifacts?limit=50')
    expect(res.status).toBe(200)
    const items = ((await res.json()) as { items: { id: string; previewRev?: number | null }[] }).items
    const rev = (id: string) => items.find((i) => i.id === id)?.previewRev
    expect(rev(a)).toBe(7)
    expect(rev(b)).toBeNull()
    expect(rev(c)).toBeNull()
    expect(rev(d)).toBeNull()
    expect(JSON.stringify(items)).not.toContain('見出し')
  })

  test('MCP の list_artifacts が使う一覧（withPreview なし）には入らない', async () => {
    const t = await setup()
    await t.put(t.cast.doc)
    const page = await listArtifacts(
      t.db,
      session(t.cast.owner),
      { filter: 'all', sort: 'updated', q: null, kind: null, folderId: null, orgId: null, limit: 50, cursor: null },
      NOW,
      ORIGIN,
    )
    expect(page.items.length).toBeGreaterThan(0)
    for (const item of page.items) expect('previewRev' in item).toBe(false)
  })

  test('完全削除で行が消える（外部キーの CASCADE）', async () => {
    const t = await setup()
    const a = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await t.put(a)
    await t.db.delete(artifacts).where(eq(artifacts.id, a))
    expect(await t.db.select().from(artifactPreviews).where(eq(artifactPreviews.artifactId, a))).toHaveLength(0)
  })
})

describe('parsePreviewIds', () => {
  test('形', () => {
    expect(parsePreviewIds('a,b')).toEqual(['a', 'b'])
    expect(parsePreviewIds(undefined)).toBeNull()
    expect(parsePreviewIds('a;b')).toBeNull()
  })
})
