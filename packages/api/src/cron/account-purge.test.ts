// TK-5: 退会の完全削除（cron/account-purge.ts・lib/account-deletion.ts）。SPEC v08 の 7.5 の TK-5 の行と、2a 章 X3。
//
// 本物の runAccountPurge を、本物の移行を当てた SQLite（test/api-key-kit.ts の makeD1）と、R2・KV の写しで動かす。
// 外への呼び出し（D1・R2・KV・部屋・ログインの提供元）は、本番と同じ数え方で数える。時刻は固定。
//
// 見ること（終わりの判定）:
//   - 猶予の内は消さない。猶予の後、D1・R2・部屋・鍵・許可（D1 と KV）・メールの控えに、その人のものが残らない（数える）。
//   - ほかの人の組織で、その人が書いたコメントは残り、画面の形では「退会した人」（`authorDeleted`）になる。
//   - 文書などの中身は、今のごみ箱の完全削除の道で消える（監査 `artifact.purge` の理由が `account`、部屋に「消す」を知らせる）。
//   - 重なっても二重に消さない。途中で止まっても（予算・部屋に届かない・提供元に聞けない）、続きから消し終える。
//   - 監査の記録に、名前・メール・組織の名前が入らない。

import { describe, expect, test } from 'bun:test'
import { and, eq, sql } from 'drizzle-orm'
import { listThreads } from '../db/comments'
import {
  artifacts,
  auditLog,
  comments,
  orgMembers,
  orgs,
  projectInvitations,
  projectMembers,
  projects,
  users,
  versions,
} from '../db/schema'
import {
  seedApiKey,
  seedArtifact,
  seedAttachment,
  seedComment,
  seedFolder,
  seedMember,
  seedOAuthGrant,
  seedOrg,
  seedShare,
  seedThread,
  seedUser,
  seedVersion,
} from '../db/seed'
import {
  ACCOUNT_GRACE_MS,
  claimDeletion,
  countAccountRemains,
  requestAccountDeletion,
  totalRemains,
} from '../lib/account-deletion'
import { emailHash } from '../mail/outbox'
import { contentKey } from '../lib/storage'
import { makeD1 } from '../test/api-key-kit'
import { makeKv, makeR2 } from '../test/harness'
import { LOGIN_PROVIDERS } from '../login-providers'
import type { LoginProvider } from '../types'
import { accountPurgeFailure, runAccountPurge } from './account-purge'

const NOW = Date.UTC(2026, 10, 30, 3)
/** 差し込んだログインの出どころの値（本体は名前を書かない）。 */
const CLOUD = LOGIN_PROVIDERS.find((value) => value !== 'access') as Exclude<LoginProvider, 'access'>
const DUE = NOW + ACCOUNT_GRACE_MS + 1
const ALICE_EMAIL = 'alice.private@example.com'
const ALICE_NAME = 'Alice Private'
let n = 0
const hex = () => (++n).toString(16).padStart(64, '0')

async function setup() {
  const d1 = makeD1()
  const db = d1.db
  const bucket = makeR2()
  const kv = makeKv()
  const person = async (name: string, email: string) => {
    const id = await seedUser(db, { loginProvider: CLOUD, externalId: `user_${name}`, email, name })
    const personal = await seedOrg(db, { kind: 'personal', personalOwnerId: id, name: `${name}'s space` })
    await seedMember(db, personal, id, 'owner')
    return { id, personal }
  }
  const alice = await person('Alice', ALICE_EMAIL)
  await db
    .update(users)
    .set({ name: ALICE_NAME, avatarUrl: 'https://img.example.com/a.png' })
    .where(eq(users.id, alice.id))
  const bob = await person('Bob', 'bob@example.com')
  const carol = await person('Carol', 'carol@example.com')

  /** 版と添付を R2 に持つ文書。 */
  const docWithFiles = async (orgId: string, ownerId: string, extra: { deletedAt?: number } = {}) => {
    const id = await seedArtifact(db, { orgId, ownerId, ...extra })
    const keys: string[] = []
    for (let i = 0; i < 2; i++) {
      const versionNo = await seedVersion(db, { artifactId: id })
      const [v] = await db
        .select()
        .from(versions)
        .where(and(eq(versions.artifactId, id), eq(versions.versionNo, versionNo)))
      if (!v) throw new Error('no version')
      await bucket.put(v.storageKey, new Uint8Array([1]))
      keys.push(v.storageKey)
    }
    const { contentHash } = await seedAttachment(db, { artifactId: id, versionNo: 1 })
    await bucket.put(contentKey(contentHash), new Uint8Array([2]))
    keys.push(contentKey(contentHash))
    await bucket.put(`room-quarantine/${id}/0.bin`, new Uint8Array([3]))
    keys.push(`room-quarantine/${id}/0.bin`)
    return { id, keys }
  }

  // Alice の人ごとの組織: 文書2つ（1つはごみ箱）、フォルダ、Bob がゲストで書いたコメント、Bob への共有。
  const folder = await seedFolder(db, { orgId: alice.personal, createdBy: alice.id, name: 'Private folder' })
  const p1 = await docWithFiles(alice.personal, alice.id)
  await db.update(artifacts).set({ folderId: folder }).where(eq(artifacts.id, p1.id))
  const p2 = await docWithFiles(alice.personal, alice.id, { deletedAt: NOW - 1000 })
  await seedMember(db, alice.personal, bob.id, 'guest')
  await seedShare(db, { artifactId: p1.id, createdBy: alice.id, userId: bob.id, role: 'commenter' })
  const bobThread = await seedThread(db, { artifactId: p1.id, actorUserId: bob.id })
  await seedComment(db, { threadId: bobThread, actorUserId: bob.id, body: 'Bob in Alice space' })

  // Alice だけが owner のチームの組織（組織ごと消すと選ぶ）。Bob がメンバーで文書を持つ。招待が1つ。
  const t1 = await seedOrg(db, { kind: 'team', name: 'Alice Team', createdBy: alice.id })
  await seedMember(db, t1, alice.id, 'owner')
  await seedMember(db, t1, bob.id, 'member')
  const t1Alice = await docWithFiles(t1, alice.id)
  const t1Bob = await docWithFiles(t1, bob.id)

  // Carol の組織: Alice はメンバー。Alice の文書（Carol に移る）、Carol の文書に Alice のコメントと反応とピン、Alice への共有。
  const t2 = await seedOrg(db, { kind: 'team', name: 'Carol Team', createdBy: carol.id })
  await seedMember(db, t2, carol.id, 'owner')
  await seedMember(db, t2, alice.id, 'member')
  const moved = await docWithFiles(t2, alice.id)
  const carolDoc = await docWithFiles(t2, carol.id)
  await seedShare(db, { artifactId: carolDoc.id, createdBy: carol.id, userId: alice.id, role: 'editor' })
  const thread = await seedThread(db, { artifactId: carolDoc.id, actorUserId: carol.id })
  await seedComment(db, { threadId: thread, actorUserId: carol.id, body: 'Carol asks' })
  const aliceComment = await seedComment(db, { threadId: thread, actorUserId: alice.id, body: 'Alice answers' })

  // Alice の鍵・許可・同意・ピン・反応・冪等キー・知らせ・メールの控え・招待。
  const aliceKey = await seedApiKey(db, { userId: alice.id, createdAt: NOW })
  // Alice のエージェントが Carol の文書に出した、まだ決まっていない承認と質問（期限切れにする。行は残る）。
  await db.run(sql`INSERT INTO "approvals" ("id", "artifact_id", "actor_via", "actor_user_id", "actor_credential_id",
    "requested_by", "action", "change", "change_hash", "status", "expires_at", "created_at")
    VALUES ('ap-alice', ${carolDoc.id}, 'api_key', ${alice.id}, ${aliceKey}, ${alice.id}, 'share.create', '{}', ${hex()},
      'pending', ${DUE + 1000}, ${NOW})`)
  await db.run(sql`INSERT INTO "questions" ("id", "artifact_id", "actor_via", "actor_user_id", "actor_credential_id",
    "requested_by", "prompt", "options", "status", "expires_at", "created_at")
    VALUES ('q-alice', ${carolDoc.id}, 'api_key', ${alice.id}, ${aliceKey}, ${alice.id}, 'Which?',
      '[{"label":"a"},{"label":"b"}]', 'pending', ${DUE + 1000}, ${NOW})`)
  const grant = await seedOAuthGrant(db, { userId: alice.id, createdAt: NOW })
  await seedOAuthGrant(db, { userId: bob.id, createdAt: NOW })
  await kv.put(`grant:${alice.id}:${grant}`, '{}')
  await kv.put(`token:${alice.id}:${grant}:t1`, '{}')
  await kv.put(`grant:${bob.id}:g-bob`, '{}')
  await kv.put(`token:${bob.id}:g-bob:t1`, '{}')
  const aliceHash = await emailHash(ALICE_EMAIL)
  await db.run(sql`INSERT INTO "oauth_consents" ("handle_hash", "browser_cookie", "browser_value_hash", "user_id",
    "login_provider", "org_id", "client_id", "shown_scopes", "authorize_url", "expires_at", "created_at")
    VALUES (${hex()}, 'c', ${hex()}, ${alice.id}, ${CLOUD}, ${alice.personal}, 'client-1', '[]', 'https://x', ${NOW + 1000}, ${NOW})`)
  await db.run(
    sql`INSERT INTO "pins" ("user_id", "artifact_id", "created_at") VALUES (${alice.id}, ${carolDoc.id}, ${NOW})`,
  )
  // 最後に開いた時刻（最近使ったもの）。文書は Carol のもので残るので、退会で消す。
  await db.run(
    sql`INSERT INTO "recent_opens" ("user_id", "artifact_id", "opened_at") VALUES (${alice.id}, ${carolDoc.id}, ${NOW})`,
  )
  const carolComment = (await db.select().from(comments).where(eq(comments.threadId, thread)))[0]?.id as string
  await db.run(sql`INSERT INTO "comment_reactions" ("comment_id", "user_id", "emoji", "created_at")
    VALUES (${carolComment}, ${alice.id}, '👍', ${NOW})`)
  await db.run(sql`INSERT INTO "idempotency_keys" ("user_id", "operation", "key", "created_at", "expires_at")
    VALUES (${alice.id}, 'POST /api/artifacts', 'k1', ${NOW}, ${NOW + 1000})`)
  // Alice のエージェントの、ほかの人の組織の文書へ上げる券（TD-6。文書は残るので、券は退会で消す）。
  await db.run(sql`INSERT INTO "upload_tickets" ("id", "token_hash", "artifact_id", "actor_via", "actor_user_id",
    "actor_credential_id", "requested_by", "content_hash", "size_bytes", "file_name", "expires_at", "created_at")
    VALUES ('ut-alice', ${hex()}, ${carolDoc.id}, 'api_key', ${alice.id}, 'k-alice', ${alice.id}, ${hex()}, 10, 'a.pdf',
    ${NOW + 1000}, ${NOW})`)
  await db.run(sql`INSERT INTO "notifications" ("id", "recipient_id", "type", "created_at")
    VALUES ('n-alice', ${alice.id}, 'agent.replied', ${NOW})`)
  // Carol への知らせで、した人が Alice（残す。ID だけ）。
  await db.run(sql`INSERT INTO "notifications" ("id", "recipient_id", "type", "actor_user_id", "created_at")
    VALUES ('n-carol', ${carol.id}, 'agent.replied', ${alice.id}, ${NOW})`)
  const mail = async (
    id: string,
    o: { to?: string; toEmail?: string; hash: string; actor?: string; check: string; org: string },
  ) =>
    db.run(sql`INSERT INTO "mail_outbox" ("id", "org_id", "purpose", "template", "category", "locale",
      "recipient_user_id", "recipient_email", "recipient_email_hash", "actor_user_id", "check_user_id", "check_action",
      "link_path", "dedupe_key", "priority", "status", "next_attempt_at", "created_at")
      VALUES (${id}, ${o.org}, ${o.toEmail ? 'invite' : 'notify'}, 't', 'c', 'ja', ${o.to ?? null}, ${o.toEmail ?? null},
        ${o.hash}, ${o.actor ?? null}, ${o.check}, 'artifact.read', '/x', ${id}, 1, 'pending', ${NOW}, ${NOW})`)
  await mail('m-to-alice', { to: alice.id, hash: aliceHash, check: alice.id, org: t2 })
  await mail('m-by-alice', {
    toEmail: 'friend@example.com',
    hash: await emailHash('friend@example.com'),
    actor: alice.id,
    check: alice.id,
    org: alice.personal,
  })
  await mail('m-invite-alice-email', {
    toEmail: ALICE_EMAIL,
    hash: aliceHash,
    actor: carol.id,
    check: carol.id,
    org: t2,
  })
  await mail('m-carol', { to: carol.id, hash: await emailHash('carol@example.com'), check: carol.id, org: t2 })
  await db.run(sql`INSERT INTO "mail_blocks" ("id", "recipient_key", "scope", "reason", "created_at") VALUES
    ('b1', ${`u:${alice.id}`}, 'all', 'unsubscribed', ${NOW}),
    ('b2', ${`e:${aliceHash}`}, 'all', 'unsubscribed', ${NOW}),
    ('b3', ${`u:${carol.id}`}, ${`from:${alice.id}`}, 'unsubscribed', ${NOW}),
    ('b4', ${`u:${carol.id}`}, 'all', 'unsubscribed', ${NOW})`)
  const invite = async (id: string, o: { org: string; email: string; by: string; acceptedBy?: string }) =>
    db.run(sql`INSERT INTO "invitations" ("id", "org_id", "kind", "target_key", "role", "email", "email_hash", "token_hash",
      "invited_by", "created_at", "expires_at", "accepted_at", "accepted_by")
      VALUES (${id}, ${o.org}, 'org', ${`o:${o.org}`}, 'member', ${o.email}, ${await emailHash(o.email)}, ${hex()}, ${o.by},
        ${NOW}, ${NOW + 1000}, ${o.acceptedBy ? NOW : null}, ${o.acceptedBy ?? null})`)
  await invite('i-accepted', { org: t2, email: ALICE_EMAIL, by: carol.id, acceptedBy: alice.id })
  await invite('i-by-alice', { org: alice.personal, email: 'friend@example.com', by: alice.id })
  await invite('i-t1', { org: t1, email: 'someone@example.com', by: bob.id })

  // Alice が持っていない、残るべき中身（Bob と Carol の人ごとの組織）。
  const bobOwn = await docWithFiles(bob.personal, bob.id)

  const notified: string[] = []
  const external: string[] = []
  const env = {
    DB: d1.binding,
    FILES: bucket as unknown as R2Bucket,
    ROOM: {},
    OAUTH_KV: kv as unknown as KVNamespace,
  } as never
  const run = (
    o: {
      now?: number
      budget?: number
      notify?: (id: string) => { delivered: boolean }
      deleteExternal?: (id: string) => { ok: true } | { ok: false; reason: string }
    } = {},
  ) =>
    runAccountPurge(env, {
      now: o.now ?? DUE,
      budget: o.budget ?? 400,
      notify: (async (_env: unknown, id: string) => {
        notified.push(id)
        return o.notify ? o.notify(id) : { delivered: true }
      }) as never,
      deleteExternal: async (id) => {
        external.push(id)
        return o.deleteExternal ? o.deleteExternal(id) : { ok: true }
      },
    })
  const present = async (keys: string[]) =>
    (await Promise.all(keys.map(async (k) => (await bucket.head(k)) !== null))).filter(Boolean).length
  const aliceDocs = [p1, p2, t1Alice, t1Bob]
  return {
    d1,
    db,
    kv,
    bucket,
    env,
    alice,
    bob,
    carol,
    t1,
    t2,
    p1,
    p2,
    t1Alice,
    t1Bob,
    moved,
    carolDoc,
    bobOwn,
    folder,
    aliceComment,
    aliceHash,
    aliceDocs,
    notified,
    external,
    run,
    present,
    request: () => requestAccountDeletion(db, { userId: alice.id, deleteOrgIds: [t1], now: NOW }),
  }
}

type T = Awaited<ReturnType<typeof setup>>

const remainsOf = (t: T) =>
  countAccountRemains(t.db, t.kv as unknown as KVNamespace, t.alice.id, {
    orgIds: [t.alice.personal, t.t1],
    emailHash: t.aliceHash,
  })

describe('TK-5: the account is purged 30 days after the request, and nothing of the person is left', () => {
  test('nothing is purged during the grace period; after it, every count is zero and the kept things stay', async () => {
    const t = await setup()
    expect((await t.request()).ok).toBe(true)
    // 数える関数は、消す前は残りを数える（数え方そのものの確かめ）。
    const before = await remainsOf(t)
    for (const key of [
      'user_values',
      'org_members',
      'orgs_open',
      'artifacts',
      'folders',
      'api_keys',
      'oauth_grants',
      'oauth_consents',
      'pins',
      'recent_opens',
      'comment_reactions',
      'idempotency_keys',
      'upload_tickets',
      'notifications',
      'mail_outbox',
      'mail_blocks',
      'invitations',
      'shares',
      'oauth_kv',
      'approvals_pending',
      'questions_pending',
    ]) {
      expect({ key, positive: (before[key] ?? 0) > 0 }).toEqual({ key, positive: true })
    }

    // 猶予の内（29 日目）は、何もしない。
    const early = await t.run({ now: NOW + ACCOUNT_GRACE_MS - 1 })
    expect(early).toMatchObject({ done: 0, partial: [] })
    expect(totalRemains(await remainsOf(t))).toBe(totalRemains(before))

    const report = await t.run()
    expect(report).toMatchObject({ done: 1, partial: [], leftovers: 0, externalUnsupported: 0 })
    expect(accountPurgeFailure(report)).toBeNull()

    // D1・KV: 全部 0。
    const after = await remainsOf(t)
    expect(after).toEqual(Object.fromEntries(Object.keys(before).map((k) => [k, 0])))
    // R2: Alice の組織の文書の中身（版・添付・部屋の退避）は全部消えた。ほかの人のものは残る。
    expect(await t.present(t.aliceDocs.flatMap((d) => d.keys))).toBe(0)
    expect(await t.present(t.bobOwn.keys)).toBe(t.bobOwn.keys.length)
    expect(await t.present(t.carolDoc.keys)).toBe(t.carolDoc.keys.length)
    expect(await t.present(t.moved.keys)).toBe(t.moved.keys.length)
    // 部屋: 消した文書の全部に「消す」を知らせた（ごみ箱の完全削除の道）。
    expect([...new Set(t.notified)].sort()).toEqual(t.aliceDocs.map((d) => d.id).sort())
    // KV: Alice の鍵は無い。Bob の鍵は残る。
    expect([...t.kv.store.keys()].sort()).toEqual([`grant:${t.bob.id}:g-bob`, `token:${t.bob.id}:g-bob:t1`])
    // ログインの提供元の側の利用者を、元の外の ID で1回消した。
    expect(t.external).toEqual(['user_Alice'])

    // 利用者の行: ID だけが残り、人を指す値は無い。
    const [row] = await t.db.select().from(users).where(eq(users.id, t.alice.id))
    expect(row).toMatchObject({
      email: null,
      name: null,
      avatarUrl: null,
      preferences: null,
      externalId: `deleted:${t.alice.id}`,
      isActive: false,
      deletedAt: DUE,
    })
    // 消した組織: 消した印・名前は空・メンバーは居ない。
    const gone = await t.db.select().from(orgs).where(sql`${orgs.id} IN (${t.alice.personal}, ${t.t1})`)
    expect(gone.map((o) => [o.name, o.deletedAt])).toEqual([
      ['', DUE],
      ['', DUE],
    ])
    const liveMembers = await t.db
      .select()
      .from(orgMembers)
      .where(sql`${orgMembers.orgId} IN (${t.alice.personal}, ${t.t1}) AND ${orgMembers.removedAt} IS NULL`)
    expect(liveMembers).toEqual([])

    // 残すもの: Carol の組織の Alice のコメント（画面の形では「退会した人」）。Carol への知らせ（ID だけ）。
    const views = await listThreads(t.db, t.carolDoc.id, t.carol.id)
    const shown = views.flatMap((v) => v.comments).find((c) => c.id === t.aliceComment)
    expect(shown).toMatchObject({ body: 'Alice answers', author: null, authorDeleted: true, authorId: t.alice.id })
    const carolView = views.flatMap((v) => v.comments).find((c) => c.body === 'Carol asks')
    expect(carolView?.authorDeleted).toBe(false)
    expect(carolView?.reactions).toEqual([])
    // Alice のエージェントの承認と質問は、期限切れで行は残る（だれが、の ID だけ）。
    expect(await t.db.all(sql`SELECT "id", "status" FROM "approvals"`)).toEqual([{ id: 'ap-alice', status: 'expired' }])
    expect(await t.db.all(sql`SELECT "id", "status" FROM "questions"`)).toEqual([{ id: 'q-alice', status: 'expired' }])
    // ほかの人の組織の Alice の持ち物は、その組織の owner（Carol）に移った。
    const [movedRow] = await t.db.select().from(artifacts).where(eq(artifacts.id, t.moved.id))
    expect(movedRow?.ownerId).toBe(t.carol.id)
    // Carol と Bob の、Alice に関わらない控えは残る。
    const carolMail = await t.db.all(sql`SELECT "id" FROM "mail_outbox" ORDER BY "id"`)
    expect(carolMail).toEqual([{ id: 'm-carol' }])
    const blocks = await t.db.all(sql`SELECT "id" FROM "mail_blocks" ORDER BY "id"`)
    expect(blocks).toEqual([{ id: 'b4' }])
    const invites = await t.db.all(sql`SELECT "id", "revoked_at" FROM "invitations" ORDER BY "id"`)
    // Bob が Alice のチームの組織に出した招待は、組織を消したので取り消し（行は組織の記録として残る）。
    expect(invites).toEqual([{ id: 'i-t1', revoked_at: DUE }])
  })

  test('the audit log records the request, the transfer and the purge, with no name, email or organization name', async () => {
    const t = await setup()
    await t.request()
    await t.run()
    const rows = await t.db.select().from(auditLog)
    const actions = rows.map((r) => r.action)
    expect(actions).toContain('account.deletion.request')
    expect(rows.filter((r) => r.action === 'account.purge').map((r) => (r.detail as { stage: string }).stage)).toEqual([
      'started',
      'done',
    ])
    // 文書の完全削除は、ごみ箱の道の記録（理由 account）。文書ごとに始めた・終えたが1つずつ。
    const purges = rows.filter((r) => r.action === 'artifact.purge')
    expect(purges.every((r) => (r.detail as { reason: string }).reason === 'account')).toBe(true)
    for (const d of t.aliceDocs) {
      expect(purges.filter((r) => r.artifactId === d.id).map((r) => (r.detail as { stage: string }).stage)).toEqual([
        'started',
        'done',
      ])
    }
    const transfer = rows.find((r) => r.action === 'artifact.owner.transfer' && r.targetId === t.moved.id)
    expect(transfer?.detail).toMatchObject({ from: t.alice.id, to: t.carol.id, reason: 'account.delete' })
    // 人を指す値（名前・メール・組織の名前）は、どの行にも無い。
    const text = JSON.stringify(rows)
    for (const value of [ALICE_EMAIL, ALICE_NAME, 'Alice Team', "Alice's space", 'user_Alice']) {
      expect({ value, found: text.includes(value) }).toEqual({ value, found: false })
    }
  })

  test('overlapping runs purge once: one claim at a time, every document purged once', async () => {
    const t = await setup()
    await t.request()
    // 2つの回が同時に印を取ろうとしても、取れるのは1つ。
    const [a, b] = await Promise.all([claimDeletion(t.db, t.alice.id, DUE), claimDeletion(t.db, t.alice.id, DUE)])
    expect([a, b].filter((x) => x !== null)).toHaveLength(1)
    // 印の期限の内は、ほかの回は何もしない。
    const blocked = await t.run({ now: DUE + 1 })
    expect(blocked).toMatchObject({ done: 0, partial: [] })
    expect(t.notified).toEqual([])
    // 期限が切れたら、次の回が続きから消す。同時に2つ走らせても、消すのは1回。
    const later = DUE + 11 * 60 * 1000
    const [r1, r2] = await Promise.all([t.run({ now: later }), t.run({ now: later })])
    expect(r1.done + r2.done).toBe(1)
    const purgeDone = (await t.db.select().from(auditLog)).filter(
      (r) => r.action === 'artifact.purge' && (r.detail as { stage: string }).stage === 'done',
    )
    expect(purgeDone.map((r) => r.artifactId).sort()).toEqual(t.aliceDocs.map((d) => d.id).sort())
    expect(t.external).toEqual(['user_Alice'])
    expect(totalRemains(await remainsOf(t))).toBe(0)
  })

  test('a run that stops halfway (budget, a room that does not answer, the login provider) is finished by later runs', async () => {
    const t = await setup()
    await t.request()
    const BUDGET = 14
    // 1回目: 部屋の1つが答えない。2回目以降: 提供元が1回だけ断る。予算は小さい。
    let roomFails = 1
    let providerFails = 1
    const runs: Awaited<ReturnType<typeof t.run>>[] = []
    for (let i = 0; i < 40; i++) {
      const report = await t.run({
        now: DUE + i * 60 * 60 * 1000,
        budget: BUDGET,
        notify: () => (roomFails-- > 0 ? { delivered: false } : { delivered: true }),
        deleteExternal: () => (providerFails-- > 0 ? { ok: false, reason: 'rate_limited' } : { ok: true }),
      })
      runs.push(report)
      if (report.done === 1) break
    }
    expect(runs.length).toBeGreaterThan(2)
    expect(runs.at(-1)?.done).toBe(1)
    // どの回も予算の内。
    for (const r of runs) expect(r.subrequests).toBeLessThanOrEqual(BUDGET + 1)
    // 途中の回は「止めた」で、段が分かる。予算だけの止めは失敗にしない。部屋・提供元の止めは失敗として記録する。
    const stages = runs.flatMap((r) => r.partial.map((p) => `${p.stage}:${p.reason}`))
    expect(stages).toContain('artifacts:RoomPurgeNotDelivered')
    expect(stages).toContain('external:rate_limited')
    for (const reason of ['budget', 'partial', 'deferred']) {
      expect(
        accountPurgeFailure({
          done: 0,
          partial: [{ stage: 'artifacts', reason }],
          leftovers: 0,
          externalUnsupported: 0,
          subrequests: 0,
        }),
      ).toBeNull()
    }
    expect(
      accountPurgeFailure({
        done: 0,
        partial: [{ stage: 'external', reason: 'rate_limited' }],
        leftovers: 0,
        externalUnsupported: 0,
        subrequests: 0,
      }),
    ).toContain('external:rate_limited')
    // 終わった後は、全部 0。監査の「始めた」「終えた」は1つずつ。
    expect(totalRemains(await remainsOf(t))).toBe(0)
    expect(await t.present(t.aliceDocs.flatMap((d) => d.keys))).toBe(0)
    const stagesInAudit = (await t.db.select().from(auditLog))
      .filter((r) => r.action === 'account.purge')
      .map((r) => (r.detail as { stage: string }).stage)
    expect(stagesInAudit).toEqual(['started', 'done'])
  })

  test('cancelled requests and requests still in the grace period are never touched; a done account is not purged again', async () => {
    const t = await setup()
    await t.request()
    await t.run()
    const notices = t.notified.length
    const again = await t.run({ now: DUE + 2 * ACCOUNT_GRACE_MS })
    expect(again).toMatchObject({ done: 0, partial: [] })
    expect(t.notified.length).toBe(notices)
    expect(t.external).toEqual(['user_Alice'])
  })

  test('a team organization that gained another owner during the grace period is left, not deleted', async () => {
    const t = await setup()
    await t.request()
    // 猶予の間に、Bob が owner になった（運営の手当てなど）。
    await t.db
      .update(orgMembers)
      .set({ role: 'owner' })
      .where(and(eq(orgMembers.orgId, t.t1), eq(orgMembers.userId, t.bob.id)))
    await t.run()
    const [team] = await t.db.select().from(orgs).where(eq(orgs.id, t.t1))
    expect(team).toMatchObject({ name: 'Alice Team', deletedAt: null })
    // Alice の持ち物は Bob に移り、Bob の文書は残る。
    const docs = await t.db.select().from(artifacts).where(eq(artifacts.orgId, t.t1))
    expect(docs.map((d) => d.ownerId).sort()).toEqual([t.bob.id, t.bob.id])
    expect(await t.present(t.t1Bob.keys)).toBe(t.t1Bob.keys.length)
    expect(
      totalRemains(
        await countAccountRemains(t.db, t.kv as unknown as KVNamespace, t.alice.id, {
          orgIds: [t.alice.personal],
          emailHash: t.aliceHash,
        }),
      ),
    ).toBe(0)
  })

  test('a cloud-only table keyed by the user ID (no foreign key, like TK-4 holds or TK-6 consent records) is left alone and not counted', async () => {
    const t = await setup()
    // 名前はテストだけの作り物（本体はクラウド版の表の名前を書かない。F15: 同意の記録は退会の後も残す）。
    await t.db.run(sql`CREATE TABLE "fixture_cloud_records" ("user_id" text NOT NULL, "kind" text NOT NULL,
      "version" text NOT NULL, "created_at" integer NOT NULL)`)
    await t.db.run(sql`INSERT INTO "fixture_cloud_records" VALUES (${t.alice.id}, 'terms', '2026-11', ${NOW})`)
    await t.request()
    const report = await t.run()
    expect(report).toMatchObject({ done: 1, partial: [], leftovers: 0 })
    expect(await t.db.all(sql`SELECT "user_id", "kind", "version" FROM "fixture_cloud_records"`)).toEqual([
      { user_id: t.alice.id, kind: 'terms', version: '2026-11' },
    ])
    expect(totalRemains(await remainsOf(t))).toBe(0)
  })

  test('an upload ticket that names the person only as requested_by (another user is the actor) is counted and removed; tickets of others stay', async () => {
    const t = await setup()
    const ticket = (id: string, actor: string, requestedBy: string | null) =>
      t.db.run(sql`INSERT INTO "upload_tickets" ("id", "token_hash", "artifact_id", "actor_via", "actor_user_id",
        "actor_credential_id", "requested_by", "content_hash", "size_bytes", "file_name", "expires_at", "created_at")
        VALUES (${id}, ${hex()}, ${t.carolDoc.id}, 'api_key', ${actor}, ${`k-${id}`}, ${requestedBy}, ${hex()}, 10,
        'a.pdf', ${NOW + 1000}, ${NOW})`)
    await ticket('ut-requested', t.carol.id, t.alice.id)
    await ticket('ut-carol', t.carol.id, t.carol.id)
    await t.request()
    // 準備の券（ut-alice。Alice が出した）と、Alice が頼んだだけの券を数える。
    expect((await remainsOf(t)).upload_tickets).toBe(2)
    const report = await t.run()
    expect(report).toMatchObject({ done: 1, partial: [], leftovers: 0 })
    expect((await remainsOf(t)).upload_tickets).toBe(0)
    expect(await t.db.all(sql`SELECT "id" FROM "upload_tickets" ORDER BY "id"`)).toEqual([{ id: 'ut-carol' }])
  })

  test('without a provider delete in the slot, the purge finishes and reports it', async () => {
    const t = await setup()
    await t.request()
    const report = await runAccountPurge(t.env, {
      now: DUE,
      budget: 400,
      notify: (async () => ({ delivered: true })) as never,
      deleteExternal: null,
    })
    expect(report).toMatchObject({ done: 1, externalUnsupported: 1, leftovers: 0 })
    const [row] = await t.db.select().from(users).where(eq(users.id, t.alice.id))
    expect(row?.externalId).toBe(`deleted:${t.alice.id}`)
  })
})

describe('T3b: project members and project invitations of the person are purged and counted', () => {
  test("Alice's project membership and the project invitations she sent or got are gone; Carol's project stays", async () => {
    const t = await setup()
    const project = await seedFolder(t.db, { orgId: t.t2, createdBy: t.carol.id })
    await t.db
      .insert(projects)
      .values({ folderId: project, sharedAt: NOW, sharedBy: t.carol.id, createdAt: NOW, updatedAt: NOW })
    await t.db.insert(projectMembers).values([
      { projectId: project, userId: t.carol.id, role: 'manager', addedBy: t.carol.id, createdAt: NOW },
      { projectId: project, userId: t.alice.id, role: 'editor', addedBy: t.carol.id, createdAt: NOW },
    ])
    const invite = (id: string, email: string, hash: string, invitedBy: string) => ({
      id,
      orgId: t.t2,
      projectId: project,
      role: 'viewer' as const,
      email,
      emailHash: hash,
      tokenHash: hex(),
      invitedBy,
      createdAt: NOW,
      expiresAt: NOW + 14 * 86_400_000,
    })
    await t.db
      .insert(projectInvitations)
      .values([
        invite('pi-by-alice', 'friend@example.org', await emailHash('friend@example.org'), t.alice.id),
        invite('pi-to-alice', 'alice@example.com', t.aliceHash, t.carol.id),
      ])
    expect((await t.request()).ok).toBe(true)
    const before = await remainsOf(t)
    expect(before.project_members).toBe(1)
    expect(before.project_invitations).toBe(2)
    await t.run()
    const after = await remainsOf(t)
    expect(after.project_members).toBe(0)
    expect(after.project_invitations).toBe(0)
    expect(totalRemains(after)).toBe(0)
    expect((await t.db.select().from(projects).where(eq(projects.folderId, project))).length).toBe(1)
    const left = await t.db.select().from(projectMembers).where(eq(projectMembers.projectId, project))
    expect(left.map((m) => m.userId)).toEqual([t.carol.id])
  })
})
