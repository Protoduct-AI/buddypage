import { describe, expect, test } from 'bun:test'
import { and, eq, sql } from 'drizzle-orm'
import { MEMBERSHIP_AUDIT_ACTIONS, changeMembership } from '../test/membership-audit'
import { authorize, authorizeOwnershipTransfer } from '../authz'
import { makeDb } from '../test/harness'
import { actorOf } from './actor'
import {
  addGuestIfAbsent,
  addGuestIfAbsentStatement,
  countOwnedArtifacts,
  liveMemberSql,
  namedShareAllowedSql,
  namedShareTarget,
} from './members'
import { artifacts, auditLog, orgMembers, orgs, shares, users } from './schema'
import { type Cast, seedArtifact, seedCast, seedMember, seedShare, seedUser } from './seed'

const NOW = 1_800_000_000_000
const session = (userId: string) => ({ via: 'session', userId, loginProvider: 'access' }) as const
const by = (userId: string) => actorOf(session(userId))

// ---------------------------------------------------------------------------------------------
// 1. 指名の共有の相手（SPEC 9.1「指名で共有すると、相手は、その組織のゲストとして足される」）
// ---------------------------------------------------------------------------------------------

describe('addGuestIfAbsent — a person named in a share becomes a guest of the org, once', () => {
  test('a user who is not in the org is added as a guest and sees exactly what was shared with them', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    // ほかの組織の人。この組織には、所属が無い。
    expect(await authorize(db, session(cast.outsider), cast.doc, 'artifact.read', NOW)).toMatchObject({ status: 404 })
    expect(await namedShareTarget(db, cast.orgId, cast.outsider)).toEqual({
      role: null,
      removed: false,
      outsider: true,
      externalSharingEnabled: true,
      canShare: true,
      block: null,
    })

    db.resetCounters()
    expect(await addGuestIfAbsent(db, cast.orgId, cast.outsider, NOW)).toEqual({
      role: 'guest',
      added: true,
      removed: false,
      outsider: true,
      externalSharingEnabled: true,
      canShare: true,
      block: null,
    })
    expect(db.counters).toMatchObject({ batches: 1, loose: 0 })
    // ゲストになっただけでは、何も見えない。指名の共有があるものだけが見える。
    expect(await authorize(db, session(cast.outsider), cast.doc, 'artifact.read', NOW)).toMatchObject({ status: 404 })
    await seedShare(db, { artifactId: cast.doc, userId: cast.outsider, role: 'commenter', createdBy: cast.owner })
    expect(await authorize(db, session(cast.outsider), cast.doc, 'comment.write', NOW)).toMatchObject({
      ok: true,
      role: 'commenter',
      orgRole: 'guest',
    })
    expect(await authorize(db, session(cast.outsider), cast.trashed, 'artifact.read', NOW)).toMatchObject({
      status: 404,
    })
  })

  test('someone already in the org is left as they are: a member is not lowered, a guest is not raised', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    for (const [userId, role] of [
      [cast.member, 'member'],
      [cast.admin, 'admin'],
      [cast.orgOwner, 'owner'],
      [cast.guestViewer, 'guest'],
    ] as const) {
      expect(await addGuestIfAbsent(db, cast.orgId, userId, NOW)).toMatchObject({
        role,
        added: false,
        removed: false,
        outsider: role === 'guest',
        canShare: true,
      })
    }
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, cast.member))).toHaveLength(1)
  })

  test('a removed person is not brought back by being named in a share, and the share is not to be made', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    expect(await addGuestIfAbsent(db, cast.orgId, cast.removed, NOW)).toMatchObject({
      role: 'member',
      added: false,
      removed: true,
      canShare: false,
      block: 'removed',
    })
    expect((await db.select().from(orgMembers).where(eq(orgMembers.userId, cast.removed)))[0].removedAt).toBe(NOW - 1)
    // 共有の行はある（顔ぶれが、編集の共有を持たせてある）が、相手には何も見えない。
    expect(await authorize(db, session(cast.removed), cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 404,
      detail: 'not_member',
    })
  })

  test('called several times at once: one membership row', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const user = await seedUser(db)
    const results = await Promise.all(Array.from({ length: 6 }, () => addGuestIfAbsent(db, cast.orgId, user, NOW)))
    expect(results.every((r) => r.role === 'guest' && !r.removed && r.canShare)).toBe(true)
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, user))).toHaveLength(1)
  })

  test('an unknown or deactivated user, an unknown org: nobody is added, and no share is to be made', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const before = (await db.select().from(orgMembers)).length
    const fresh = await seedUser(db, { isActive: false })
    for (const [orgId, userId] of [
      [cast.orgId, 'no-such-user'],
      ['no-such-org', cast.outsider],
      [cast.orgId, fresh],
    ]) {
      expect(await addGuestIfAbsent(db, orgId, userId, NOW)).toMatchObject({
        role: null,
        added: false,
        canShare: false,
        block: 'user_unavailable',
      })
    }
    expect((await db.select().from(orgMembers)).length).toBe(before)
  })
})

// SPEC 9.1: 外部共有がオフの間は、組織の外の人への指名の共有を、新しく作れない（理由を出して断る）。
describe('named shares while external sharing is off', () => {
  test('an outsider is not added as a guest, a guest gets no new share; members are unaffected; on again allows both', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const newcomer = await seedUser(db)
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))

    const blocked = { canShare: false, block: 'external_sharing_off', outsider: true, externalSharingEnabled: false }
    expect(await namedShareTarget(db, cast.orgId, newcomer)).toMatchObject({ ...blocked, role: null })
    expect(await addGuestIfAbsent(db, cast.orgId, newcomer, NOW)).toMatchObject({
      ...blocked,
      role: null,
      added: false,
    })
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, newcomer))).toHaveLength(0)
    expect(await addGuestIfAbsent(db, cast.orgId, cast.guestViewer, NOW)).toMatchObject({ ...blocked, role: 'guest' })
    // メンバーへの指名の共有は、オフの間も作れる。
    expect(await addGuestIfAbsent(db, cast.orgId, cast.member, NOW)).toMatchObject({
      role: 'member',
      outsider: false,
      canShare: true,
      block: null,
    })

    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    expect(await addGuestIfAbsent(db, cast.orgId, newcomer, NOW)).toMatchObject({
      role: 'guest',
      added: true,
      canShare: true,
    })
    expect(await addGuestIfAbsent(db, cast.orgId, cast.guestViewer, NOW)).toMatchObject({
      role: 'guest',
      canShare: true,
    })
  })

  test('addGuestIfAbsentStatement adds the guest only when the given condition also holds (fix 15)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const newcomer = await seedUser(db)
    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    await db.batch([addGuestIfAbsentStatement(db, cast.orgId, newcomer, NOW, sql`1 = 0`)] as never)
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, newcomer))).toHaveLength(0)
    await db.batch([addGuestIfAbsentStatement(db, cast.orgId, newcomer, NOW, sql`1 = 1`)] as never)
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, newcomer))).toMatchObject([
      { orgId: cast.orgId, role: 'guest', removedAt: null },
    ])
  })

  test('the share row itself is written only when the share may be made (the condition sits in the INSERT)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const newcomer = await seedUser(db)
    const elsewhere = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    /**
     * 共有の API（routes/shares.ts の POST）が流す形と同じ順: 1つの batch で、先に共有の行を足す文（条件に
     * `namedShareAllowedSql`）、次に「共有の行を足せたときだけ」ゲストとして足す文（`when` に、その行があること。fix 15）。
     */
    const share = async (userId: string) => {
      const id = `share-${userId}-${Math.random()}`
      const created = sql`EXISTS (SELECT 1 FROM "shares" WHERE "id" = ${id})`
      // 共有の行を足す文は、batch の中で流れる形（Drizzle の組み立て）にする。生の `db.run(sql)` は、手元の
      // SQLite では組み立てた時点で流れてしまい、batch の外・前になる（D1 では batch の中）。fix 16 から、土台が断る。
      await db.batch([
        db.insert(shares).select(
          db
            .select({
              id: sql<string>`${id}`.as('id'),
              artifactId: artifacts.id,
              subjectType: sql<string>`'user'`.as('subject_type'),
              subjectId: sql<string>`${userId}`.as('subject_id'),
              role: sql<string>`'viewer'`.as('role'),
              pinnedVersion: sql<null>`NULL`.as('pinned_version'),
              expiresAt: sql<null>`NULL`.as('expires_at'),
              revokedAt: sql<null>`NULL`.as('revoked_at'),
              revokedBy: sql<null>`NULL`.as('revoked_by'),
              linkTokenHash: sql<null>`NULL`.as('link_token_hash'),
              linkTokenEnc: sql<null>`NULL`.as('link_token_enc'),
              createdBy: sql<string>`${cast.owner}`.as('created_by'),
              createdAt: sql<number>`${NOW}`.as('created_at'),
              updatedAt: sql<number>`${NOW}`.as('updated_at'),
            })
            .from(artifacts)
            .where(and(eq(artifacts.id, elsewhere), namedShareAllowedSql(cast.orgId, userId))),
        ),
        addGuestIfAbsentStatement(db, cast.orgId, userId, NOW, created),
      ] as never)
      return (await db.select().from(shares).where(eq(shares.id, id))).length
    }
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
    expect(await share(newcomer)).toBe(0) // 組織の外の人: 作れない
    expect(await share(cast.guestEditor)).toBe(0) // ゲスト: 作れない
    expect(await share(cast.removed)).toBe(0) // 外された人: いつも作れない
    expect(await share(cast.inactive)).toBe(0) // 無効な人: いつも作れない
    expect(await share(cast.member)).toBe(1) // メンバー: 作れる
    expect(await db.select().from(orgMembers).where(eq(orgMembers.userId, newcomer))).toHaveLength(0)

    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    expect(await share(newcomer)).toBe(1)
    expect(await share(cast.guestEditor)).toBe(1)
    expect(await share(cast.removed)).toBe(0)
    expect(await authorize(db, session(newcomer), elsewhere, 'artifact.read', NOW)).toMatchObject({
      ok: true,
      role: 'viewer',
      orgRole: 'guest',
    })
  })
})

// ---------------------------------------------------------------------------------------------
// 2. 人を外す・ゲストに替える（SPEC 9.1「移す先のメンバーを選ばせ、同じ取引で持ち主を移す。選ばなければ断る」）
// ---------------------------------------------------------------------------------------------

/** 表の中身を、まるごと文字にする（「何も変わっていない」を確かめるため）。 */
async function snapshot(db: ReturnType<typeof makeDb>) {
  return JSON.stringify([
    await db.select().from(orgMembers).orderBy(orgMembers.orgId, orgMembers.userId),
    await db.select().from(artifacts).orderBy(artifacts.id),
    await db.select().from(shares).orderBy(shares.id),
    await db.select().from(auditLog).orderBy(auditLog.id),
  ])
}
const ownerOf = async (db: ReturnType<typeof makeDb>, artifactId: string) =>
  (await db.select().from(artifacts).where(eq(artifacts.id, artifactId)))[0]
const membership = async (db: ReturnType<typeof makeDb>, cast: Cast, userId: string) =>
  (
    await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, cast.orgId), eq(orgMembers.userId, userId)))
  )[0]

describe('changeMembership — removing a person or turning them into a guest moves what they own, in the same transaction', () => {
  test('removing the owner of two artifacts (one in the trash) moves both to the chosen member and removes the person', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    expect(await countOwnedArtifacts(db, cast.orgId, cast.owner)).toBe(2)
    db.resetCounters()
    const result = await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.owner,
      change: 'remove',
      transferTo: cast.member,
      actor: by(cast.admin),
      now: NOW,
    })
    // 1つの batch（D1 では1つの取引）。batch の外の文は無い。
    expect(db.counters).toMatchObject({ batches: 1, loose: 0 })
    expect(result).toEqual({
      ok: true,
      moved: 2,
      movedArtifactIds: expect.arrayContaining([cast.doc, cast.trashed]),
      membership: { role: 'member', removed: true },
      // 持ち主には、自分あての指名の共有が無い。キーと許可は、渡さなければ取り消さない（直しの一覧の 60）。
      sharesRevoked: 0,
      revokedShareArtifactIds: [],
      keysRevoked: 0,
      revokedGrantIds: [],
    })
    // 持ち主が移った（ごみ箱の中のものも）。meta_rev が1進み、updated_at は変わらない。
    for (const id of [cast.doc, cast.trashed]) {
      const row = await ownerOf(db, id)
      expect(row).toMatchObject({ ownerId: cast.member, metaRev: 1 })
      expect(row.updatedAt).not.toBe(NOW)
    }
    expect(await ownerOf(db, cast.trashed)).toMatchObject({ deletedAt: NOW - 1 })
    expect(await countOwnedArtifacts(db, cast.orgId, cast.owner)).toBe(0)
    // 新しい持ち主は、持ち主として使える。外された人は、何もできない。移した管理者は、読めないまま。
    expect(await authorize(db, session(cast.member), cast.doc, 'share.widen', NOW)).toMatchObject({
      ok: true,
      role: 'owner',
    })
    expect(await authorize(db, session(cast.member), cast.trashed, 'artifact.restore', NOW)).toMatchObject({ ok: true })
    expect(await authorize(db, session(cast.owner), cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 404,
      detail: 'not_member',
    })
    expect(await authorize(db, session(cast.admin), cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 404,
    })
    // ほかの人への共有は、そのまま効く。
    expect(await authorize(db, session(cast.editor), cast.doc, 'content.edit', NOW)).toMatchObject({
      ok: true,
      role: 'editor',
    })
  })

  test('the audit log gets one row per moved artifact and one for the membership change — who, from, to, how many', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.owner,
      change: 'guest',
      transferTo: cast.admin,
      actor: by(cast.admin),
      now: NOW,
    })
    const rows = await db.select().from(auditLog).orderBy(auditLog.action, auditLog.targetId)
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row).toMatchObject({ orgId: cast.orgId, actorVia: 'session', actorUserId: cast.admin, createdAt: NOW })
      expect(row.id).toMatch(/^[0-9a-f]{32}$/)
    }
    expect(new Set(rows.map((r) => r.id)).size).toBe(3)
    const transfers = rows.filter((r) => r.action === MEMBERSHIP_AUDIT_ACTIONS.transfer)
    expect(transfers.map((r) => [r.targetType, r.targetId, r.artifactId, r.detail]).sort()).toEqual(
      [
        [
          'artifact',
          cast.doc,
          cast.doc,
          { from: cast.owner, to: cast.admin, reason: 'org.member.to_guest', trashed: false },
        ],
        [
          'artifact',
          cast.trashed,
          cast.trashed,
          { from: cast.owner, to: cast.admin, reason: 'org.member.to_guest', trashed: true },
        ],
      ].sort(),
    )
    const change = rows.find((r) => r.action === MEMBERSHIP_AUDIT_ACTIONS.guest)
    expect(change).toMatchObject({
      targetType: 'user',
      targetId: cast.owner,
      artifactId: null,
      detail: { moved: 2, to: cast.admin },
    })
    // 管理者が、自分を移す先に選んだ: 管理者のものになり、読める。だれがしたかは、監査の記録にある。
    expect(await authorize(db, session(cast.admin), cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: true,
      role: 'owner',
    })
    // ゲストに替えた前の持ち主は、自分の作った文書を、もう使えない（指名の共有が無いので）。
    expect(await membership(db, cast, cast.owner)).toMatchObject({ role: 'guest', removedAt: null })
    expect(await authorize(db, session(cast.owner), cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  test('a share the new owner already had on a moved artifact is revoked (it would come back to life if ownership moved again)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    // cast.editor は、doc とごみ箱の文書に、編集の共有を持っている。
    await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.owner,
      change: 'remove',
      transferTo: cast.editor,
      actor: by(cast.admin),
      now: NOW,
    })
    const mine = await db.select().from(shares).where(eq(shares.subjectId, cast.editor))
    expect(mine).toHaveLength(2)
    for (const row of mine) expect(row).toMatchObject({ revokedAt: NOW, revokedBy: cast.admin, updatedAt: NOW })
    // ほかの人あての共有は、取り消さない。
    const others = await db.select().from(shares).where(eq(shares.subjectId, cast.viewer))
    expect(others.every((row) => row.revokedAt === null)).toBe(true)
    expect(await authorize(db, session(cast.editor), cast.doc, 'meta.rename', NOW)).toMatchObject({
      ok: true,
      role: 'owner',
    })
  })

  test('someone who owns nothing is removed or turned into a guest without a recipient', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    expect(await countOwnedArtifacts(db, cast.orgId, cast.viewer)).toBe(0)
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.viewer,
        change: 'guest',
        transferTo: null,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toEqual({
      ok: true,
      moved: 0,
      movedArtifactIds: [],
      membership: { role: 'guest', removed: false },
      // ゲストに替えるだけなら、指名の共有は残す（直しの一覧の 60）。
      sharesRevoked: 0,
      revokedShareArtifactIds: [],
      keysRevoked: 0,
      revokedGrantIds: [],
    })
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.commenter,
        change: 'remove',
        transferTo: null,
        actor: by(cast.orgOwner),
        now: NOW,
      }),
    ).toEqual({
      ok: true,
      moved: 0,
      movedArtifactIds: [],
      membership: { role: 'member', removed: true },
      // 外すと、その人あての指名の共有（doc と、ごみ箱の中の trashed）を取り消す（直しの一覧の 60）。
      sharesRevoked: 2,
      revokedShareArtifactIds: expect.arrayContaining([cast.doc, cast.trashed]),
      keysRevoked: 0,
      revokedGrantIds: [],
    })
    // 監査の記録は、所属の変更の1行ずつと、外したときに取り消した共有の1行ずつ。
    expect((await db.select().from(auditLog)).map((r) => [r.action, r.targetId, r.detail]).sort()).toEqual(
      [
        ['org.member.to_guest', cast.viewer, { moved: 0, to: null }],
        ['org.member.remove', cast.commenter, { moved: 0, to: null }],
        ['share.revoke', expect.any(String), { subjectType: 'user', role: 'commenter', reason: 'org.member.remove' }],
        ['share.revoke', expect.any(String), { subjectType: 'user', role: 'commenter', reason: 'org.member.remove' }],
      ].sort(),
    )
    // もう外した人を、もう1度外す: 何も変わらない。監査の記録も増えない。
    const before = await snapshot(db)
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.commenter,
        change: 'remove',
        transferTo: null,
        actor: by(cast.admin),
        now: NOW + 5,
      }),
    ).toMatchObject({ ok: true, moved: 0 })
    expect(await snapshot(db)).toBe(before)
  })

  test('the leftovers of someone already removed or already a guest can be moved the same way', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const leftRemoved = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.removed })
    const leftGuest = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.guestNoShare })
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.removed,
        change: 'remove',
        transferTo: cast.member,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({ ok: true, moved: 1, movedArtifactIds: [leftRemoved], membership: { removed: true } })
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.guestNoShare,
        change: 'guest',
        transferTo: cast.member,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({
      ok: true,
      moved: 1,
      movedArtifactIds: [leftGuest],
      membership: { role: 'guest', removed: false },
    })
    expect((await ownerOf(db, leftRemoved)).ownerId).toBe(cast.member)
    expect((await ownerOf(db, leftGuest)).ownerId).toBe(cast.member)
    // 外された人の所属は、そのまま（入れた時刻も変わらない）。
    expect((await membership(db, cast, cast.removed)).removedAt).toBe(NOW - 1)
  })
})

describe('changeMembership — when it refuses, nothing at all has changed', () => {
  async function refusal(
    input: Partial<Parameters<typeof changeMembership>[1]> & { userId?: string },
    prepare?: (
      db: ReturnType<typeof makeDb>,
      cast: Cast,
    ) => Promise<Partial<Parameters<typeof changeMembership>[1]> | undefined>,
  ) {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const extra = (await prepare?.(db, cast)) ?? {}
    const before = await snapshot(db)
    const result = await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.owner,
      change: 'remove',
      transferTo: cast.member,
      actor: by(cast.admin),
      now: NOW,
      ...input,
      ...extra,
    })
    // 所属も、持ち主も、共有も、監査の記録も、1字も変わっていない。
    expect(await snapshot(db)).toBe(before)
    return { result, cast, db }
  }

  test('the person owns artifacts and no recipient was chosen → has_artifacts, with the number', async () => {
    for (const change of ['remove', 'guest'] as const) {
      const { result } = await refusal({ change, transferTo: null })
      expect(result).toEqual({ ok: false, block: 'has_artifacts', owned: 2 })
    }
  })

  test('the recipient is the same person → same_person', async () => {
    const { result } = await refusal({}, async (_db, cast) => ({ transferTo: cast.owner }))
    expect(result).toEqual({ ok: false, block: 'same_person', owned: 2 })
  })

  test.each([
    ['a guest', (c: Cast) => c.guestEditor],
    ['a removed member', (c: Cast) => c.removed],
    ['a deactivated member', (c: Cast) => c.inactive],
    ['a person of another org', (c: Cast) => c.outsider],
    ['an unknown id', () => 'no-such-user'],
  ])('the recipient is %s → recipient_not_eligible', async (_label, pick) => {
    for (const change of ['remove', 'guest'] as const) {
      const { result } = await refusal({ change }, async (_db, cast) => ({ transferTo: pick(cast) }))
      expect(result).toEqual({ ok: false, block: 'recipient_not_eligible', owned: 2 })
    }
  })

  test.each([
    ['a member', (c: Cast) => c.member],
    ['a guest', (c: Cast) => c.guestEditor],
    ['the person themself (a member)', (c: Cast) => c.owner],
    ['an admin who was removed', (c: Cast) => c.removed],
    ['an owner of another org', (c: Cast) => c.outsider],
    ['an unknown id', () => 'no-such-user'],
  ])('the actor is %s, not a live admin of this org → not_allowed', async (_label, pick) => {
    const { result } = await refusal({}, async (db, cast) => {
      // 外された人を、役割だけ admin にしておく（外されていれば、管理者ではない）。
      await db.update(orgMembers).set({ role: 'admin' }).where(eq(orgMembers.userId, cast.removed))
      return { actor: by(pick(cast)) }
    })
    expect(result).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
  })

  test.each(['api_key', 'oauth'] as const)(
    'an admin acting through %s cannot bypass the session check',
    async (via) => {
      const { result } = await refusal({}, async (_db, cast) => ({
        actor: actorOf(
          via === 'oauth'
            ? { via, userId: cast.admin, credentialId: 'credential', scopes: [], clientId: 'client' }
            : { via, userId: cast.admin, credentialId: 'credential', scopes: [] },
        ),
      }))
      expect(result).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
    },
  )

  test('a supplied recipient must be valid even if there are no artifacts to move', async () => {
    const { result } = await refusal({}, async (_db, cast) => ({
      userId: cast.viewer,
      transferTo: cast.guestEditor,
    }))
    expect(result).toEqual({ ok: false, block: 'recipient_not_eligible', owned: 0 })
  })

  test('a deactivated admin is not an admin', async () => {
    const { result } = await refusal({}, async (db, cast) => {
      await db.update(users).set({ isActive: false }).where(eq(users.id, cast.admin))
    })
    expect(result).toMatchObject({ ok: false, block: 'not_allowed' })
  })

  test('an authorized admin gets not_member for a missing member and not_allowed for a missing org', async () => {
    expect((await refusal({}, async (_db, cast) => ({ userId: cast.outsider }))).result).toMatchObject({
      ok: false,
      block: 'not_member',
    })
    expect((await refusal({ userId: 'no-such-user' })).result).toMatchObject({ ok: false, block: 'not_member' })
    expect((await refusal({ orgId: 'no-such-org' })).result).toEqual({ ok: false, block: 'not_allowed', owned: 0 })
  })

  test('the only live owner of the org cannot be removed or turned into a guest → last_owner', async () => {
    for (const change of ['remove', 'guest'] as const) {
      // 持ち物が無くても、持ち物を移す先を選んでも、断る。
      // owner にかかわる変更は owner だけ（直しの一覧の 47）。管理者は、その前に owner_required で断られる。
      const byAdmin = await refusal({ change }, async (_db, cast) => ({ userId: cast.orgOwner, transferTo: null }))
      expect(byAdmin.result).toEqual({ ok: false, block: 'owner_required', owned: 0 })
      const { result } = await refusal({ change }, async (_db, cast) => ({
        userId: cast.orgOwner,
        transferTo: null,
        actor: by(cast.orgOwner),
      }))
      expect(result).toEqual({ ok: false, block: 'last_owner', owned: 0 })
      const withDocs = await refusal({ change }, async (db, cast) => {
        await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.orgOwner })
        return { userId: cast.orgOwner, transferTo: cast.member, actor: by(cast.orgOwner) }
      })
      expect(withDocs.result).toEqual({ ok: false, block: 'last_owner', owned: 1 })
      // owner が、自分を外そうとしても、同じ。
      const self = await refusal({ change }, async (_db, cast) => ({
        userId: cast.orgOwner,
        transferTo: null,
        actor: by(cast.orgOwner),
      }))
      expect(self.result).toMatchObject({ ok: false, block: 'last_owner' })
    }
  })

  test('another owner who is removed or deactivated does not count: the live one is still the last', async () => {
    const { result } = await refusal({}, async (db, cast) => {
      const gone = await seedUser(db)
      const off = await seedUser(db, { isActive: false })
      await seedMember(db, cast.orgId, gone, 'owner', { removedAt: NOW - 1 })
      await seedMember(db, cast.orgId, off, 'owner')
      return { userId: cast.orgOwner, transferTo: null, actor: by(cast.orgOwner) }
    })
    expect(result).toMatchObject({ ok: false, block: 'last_owner' })
  })
})

describe('changeMembership — the last-owner rule in the cases where it must not block', () => {
  test('with a second live owner, an owner can be removed; then the remaining one is the last', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const second = await seedUser(db)
    await seedMember(db, cast.orgId, second, 'owner')
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.orgOwner,
        change: 'remove',
        transferTo: null,
        actor: by(second),
        now: NOW,
      }),
    ).toMatchObject({ ok: true, membership: { role: 'owner', removed: true } })
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: second,
        change: 'guest',
        transferTo: null,
        actor: by(second),
        now: NOW,
      }),
    ).toMatchObject({ ok: false, block: 'last_owner' })
  })

  // SPEC_open_abuse_v01 の TU-2b: 無効にされた owner も、ほかに生きている owner が居なければ外せない（owner の居ない組織を
  // 作らない）。ほかに生きている owner が居れば、今までどおり管理者が片づけられる。
  test('a deactivated owner cannot be removed while no other live owner exists (TU-2b)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await db.update(users).set({ isActive: false }).where(eq(users.id, cast.orgOwner))
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.orgOwner,
        change: 'remove',
        transferTo: null,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({ ok: false, block: 'last_owner' })
  })

  test('a deactivated owner can be removed by an admin when another live owner exists', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, cast.orgId), eq(orgMembers.userId, cast.member)))
    await db.update(users).set({ isActive: false }).where(eq(users.id, cast.orgOwner))
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.orgOwner,
        change: 'remove',
        transferTo: null,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({ ok: true, membership: { removed: true } })
  })

  test('an admin can leave on their own (they are not the owner)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const mine = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.admin })
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.admin,
        change: 'remove',
        transferTo: cast.member,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({ ok: true, moved: 1, movedArtifactIds: [mine], membership: { removed: true } })
    expect((await ownerOf(db, mine)).ownerId).toBe(cast.member)
  })
})

describe('changeMembership — only this org, only this person', () => {
  test('artifacts the person owns in another org, and other people’s artifacts, are not touched', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedMember(db, cast.otherOrgId, cast.owner)
    const elsewhere = await seedArtifact(db, { orgId: cast.otherOrgId, ownerId: cast.owner })
    const someoneElses = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.editor })
    const result = await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.owner,
      change: 'remove',
      transferTo: cast.member,
      actor: by(cast.admin),
      now: NOW,
    })
    expect(result).toMatchObject({ ok: true, moved: 2 })
    expect(await ownerOf(db, elsewhere)).toMatchObject({ ownerId: cast.owner, metaRev: 0 })
    expect(await ownerOf(db, someoneElses)).toMatchObject({ ownerId: cast.editor, metaRev: 0 })
    // ほかの組織での所属は、そのまま。
    const other = await db
      .select()
      .from(orgMembers)
      .where(and(eq(orgMembers.orgId, cast.otherOrgId), eq(orgMembers.userId, cast.owner)))
    expect(other[0].removedAt).toBeNull()
  })
})

describe('changeMembership — while artifacts are being created at the same time', () => {
  test('an artifact that appears between the caller’s count and the change is moved too, or the change is refused — never left behind', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    // 画面は「持ち物は0」と見て、移す先を選ばずに外そうとする。その間に、相手が文書を1つ作る。
    expect(await countOwnedArtifacts(db, cast.orgId, cast.viewer)).toBe(0)
    const late = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.viewer })
    const before = await snapshot(db)
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.viewer,
        change: 'remove',
        transferTo: null,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toEqual({ ok: false, block: 'has_artifacts', owned: 1 })
    expect(await snapshot(db)).toBe(before)
    // 移す先を選び直すと、後から出てきた文書も一緒に移る。
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.viewer,
        change: 'remove',
        transferTo: cast.member,
        actor: by(cast.admin),
        now: NOW,
      }),
    ).toMatchObject({ ok: true, moved: 1, movedArtifactIds: [late] })
  })

  test('an artifact that slips in between the statements of the change leaves the membership unchanged (the membership statement looks again)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    // D1 は batch を1つの取引として流すので、文と文の間には、ほかの要求の文は入れない（手元の土台も、fix 16 から
    // 同じ）。ここでは、守りを重ねてあることを見るために、所属を変える文の直前に、同じ取引の中で文書を1つ作る
    // （D1 では起きない場面）。それでも「持ち物が残ったまま外す」にならないこと。
    const realBatch = db.batch.bind(db)
    ;(db as { batch: unknown }).batch = async (statements: { _prepare(): unknown }[]) => {
      const wrapped = statements.map((statement, index) =>
        index === statements.length - 2
          ? {
              _prepare: () => {
                db.run(sql`
                  INSERT INTO artifacts (id, org_id, owner_id, kind, title, meta_rev, current_version, created_at, updated_at)
                  VALUES ('slipped-in', ${cast.orgId}, ${cast.viewer}, 'doc', '', 0, 0, ${NOW}, ${NOW})`)
                return statement._prepare()
              },
            }
          : statement,
      )
      return realBatch(wrapped as never)
    }
    const result = await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.viewer,
      change: 'remove',
      transferTo: cast.member,
      actor: by(cast.admin),
      now: NOW,
    })
    expect(result).toMatchObject({ ok: false, block: 'conflict' })
    expect((await membership(db, cast, cast.viewer)).removedAt).toBeNull()
    expect((await ownerOf(db, 'slipped-in')).ownerId).toBe(cast.viewer)
  })

  test('liveMemberSql: an artifact is not inserted for an owner who is no longer a live member (the condition for the create statement)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    /** 作る API が流す形: 判定を通った後の INSERT に、条件を入れる。 */
    const create = async (id: string, ownerId: string, orgId = cast.orgId) => {
      await db.run(sql`
        INSERT INTO artifacts (id, org_id, owner_id, kind, title, meta_rev, current_version, created_at, updated_at)
        SELECT ${id}, ${orgId}, ${ownerId}, 'doc', '', 0, 0, ${NOW}, ${NOW}
        WHERE ${liveMemberSql(orgId, ownerId)}`)
      return (await db.select().from(artifacts).where(eq(artifacts.id, id))).length
    }
    expect(await create('by-member', cast.viewer)).toBe(1)
    // 判定を通った直後に、外された・ゲストに替えられた・無効にされた。
    await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.viewer,
      change: 'remove',
      transferTo: cast.member,
      actor: by(cast.admin),
      now: NOW,
    })
    expect(await create('after-removal', cast.viewer)).toBe(0)
    await changeMembership(db, {
      orgId: cast.orgId,
      userId: cast.commenter,
      change: 'guest',
      transferTo: null,
      actor: by(cast.admin),
      now: NOW,
    })
    expect(await create('after-guest', cast.commenter)).toBe(0)
    expect(await create('by-inactive', cast.inactive)).toBe(0)
    expect(await create('by-outsider', cast.outsider)).toBe(0)
    expect(await create('in-own-org', cast.outsider, cast.otherOrgId)).toBe(1)
    // 外された人の持ち物は、残っていない。
    expect(await countOwnedArtifacts(db, cast.orgId, cast.viewer)).toBe(0)
  })
})

describe('authorizeOwnershipTransfer + changeMembership — the two steps the settings API takes', () => {
  test('an admin passes the decision and the change goes through; a member is stopped at the decision', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const transfer = { fromUserId: cast.owner, toUserId: cast.member }
    db.resetCounters()
    expect(await authorizeOwnershipTransfer(db, session(cast.admin), cast.orgId, transfer, NOW)).toEqual({
      ok: true,
      orgRole: 'admin',
    })
    expect(db.counters).toMatchObject({ batches: 1, loose: 0 })
    expect(await authorizeOwnershipTransfer(db, session(cast.member), cast.orgId, transfer, NOW)).toMatchObject({
      ok: false,
      kind: 'access',
      decision: { status: 403, reason: 'role_insufficient' },
    })
    expect(
      await authorizeOwnershipTransfer(
        db,
        session(cast.admin),
        cast.orgId,
        { ...transfer, toUserId: cast.guestEditor },
        NOW,
      ),
    ).toEqual({ ok: false, kind: 'invalid', problem: 'recipient_not_eligible' })
    // 判定を通さずに書き込みを呼んでも、管理者でなければ、書き込みの側が断る。
    expect(
      await changeMembership(db, {
        orgId: cast.orgId,
        userId: cast.owner,
        change: 'remove',
        transferTo: cast.member,
        actor: by(cast.member),
        now: NOW,
      }),
    ).toMatchObject({ ok: false, block: 'not_allowed' })
  })
})
