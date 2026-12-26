import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import * as schema from './schema'
import {
  approvals,
  artifacts,
  attachments,
  auditLog,
  commentThreads,
  comments,
  events,
  folders,
  idempotencyKeys,
  oauthAccessTokens,
  oauthAuthCodes,
  oauthGrants,
  oauthRefreshTokens,
  orgMembers,
  orgs,
  pins,
  recentOpens,
  roomOutbox,
  shares,
  users,
  versions,
} from './schema'
import {
  fakeHash,
  seedApiKey,
  seedArtifact,
  seedAttachment,
  seedCast,
  seedComment,
  seedFolder,
  seedLinkShare,
  seedMember,
  seedOAuthGrant,
  seedOrg,
  seedShare,
  seedThread,
  seedUser,
  seedVersion,
} from './seed'

// 表と移行（SPEC 5.2）。空のデータベースに移行を当てて（src/test/harness.ts の makeDb が drizzle/ の .sql を
// 名前の順に当てる）、表・索引・一意の決まり・外部キー・値の決まりが、実際に効くことを確かめる。
// 本物の D1（workerd）に `wrangler d1 migrations apply --local` で当てる確かめは test/workerd/db.test.ts。

const DRIZZLE_DIR = join(import.meta.dir, '../../drizzle')
const NOW = 1_800_000_000_000

type Raw = { all: (q: unknown) => Promise<Record<string, unknown>[]> }
const rows = (db: unknown, query: unknown) => (db as Raw).all(query)
const names = async (db: unknown, type: string) =>
  (
    await rows(db, sql`SELECT name FROM sqlite_master WHERE type = ${type} AND name NOT LIKE 'sqlite_%' ORDER BY name`)
  ).map((r) => String(r.name))
/** 断られること（どの決まりで断られたかまで）を確かめる。 */
const refused = async (run: () => Promise<unknown>, because: RegExp) => {
  let error: unknown = null
  try {
    await run()
  } catch (e) {
    error = e
  }
  expect(error).not.toBeNull()
  const messages: string[] = []
  for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message)
  expect(messages.join(' | ')).toMatch(because)
}

describe('the migrations create the tables of SPEC 5.2 (24), questions (T2a-10) and the three mail tables (TM-1), and nothing else', () => {
  test('exactly the 28 tables', async () => {
    const db = makeDb()
    expect(await names(db, 'table')).toEqual([...schema.TABLE_NAMES].sort())
    // 30 個め: 退会の申し込み（account_deletions。TK-5）。31 個め: 一覧のカードの下見（artifact_previews。TH-2）。
    // 32 個め: エージェントの上げる券（upload_tickets。TD-6）。33 個め: 最後に開いた時刻（recent_opens。最近使ったもの）。
    // 34〜37 個め: プロジェクト（projects・project_members・project_pins・project_invitations。SPEC_projects の T2）。
    expect(schema.TABLE_NAMES.length).toBe(37)
  })

  test('the tables we did not carry over are not there', async () => {
    const tables = await names(makeDb(), 'table')
    for (const gone of [
      'documents',
      'change_log',
      'site_summaries',
      'purged_event_counts',
      'sites',
      'spaces',
      'files',
    ]) {
      expect(tables).not.toContain(gone)
    }
    // `events` は、利用状況の記録ではなく、文書・ボードごとの出来事（連番つき）。
    const eventColumns = (await rows(makeDb(), sql`PRAGMA table_info(events)`)).map((r) => r.name)
    expect(eventColumns).toContain('seq')
    expect(eventColumns).not.toContain('cliVersion')
  })

  test('schema.ts and the migration files do not drift: generating again produces no statement', async () => {
    // drizzle-kit は、`drizzle/meta` の最後の写しと、今の schema.ts を比べて、次の移行を作る。
    // 差が無ければ、作る文は0個。schema.ts だけを変えて `bun run db:generate` を忘れると、ここが落ちる。
    const require = createRequire(import.meta.url)
    const kit = require('drizzle-kit/api') as {
      generateSQLiteDrizzleJson: (imports: Record<string, unknown>, prevId?: string) => Promise<unknown>
      generateSQLiteMigration: (prev: unknown, cur: unknown) => Promise<string[]>
    }
    const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')) as {
      entries: { idx: number; tag: string }[]
    }
    const last = journal.entries.at(-1)
    if (!last) throw new Error('no migration')
    const snapshot = JSON.parse(
      readFileSync(join(DRIZZLE_DIR, `meta/${String(last.idx).padStart(4, '0')}_snapshot.json`), 'utf8'),
    )
    const current = await kit.generateSQLiteDrizzleJson(schema)
    expect(await kit.generateSQLiteMigration(snapshot, current)).toEqual([])
    // 逆も確かめる: 空の写しからは、文が出る（この確かめが、いつも「差なし」と答えるものでないこと）。
    const empty = await kit.generateSQLiteDrizzleJson({})
    expect((await kit.generateSQLiteMigration(empty, current)).length).toBeGreaterThan(24)
  })

  test('every migration file is in the journal, in order', () => {
    const files = readdirSync(DRIZZLE_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()
    const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, 'meta/_journal.json'), 'utf8')) as {
      entries: { tag: string }[]
    }
    expect(files).toEqual(journal.entries.map((e) => `${e.tag}.sql`))
    // 0002: 完全に消すときの続きの位置（artifacts.purge_progress。fix 58、仕様設計の決め）。
    // 0003: 写したときの題（versions.title。直しの一覧の 11、仕様設計の決め）。
    // 0004: 最後に直した人（artifacts.last_edit*。T2a-11）。
    // 0005: エージェントの質問のカード（questions。T2a-10）。
    // 0006: アプリの中の知らせ（notifications.approval_id・question_id と索引。T2b-1）。
    // 0007: 種類の新しい列（artifacts.kind_v2 と、2つの列を食い違わせない引き金。TC-1。手で書いた。表を作り直さない）。
    // 0008: 公開リンクの印を鍵で閉じたもの（shares.link_token_enc。T2b-8。列を足すだけ）。
    // 0009: メール（mail_outbox・mail_blocks・mail_state。TM-1。表を足すだけ）。
    // 0010: コメントの時刻の索引（comments_created。TM-3 の通知メールのまとめ。索引を足すだけ）。
    // 0011: 招待（invitations。TM-2。表を足すだけ）。
    // 0012: 文書のページの幅（artifacts.page_width。T2b-13。列を足すだけ）。
    // 0013: 管理者の設定（orgs の6列。TC-3。列を足すだけ）。
    // 0014: メールを最後に確かめた時刻（users.email_checked_at。TM-4。列を足すだけ）。
    // 0015: チームの組織（orgs.created_by・orgs.deleted_at。TK-1a。列を足すだけ）。
    // 0016: 退会（account_deletions と users.deleted_at。TK-5。表と列を足すだけ）。
    // 0017: メールの言語の新しい列（mail_outbox.locale_v2。CHECK なし。SPEC_i18n_v01 TI-5。列を足すだけ）。
    // 0018: 一覧のカードの下見（artifact_previews。SPEC_thumbs_v01 TH-2。表を足すだけ）。
    // 0019: 招待メールの全体の数を数える索引（mail_outbox_purpose_created。SPEC_open_abuse_v01 TU-3。索引を足すだけ）。
    // 0020: エージェントの上げる券（upload_tickets。TD-6。表を足すだけ）。
    // 0021: 最後に開いた時刻（recent_opens。左のメニューの「最近使ったもの」。表を足すだけ）。
    // 0022: プロジェクト（folders.project_id と4つの表。SPEC_projects T2。表と列を足し、最後の UPDATE だけ手で足した）。
    expect(files).toEqual([
      '0000_tables.sql',
      '0001_immutable_rows.sql',
      '0002_purge_progress.sql',
      '0003_version_title.sql',
      '0004_last_editor.sql',
      '0005_questions.sql',
      '0006_notices.sql',
      '0007_kinds.sql',
      '0008_link_token_enc.sql',
      '0009_mail.sql',
      '0010_comment_created.sql',
      '0011_invitations.sql',
      '0012_page_width.sql',
      '0013_org_settings.sql',
      '0014_email_checked.sql',
      '0015_team_orgs.sql',
      '0016_account_deletion.sql',
      '0017_mail_locale.sql',
      '0018_artifact_previews.sql',
      '0019_mail_outbox_purpose.sql',
      '0020_upload_tickets.sql',
      '0021_recent_opens.sql',
      '0022_projects.sql',
    ])
  })
})

describe('column rules', () => {
  test('every time column is an integer (milliseconds); no time is kept as text', async () => {
    const db = makeDb()
    let checked = 0
    for (const table of schema.TABLE_NAMES) {
      for (const column of await rows(db, sql.raw(`PRAGMA table_info(${table})`))) {
        if (!/_at$/.test(String(column.name))) continue
        expect(`${table}.${column.name}: ${String(column.type).toLowerCase()}`).toBe(`${table}.${column.name}: integer`)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(50)
  })

  // T2b-8: 秘密を持つ列は、ハッシュ（_hash）か、Worker の秘密の鍵で閉じた暗号（_enc。D1 だけでは開けない）だけ。
  // 暗号の列は、下の一覧に名前で足したものだけ（公開リンクの印を、持ち主が後からコピーするため）。
  test('a column that holds a secret holds its hash (or, named here, a value sealed by a Worker secret)', async () => {
    const db = makeDb()
    const secretLike = /(token|code|secret|handle|cookie|browser_value|password)/
    // 秘密そのものではない列: Cookie の名前、冪等キー（呼ぶ側が決める番号）、API キーの見分け用の頭の部分。
    const notSecret = new Set(['oauth_consents.browser_cookie'])
    const found: string[] = []
    for (const table of schema.TABLE_NAMES) {
      for (const column of await rows(db, sql.raw(`PRAGMA table_info(${table})`))) {
        const name = `${table}.${column.name}`
        if (!secretLike.test(String(column.name)) || notSecret.has(name)) continue
        found.push(name)
        expect(name).toMatch(/_(hash|enc)$/)
      }
    }
    expect(found.sort()).toEqual([
      'invitations.token_hash',
      'oauth_access_tokens.token_hash',
      'oauth_auth_codes.code_hash',
      'oauth_consents.browser_value_hash',
      'oauth_consents.handle_hash',
      'oauth_refresh_tokens.token_hash',
      'project_invitations.token_hash',
      'shares.link_token_enc',
      'shares.link_token_hash',
      'upload_tickets.token_hash',
    ])
    expect((await rows(db, sql`PRAGMA table_info(api_keys)`)).map((c) => c.name)).toContain('hash')
  })

  test('a hash column refuses anything that is not 64 lowercase hex characters', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    for (const bad of ['appk_plain_text_secret', 'A'.repeat(64), 'f'.repeat(63), `${'f'.repeat(63)}g`]) {
      await refused(() => seedApiKey(db, { userId: user, hash: bad }), /CHECK constraint failed: api_keys_hash_chk/)
    }
    await seedApiKey(db, { userId: user, hash: 'f'.repeat(64) })
  })

  test('indexes that later tasks rely on are there (the migration reaches the harness)', async () => {
    const indexes = new Set(await names(makeDb(), 'index'))
    for (const idx of [
      'users_identity_unq',
      'orgs_instance_unq',
      'orgs_personal_owner_unq',
      'org_members_user',
      'artifacts_org_updated',
      'artifacts_owner_updated',
      'artifacts_deleted',
      'shares_link_token_unq',
      'shares_live_subject_unq',
      'shares_subject',
      'api_keys_hash_unq',
      'comment_threads_artifact_status',
      'comments_thread_created',
      'events_created',
      'oauth_refresh_tokens_current_unq',
      'oauth_refresh_tokens_generation_unq',
      'room_outbox_next_attempt',
      'idempotency_keys_expires',
      'audit_log_org_created',
    ]) {
      expect([idx, indexes.has(idx)]).toEqual([idx, true])
    }
  })
})

describe('foreign keys are enforced', () => {
  test('a row that points at nothing is refused', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    const org = await seedOrg(db)
    const FK = /FOREIGN KEY constraint failed/
    await refused(() => seedArtifact(db, { orgId: 'no-such-org', ownerId: user }), FK)
    await refused(() => seedArtifact(db, { orgId: org, ownerId: 'no-such-user' }), FK)
    await refused(() => seedMember(db, org, 'no-such-user'), FK)
    await refused(() => seedApiKey(db, { userId: 'no-such-user' }), FK)
    await refused(() => seedOAuthGrant(db, { userId: 'no-such-user' }), FK)
    await refused(() => seedVersion(db, { artifactId: 'no-such-artifact' }), FK)
    const doc = await seedArtifact(db, { orgId: org, ownerId: user })
    await refused(() => seedShare(db, { artifactId: 'no-such-artifact', userId: user, createdBy: user }), FK)
    // 固定の版の共有と、版に付く添付は、その文書の、ある版だけを指せる。
    await refused(() => seedLinkShare(db, { artifactId: doc, createdBy: user, pinnedVersion: 5 }), FK)
    await refused(() => seedAttachment(db, { artifactId: doc, versionNo: 5 }), FK)
    await refused(() => seedArtifact(db, { orgId: org, ownerId: user, folderId: 'no-such-folder' }), FK)
    await refused(
      async () =>
        db
          .insert(oauthAccessTokens)
          .values({ tokenHash: await fakeHash('t'), grantId: 'no-such-grant', expiresAt: NOW }),
      FK,
    )
  })

  test('purging an artifact removes everything attached to it, and nothing else', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const keep = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    for (const artifactId of [cast.doc, keep]) {
      const version = await seedVersion(db, { artifactId })
      await seedAttachment(db, { artifactId, versionNo: version })
      await seedAttachment(db, { artifactId })
      await seedLinkShare(db, { artifactId, createdBy: cast.owner, pinnedVersion: version })
      const thread = await seedThread(db, { artifactId, actorUserId: cast.owner })
      await seedComment(db, { threadId: thread, actorUserId: cast.owner })
      await db.insert(pins).values({ userId: cast.owner, artifactId })
      await db.insert(recentOpens).values({ userId: cast.owner, artifactId, openedAt: NOW })
      await db.insert(events).values({ artifactId, seq: 1, type: 'version.created', payload: {}, actorVia: 'system' })
      await db.insert(roomOutbox).values({ artifactId, kind: 'access-changed', nextAttemptAt: NOW })
      await db.insert(approvals).values({
        artifactId,
        actorVia: 'oauth',
        actorUserId: cast.owner,
        actorCredentialId: 'grant-x',
        requestedBy: cast.owner,
        action: 'share.widen',
        change: { to: 'link' },
        changeHash: await fakeHash('change'),
        baseMetaRev: 0,
        expiresAt: NOW + 1000,
      })
      await db.insert(auditLog).values({
        orgId: cast.orgId,
        actorVia: 'session',
        actorUserId: cast.owner,
        action: 'share.create',
        targetType: 'artifact',
        targetId: artifactId,
        artifactId,
      })
    }
    // biome-ignore lint/suspicious/noExplicitAny: 表を順に回すための、ゆるい型
    const count = async (table: any, artifactId: string) =>
      (
        await db
          .select({ n: sql<number>`count(*)`.as('n') })
          .from(table)
          .where(eq(table.artifactId, artifactId))
      )[0].n

    await db.delete(artifacts).where(eq(artifacts.id, cast.doc))

    for (const table of [
      versions,
      attachments,
      shares,
      commentThreads,
      pins,
      recentOpens,
      events,
      roomOutbox,
      approvals,
    ]) {
      expect(await count(table, cast.doc)).toBe(0)
      expect(await count(table, keep)).toBeGreaterThan(0)
    }
    expect((await db.select().from(comments)).length).toBe(1)
    // 監査の記録は、対象が消えても残る。
    expect(await count(auditLog, cast.doc)).toBe(1)
    // 人と組織は残る。
    expect((await db.select().from(users).where(eq(users.id, cast.owner))).length).toBe(1)
  })

  test('a user or an org that something still points at cannot be deleted', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await refused(() => db.delete(users).where(eq(users.id, cast.owner)), /FOREIGN KEY constraint failed/)
    await refused(() => db.delete(orgs).where(eq(orgs.id, cast.orgId)), /FOREIGN KEY constraint failed/)
  })

  test('deleting a folder moves its artifacts to the top; a folder with child folders cannot be deleted', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const parent = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner })
    const child = await seedFolder(db, { orgId: cast.orgId, createdBy: cast.owner, parentId: parent })
    const inChild = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, folderId: child })
    await refused(() => db.delete(folders).where(eq(folders.id, parent)), /FOREIGN KEY constraint failed/)
    await db.delete(folders).where(eq(folders.id, child))
    expect((await db.select().from(artifacts).where(eq(artifacts.id, inChild)))[0].folderId).toBeNull()
    await db.delete(folders).where(eq(folders.id, parent))
  })
})

describe('unique rules', () => {
  const UNIQUE = /UNIQUE constraint failed/

  test('one user per login provider and external id; the same email may appear twice', async () => {
    const db = makeDb()
    await seedUser(db, { loginProvider: 'access', externalId: 'sub-1', email: 'same@example.com' })
    await refused(
      () => seedUser(db, { loginProvider: 'access', externalId: 'sub-1', email: 'other@example.com' }),
      UNIQUE,
    )
    await seedUser(db, { loginProvider: 'clerk', externalId: 'sub-1', email: 'same@example.com' })
    await seedUser(db, { loginProvider: 'access', externalId: 'sub-2', email: 'same@example.com' })
    expect((await db.select().from(users)).length).toBe(3)
  })

  test('one instance org; one personal org per person', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    await seedOrg(db, { kind: 'instance' })
    await refused(() => seedOrg(db, { kind: 'instance' }), UNIQUE)
    await seedOrg(db, { kind: 'personal', personalOwnerId: user })
    await refused(() => seedOrg(db, { kind: 'personal', personalOwnerId: user }), UNIQUE)
    await seedOrg(db, { kind: 'team' })
    await seedOrg(db, { kind: 'team' })
  })

  test('one membership row per org and person', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    const org = await seedOrg(db)
    await seedMember(db, org, user)
    await refused(() => seedMember(db, org, user, 'admin'), UNIQUE)
  })

  test('one live share per subject; a revoked one does not block a new one; links are not limited', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await refused(
      () => seedShare(db, { artifactId: cast.doc, userId: cast.viewer, role: 'editor', createdBy: cast.owner }),
      UNIQUE,
    )
    await db.update(shares).set({ revokedAt: NOW }).where(eq(shares.subjectId, cast.viewer))
    await seedShare(db, { artifactId: cast.doc, userId: cast.viewer, role: 'editor', createdBy: cast.owner })
    await seedShare(db, { artifactId: cast.doc, orgId: cast.orgId, createdBy: cast.owner })
    await refused(() => seedShare(db, { artifactId: cast.doc, orgId: cast.orgId, createdBy: cast.owner }), UNIQUE)
    await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    await seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner })
    await refused(
      () =>
        seedLinkShare(db, { artifactId: cast.doc, createdBy: cast.owner, token: 'same' }).then(() =>
          seedLinkShare(db, { artifactId: cast.trashed, createdBy: cast.owner, token: 'same' }),
        ),
      UNIQUE,
    )
  })

  test('version numbers, event numbers, pins and recent opens do not repeat', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedVersion(db, { artifactId: cast.doc, versionNo: 1 })
    await refused(() => seedVersion(db, { artifactId: cast.doc, versionNo: 1 }), UNIQUE)
    await db.insert(events).values({ artifactId: cast.doc, seq: 1, type: 't', payload: {}, actorVia: 'system' })
    await refused(
      () => db.insert(events).values({ artifactId: cast.doc, seq: 1, type: 't', payload: {}, actorVia: 'system' }),
      UNIQUE,
    )
    await db.insert(pins).values({ userId: cast.owner, artifactId: cast.doc })
    await refused(() => db.insert(pins).values({ userId: cast.owner, artifactId: cast.doc }), UNIQUE)
    // 最後に開いた時刻は、人と文書の組に1行（開き直しは、同じ行の時刻を進める）。
    await db.insert(recentOpens).values({ userId: cast.owner, artifactId: cast.doc, openedAt: NOW })
    await refused(
      () => db.insert(recentOpens).values({ userId: cast.owner, artifactId: cast.doc, openedAt: NOW + 1 }),
      UNIQUE,
    )
  })

  test('API key hashes, OAuth codes and tokens do not repeat; one code per grant; one current refresh token per grant', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    await seedApiKey(db, { userId: user, hash: 'a'.repeat(64) })
    await refused(() => seedApiKey(db, { userId: user, hash: 'a'.repeat(64) }), UNIQUE)

    const grant = await seedOAuthGrant(db, { userId: user })
    await db.insert(oauthAuthCodes).values({ codeHash: 'c'.repeat(64), grantId: grant, expiresAt: NOW })
    await refused(
      () => db.insert(oauthAuthCodes).values({ codeHash: 'd'.repeat(64), grantId: grant, expiresAt: NOW }),
      UNIQUE,
    )

    const token = (hash: string, generation: number, state: 'current' | 'pending' | 'rotating' | 'used') =>
      db.insert(oauthRefreshTokens).values({ tokenHash: hash.repeat(64), grantId: grant, generation, state })
    await token('1', 1, 'current')
    await refused(() => token('2', 2, 'current'), UNIQUE)
    await refused(() => token('2', 1, 'used'), UNIQUE)
    // 入れ替え: 古い券が current でなくなってから、次の世代を current で足す。使用済みの券は、消さずに残る。
    await db.update(oauthRefreshTokens).set({ state: 'rotating' }).where(eq(oauthRefreshTokens.generation, 1))
    await token('2', 2, 'current')
    await db.update(oauthRefreshTokens).set({ state: 'used', usedAt: NOW }).where(eq(oauthRefreshTokens.generation, 1))
    expect((await db.select().from(oauthRefreshTokens)).map((r) => `${r.generation}:${r.state}`).sort()).toEqual([
      '1:used',
      '2:current',
    ])
  })

  test('an idempotency key is one row per person, operation and key', async () => {
    const db = makeDb()
    const a = await seedUser(db)
    const b = await seedUser(db)
    const row = (userId: string, operation: string, key: string) =>
      db.insert(idempotencyKeys).values({ userId, operation, key, expiresAt: NOW + 1000 })
    await row(a, 'POST /api/artifacts', 'k1')
    await refused(() => row(a, 'POST /api/artifacts', 'k1'), UNIQUE)
    await row(b, 'POST /api/artifacts', 'k1')
    await row(a, 'POST /api/folders', 'k1')
  })
})

describe('value rules (kinds, roles, states)', () => {
  const CHECK = (name: string) => new RegExp(`CHECK constraint failed: ${name}`)

  test('users, orgs, memberships', async () => {
    const db = makeDb()
    const user = await seedUser(db)
    const org = await seedOrg(db)
    await refused(() => seedUser(db, { loginProvider: 'google' as never }), CHECK('users_login_provider_chk'))
    await refused(() => seedUser(db, { externalId: '' }), CHECK('users_external_id_chk'))
    await refused(() => seedOrg(db, { kind: 'company' as never }), CHECK('orgs_kind_chk'))
    await refused(() => seedOrg(db, { kind: 'personal' }), CHECK('orgs_personal_owner_chk'))
    await refused(() => seedOrg(db, { kind: 'team', personalOwnerId: user }), CHECK('orgs_personal_owner_chk'))
    await refused(() => seedMember(db, org, user, 'superadmin' as never), CHECK('org_members_role_chk'))
    // 利用者ごとの設定は、JSON のオブジェクト（か、空）。
    await db
      .update(users)
      .set({ preferences: { listView: 'list' } })
      .where(eq(users.id, user))
    expect((await db.select().from(users).where(eq(users.id, user)))[0].preferences).toEqual({ listView: 'list' })
    await refused(
      () => db.run(sql`UPDATE users SET preferences = '["list"]' WHERE id = ${user}`),
      CHECK('users_preferences_chk'),
    )
    await refused(
      () => db.run(sql`UPDATE users SET preferences = 'list' WHERE id = ${user}`),
      CHECK('users_preferences_chk'),
    )
  })

  test('artifacts: kind, meta_rev, current version', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const make = (o: Record<string, unknown>) => seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner, ...o })
    // 種類（TC-1）: 正は列 kind_v2（5つの種類）。古い列 kind は doc・board・page のまま（sheet・slides の行は 'page'）。
    await refused(() => make({ kind: 'nope' }), CHECK('artifacts_kind_v2_chk'))
    await refused(() => make({ kind: 'doc', kindLegacy: 'sheet' as never }), CHECK('artifacts_kind_chk'))
    // 2つの列が食い違う行は、引き金（0007）が断る。
    await refused(() => make({ kind: 'board', kindLegacy: 'doc' }), /artifacts\.kind must match kind_v2/)
    await refused(() => make({ kind: 'sheet', kindLegacy: 'sheet' as never }), /artifacts\.kind must match kind_v2/)
    await refused(() => make({ metaRev: -1 }), CHECK('artifacts_meta_rev_chk'))
    await refused(() => make({ currentVersion: -1 }), CHECK('artifacts_current_version_chk'))
    await make({ kind: 'board' })
    await make({ kind: 'sheet' })
    await make({ kind: 'slides' })
  })

  test('shares: subject, role, link token, pinned version', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const base = { artifactId: cast.doc, createdBy: cast.owner }
    await refused(
      () => seedShare(db, { ...base, userId: cast.member, role: 'owner' as never }),
      CHECK('shares_role_chk'),
    )
    await refused(
      () => seedShare(db, { ...base, subjectType: 'everyone' as never, subjectId: 'x' }),
      CHECK('shares_subject_type_chk'),
    )
    // 公開リンクは、相手の ID を持たず、印のハッシュを持ち、役割は閲覧だけ。
    const link = (o: Record<string, unknown>) =>
      db.insert(shares).values({
        ...base,
        subjectType: 'link',
        subjectId: null,
        role: 'viewer',
        linkTokenHash: 'e'.repeat(64),
        ...o,
      } as never)
    await refused(() => link({ subjectId: cast.member }), CHECK('shares_subject_id_chk'))
    await refused(() => link({ linkTokenHash: null }), CHECK('shares_link_token_chk'))
    await refused(() => link({ linkTokenHash: 'tok_plain' }), CHECK('shares_link_token_hash_chk'))
    await refused(() => link({ role: 'editor' }), CHECK('shares_link_role_chk'))
    await refused(() => link({ pinnedVersion: 0 }), CHECK('shares_pinned_version_chk'))
    // 利用者あての共有は、印を持たない。
    await refused(
      () =>
        db.insert(shares).values({
          ...base,
          subjectType: 'user',
          subjectId: cast.member,
          role: 'viewer',
          linkTokenHash: 'e'.repeat(64),
        }),
      CHECK('shares_link_token_chk'),
    )
    await link({})
  })

  test('versions: number, trigger, restore source', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const make = (o: Record<string, unknown>) => seedVersion(db, { artifactId: cast.doc, ...o })
    await refused(() => make({ versionNo: 0 }), CHECK('versions_version_no_chk'))
    await refused(() => make({ trigger: 'whenever' }), CHECK('versions_trigger_chk'))
    await refused(() => make({ contentHash: 'not-a-hash' }), CHECK('versions_content_hash_chk'))
    await refused(() => make({ sizeBytes: -1 }), CHECK('versions_size_chk'))
    await make({ versionNo: 1 })
    // 復元は、前の版を名指しする。復元でない版は、名指ししない。
    await refused(() => make({ versionNo: 2, trigger: 'restore' }), CHECK('versions_restored_from_chk'))
    await refused(() => make({ versionNo: 2, trigger: 'manual', restoredFrom: 1 }), CHECK('versions_restored_from_chk'))
    await refused(
      () => make({ versionNo: 2, trigger: 'restore', restoredFrom: 2 }),
      CHECK('versions_restored_from_chk'),
    )
    await make({ versionNo: 2, trigger: 'restore', restoredFrom: 1 })
  })

  test('who did it: the four actor columns allow only the shapes a Person can have', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const comment = async (actor: Record<string, unknown>) => {
      const thread = await seedThread(db, { artifactId: cast.doc, actorUserId: cast.owner })
      return db
        .insert(comments)
        .values({ threadId: thread, body: 'x', actorUserId: cast.owner, actorVia: 'session', ...actor } as never)
    }
    await comment({ actorVia: 'session' })
    await comment({ actorVia: 'api_key', actorCredentialId: 'key-1', requestedBy: cast.owner })
    await comment({ actorVia: 'oauth', actorCredentialId: 'grant-1', requestedBy: cast.commenter })
    await refused(() => comment({ actorVia: 'robot' }), CHECK('comments_actor_via_chk'))
    await refused(
      () => comment({ actorVia: 'session', actorCredentialId: 'key-1' }),
      CHECK('comments_actor_credential_chk'),
    )
    await refused(() => comment({ actorVia: 'oauth' }), CHECK('comments_actor_credential_chk'))
    await refused(() => comment({ actorVia: 'session', requestedBy: cast.owner }), CHECK('comments_requested_by_chk'))
    await refused(() => comment({ actorVia: 'session', actorUserId: null }), CHECK('comments_actor_user_chk'))
    // コメントは、サーバー自身（system）からは書かない。版や出来事は書ける。
    await refused(() => comment({ actorVia: 'system', actorUserId: null }), CHECK('comments_actor_not_system_chk'))
    await seedVersion(db, { artifactId: cast.doc, actorVia: 'system' })
  })

  test('comment threads, API keys, OAuth, approvals, the outbox', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await refused(
      () => seedThread(db, { artifactId: cast.doc, actorUserId: cast.owner, status: 'closed' as never }),
      CHECK('comment_threads_status_chk'),
    )
    await refused(
      () => seedThread(db, { artifactId: cast.doc, actorUserId: cast.owner, status: 'resolved' }),
      CHECK('comment_threads_resolved_chk'),
    )
    // 位置は、中身を解釈しない JSON。JSON でなければ断る。
    const thread = await seedThread(db, {
      artifactId: cast.doc,
      actorUserId: cast.owner,
      anchor: { any: ['shape', 1] },
    })
    await refused(
      () => db.run(sql`UPDATE comment_threads SET anchor = 'not json' WHERE id = ${thread}`),
      CHECK('comment_threads_anchor_chk'),
    )

    // API キー: 期限は必須。範囲は JSON の並び。
    await refused(
      () => seedApiKey(db, { userId: cast.owner, expiresAt: null as never }),
      /NOT NULL constraint failed: api_keys.expires_at/,
    )
    await refused(
      () => seedApiKey(db, { userId: cast.owner, createdAt: NOW, expiresAt: NOW }),
      CHECK('api_keys_expires_chk'),
    )
    const key = await seedApiKey(db, { userId: cast.owner })
    await refused(
      () => db.run(sql`UPDATE api_keys SET scopes = '"artifacts:read"' WHERE id = ${key}`),
      CHECK('api_keys_scopes_chk'),
    )
    await refused(
      () => db.run(sql`UPDATE api_keys SET scopes = 'oops' WHERE id = ${key}`),
      CHECK('api_keys_scopes_chk'),
    )

    const grant = await seedOAuthGrant(db, { userId: cast.owner })
    await refused(
      () =>
        db
          .insert(oauthRefreshTokens)
          .values({ tokenHash: '1'.repeat(64), grantId: grant, generation: 1, state: 'spent' as never }),
      CHECK('oauth_refresh_tokens_state_chk'),
    )
    await refused(
      () =>
        db
          .insert(oauthRefreshTokens)
          .values({ tokenHash: '1'.repeat(64), grantId: grant, generation: 0, state: 'current' }),
      CHECK('oauth_refresh_tokens_generation_chk'),
    )
    await refused(
      () =>
        db
          .insert(oauthRefreshTokens)
          .values({ tokenHash: 'refresh-token-in-the-clear', grantId: grant, generation: 1, state: 'current' }),
      CHECK('oauth_refresh_tokens_hash_chk'),
    )
    await refused(
      () => db.update(oauthGrants).set({ revokeReason: 'x' }).where(eq(oauthGrants.id, grant)),
      CHECK('oauth_grants_revoked_chk'),
    )

    const approval = async (o: Record<string, unknown>) =>
      db.insert(approvals).values({
        artifactId: cast.doc,
        actorVia: 'oauth',
        actorUserId: cast.owner,
        actorCredentialId: grant,
        requestedBy: cast.owner,
        action: 'share.widen',
        change: {},
        changeHash: await fakeHash('c'),
        expiresAt: NOW + 1000,
        ...o,
      } as never)
    await refused(() => approval({ status: 'maybe' }), CHECK('approvals_status_chk'))
    // 承認・断りには、決めた人と時刻が要る。使えるのは、承認されたものだけ。
    await refused(() => approval({ status: 'approved' }), CHECK('approvals_decided_chk'))
    await refused(() => approval({ decidedBy: cast.owner, decidedAt: NOW }), CHECK('approvals_decided_chk'))
    await refused(() => approval({ consumedAt: NOW }), CHECK('approvals_consumed_chk'))
    await approval({ status: 'approved', decidedBy: cast.owner, decidedAt: NOW, consumedAt: NOW })

    await refused(
      () => db.insert(roomOutbox).values({ artifactId: cast.doc, kind: '', nextAttemptAt: NOW }),
      CHECK('room_outbox_kind_chk'),
    )
  })
})

describe('rows that are never rewritten', () => {
  test('a version cannot be updated — not its content, not its number, not who made it', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await seedVersion(db, { artifactId: cast.doc })
    for (const change of [
      { storageKey: 'versions/other' },
      { contentHash: 'b'.repeat(64) },
      { versionNo: 9 },
      { actorUserId: cast.editor, actorVia: 'session' as const },
      { createdAt: NOW },
    ]) {
      await refused(
        () => db.update(versions).set(change).where(eq(versions.artifactId, cast.doc)),
        /versions are immutable/,
      )
    }
    // 復元は、新しい版を足す。前の版は、そのまま残る。
    await seedVersion(db, { artifactId: cast.doc, trigger: 'restore', restoredFrom: 1 })
    const kept = await db.select().from(versions).where(eq(versions.artifactId, cast.doc)).orderBy(versions.versionNo)
    expect(kept.map((v) => `${v.versionNo}:${v.trigger}`)).toEqual(['1:manual', '2:restore'])
    expect(kept[0].storageKey).toBe(`versions/${kept[0].contentHash}`)
  })

  test('the audit log cannot be updated', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    await db.insert(auditLog).values({
      orgId: cast.orgId,
      actorVia: 'session',
      actorUserId: cast.owner,
      action: 'share.create',
      targetType: 'artifact',
      targetId: cast.doc,
    })
    await refused(() => db.update(auditLog).set({ action: 'nothing.happened' }), /audit_log is append-only/)
  })
})

describe('events — numbers per artifact, without gaps', () => {
  test('the number is taken inside the INSERT, so two writers cannot take the same one or skip one', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const other = await seedArtifact(db, { orgId: cast.orgId, ownerId: cast.owner })
    const append = (artifactId: string, type: string) =>
      db.run(sql`
        INSERT INTO events (artifact_id, seq, type, payload, actor_via, created_at)
        SELECT ${artifactId}, COALESCE(MAX(seq), 0) + 1, ${type}, '{}', 'system', ${NOW}
        FROM events WHERE artifact_id = ${artifactId}`)
    await Promise.all([
      ...Array.from({ length: 25 }, (_, i) => append(cast.doc, `a${i}`)),
      ...Array.from({ length: 5 }, (_, i) => append(other, `b${i}`)),
    ])
    const seqs = async (artifactId: string) =>
      (
        await db.select({ seq: events.seq }).from(events).where(eq(events.artifactId, artifactId)).orderBy(events.seq)
      ).map((r) => r.seq)
    expect(await seqs(cast.doc)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1))
    // 連番は、文書・ボードごと。
    expect(await seqs(other)).toEqual([1, 2, 3, 4, 5])
  })
})

describe('org members', () => {
  test('a removed member keeps a row (so that signing in again does not bring them back)', async () => {
    const db = makeDb()
    const cast = await seedCast(db, { now: NOW })
    const row = (await db.select().from(orgMembers).where(eq(orgMembers.userId, cast.removed)))[0]
    expect(row.removedAt).toBe(NOW - 1)
    expect(row.role).toBe('member')
  })
})
