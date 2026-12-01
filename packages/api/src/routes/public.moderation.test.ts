// TK-4: OSS 版（運営の差し込み口が無い）の動きは変わらない。通報の口は無く（404）、答えに `reporting` が無く、確認の印は
// 開けず、共有の一覧に `hold` は null。差し込み口を渡したときだけ、公開リンクの道が止めを読む（形の確かめ）。
import { describe, expect, test } from 'bun:test'
import { type ModerationSlot, moderationSlot } from '../slots'
import { createPublicRoutes } from './public'
import { shareFixture } from './shares.fixture.test'
import { Hono } from 'hono'
import type { AppEnv } from '../types'

// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文
type Json = Record<string, any>

describe('without the moderation slot (OSS), nothing changes (TK-4)', () => {
  test('no slot is installed in the core tests', () => {
    expect(moderationSlot()).toBeNull()
  })

  test('no report route, no reporting field, review passes do not open, the share list has no hold', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'hello')
    const { token, shareId } = await t.link(t.cast.doc)
    const view = (await (
      await t.visit('/s/~/content', { Accept: 'application/json', 'X-Link-Token': token })
    ).json()) as Json
    expect(view.reporting).toBeUndefined()
    expect(view.review).toBeUndefined()
    const report = await t.publicRequest('/s/~/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Link-Token': token },
      body: JSON.stringify({ reason: 'spam' }),
    })
    expect(report.status).toBe(404)
    const review = await t.visit('/s/~/content', {
      Accept: 'application/json',
      'X-Link-Token': `r.${shareId}.9999999999999.x`,
    })
    expect(review.status).toBe(404)
    expect((await t.visit(`/s/~/rf/${shareId}.1.x/${'0'.repeat(32)}`)).status).toBe(404)
    const list = (await (await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).json()) as Json
    expect(list.hold).toBeNull()
    expect(list.items.every((i: Json) => i.pausedBy === undefined)).toBe(true)
  })

  test('with a slot, the public link asks it for every request and fails closed when it throws', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'hello')
    const { token } = await t.link(t.cast.doc)
    const asked: string[] = []
    let mode: 'open' | 'held' | 'broken' = 'open'
    const slot: ModerationSlot = {
      async linkHold({ shareId }) {
        asked.push(shareId)
        if (mode === 'broken') throw new Error('down')
        return mode === 'held' ? { reason: 'spam', appeal: null } : null
      },
      async sharingHold() {
        return null
      },
      async orgHold() {
        return null
      },
      reportReasons: ['spam'],
      async receiveReport() {
        return 'accepted'
      },
      async openReviewGrant() {
        return null
      },
    }
    const app = new Hono<AppEnv>()
    app.use('*', async (c, next) => {
      c.set('db', t.db)
      return next()
    })
    app.route(
      '/s',
      createPublicRoutes({ now: () => t.clock.now, bucket: () => t.r2 as unknown as R2Bucket, moderation: () => slot }),
    )
    const open = () =>
      app.request(
        'https://app.example.com/s/~/content',
        { headers: { Accept: 'application/json', 'X-Link-Token': token } },
        t.env,
      )
    expect((await open()).status).toBe(200)
    mode = 'held'
    const held = await open()
    expect(held.status).toBe(404)
    expect(((await held.json()) as Json).error).toBe('link_held')
    mode = 'broken'
    expect((await open()).status).toBe(503)
    expect(asked).toHaveLength(3)
  })
})
