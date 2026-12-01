import { describe, expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { apiKeys, artifacts, attachments, orgMembers, orgs, shares, users } from '../db/schema'
import {
  seedApiKey,
  seedArtifact,
  seedAttachment,
  seedCast,
  seedLinkShare,
  seedMember,
  seedOAuthGrant,
  seedOrg,
  seedShare,
  seedUser,
  seedVersion,
} from '../db/seed'
import { makeDb } from '../test/harness'
import {
  authorize,
  authorizeAccount,
  authorizeLink,
  authorizeMany,
  authorizeOrg,
  authorizeWith,
  collectFacts,
  roomAccess,
} from './index'
import { FACTS_STATEMENT_COUNT } from './resolve'

// 材料集めは、何人ぶん・何個ぶんでも、D1 への問い合わせ1回（db.batch 1つ）。
// 数え方: テストの土台（src/test/harness.ts）が、batch の回数（batches）、batch の外の文（loose）、
// batch の中の文（batchStmts）を数える。1つの文に渡す値が100個を超えると、土台が例外にする（D1 の上限）。

const NOW = 1_800_000_000_000
const session = (userId: string) => ({ via: 'session', userId, loginProvider: 'access' }) as const

describe('one round trip, whatever the number of people and artifacts', () => {
  test('1 person × 1 artifact: one batch, no statement outside it', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    db.resetCounters()
    expect((await authorize(db, session(cast.viewer), cast.doc, 'artifact.read', NOW)).ok).toBe(true)
    expect(db.counters).toMatchObject({ batches: 1, loose: 0, batchStmts: FACTS_STATEMENT_COUNT })
    expect(db.counters).toMatchObject({ insert: 0, update: 0, delete: 0 })
  })

  test('the room asks about 250 people at once: still one batch, the same number of statements', async () => {
    const db = makeDb()
    const org = await seedOrg(db)
    const owner = await seedUser(db)
    await seedMember(db, org, owner)
    const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
    const roles = ['viewer', 'commenter', 'editor'] as const
    const people: string[] = []
    for (let i = 0; i < 250; i++) {
      const user = await seedUser(db)
      people.push(user)
      await seedMember(db, org, user)
      // 4人に1人は、共有なし。
      if (i % 4 !== 3) await seedShare(db, { artifactId: doc, userId: user, role: roles[i % 4], createdBy: owner })
    }
    db.resetCounters()
    const access = await roomAccess(db, doc, [owner, ...people, 'nobody'], NOW)

    // 部屋は、カーソルの名前（users.name）の文を1つ相乗りさせる（T1-9）。batch は1つのまま。
    expect(db.counters).toMatchObject({ batches: 1, loose: 0, batchStmts: FACTS_STATEMENT_COUNT + 1 })
    // 値は、並びの長さによらず、文ごとに数個（D1 の上限は100）。
    expect(db.peakBinds()).toBeLessThan(10)
    expect(access.size).toBe(1 + 250 - 62)
    expect(access.get(owner)).toEqual({
      role: 'owner',
      canEdit: true,
      canComment: true,
      expiresAt: null,
      name: null,
      metaRev: 0,
    })
    expect(access.get(people[0])).toEqual({
      role: 'viewer',
      canEdit: false,
      canComment: false,
      expiresAt: null,
      name: null,
      metaRev: 0,
    })
    expect(access.get(people[1])).toEqual({
      role: 'commenter',
      canEdit: false,
      canComment: true,
      expiresAt: null,
      name: null,
      metaRev: 0,
    })
    expect(access.get(people[2])).toEqual({
      role: 'editor',
      canEdit: true,
      canComment: true,
      expiresAt: null,
      name: null,
      metaRev: 0,
    })
    expect(access.has(people[3])).toBe(false)
    expect(access.has('nobody')).toBe(false)
  })

  test('one person × 300 artifacts: still one batch, the same number of statements', async () => {
    const db = makeDb()
    const org = await seedOrg(db)
    const owner = await seedUser(db)
    const reader = await seedUser(db)
    await seedMember(db, org, owner)
    await seedMember(db, org, reader)
    const ids: string[] = []
    for (let i = 0; i < 300; i++) {
      const id = await seedArtifact(db, { orgId: org, ownerId: owner })
      ids.push(id)
      if (i % 2 === 0) await seedShare(db, { artifactId: id, userId: reader, role: 'viewer', createdBy: owner })
    }
    db.resetCounters()
    const decisions = await authorizeMany(db, session(reader), [...ids, 'no-such-artifact'], 'artifact.read', NOW)

    expect(db.counters).toMatchObject({ batches: 1, loose: 0, batchStmts: FACTS_STATEMENT_COUNT })
    expect(db.peakBinds()).toBeLessThan(10)
    expect(decisions.size).toBe(301)
    expect([...decisions.values()].filter((d) => d.ok).length).toBe(150)
    expect(decisions.get(ids[0])).toMatchObject({ ok: true, role: 'viewer' })
    expect(decisions.get(ids[1])).toMatchObject({ ok: false, status: 404 })
    expect(decisions.get('no-such-artifact')).toMatchObject({ ok: false, status: 404, detail: 'artifact_missing' })
  })

  test('the number of statements does not grow with the size: 1 × 1 and 40 × 40 use the same batch', async () => {
    const db = makeDb()
    const org = await seedOrg(db)
    const users40: string[] = []
    const docs40: string[] = []
    for (let i = 0; i < 40; i++) {
      const user = await seedUser(db)
      users40.push(user)
      await seedMember(db, org, user)
      docs40.push(await seedArtifact(db, { orgId: org, ownerId: user }))
    }
    const counts: unknown[] = []
    for (const n of [1, 40]) {
      db.resetCounters()
      await collectFacts(db, { principals: users40.slice(0, n).map(session), artifactIds: docs40.slice(0, n) })
      counts.push({ ...db.counters })
    }
    expect(counts[0]).toEqual(counts[1])
    expect(counts[0]).toMatchObject({ batches: 1, loose: 0 })
  })

  test('org actions, account actions and public links are one round trip too', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedVersion(db, { artifactId: cast.doc })
    const link = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    for (const run of [
      () => authorizeOrg(db, session(cast.admin), cast.orgId, 'org.settings.manage', NOW),
      () => authorizeAccount(db, session(cast.admin), 'api_key.manage', NOW),
      () => authorizeLink(db, link.tokenHash, NOW),
    ]) {
      db.resetCounters()
      expect((await run()).ok).toBe(true)
      expect(db.counters).toMatchObject({ batches: 1, loose: 0, insert: 0, update: 0, delete: 0 })
    }
  })

  test('a caller’s own statement rides in the same batch (decision and content in one read)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    db.resetCounters()
    const { decision, extras } = await authorizeWith(
      db,
      session(cast.viewer),
      cast.doc,
      'artifact.read',
      NOW,
      db.select({ title: artifacts.title }).from(artifacts).where(eq(artifacts.id, cast.doc)),
    )
    expect(db.counters).toMatchObject({ batches: 1, loose: 0, batchStmts: FACTS_STATEMENT_COUNT + 1 })
    expect(decision.ok).toBe(true)
    expect(extras[0]).toEqual([{ title: cast.doc }])
  })
})

describe('facts come from the rows as they are now', () => {
  test('revoking a share, removing a member, deactivating a user, trashing: the next question sees it', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const ask = (userId: string) => authorize(db, session(userId), cast.doc, 'artifact.read', NOW)

    expect((await ask(cast.editor)).ok).toBe(true)
    await db
      .update(shares)
      .set({ revokedAt: NOW - 1 })
      .where(eq(shares.subjectId, cast.editor))
    expect(await ask(cast.editor)).toMatchObject({ ok: false, status: 404, detail: 'no_role' })

    expect((await ask(cast.commenter)).ok).toBe(true)
    await db
      .update(orgMembers)
      .set({ removedAt: NOW - 1 })
      .where(eq(orgMembers.userId, cast.commenter))
    expect(await ask(cast.commenter)).toMatchObject({ ok: false, status: 404, detail: 'not_member' })

    expect((await ask(cast.viewer)).ok).toBe(true)
    await db.update(users).set({ isActive: false }).where(eq(users.id, cast.viewer))
    expect(await ask(cast.viewer)).toMatchObject({ ok: false, status: 403, reason: 'user_inactive' })

    expect((await ask(cast.owner)).ok).toBe(true)
    await db
      .update(artifacts)
      .set({ deletedAt: NOW - 1 })
      .where(eq(artifacts.id, cast.doc))
    expect(await ask(cast.owner)).toMatchObject({ ok: false, status: 404, detail: 'trashed' })
  })

  test('a share that expires is live until its limit and gone after', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedShare(db, {
      artifactId: cast.doc,
      userId: cast.member,
      role: 'editor',
      expiresAt: NOW + 1000,
      createdBy: cast.owner,
    })
    expect(await authorize(db, session(cast.member), cast.doc, 'content.edit', NOW)).toMatchObject({
      ok: true,
      role: 'editor',
      expiresAt: NOW + 1000,
    })
    expect(await authorize(db, session(cast.member), cast.doc, 'content.edit', NOW + 1000)).toMatchObject({
      ok: false,
      status: 404,
    })
  })

  test('an API key and an OAuth grant are read with the same batch: revoked or expired → 401 at once', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const keyId = await seedApiKey(db, { userId: cast.owner, createdAt: NOW - 1000 })
    const grantId = await seedOAuthGrant(db, { userId: cast.owner, createdAt: NOW - 1000, orgId: cast.orgId })
    const key = { via: 'api_key', userId: cast.owner, credentialId: keyId, scopes: ['artifacts:read'] } as const
    const agent = {
      via: 'oauth',
      userId: cast.owner,
      credentialId: grantId,
      clientId: 'client-1',
      scopes: ['artifacts:read'],
    } as const

    db.resetCounters()
    expect(await authorize(db, key, cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true, role: 'owner' })
    expect(await authorize(db, agent, cast.doc, 'artifact.read', NOW)).toMatchObject({ ok: true, role: 'owner' })
    expect(db.counters).toMatchObject({ batches: 2, loose: 0 })

    await db
      .update(apiKeys)
      .set({ revokedAt: NOW - 1 })
      .where(eq(apiKeys.id, keyId))
    expect(await authorize(db, key, cast.doc, 'artifact.read', NOW)).toMatchObject({
      status: 401,
      detail: 'credential_revoked',
    })
    const thirtyOneDays = 31 * 24 * 3_600_000
    expect(await authorize(db, agent, cast.doc, 'artifact.read', NOW + thirtyOneDays)).toMatchObject({
      status: 401,
      detail: 'credential_expired',
    })
    // 組織に結びついた許可は、ほかの組織の文書には効かない。
    const elsewhere = await seedArtifact(db, { orgId: cast.otherOrgId, ownerId: cast.outsider })
    await seedMember(db, cast.otherOrgId, cast.owner)
    await seedShare(db, { artifactId: elsewhere, userId: cast.owner, role: 'editor', createdBy: cast.outsider })
    expect((await authorize(db, session(cast.owner), elsewhere, 'artifact.read', NOW)).ok).toBe(true)
    expect(await authorize(db, agent, elsewhere, 'artifact.read', NOW)).toMatchObject({
      status: 404,
      detail: 'grant_other_org',
    })
  })

  test('a stored key whose scopes cannot be trusted lets nobody in', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const keyId = await seedApiKey(db, { userId: cast.owner, createdAt: NOW - 1000 })
    await db.run(sql`UPDATE api_keys SET scopes = '["artifacts:read","everything"]' WHERE id = ${keyId}`)
    const key = { via: 'api_key', userId: cast.owner, credentialId: keyId, scopes: ['artifacts:read'] } as const
    expect(await authorize(db, key, cast.doc, 'artifact.read', NOW)).toMatchObject({
      ok: false,
      status: 401,
      detail: 'credential_unreadable',
    })
  })
})

describe('public link — facts by the hash of the token, in one read', () => {
  async function fixture() {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    return { db, cast }
  }

  test('version A is shared by a pinned link; after edits up to version B the link still gives A and A’s attachments only', async () => {
    const { db, cast } = await fixture()
    const a = await seedVersion(db, { artifactId: cast.doc })
    const pinned = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, pinnedVersion: a })
    const latest = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    const ofA = await seedAttachment(db, { artifactId: cast.doc, versionNo: a })
    const b = await seedVersion(db, { artifactId: cast.doc })
    const ofB = await seedAttachment(db, { artifactId: cast.doc, versionNo: b })

    const viaPinned = await authorizeLink(db, pinned.tokenHash, NOW)
    expect(viaPinned).toMatchObject({ ok: true, artifactId: cast.doc, versionNo: a })
    expect(await authorizeLink(db, latest.tokenHash, NOW)).toMatchObject({ ok: true, versionNo: b })
    // 添付は、判定が返した版の番号で引く。A のリンクから、B の添付は引けない。
    if (!viaPinned.ok) throw new Error('unreachable')
    const visible = await db
      .select({ hash: attachments.contentHash })
      .from(attachments)
      .where(
        sql`${attachments.artifactId} = ${viaPinned.artifactId} AND ${attachments.versionNo} = ${viaPinned.versionNo}`,
      )
    expect(visible.map((r) => r.hash)).toEqual([ofA.contentHash])
    expect(visible.map((r) => r.hash)).not.toContain(ofB.contentHash)
  })

  test('nothing saved yet: a "latest" link shows nothing (the draft is not public)', async () => {
    const { db, cast } = await fixture()
    const link = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    expect(await authorizeLink(db, link.tokenHash, NOW)).toMatchObject({
      ok: false,
      status: 404,
      detail: 'no_saved_version',
    })
  })

  test('turning external sharing off stops every link of the org; turning it on resumes them', async () => {
    const { db, cast } = await fixture()
    await seedVersion(db, { artifactId: cast.doc })
    const link = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    expect((await authorizeLink(db, link.tokenHash, NOW)).ok).toBe(true)
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
    expect(await authorizeLink(db, link.tokenHash, NOW)).toMatchObject({ ok: false, detail: 'external_sharing_off' })
    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    expect((await authorizeLink(db, link.tokenHash, NOW)).ok).toBe(true)
  })

  test('revoked, expired, trashed, unknown, or the id of a share used as a token: 404', async () => {
    const { db, cast } = await fixture()
    await seedVersion(db, { artifactId: cast.doc })
    const revoked = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, revokedAt: NOW - 1 })
    const expired = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, expiresAt: NOW - 1 })
    const live = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    expect(await authorizeLink(db, revoked.tokenHash, NOW)).toMatchObject({ ok: false, detail: 'link_revoked' })
    expect(await authorizeLink(db, expired.tokenHash, NOW)).toMatchObject({ ok: false, detail: 'link_expired' })
    expect(await authorizeLink(db, 'f'.repeat(64), NOW)).toMatchObject({ ok: false, detail: 'link_unknown' })
    // D1 に入っているのはハッシュだけ。印そのもの・共有の ID を出しても、当たらない。
    expect(await authorizeLink(db, live.token, NOW)).toMatchObject({ ok: false, detail: 'link_unknown' })
    expect(await authorizeLink(db, live.id, NOW)).toMatchObject({ ok: false, detail: 'link_unknown' })
    await db
      .update(artifacts)
      .set({ deletedAt: NOW - 1 })
      .where(eq(artifacts.id, cast.doc))
    expect(await authorizeLink(db, live.tokenHash, NOW)).toMatchObject({ ok: false, detail: 'trashed' })
  })

  test('the link token is stored as a hash only', async () => {
    const { db, cast } = await fixture()
    const link = await seedLinkShare(db, {
      artifactId: cast.doc,
      createdBy: cast.owner,
      token: 'tok_plain_secret_value',
    })
    const rows = await db.select().from(shares).where(eq(shares.id, link.id))
    expect(JSON.stringify(rows)).not.toContain('tok_plain_secret_value')
    expect(rows[0].linkTokenHash).toMatch(/^[0-9a-f]{64}$/)
  })
})
