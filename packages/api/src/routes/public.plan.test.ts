// TK-2: プランを下げた後の公開リンク（SPEC v08 の 7.2「公開リンクは、上限を越えた分を、新しいものから止める（消さない。
// 上げ直すと戻る）」）。プランの上限（`source: 'plan'`）だけに効き、OSS 版（差し込み口なし・配置の設定）の動きは変えない。
//
// 見張ること:
// - 上限を下げると、古い順に上限の数だけが開け、新しいものは「このリンクは使えません」（中身も添付も）。
// - 止めても、共有の行は消えない。持ち主の一覧では `paused`・`pausedBy: 'plan'`。上限を上げ直すと、同じリンクが戻る。
// - 種類の公開リンクがプランで作れない（無料のページ）なら、その種類の今あるリンクは止まる。
// - 差し込み口が無い・`source` が plan でない・差し込み口が答えない（読む道を上限の故障で止めない）ときは、止めない。

import { describe, expect, test } from 'bun:test'
import { type OrgLimits, NO_ORG_LIMITS, orgKindRules } from '@app/shared'
import { eq } from 'drizzle-orm'
import { artifacts, shares } from '../db/schema'
import { seedArtifact, seedAttachment } from '../db/seed'
import { planPausedLinks } from '../lib/limits'
import { contentKey, sha256HexOfBytes } from '../lib/storage'
import type { LimitsSlot } from '../slots'
import { type ShareFixture, shareFixture } from './shares.fixture.test'

// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Json = Record<string, any>

/** 偽のプラン（テストが `limits` を替えて、上げる・下げるをまねる）。 */
function fakePlan(initial: Partial<OrgLimits> = {}) {
  const state: { limits: OrgLimits; broken: boolean; calls: number } = {
    limits: {
      ...NO_ORG_LIMITS,
      kinds: orgKindRules({ create: true, publicLink: true }),
      source: 'plan',
      plan: 'personal',
      ...initial,
    },
    broken: false,
    calls: 0,
  }
  const slot: LimitsSlot = {
    async forOrg() {
      state.calls++
      if (state.broken) throw new Error('plan store is down')
      return state.limits
    },
  }
  return { state, slot }
}

async function makeLinks(t: ShareFixture, count: number, kind: 'doc' | 'page' = 'doc') {
  const out: { id: string; token: string; shareId: string }[] = []
  for (let i = 0; i < count; i++) {
    const id =
      i === 0 && kind === 'doc'
        ? t.cast.doc
        : await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind })
    if (kind === 'doc') await t.type(id, `text ${i}`)
    t.clock.now += 1000 // 作った順を、時刻で決める
    const made = await t.link(id)
    out.push({ id, ...made })
  }
  return out
}

const opens = async (t: ShareFixture, token: string) => (await t.visit(`/s/${token}`)).status

async function listed(t: ShareFixture, artifactId: string): Promise<Json[]> {
  const res = await t.request('GET', `/artifacts/${artifactId}/shares`)
  expect(res.status).toBe(200)
  return ((await res.json()) as Json).items.filter((item: Json) => item.subject.type === 'link')
}

describe('a lower plan pauses the newest public links over the cap (TK-2, SPEC 7.2)', () => {
  test('oldest links stay open, newer ones stop; nothing is deleted; raising the plan brings them back', async () => {
    const plan = fakePlan()
    const t = await shareFixture({ limits: () => plan.slot })
    const links = await makeLinks(t, 3)
    for (const l of links) expect(await opens(t, l.token)).toBe(200)

    // 下げる: 上限 1。
    plan.state.limits = { ...plan.state.limits, plan: 'free', publicLinks: 1 }
    expect(await opens(t, links[0].token)).toBe(200)
    expect(await opens(t, links[1].token)).toBe(404)
    expect(await opens(t, links[2].token)).toBe(404)
    const stopped = await t.visit(`/s/${links[2].token}`)
    expect(await stopped.json()).toEqual({ error: 'not_found', message: 'There is nothing at this address.' })
    // 新しい形（印はヘッダー）でも止まる。
    const newForm = await t.visit('/s/~/content', { Accept: 'application/json', 'X-Link-Token': links[2].token })
    expect([404]).toContain(newForm.status)

    // 行は消えない（取り消されてもいない）。
    const rows = await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(3)

    // 持ち主の一覧: 止まっているものに理由。
    const first = await listed(t, links[0].id)
    expect(first[0].state).toBe('active')
    expect(first[0].pausedBy).toBeUndefined()
    const last = await listed(t, links[2].id)
    expect(last[0].state).toBe('paused')
    expect(last[0].pausedBy).toBe('plan')

    // 古いものを取り消すと、次に古いものが開く（新しいものから止める、の数え直し）。
    const revoke = await t.request('DELETE', `/shares/${links[0].shareId}?metaRev=${await t.metaRev(links[0].id)}`)
    expect(revoke.status).toBe(200)
    expect(await opens(t, links[1].token)).toBe(200)
    expect(await opens(t, links[2].token)).toBe(404)

    // 上げ直す: 同じリンクが戻る。
    plan.state.limits = { ...plan.state.limits, plan: 'personal', publicLinks: null }
    expect(await opens(t, links[2].token)).toBe(200)
    expect((await listed(t, links[2].id))[0].state).toBe('active')
  })

  test('attachments of a paused link stop too', async () => {
    const plan = fakePlan()
    const t = await shareFixture({ limits: () => plan.slot })
    const links = await makeLinks(t, 2)
    const target = links[1]
    const version = (await t.db.select().from(artifacts).where(eq(artifacts.id, target.id)))[0].currentVersion
    const body = new TextEncoder().encode('image bytes')
    const contentHash = await sha256HexOfBytes(body)
    await seedAttachment(t.db, {
      artifactId: target.id,
      versionNo: version,
      contentHash,
      mediaType: 'image/png',
      sizeBytes: body.length,
    })
    await t.r2.put(contentKey(contentHash), body)
    expect((await t.visit(`/s/${target.token}/attachments/${contentHash}`, {})).status).toBe(200)
    plan.state.limits = { ...plan.state.limits, publicLinks: 1 }
    expect((await t.visit(`/s/${target.token}/attachments/${contentHash}`, {})).status).toBe(404)
  })

  test('a kind whose public links the plan does not allow stops its existing links (free: pages)', async () => {
    const plan = fakePlan()
    const t = await shareFixture({ limits: () => plan.slot })
    const [doc] = await makeLinks(t, 1)
    // ページの公開リンクは、プランで許していた時に作った（版は、部屋を通さずに直に入れる）。
    const page = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner, kind: 'page' })
    const paused = await planPausedLinks(
      t.env,
      t.db,
      { orgId: t.cast.orgId, kind: 'page', shareIds: ['x', 'y'] },
      plan.slot,
    )
    expect(paused.size).toBe(0)
    plan.state.limits = {
      ...plan.state.limits,
      plan: 'free',
      kinds: { ...orgKindRules({ create: true, publicLink: true }), page: { create: true, publicLink: false } },
    }
    const now = await planPausedLinks(
      t.env,
      t.db,
      { orgId: t.cast.orgId, kind: 'page', shareIds: ['x', 'y'] },
      plan.slot,
    )
    expect([...now].sort()).toEqual(['x', 'y'])
    // 文書のリンクは、そのまま。
    expect(await opens(t, doc.token)).toBe(200)
    expect(page).toBeTruthy()
  })

  test('without a plan (OSS: no slot, or config limits) existing links never stop', async () => {
    const t = await shareFixture({ limits: () => null })
    const links = await makeLinks(t, 2)
    for (const l of links) expect(await opens(t, l.token)).toBe(200)
    // 配置の設定の上限（source: config）は、今あるリンクを止めない（TC-4 の動きのまま）。
    const config = fakePlan({ source: 'config', plan: null, publicLinks: 0 })
    const ids = links.map((l) => l.shareId)
    expect(
      (await planPausedLinks(t.env, t.db, { orgId: t.cast.orgId, kind: 'doc', shareIds: ids }, config.slot)).size,
    ).toBe(0)
    expect((await planPausedLinks(t.env, t.db, { orgId: t.cast.orgId, kind: 'doc', shareIds: ids }, null)).size).toBe(0)
  })

  test('when the plan cannot be read, public links keep working (a read path)', async () => {
    const plan = fakePlan({ publicLinks: 0 })
    plan.state.broken = true
    const t = await shareFixture({ limits: () => null })
    const links = await makeLinks(t, 1)
    const ids = links.map((l) => l.shareId)
    expect(
      (await planPausedLinks(t.env, t.db, { orgId: t.cast.orgId, kind: 'doc', shareIds: ids }, plan.slot)).size,
    ).toBe(0)
    plan.state.broken = false
    expect(
      (await planPausedLinks(t.env, t.db, { orgId: t.cast.orgId, kind: 'doc', shareIds: ids }, plan.slot)).size,
    ).toBe(1)
  })
})

test('a plan answer with problems (a broken setting) never stops existing links (review TK-2 #1)', async () => {
  const plan = fakePlan()
  const t = await shareFixture({ limits: () => plan.slot })
  const links = await makeLinks(t, 2)
  plan.state.limits = {
    ...plan.state.limits,
    publicLinks: 0,
    kinds: orgKindRules({ create: false, publicLink: false }),
    problems: ['PLAN_LIMITS'],
  }
  for (const l of links) expect(await opens(t, l.token)).toBe(200)
  expect((await listed(t, links[1].id))[0].state).toBe('active')
})
