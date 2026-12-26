// チームの組織の経路（routes/orgs.ts。TK-1a）のテスト。SPEC v08 の 7.6 の TK-1a〜1d の行と、2f 章「TK-1 の決め」7。
//
// 土台: 本物の判定（authz）を、batch を1つの取引として流す D1 の写し（test/api-key-kit.ts の makeD1）の上で動かす。
// 「誰か」は、ログインの門を通った後の値として入れる。差し込み口（作れる人）とメールの聞き直しは、deps で差し替える。

import { describe, expect, test } from 'bun:test'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { authorizeOrg } from '../authz'
import { onError } from '../db/client'
import { auditLog, invitations, mailOutbox, orgMembers, orgs, projectInvitations, users } from '../db/schema'
import { seedApiKey, seedArtifact, seedFolder, seedMember, seedOrg, seedProject, seedUser } from '../db/seed'
import { writeFreeze } from '../middleware/write-freeze'
import { makeD1 } from '../test/api-key-kit'
import type { BillingSlot, TeamOrgSlot } from '../slots'
import { LOGIN_PROVIDERS } from '../login-providers'
import type { AppEnv, LoginProvider, Person } from '../types'
import { pickOrgId } from './org'
import {
  MAX_ORG_NAME_CHARS,
  MAX_OWNED_TEAM_ORGS,
  ORGS_AUDIT,
  type OrgsRouteDeps,
  createOrgsRoutes,
  parseOrgName,
  teamsOpen,
} from './orgs'

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

/** 差し込み口で入る、クラウド版のログインの値（本体のコードに、その名前を書かない。scripts/oss-boundary.ts）。 */
const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as Exclude<LoginProvider, 'access'>
const cloud = (userId: string): Person => ({ via: 'session', userId, loginProvider: CLOUD })
const selfHost = (userId: string): Person => ({ via: 'session', userId, loginProvider: 'access' })
const SCOPES = ['artifacts:read', 'artifacts:write'] as const

const allowAll: TeamOrgSlot = { mayCreate: async () => true }

async function fixture(
  o: { teams?: TeamOrgSlot | null; syncOk?: boolean; provider?: string; billing?: BillingSlot | null } = {},
) {
  const d1 = makeD1()
  const db = d1.db
  let clock = NOW
  const synced: string[] = []
  const slot = { current: o.teams === undefined ? allowAll : o.teams }
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: o.provider ?? CLOUD,
    WRITE_FREEZE: '0',
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  const deps: OrgsRouteDeps = {
    // 書くたびに 1 ミリ秒進める（同じ時刻の印で、別の要求の行を取り違えないことも見る）。
    now: () => clock++,
    teams: () => slot.current,
    billing: () => o.billing ?? null,
    syncEmail: async (_env, _db, userId) => {
      synced.push(userId)
      return o.syncOk === false ? { ok: false } : { ok: true, skipped: false, email: null }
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
  /** クラウド版の人と、その人ごとの組織。 */
  const cloudUser = async (email: string | null = null) => {
    const userId = await seedUser(db, { loginProvider: CLOUD, email })
    const orgId = await seedOrg(db, { kind: 'personal', personalOwnerId: userId, name: 'Personal' })
    await seedMember(db, orgId, userId, 'owner')
    return { userId, personalOrgId: orgId }
  }
  const snapshot = async () =>
    JSON.stringify([
      await db.select().from(orgs),
      await db.select().from(orgMembers),
      await db.select().from(auditLog),
      await db.select().from(invitations),
    ])
  /** 生きている API キーで来たエージェント（判定が鍵を通す）。 */
  const keyOf = async (userId: string): Promise<Person> => ({
    via: 'api_key',
    userId,
    scopes: SCOPES,
    credentialId: await seedApiKey(db, { userId, scopes: [...SCOPES], createdAt: NOW }),
  })
  return { db, env, slot, synced, request, cloudUser, snapshot, keyOf }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

const create = (t: Fixture, person: Person, name = 'Team A') => t.request('POST', '/orgs', { name }, person)

// ---------------------------------------------------------------------------------------------

describe('TK-1a: self-hosted (Access, one organization) keeps the routes closed', () => {
  test('all four routes answer 404 and write nothing, even with an allowing slot (people and agents)', async () => {
    const t = await fixture({ provider: 'access' })
    const owner = await seedUser(t.db, { loginProvider: 'access' })
    const instance = await seedOrg(t.db, { kind: 'instance', name: 'Instance' })
    await seedMember(t.db, instance, owner, 'owner')
    const before = await t.snapshot()
    for (const [method, path, body] of [
      ['GET', '/orgs', undefined],
      ['POST', '/orgs', { name: 'Team' }],
      ['PATCH', `/orgs/${instance}`, { name: 'Renamed' }],
      ['DELETE', `/orgs/${instance}`, undefined],
    ] as const) {
      for (const person of [selfHost(owner), await t.keyOf(owner)]) {
        const res = await t.request(method, path, body, person)
        expect([method, res.status]).toEqual([method, 404])
        expect(res.body.error).toBe('not_found')
      }
    }
    expect(await t.snapshot()).toBe(before)
  })
})

describe('TK-1a: which deployments open the routes', () => {
  test('teamsOpen: only a known non-Access LOGIN_PROVIDER; a session must come from that same provider', () => {
    expect(teamsOpen({ LOGIN_PROVIDER: CLOUD }, cloud('u'))).toBe(true)
    expect(
      teamsOpen({ LOGIN_PROVIDER: CLOUD }, { via: 'api_key', userId: 'u', scopes: SCOPES, credentialId: 'k' }),
    ).toBe(true)
    expect(teamsOpen({ LOGIN_PROVIDER: CLOUD }, selfHost('u'))).toBe(false)
    for (const provider of ['access', CLOUD.toUpperCase(), ` ${CLOUD}`, '', undefined, 1]) {
      expect(teamsOpen({ LOGIN_PROVIDER: provider }, cloud('u'))).toBe(false)
      expect(
        teamsOpen({ LOGIN_PROVIDER: provider }, { via: 'api_key', userId: 'u', scopes: SCOPES, credentialId: 'k' }),
      ).toBe(false)
    }
  })

  test('an unknown LOGIN_PROVIDER closes all four routes', async () => {
    const t = await fixture({ provider: 'nope' })
    const me = await t.cloudUser()
    expect((await t.request('GET', '/orgs', undefined, cloud(me.userId))).status).toBe(404)
    expect((await create(t, cloud(me.userId))).status).toBe(404)
  })
})

describe('TK-1a: who may create a team organization (cloud)', () => {
  test('no slot installed: nobody may create (closed side)', async () => {
    const t = await fixture({ teams: null })
    const me = await t.cloudUser()
    const before = await t.snapshot()
    const res = await create(t, cloud(me.userId))
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('team_org_not_allowed')
    expect(await t.snapshot()).toBe(before)
  })

  test('the slot says no, or answers something other than true: refused, nothing written', async () => {
    for (const answer of [false, 'yes', 1, null, undefined, { ok: true }]) {
      const t = await fixture({ teams: { mayCreate: async () => answer as never } })
      const me = await t.cloudUser()
      const before = await t.snapshot()
      const res = await create(t, cloud(me.userId))
      expect(res.status).toBe(403)
      expect(res.body.error).toBe('team_org_not_allowed')
      expect(await t.snapshot()).toBe(before)
    }
  })

  test('the slot throws: 503, nothing written', async () => {
    const t = await fixture({
      teams: {
        mayCreate: async () => {
          throw new Error('config unreadable')
        },
      },
    })
    const me = await t.cloudUser()
    const before = await t.snapshot()
    const res = await create(t, cloud(me.userId))
    expect(res.status).toBe(503)
    expect(res.body.error).toBe('team_org_check_unavailable')
    expect(await t.snapshot()).toBe(before)
  })

  test('the email is re-checked with the login provider only when the slot asks, and once', async () => {
    const seen: (string | null)[] = []
    const t = await fixture({
      teams: {
        mayCreate: async ({ email }) => {
          seen.push(await email())
          seen.push(await email())
          return true
        },
      },
    })
    const me = await t.cloudUser('Boss@Example.com')
    expect((await create(t, cloud(me.userId))).status).toBe(201)
    expect(seen).toEqual(['boss@example.com', 'boss@example.com'])
    expect(t.synced).toEqual([me.userId])

    // 聞かない差し込みなら、提供元に聞かない。
    const quiet = await fixture()
    const other = await quiet.cloudUser('x@example.com')
    expect((await create(quiet, cloud(other.userId))).status).toBe(201)
    expect(quiet.synced).toEqual([])
  })

  test('the provider cannot be asked: the slot sees a throw, the answer is 503', async () => {
    const t = await fixture({ syncOk: false, teams: { mayCreate: async ({ email }) => (await email()) !== null } })
    const me = await t.cloudUser('a@example.com')
    const res = await create(t, cloud(me.userId))
    expect(res.status).toBe(503)
    expect(await t.db.select().from(orgs).where(eq(orgs.kind, 'team'))).toEqual([])
  })

  test('agents (API key) cannot create; a disabled person cannot create', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const res = await create(t, await t.keyOf(me.userId))
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('session_required')

    await t.db.update(users).set({ isActive: false }).where(eq(users.id, me.userId))
    const off = await create(t, cloud(me.userId))
    expect(off.status).toBe(409)
    expect(await t.db.select().from(orgs).where(eq(orgs.kind, 'team'))).toEqual([])
  })
})

describe('TK-1a: create and list', () => {
  test('the creator becomes owner; the row records who created it; the audit is in the new org', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const res = await create(t, cloud(me.userId), '  Design team  ')
    expect(res.status).toBe(201)
    const org = res.body.org
    expect(org).toMatchObject({ name: 'Design team', kind: 'team', role: 'owner' })

    const [row] = await t.db.select().from(orgs).where(eq(orgs.id, org.id))
    expect(row).toMatchObject({ kind: 'team', name: 'Design team', createdBy: me.userId, deletedAt: null })
    expect(row?.personalOwnerId).toBeNull()
    // 管理者の設定は、表の既定（人ごとの組織と同じ）。
    expect(row).toMatchObject({
      publicLinksEnabled: true,
      pagesEnabled: true,
      agentsEnabled: true,
      invitePolicy: 'admins',
    })
    expect(await t.db.select().from(orgMembers).where(eq(orgMembers.orgId, org.id))).toEqual([
      expect.objectContaining({ userId: me.userId, role: 'owner', removedAt: null }),
    ])
    const audits = await t.db.select().from(auditLog)
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      orgId: org.id,
      action: ORGS_AUDIT.create,
      targetType: 'org',
      targetId: org.id,
      actorVia: 'session',
      actorUserId: me.userId,
      detail: { name: 'Design team' },
    })
    // 判定から見ても owner。
    const decision = await authorizeOrg(t.db, cloud(me.userId), org.id, 'org.settings.manage', NOW + 100)
    expect(decision).toMatchObject({ ok: true, orgRole: 'owner' })
  })

  test('the list has member-or-above orgs only: personal first, then teams oldest first; no guest, removed or deleted orgs', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const other = await t.cloudUser()
    const mine = (await create(t, cloud(me.userId), 'Mine')).body.org.id
    const theirs = (await create(t, cloud(other.userId), 'Theirs')).body.org.id
    await seedMember(t.db, theirs, me.userId, 'admin')
    const guestOrg = (await create(t, cloud(other.userId), 'Guest here')).body.org.id
    await seedMember(t.db, guestOrg, me.userId, 'guest')
    const removedOrg = (await create(t, cloud(other.userId), 'Removed from')).body.org.id
    await seedMember(t.db, removedOrg, me.userId, 'member', { removedAt: NOW })
    const gone = (await create(t, cloud(me.userId), 'Gone')).body.org.id
    expect((await t.request('DELETE', `/orgs/${gone}`, undefined, cloud(me.userId))).status).toBe(200)

    const res = await t.request('GET', '/orgs', undefined, cloud(me.userId))
    expect(res.status).toBe(200)
    expect(res.body.truncated).toBe(false)
    expect(res.body.maxOwned).toBe(MAX_OWNED_TEAM_ORGS)
    expect(res.body.items.map((i: Loose) => [i.id, i.kind, i.role])).toEqual([
      [me.personalOrgId, 'personal', 'owner'],
      [mine, 'team', 'owner'],
      [theirs, 'team', 'admin'],
    ])
    // エージェント（API キー）も、自分の所属の一覧は読める。
    const viaKey = await t.request('GET', '/orgs', undefined, await t.keyOf(me.userId))
    expect(viaKey.status).toBe(200)
    expect(viaKey.body.items).toEqual(res.body.items)
  })

  test(`one person may own at most ${MAX_OWNED_TEAM_ORGS} team orgs; admin seats and deleted orgs do not count`, async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const other = await t.cloudUser()
    // 人の組織の owner は数えない。ほかの人の組織の admin も数えない。
    const theirs = (await create(t, cloud(other.userId), 'Theirs')).body.org.id
    await seedMember(t.db, theirs, me.userId, 'admin')
    const ids: string[] = []
    for (let i = 0; i < MAX_OWNED_TEAM_ORGS; i++) {
      const res = await create(t, cloud(me.userId), `Team ${i}`)
      expect(res.status).toBe(201)
      ids.push(res.body.org.id)
    }
    const before = await t.snapshot()
    const over = await create(t, cloud(me.userId), 'One too many')
    expect(over.status).toBe(409)
    expect(over.body.error).toBe('team_org_limit')
    expect(await t.snapshot()).toBe(before)
    // 1つ消すと、また作れる。
    expect((await t.request('DELETE', `/orgs/${ids[0]}`, undefined, cloud(me.userId))).status).toBe(200)
    expect((await create(t, cloud(me.userId), 'Again')).status).toBe(201)
  })

  test('bad bodies and names are refused before anything is written', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const before = await t.snapshot()
    const cases: [unknown, string][] = [
      ['not json', 'invalid_body'],
      [[1, 2], 'invalid_body'],
      [{}, 'invalid_name'],
      [{ name: '' }, 'invalid_name'],
      [{ name: '   ' }, 'invalid_name'],
      [{ name: 42 }, 'invalid_name'],
      [{ name: 'a'.repeat(MAX_ORG_NAME_CHARS + 1) }, 'invalid_name'],
      [{ name: 'two\nlines' }, 'invalid_name'],
      [{ name: 'tab\there' }, 'invalid_name'],
      [{ name: 'right‮left' }, 'invalid_name'],
      [{ name: 'Team', plan: 'pro' }, 'unknown_field'],
    ]
    for (const [body, error] of cases) {
      const res = await t.request('POST', '/orgs', body, cloud(me.userId))
      expect(res.status).toBe(422)
      expect(res.body.error).toBe(error)
    }
    expect(await t.snapshot()).toBe(before)
  })

  test('parseOrgName: trims, NFC, counts characters not bytes', () => {
    expect(parseOrgName('  チーム  ')).toBe('チーム')
    expect(parseOrgName('é')).toBe('é')
    expect(parseOrgName('あ'.repeat(MAX_ORG_NAME_CHARS))).toBe('あ'.repeat(MAX_ORG_NAME_CHARS))
    expect(parseOrgName('😀'.repeat(MAX_ORG_NAME_CHARS))).not.toBeNull()
    expect(parseOrgName('😀'.repeat(MAX_ORG_NAME_CHARS + 1))).toBeNull()
  })
})

describe('TK-1a: rename', () => {
  test('an admin renames; the audit keeps before and after; the same name changes nothing', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const admin = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Old')).body.org.id
    await seedMember(t.db, orgId, admin.userId, 'admin')
    const res = await t.request('PATCH', `/orgs/${orgId}`, { name: ' New ' }, cloud(admin.userId))
    expect(res.status).toBe(200)
    expect(res.body.org).toEqual({ id: orgId, name: 'New' })
    expect((await t.db.select().from(orgs).where(eq(orgs.id, orgId)))[0]?.name).toBe('New')
    const renames = await t.db.select().from(auditLog).where(eq(auditLog.action, ORGS_AUDIT.rename))
    expect(renames).toEqual([
      expect.objectContaining({ orgId, actorUserId: admin.userId, detail: { before: 'Old', after: 'New' } }),
    ])
    const before = await t.snapshot()
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'New' }, cloud(me.userId))).status).toBe(200)
    expect(await t.snapshot()).toBe(before)
  })

  test('members, guests, outsiders and agents cannot rename; the personal org cannot be renamed here', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const member = await t.cloudUser()
    const guest = await t.cloudUser()
    const outsider = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Team')).body.org.id
    await seedMember(t.db, orgId, member.userId, 'member')
    await seedMember(t.db, orgId, guest.userId, 'guest')
    const before = await t.snapshot()
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'X' }, cloud(member.userId))).status).toBe(403)
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'X' }, cloud(guest.userId))).status).toBe(403)
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'X' }, cloud(outsider.userId))).status).toBe(404)
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'X' }, await t.keyOf(me.userId))).status).toBe(403)
    expect((await t.request('PATCH', '/orgs/no-such-org', { name: 'X' }, cloud(me.userId))).status).toBe(404)
    const personal = await t.request('PATCH', `/orgs/${me.personalOrgId}`, { name: 'X' }, cloud(me.userId))
    expect(personal.status).toBe(409)
    expect(personal.body.error).toBe('not_team_org')
    expect(await t.snapshot()).toBe(before)
  })
})

describe('TK-1a: delete an empty team org', () => {
  async function inviteMail(t: Fixture, orgId: string, invitedBy: string) {
    const id = crypto.randomUUID()
    await t.db.insert(invitations).values({
      id,
      orgId,
      kind: 'org',
      targetKey: `o:${orgId}`,
      role: 'member',
      email: 'new@example.com',
      emailHash: 'a'.repeat(64),
      tokenHash: crypto.randomUUID().replaceAll('-', '').repeat(2),
      invitedBy,
      expiresAt: NOW + 86_400_000,
      createdAt: NOW,
    } as never)
    await t.db.insert(mailOutbox).values({
      id: crypto.randomUUID(),
      orgId,
      purpose: 'invite',
      template: 'invite',
      category: 'invite',
      locale: 'en',
      recipientEmail: 'new@example.com',
      recipientEmailHash: 'a'.repeat(64),
      checkUserId: invitedBy,
      checkAction: 'invite',
      linkPath: '/invite',
      dedupeKey: `invite:${id}`,
      priority: 0,
      status: 'pending',
      nextAttemptAt: NOW,
      createdAt: NOW,
    } as never)
    return id
  }

  test('the owner deletes: members out, open invites revoked, pending mail skipped, audit kept; nothing picks it again', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Short-lived')).body.org.id
    const inviteId = await inviteMail(t, orgId, me.userId)
    const res = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ deleted: true })

    const [row] = await t.db.select().from(orgs).where(eq(orgs.id, orgId))
    expect(row?.deletedAt).toEqual(expect.any(Number))
    expect((await t.db.select().from(orgMembers).where(eq(orgMembers.orgId, orgId)))[0]?.removedAt).toBe(row?.deletedAt)
    const [invite] = await t.db.select().from(invitations).where(eq(invitations.id, inviteId))
    expect(invite).toMatchObject({ revokedAt: row?.deletedAt, revokedBy: me.userId })
    const [mail] = await t.db.select().from(mailOutbox).where(eq(mailOutbox.orgId, orgId))
    expect(mail).toMatchObject({ status: 'skipped', lastError: 'invite_closed' })
    expect(
      await t.db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, ORGS_AUDIT.delete))),
    ).toHaveLength(1)

    // 判定・既定の組織の選び方・この経路の、どれからも見えない。
    expect(await authorizeOrg(t.db, cloud(me.userId), orgId, 'org.read', NOW + 100)).toMatchObject({ ok: false })
    expect(await pickOrgId(t.db, cloud(me.userId), undefined)).toBe(me.personalOrgId)
    expect((await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))).status).toBe(404)
    expect((await t.request('PATCH', `/orgs/${orgId}`, { name: 'Back' }, cloud(me.userId))).status).toBe(404)
  })

  test('project invitations of the org are revoked too, and their pending pinvite mail is skipped (sent mail stays)', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'With a project')).body.org.id
    const projectId = await seedFolder(t.db, { orgId, createdBy: me.userId })
    await seedProject(t.db, { folderId: projectId, sharedBy: me.userId, sharedAt: NOW, createdAt: NOW, updatedAt: NOW })
    const hex = () => crypto.randomUUID().replaceAll('-', '').repeat(2)
    const projectInvite = async (email: string, status: 'pending' | 'sent') => {
      const id = crypto.randomUUID()
      await t.db.insert(projectInvitations).values({
        id,
        orgId,
        projectId,
        role: 'viewer',
        email,
        emailHash: hex(),
        tokenHash: hex(),
        invitedBy: me.userId,
        expiresAt: NOW + 86_400_000,
        createdAt: NOW,
      })
      await t.db.insert(mailOutbox).values({
        id: crypto.randomUUID(),
        orgId,
        purpose: 'invite',
        template: 'invite.project',
        category: 'invite',
        locale: 'en',
        recipientEmail: email,
        recipientEmailHash: 'a'.repeat(64),
        checkUserId: me.userId,
        checkAction: 'invite',
        linkPath: '/invite',
        dedupeKey: `pinvite:${id}`,
        priority: 0,
        status,
        nextAttemptAt: NOW,
        createdAt: NOW,
        ...(status === 'sent' ? { finishedAt: NOW } : {}),
      } as never)
      return id
    }
    const waiting = await projectInvite('wait@example.com', 'pending')
    const delivered = await projectInvite('done@example.com', 'sent')
    const res = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))
    expect(res.status).toBe(200)
    const [row] = await t.db.select().from(orgs).where(eq(orgs.id, orgId))
    for (const id of [waiting, delivered]) {
      const [invite] = await t.db.select().from(projectInvitations).where(eq(projectInvitations.id, id))
      expect(invite).toMatchObject({ revokedAt: row?.deletedAt, revokedBy: me.userId })
    }
    const [w] = await t.db
      .select()
      .from(mailOutbox)
      .where(eq(mailOutbox.dedupeKey, `pinvite:${waiting}`))
    expect(w).toMatchObject({ status: 'skipped', lastError: 'invite_closed', linkPath: '/invite' })
    const [d] = await t.db
      .select()
      .from(mailOutbox)
      .where(eq(mailOutbox.dedupeKey, `pinvite:${delivered}`))
    expect(d?.status).toBe('sent')
  })

  test('a refused delete (not empty) leaves project invitations and their mail alone', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Busy')).body.org.id
    await seedArtifact(t.db, { orgId, ownerId: me.userId })
    const projectId = await seedFolder(t.db, { orgId, createdBy: me.userId })
    await seedProject(t.db, { folderId: projectId, sharedBy: me.userId, sharedAt: NOW, createdAt: NOW, updatedAt: NOW })
    const id = crypto.randomUUID()
    await t.db.insert(projectInvitations).values({
      id,
      orgId,
      projectId,
      role: 'viewer',
      email: 'keep@example.com',
      emailHash: 'b'.repeat(64),
      tokenHash: 'c'.repeat(64),
      invitedBy: me.userId,
      expiresAt: NOW + 86_400_000,
      createdAt: NOW,
    })
    await t.db.insert(mailOutbox).values({
      id: crypto.randomUUID(),
      orgId,
      purpose: 'invite',
      template: 'invite.project',
      category: 'invite',
      locale: 'en',
      recipientEmail: 'keep@example.com',
      recipientEmailHash: 'b'.repeat(64),
      checkUserId: me.userId,
      checkAction: 'invite',
      linkPath: '/invite',
      dedupeKey: `pinvite:${id}`,
      priority: 0,
      status: 'pending',
      nextAttemptAt: NOW,
      createdAt: NOW,
    } as never)
    expect((await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))).status).toBe(409)
    const [invite] = await t.db.select().from(projectInvitations).where(eq(projectInvitations.id, id))
    expect(invite?.revokedAt).toBeNull()
    const [mail] = await t.db
      .select()
      .from(mailOutbox)
      .where(eq(mailOutbox.dedupeKey, `pinvite:${id}`))
    expect(mail?.status).toBe('pending')
  })

  test('an org with documents (even in the trash) or other people is not deleted', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const other = await t.cloudUser()

    const withDoc = (await create(t, cloud(me.userId), 'Docs')).body.org.id
    await seedArtifact(t.db, { orgId: withDoc, ownerId: me.userId, deletedAt: NOW, deletedBy: me.userId })
    const withGuest = (await create(t, cloud(me.userId), 'Guest')).body.org.id
    await seedMember(t.db, withGuest, other.userId, 'guest')
    const withMember = (await create(t, cloud(me.userId), 'Member')).body.org.id
    await seedMember(t.db, withMember, other.userId, 'member')
    const withRemoved = (await create(t, cloud(me.userId), 'Removed')).body.org.id
    await seedMember(t.db, withRemoved, other.userId, 'member', { removedAt: NOW })

    const before = await t.snapshot()
    for (const orgId of [withDoc, withGuest, withMember]) {
      const res = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))
      expect(res.status).toBe(409)
      expect(res.body.error).toBe('org_not_empty')
    }
    expect(await t.snapshot()).toBe(before)
    // 外した人だけなら、空として消せる。
    expect((await t.request('DELETE', `/orgs/${withRemoved}`, undefined, cloud(me.userId))).status).toBe(200)
  })

  test('only an owner deletes (admin gets owner_required); agents and the personal org are refused', async () => {
    const t = await fixture()
    const me = await t.cloudUser()
    const admin = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Team')).body.org.id
    await seedMember(t.db, orgId, admin.userId, 'admin')
    await t.db.update(orgMembers).set({ removedAt: null }).where(eq(orgMembers.orgId, orgId))
    const before = await t.snapshot()
    const byAdmin = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(admin.userId))
    expect(byAdmin.status).toBe(403)
    expect(byAdmin.body.error).toBe('owner_required')
    expect((await t.request('DELETE', `/orgs/${orgId}`, undefined, await t.keyOf(me.userId))).status).toBe(403)
    const personal = await t.request('DELETE', `/orgs/${me.personalOrgId}`, undefined, cloud(me.userId))
    expect(personal.status).toBe(409)
    expect(personal.body.error).toBe('not_team_org')
    expect(await t.snapshot()).toBe(before)
  })
})

describe('TK-3: a subscription keeps the team org from being deleted (申し送り 29 (i))', () => {
  /** 課金の差し込みの作り物（消すかどうかの答えだけを替える）。 */
  function billing(answer: () => Promise<unknown>, asked: string[] = []): BillingSlot {
    const no = async () => {
      throw new Error('not used')
    }
    return {
      signatureHeader: 'x-test-signature',
      summary: no,
      checkout: no,
      portal: no,
      receive: no,
      reconcile: no,
      blocksOrgDeletion: async ({ orgId }) => {
        asked.push(orgId)
        return answer() as Promise<boolean>
      },
    }
  }

  test('the slot says the org is held: 409 subscription_active and nothing changes', async () => {
    const asked: string[] = []
    const t = await fixture({ billing: billing(async () => true, asked) })
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Paid')).body.org.id
    const before = await t.snapshot()
    const res = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('subscription_active')
    expect(await t.snapshot()).toBe(before)
    expect(asked).toEqual([orgId])
  })

  test('the slot cannot answer: 503 billing_unavailable, nothing changes; any answer but false holds the org', async () => {
    const t = await fixture({
      billing: billing(async () => {
        throw new Error('payment service down sk_test_x')
      }),
    })
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Unknown')).body.org.id
    const before = await t.snapshot()
    const res = await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))
    expect(res.status).toBe(503)
    expect(res.body.error).toBe('billing_unavailable')
    expect(JSON.stringify(res.body)).not.toContain('sk_test')
    expect(await t.snapshot()).toBe(before)
    for (const odd of [undefined, null, 'no', 0]) {
      const u = await fixture({ billing: billing(async () => odd) })
      const owner = await u.cloudUser()
      const id = (await create(u, cloud(owner.userId), 'Odd')).body.org.id
      expect((await u.request('DELETE', `/orgs/${id}`, undefined, cloud(owner.userId))).status).toBe(409)
    }
  })

  test('the slot says false: the empty org is deleted as before', async () => {
    const asked: string[] = []
    const t = await fixture({ billing: billing(async () => false, asked) })
    const me = await t.cloudUser()
    const orgId = (await create(t, cloud(me.userId), 'Free')).body.org.id
    expect((await t.request('DELETE', `/orgs/${orgId}`, undefined, cloud(me.userId))).status).toBe(200)
    expect(asked).toEqual([orgId])
  })
})
