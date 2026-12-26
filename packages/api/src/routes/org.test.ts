// 組織の設定の経路（routes/org.ts。T1-10）のテスト。SPEC 10.2 の T1-10 の判定、9.1、6.1、C10。
//
// 土台: 本物の判定（authz）と本物の所属の関数（db/members.ts）を、batch を1つの取引として流す D1 の写し
// （test/api-key-kit.ts の makeD1）の上で動かす。「誰か」は、ログインの門を通った後の値として入れる。
// 書き込み止めは本体と同じ middleware を前に付ける。部屋への知らせは記録するだけ。

import { describe, expect, test } from 'bun:test'
import { and, eq, isNull } from 'drizzle-orm'
import { Hono } from 'hono'
import { authorize, authorizeLink } from '../authz'
import { onError } from '../db/client'
import {
  apiKeys,
  artifacts,
  events,
  auditLog,
  oauthAccessTokens,
  oauthGrants,
  orgMembers,
  orgs,
  shares,
  users,
} from '../db/schema'
import {
  type Cast,
  seedApiKey,
  seedArtifact,
  seedCast,
  seedLinkShare,
  seedMember,
  seedOAuthGrant,
  seedShare,
  seedUser,
  seedVersion,
} from '../db/seed'
import { writeFreeze } from '../middleware/write-freeze'
import { sha256Hex } from '../db/hash'
import { checkApiKey } from '../lib/api-key'
import { ledgerFor } from '../oauth/provider'
import { makeD1, mintKey } from '../test/api-key-kit'
import type { AppEnv, Person } from '../types'
import { SHARE_CHANGED } from '../db/members'
import { MAX_SHARING_NOTICES, ORG_AUDIT, createOrgRoutes } from './org'
import { SHARE_CHANGED_EVENT } from './shares'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const session = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })

async function fixture() {
  const d1 = makeD1()
  const db = d1.db
  const cast = await seedCast(db, { now: NOW })
  const notices: string[] = []
  const forgotten: { grantIds: string[]; userId: string }[] = []
  const rate = { missing: false }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    WRITE_FREEZE: '0',
    get RL_WRITE() {
      return rate.missing ? undefined : { limit: async () => ({ success: true }) }
    },
  } as unknown as AppEnv['Bindings'] & { WRITE_FREEZE: string }
  const people = new Map<string, Person>()
  const app = new Hono<AppEnv>()
  app.onError(onError)
  app.use('/api/*', writeFreeze)
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  app.route(
    '/api',
    createOrgRoutes({
      now: () => NOW,
      notifyRoom: async (_env, id) => {
        notices.push(id)
        return { delivered: true, status: 200 }
      },
      forgetGrants: async (_env, grantIds, userId) => {
        forgotten.push({ grantIds: [...grantIds], userId })
      },
    }),
  )
  /** `who` は Cast の名前か、利用者の ID。`person` を渡すと、その「誰か」で呼ぶ。 */
  const request = async (method: string, path: string, body: unknown, who: string, person?: Person) => {
    const key = `${who}:${person?.via ?? 'session'}`
    people.set(key, person ?? session(who))
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': key, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as Loose }
  }
  /** 断った要求が何も書いていないことを確かめるための、所属・持ち主・共有・監査・組織の全部。 */
  const snapshot = async () =>
    JSON.stringify([
      await db.select().from(orgMembers),
      await db.select({ id: artifacts.id, ownerId: artifacts.ownerId, metaRev: artifacts.metaRev }).from(artifacts),
      await db.select().from(shares),
      await db.select().from(auditLog),
      await db.select().from(orgs),
    ])
  const audits = () => db.select().from(auditLog)
  const roleOf = async (userId: string, orgId = cast.orgId) =>
    (
      await db
        .select({ role: orgMembers.role, removedAt: orgMembers.removedAt })
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
    )[0]
  return { d1, db, cast, env, rate, notices, forgotten, request, snapshot, audits, roleOf }
}

type Fixture = Awaited<ReturnType<typeof fixture>>
const as = (t: Fixture, name: keyof Cast) => t.cast[name] as string

// ---------------------------------------------------------------------------------------------
// GET /api/org
// ---------------------------------------------------------------------------------------------

describe('GET /api/org — the org and my role', () => {
  test('members and admins see the org; admins can manage it', async () => {
    const t = await fixture()
    const member = await t.request('GET', '/org', undefined, as(t, 'member'))
    expect(member.status).toBe(200)
    expect(member.body).toMatchObject({
      org: { id: t.cast.orgId, externalSharingEnabled: true },
      role: 'member',
      canManage: false,
    })
    const admin = await t.request('GET', '/org', undefined, as(t, 'admin'))
    expect(admin.body).toMatchObject({ role: 'admin', canManage: true })
    const owner = await t.request('GET', '/org', undefined, as(t, 'orgOwner'))
    expect(owner.body).toMatchObject({ role: 'owner', canManage: true })
  })

  test('a guest is refused (no org settings, no member list); a removed person and an outsider see nothing', async () => {
    const t = await fixture()
    // ゲストとしてだけ居る人には、既定の組織が無い。指定しても、組織の操作は断られる。
    expect((await t.request('GET', '/org', undefined, as(t, 'guestEditor'))).status).toBe(404)
    expect((await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'guestEditor'))).status).toBe(403)
    expect((await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'removed'))).status).toBe(404)
    expect((await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'outsider'))).status).toBe(404)
    // 外部共有がオフの間のゲストは、無いのと同じ 404。
    await t.db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, t.cast.orgId))
    expect((await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'guestEditor'))).status).toBe(404)
  })

  test('an API key can read the org but never manage it', async () => {
    const t = await fixture()
    const keyPerson: Person = { via: 'api_key', userId: as(t, 'admin'), scopes: ['artifacts:read'], credentialId: 'k' }
    // 鍵の行が無いので、判定は鍵を通さない（401）。組織の設定を鍵から変える道は、そもそも無い。
    const read = await t.request('GET', '/org', undefined, as(t, 'admin'), keyPerson)
    expect([401, 403]).toContain(read.status)
    const patch = await t.request('PATCH', '/org', { externalSharingEnabled: false }, as(t, 'admin'), keyPerson)
    expect([401, 403]).toContain(patch.status)
  })
})

// ---------------------------------------------------------------------------------------------
// PATCH /api/org — 外部共有のオンオフ（C10）
// ---------------------------------------------------------------------------------------------

describe('PATCH /api/org — external sharing on/off (C10)', () => {
  test('an admin turns it off: public links and guest shares stop; turning it on resumes them; each change is audited', async () => {
    const t = await fixture()
    await seedVersion(t.db, { artifactId: t.cast.doc })
    await t.db.update(artifacts).set({ currentVersion: 1 }).where(eq(artifacts.id, t.cast.doc))
    const link = await seedLinkShare(t.db, { artifactId: t.cast.doc, createdBy: t.cast.owner })
    expect(await authorizeLink(t.db, link.tokenHash, NOW)).toMatchObject({ ok: true })
    expect(await authorize(t.db, session(t.cast.guestViewer), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: true,
    })

    const off = await t.request('PATCH', '/org', { externalSharingEnabled: false }, as(t, 'admin'))
    expect(off.status).toBe(200)
    expect(off.body.org.externalSharingEnabled).toBe(false)
    expect(await authorizeLink(t.db, link.tokenHash, NOW)).toMatchObject({ ok: false })
    expect(await authorize(t.db, session(t.cast.guestViewer), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
    // メンバーへの共有は止まらない。
    expect(await authorize(t.db, session(t.cast.viewer), t.cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true })
    // ゲストあての共有がある文書の部屋に、聞き直させる（ごみ箱の中のものも含む）。
    expect(new Set(t.notices)).toEqual(new Set([t.cast.doc, t.cast.trashed]))

    const on = await t.request('PATCH', '/org', { externalSharingEnabled: true }, as(t, 'orgOwner'))
    expect(on.status).toBe(200)
    expect(await authorizeLink(t.db, link.tokenHash, NOW)).toMatchObject({ ok: true })

    const rows = (await t.audits()).filter((r) => r.action === ORG_AUDIT.settings)
    expect(rows.map((r) => [r.actorUserId, r.detail, r.orgId, r.targetType])).toEqual([
      // 前後の値（TC-3）。
      [t.cast.admin, { before: { externalSharing: true }, after: { externalSharing: false } }, t.cast.orgId, 'org'],
      [t.cast.orgOwner, { before: { externalSharing: false }, after: { externalSharing: true } }, t.cast.orgId, 'org'],
    ])
  })

  test('setting the same value again writes nothing (no audit row)', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    const res = await t.request('PATCH', '/org', { externalSharingEnabled: true }, as(t, 'admin'))
    expect(res.status).toBe(200)
    expect(await t.snapshot()).toBe(before)
  })

  test('members, guests and outsiders cannot change it, and nothing is written', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    for (const [who, status] of [
      ['member', 403],
      ['owner', 403],
      ['guestEditor', 404],
      ['outsider', 404],
      ['removed', 404],
      ['inactive', 403],
    ] as const) {
      const res = await t.request('PATCH', '/org', { orgId: t.cast.orgId, externalSharingEnabled: false }, as(t, who))
      expect([who, res.status]).toEqual([who, status === 404 && who === 'guestEditor' ? 403 : status])
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('a bad body is 422 and writes nothing', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    expect((await t.request('PATCH', '/org', { externalSharingEnabled: 'no' }, as(t, 'admin'))).status).toBe(422)
    expect((await t.request('PATCH', '/org', [1], as(t, 'admin'))).status).toBe(422)
    expect(await t.snapshot()).toBe(before)
  })

  test('write freeze refuses the change (503) and writes nothing', async () => {
    const t = await fixture()
    ;(t.env as { WRITE_FREEZE: string }).WRITE_FREEZE = '1'
    const before = await t.snapshot()
    const res = await t.request('PATCH', '/org', { externalSharingEnabled: false }, as(t, 'admin'))
    expect(res.status).toBe(503)
    expect(res.body.error).toBe('maintenance')
    expect(await t.snapshot()).toBe(before)
  })

  test('no rate-limit binding: refused (503), nothing written', async () => {
    const t = await fixture()
    t.rate.missing = true
    const before = await t.snapshot()
    expect((await t.request('PATCH', '/org', { externalSharingEnabled: false }, as(t, 'admin'))).status).toBe(503)
    expect(await t.snapshot()).toBe(before)
  })

  test('room notices are capped', () => {
    expect(MAX_SHARING_NOTICES).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------------------------
// GET /api/org/members
// ---------------------------------------------------------------------------------------------

describe('GET /api/org/members — who is in the org', () => {
  test('admins see emails and how many documents each person owns; removed people are not in the items', async () => {
    const t = await fixture()
    const res = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
    expect(res.status).toBe(200)
    expect(res.body.canManage).toBe(true)
    const ids = res.body.items.map((m: Loose) => m.userId)
    expect(ids).not.toContain(t.cast.removed)
    expect(ids).toContain(t.cast.guestEditor)
    expect(ids[0]).toBe(t.cast.orgOwner) // owner first
    const owner = res.body.items.find((m: Loose) => m.userId === t.cast.owner)
    expect(owner).toMatchObject({ email: `${t.cast.owner}@example.com`, ownedCount: 2, role: 'member', active: true })
    expect(res.body.items.find((m: Loose) => m.userId === t.cast.inactive).active).toBe(false)
    expect(res.body.items.find((m: Loose) => m.userId === t.cast.admin).isMe).toBe(true)
  })

  test('a plain member sees names but no emails and no counts (SPEC 6.1)', async () => {
    const t = await fixture()
    const res = await t.request('GET', '/org/members', undefined, as(t, 'member'))
    expect(res.status).toBe(200)
    expect(res.body.canManage).toBe(false)
    for (const item of res.body.items) {
      expect('email' in item).toBe(false)
      expect('ownedCount' in item).toBe(false)
    }
    expect(JSON.stringify(res.body)).not.toContain('@example.com')
  })

  test('a guest cannot see the member list (SPEC 9.1)', async () => {
    const t = await fixture()
    const named = await t.request('GET', `/org/members?orgId=${t.cast.orgId}`, undefined, as(t, 'guestEditor'))
    expect(named.status).toBe(403)
    expect(JSON.stringify(named.body)).not.toContain('@example.com')
    expect((await t.request('GET', '/org/members', undefined, as(t, 'guestEditor'))).status).toBe(404)
    // 外された人・ほかの組織の人も。
    expect((await t.request('GET', `/org/members?orgId=${t.cast.orgId}`, undefined, as(t, 'removed'))).status).toBe(404)
    expect((await t.request('GET', `/org/members?orgId=${t.cast.orgId}`, undefined, as(t, 'outsider'))).status).toBe(
      404,
    )
  })
})

// ---------------------------------------------------------------------------------------------
// POST /api/org/members — 役割を替える
// ---------------------------------------------------------------------------------------------

describe('POST /api/org/members — change a role', () => {
  test('an admin turns a guest into a member and back; each change is audited', async () => {
    const t = await fixture()
    const up = await t.request('POST', '/org/members', { userId: t.cast.guestNoShare, role: 'member' }, as(t, 'admin'))
    expect(up.status).toBe(200)
    expect((await t.roleOf(t.cast.guestNoShare)).role).toBe('member')
    const down = await t.request('POST', '/org/members', { userId: t.cast.guestNoShare, role: 'guest' }, as(t, 'admin'))
    expect(down.status).toBe(200)
    expect(down.body).toMatchObject({ membership: { role: 'guest', removed: false }, moved: 0 })
    expect((await t.roleOf(t.cast.guestNoShare)).role).toBe('guest')
    const rows = await t.audits()
    expect(rows.map((r) => [r.action, r.targetId, r.actorUserId, r.detail])).toEqual([
      [ORG_AUDIT.role, t.cast.guestNoShare, t.cast.admin, { from: 'guest', to: 'member' }],
      [ORG_AUDIT.guest, t.cast.guestNoShare, t.cast.admin, { moved: 0, to: null }],
    ])
  })

  test('an admin can make a second owner; then the first owner can step down', async () => {
    const t = await fixture()
    expect(
      (await t.request('POST', '/org/members', { userId: t.cast.admin, role: 'owner' }, as(t, 'orgOwner'))).status,
    ).toBe(200)
    expect(
      (await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'member' }, as(t, 'admin'))).status,
    ).toBe(200)
    expect((await t.roleOf(t.cast.orgOwner)).role).toBe('member')
  })

  test('the last owner cannot be demoted, made a guest or removed — and no audit row is written', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    // owner にかかわる変更は owner だけ（直しの一覧の 47）。最後の owner が自分で降りようとしても、断る。
    for (const role of ['admin', 'member', 'guest'] as const) {
      const res = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role }, as(t, 'orgOwner'))
      expect([role, res.status, res.body.error]).toEqual([role, 409, 'last_owner'])
    }
    const removed = await t.request('DELETE', `/org/members/${t.cast.orgOwner}`, {}, as(t, 'orgOwner'))
    expect([removed.status, removed.body.error]).toEqual([409, 'last_owner'])
    expect(await t.snapshot()).toBe(before)
  })

  test('an inactive owner does not count as a remaining owner', async () => {
    const t = await fixture()
    const sleeper = await seedUser(t.db, { isActive: false, deactivatedAt: NOW })
    await seedMember(t.db, t.cast.orgId, sleeper, 'owner')
    const res = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'member' }, as(t, 'orgOwner'))
    expect([res.status, res.body.error]).toEqual([409, 'last_owner'])
  })

  test('only admins change roles (session only); nothing is written when refused', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    for (const [who, status] of [
      ['member', 403],
      ['owner', 403],
      ['guestEditor', 403],
      ['outsider', 404],
      ['removed', 404],
    ] as const) {
      const res = await t.request(
        'POST',
        '/org/members',
        { orgId: t.cast.orgId, userId: t.cast.member, role: 'admin' },
        as(t, who),
      )
      expect([who, res.status]).toEqual([who, status])
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('unknown roles, missing users and removed people', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    expect(
      (await t.request('POST', '/org/members', { userId: t.cast.member, role: 'king' }, as(t, 'admin'))).status,
    ).toBe(422)
    expect((await t.request('POST', '/org/members', { role: 'member' }, as(t, 'admin'))).status).toBe(422)
    expect((await t.request('POST', '/org/members', { userId: 'nobody', role: 'admin' }, as(t, 'admin'))).status).toBe(
      404,
    )
    // 外された人を戻す道は、org.fix-b.test.ts（直しの一覧の 44）。
    expect(await t.snapshot()).toBe(before)
  })
})

// ---------------------------------------------------------------------------------------------
// 持ち物のある人を、ゲストに替える・外す（持ち主を移す）
// ---------------------------------------------------------------------------------------------

describe('moving out someone who owns documents (SPEC 9.1)', () => {
  test('to guest without a recipient: refused with the count, nothing changes, no audit row', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    const res = await t.request('POST', '/org/members', { userId: t.cast.owner, role: 'guest' }, as(t, 'admin'))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'transfer_required', owned: 2 })
    const removed = await t.request('DELETE', `/org/members/${t.cast.owner}`, {}, as(t, 'admin'))
    expect(removed.status).toBe(409)
    expect(await t.snapshot()).toBe(before)
    expect(await t.audits()).toEqual([])
  })

  test('to guest with a recipient: documents (trash included) move, everything is audited, the old owner loses access', async () => {
    const t = await fixture()
    const res = await t.request(
      'POST',
      '/org/members',
      { userId: t.cast.owner, role: 'guest', transferTo: t.cast.member },
      as(t, 'admin'),
    )
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ membership: { role: 'guest', removed: false }, moved: 2 })
    const owners = await t.db
      .select({ id: artifacts.id, ownerId: artifacts.ownerId })
      .from(artifacts)
      .where(eq(artifacts.orgId, t.cast.orgId))
    expect(owners.every((a) => a.ownerId === t.cast.member)).toBe(true)
    expect(new Set(t.notices)).toEqual(new Set([t.cast.doc, t.cast.trashed]))

    // 監査: 文書ごとに1行、所属の変更に1行（本番用の文）。
    const rows = await t.audits()
    const transfers = rows.filter((r) => r.action === ORG_AUDIT.transfer)
    expect(transfers.map((r) => r.artifactId).sort()).toEqual([t.cast.doc, t.cast.trashed].sort())
    for (const r of transfers) {
      expect(r).toMatchObject({
        orgId: t.cast.orgId,
        actorUserId: t.cast.admin,
        actorVia: 'session',
        targetType: 'artifact',
      })
      expect(r.detail).toMatchObject({ from: t.cast.owner, to: t.cast.member, reason: ORG_AUDIT.guest })
    }
    expect(transfers.find((r) => r.artifactId === t.cast.trashed)?.detail).toMatchObject({ trashed: true })
    const change = rows.filter((r) => r.action === ORG_AUDIT.guest)
    expect(change.map((r) => [r.targetId, r.detail])).toEqual([[t.cast.owner, { moved: 2, to: t.cast.member }]])
    // 監査に題・メールは入らない。
    expect(JSON.stringify(rows)).not.toContain('@example.com')

    // ゲストに替えた元の持ち主は、指名の共有が無ければ、もう見られない（SPEC 9.1）。
    expect(await authorize(t.db, session(t.cast.owner), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
    // 新しい持ち主が指名で共有すれば、見られる。
    await seedShare(t.db, { artifactId: t.cast.doc, userId: t.cast.owner, role: 'viewer', createdBy: t.cast.member })
    expect(await authorize(t.db, session(t.cast.owner), t.cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true })
    expect(await authorize(t.db, session(t.cast.member), t.cast.doc, 'share.widen', NOW)).toMatchObject({ ok: true })
  })

  test('remove with the admin as recipient: the admin now owns the documents; the removed person can do nothing', async () => {
    const t = await fixture()
    expect(await authorize(t.db, session(t.cast.admin), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
    const res = await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: t.cast.admin }, as(t, 'admin'))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ membership: { removed: true }, moved: 2 })
    expect((await t.roleOf(t.cast.owner)).removedAt).toBe(NOW)
    expect(await authorize(t.db, session(t.cast.admin), t.cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true })
    expect(await authorize(t.db, session(t.cast.owner), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
    const actions = (await t.audits()).map((r) => r.action).sort()
    expect(actions).toEqual([ORG_AUDIT.transfer, ORG_AUDIT.transfer, ORG_AUDIT.remove].sort())
    // 外した人は一覧から消える。
    const list = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
    expect(list.body.items.map((m: Loose) => m.userId)).not.toContain(t.cast.owner)
  })

  test('a recipient who cannot own documents is refused (guest, removed, inactive, outsider, the same person)', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    for (const to of ['guestEditor', 'removed', 'inactive', 'outsider', 'owner'] as const) {
      const res = await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: as(t, to) }, as(t, 'admin'))
      expect([to, res.status]).toEqual([to, 422])
    }
    expect((await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: 42 }, as(t, 'admin'))).status).toBe(
      422,
    )
    expect(await t.snapshot()).toBe(before)
  })

  test('non-admins cannot remove anyone; nothing is written', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    for (const who of ['member', 'owner', 'guestEditor'] as const) {
      const res = await t.request(
        'DELETE',
        `/org/members/${t.cast.member}`,
        { orgId: t.cast.orgId, transferTo: null },
        as(t, who),
      )
      expect([who, res.status]).toEqual([who, 403])
    }
    expect(
      (await t.request('DELETE', `/org/members/${t.cast.member}`, { orgId: t.cast.orgId }, as(t, 'outsider'))).status,
    ).toBe(404)
    expect(await t.snapshot()).toBe(before)
  })

  test('removing someone without documents works; removing an unknown person is 404', async () => {
    const t = await fixture()
    const res = await t.request('DELETE', `/org/members/${t.cast.member}`, {}, as(t, 'admin'))
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ moved: 0, membership: { removed: true } })
    expect(await authorize(t.db, session(t.cast.member), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
    expect((await t.request('DELETE', '/org/members/nobody', {}, as(t, 'admin'))).status).toBe(404)
    const rows = await t.audits()
    expect(rows.map((r) => [r.action, r.targetId])).toEqual([[ORG_AUDIT.remove, t.cast.member]])
  })

  test('a document created by the person just before the change is moved too (whole org, one transaction)', async () => {
    const t = await fixture()
    const extra = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    const res = await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: t.cast.member }, as(t, 'admin'))
    expect(res.body.moved).toBe(3)
    const [row] = await t.db.select({ ownerId: artifacts.ownerId }).from(artifacts).where(eq(artifacts.id, extra))
    expect(row.ownerId).toBe(t.cast.member)
  })

  test('if the batch fails part-way, nothing is kept (membership, owners, shares, audit)', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    // 所属を変える文（最後の UPDATE "org_members"）で失敗させる。
    t.d1.failWhen((sql: string) => sql.startsWith('update "org_members"'))
    const res = await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: t.cast.member }, as(t, 'admin'))
    // 失敗は成功として返さない（状態コードは、共通の onError が決める）。
    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(t.notices).toEqual([])
    t.d1.heal()
    expect(await t.snapshot()).toBe(before)
  })

  test('the recipient’s old named share on a moved document is revoked (it would come back later otherwise)', async () => {
    const t = await fixture()
    // editor は doc の編集の共有を持っている。editor に移す。
    const res = await t.request('DELETE', `/org/members/${t.cast.owner}`, { transferTo: t.cast.editor }, as(t, 'admin'))
    expect(res.status).toBe(200)
    const live = await t.db
      .select()
      .from(shares)
      .where(and(eq(shares.subjectId, t.cast.editor), isNull(shares.revokedAt)))
    expect(live).toEqual([])
    // users の行は変えない（無効にはしない）。
    const [u] = await t.db.select({ isActive: users.isActive }).from(users).where(eq(users.id, t.cast.owner))
    expect(u.isActive).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 段1の残りの直し B
// ---------------------------------------------------------------------------------------------

describe('fix 44: bringing a removed person back', () => {
  test('admins see removed people in their own list; members do not; a guest sees no list at all', async () => {
    const t = await fixture()
    const admin = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
    expect(admin.body.items.map((m: Loose) => m.userId)).not.toContain(t.cast.removed)
    expect(admin.body.removed).toEqual([
      {
        userId: t.cast.removed,
        name: null,
        avatarUrl: null,
        email: `${t.cast.removed}@example.com`,
        role: 'member',
        active: true,
        removedAt: new Date(NOW - 1).toISOString(),
      },
    ])
    const member = await t.request('GET', '/org/members', undefined, as(t, 'member'))
    expect(member.status).toBe(200)
    expect('removed' in member.body).toBe(false)
    expect(JSON.stringify(member.body)).not.toContain(t.cast.removed)
    expect((await t.request('GET', `/org/members?orgId=${t.cast.orgId}`, undefined, as(t, 'guestEditor'))).status).toBe(
      403,
    )
  })

  for (const role of ['member', 'guest'] as const) {
    test(`an admin brings a removed person back as ${role}; it is audited; they can come in again`, async () => {
      const t = await fixture()
      expect((await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'removed'))).status).toBe(404)
      const res = await t.request('POST', '/org/members', { userId: t.cast.removed, role }, as(t, 'admin'))
      expect(res.status).toBe(200)
      // seed の removed は、共有が生きたまま外された人（この直しより前の形）。戻すと、その2件を取り消す（直しの
      // 一覧の 60 の追加の決め）。キーと許可は持っていない。
      expect(res.body).toEqual({
        userId: t.cast.removed,
        membership: { role, removed: false },
        moved: 0,
        restored: true,
        sharesRevoked: 2,
        keysRevoked: 0,
        grantsRevoked: 0,
      })
      expect(await t.roleOf(t.cast.removed)).toEqual({ role, removedAt: null })
      const rows = await t.audits()
      expect(
        rows.filter((r) => r.action !== 'share.revoke').map((r) => [r.action, r.targetId, r.actorUserId, r.detail]),
      ).toEqual([[ORG_AUDIT.restore, t.cast.removed, t.cast.admin, { from: 'member', to: role }]])
      expect(rows.filter((r) => r.action === 'share.revoke')).toHaveLength(2)
      const list = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
      expect(list.body.removed).toEqual([])
      expect(list.body.items.find((m: Loose) => m.userId === t.cast.removed)?.role).toBe(role)
      // 戻った人は、メンバーなら組織に入れる。ゲストなら、組織の操作は今までどおり断られる。
      const back = await t.request('GET', `/org?orgId=${t.cast.orgId}`, undefined, as(t, 'removed'))
      expect(back.status).toBe(role === 'member' ? 200 : 403)
    })
  }

  test('documents moved away when the person was removed stay with their new owner', async () => {
    const t = await fixture()
    const doc = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.member })
    const out = await t.request('DELETE', `/org/members/${t.cast.member}`, { transferTo: t.cast.admin }, as(t, 'admin'))
    expect(out.status).toBe(200)
    expect(out.body.moved).toBe(1)
    const back = await t.request('POST', '/org/members', { userId: t.cast.member, role: 'member' }, as(t, 'admin'))
    expect(back.status).toBe(200)
    const [row] = await t.db.select({ ownerId: artifacts.ownerId }).from(artifacts).where(eq(artifacts.id, doc))
    expect(row.ownerId).toBe(t.cast.admin)
  })

  test('only an admin (session) can bring someone back; a refused request writes nothing', async () => {
    const t = await fixture()
    const before = await t.snapshot()
    for (const [who, status] of [
      ['member', 403],
      ['owner', 403],
      ['guestEditor', 403],
      ['removed', 404],
      ['outsider', 404],
    ] as const) {
      const res = await t.request(
        'POST',
        '/org/members',
        { orgId: t.cast.orgId, userId: t.cast.removed, role: 'member' },
        as(t, who),
      )
      expect([who, res.status]).toEqual([who, status])
    }
    // 生きている鍵でも、組織の書き換えは人（セッション）だけ。
    const key: Person = {
      via: 'api_key',
      userId: t.cast.admin,
      scopes: ['artifacts:read', 'artifacts:write'],
      credentialId: await seedApiKey(t.db, {
        userId: t.cast.admin,
        scopes: ['artifacts:read', 'artifacts:write'],
        createdAt: NOW,
      }),
    }
    const byKey = await t.request(
      'POST',
      '/org/members',
      { orgId: t.cast.orgId, userId: t.cast.removed, role: 'member' },
      as(t, 'admin'),
      key,
    )
    expect(byKey.status).toBe(403)
    expect(await t.snapshot()).toBe(before)
  })
})

describe('fix 47: only an owner changes who is an owner', () => {
  /** 2人目の生きている owner を足す（最後の owner の守りに当たらないように）。 */
  async function twoOwners(t: Fixture) {
    const second = await seedUser(t.db)
    await seedMember(t.db, t.cast.orgId, second, 'owner')
    return second
  }

  test('an admin is refused with 403 owner_required, and nothing changes', async () => {
    const t = await fixture()
    const second = await twoOwners(t)
    const before = await t.snapshot()
    const attempts = [
      ['promote a member', 'POST', '/org/members', { userId: t.cast.member, role: 'owner' }],
      ['demote an owner', 'POST', '/org/members', { userId: second, role: 'admin' }],
      ['make an owner a guest', 'POST', '/org/members', { userId: second, role: 'guest' }],
      ['remove an owner', 'DELETE', `/org/members/${second}`, {}],
      ['bring back as owner', 'POST', '/org/members', { userId: t.cast.removed, role: 'owner' }],
    ] as const
    for (const [what, method, path, body] of attempts) {
      const res = await t.request(method, path, body, as(t, 'admin'))
      expect([what, res.status, res.body.error]).toEqual([what, 403, 'owner_required'])
      expect(res.body.fix).toBeString()
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('an owner can do each of them', async () => {
    const t = await fixture()
    const second = await twoOwners(t)
    const ok = async (method: string, path: string, body: unknown) =>
      expect((await t.request(method, path, body, as(t, 'orgOwner'))).status).toBe(200)
    await ok('POST', '/org/members', { userId: t.cast.member, role: 'owner' })
    expect((await t.roleOf(t.cast.member)).role).toBe('owner')
    await ok('POST', '/org/members', { userId: t.cast.member, role: 'admin' })
    await ok('POST', '/org/members', { userId: second, role: 'guest' })
    await ok('POST', '/org/members', { userId: t.cast.removed, role: 'owner' })
    expect(await t.roleOf(t.cast.removed)).toEqual({ role: 'owner', removedAt: null })
    await ok('DELETE', `/org/members/${t.cast.removed}`, {})
    expect((await t.roleOf(t.cast.removed)).removedAt).toBe(NOW)
  })

  test('an admin keeps every other change, and may tidy up an owner who was deactivated', async () => {
    const t = await fixture()
    expect(
      (await t.request('POST', '/org/members', { userId: t.cast.member, role: 'admin' }, as(t, 'admin'))).status,
    ).toBe(200)
    expect(
      (await t.request('POST', '/org/members', { userId: t.cast.member, role: 'member' }, as(t, 'admin'))).status,
    ).toBe(200)
    const sleeper = await seedUser(t.db, { isActive: false, deactivatedAt: NOW })
    await seedMember(t.db, t.cast.orgId, sleeper, 'owner')
    expect((await t.request('DELETE', `/org/members/${sleeper}`, {}, as(t, 'admin'))).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 段1の残りの直し D（直しの一覧の 60。SPEC 9.1「人を外すことは、その組織での権限を全部止めること」）
// ---------------------------------------------------------------------------------------------

describe('fix 60: removing someone stops everything they had in the org', () => {
  const cloud = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'clerk' })

  /** 名前つきの共有の行（その人あて）。 */
  const namedShares = (t: Fixture, userId: string) =>
    t.db
      .select({
        id: shares.id,
        artifactId: shares.artifactId,
        revokedAt: shares.revokedAt,
        revokedBy: shares.revokedBy,
      })
      .from(shares)
      .where(and(eq(shares.subjectType, 'user'), eq(shares.subjectId, userId)))

  /** 鍵と許可も含めた、全部の行（断った要求が何も変えていないことを確かめる）。 */
  const everything = async (t: Fixture) =>
    JSON.stringify([
      await t.snapshot(),
      await t.db.select().from(apiKeys),
      await t.db.select().from(oauthGrants),
      await t.db.select().from(events),
    ])

  /** 出来事 `share.changed`（文書と中身）。 */
  const shareEvents = async (t: Fixture) =>
    (await t.db.select().from(events).where(eq(events.type, SHARE_CHANGED_EVENT)))
      .map((e) => [e.artifactId, e.payload, e.actorUserId])
      .sort()

  /** その人の、使える鍵と、使える OAuth の券（アクセス券つきの許可）。 */
  async function credentials(t: Fixture, userId: string) {
    const key = await mintKey(t.db, { userId, createdAt: NOW - 1000 })
    const grant = await seedOAuthGrant(t.db, { userId, orgId: t.cast.orgId, createdAt: NOW - 1000 })
    const tokenHash = await sha256Hex(`access-${grant}`)
    await t.db.insert(oauthAccessTokens).values({ tokenHash, grantId: grant, expiresAt: NOW + 3_600_000 })
    const usable = async () => ({
      key: (await checkApiKey(t.db, key.secret, { now: NOW, writeFrozen: true })).ok,
      grant: (await ledgerFor({ DB: t.d1.binding }).liveAccess(tokenHash, NOW)) !== null,
    })
    return { key: key.id, grant, usable }
  }

  test('① an editor is removed: their named shares are revoked by the admin and audited; back as a guest, they cannot edit', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const before = await t.db.select({ id: artifacts.id, metaRev: artifacts.metaRev }).from(artifacts)
    const out = await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'))
    expect(out.status).toBe(200)
    expect(out.body).toMatchObject({ moved: 0, sharesRevoked: 2, membership: { removed: true } })
    // 共有の行は消さず、取り消し済みに。取り消した人は、外した管理者。
    const rows = await namedShares(t, editor)
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row).toMatchObject({ revokedAt: NOW, revokedBy: t.cast.admin })
    // 共有ごとに `share.revoke`（だれが＝管理者、理由＝外した）。所属の行には、取り消した数。
    const audits = await t.audits()
    const revokes = audits.filter((r) => r.action === 'share.revoke')
    expect(revokes.map((r) => [r.targetId, r.artifactId, r.actorUserId, r.orgId, r.detail]).sort()).toEqual(
      rows
        .map((r) => [
          r.id,
          r.artifactId,
          t.cast.admin,
          t.cast.orgId,
          { subjectType: 'user', role: 'editor', reason: ORG_AUDIT.remove },
        ])
        .sort(),
    )
    expect(audits.find((r) => r.action === ORG_AUDIT.remove)?.detail).toEqual({ moved: 0, to: null, sharesRevoked: 2 })
    // 共有の変わった文書は `meta_rev` が進み、部屋に知らせる（取り消しの経路と同じ）。
    const after = await t.db.select({ id: artifacts.id, metaRev: artifacts.metaRev }).from(artifacts)
    for (const row of after) {
      const was = before.find((b) => b.id === row.id)?.metaRev ?? 0
      expect([row.id, row.metaRev]).toEqual([row.id, was + 1])
    }
    expect([...t.notices].sort()).toEqual([t.cast.doc, t.cast.trashed].sort())

    // ゲストとして戻す: 前の共有は戻らない。指名し直すまで、何も見えない。
    const back = await t.request('POST', '/org/members', { userId: editor, role: 'guest' }, as(t, 'admin'))
    expect(back.status).toBe(200)
    expect((await namedShares(t, editor)).every((r) => r.revokedAt === NOW)).toBe(true)
    expect((await authorize(t.db, session(editor), t.cast.doc, 'content.edit', NOW)).ok).toBe(false)
    expect((await authorize(t.db, session(editor), t.cast.doc, 'artifact.read', NOW)).ok).toBe(false)
  })

  test('② back as a member, only the org-wide shares count', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    // doc は組織の全員に閲覧で共有。もう1つの文書は、この人への指名（編集）だけ。
    await seedShare(t.db, { artifactId: t.cast.doc, orgId: t.cast.orgId, role: 'viewer', createdBy: t.cast.owner })
    const onlyNamed = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await seedShare(t.db, { artifactId: onlyNamed, userId: editor, role: 'editor', createdBy: t.cast.owner })
    expect((await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'))).body.sharesRevoked).toBe(3)
    expect((await t.request('POST', '/org/members', { userId: editor, role: 'member' }, as(t, 'admin'))).status).toBe(
      200,
    )
    expect(await authorize(t.db, session(editor), t.cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: true,
      role: 'viewer',
    })
    expect((await authorize(t.db, session(editor), t.cast.doc, 'content.edit', NOW)).ok).toBe(false)
    expect((await authorize(t.db, session(editor), onlyNamed, 'artifact.read', NOW)).ok).toBe(false)
    // 組織あての共有は、取り消していない。
    const orgWide = await t.db
      .select({ revokedAt: shares.revokedAt })
      .from(shares)
      .where(and(eq(shares.subjectType, 'org'), eq(shares.artifactId, t.cast.doc)))
    expect(orgWide).toEqual([{ revokedAt: null }])
  })

  test('③ one org per deployment (self-hosted): removing also revokes their keys and agents, and bringing them back does not revive them', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const mine = await credentials(t, editor)
    const someoneElse = await credentials(t, as(t, 'member'))
    expect(await mine.usable()).toEqual({ key: true, grant: true })
    const out = await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'))
    expect(out.status).toBe(200)
    expect(out.body).toMatchObject({ keysRevoked: 1, grantsRevoked: 1 })
    expect(await mine.usable()).toEqual({ key: false, grant: false })
    // 取り消した許可は、KV からも消す（その ID だけ）。
    expect(t.forgotten).toEqual([{ grantIds: [mine.grant], userId: editor }])
    const [grantRow] = await t.db.select().from(oauthGrants).where(eq(oauthGrants.id, mine.grant))
    expect(grantRow).toMatchObject({ revokedAt: NOW, revokeReason: 'member_removed' })
    // 監査は、外した管理者の操作として、その組織に残る。
    const audits = await t.audits()
    expect(
      audits
        .filter((r) => r.action === 'api_key.revoke' || r.action === 'oauth_grant.revoke')
        .map((r) => [r.action, r.targetId, r.actorUserId, r.orgId, r.detail])
        .sort(),
    ).toEqual(
      [
        ['api_key.revoke', mine.key, t.cast.admin, t.cast.orgId, { reason: ORG_AUDIT.remove }],
        ['oauth_grant.revoke', mine.grant, t.cast.admin, t.cast.orgId, { reason: ORG_AUDIT.remove }],
      ].sort(),
    )
    // 戻しても、使えないまま。ほかの人の鍵と許可は、そのまま。
    expect((await t.request('POST', '/org/members', { userId: editor, role: 'member' }, as(t, 'admin'))).status).toBe(
      200,
    )
    expect(await mine.usable()).toEqual({ key: false, grant: false })
    expect(await someoneElse.usable()).toEqual({ key: true, grant: true })
  })

  test('④ an org per person (cloud): removing leaves their key and grant rows untouched', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const mine = await credentials(t, editor)
    const rowsBefore = JSON.stringify([await t.db.select().from(apiKeys), await t.db.select().from(oauthGrants)])
    const out = await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'), cloud(as(t, 'admin')))
    expect(out.status).toBe(200)
    expect(out.body).toMatchObject({ sharesRevoked: 2, keysRevoked: 0, grantsRevoked: 0 })
    expect(JSON.stringify([await t.db.select().from(apiKeys), await t.db.select().from(oauthGrants)])).toBe(rowsBefore)
    expect(t.forgotten).toEqual([])
    expect(await mine.usable()).toEqual({ key: true, grant: true })
    expect((await t.audits()).some((r) => r.action === 'api_key.revoke' || r.action === 'oauth_grant.revoke')).toBe(
      false,
    )
    // 画面が、戻す画面の文を選ぶための印。
    const listed = await t.request('GET', '/org/members', undefined, as(t, 'admin'), cloud(as(t, 'admin')))
    expect(listed.body.removeRevokesCredentials).toBe(false)
    expect((await t.request('GET', '/org/members', undefined, as(t, 'admin'))).body.removeRevokesCredentials).toBe(true)
  })

  test('⑤ only turning someone into a guest keeps their named shares (and their keys)', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const mine = await credentials(t, editor)
    const res = await t.request('POST', '/org/members', { userId: editor, role: 'guest' }, as(t, 'admin'))
    expect(res.status).toBe(200)
    expect((await namedShares(t, editor)).map((r) => r.revokedAt)).toEqual([null, null])
    expect((await authorize(t.db, session(editor), t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
    expect(await mine.usable()).toEqual({ key: true, grant: true })
    expect((await t.audits()).map((r) => r.action)).toEqual([ORG_AUDIT.guest])
  })

  test('a refused removal revokes nothing and leaves no audit row (shares, keys, grants)', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    await credentials(t, editor)
    await credentials(t, as(t, 'orgOwner'))
    await credentials(t, as(t, 'removed'))
    // 持ち物がある人（移す先なし）、ただ1人の owner、管理者でない人、もう外されている人（前の作りの名残の共有つき）。
    const owner = as(t, 'owner')
    const before = await everything(t)
    for (const [what, path, body, who, status] of [
      ['owns documents, no recipient', `/org/members/${owner}`, {}, 'admin', 409],
      ['the last owner', `/org/members/${t.cast.orgOwner}`, {}, 'orgOwner', 409],
      ['a plain member', `/org/members/${editor}`, {}, 'member', 403],
      ['a guest (no org of their own: 404)', `/org/members/${editor}`, {}, 'guestEditor', 404],
      ['already removed', `/org/members/${t.cast.removed}`, {}, 'admin', 200],
    ] as const) {
      const res = await t.request('DELETE', path, body, as(t, who))
      expect([what, res.status]).toEqual([what, status])
    }
    expect(await everything(t)).toBe(before)
    expect(t.forgotten).toEqual([])
    expect(t.notices).toEqual([])
  })

  test('if the removal fails at its last step, no share, key or grant stays revoked', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const mine = await credentials(t, editor)
    const before = await everything(t)
    t.d1.failWhen((sql: string) => sql.startsWith('update "org_members"'))
    const res = await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'))
    expect(res.status).toBeGreaterThanOrEqual(500)
    t.d1.heal()
    expect(await everything(t)).toBe(before)
    expect(await mine.usable()).toEqual({ key: true, grant: true })
    expect(t.forgotten).toEqual([])
    expect(t.notices).toEqual([])
  })

  test('removing adds one share.changed event per document whose share was revoked (kind and "narrowed" only)', async () => {
    const t = await fixture()
    expect(SHARE_CHANGED).toBe(SHARE_CHANGED_EVENT)
    const before = await shareEvents(t)
    expect((await t.request('DELETE', `/org/members/${as(t, 'editor')}`, {}, as(t, 'admin'))).status).toBe(200)
    const added = (await shareEvents(t)).filter((e) => !before.some((b) => JSON.stringify(b) === JSON.stringify(e)))
    expect(added).toEqual(
      [
        [t.cast.doc, { subjectType: 'user', change: 'narrow' }, t.cast.admin],
        [t.cast.trashed, { subjectType: 'user', change: 'narrow' }, t.cast.admin],
      ].sort(),
    )
    // 相手の ID は入れない。
    expect(JSON.stringify(added)).not.toContain(as(t, 'editor'))
    // 番号は、文書ごとに続く（前の出来事の次）。
    const seqs = await t.db.select({ artifactId: events.artifactId, seq: events.seq }).from(events)
    for (const id of [t.cast.doc, t.cast.trashed]) {
      const mine = seqs.filter((e) => e.artifactId === id).map((e) => e.seq)
      expect(mine).toEqual(mine.map((_, i) => i + 1))
    }
  })

  test('bringing back (A): live named shares left from an older removal are revoked, audited and announced', async () => {
    const t = await fixture()
    const removed = as(t, 'removed')
    expect((await namedShares(t, removed)).map((r) => r.revokedAt)).toEqual([null, null])
    const res = await t.request('POST', '/org/members', { userId: removed, role: 'member' }, as(t, 'admin'))
    expect(res.body).toMatchObject({ restored: true, sharesRevoked: 2 })
    for (const row of await namedShares(t, removed))
      expect(row).toMatchObject({ revokedAt: NOW, revokedBy: t.cast.admin })
    const revokes = (await t.audits()).filter((r) => r.action === 'share.revoke')
    expect(revokes.map((r) => r.detail)).toEqual([
      { subjectType: 'user', role: 'editor', reason: ORG_AUDIT.restore },
      { subjectType: 'user', role: 'editor', reason: ORG_AUDIT.restore },
    ])
    expect((await shareEvents(t)).length).toBe(2)
    expect([...t.notices].sort()).toEqual([t.cast.doc, t.cast.trashed].sort())
    // 戻った後、前の編集の共有では編集できない。
    expect((await authorize(t.db, session(removed), t.cast.doc, 'content.edit', NOW)).ok).toBe(false)
  })

  test('bringing back (B), one org per deployment: keys and agents made while removed do not work after coming back', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    expect((await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'))).status).toBe(200)
    // 外されている間に、本人が新しく作った（発行・同意そのものは止めない）。
    const madeWhileRemoved = await credentials(t, editor)
    expect(await madeWhileRemoved.usable()).toEqual({ key: true, grant: true })
    const back = await t.request('POST', '/org/members', { userId: editor, role: 'member' }, as(t, 'admin'))
    expect(back.body).toMatchObject({ restored: true, keysRevoked: 1, grantsRevoked: 1 })
    expect(await madeWhileRemoved.usable()).toEqual({ key: false, grant: false })
    expect(t.forgotten).toEqual([{ grantIds: [madeWhileRemoved.grant], userId: editor }])
    const reasons = (await t.audits())
      .filter((r) => r.action === 'api_key.revoke' || r.action === 'oauth_grant.revoke')
      .map((r) => [r.action, r.actorUserId, r.detail])
      .sort()
    expect(reasons).toEqual(
      [
        ['api_key.revoke', t.cast.admin, { reason: ORG_AUDIT.restore }],
        ['oauth_grant.revoke', t.cast.admin, { reason: ORG_AUDIT.restore }],
      ].sort(),
    )
  })

  test('bringing back, an org per person (cloud): keys and grants stay as they are', async () => {
    const t = await fixture()
    const editor = as(t, 'editor')
    const admin = cloud(as(t, 'admin'))
    expect((await t.request('DELETE', `/org/members/${editor}`, {}, as(t, 'admin'), admin)).status).toBe(200)
    const mine = await credentials(t, editor)
    const rowsBefore = JSON.stringify([await t.db.select().from(apiKeys), await t.db.select().from(oauthGrants)])
    const back = await t.request('POST', '/org/members', { userId: editor, role: 'member' }, as(t, 'admin'), admin)
    expect(back.body).toMatchObject({ restored: true, keysRevoked: 0, grantsRevoked: 0 })
    expect(JSON.stringify([await t.db.select().from(apiKeys), await t.db.select().from(oauthGrants)])).toBe(rowsBefore)
    expect(await mine.usable()).toEqual({ key: true, grant: true })
    expect(t.forgotten).toEqual([])
  })

  test('a refused bring-back revokes nothing and adds no audit row or event', async () => {
    const t = await fixture()
    const removed = as(t, 'removed')
    await credentials(t, removed)
    const before = await everything(t)
    for (const [who, person] of [
      ['member', undefined],
      ['admin', undefined],
    ] as const) {
      const body = who === 'admin' ? { userId: removed, role: 'owner' } : { userId: removed, role: 'member' }
      const res = await t.request('POST', '/org/members', body, as(t, who), person)
      expect([who, res.status]).toEqual([who, 403])
    }
    expect(await everything(t)).toBe(before)
    expect(t.forgotten).toEqual([])
    expect(t.notices).toEqual([])
  })

  test('admins get the number of named shares a removal would revoke (the N in the dialog); members do not', async () => {
    const t = await fixture()
    const admin = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
    const count = (id: string) => admin.body.items.find((m: Loose) => m.userId === id)?.namedShareCount
    expect(count(t.cast.editor)).toBe(2)
    expect(count(t.cast.guestEditor)).toBe(2)
    expect(count(t.cast.member)).toBe(0)
    // 取り消した共有は数えない。
    await t.db.update(shares).set({ revokedAt: NOW }).where(eq(shares.artifactId, t.cast.trashed))
    const again = await t.request('GET', '/org/members', undefined, as(t, 'admin'))
    expect(again.body.items.find((m: Loose) => m.userId === t.cast.editor)?.namedShareCount).toBe(1)
    const member = await t.request('GET', '/org/members', undefined, as(t, 'member'))
    expect(JSON.stringify(member.body)).not.toContain('namedShareCount')
    expect('removeRevokesCredentials' in member.body).toBe(false)
  })
})

// SPEC_open_abuse_v01 の TU-2（9.2 の未確認）: チームの組織の、ただ1人の owner を運営が無効にしたとき、ほかのメンバーに何が起きるか。
// 無効は users.is_active = 0 だけ（所属の行は変えない）。結果を報告に書くため、今の動きをそのまま確かめる。
describe('TU-2: the only owner of a team org is disabled by the operators', () => {
  test('members keep working; admins still manage; nobody can become owner; nobody can demote or remove the disabled owner (TU-2b)', async () => {
    const t = await fixture()
    await t.db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, t.cast.orgOwner))
    // メンバーと管理者は、今までどおり組織を開ける。管理者は設定を変えられる。
    expect((await t.request('GET', '/org', undefined, as(t, 'member'))).status).toBe(200)
    const admin = await t.request('GET', '/org', undefined, as(t, 'admin'))
    expect(admin.body).toMatchObject({ role: 'admin', canManage: true })
    expect((await t.request('PATCH', '/org', { externalSharingEnabled: false }, as(t, 'admin'))).status).toBe(200)
    // 持ち主のアーティファクトも、共有された人・メンバーは今までどおり読める（持ち主が無効でも、判定は変わらない）。
    expect(await authorize(t.db, session(t.cast.editor), t.cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true })
    // だれも owner になれない（owner に上げられるのは、生きている owner だけ）。
    const promote = await t.request('POST', '/org/members', { userId: t.cast.member, role: 'owner' }, as(t, 'admin'))
    expect(promote.status).toBeGreaterThanOrEqual(400)
    expect((await t.roleOf(t.cast.member)).role).toBe('member')
    // TU-2b: ほかに生きている owner が居ないので、無効の owner を下げる・外すのは断る（owner の居ない組織を作らない）。
    const before = await t.snapshot()
    const demote = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'member' }, as(t, 'admin'))
    expect([demote.status, demote.body.error]).toEqual([409, 'last_owner'])
    const remove = await t.request('DELETE', `/org/members/${t.cast.orgOwner}`, { transferTo: t.cast.admin }, as(t, 'admin'))
    expect([remove.status, remove.body.error]).toEqual([409, 'last_owner'])
    const guest = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'guest' }, as(t, 'admin'))
    expect(guest.status).toBe(409)
    expect(await t.snapshot()).toBe(before)
    expect((await t.roleOf(t.cast.orgOwner)).role).toBe('owner')
  })

  test('TU-2b: with another live owner, an admin can still demote or remove the disabled owner', async () => {
    const t = await fixture()
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.member)))
    await t.db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, t.cast.orgOwner))
    const demote = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'member' }, as(t, 'admin'))
    expect(demote.status).toBe(200)
    expect((await t.roleOf(t.cast.orgOwner)).role).toBe('member')
  })

  test('TU-2b: the only live owner still cannot step down (unchanged), and a second disabled owner does not count', async () => {
    const t = await fixture()
    // 2人目の owner が居ても、無効なら数えない。
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.member)))
    await t.db.update(users).set({ isActive: false }).where(eq(users.id, t.cast.member))
    const res = await t.request('POST', '/org/members', { userId: t.cast.orgOwner, role: 'admin' }, as(t, 'orgOwner'))
    expect([res.status, res.body.error]).toEqual([409, 'last_owner'])
    // 無効の2人目の owner は、生きている owner（orgOwner）が下げられる。
    const down = await t.request('POST', '/org/members', { userId: t.cast.member, role: 'member' }, as(t, 'orgOwner'))
    expect(down.status).toBe(200)
  })

  test('when the disabled owner is restored without being demoted, they are the owner again', async () => {
    const t = await fixture()
    await t.db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, t.cast.orgOwner))
    await t.db.update(users).set({ isActive: true, deactivatedAt: null }).where(eq(users.id, t.cast.orgOwner))
    expect((await t.request('GET', '/org', undefined, as(t, 'orgOwner'))).body).toMatchObject({ role: 'owner' })
  })
})
