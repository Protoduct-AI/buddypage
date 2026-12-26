// 通知メールの自分の設定（TM-3）。GET/PUT /api/notifications/mail。
// 判定の言葉: 種類ごとに切れる。自分の分だけ。止めるリンクで止めたものも、ここで戻せる。「届かない」は本人でも消せない。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mailBlocks, users } from '../db/schema'
import { json, makeWorld } from '../routes/comments-kit.test'
import { notificationRoutes } from '../routes/notifications'
import { emailHash, emailKey, userKey } from './outbox'
import { MAIL_CATEGORIES } from './settings'

async function world() {
  const w = await makeWorld()
  w.app.route('/api', notificationRoutes)
  return w
}

describe('TM-3 — 通知メールの設定', () => {
  test('既定は全部オン。メールの無い配置（none）は、そう答える。中身・住所は返さない', async () => {
    const w = await world()
    const res = await w.as(w.people.editor).get('/api/notifications/mail')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    const body = await json(res)
    expect(body).toEqual({
      mail: 'none',
      hasEmail: true,
      // 設定の無い人は英語（SPEC_i18n_v01 4.5 M2）。
      locale: 'en',
      all: true,
      categories: Object.fromEntries(MAIL_CATEGORIES.map((c) => [c, true])),
      undeliverable: false,
    })
    expect(JSON.stringify(body)).not.toContain('@')
  })

  test('種類ごとに切れて、戻せる。ほかの人の設定は変わらない。言葉も覚える', async () => {
    const w = await world()
    const off = await w.as(w.people.editor).put('/api/notifications/mail', {
      categories: { reply: false, approval: false },
      locale: 'zh-Hant',
    })
    expect(off.status).toBe(200)
    const body = await json(off)
    expect(body.categories).toMatchObject({
      reply: false,
      approval: false,
      mention: true,
      comment: true,
      question: true,
    })
    expect(body.locale).toBe('zh-Hant')
    expect((await json(await w.as(w.people.owner).get('/api/notifications/mail'))).categories.reply).toBe(true)
    const on = await json(await w.as(w.people.editor).put('/api/notifications/mail', { categories: { reply: true } }))
    expect(on.categories).toMatchObject({ reply: true, approval: false })
    const rows = await w.db.select().from(mailBlocks)
    expect(rows.map((r) => [r.recipientKey, r.scope])).toEqual([[userKey(w.cast.editor), 'category:approval']])
  })

  test('止めるリンクの「すべて」（利用者の印と住所の印）も、ここで戻せる', async () => {
    const w = await world()
    const [u] = await w.db.select().from(users).where(eq(users.id, w.cast.editor))
    const hash = await emailHash(u?.email as string)
    const now = Date.now()
    await w.db.insert(mailBlocks).values([
      { recipientKey: userKey(w.cast.editor), scope: 'all', reason: 'unsubscribed', createdAt: now },
      { recipientKey: emailKey(hash), scope: 'all', reason: 'unsubscribed', createdAt: now },
    ])
    expect((await json(await w.as(w.people.editor).get('/api/notifications/mail'))).all).toBe(false)
    const on = await json(await w.as(w.people.editor).put('/api/notifications/mail', { all: true }))
    expect(on.all).toBe(true)
    expect(await w.db.select().from(mailBlocks)).toEqual([])
  })

  test('「届かない」は、本人でも消せない（期限まで）。画面には出す', async () => {
    const w = await world()
    const [u] = await w.db.select().from(users).where(eq(users.id, w.cast.editor))
    const hash = await emailHash(u?.email as string)
    await w.db.insert(mailBlocks).values({
      recipientKey: emailKey(hash),
      scope: 'all',
      reason: 'undeliverable',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    })
    const res = await json(await w.as(w.people.editor).put('/api/notifications/mail', { all: true }))
    expect(res.undeliverable).toBe(true)
    expect(await w.db.select().from(mailBlocks)).toHaveLength(1)
  })

  test('知らない項目・形の違う値は 422。エージェントは 403。何も変わらない', async () => {
    const w = await world()
    for (const bad of [
      {},
      { foo: 1 },
      { categories: { spam: false } },
      { categories: { reply: 'no' } },
      { locale: 'xx' },
      { locale: 'EN' },
      { all: 1 },
    ]) {
      const res = await w.as(w.people.editor).put('/api/notifications/mail', bad)
      expect(res.status).toBe(422)
      expect((await json(res)).error).toBe('invalid_setting')
    }
    for (const agent of [w.people.keyEditor, w.people.oauthEditor]) {
      expect((await w.as(agent).get('/api/notifications/mail')).status).toBe(403)
      expect((await w.as(agent).put('/api/notifications/mail', { all: false })).status).toBe(403)
    }
    expect(await w.db.select().from(mailBlocks)).toEqual([])
  })

  test('無効の人は 401（設定を書かない）', async () => {
    const w = await world()
    const res = await w.as(w.people.inactive).put('/api/notifications/mail', { all: false })
    expect(res.status).toBe(401)
    expect(await w.db.select().from(mailBlocks)).toEqual([])
  })
})
