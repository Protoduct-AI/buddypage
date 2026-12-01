// 持ち主を渡す・自分で抜ける（routes/orgs.ts の TK-1d）のテスト。SPEC v08 の 7.6 の TK-1 の行と、2f 章 F6。
//
// 土台は orgs.test.ts と同じ: 本物の判定（authz）を、batch を1つの取引として流す D1 の写し（test/api-key-kit.ts の
// makeD1）の上で動かす。「誰か」は、ログインの門を通った後の値として入れる。部屋への知らせは deps で受け取る。
//
// 見ること（TK-1 の判定）:
//   - 渡す: owner だけ・人だけ・チームの組織だけ。相手は生きているメンバーか管理者。1つの取引で、相手が owner に、自分が
//     管理者（かメンバー）になる。owner がいなくなることは無い。監査の記録に残る。断ったときは何も変えない。
//   - 抜ける: 最後の owner は抜けられない。持ち物があれば移す先が要る。抜けると、その組織での権限が全部止まる
//     （判定・部屋の聞き直し・API キー）。指名の共有は、その組織の分だけ取り消す。キーは取り消さない（ほかの組織で効く）。
//   - セルフホスト（Access）は道ごと 404。人ごとの組織は 409。消した組織は 404。

import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { authorize, roomAccess } from '../authz'
import { onError } from '../db/client'
import { changeMembership } from '../db/members'
import { actorOf } from '../db/actor'
import { apiKeys, artifacts, auditLog, orgMembers, orgs, shares } from '../db/schema'
import { seedApiKey, seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { writeFreeze } from '../middleware/write-freeze'
import { makeD1 } from '../test/api-key-kit'
import { LOGIN_PROVIDERS } from '../login-providers'
import type { AppEnv, LoginProvider, Person } from '../types'
import { ORG_AUDIT, membershipAuditStatements } from './org'
import { ORGS_AUDIT, type OrgsRouteDeps, createOrgsRoutes } from './orgs'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as Exclude<LoginProvider, 'access'>
const cloud = (userId: string): Person => ({ via: 'session', userId, loginProvider: CLOUD })
const selfHost = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })
const SCOPES = ['artifacts:read', 'artifacts:write'] as const

async function fixture(o: { provider?: string } = {}) {
  const d1 = makeD1()
  const db = d1.db
  let clock = NOW
  const notified: string[] = []
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: o.provider ?? CLOUD,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  const deps: OrgsRouteDeps = {
    now: () => clock++,
    teams: () => ({ mayCreate: async () => true }),
    syncEmail: async () => ({ ok: true, skipped: false, email: null }),
    notifyRoom: async (_env, artifactId) => {
      notified.push(artifactId)
      return { delivered: true } as Loose
    },
  }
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
  app.route('/api', createOrgsRoutes(deps))
  let n = 0
  const request = async (method: string, path: string, body: unknown, person: Person) => {
    const key = `p${++n}`
    people.set(key, person)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': key, 'content-type': 'application/json' },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      env,
    )
    return { status: res.status, body: (await res.json()) as Loose }
  }
  /** クラウド版の人（と、その人ごとの組織）。 */
  const person = async (active = true) => {
    const userId = await seedUser(db, { loginProvider: CLOUD, isActive: active })
    const personalOrgId = await seedOrg(db, { kind: 'personal', personalOwnerId: userId, name: 'Personal' })
    await seedMember(db, personalOrgId, userId, 'owner')
    return { userId, personalOrgId }
  }
  /** チームの組織: owner・admin・member・guest・外された人・無効な人・組織の外の人。 */
  const team = async () => {
    const owner = await person()
    const admin = await person()
    const member = await person()
    const member2 = await person()
    const guest = await person()
    const removed = await person()
    const inactive = await person(false)
    const outsider = await person()
    const orgId = await seedOrg(db, { kind: 'team', name: 'Team', createdBy: owner.userId })
    await seedMember(db, orgId, owner.userId, 'owner')
    await seedMember(db, orgId, admin.userId, 'admin')
    await seedMember(db, orgId, member.userId, 'member')
    await seedMember(db, orgId, member2.userId, 'member')
    await seedMember(db, orgId, guest.userId, 'guest')
    await seedMember(db, orgId, removed.userId, 'member')
    await db
      .update(orgMembers)
      .set({ removedAt: NOW - 1 })
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, removed.userId)))
    await seedMember(db, orgId, inactive.userId, 'member')
    return { orgId, owner, admin, member, member2, guest, removed, inactive, outsider }
  }
  const roleIn = async (orgId: string, userId: string) => {
    const [row] = await db
      .select({ role: orgMembers.role, removedAt: orgMembers.removedAt })
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
    return row ? (row.removedAt === null ? row.role : `removed:${row.role}`) : null
  }
  const liveOwners = async (orgId: string) =>
    (
      await db
        .select()
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.role, 'owner')))
    ).filter((row) => row.removedAt === null).length
  const audits = async (orgId: string) =>
    (await db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).map((row) => ({
      action: row.action,
      actor: row.actorUserId,
      target: row.targetId,
      detail: typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail,
    }))
  const snapshot = async () =>
    JSON.stringify([
      await db.select().from(orgs),
      await db.select().from(orgMembers),
      await db.select().from(auditLog),
      await db.select().from(artifacts),
      await db.select().from(shares),
      await db.select().from(apiKeys),
    ])
  const keyOf = async (userId: string): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes: SCOPES,
    credentialId: await seedApiKey(db, { userId, scopes: [...SCOPES], createdAt: NOW }),
  })
  return { db, env, notified, request, person, team, roleIn, liveOwners, audits, snapshot, keyOf }
}

type Fixture = Awaited<ReturnType<typeof fixture>>
type Team = Awaited<ReturnType<Fixture['team']>>

const handOver = (t: Fixture, orgId: string, by: Person, body: unknown) =>
  t.request('POST', `/orgs/${orgId}/owner`, body, by)
const leave = (t: Fixture, orgId: string, by: Person, body: unknown = {}) =>
  t.request('POST', `/orgs/${orgId}/leave`, body, by)

// ---------------------------------------------------------------------------------------------

describe('TK-1d: hand the organization over (POST /api/orgs/:orgId/owner)', () => {
  test('the owner makes a member the owner and becomes an admin, in one step, audited', async () => {
    const t = await fixture()
    const x = await t.team()
    const res = await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.member.userId })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ orgId: x.orgId, owner: x.member.userId, role: 'admin' })
    expect(await t.roleIn(x.orgId, x.member.userId)).toBe('owner')
    expect(await t.roleIn(x.orgId, x.owner.userId)).toBe('admin')
    expect(await t.liveOwners(x.orgId)).toBe(1)
    const rows = (await t.audits(x.orgId)).filter((a) => a.action === ORGS_AUDIT.transfer)
    expect(rows).toEqual([
      {
        action: 'org.owner.transfer',
        actor: x.owner.userId,
        target: x.member.userId,
        detail: { from: x.owner.userId, to: x.member.userId, previousRole: 'member', keptAs: 'admin' },
      },
    ])
  })

  test('keepAs "member" and an admin as the receiver; the new owner can hand it back', async () => {
    const t = await fixture()
    const x = await t.team()
    expect(
      (await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.admin.userId, keepAs: 'member' })).status,
    ).toBe(200)
    expect(await t.roleIn(x.orgId, x.admin.userId)).toBe('owner')
    expect(await t.roleIn(x.orgId, x.owner.userId)).toBe('member')
    // 前の owner は、もう渡せない。
    const again = await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.member.userId })
    expect(again.status).toBe(403)
    // 新しい owner は渡せる。
    expect((await handOver(t, x.orgId, cloud(x.admin.userId), { userId: x.owner.userId })).status).toBe(200)
    expect(await t.roleIn(x.orgId, x.owner.userId)).toBe('owner')
    expect(await t.liveOwners(x.orgId)).toBe(1)
  })

  test('only an owner, signed in: admins, members, guests, outsiders and agents change nothing', async () => {
    const t = await fixture()
    const x = await t.team()
    const before = await t.snapshot()
    const tries: [Person, number][] = [
      [cloud(x.admin.userId), 403],
      [cloud(x.member.userId), 403],
      [cloud(x.guest.userId), 0],
      [cloud(x.removed.userId), 0],
      [cloud(x.outsider.userId), 0],
      [await t.keyOf(x.owner.userId), 403],
    ]
    for (const [who, status] of tries) {
      const res = await handOver(t, x.orgId, who, { userId: x.member.userId })
      if (status) expect(res.status).toBe(status)
      else expect([403, 404]).toContain(res.status)
    }
    const agent = await handOver(t, x.orgId, await t.keyOf(x.owner.userId), { userId: x.member.userId })
    expect(agent.body.error).toBe('session_required')
    // 鍵を足した分だけ違う（api_keys）。組織・所属・監査は同じ。
    expect(JSON.parse(await t.snapshot()).slice(0, 5)).toEqual(JSON.parse(before).slice(0, 5))
  })

  test('the receiver must be a live member or admin of this organization', async () => {
    const t = await fixture()
    const x = await t.team()
    const other = await t.team()
    const before = await t.snapshot()
    for (const userId of [
      x.guest.userId,
      x.removed.userId,
      x.inactive.userId,
      x.outsider.userId,
      other.member.userId,
      x.owner.userId,
      'nobody',
    ]) {
      const res = await handOver(t, x.orgId, cloud(x.owner.userId), { userId })
      expect([userId, res.status, res.body.error]).toEqual([userId, 422, 'recipient_not_eligible'])
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('another owner is not a receiver (already the owner); bad bodies are refused', async () => {
    const t = await fixture()
    const x = await t.team()
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, x.orgId), eq(orgMembers.userId, x.admin.userId)))
    const before = await t.snapshot()
    expect((await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.admin.userId })).status).toBe(422)
    for (const body of [
      {},
      { userId: 5 },
      { userId: x.member.userId, keepAs: 'owner' },
      { userId: x.member.userId, keepAs: 'guest' },
      { userId: x.member.userId, extra: 1 },
      '[]',
    ]) {
      const res = await handOver(t, x.orgId, cloud(x.owner.userId), body)
      expect(res.status).toBe(422)
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('personal organizations, deleted organizations and self-hosting are refused', async () => {
    const t = await fixture()
    const x = await t.team()
    const personal = await handOver(t, x.owner.personalOrgId, cloud(x.owner.userId), { userId: x.member.userId })
    expect([personal.status, personal.body.error]).toEqual([409, 'not_team_org'])
    // 消した組織（所属の行が残ったまま。実際の消す道では外れるが、念のため）。
    await t.db.update(orgs).set({ deletedAt: NOW }).where(eq(orgs.id, x.orgId))
    const before = await t.snapshot()
    expect((await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.member.userId })).status).toBe(404)
    expect((await leave(t, x.orgId, cloud(x.member.userId))).status).toBe(404)
    expect((await t.request('GET', `/orgs/${x.orgId}/leave`, undefined, cloud(x.member.userId))).status).toBe(404)
    expect(await t.snapshot()).toBe(before)

    const s = await fixture({ provider: 'access' })
    const owner = await seedUser(s.db, { loginProvider: 'access' })
    const member = await seedUser(s.db, { loginProvider: 'access' })
    const instance = await seedOrg(s.db, { kind: 'instance', name: 'Instance' })
    await seedMember(s.db, instance, owner, 'owner')
    await seedMember(s.db, instance, member, 'member')
    const sBefore = await s.snapshot()
    expect((await handOver(s, instance, selfHost(owner), { userId: member })).status).toBe(404)
    expect((await leave(s, instance, selfHost(member))).status).toBe(404)
    expect((await s.request('GET', `/orgs/${instance}/leave`, undefined, selfHost(member))).status).toBe(404)
    expect(await s.snapshot()).toBe(sBefore)
  })
})

describe('TK-1d: leave an organization (POST /api/orgs/:orgId/leave)', () => {
  /** チームの文書（組織の全員あて・指名で member に・指名で member にほかの組織）と、member の鍵。 */
  async function withDocs(t: Fixture, x: Team) {
    const everyone = await seedArtifact(t.db, { orgId: x.orgId, ownerId: x.owner.userId })
    await seedShare(t.db, { artifactId: everyone, createdBy: x.owner.userId, orgId: x.orgId, role: 'editor' })
    const named = await seedArtifact(t.db, { orgId: x.orgId, ownerId: x.owner.userId })
    await seedShare(t.db, { artifactId: named, createdBy: x.owner.userId, userId: x.member.userId, role: 'editor' })
    // ほかの組織（owner の人ごとの組織）から member への指名の共有（member はそこのゲスト）。
    const elsewhere = await seedArtifact(t.db, { orgId: x.owner.personalOrgId, ownerId: x.owner.userId })
    await seedMember(t.db, x.owner.personalOrgId, x.member.userId, 'guest')
    await seedShare(t.db, { artifactId: elsewhere, createdBy: x.owner.userId, userId: x.member.userId })
    const mine = await seedArtifact(t.db, { orgId: x.member.personalOrgId, ownerId: x.member.userId })
    const key = await t.keyOf(x.member.userId)
    return { everyone, named, elsewhere, mine, key }
  }

  test('a member leaves: membership ends, every way into that organization stops, other organizations keep working', async () => {
    const t = await fixture()
    const x = await t.team()
    const d = await withDocs(t, x)
    const me = cloud(x.member.userId)
    // 前: 組織の全員あて・指名の両方を、人も鍵も読める。
    for (const who of [me, d.key]) {
      expect((await authorize(t.db, who, d.everyone, 'artifact.read', NOW)).ok).toBe(true)
      expect((await authorize(t.db, who, d.named, 'artifact.read', NOW)).ok).toBe(true)
    }
    const preview = await t.request('GET', `/orgs/${x.orgId}/leave`, undefined, me)
    expect(preview.body).toEqual({ orgId: x.orgId, role: 'member', owned: 0, sharesRevoked: 1, lastOwner: false })

    const res = await leave(t, x.orgId, me)
    expect([res.status, res.body]).toEqual([200, { orgId: x.orgId, left: true, moved: 0, sharesRevoked: 1 }])
    expect(await t.roleIn(x.orgId, x.member.userId)).toBe('removed:member')
    // 判定: 人も鍵も、その組織のものは何も開けない（組織の全員あても、指名も）。部屋の聞き直しでも出ない。
    for (const who of [me, d.key]) {
      for (const id of [d.everyone, d.named]) {
        expect((await authorize(t.db, who, id, 'artifact.read', NOW + 10)).ok).toBe(false)
      }
    }
    for (const id of [d.everyone, d.named]) {
      expect((await roomAccess(t.db, id, [x.member.userId], NOW + 10)).has(x.member.userId)).toBe(false)
    }
    // 指名の共有は、その組織の分だけ取り消した。ほかの組織の共有と、鍵は生きている（人に結びつく。v03）。
    const live = (await t.db.select().from(shares).where(eq(shares.subjectId, x.member.userId))).filter(
      (s) => s.revokedAt === null,
    )
    expect(live.map((s) => s.artifactId)).toEqual([d.elsewhere])
    expect((await t.db.select().from(apiKeys).where(eq(apiKeys.userId, x.member.userId)))[0].revokedAt).toBeNull()
    for (const id of [d.elsewhere, d.mine]) {
      expect((await authorize(t.db, d.key, id, 'artifact.read', NOW + 10)).ok).toBe(true)
    }
    // 部屋: 共有を取り消した文書に知らせた。組織の全員あての文書は、部屋の30秒の聞き直しで止まる（上で判定を確かめた）。
    expect(t.notified).toEqual([d.named])
    // 監査: 共有ごとの取り消しと、抜けた1行（した人＝本人）。
    const rows = await t.audits(x.orgId)
    expect(rows.filter((r) => r.action === 'share.revoke').map((r) => r.detail.reason)).toEqual(['org.member.leave'])
    expect(rows.filter((r) => r.action === ORG_AUDIT.leave)).toEqual([
      {
        action: 'org.member.leave',
        actor: x.member.userId,
        target: x.member.userId,
        detail: { moved: 0, to: null, sharesRevoked: 1 },
      },
    ])
    // もう一度は、所属が無いので 403/404（何も書かない）。
    const before = await t.snapshot()
    expect([403, 404]).toContain((await leave(t, x.orgId, me)).status)
    expect(await t.snapshot()).toBe(before)
  })

  test('the only owner cannot leave; after handing over, the old owner can', async () => {
    const t = await fixture()
    const x = await t.team()
    const before = await t.snapshot()
    const preview = await t.request('GET', `/orgs/${x.orgId}/leave`, undefined, cloud(x.owner.userId))
    expect(preview.body.lastOwner).toBe(true)
    const res = await leave(t, x.orgId, cloud(x.owner.userId))
    expect([res.status, res.body.error]).toEqual([409, 'last_owner'])
    expect(await t.snapshot()).toBe(before)

    expect((await handOver(t, x.orgId, cloud(x.owner.userId), { userId: x.admin.userId })).status).toBe(200)
    expect((await leave(t, x.orgId, cloud(x.owner.userId))).status).toBe(200)
    expect(await t.roleIn(x.orgId, x.owner.userId)).toBe('removed:admin')
    expect(await t.liveOwners(x.orgId)).toBe(1)
  })

  test('an owner with another live owner can leave; an inactive co-owner does not count', async () => {
    const t = await fixture()
    const x = await t.team()
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, x.orgId), eq(orgMembers.userId, x.inactive.userId)))
    expect((await leave(t, x.orgId, cloud(x.owner.userId))).body.error).toBe('last_owner')
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, x.orgId), eq(orgMembers.userId, x.admin.userId)))
    expect((await leave(t, x.orgId, cloud(x.owner.userId))).status).toBe(200)
    expect(await t.liveOwners(x.orgId)).toBe(2)
  })

  test('owned items need a receiver: refused without one, moved in the same step with one', async () => {
    const t = await fixture()
    const x = await t.team()
    const a = await seedArtifact(t.db, { orgId: x.orgId, ownerId: x.member.userId })
    const b = await seedArtifact(t.db, { orgId: x.orgId, ownerId: x.member.userId, deletedAt: NOW - 5 })
    const me = cloud(x.member.userId)
    expect((await t.request('GET', `/orgs/${x.orgId}/leave`, undefined, me)).body.owned).toBe(2)
    const before = await t.snapshot()
    const bare = await leave(t, x.orgId, me)
    expect([bare.status, bare.body.error, bare.body.owned]).toEqual([409, 'transfer_required', 2])
    for (const to of [x.guest.userId, x.removed.userId, x.inactive.userId, x.outsider.userId, x.member.userId]) {
      const res = await leave(t, x.orgId, me, { transferTo: to })
      expect([to, res.status]).toEqual([to, 422])
    }
    expect((await leave(t, x.orgId, me, { transferTo: 7 })).status).toBe(422)
    expect((await leave(t, x.orgId, me, { other: 1 })).status).toBe(422)
    expect(await t.snapshot()).toBe(before)

    const res = await leave(t, x.orgId, me, { transferTo: x.member2.userId })
    expect([res.status, res.body.moved]).toEqual([200, 2])
    const owners = await t.db.select({ id: artifacts.id, ownerId: artifacts.ownerId }).from(artifacts)
    expect(owners.filter((r) => r.id === a || r.id === b).map((r) => r.ownerId)).toEqual([
      x.member2.userId,
      x.member2.userId,
    ])
    expect(t.notified.sort()).toEqual([a, b].sort())
    const moved = (await t.audits(x.orgId)).filter((r) => r.action === ORG_AUDIT.transfer)
    expect(moved.map((r) => r.detail.reason)).toEqual(['org.member.leave', 'org.member.leave'])
  })

  test('guests, outsiders, agents and personal organizations cannot use it', async () => {
    const t = await fixture()
    const x = await t.team()
    const before = await t.snapshot()
    for (const who of [cloud(x.guest.userId), cloud(x.outsider.userId), cloud(x.removed.userId)]) {
      expect([403, 404]).toContain((await leave(t, x.orgId, who)).status)
      expect([403, 404]).toContain((await t.request('GET', `/orgs/${x.orgId}/leave`, undefined, who)).status)
    }
    expect(await t.snapshot()).toBe(before)
    const key = await t.keyOf(x.member.userId)
    const agent = await leave(t, x.orgId, key)
    expect([agent.status, agent.body.error]).toEqual([403, 'session_required'])
    expect(await t.roleIn(x.orgId, x.member.userId)).toBe('member')
    const personal = await leave(t, x.member.personalOrgId, cloud(x.member.userId))
    expect([personal.status, personal.body.error]).toEqual([409, 'not_team_org'])
  })

  test('changeMembership: a self-leave must be by the person themself, and only to remove', async () => {
    const t = await fixture()
    const x = await t.team()
    const before = await t.snapshot()
    for (const input of [
      { userId: x.member.userId, actor: actorOf(cloud(x.owner.userId)), change: 'remove' as const },
      { userId: x.member.userId, actor: actorOf(cloud(x.member.userId)), change: 'guest' as const },
    ]) {
      const full = { orgId: x.orgId, transferTo: null, selfLeave: true, liveTeamOnly: true, now: NOW, ...input }
      const res = await changeMembership(t.db, full, (audit) => membershipAuditStatements(t.db, full, audit))
      expect(res).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
    }
    // `liveTeamOnly`: 人ごとの組織では、管理者が外す形でも動かない。
    await seedMember(t.db, x.owner.personalOrgId, x.member.userId, 'member')
    const personal = {
      orgId: x.owner.personalOrgId,
      userId: x.member.userId,
      change: 'remove' as const,
      transferTo: null,
      actor: actorOf(cloud(x.member.userId)),
      selfLeave: true,
      liveTeamOnly: true,
      now: NOW,
    }
    const res = await changeMembership(t.db, personal, (audit) => membershipAuditStatements(t.db, personal, audit))
    expect(res).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
    expect(JSON.parse(await t.snapshot()).slice(0, 1)).toEqual(JSON.parse(before).slice(0, 1))
  })
})
