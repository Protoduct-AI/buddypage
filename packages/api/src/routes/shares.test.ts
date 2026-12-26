// 共有の経路（routes/shares.ts。T1-6a）のテスト。SPEC 10.2 の T1-6a の判定、9.1、6.1。
// 土台は shares.fixture.test.ts（経路 → 部屋 → D1・R2 を通しで動かす）。

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { authorize, visibleArtifacts } from '../authz'
import { auditLog, artifacts, events, orgMembers, shares, TABLE_NAMES, users } from '../db/schema'
import { seedArtifact, seedShare, seedUser } from '../db/seed'
import { NOT_FOUND_BODY } from '../lib/artifact-input'
import { AUDIT_ACTIONS } from '../lib/audit'
import { IDEMPOTENCY_REPLAY_HEADER } from '../lib/idempotency'
import { SHARE_AUDIT, SHARE_CHANGED_EVENT } from './shares'
import { HOUR, NOW, ORIGIN, type ShareFixture, session, shareFixture } from './shares.fixture.test'

/** 答えの JSON（テストでは形をゆるく読む）。 */
// biome-ignore lint/suspicious/noExplicitAny: the tests read loosely shaped JSON answers.
type Loose = any

const json = async (res: Response) => (await res.json()) as Record<string, Loose>

/** 共有・所属・監査の記録・`meta_rev` の全部（断った要求が、何も書いていないことを確かめる）。 */
async function snapshotRows(t: ShareFixture) {
  return JSON.stringify([
    await t.db.select().from(shares),
    await t.db.select().from(orgMembers),
    await t.db.select().from(auditLog),
    await t.db.select({ id: artifacts.id, metaRev: artifacts.metaRev }).from(artifacts),
  ])
}

/** 生きている（取り消していない）共有の行。 */
/** 出来事 `share.changed` の数（fix 10）。 */
const shareEvents = async (t: ShareFixture) =>
  (await t.db.select().from(events).where(eq(events.type, SHARE_CHANGED_EVENT))).length

const liveShares = (t: ShareFixture, artifactId: string) =>
  t.db
    .select()
    .from(shares)
    .where(and(eq(shares.artifactId, artifactId), isNull(shares.revokedAt)))

// ---------------------------------------------------------------------------------------------
// だれが、何をできるか
// ---------------------------------------------------------------------------------------------

describe('who can change sharing (only the owner; editors cannot)', () => {
  const who = [
    'owner',
    'editor',
    'commenter',
    'viewer',
    'guestEditor',
    'admin',
    'orgOwner',
    'member',
    'outsider',
    'removed',
    'inactive',
    'guestNoShare',
  ] as const
  // 役割がある人は 403、役割が無い人（管理者を含む）は 404。無効にされた人は 403（user_inactive）。
  const expected = {
    list: [200, 403, 403, 403, 403, 404, 404, 404, 404, 404, 403, 404],
    create: [201, 403, 403, 403, 403, 404, 404, 404, 404, 404, 403, 404],
    change: [200, 403, 403, 403, 403, 404, 404, 404, 404, 404, 403, 404],
    revoke: [200, 403, 403, 403, 403, 404, 404, 404, 404, 404, 403, 404],
  } as const
  for (const [i, name] of who.entries()) {
    test(name, async () => {
      const t = await shareFixture()
      const target = t.cast.member
      const [existing] = await liveShares(t, t.cast.doc).then((rows) =>
        rows.filter((r) => r.subjectId === t.cast.viewer),
      )
      const before = await snapshotRows(t)
      const as = t.cast[name]

      const list = await t.request('GET', `/artifacts/${t.cast.doc}/shares`, undefined, as)
      expect(list.status).toBe(expected.list[i])
      const create = await t.share(t.cast.doc, { subject: { type: 'user', userId: target } }, as)
      expect(create.status).toBe(expected.create[i])
      if (name !== 'owner') {
        const change = await t.request(
          'PATCH',
          `/shares/${existing.id}`,
          { metaRev: await t.metaRev(t.cast.doc), role: 'commenter' },
          as,
        )
        expect(change.status).toBe(expected.change[i])
        const revoke = await t.request('DELETE', `/shares/${existing.id}`, undefined, as)
        expect(revoke.status).toBe(expected.revoke[i])
        for (const res of [list, create, change, revoke]) {
          if (res.status === 404) expect(await res.json()).toEqual(NOT_FOUND_BODY)
        }
        // 断った要求は、何も書かない。部屋にも知らせない。
        expect(await snapshotRows(t)).toBe(before)
        expect(t.notices).toEqual([])
      } else {
        const change = await t.request('PATCH', `/shares/${existing.id}`, {
          metaRev: await t.metaRev(t.cast.doc),
          role: 'commenter',
        })
        expect(change.status).toBe(200)
        const revoke = await t.request('DELETE', `/shares/${existing.id}`)
        expect(revoke.status).toBe(200)
      }
    })
  }

  test('an editor is refused with 403 role_insufficient on every change, and nothing changes', async () => {
    const t = await shareFixture()
    const before = await snapshotRows(t)
    for (const body of [
      { subject: { type: 'user', userId: t.cast.member } },
      { subject: { type: 'org' } },
      { subject: { type: 'link' } },
    ]) {
      const res = await t.share(t.cast.doc, body, t.cast.editor)
      expect(res.status).toBe(403)
      expect((await json(res)).error).toBe('role_insufficient')
    }
    expect(await snapshotRows(t)).toBe(before)
    expect(t.snapshots).toEqual([]) // 部屋に版を写させてもいない
  })

  test('shares of a trashed item cannot be read or changed (404)', async () => {
    const t = await shareFixture()
    expect((await t.request('GET', `/artifacts/${t.cast.trashed}/shares`)).status).toBe(404)
    expect((await t.share(t.cast.trashed, { subject: { type: 'org' } })).status).toBe(404)
    const [row] = await liveShares(t, t.cast.trashed)
    expect((await t.request('DELETE', `/shares/${row.id}`)).status).toBe(404)
  })

  test('an unknown share id and a malformed id are both the same 404', async () => {
    const t = await shareFixture()
    for (const id of ['nope', 'bad id!']) {
      const res = await t.request('PATCH', `/shares/${encodeURIComponent(id)}`, { metaRev: 0, role: 'viewer' })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual(NOT_FOUND_BODY)
    }
  })
})

describe('agents (API keys and OAuth): widening needs a person; narrowing does not', () => {
  for (const kind of ['api_key', 'oauth'] as const) {
    test(kind, async () => {
      const t = await shareFixture()
      const agent =
        kind === 'api_key'
          ? await t.apiKey(['artifacts:read', 'sharing:write'])
          : await t.oauth(['artifacts:read', 'sharing:write'])
      const before = await snapshotRows(t)
      const add = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } }, agent)
      expect(add.status).toBe(403)
      expect((await json(add)).error).toBe('approval_required')
      const addLink = await t.share(t.cast.doc, { subject: { type: 'link' } }, agent)
      expect(addLink.status).toBe(403)
      expect(await snapshotRows(t)).toBe(before)

      const [viewerShare] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.editor)
      // 上げるのは承認つき。下げる・取り消すのは通る。
      const up = await t.request(
        'PATCH',
        `/shares/${viewerShare.id}`,
        { metaRev: await t.metaRev(t.cast.doc), expiresAt: null },
        agent,
      )
      expect(up.status).toBe(200) // 変わらない値（期限なし → 期限なし）は、何も変えない
      const down = await t.request(
        'PATCH',
        `/shares/${viewerShare.id}`,
        { metaRev: await t.metaRev(t.cast.doc), role: 'viewer' },
        agent,
      )
      expect(down.status).toBe(200)
      const raise = await t.request(
        'PATCH',
        `/shares/${viewerShare.id}`,
        { metaRev: await t.metaRev(t.cast.doc), role: 'editor' },
        agent,
      )
      expect(raise.status).toBe(403)
      expect((await json(raise)).error).toBe('approval_required')
      const revoke = await t.request('DELETE', `/shares/${viewerShare.id}`, undefined, agent)
      expect(revoke.status).toBe(200)
    })
  }

  test('a key without sharing:write cannot even narrow (403 scope_missing)', async () => {
    const t = await shareFixture()
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    const [row] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.editor)
    const res = await t.request('DELETE', `/shares/${row.id}`, undefined, key)
    expect(res.status).toBe(403)
    expect((await json(res)).error).toBe('scope_missing')
  })
})

// ---------------------------------------------------------------------------------------------
// 指名の共有（組織の外の人はゲストに）
// ---------------------------------------------------------------------------------------------

describe('naming a person', () => {
  test('a person outside the organization becomes a guest and sees only what was named', async () => {
    const t = await shareFixture()
    // 同じ組織に、組織の全員あての文書をもう1つ置く。ゲストには見えないはず。
    const other = await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner })
    await seedShare(t.db, { artifactId: other, orgId: t.cast.orgId, role: 'editor', createdBy: t.cast.owner })
    expect((await authorize(t.db, session(t.cast.outsider), t.cast.doc, 'artifact.read', NOW)).ok).toBe(false)

    const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.outsider }, role: 'commenter' })
    expect(res.status).toBe(201)
    const body = await json(res)
    expect(body.share.subject).toEqual({
      type: 'user',
      userId: t.cast.outsider,
      name: null,
      guest: true,
      removed: false,
    })
    expect(body.share.role).toBe('commenter')
    expect(body.share.version).toBe('latest')
    const [member] = await t.db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.outsider)))
    expect(member.role).toBe('guest')
    expect(member.removedAt).toBeNull()

    const guest = session(t.cast.outsider)
    const named = await authorize(t.db, guest, t.cast.doc, 'comment.write', NOW)
    expect(named.ok).toBe(true)
    expect((await authorize(t.db, guest, other, 'artifact.read', NOW)).ok).toBe(false)
    const visible = visibleArtifacts(guest, NOW)
    const listed = await t.db.select({ id: artifacts.id }).from(artifacts).where(visible.where)
    expect(listed.map((r) => r.id)).toEqual([t.cast.doc])
  })

  test('a member is not lowered to guest, and a guest is not raised', async () => {
    const t = await shareFixture()
    expect((await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.admin } })).status).toBe(201)
    expect((await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.guestNoShare } })).status).toBe(201)
    const roles = await t.db.select({ userId: orgMembers.userId, role: orgMembers.role }).from(orgMembers)
    expect(roles.find((r) => r.userId === t.cast.admin)?.role).toBe('admin')
    expect(roles.find((r) => r.userId === t.cast.guestNoShare)?.role).toBe('guest')
  })

  test('a removed person is not brought back: 422 user_removed, nothing written', async () => {
    const t = await shareFixture()
    // 外された人の共有を、先に取り消しておく（生きた共有が残っていると、別の答えになるため）。
    const [old] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.removed)
    expect((await t.request('DELETE', `/shares/${old.id}`)).status).toBe(200)
    const before = await snapshotRows(t)
    const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.removed }, role: 'editor' })
    expect(res.status).toBe(422)
    expect((await json(res)).error).toBe('user_removed')
    expect(await snapshotRows(t)).toBe(before)
    const [member] = await t.db.select().from(orgMembers).where(eq(orgMembers.userId, t.cast.removed))
    expect(member.removedAt).not.toBeNull()
    expect((await authorize(t.db, session(t.cast.removed), t.cast.doc, 'artifact.read', NOW)).ok).toBe(false)
  })

  test('a pinned version for a person or the whole organization is refused (422)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const v = await t.saveVersion(t.cast.doc)
    const before = await snapshotRows(t)
    for (const subject of [{ type: 'user', userId: t.cast.member }, { type: 'org' }]) {
      for (const version of [v, 'current']) {
        const res = await t.share(t.cast.doc, { subject, version })
        expect(res.status).toBe(422)
        expect((await json(res)).error).toBe('pinned_version_not_allowed')
      }
      // 「最新」は通る（あとで消す）。
    }
    expect(await snapshotRows(t)).toBe(before)
    const [row] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.viewer)
    const patch = await t.request('PATCH', `/shares/${row.id}`, { metaRev: await t.metaRev(t.cast.doc), version: v })
    expect(patch.status).toBe(422)
    expect((await json(patch)).error).toBe('pinned_version_not_allowed')
  })

  test('the owner cannot be named; an unknown person gets the usual not-found answer', async () => {
    const t = await shareFixture()
    const self = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.owner } })
    expect(self.status).toBe(422)
    expect((await json(self)).error).toBe('cannot_share_with_owner')
    const unknown = await t.share(t.cast.doc, { subject: { type: 'user', userId: 'u-nobody' } })
    const inactive = await t.share(t.cast.doc, {
      subject: { type: 'user', userId: await seedUser(t.db, { isActive: false }) },
    })
    expect(unknown.status).toBe(422)
    expect(inactive.status).toBe(422)
    expect(await json(inactive)).toEqual(await json(unknown))
  })
})

describe('the owner’s share list shows each person’s name and email (fix 12, SPEC 6.1)', () => {
  test('the owner (signed in) sees name and email; an agent (API key, OAuth) sees no email; others get no list', async () => {
    const t = await shareFixture()
    await t.db.update(users).set({ name: 'Mina Member' }).where(eq(users.id, t.cast.member))
    const [member] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, t.cast.member))
    expect(member.email).toContain('@')
    expect((await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } })).status).toBe(201)
    await t.share(t.cast.doc, { subject: { type: 'org' } })
    const listed = await json(await t.request('GET', `/artifacts/${t.cast.doc}/shares`))
    const mine = listed.items.find((i: Loose) => i.subject.userId === t.cast.member)
    expect(mine.subject).toMatchObject({ type: 'user', name: 'Mina Member', email: member.email })
    expect(listed.items.find((i: Loose) => i.subject.type === 'org').subject).toEqual({ type: 'org' })
    for (const agent of [
      await t.apiKey(['artifacts:read', 'sharing:write']),
      await t.oauth(['artifacts:read', 'sharing:write']),
    ]) {
      const res = await t.request('GET', `/artifacts/${t.cast.doc}/shares`, undefined, agent)
      expect(res.status).toBe(200)
      const body = await json(res)
      expect(JSON.stringify(body)).not.toContain('@')
      expect(body.items.find((i: Loose) => i.subject.userId === t.cast.member).subject).not.toHaveProperty('email')
    }
    // 持ち主でない人（編集者を含む）には、一覧そのものを返さない（今のまま）。
    for (const who of [t.cast.editor, t.cast.member, t.cast.admin]) {
      const res = await t.request('GET', `/artifacts/${t.cast.doc}/shares`, undefined, who)
      expect(res.status).not.toBe(200)
      expect(await res.text()).not.toContain('@')
    }
  })
})

describe('finding a person by email (9.1)', () => {
  test('a person with a verified email (self-hosted form) is found, ignoring case and spaces', async () => {
    const t = await shareFixture()
    const [row] = await t.db.select({ email: users.email }).from(users).where(eq(users.id, t.cast.outsider))
    const res = await t.share(t.cast.doc, { subject: { type: 'user', email: `  ${row.email?.toUpperCase()} ` } })
    expect(res.status).toBe(201)
    const created = await json(res)
    expect(created.share.subject.userId).toBe(t.cast.outsider)
    // 作った答えには、メールを出さない。持ち主の一覧には出す（fix 12。SPEC 6.1 の2つ目の例外）。
    expect(JSON.stringify(created)).not.toContain('@')
    const listed = await json(await t.request('GET', `/artifacts/${t.cast.doc}/shares`))
    expect(listed.items.find((i: Loose) => i.subject.userId === t.cast.outsider)?.subject.email).toBe(row.email)
  })

  test('a cloud user with no email is not found by email: the same answer as an unknown address', async () => {
    const t = await shareFixture()
    await seedUser(t.db, { loginProvider: 'clerk', externalId: 'user_123', email: null })
    const before = await snapshotRows(t)
    const unknown = await t.share(t.cast.doc, { subject: { type: 'user', email: 'nobody@example.com' } })
    const noEmail = await t.share(t.cast.doc, { subject: { type: 'user', email: 'user_123@example.com' } })
    const byId = await t.share(t.cast.doc, { subject: { type: 'user', userId: 'u-missing' } })
    for (const res of [unknown, noEmail, byId]) expect(res.status).toBe(422)
    const bodies = [await json(unknown), await json(noEmail), await json(byId)]
    expect(bodies[0].error).toBe('user_not_found')
    expect(bodies[1]).toEqual(bodies[0])
    expect(bodies[2]).toEqual(bodies[0])
    expect(await snapshotRows(t)).toBe(before)
  })

  test('cloud (TM-4): naming by email never looks anyone up; every caller and every address gets the same answer', async () => {
    const t = await shareFixture()
    ;(t.env as { LOGIN_PROVIDER: string }).LOGIN_PROVIDER = 'clerk'
    const emailOf = async (id: string) =>
      (await t.db.select({ email: users.email }).from(users).where(eq(users.id, id)))[0].email as string
    await seedUser(t.db, { loginProvider: 'clerk', externalId: 'user_cloud1', email: 'cloud.one@example.com' })
    await seedUser(t.db, { email: 'off@example.com', isActive: false })
    await seedUser(t.db, { email: 'twin@example.com' })
    await seedUser(t.db, { email: 'twin@example.com', loginProvider: 'clerk', externalId: 'user_twin' })
    const before = await snapshotRows(t)
    const addresses = [
      await emailOf(t.cast.outsider), // 利用者（組織の外）
      await emailOf(t.cast.member), // 同じ組織の人
      await emailOf(t.cast.viewer), // もう共有されている人
      await emailOf(t.cast.owner), // 持ち主
      'cloud.one@example.com',
      'off@example.com', // 無効にされた人
      'twin@example.com', // 2人
      'nobody@example.com', // 居ない
    ]
    const callers = [t.cast.owner, t.cast.member, t.cast.outsider, await t.apiKey(['sharing:write'])]
    const answers = new Set<string>()
    for (const as of callers) {
      for (const email of addresses) {
        for (const shape of [email, `  ${email.toUpperCase()} `]) {
          const res = await t.share(t.cast.doc, { subject: { type: 'user', email: shape }, role: 'editor' }, as)
          answers.add(`${res.status} ${await res.text()}`)
        }
      }
    }
    expect(answers.size).toBe(1)
    const [only] = [...answers]
    expect(only.startsWith('422 ')).toBe(true)
    const body = JSON.parse(only.slice(4))
    expect(body.error).toBe('invite_by_email')
    expect(body.fix).toContain(`/api/artifacts/${t.cast.doc}/invitations`)
    // 答えに、メールを入れない。何も書かない（共有・所属・監査の記録・meta_rev）。
    expect(only).not.toContain('@')
    expect(await snapshotRows(t)).toBe(before)
    // ID で指す共有は、今までどおり。
    const byId = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } })
    expect(byId.status).toBe(201)
  })

  test('cloud (TM-4): the refusal comes before reading the person, the document or the idempotency record', async () => {
    const t = await shareFixture()
    ;(t.env as { LOGIN_PROVIDER: string }).LOGIN_PROVIDER = 'clerk'
    // 無い文書・古い metaRev でも、同じ答え（存在の差が、どこにも出ない）。
    const missing = await t.request('POST', '/artifacts/00000000-0000-4000-8000-000000000000/shares', {
      metaRev: 0,
      subject: { type: 'user', email: 'a@example.com' },
    })
    const stale = await t.request('POST', `/artifacts/${t.cast.doc}/shares`, {
      metaRev: 999,
      subject: { type: 'user', email: 'a@example.com' },
    })
    expect(missing.status).toBe(422)
    expect(stale.status).toBe(422)
    expect((await json(missing)).error).toBe('invite_by_email')
    expect((await json(stale)).error).toBe('invite_by_email')
    // 同じ冪等キーで2回: どちらも同じ答え（記録されない）。
    const key = { 'Idempotency-Key': 'tm4-same-key-0001' }
    const a = await t.request(
      'POST',
      `/artifacts/${t.cast.doc}/shares`,
      { metaRev: await t.metaRev(t.cast.doc), subject: { type: 'user', email: 'a@example.com' } },
      t.cast.owner,
      key,
    )
    const b = await t.request(
      'POST',
      `/artifacts/${t.cast.doc}/shares`,
      { metaRev: await t.metaRev(t.cast.doc), subject: { type: 'user', email: 'a@example.com' } },
      t.cast.owner,
      key,
    )
    expect(a.headers.get(IDEMPOTENCY_REPLAY_HEADER)).toBeNull()
    expect(b.headers.get(IDEMPOTENCY_REPLAY_HEADER)).toBeNull()
    expect(await a.text()).toBe(await b.text())
  })

  test('cloud (TM-4): naming by email is still limited by the write rate limit', async () => {
    const t = await shareFixture()
    ;(t.env as { LOGIN_PROVIDER: string }).LOGIN_PROVIDER = 'clerk'
    t.rate.allowed = false
    const res = await t.share(t.cast.doc, { subject: { type: 'user', email: 'a@example.com' } })
    expect(res.status).toBe(429)
  })

  test('an email that two active people share, or an inactive person, is not found', async () => {
    const t = await shareFixture()
    await seedUser(t.db, { email: 'twin@example.com' })
    await seedUser(t.db, { email: 'twin@example.com', loginProvider: 'clerk', externalId: 'twin' })
    await seedUser(t.db, { email: 'off@example.com', isActive: false })
    for (const email of ['twin@example.com', 'off@example.com']) {
      const res = await t.share(t.cast.doc, { subject: { type: 'user', email } })
      expect(res.status).toBe(422)
      expect((await json(res)).error).toBe('user_not_found')
    }
  })

  test('a malformed subject is refused (422)', async () => {
    const t = await shareFixture()
    for (const subject of [
      { type: 'user' },
      { type: 'user', userId: t.cast.member, email: 'a@b.c' },
      { type: 'user', email: 'not-an-email' },
      { type: 'group', groupId: 'g' },
      { type: 'org', orgId: t.cast.otherOrgId },
      'link',
    ]) {
      const res = await t.share(t.cast.doc, { subject })
      expect(res.status).toBe(422)
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 外部共有のオンオフ（切り替えの API は T1-10。ここではデータに直に入れる）
// ---------------------------------------------------------------------------------------------

describe('turning external sharing off', () => {
  test('guest shares stop and resume; new named shares to outsiders and new links are refused', async () => {
    const t = await shareFixture()
    const guest = session(t.cast.guestEditor)
    expect((await authorize(t.db, guest, t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
    await t.setExternalSharing(false)
    const stopped = await authorize(t.db, guest, t.cast.doc, 'artifact.read', NOW)
    expect(stopped.ok).toBe(false)

    const before = await snapshotRows(t)
    for (const subject of [
      { type: 'user', userId: t.cast.outsider }, // 所属が無い人
      { type: 'user', userId: t.cast.guestNoShare }, // ゲスト
      { type: 'link' },
    ]) {
      const res = await t.share(t.cast.doc, { subject })
      expect(res.status).toBe(403)
      expect((await json(res)).error).toBe('external_sharing_off')
    }
    expect(await snapshotRows(t)).toBe(before)
    expect(t.snapshots).toEqual([])

    // メンバーへの指名と、組織の全員あては、オフでも作れる。
    expect((await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } })).status).toBe(201)
    const list = await json(await t.request('GET', `/artifacts/${t.cast.doc}/shares`))
    expect(list.externalSharingEnabled).toBe(false)
    const guestRow = list.items.find((i: Loose) => i.subject.userId === t.cast.guestEditor)
    expect(guestRow.state).toBe('paused')
    expect(list.items.find((i: Loose) => i.subject.userId === t.cast.member).state).toBe('active')

    await t.setExternalSharing(true)
    expect((await authorize(t.db, guest, t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
  })

  test('while off, a live public link still makes agent changes need approval', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'public text')
    const key = await t.apiKey(['artifacts:read', 'artifacts:write'])
    expect((await authorize(t.db, key, t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
    const { shareId } = await t.link(t.cast.doc)
    await t.setExternalSharing(false)
    for (const action of ['content.edit', 'version.restore'] as const) {
      const decision = await authorize(t.db, key, t.cast.doc, action, NOW)
      expect(decision.ok).toBe(false)
      expect(decision.outcome).toBe('needs_approval')
    }
    const restore = await t.request('POST', `/artifacts/${t.cast.doc}/versions/1/restore`, undefined, key)
    // T2a-13: 承認を頼む（202。まだ何も戻していない）。
    expect(restore.status).toBe(202)
    expect((await json(restore)).status).toBe('approval_required')
    // 人は、そのまま変えられる。リンクを取り消せば、エージェントの承認も要らなくなる。
    expect((await authorize(t.db, session(t.cast.editor), t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
    expect((await t.request('DELETE', `/shares/${shareId}`)).status).toBe(200)
    expect((await authorize(t.db, key, t.cast.doc, 'content.edit', NOW)).ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 期限、取り消し、同じ相手への共有し直し
// ---------------------------------------------------------------------------------------------

describe('expiry and sharing again', () => {
  test('an expired share left in place does not block sharing with the same person again', async () => {
    const t = await shareFixture()
    const old = await seedShare(t.db, {
      artifactId: t.cast.doc,
      userId: t.cast.member,
      role: 'editor',
      createdBy: t.cast.owner,
      expiresAt: NOW - 1,
    })
    const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member }, role: 'viewer' })
    expect(res.status).toBe(201)
    const created = (await json(res)).share
    const rows = await t.db.select().from(shares).where(eq(shares.subjectId, t.cast.member))
    expect(rows.find((r) => r.id === old)?.revokedAt).toBe(NOW)
    expect(rows.find((r) => r.id === created.id)?.revokedAt).toBeNull()
    const decision = await authorize(t.db, session(t.cast.member), t.cast.doc, 'artifact.read', NOW)
    expect(decision.ok && decision.role).toBe('viewer')
  })

  test('a live share with the same person is a conflict (409, with its id)', async () => {
    const t = await shareFixture()
    const [row] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.viewer)
    const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.viewer } })
    expect(res.status).toBe(409)
    expect(await json(res)).toMatchObject({ error: 'already_shared', current: { shareId: row.id } })
    expect((await t.share(t.cast.doc, { subject: { type: 'org' } })).status).toBe(201)
    expect((await t.share(t.cast.doc, { subject: { type: 'org' } })).status).toBe(409)
  })

  test('an expiry ends access; it is checked with the clock, not with waiting', async () => {
    const t = await shareFixture()
    const res = await t.share(t.cast.doc, {
      subject: { type: 'user', userId: t.cast.member },
      expiresAt: new Date(NOW + HOUR).toISOString(),
    })
    expect(res.status).toBe(201)
    expect((await json(res)).share.expiresAt).toBe(new Date(NOW + HOUR).toISOString())
    expect((await authorize(t.db, session(t.cast.member), t.cast.doc, 'artifact.read', NOW + HOUR - 1)).ok).toBe(true)
    expect((await authorize(t.db, session(t.cast.member), t.cast.doc, 'artifact.read', NOW + HOUR)).ok).toBe(false)
    t.clock.now = NOW + HOUR
    const list = await json(await t.request('GET', `/artifacts/${t.cast.doc}/shares`))
    expect(list.items.find((i: Loose) => i.subject.userId === t.cast.member).state).toBe('expired')
  })

  test('an expiry in the past, or without a time zone, is refused (422)', async () => {
    const t = await shareFixture()
    for (const expiresAt of [new Date(NOW - 1).toISOString(), '2030-01-01T00:00:00', 'tomorrow', NOW + HOUR]) {
      const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member }, expiresAt })
      expect(res.status).toBe(422)
      expect((await json(res)).error).toBe('invalid_expires_at')
    }
  })

  test('revoking ends access at once and the row stays (revoked_at)', async () => {
    const t = await shareFixture()
    const [row] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.editor)
    const res = await t.request('DELETE', `/shares/${row.id}`)
    expect(res.status).toBe(200)
    expect((await json(res)).share.state).toBe('revoked')
    expect((await authorize(t.db, session(t.cast.editor), t.cast.doc, 'artifact.read', NOW)).ok).toBe(false)
    const [after] = await t.db.select().from(shares).where(eq(shares.id, row.id))
    expect(after.revokedAt).toBe(NOW)
    expect(after.revokedBy).toBe(t.cast.owner)
    // 取り消した共有は、もう変えられない・取り消せない。
    expect((await t.request('DELETE', `/shares/${row.id}`)).status).toBe(404)
  })
})

// ---------------------------------------------------------------------------------------------
// meta_rev、監査、部屋への知らせ
// ---------------------------------------------------------------------------------------------

describe('meta_rev, audit and room notices', () => {
  test('every change moves meta_rev by one; a stale meta_rev is refused (409) and writes nothing', async () => {
    const t = await shareFixture()
    const start = await t.metaRev(t.cast.doc)
    const created = await json(await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } }))
    expect(created.metaRev).toBe(start + 1)
    const before = await snapshotRows(t)
    const stale = await t.request('POST', `/artifacts/${t.cast.doc}/shares`, {
      metaRev: start,
      subject: { type: 'org' },
    })
    expect(stale.status).toBe(409)
    expect(await json(stale)).toMatchObject({ error: 'meta_rev_conflict', current: { metaRev: start + 1 } })
    const stalePatch = await t.request('PATCH', `/shares/${created.share.id}`, { metaRev: start, role: 'editor' })
    expect(stalePatch.status).toBe(409)
    const staleDelete = await t.request('DELETE', `/shares/${created.share.id}?metaRev=${start}`)
    expect(staleDelete.status).toBe(409)
    expect(await snapshotRows(t)).toBe(before)

    const same = await t.request('PATCH', `/shares/${created.share.id}`, { metaRev: start + 1, role: 'viewer' })
    expect(same.status).toBe(200)
    expect((await json(same)).metaRev).toBe(start + 1) // 変わらない値は、番号も進めない
    const patched = await t.request('PATCH', `/shares/${created.share.id}`, { metaRev: start + 1, role: 'editor' })
    expect((await json(patched)).metaRev).toBe(start + 2)
    const revoked = await t.request('DELETE', `/shares/${created.share.id}?metaRev=${start + 2}`)
    expect((await json(revoked)).metaRev).toBe(start + 3)
    expect(await t.metaRev(t.cast.doc)).toBe(start + 3)
  })

  test('each change leaves one audit row (ids and kinds only; no token, no email)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const user = await json(await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.outsider } }))
    const { token, shareId } = await t.link(t.cast.doc)
    await t.request('PATCH', `/shares/${user.share.id}`, { metaRev: await t.metaRev(t.cast.doc), role: 'editor' })
    await t.request('DELETE', `/shares/${shareId}`)
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.artifactId, t.cast.doc))
    expect(rows.map((r) => r.action)).toEqual(['share.create', 'share.create', 'share.update', 'share.revoke'])
    expect(rows.every((r) => r.orgId === t.cast.orgId && r.actorUserId === t.cast.owner)).toBe(true)
    expect(rows.find((r) => r.action === 'share.update')?.detail).toMatchObject({
      change: 'widen',
      fromRole: 'viewer',
      toRole: 'editor',
    })
    const text = JSON.stringify(rows)
    expect(text).not.toContain(token)
    expect(text).not.toContain('@')
  })

  test('share audit rows go through lib/audit (fix 14): listed words, the share as the target, no audit insert of its own', async () => {
    expect(AUDIT_ACTIONS).toEqual(expect.arrayContaining(Object.values(SHARE_AUDIT)))
    const t = await shareFixture()
    const user = await json(await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } }))
    await t.request('DELETE', `/shares/${user.share.id}`)
    const rows = await t.db.select().from(auditLog).where(eq(auditLog.artifactId, t.cast.doc))
    expect(rows).toMatchObject([
      { action: 'share.create', targetType: 'share', targetId: user.share.id },
      { action: 'share.revoke', targetType: 'share', targetId: user.share.id },
    ])
    const source = readFileSync(join(import.meta.dir, 'shares.ts'), 'utf8')
    expect(source).not.toMatch(/insert\(auditLog\)/)
    // fix 15: ゲストを足す文は db/members.ts の1つだけ（複製を持たない）。
    expect(source).not.toMatch(/insert\(orgMembers\)/)
  })

  test('each change adds one share.changed event with only the kind of subject and the direction (fix 10)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const user = await json(await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.outsider } }))
    const { token, shareId } = await t.link(t.cast.doc)
    await t.request('PATCH', `/shares/${user.share.id}`, { metaRev: await t.metaRev(t.cast.doc), role: 'editor' })
    await t.request('PATCH', `/shares/${user.share.id}`, { metaRev: await t.metaRev(t.cast.doc), role: 'viewer' })
    // 断られた変更（古い番号）は、出来事を残さない。
    const stale = await t.request('PATCH', `/shares/${user.share.id}`, { metaRev: 0, role: 'editor' })
    expect(stale.status).toBe(409)
    await t.request('DELETE', `/shares/${shareId}`)
    await t.request('DELETE', `/shares/${user.share.id}`)
    const rows = (await t.db.select().from(events).where(eq(events.artifactId, t.cast.doc))).filter(
      (r) => r.type === SHARE_CHANGED_EVENT,
    )
    expect(rows.map((r) => r.payload)).toEqual([
      { subjectType: 'user', change: 'widen' },
      { subjectType: 'link', change: 'widen' },
      { subjectType: 'user', change: 'widen' },
      { subjectType: 'user', change: 'narrow' },
      { subjectType: 'link', change: 'narrow' },
      { subjectType: 'user', change: 'narrow' },
    ])
    expect(rows.every((r) => r.actorUserId === t.cast.owner && r.actorVia === 'session')).toBe(true)
    // 連番は抜けない（ほかの出来事と通しで）。
    const all = await t.db.select({ seq: events.seq }).from(events).where(eq(events.artifactId, t.cast.doc))
    expect(all.map((r) => r.seq)).toEqual(all.map((_, i) => i + 1))
    const text = JSON.stringify(rows.map((r) => r.payload))
    for (const secret of [t.cast.outsider, user.share.id, shareId, token, '@']) expect(text).not.toContain(secret)
  })

  test('changing a share with a person or the organization tells the room; links do not', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const user = await json(await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } }))
    expect(t.notices).toEqual([{ id: t.cast.doc, notice: { kind: 'access-changed' } }])
    await t.request('PATCH', `/shares/${user.share.id}`, { metaRev: await t.metaRev(t.cast.doc), role: 'editor' })
    await t.request('DELETE', `/shares/${user.share.id}`)
    await t.share(t.cast.doc, { subject: { type: 'org' } })
    expect(t.notices.length).toBe(4)
    expect(t.notices.every((n) => n.id === t.cast.doc && n.notice.kind === 'access-changed')).toBe(true)
    const { shareId } = await t.link(t.cast.doc)
    await t.request('DELETE', `/shares/${shareId}`)
    expect(t.notices.length).toBe(4)
  })

  test('a room that cannot be told does not undo the change', async () => {
    const t = await shareFixture()
    t.notify.fails = true
    const res = await t.share(t.cast.doc, { subject: { type: 'user', userId: t.cast.member } })
    expect(res.status).toBe(201)
    expect((await liveShares(t, t.cast.doc)).some((r) => r.subjectId === t.cast.member)).toBe(true)
    expect((await authorize(t.db, session(t.cast.member), t.cast.doc, 'artifact.read', NOW)).ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------
// 冪等キー、回数の制限、書き込み止め
// ---------------------------------------------------------------------------------------------

describe('idempotency, rate limit and write freeze', () => {
  test('the same Idempotency-Key returns the first answer and adds one share only', async () => {
    const t = await shareFixture()
    const body = { metaRev: await t.metaRev(t.cast.doc), subject: { type: 'user', userId: t.cast.member } }
    const headers = { 'Idempotency-Key': 'share-1' }
    const first = await t.request('POST', `/artifacts/${t.cast.doc}/shares`, body, t.cast.owner, headers)
    const second = await t.request('POST', `/artifacts/${t.cast.doc}/shares`, body, t.cast.owner, headers)
    expect(first.status).toBe(201)
    expect(second.status).toBe(201)
    expect(second.headers.get(IDEMPOTENCY_REPLAY_HEADER)).toBe('true')
    expect(await json(second)).toEqual(await json(first))
    expect((await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.member).length).toBe(1)
    const other = await t.request(
      'POST',
      `/artifacts/${t.cast.doc}/shares`,
      { ...body, role: 'editor' },
      t.cast.owner,
      headers,
    )
    expect(other.status).toBe(422)
    expect((await json(other)).error).toBe('idempotency_key_reused')
  })

  test('a replayed link creation does not show the link again (the token is never stored)', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const body = { metaRev: await t.metaRev(t.cast.doc), subject: { type: 'link' } }
    const headers = { 'Idempotency-Key': 'link-1' }
    const first = await json(await t.request('POST', `/artifacts/${t.cast.doc}/shares`, body, t.cast.owner, headers))
    const second = await json(await t.request('POST', `/artifacts/${t.cast.doc}/shares`, body, t.cast.owner, headers))
    expect(first.url).toStartWith(`${ORIGIN}/s#`) // 新しい形（T2b-8）
    expect(second.url).toBeNull()
    expect(second.share).toEqual(first.share)
    expect(t.tokens.length).toBe(1)
    expect(t.snapshots.length).toBe(1) // 2回目は、部屋に版を写させない
  })

  test('the raw link token is nowhere in the database', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc, { expiresAt: new Date(NOW + HOUR).toISOString() })
    const { token: token2 } = await t.link(t.cast.doc)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(token2).not.toBe(token)
    for (const table of TABLE_NAMES) {
      const rows = await t.db.all(sql.raw(`SELECT * FROM "${table}"`))
      const text = JSON.stringify(rows)
      expect(text).not.toContain(token)
      expect(text).not.toContain(token2)
    }
    const [row] = await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))
    expect(row.linkTokenHash).toMatch(/^[0-9a-f]{64}$/)
  })

  test('the write rate limit refuses (429), and a missing or broken limiter lets nothing through (503)', async () => {
    const t = await shareFixture()
    const before = await snapshotRows(t)
    t.rate.allowed = false
    expect((await t.share(t.cast.doc, { subject: { type: 'org' } })).status).toBe(429)
    t.rate.allowed = true
    t.rate.broken = true
    expect((await t.share(t.cast.doc, { subject: { type: 'org' } })).status).toBe(503)
    t.rate.broken = false
    t.rate.missing = true
    const [row] = await liveShares(t, t.cast.doc)
    expect((await t.request('DELETE', `/shares/${row.id}`)).status).toBe(503)
    expect(await snapshotRows(t)).toBe(before)
  })

  test('while writes are frozen, creating, changing and revoking a share are all refused (503)', async () => {
    const t = await shareFixture()
    const [row] = await liveShares(t, t.cast.doc)
    const before = await snapshotRows(t)
    t.env.WRITE_FREEZE = '1'
    const responses = [
      await t.share(t.cast.doc, { subject: { type: 'org' } }),
      await t.request('PATCH', `/shares/${row.id}`, { metaRev: await t.metaRev(t.cast.doc), role: 'editor' }),
      await t.request('DELETE', `/shares/${row.id}`),
    ]
    for (const res of responses) {
      expect(res.status).toBe(503)
      expect((await json(res)).error).toBe('maintenance')
    }
    expect(await snapshotRows(t)).toBe(before)
    // 読むのは通る。
    expect((await t.request('GET', `/artifacts/${t.cast.doc}/shares`)).status).toBe(200)
  })
})

// ---------------------------------------------------------------------------------------------
// 公開リンクの作り方と、変え方
// ---------------------------------------------------------------------------------------------

describe('public links (management)', () => {
  test('creating a link saves a version first (trigger share); "current" pins it; a number pins that version', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'one')
    const latest = await json(await t.share(t.cast.doc, { subject: { type: 'link' } }))
    expect(latest.share).toMatchObject({
      subject: { type: 'link' },
      role: 'viewer',
      version: 'latest',
      state: 'active',
    })
    expect(t.snapshots.map((s) => s.trigger)).toEqual(['share'])
    const current = await json(await t.share(t.cast.doc, { subject: { type: 'link' }, version: 'current' }))
    expect(typeof current.share.version).toBe('number')
    const fixed = await json(await t.share(t.cast.doc, { subject: { type: 'link' }, version: 1 }))
    expect(fixed.share.version).toBe(1)
    expect(t.snapshots.length).toBe(2) // 番号を指したときは、写さない
    const missing = await t.share(t.cast.doc, { subject: { type: 'link' }, version: 99 })
    expect(missing.status).toBe(422)
    expect((await json(missing)).error).toBe('version_not_found')
    const editorRole = await t.share(t.cast.doc, { subject: { type: 'link' }, role: 'editor' })
    expect(editorRole.status).toBe(422)
    expect((await json(editorRole)).error).toBe('link_role_viewer_only')
  })

  test('the list shows links without their token, and is only for the owner', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const { token } = await t.link(t.cast.doc)
    const res = await t.request('GET', `/artifacts/${t.cast.doc}/shares`)
    const text = await res.text()
    expect(text).not.toContain(token)
    expect(text).not.toContain('link_token')
    const list = JSON.parse(text)
    expect(list.items.filter((i: Loose) => i.subject.type === 'link').length).toBe(1)
    expect(list.metaRev).toBe(await t.metaRev(t.cast.doc))
  })

  test('a link can be re-pinned, switched to latest, shortened and extended', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const v1 = await t.saveVersion(t.cast.doc)
    const { shareId } = await t.link(t.cast.doc, { version: v1 })
    const patch = (body: Record<string, unknown>) =>
      t.metaRev(t.cast.doc).then((metaRev) => t.request('PATCH', `/shares/${shareId}`, { metaRev, ...body }))
    expect((await json(await patch({ version: 'latest' }))).share.version).toBe('latest')
    expect((await json(await patch({ version: v1 }))).share.version).toBe(v1)
    expect((await patch({ version: 42 })).status).toBe(422)
    expect((await patch({ role: 'commenter' })).status).toBe(422)
    const end = new Date(NOW + HOUR).toISOString()
    expect((await json(await patch({ expiresAt: end }))).share.expiresAt).toBe(end)
    expect((await json(await patch({ expiresAt: null }))).share.expiresAt).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// 読んでから書くまでの間の割り込み（書く文の条件が守る）
// ---------------------------------------------------------------------------------------------

describe('changes that race each other', () => {
  test('two requests naming the same outsider at once: one share, one guest row, one audit row', async () => {
    const t = await shareFixture({ atomic: true })
    const start = await t.metaRev(t.cast.doc)
    const body = { metaRev: start, subject: { type: 'user', userId: t.cast.outsider } }
    const results = await Promise.all([
      t.request('POST', `/artifacts/${t.cast.doc}/shares`, body),
      t.request('POST', `/artifacts/${t.cast.doc}/shares`, body),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([201, 409])
    expect((await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.outsider).length).toBe(1)
    expect((await t.db.select().from(orgMembers).where(eq(orgMembers.userId, t.cast.outsider))).length).toBe(2) // 元の組織と、ゲスト
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, 'share.create'))).length).toBe(1)
    expect(await shareEvents(t)).toBe(1) // fix 10: 出来事も、書けた方の1つだけ
    expect(await t.metaRev(t.cast.doc)).toBe(start + 1)
  })

  test('a named share that loses a race adds no guest membership', async () => {
    const t = await shareFixture({ atomic: true })
    const metaRev = await t.metaRev(t.cast.doc)
    // 組織あての共有（読みが少ない）が先に書き、指名の共有は `meta_rev` の照合で書けない。
    const [named, org] = await Promise.all([
      t.request('POST', `/artifacts/${t.cast.doc}/shares`, {
        metaRev,
        subject: { type: 'user', userId: t.cast.outsider },
      }),
      t.request('POST', `/artifacts/${t.cast.doc}/shares`, { metaRev, subject: { type: 'org' } }),
    ])
    expect(org.status).toBe(201)
    expect(named.status).toBe(409)
    const membership = await t.db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.outsider)))
    expect(membership).toEqual([])
    expect((await liveShares(t, t.cast.doc)).some((r) => r.subjectId === t.cast.outsider)).toBe(false)
  })

  test('two changes with the same metaRev: the second is a conflict and writes nothing', async () => {
    const t = await shareFixture({ atomic: true })
    const [row] = (await liveShares(t, t.cast.doc)).filter((r) => r.subjectId === t.cast.viewer)
    const metaRev = await t.metaRev(t.cast.doc)
    const results = await Promise.all([
      t.request('PATCH', `/shares/${row.id}`, { metaRev, role: 'editor' }),
      t.request('PATCH', `/shares/${row.id}`, { metaRev, role: 'commenter' }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, 'share.update'))).length).toBe(1)
    expect(await shareEvents(t)).toBe(1)
    expect(await t.metaRev(t.cast.doc)).toBe(metaRev + 1)
    const revokes = await Promise.all([
      t.request('DELETE', `/shares/${row.id}`),
      t.request('DELETE', `/shares/${row.id}`),
    ])
    expect(revokes.filter((r) => r.status === 200).length).toBe(1)
    expect((await t.db.select().from(auditLog).where(eq(auditLog.action, 'share.revoke'))).length).toBe(1)
    expect(await shareEvents(t)).toBe(2)
    expect(await t.metaRev(t.cast.doc)).toBe(metaRev + 2)
  })

  for (const [what, change, status] of [
    ['metaRev moves on', 'rename', 409],
    ['external sharing is turned off', 'external-off', 403],
    ['the item goes to the trash', 'trash', 404],
    ['the owner is removed from the organization', 'leave', 404],
  ] as const) {
    test(`a link is not created when ${what} while the version is being saved`, async () => {
      const t = await shareFixture({ atomic: true })
      await t.type(t.cast.doc, 'x')
      t.hooks.duringSnapshot = async () => {
        t.hooks.duringSnapshot = null
        if (change === 'rename') {
          await t.db
            .update(artifacts)
            .set({ metaRev: sql`${artifacts.metaRev} + 1` })
            .where(eq(artifacts.id, t.cast.doc))
        } else if (change === 'external-off') {
          await t.setExternalSharing(false)
        } else if (change === 'trash') {
          await t.db
            .update(artifacts)
            .set({ deletedAt: NOW, deletedBy: t.cast.owner })
            .where(eq(artifacts.id, t.cast.doc))
        } else {
          await t.db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, t.cast.owner))
        }
      }
      const res = await t.share(t.cast.doc, { subject: { type: 'link' } })
      expect(res.status).toBe(status)
      expect(await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))).toEqual([])
      expect(await t.db.select().from(auditLog).where(eq(auditLog.action, 'share.create'))).toEqual([])
    })
  }
})

// ---------------------------------------------------------------------------------------------
// 版を写せない部屋（T1-7a: 壊れた記録で編集を止めている部屋、ごみ箱の中）
// ---------------------------------------------------------------------------------------------

describe('a room that cannot take a version', () => {
  /**
   * 共有・所属・`meta_rev`（監査の記録は除く。壊れた部屋は、起きたときに自分で `room.damaged` を残すため。
   * 共有の監査は、別に数える）。
   */
  const sharingRows = async (t: ShareFixture) =>
    JSON.stringify([
      await t.db.select().from(shares),
      await t.db.select().from(orgMembers),
      await t.db.select({ id: artifacts.id, metaRev: artifacts.metaRev }).from(artifacts),
    ])
  let SHARE_AUDITS = 0

  /** 部屋の記録に、読めない行を足して、編集を止めた状態にする（snapshot.test.ts と同じ作り方）。 */
  async function damage(t: ShareFixture) {
    const harness = t.roomFor(t.cast.doc)
    const client = await harness.connect(t.cast.owner)
    client.text.insert(0, 'kept')
    await harness.settle()
    harness.state.storage.sql.exec("INSERT INTO y_log (kind, more, data) VALUES ('u', 0, X'FF')")
    await harness.close(client)
    harness.wake()
  }

  test('a link (latest or current) is not created while editing is stopped (503 room_frozen)', async () => {
    const t = await shareFixture()
    await damage(t)
    SHARE_AUDITS = 0
    const before = await sharingRows(t)
    for (const version of ['latest', 'current']) {
      const res = await t.share(t.cast.doc, { subject: { type: 'link' }, version })
      expect(res.status).toBe(503)
      expect((await json(res)).error).toBe('room_frozen')
    }
    expect(await sharingRows(t)).toBe(before)
    expect(await t.db.select().from(auditLog).where(sql`${auditLog.action} LIKE 'share.%'`)).toHaveLength(SHARE_AUDITS)
    expect(await t.db.select().from(shares).where(eq(shares.subjectType, 'link'))).toEqual([])
    expect(t.tokens).toEqual([])
  })

  test('re-pinning a link to "current" is refused too, and the link stays as it was', async () => {
    const t = await shareFixture()
    await t.type(t.cast.doc, 'x')
    const v = await t.saveVersion(t.cast.doc)
    const { shareId } = await t.link(t.cast.doc, { version: v })
    await damage(t)
    SHARE_AUDITS = 1 // リンクを作ったときの1行だけ
    const before = await sharingRows(t)
    const res = await t.request('PATCH', `/shares/${shareId}`, {
      metaRev: await t.metaRev(t.cast.doc),
      version: 'current',
    })
    expect(res.status).toBe(503)
    expect((await json(res)).error).toBe('room_frozen')
    expect(await sharingRows(t)).toBe(before)
    expect(await t.db.select().from(auditLog).where(sql`${auditLog.action} LIKE 'share.%'`)).toHaveLength(SHARE_AUDITS)
  })
})
