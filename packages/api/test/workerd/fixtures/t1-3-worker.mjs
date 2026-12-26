// テスト用の小さな Worker（test/workerd/db.test.ts だけが使う。配布しない。型の検査の対象外）。
// 表・ensureUser・権限の関数を、本物の workerd の D1 の上で動かして、結果を JSON で返す。
// 本体のコード（src/）を読み込むだけで、ここに判定の中身は書かない。

import { eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { previewUpsert } from '../../../src/lib/preview/store.ts'
import { createArtifactPreviewRoutes } from '../../../src/routes/artifact-previews.ts'
import {
  authorize,
  authorizeLink,
  authorizeMany,
  authorizeOrg,
  authorizeOwnershipTransfer,
  roomAccess,
  visibleArtifacts,
} from '../../../src/authz/index.ts'
import { actorOf } from '../../../src/db/actor.ts'
import { primaryDb, primaryOnly } from '../../../src/db/client.ts'
import { ensureUser } from '../../../src/db/ensure-user.ts'
import { addGuestIfAbsent, countOwnedArtifacts, liveMemberSql } from '../../../src/db/members.ts'
import { changeMembership } from '../../../src/test/membership-audit.ts'
import {
  apiKeys,
  artifacts,
  auditLog,
  events,
  oauthGrants,
  orgMembers,
  orgs,
  shares,
  users,
  versions,
} from '../../../src/db/schema.ts'
import {
  seedApiKey,
  seedArtifact,
  seedCast,
  seedLinkShare,
  seedMember,
  seedOAuthGrant,
  seedOrg,
  seedShare,
  seedUser,
  seedVersion,
} from '../../../src/db/seed.ts'

const NOW = 1_800_000_000_000
const session = (userId) => ({ via: 'session', userId, loginProvider: 'access' })

/** D1 の束ねを包んで、呼ばれ方を数える: batch の回数、batch の外で動いた文、Sessions API を開いた回数。 */
function counting(binding) {
  const counts = { batches: 0, batchStatements: 0, loose: 0, sessions: 0 }
  const native = new WeakMap()
  const wrap = (statement) => {
    const loose = (call) => {
      counts.loose++
      return call()
    }
    const wrapped = {
      bind: (...values) => wrap(statement.bind(...values)),
      all: () => loose(() => statement.all()),
      run: () => loose(() => statement.run()),
      raw: (options) => loose(() => statement.raw(options)),
      first: (column) => loose(() => (column === undefined ? statement.first() : statement.first(column))),
    }
    native.set(wrapped, statement)
    return wrapped
  }
  const db = {
    prepare: (query) => wrap(binding.prepare(query)),
    batch: (statements) => {
      counts.batches++
      counts.batchStatements += statements.length
      return binding.batch(statements.map((s) => native.get(s) ?? s))
    },
    withSession: () => {
      counts.sessions++
      throw new Error('a D1 session was opened')
    },
  }
  return { db, counts }
}

/** エラーの文を、原因までたどって1つにする。 */
async function failure(run) {
  try {
    await run()
    return null
  } catch (error) {
    const messages = []
    for (let e = error; e instanceof Error; e = e.cause) messages.push(e.message)
    return messages.join(' | ')
  }
}

const scenarios = {
  /** 移行が当たっていること: 表と、UPDATE を止めるトリガー。 */
  async schema(env) {
    const master = await env.DB.prepare(
      "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
    ).all()
    const applied = await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all()
    return {
      tables: master.results.filter((r) => r.type === 'table').map((r) => r.name),
      triggers: master.results.filter((r) => r.type === 'trigger').map((r) => r.name),
      indexes: master.results.filter((r) => r.type === 'index').length,
      applied: applied.results.map((r) => r.name),
    }
  },

  /** 外部キー・一意・値の決まり・書き換え禁止が、D1 で実際に効くこと。 */
  async constraints(env) {
    const db = primaryDb(env.DB)
    const cast = await seedCast(db, { now: NOW })
    await seedVersion(db, { artifactId: cast.doc })
    const pragma = await env.DB.prepare('PRAGMA foreign_keys').all()
    return {
      foreignKeysPragma: pragma.results,
      foreignKey: await failure(() => seedArtifact(db, { orgId: 'no-such-org', ownerId: cast.owner })),
      unique: await failure(() => seedUser(db, { loginProvider: 'access', externalId: `ext-${cast.owner}` })),
      check: await failure(() => seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'nope' })),
      // TC-1: 古い列の CHECK（doc・board・page）も、D1 で効いたまま。
      legacyCheck: await failure(() =>
        seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, kind: 'doc', kindLegacy: 'sheet' }),
      ),
      notNull: await failure(() =>
        db.run(
          sql`INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, created_at) VALUES ('k', ${cast.owner}, 'n', 'p', ${'a'.repeat(64)}, '[]', 1)`,
        ),
      ),
      plainSecret: await failure(() =>
        db.run(
          sql`INSERT INTO api_keys (id, user_id, name, prefix, hash, scopes, created_at, expires_at) VALUES ('k', ${cast.owner}, 'n', 'p', 'appk_secret_in_the_clear', '[]', 1, 2)`,
        ),
      ),
      immutableVersion: await failure(() =>
        db.update(versions).set({ storageKey: 'other' }).where(eq(versions.artifactId, cast.doc)),
      ),
      versionsLeft: (await db.select().from(versions).where(eq(versions.artifactId, cast.doc))).length,
      // 外部キーを切ろうとしても、切れない（D1 は、問い合わせごとの取引の中で動く）。
      afterPragmaOff: await failure(async () => {
        await env.DB.prepare('PRAGMA foreign_keys = OFF').run()
        await seedArtifact(db, { orgId: 'no-such-org', ownerId: cast.owner })
      }),
    }
  },

  /** batch は1つの取引: 途中の文が失敗したら、前の文も残らない（ensureUser が頼る）。 */
  async batchIsAtomic(env) {
    const db = primaryDb(env.DB)
    const id = `atomic-${crypto.randomUUID()}`
    const error = await failure(() =>
      db.batch([
        db.insert(users).values({ id, loginProvider: 'access', externalId: id }),
        db.insert(orgMembers).values({ orgId: 'no-such-org', userId: id, role: 'member' }),
      ]),
    )
    return { error, userLeft: (await db.select().from(users).where(eq(users.id, id))).length }
  },

  /** ensureUser を、同じ人で同時に10回、呼ぶ（クラウド版の形: 人ごとに組織）。 */
  async ensureConcurrent(env) {
    const { db: counted, counts } = counting(env.DB)
    const db = primaryDb(counted)
    const tag = crypto.randomUUID()
    const same = { loginProvider: 'clerk', externalId: `same-${tag}`, verifiedEmail: 'same@example.com' }
    const results = await Promise.all(Array.from({ length: 10 }, () => ensureUser(db, same, { orgMode: 'personal' })))
    const userId = results[0].user.id
    const again = { ...counts }
    await ensureUser(db, same, { orgMode: 'personal' })
    // もう居る人の呼び出しは、読むだけの問い合わせ1回。
    const secondCall = { batches: counts.batches - again.batches, loose: counts.loose - again.loose }
    return {
      allOk: results.every((r) => r.ok),
      distinctUsers: new Set(results.map((r) => r.user.id)).size,
      created: results.filter((r) => r.created).length,
      userRows: (await db.select().from(users).where(eq(users.externalId, same.externalId))).length,
      personalOrgs: (await db.select().from(orgs).where(eq(orgs.personalOwnerId, userId))).length,
      memberships: (await db.select().from(orgMembers).where(eq(orgMembers.userId, userId))).length,
      role: results[0].org.role,
      secondCall,
      sessions: counts.sessions,
    }
  },

  /** セルフホストの owner: 設定したメールの人だけ。設定が使えなければ、誰も入れない。 */
  async bootstrapOwner(env) {
    const { db: counted, counts } = counting(env.DB)
    const db = primaryDb(counted)
    const tag = crypto.randomUUID()
    const ownerEmail = `Owner-${tag}@Example.com`
    const person = (n, verifiedEmail) => ({ loginProvider: 'access', externalId: `${n}-${tag}`, verifiedEmail })
    const single = (bootstrapOwnerEmail) => ({ orgMode: 'single', bootstrapOwnerEmail })
    const rowsOfTag = async () =>
      (
        await db
          .select()
          .from(users)
          .where(sql`${users.externalId} LIKE ${`%-${tag}`}`)
      ).length

    // 設定が無い・置き換え前の値のまま: 誰も入れない。D1 に触らない。
    const before = { ...counts }
    const refused = []
    for (const value of [undefined, 'REPLACE_WITH_OWNER_EMAIL', 'not-an-email']) {
      refused.push(await ensureUser(db, person('early', ownerEmail), single(value)))
    }
    const refusedCalls = { batches: counts.batches - before.batches, loose: counts.loose - before.loose }
    const rowsAfterRefusal = await rowsOfTag()

    // 別の人が先に入る → member。
    const first = await ensureUser(db, person('first', `first-${tag}@example.com`), single(ownerEmail))
    // 設定したメールを持つ、別の ID の4人と、もう1人が、同時に入る → owner は、4人のうちの1人だけ
    // （Access に複数の IdP を付けると、同じメールの別の ID が来うる。メールで owner になれるのは、最初の1人）。
    const together = await Promise.all([
      ...[0, 1, 2, 3].map((n) => ensureUser(db, person(`owner${n}`, `owner-${tag}@example.com`), single(ownerEmail))),
      ensureUser(db, person('other', `other-${tag}@example.com`), single(ownerEmail)),
    ])
    const candidates = together.slice(0, 4)
    const winner = candidates.find((r) => r.org.role === 'owner')
    const winnerIndex = candidates.indexOf(winner)
    // owner の本人が、同時に3回入り直す → 答えは同じ。後から来た同じメールの人は、member。
    const again = await Promise.all(
      [0, 1, 2].map(() =>
        ensureUser(db, person(`owner${winnerIndex}`, `owner-${tag}@example.com`), single(ownerEmail)),
      ),
    )
    const latecomer = await ensureUser(db, person('owner9', `owner-${tag}@example.com`), single(ownerEmail))

    // 前から member として居た人: 設定がその人のメールになっても、owner が居る間は member のまま。
    const late = `late-${tag}@example.com`
    const lateBefore = await ensureUser(db, person('late', late), single(ownerEmail))
    const lateWhileOwner = await ensureUser(db, person('late', late), single(late))
    // owner が外された後は、設定した人が次に入ると、owner になる（同じ人の行のまま）。
    await db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, winner.user.id))
    const lateAfter = await ensureUser(db, person('late', late), single(late))
    const liveOwners = await db.select({ userId: orgMembers.userId }).from(orgMembers).where(
      // セルフホストの組織（instance）の中だけを数える（ほかの場面が、ほかの組織に owner を作っている）。
      sql`${orgMembers.role} = 'owner' AND ${orgMembers.removedAt} IS NULL AND ${orgMembers.orgId} = ${first.org.id}`,
    )
    return {
      refused,
      refusedCalls,
      rowsAfterRefusal,
      firstRole: first.org.role,
      candidateUsers: new Set(candidates.map((r) => r.user.id)).size,
      candidateRoles: candidates.map((r) => r.org.role).sort(),
      becameOwner: candidates.filter((r) => r.becameOwner).length,
      otherRole: together[4].org.role,
      againRoles: [...new Set(again.map((r) => `${r.org.role}:${r.becameOwner}:${r.user.id === winner.user.id}`))],
      latecomerRole: latecomer.org.role,
      sameOrg: new Set([first, ...together, latecomer, lateAfter].map((r) => r.org.id)).size,
      instanceOrgs: (await db.select().from(orgs).where(eq(orgs.kind, 'instance'))).length,
      lateBefore: lateBefore.org.role,
      lateWhileOwner: { role: lateWhileOwner.org.role, becameOwner: lateWhileOwner.becameOwner },
      lateAfter: {
        role: lateAfter.org.role,
        becameOwner: lateAfter.becameOwner,
        sameUser: lateAfter.user.id === lateBefore.user.id,
      },
      liveOwners: liveOwners.length,
      liveOwnerIsLate: liveOwners[0]?.userId === lateAfter.user.id,
      sessions: counts.sessions,
    }
  },

  /** 権限の判定: 役割、管理者は読めない、編集者は題を変えられない、脱退・ごみ箱・無効の後は何もできない。 */
  async authz(env) {
    const { db: counted, counts } = counting(env.DB)
    const db = primaryDb(counted)
    const cast = await seedCast(db, { now: NOW })
    const brief = (d) => (d.ok ? `ok:${d.role}` : d.outcome === 'deny' ? `${d.status}:${d.detail}` : d.outcome)
    const ask = async (userId, action, artifactId = cast.doc) =>
      brief(await authorize(db, session(userId), artifactId, action, NOW))

    const before = { ...counts }
    const one = await ask(cast.viewer, 'artifact.read')
    const single = {
      batches: counts.batches - before.batches,
      loose: counts.loose - before.loose,
      statements: counts.batchStatements - before.batchStatements,
    }

    // 部屋: 120人をまとめて聞いても、問い合わせは1回、文の数は同じ。
    const crowd = []
    for (let i = 0; i < 120; i++) {
      const user = await seedUser(db)
      crowd.push(user)
      await seedMember(db, cast.orgId, user)
      if (i % 2 === 0)
        await seedShare(db, { artifactId: cast.doc, userId: user, role: 'commenter', createdBy: cast.owner })
    }
    const mid = { ...counts }
    const room = await roomAccess(
      db,
      cast.doc,
      [cast.owner, cast.editor, cast.viewer, cast.admin, cast.removed, ...crowd],
      NOW,
    )
    const many = {
      batches: counts.batches - mid.batches,
      loose: counts.loose - mid.loose,
      statements: counts.batchStatements - mid.batchStatements,
    }

    return {
      viewerReads: one,
      editorEdits: await ask(cast.editor, 'content.edit'),
      editorRenames: await ask(cast.editor, 'meta.rename'),
      editorShares: await ask(cast.editor, 'share.widen'),
      editorMoves: await ask(cast.editor, 'meta.move'),
      ownerRenames: await ask(cast.owner, 'meta.rename'),
      adminReads: await ask(cast.admin, 'artifact.read'),
      adminRepairs: await ask(cast.admin, 'admin.room_repair'),
      removedReads: await ask(cast.removed, 'artifact.read'),
      inactiveReads: await ask(cast.inactive, 'artifact.read'),
      trashedOwnerReads: await ask(cast.owner, 'artifact.read', cast.trashed),
      trashedOwnerRestores: await ask(cast.owner, 'artifact.restore', cast.trashed),
      // ゲスト: その人あての共有だけ。組織に対しては何もできない。外部共有がオフの間は、止まる。
      guestEdits: await ask(cast.guestEditor, 'content.edit'),
      guestViewerEdits: await ask(cast.guestViewer, 'content.edit'),
      guestWithoutShare: await ask(cast.guestNoShare, 'artifact.read'),
      guestCreates: brief(await authorizeOrg(db, session(cast.guestEditor), cast.orgId, 'artifact.create', NOW)),
      guestOff: await (async () => {
        await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
        const off = [await ask(cast.guestEditor, 'artifact.read'), await ask(cast.editor, 'content.edit')]
        await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
        return [...off, await ask(cast.guestEditor, 'artifact.read')]
      })(),
      missing: await ask(cast.viewer, 'artifact.read', 'no-such-artifact'),
      single,
      many,
      roomSize: room.size,
      roomOwner: room.get(cast.owner),
      roomViewer: room.get(cast.viewer),
      roomHasAdmin: room.has(cast.admin),
      roomHasRemoved: room.has(cast.removed),
      roomCrowd: crowd.filter((u) => room.get(u)?.role === 'commenter').length,
      sessions: counts.sessions,
    }
  },

  /** 一覧の条件（SQL）と、まとめての判定が、D1 の上で同じ答えになること。公開リンクも。 */
  async listAndLink(env) {
    const { db: counted, counts } = counting(env.DB)
    const db = primaryDb(counted)
    const cast = await seedCast(db, { now: NOW })
    const extra = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.admin })
    await seedShare(db, { artifactId: extra, orgId: cast.orgId, role: 'commenter', createdBy: cast.admin })
    const ids = [cast.doc, cast.trashed, extra]
    const out = {}
    const everyone = ['owner', 'editor', 'viewer', 'admin', 'member', 'removed', 'inactive', 'outsider']
    for (const who of [...everyone, 'guestEditor', 'guestNoShare']) {
      const visible = visibleArtifacts(session(cast[who]), NOW)
      const before = { ...counts }
      const listed = await db
        .select({ id: artifacts.id, role: visible.role.as('role') })
        .from(artifacts)
        .where(sql`${visible.where} AND ${artifacts.orgId} = ${cast.orgId}`)
      const listCalls = { batches: counts.batches - before.batches, loose: counts.loose - before.loose }
      const decided = await authorizeMany(db, session(cast[who]), ids, 'artifact.read', NOW)
      const label = (id) => (id === cast.doc ? 'doc' : id === cast.trashed ? 'trashed' : 'extra')
      out[who] = {
        listed: listed.map((r) => `${label(r.id)}:${r.role}`).sort(),
        decided: [...decided].flatMap(([id, d]) => (d.ok ? [`${label(id)}:${d.role}`] : [])).sort(),
        listCalls,
      }
    }

    // API キーからの一覧（コードレビュー1回目の R1）: 生きている鍵では出る。範囲に知らない言葉が混ざった鍵・
    // 期限が数でない鍵は、1件ずつの判定も、一覧も、何も出さない。
    const keyId = await seedApiKey(db, { userId: cast.owner, createdAt: NOW - 1000 })
    const viaKey = { via: 'api_key', userId: cast.owner, credentialId: keyId, scopes: ['artifacts:read'] }
    const byKey = async () => {
      const visible = visibleArtifacts(viaKey, NOW)
      const listed = await db
        .select({ id: artifacts.id })
        .from(artifacts)
        .where(sql`${visible.where} AND ${artifacts.orgId} = ${cast.orgId}`)
      const decided = await authorizeMany(db, viaKey, ids, 'artifact.read', NOW)
      return { listed: listed.length, decided: [...decided.values()].filter((d) => d.ok).length }
    }
    const keyGood = await byKey()
    await db.run(sql`UPDATE api_keys SET scopes = '["artifacts:read","artifacts:admin"]' WHERE id = ${keyId}`)
    const keyUnknownWord = await byKey()
    await db.run(sql`UPDATE api_keys SET scopes = '["artifacts:read",1]' WHERE id = ${keyId}`)
    const keyNotText = await byKey()
    await db.run(sql`UPDATE api_keys SET scopes = '["artifacts:read"]', expires_at = 'never' WHERE id = ${keyId}`)
    const keyBadExpiry = await byKey()

    const a = await seedVersion(db, { artifactId: cast.doc })
    const pinned = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, pinnedVersion: a })
    const latest = await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    const b = await seedVersion(db, { artifactId: cast.doc })
    const before = { ...counts }
    const viaPinned = await authorizeLink(db, pinned.tokenHash, NOW)
    const linkCalls = { batches: counts.batches - before.batches, loose: counts.loose - before.loose }
    const viaLatest = await authorizeLink(db, latest.tokenHash, NOW)
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
    const off = await authorizeLink(db, latest.tokenHash, NOW)
    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    const on = await authorizeLink(db, latest.tokenHash, NOW)
    return {
      people: out,
      key: { keyGood, keyUnknownWord, keyNotText, keyBadExpiry },
      versions: { a, b },
      link: {
        pinned: viaPinned.ok
          ? {
              versionNo: viaPinned.versionNo,
              sameArtifact: viaPinned.artifactId === cast.doc,
              sameShare: viaPinned.shareId === pinned.id,
            }
          : viaPinned,
        latest: viaLatest.ok ? viaLatest.versionNo : viaLatest,
        off: off.ok ? 'ok' : off.detail,
        on: on.ok ? 'ok' : on.detail,
        byPlainToken: (await authorizeLink(db, latest.token, NOW)).ok,
        linkCalls,
      },
      sessions: counts.sessions,
    }
  },

  /** 人を外す・ゲストに替える: 持ち主を、同じ取引で移す。断るときは、何も変わらない（SPEC 9.1）。 */
  async reassign(env) {
    const { db: counted, counts } = counting(env.DB)
    const db = primaryDb(counted)
    const cast = await seedCast(db, { now: NOW })
    const admin = actorOf(session(cast.admin))
    const rowsOf = async () => ({
      members: JSON.stringify(await db.select().from(orgMembers).where(eq(orgMembers.orgId, cast.orgId))),
      artifacts: JSON.stringify(await db.select().from(artifacts).where(eq(artifacts.orgId, cast.orgId))),
      shares: (await db.select().from(shares).where(sql`${shares.revokedAt} IS NOT NULL`)).length,
      audit: (await db.select().from(auditLog).where(eq(auditLog.orgId, cast.orgId))).length,
    })
    const change = (input) => changeMembership(db, { orgId: cast.orgId, actor: admin, now: NOW, ...input })

    // 断る場面: どれも、所属・持ち主・共有・監査の記録が、1行も変わらない。
    const before = await rowsOf()
    const refused = {
      noRecipient: await change({ userId: cast.owner, change: 'remove', transferTo: null }),
      toGuest: await change({ userId: cast.owner, change: 'remove', transferTo: cast.guestEditor }),
      toSelf: await change({ userId: cast.owner, change: 'guest', transferTo: cast.owner }),
      // owner にかかわる変更は owner だけ（直しの一覧の 47）。最後の owner の守りは、owner 本人で確かめる。
      ownerByAdmin: await change({ userId: cast.orgOwner, change: 'remove', transferTo: null }),
      lastOwner: await change({
        userId: cast.orgOwner,
        change: 'remove',
        transferTo: null,
        actor: actorOf(session(cast.orgOwner)),
      }),
      byMember: await change({
        userId: cast.owner,
        change: 'remove',
        transferTo: cast.member,
        actor: actorOf(session(cast.member)),
      }),
    }
    const unchanged = JSON.stringify(await rowsOf()) === JSON.stringify(before)

    // batch の最後の更新を失敗させ、先行した移管・共有の取り消し・監査も巻き戻ることを確かめる。
    let aborted = false
    await db.run(sql`CREATE TRIGGER test_abort_membership_change BEFORE UPDATE ON org_members
      BEGIN SELECT RAISE(ABORT, 'test abort membership change'); END`)
    try {
      await change({ userId: cast.owner, change: 'remove', transferTo: cast.editor })
    } catch {
      aborted = true
    } finally {
      await db.run(sql`DROP TRIGGER test_abort_membership_change`)
    }
    const rolledBack = aborted && JSON.stringify(await rowsOf()) === JSON.stringify(before)

    // 判定（管理者だけ。人だけ）→ 書き込み（1つの batch）。
    const decided = await authorizeOwnershipTransfer(
      db,
      session(cast.admin),
      cast.orgId,
      { fromUserId: cast.owner, toUserId: cast.editor },
      NOW,
    )
    const decidedForMember = await authorizeOwnershipTransfer(
      db,
      session(cast.member),
      cast.orgId,
      { fromUserId: cast.owner, toUserId: cast.editor },
      NOW,
    )
    const mark = { ...counts }
    const moved = await change({ userId: cast.owner, change: 'remove', transferTo: cast.editor })
    const calls = { batches: counts.batches - mark.batches, loose: counts.loose - mark.loose }
    const audit = await db.select().from(auditLog).where(eq(auditLog.orgId, cast.orgId))
    const brief = (d) => (d.ok ? `ok:${d.role}` : `${d.status}:${d.detail}`)
    const after = await db.select().from(artifacts).where(eq(artifacts.orgId, cast.orgId))

    // 持ち物の無い人をゲストに替える。指名の共有の相手: 外部共有がオフの間は、組織の外の人を足さない。
    const toGuest = await change({ userId: cast.viewer, change: 'guest', transferTo: null })
    const newcomer = await seedUser(db)
    await db.update(orgs).set({ externalSharingEnabled: false }).where(eq(orgs.id, cast.orgId))
    const guestWhileOff = await addGuestIfAbsent(db, cast.orgId, newcomer, NOW)
    await db.update(orgs).set({ externalSharingEnabled: true }).where(eq(orgs.id, cast.orgId))
    const guestWhenOn = await addGuestIfAbsent(db, cast.orgId, newcomer, NOW)

    // 作成と所属変更が重なっても、作成が先なら一緒に移り、所属変更が先なら INSERT は0行。
    const competingOwner = await seedUser(db)
    await seedMember(db, cast.orgId, competingOwner, 'member')
    const competingId = crypto.randomUUID()
    const [, concurrentChange] = await Promise.all([
      db.run(sql`INSERT INTO artifacts (id, org_id, owner_id, kind, title, created_at, updated_at)
        SELECT ${competingId}, ${cast.orgId}, ${competingOwner}, 'doc', 'concurrent', ${NOW}, ${NOW}
        WHERE ${liveMemberSql(cast.orgId, competingOwner)}`),
      change({ userId: competingOwner, change: 'remove', transferTo: cast.member }),
    ])
    const [concurrentArtifact] = await db.select().from(artifacts).where(eq(artifacts.id, competingId))

    // 直しの一覧の 60: 外すと、その人あての指名の共有と（組織が1つの配置では）キーと許可を、同じ取引で取り消す。
    // commenter は、doc と trashed にコメントの共有を持つ。
    const liveOf = async (userId) => ({
      shares: (
        await db
          .select()
          .from(shares)
          .where(
            sql`${shares.subjectType} = 'user' AND ${shares.subjectId} = ${userId} AND ${shares.revokedAt} IS NULL`,
          )
      ).length,
      keys: (await db.select().from(apiKeys).where(sql`${apiKeys.userId} = ${userId} AND ${apiKeys.revokedAt} IS NULL`))
        .length,
      grants: (
        await db
          .select()
          .from(oauthGrants)
          .where(sql`${oauthGrants.userId} = ${userId} AND ${oauthGrants.revokedAt} IS NULL`)
      ).length,
      audit: (await db.select().from(auditLog).where(eq(auditLog.orgId, cast.orgId))).length,
      shareEvents: (await db.select().from(events).where(eq(events.type, 'share.changed'))).length,
    })
    await seedApiKey(db, { userId: cast.commenter, createdAt: NOW - 1000 })
    await seedOAuthGrant(db, { userId: cast.commenter, orgId: cast.orgId, createdAt: NOW - 1000 })
    const revokeBefore = await liveOf(cast.commenter)
    // 断られた外し（した人がメンバー）と、途中で失敗した外しでは、何も取り消さない。
    const revokeRefused = await change({
      userId: cast.commenter,
      change: 'remove',
      transferTo: null,
      revokeCredentials: true,
      actor: actorOf(session(cast.member)),
    })
    const afterRefused = await liveOf(cast.commenter)
    let revokeAborted = false
    await db.run(sql`CREATE TRIGGER test_abort_revoke BEFORE UPDATE ON org_members
      BEGIN SELECT RAISE(ABORT, 'test abort revoke'); END`)
    try {
      await change({ userId: cast.commenter, change: 'remove', transferTo: null, revokeCredentials: true })
    } catch {
      revokeAborted = true
    } finally {
      await db.run(sql`DROP TRIGGER test_abort_revoke`)
    }
    const afterAborted = await liveOf(cast.commenter)
    const revoked = await change({
      userId: cast.commenter,
      change: 'remove',
      transferTo: null,
      revokeCredentials: true,
    })
    const afterRevoked = await liveOf(cast.commenter)
    const concurrentSafe =
      concurrentChange.ok &&
      concurrentChange.membership.removed &&
      (concurrentArtifact
        ? concurrentChange.moved === 1 && concurrentArtifact.ownerId === cast.member
        : concurrentChange.moved === 0)
    return {
      refused,
      unchanged,
      rolledBack,
      concurrentSafe,
      decided,
      decidedForMember: decidedForMember.ok ? 'ok' : `${decidedForMember.kind}:${decidedForMember.decision?.status}`,
      moved: { ...moved, movedArtifactIds: moved.ok ? moved.movedArtifactIds.length : 0 },
      calls,
      owners: [...new Set(after.map((a) => a.ownerId))].length === 1 && after[0].ownerId === cast.editor,
      metaRevs: after.map((a) => a.metaRev),
      trashedStillTrashed: after.filter((a) => a.deletedAt !== null).length,
      auditActions: audit.map((a) => a.action).sort(),
      auditDetail: audit.find((a) => a.action === 'org.member.remove')?.detail,
      revokedSharesOfRecipient: (
        await db
          .select()
          .from(shares)
          .where(sql`${shares.subjectId} = ${cast.editor} AND ${shares.revokedAt} IS NOT NULL`)
      ).length,
      newOwnerShares: brief(await authorize(db, session(cast.editor), cast.doc, 'share.widen', NOW)),
      removedReads: brief(await authorize(db, session(cast.owner), cast.doc, 'artifact.read', NOW)),
      adminReads: brief(await authorize(db, session(cast.admin), cast.doc, 'artifact.read', NOW)),
      ownedLeft: await countOwnedArtifacts(db, cast.orgId, cast.owner),
      toGuest,
      guestWhileOff: { role: guestWhileOff.role, added: guestWhileOff.added, block: guestWhileOff.block },
      guestWhenOn: { role: guestWhenOn.role, added: guestWhenOn.added, block: guestWhenOn.block },
      sessions: counts.sessions,
      revoke: {
        before: revokeBefore,
        refused: revokeRefused,
        afterRefused,
        aborted: revokeAborted,
        afterAborted,
        result: {
          ...revoked,
          revokedShareArtifactIds: revoked.ok ? revoked.revokedShareArtifactIds.length : 0,
          revokedGrantIds: revoked.ok ? revoked.revokedGrantIds.length : 0,
        },
        after: afterRevoked,
      },
    }
  },

  /** 出来事の連番: 足す文の中で番号を決めるので、同時に足しても、重ならず、抜けない。 */
  async eventNumbers(env) {
    const db = primaryDb(env.DB)
    const org = await seedOrg(db)
    const user = await seedUser(db)
    const doc = await seedArtifact(db, { orgId: org, ownerId: user })
    const errors = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        failure(() =>
          db.run(sql`
            INSERT INTO events (artifact_id, seq, type, payload, actor_via, created_at)
            SELECT ${doc}, COALESCE(MAX(seq), 0) + 1, ${`t${i}`}, '{}', 'system', ${NOW} FROM events WHERE artifact_id = ${doc}`),
        ),
      ),
    )
    const rows = await env.DB.prepare('SELECT seq FROM events WHERE artifact_id = ?1 ORDER BY seq').bind(doc).all()
    return { errors: errors.filter(Boolean), seqs: rows.results.map((r) => r.seq) }
  },

  /**
   * 一覧の下見（TH-2・TH-4）: 「新しい方が勝つ」書き込みと、24 個をまとめて読む口が、D1 の上で同じ答えになること。
   * 読めない ID（組織の外）は答えに入らない。完全削除で行が消える（外部キーの CASCADE）。
   */
  async previews(env) {
    const db = primaryDb(env.DB)
    const cast = await seedCast(db, { now: NOW })
    const mine = []
    for (let i = 0; i < 23; i++) mine.push(await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner }))
    const others = await seedArtifact(db, { orgId: cast.otherOrgId, ownerId: cast.outsider })
    const json = (s) => JSON.stringify({ v: 1, kind: 'doc', blocks: [{ t: 'p', s }] })
    for (const id of [...mine, others])
      await previewUpsert(db, { artifactId: id, rev: 5, v: 1, json: json('rev5'), at: NOW, from: 'sweep' })
    const [a] = mine
    // 古い rev は負ける。同じ rev は勝つ（後から書いた方）。形の版 v が新しければ rev が小さくても勝つ。
    await previewUpsert(db, { artifactId: a, rev: 4, v: 1, json: json('rev4'), at: NOW, from: 'sweep' })
    const afterOld = await env.DB.prepare('SELECT rev, json FROM artifact_previews WHERE artifact_id = ?1')
      .bind(a)
      .first()
    await previewUpsert(db, { artifactId: a, rev: 5, v: 1, json: json('same'), at: NOW, from: 'sweep' })
    const afterSame = await env.DB.prepare('SELECT rev, json FROM artifact_previews WHERE artifact_id = ?1')
      .bind(a)
      .first()
    // 無い文書への書き込みは、何もしない（外部キーで落ちない）。
    const missing = await failure(() =>
      previewUpsert(db, { artifactId: 'no-such-artifact', rev: 1, v: 1, json: json('x'), at: NOW, from: 'room' }),
    )
    // 部屋の書き込み（rev が 0 から数え直し）: 必ず勝ち、行の rev は下がらずに進む。その後の低い rev の cron は負ける。
    const r = mine[2]
    const revOf = async () =>
      env.DB.prepare('SELECT rev, json FROM artifact_previews WHERE artifact_id = ?1').bind(r).first()
    await previewUpsert(db, { artifactId: r, rev: 1, v: 1, json: json('room1'), at: NOW, from: 'room' })
    const roomReset = await revOf()
    await previewUpsert(db, { artifactId: r, rev: 4, v: 1, json: json('cron4'), at: NOW, from: 'sweep' })
    const cronAfter = await revOf()
    await previewUpsert(db, { artifactId: r, rev: 30, v: 1, json: json('room30'), at: NOW, from: 'room' })
    const roomAhead = await revOf()
    const app = new Hono()
    app.use('/api/*', async (c, next) => {
      c.set('db', db)
      c.set('person', session(cast.owner))
      return next()
    })
    app.route('/api', createArtifactPreviewRoutes({ now: () => NOW }))
    const res = await app.request(`http://x/api/artifact-previews?ids=${[...mine, others].join(',')}`)
    const body = await res.json()
    await db.delete(artifacts).where(eq(artifacts.id, mine[1]))
    const afterPurge = await env.DB.prepare('SELECT COUNT(*) AS n FROM artifact_previews WHERE artifact_id = ?1')
      .bind(mine[1])
      .first('n')
    return {
      afterOld,
      afterSame,
      missing,
      missingRows: await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM artifact_previews WHERE artifact_id = 'no-such-artifact'",
      ).first('n'),
      status: res.status,
      cacheControl: res.headers.get('cache-control'),
      asked: mine.length + 1,
      returned: Object.keys(body.previews).sort(),
      mine: [...mine].sort(),
      first: body.previews[a],
      afterPurge,
      roomReset,
      cronAfter,
      roomAhead,
    }
  },

  /** 複製を読む道（Sessions API）は、包んだ束ねからは開けない。束ねそのものには、ある。 */
  async primaryOnly(env) {
    const wrapped = primaryOnly(env.DB)
    const refused = await failure(async () => wrapped.withSession('first-unconstrained'))
    const meta = (await env.DB.prepare('SELECT 1 AS one').all()).meta
    return { bindingHasSessions: typeof env.DB.withSession === 'function', refused, metaKeys: Object.keys(meta).sort() }
  },
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/api/health') return Response.json({ status: 'ok' })
    const name = url.pathname.replace(/^\/run\//, '')
    const scenario = Object.hasOwn(scenarios, name) ? scenarios[name] : null
    if (request.method !== 'POST' || !scenario) return Response.json({ error: 'not_found' }, { status: 404 })
    try {
      return Response.json(await scenario(env))
    } catch (error) {
      const messages = []
      for (let e = error; e instanceof Error; e = e.cause) messages.push(e.message)
      return Response.json({ error: 'scenario_failed', messages }, { status: 500 })
    }
  },
}
