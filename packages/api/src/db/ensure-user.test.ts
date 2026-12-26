import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { makeDb } from '../test/harness'
import { checkBootstrapOwnerEmail, isBootstrapOwner, isPlaceholderValue } from './bootstrap-owner'
import { type EnsureUserOptions, type Identity, ensureUser, normalizeEmail, orgModeFor } from './ensure-user'
import { getUserById, getUserByIdentity, isUniqueConstraintError, listMemberships } from './repo'
import { orgMembers, orgs, users } from './schema'
import { seedMember, seedOrg, seedUser } from './seed'

// 初めて入った人を、利用者と組織に入れる（ensureUser）。
//
// Glance の db/repo.bootstrap.test.ts の10本のうち、8本を、新しい表に書き直してここに戻した
// （どの元のテストにあたるかは、各テストの上に書いた。索引の1本は migrations.test.ts）。
// 残りの2本（slug の候補の2つ目、メールでの Google アカウントの後付け）は、落とした
// （了承: 仕様設計、2026-11-24。理由は 止め置きの台帳（T1-3））。
//
// セルフホストの owner は、設定したメール（BOOTSTRAP_OWNER_EMAIL）の人（SPEC 9.1）。最初に入った人、ではない。

const NOW = 1_800_000_000_000
const OWNER_EMAIL = 'owner@example.com'
const access = (
  externalId: string,
  verifiedEmail: string | null = `${externalId}@example.com`,
  name?: string,
): Identity => ({
  loginProvider: 'access',
  externalId,
  verifiedEmail,
  name,
})
const cloud = (externalId: string, verifiedEmail: string | null = null): Identity => ({
  loginProvider: 'clerk',
  externalId,
  verifiedEmail,
})
const SINGLE = { orgMode: 'single', bootstrapOwnerEmail: OWNER_EMAIL, now: NOW } as const
const PERSONAL = { orgMode: 'personal', now: NOW } as const

/** 通ったことを確かめて、中身を返す。 */
async function ensured(db: ReturnType<typeof makeDb>, identity: Identity, options: EnsureUserOptions = SINGLE) {
  const result = await ensureUser(db, identity, options)
  if (!result.ok) throw new Error(`ensureUser refused: ${result.reason} (${'detail' in result ? result.detail : '-'})`)
  return result
}
const ownersOf = async (db: ReturnType<typeof makeDb>) =>
  (await db.select().from(orgMembers).where(eq(orgMembers.role, 'owner'))).map((m) => m.userId)
const counts = async (db: ReturnType<typeof makeDb>) => ({
  users: (await db.select().from(users)).length,
  orgs: (await db.select().from(orgs)).length,
  members: (await db.select().from(orgMembers)).length,
})

describe('ensureUser — self-host: the owner is the person whose email is configured', () => {
  // 元: superadminExists-reflects-rows（管理者が居るかは、行で決まる）
  test('the org has no owner until the configured person signs in; everyone else is a member', async () => {
    const db = makeDb()
    expect(await ownersOf(db)).toEqual([])

    // 許可リストの別の人が、先に入る。owner にはならない。
    const first = await ensured(db, access('sub-1', 'someone@example.com'))
    expect(first.org).toMatchObject({ kind: 'instance', role: 'member', removed: false })
    expect(first.becameOwner).toBe(false)
    const second = await ensured(db, access('sub-2', 'another@example.com'))
    expect(second.org).toMatchObject({ id: first.org.id, role: 'member' })
    expect(await ownersOf(db)).toEqual([])

    // 設定した人が、後から入る。owner になる。先に入った人は、member のまま。
    const owner = await ensured(db, access('sub-3', OWNER_EMAIL))
    expect(owner.org).toMatchObject({ id: first.org.id, kind: 'instance', role: 'owner' })
    expect(owner.becameOwner).toBe(true)
    expect(await ownersOf(db)).toEqual([owner.user.id])
    expect((await ensured(db, access('sub-1', 'someone@example.com'))).org.role).toBe('member')
    expect((await db.select().from(orgs)).length).toBe(1)
  })

  // 元: bootstrap-inserts-null-googleId（新しい人の行と、その人の場所ができる）
  test('a first sign-in creates the user row (email lowercased), the org and the membership', async () => {
    const db = makeDb()
    const result = await ensured(db, access('sub-1', ' Owner@Example.com ', 'Owner'))

    expect(result.created).toBe(true)
    expect(result.user).toMatchObject({
      loginProvider: 'access',
      externalId: 'sub-1',
      email: 'owner@example.com',
      name: 'Owner',
      isActive: true,
    })
    expect(result.org.role).toBe('owner')
    const row = (await db.select().from(users).where(eq(users.id, result.user.id)))[0]
    expect(row).toMatchObject({ email: 'owner@example.com', createdAt: NOW, updatedAt: NOW, deactivatedAt: null })
    const memberships = await db.select().from(orgMembers).where(eq(orgMembers.userId, result.user.id))
    expect(memberships).toHaveLength(1)
    expect((await db.select().from(orgs).where(eq(orgs.id, memberships[0].orgId)))[0]).toMatchObject({
      kind: 'instance',
      externalSharingEnabled: true,
    })
  })

  // 元: bootstrap-promotes-existing-member（もう居るメンバーを、管理者に上げる。同じ行のまま）
  test('bootstrap-promotes-existing-member: a member whose email is the configured one becomes the owner at the next sign-in', async () => {
    const db = makeDb()
    // 設定が別のメールだった間に、member として入っていた人。
    const before = await ensured(db, access('sub-1', OWNER_EMAIL, 'Existing'), {
      ...SINGLE,
      bootstrapOwnerEmail: 'old@example.com',
    })
    expect(before.org.role).toBe('member')

    const after = await ensured(db, access('sub-1', OWNER_EMAIL, 'Existing'))
    expect(after.user.id).toBe(before.user.id) // 同じ行。新しい人は作らない
    expect(after.org).toMatchObject({ id: before.org.id, role: 'owner', removed: false })
    expect(after.created).toBe(false)
    expect(after.becameOwner).toBe(true)
    expect(await counts(db)).toEqual({ users: 1, orgs: 1, members: 1 })
    expect((await db.select().from(orgMembers))[0]).toMatchObject({ role: 'owner', removedAt: null })
  })

  test('an admin or a guest with the configured email is raised to owner too', async () => {
    for (const role of ['admin', 'guest'] as const) {
      const db = makeDb()
      const org = await seedOrg(db, { kind: 'instance' })
      const id = await seedUser(db, { loginProvider: 'access', externalId: 'sub-1', email: OWNER_EMAIL })
      await seedMember(db, org, id, role)
      const result = await ensured(db, access('sub-1', OWNER_EMAIL))
      expect([role, result.org.role, result.becameOwner]).toEqual([role, 'owner', true])
    }
  })

  // 元: idempotent（もう一度呼んでも、同じ人が返り、行は増えない）
  test('signing in again returns the same person and writes nothing — the owner too', async () => {
    const db = makeDb()
    for (const identity of [access('sub-1', OWNER_EMAIL, 'Owner'), access('sub-2', 'm@example.com', 'Member')]) {
      const first = await ensured(db, identity)
      db.resetCounters()
      const second = await ensured(db, identity)
      expect(second.user.id).toBe(first.user.id)
      expect(second.created).toBe(false)
      expect(second.becameOwner).toBe(false)
      expect(second.org).toEqual(first.org)
      // いつもの呼び出しは、読むだけの問い合わせ1回。
      expect(db.counters).toMatchObject({ batches: 0, loose: 1, insert: 0, update: 0, delete: 0 })
    }
    expect(await counts(db)).toEqual({ users: 2, orgs: 1, members: 2 })
  })

  test('a first sign-in is two round trips: one read, then one batch that writes and reads back', async () => {
    const db = makeDb()
    db.resetCounters()
    await ensured(db, access('sub-1'))
    expect(db.counters).toMatchObject({ batches: 1, loose: 1 })
  })

  test('a changed name or email is taken over; an empty value never erases a stored one', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-1', 'old@example.com', 'Old Name'))
    const renamed = await ensured(db, access('sub-1', 'new@example.com', 'New Name'), { ...SINGLE, now: NOW + 5 })
    expect(renamed.user).toMatchObject({ id: first.user.id, email: 'new@example.com', name: 'New Name' })
    expect(renamed.created).toBe(false)
    expect((await db.select().from(users))[0]).toMatchObject({ createdAt: NOW, updatedAt: NOW + 5 })

    const blank = await ensured(db, { loginProvider: 'access', externalId: 'sub-1', verifiedEmail: null, name: '  ' })
    expect(blank.user).toMatchObject({ email: 'new@example.com', name: 'New Name' })
  })
})

describe('ensureUser — self-host: without a usable owner setting, nobody gets in', () => {
  test.each([
    ['not set', undefined, 'missing'],
    ['null', null, 'missing'],
    ['empty', '', 'missing'],
    ['only spaces', '   ', 'missing'],
    ['the placeholder of wrangler.jsonc', 'REPLACE_WITH_OWNER_EMAIL', 'placeholder'],
    ['a placeholder in another case, with spaces', '  replace_with_owner_email ', 'placeholder'],
    ['not an email', 'the-owner', 'not_an_email'],
    ['no domain part', 'owner@', 'not_an_email'],
    ['no dot in the domain', 'owner@localhost', 'not_an_email'],
    ['two addresses', 'a@example.com, b@example.com', 'not_an_email'],
    ['an address with a space', 'own er@example.com', 'not_an_email'],
  ] as const)('%s → refused, no row is created, the database is not touched', async (_label, value, detail) => {
    const db = makeDb()
    db.resetCounters()
    for (const identity of [access('sub-1', OWNER_EMAIL), access('sub-2', 'someone@example.com')]) {
      expect(await ensureUser(db, identity, { orgMode: 'single', bootstrapOwnerEmail: value, now: NOW })).toEqual({
        ok: false,
        reason: 'bootstrap_owner_not_configured',
        detail,
      })
    }
    // 何も読んでいない、何も書いていない。
    expect(db.counters).toMatchObject({ batches: 0, loose: 0, insert: 0, update: 0 })
    expect(await counts(db)).toEqual({ users: 0, orgs: 0, members: 0 })
  })

  test('people who are already in are refused as well, and nothing about them changes', async () => {
    const db = makeDb()
    const owner = await ensured(db, access('sub-1', OWNER_EMAIL))
    await ensured(db, access('sub-2', 'm@example.com'))
    const before = JSON.stringify([await db.select().from(users), await db.select().from(orgMembers)])
    for (const value of [undefined, 'REPLACE_WITH_OWNER_EMAIL']) {
      for (const identity of [
        access('sub-1', OWNER_EMAIL, 'Renamed'),
        access('sub-2', 'm@example.com'),
        access('sub-9'),
      ]) {
        expect(
          (await ensureUser(db, identity, { orgMode: 'single', bootstrapOwnerEmail: value, now: NOW + 9 })).ok,
        ).toBe(false)
      }
    }
    expect(JSON.stringify([await db.select().from(users), await db.select().from(orgMembers)])).toBe(before)
    expect(await ownersOf(db)).toEqual([owner.user.id])
  })

  test('the cloud mode does not need the setting', async () => {
    const db = makeDb()
    expect((await ensureUser(db, cloud('user_1'), PERSONAL)).ok).toBe(true)
  })
})

describe('ensureUser — self-host: how the configured email is compared', () => {
  test('upper and lower case and surrounding spaces do not matter, on either side', async () => {
    for (const [configured, presented] of [
      ['Owner@Example.COM', 'owner@example.com'],
      ['owner@example.com', 'OWNER@EXAMPLE.COM'],
      ['  owner@example.com  ', ' Owner@Example.com '],
    ]) {
      const db = makeDb()
      const result = await ensured(db, access('sub-1', presented), { ...SINGLE, bootstrapOwnerEmail: configured })
      expect([configured, presented, result.org.role]).toEqual([configured, presented, 'owner'])
    }
  })

  test('a similar email is not the owner', async () => {
    const db = makeDb()
    for (const [sub, email] of [
      ['a', 'owner@example.com.evil.test'],
      ['b', 'xowner@example.com'],
      ['c', 'owner+1@example.com'],
      ['d', 'owner@example.co'],
    ]) {
      expect((await ensured(db, access(sub, email))).org.role).toBe('member')
    }
    expect(await ownersOf(db)).toEqual([])
  })

  test('a person without a verified email is never the owner — not even when the stored email is the configured one', async () => {
    const db = makeDb()
    const none = await ensured(db, access('sub-1', null))
    expect(none.org.role).toBe('member')
    // 前に、設定と同じメールで入ったことがある人（そのときの設定は、別のメール）。
    const stored = await ensured(db, access('sub-2', OWNER_EMAIL), {
      ...SINGLE,
      bootstrapOwnerEmail: 'old@example.com',
    })
    expect(stored.org.role).toBe('member')
    // 今回は、確かめ済みのメールが無い。保存してあるメールでは、owner にしない。
    const again = await ensured(db, access('sub-2', null, 'Renamed'))
    expect(again.user.email).toBe(OWNER_EMAIL)
    expect(again.org.role).toBe('member')
    expect(await ownersOf(db)).toEqual([])
  })

  test('changing the setting to another email does not lower the previous owner — and does not raise the new person while that owner is there', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-1', OWNER_EMAIL))
    const next = { ...SINGLE, bootstrapOwnerEmail: 'new-owner@example.com' }
    // 新しい設定のメールの人: 初めて入っても、もう居ても、member のまま（owner が居るため）。
    const second = await ensured(db, access('sub-2', 'new-owner@example.com'), next)
    expect(second.org.role).toBe('member')
    expect(second.becameOwner).toBe(false)
    expect((await ensured(db, access('sub-2', 'new-owner@example.com', 'Renamed'), next)).org.role).toBe('member')
    // 前の owner が入り直しても、下がらない。
    expect((await ensured(db, access('sub-1', OWNER_EMAIL, 'Still here'), next)).org.role).toBe('owner')
    expect(await ownersOf(db)).toEqual([first.user.id])
  })
})

// コードレビュー2回目の指摘: Access に複数の IdP を付けると、確かめの弱い IdP で同じメールを名乗った別の ID が来うる。
// メールで owner になれるのは、その組織に生きている owner が、まだ1人も居ないときだけ。
describe('ensureUser — self-host: only the first person with the configured email becomes the owner', () => {
  test('two identities with the configured email, one after the other: the first is the owner, the second a member', async () => {
    const db = makeDb()
    const a = await ensured(db, access('sub-a', OWNER_EMAIL))
    const b = await ensured(db, access('sub-b', OWNER_EMAIL))
    expect(b.user.id).not.toBe(a.user.id) // 人は、別のまま
    expect([a.org.role, b.org.role]).toEqual(['owner', 'member'])
    expect([a.becameOwner, b.becameOwner]).toEqual([true, false])
    expect(await ownersOf(db)).toEqual([a.user.id])
    // 2人目は、入り直しても、名前が変わっても、上がらない。
    expect((await ensured(db, access('sub-b', OWNER_EMAIL))).org.role).toBe('member')
    expect((await ensured(db, access('sub-b', OWNER_EMAIL, 'Renamed'))).org.role).toBe('member')
    expect(await ownersOf(db)).toEqual([a.user.id])
  })

  test('two identities with the configured email at the same time: exactly one owner', async () => {
    for (const count of [2, 6]) {
      const db = makeDb()
      const results = await Promise.all(
        Array.from({ length: count }, (_, i) => ensured(db, access(`sub-${i}`, OWNER_EMAIL))),
      )
      expect(new Set(results.map((r) => r.user.id)).size).toBe(count)
      expect(results.filter((r) => r.org.role === 'owner')).toHaveLength(1)
      expect(results.filter((r) => r.becameOwner)).toHaveLength(1)
      expect(await ownersOf(db)).toHaveLength(1)
      expect(await counts(db)).toEqual({ users: count, orgs: 1, members: count })
    }
  })

  test('two members with the configured email come back at the same time: one is raised, the other stays a member', async () => {
    const db = makeDb()
    const old = { ...SINGLE, bootstrapOwnerEmail: 'old@example.com' }
    for (const sub of ['sub-a', 'sub-b', 'sub-c'])
      expect((await ensured(db, access(sub, OWNER_EMAIL), old)).org.role).toBe('member')
    const results = await Promise.all(['sub-a', 'sub-b', 'sub-c'].map((sub) => ensured(db, access(sub, OWNER_EMAIL))))
    expect(results.map((r) => r.org.role).sort()).toEqual(['member', 'member', 'owner'])
    expect(await ownersOf(db)).toHaveLength(1)
  })

  test('the other person became the owner between this call’s read and its write: this call does not make a second one', async () => {
    const db = makeDb()
    const old = { ...SINGLE, bootstrapOwnerEmail: 'old@example.com' }
    await ensured(db, access('sub-a', OWNER_EMAIL), old)
    await ensured(db, access('sub-b', OWNER_EMAIL), old)
    // sub-a の読み（owner は居ない → 書く道へ）のすぐ後に、sub-b を最後まで走らせる（sub-b が owner になる）。
    const realBatch = db.batch.bind(db)
    let interrupted = false
    let other: Awaited<ReturnType<typeof ensured>> | null = null
    ;(db as { batch: unknown }).batch = async (statements: never) => {
      if (!interrupted) {
        interrupted = true
        other = await ensured(db, access('sub-b', OWNER_EMAIL))
      }
      return realBatch(statements)
    }
    const late = await ensured(db, access('sub-a', OWNER_EMAIL))
    if (!other) throw new Error('the interleaving did not happen')
    expect((other as Awaited<ReturnType<typeof ensured>>).org.role).toBe('owner')
    // 上げる文が、自分の中の条件で断る。
    expect(late.org.role).toBe('member')
    expect(late.becameOwner).toBe(false)
    expect(await ownersOf(db)).toHaveLength(1)
  })

  test('the owner signing in again gets the same answer, and nothing is written', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-a', OWNER_EMAIL))
    await ensured(db, access('sub-b', OWNER_EMAIL))
    db.resetCounters()
    const again = await ensured(db, access('sub-a', OWNER_EMAIL))
    expect(again.org).toEqual(first.org)
    expect(again.user).toEqual(first.user)
    expect(again.becameOwner).toBe(false)
    expect(db.counters).toMatchObject({ batches: 0, loose: 1, insert: 0, update: 0 })
    // 2人目（同じメールの member）の入り直しも、読むだけ（毎回、書く道に入らない）。
    db.resetCounters()
    expect((await ensured(db, access('sub-b', OWNER_EMAIL))).org.role).toBe('member')
    expect(db.counters).toMatchObject({ batches: 0, loose: 1, insert: 0, update: 0 })
  })

  test('after the owner is removed, the configured person who signs in next becomes the owner', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-a', OWNER_EMAIL))
    const second = await ensured(db, access('sub-b', OWNER_EMAIL))
    expect(second.org.role).toBe('member')
    await db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, first.user.id))

    const raised = await ensured(db, access('sub-b', OWNER_EMAIL))
    expect(raised.org.role).toBe('owner')
    expect(raised.becameOwner).toBe(true)
    // 外された前の owner は、入り直しても戻らない（役割の言葉は残るが、外されたまま）。
    expect((await ensured(db, access('sub-a', OWNER_EMAIL))).org).toMatchObject({ role: 'owner', removed: true })
    const live = (await db.select().from(orgMembers)).filter((m) => m.role === 'owner' && m.removedAt === null)
    expect(live.map((m) => m.userId)).toEqual([second.user.id])
  })

  test('a deactivated owner does not count as an owner: the configured person who signs in next becomes the owner', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-a', OWNER_EMAIL))
    await db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, first.user.id))
    // 初めて入る人も、もう member として居る人も。
    const fresh = await ensured(db, access('sub-b', OWNER_EMAIL))
    expect(fresh.org.role).toBe('owner')
    expect(fresh.becameOwner).toBe(true)
    // 生きている owner が居るので、3人目は member。
    expect((await ensured(db, access('sub-c', OWNER_EMAIL))).org.role).toBe('member')
  })

  test('with a live owner, a changed setting raises nobody; once that owner is removed, the person of the new setting is raised', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-1', OWNER_EMAIL))
    const next = { ...SINGLE, bootstrapOwnerEmail: 'new-owner@example.com' }
    const second = await ensured(db, access('sub-2', 'new-owner@example.com'), next)
    expect(second.org.role).toBe('member')
    await db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, first.user.id))
    const raised = await ensured(db, access('sub-2', 'new-owner@example.com'), next)
    expect(raised.org.role).toBe('owner')
    // 設定のメールでない人は、owner が居なくなっても、上がらない。
    const db2 = makeDb()
    const owner = await ensured(db2, access('sub-1', OWNER_EMAIL))
    const member = await ensured(db2, access('sub-2', 'someone@example.com'))
    await db2.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, owner.user.id))
    expect((await ensured(db2, access('sub-2', 'someone@example.com', 'Renamed'))).org.role).toBe('member')
    expect(member.org.role).toBe('member')
  })

  test('an owner of another org does not count: the cloud mode is unchanged, each person owns their own org', async () => {
    const db = makeDb()
    const a = await ensured(db, cloud('user_a', OWNER_EMAIL), PERSONAL)
    const b = await ensured(db, cloud('user_b', OWNER_EMAIL), PERSONAL)
    expect([a.org.role, b.org.role]).toEqual(['owner', 'owner'])
    // 人ごとの組織に owner が居ても、セルフホストの組織の最初の人は owner になる。
    const first = await ensured(db, access('sub-1', OWNER_EMAIL))
    expect(first.org).toMatchObject({ kind: 'instance', role: 'owner' })
  })
})

describe('ensureUser — the same email does not make the same person', () => {
  test('the same email from another login provider is another person', async () => {
    const db = makeDb()
    const viaAccess = await ensured(db, access('id-1', 'same@example.com'))
    const viaCloud = await ensured(db, {
      loginProvider: 'clerk',
      externalId: 'id-1',
      verifiedEmail: 'same@example.com',
    })
    expect(viaCloud.user.id).not.toBe(viaAccess.user.id)
    expect(viaCloud.created).toBe(true)
    expect((await db.select().from(users)).map((u) => `${u.loginProvider}:${u.email}`).sort()).toEqual([
      'access:same@example.com',
      `${'clerk'}:same@example.com`,
    ])
  })

  test('the same email under another external id is another person too; a known id keeps its person whatever the email', async () => {
    const db = makeDb()
    const a = await ensured(db, access('sub-a', 'same@example.com'))
    const b = await ensured(db, access('sub-b', 'same@example.com'))
    expect(b.user.id).not.toBe(a.user.id)
    const again = await ensured(db, access('sub-a', 'changed@example.com'))
    expect(again.user.id).toBe(a.user.id)
    expect(await db.select().from(users)).toHaveLength(2)
  })

  test('a person without an email (the cloud login session token has none) is still one person', async () => {
    const db = makeDb()
    const first = await ensured(db, cloud('user_1'), PERSONAL)
    const second = await ensured(db, cloud('user_1'), PERSONAL)
    const other = await ensured(db, cloud('user_2'), PERSONAL)
    expect(second.user.id).toBe(first.user.id)
    expect(other.user.id).not.toBe(first.user.id)
    expect(first.user.email).toBeNull()
  })

  test('an empty external id is refused (it would make everyone the same person)', async () => {
    const db = makeDb()
    await expect(ensureUser(db, access(''), SINGLE)).rejects.toThrow(/external id is empty/)
    await expect(ensureUser(db, access('   '), SINGLE)).rejects.toThrow(/external id is empty/)
    expect(await db.select().from(users)).toHaveLength(0)
  })
})

describe('ensureUser — cloud (one org per person)', () => {
  // 元: bootstrap-inserts-null-googleId の後半（その人の場所は personal）
  test('each person gets their own personal org and owns it', async () => {
    const db = makeDb()
    const a = await ensured(db, cloud('user_a', 'a@example.com'), PERSONAL)
    const b = await ensured(db, cloud('user_b', 'b@example.com'), PERSONAL)
    expect(a.org).toMatchObject({ kind: 'personal', role: 'owner' })
    expect(b.org).toMatchObject({ kind: 'personal', role: 'owner' })
    expect(b.org.id).not.toBe(a.org.id)
    const rows = await db.select().from(orgs)
    expect(rows.map((o) => o.personalOwnerId).sort()).toEqual([a.user.id, b.user.id].sort())
    expect(await listMemberships(db, a.user.id)).toEqual([
      { orgId: a.org.id, orgKind: 'personal', orgName: 'Personal', role: 'owner', externalSharingEnabled: true },
    ])
  })

  test('the default mode follows the login provider: Access → one org, the cloud login → one org per person', () => {
    expect(orgModeFor('access')).toBe('single')
    expect(orgModeFor('clerk')).toBe('personal')
  })
})

describe('ensureUser — called twice at the same time', () => {
  // 元: createPersonalSpace の retries-next-candidate-on-unique-conflict（競り合っても、場所の無い人を残さない）
  test('two simultaneous first sign-ins of the same person: one user, one org, one membership', async () => {
    for (const [identity, options, role] of [
      [access('sub-1', OWNER_EMAIL), SINGLE, 'owner'],
      [access('sub-1', 'm@example.com'), SINGLE, 'member'],
      [cloud('user_1'), PERSONAL, 'owner'],
    ] as const) {
      const db = makeDb()
      const [a, b] = await Promise.all([ensured(db, identity, options), ensured(db, identity, options)])
      expect(a.user.id).toBe(b.user.id)
      expect(a.org).toEqual(b.org)
      expect(a.org.role).toBe(role)
      // 行ができたのは、どちらか一方の呼び出しだけ。
      expect([a.created, b.created].sort()).toEqual([false, true])
      expect(await counts(db)).toEqual({ users: 1, orgs: 1, members: 1 })
    }
  })

  test('ten at once, and again after: still one of each', async () => {
    const db = makeDb()
    const results = await Promise.all(Array.from({ length: 10 }, () => ensured(db, access('sub-1', OWNER_EMAIL))))
    expect(new Set(results.map((r) => r.user.id)).size).toBe(1)
    expect(results.filter((r) => r.created)).toHaveLength(1)
    await ensured(db, access('sub-1', OWNER_EMAIL))
    expect(await counts(db)).toEqual({ users: 1, orgs: 1, members: 1 })
    expect(await ownersOf(db)).toHaveLength(1)
  })

  test('the configured person and another person sign in first at the same time: one org, the configured person is the owner — in either order', async () => {
    for (const order of [
      ['owner', 'other'],
      ['other', 'owner'],
    ] as const) {
      const db = makeDb()
      const identities = { owner: access('sub-owner', OWNER_EMAIL), other: access('sub-other', 'other@example.com') }
      const [first, second] = await Promise.all(order.map((who) => ensured(db, identities[who])))
      const byWho = { [order[0]]: first, [order[1]]: second }
      expect(byWho.owner.org.id).toBe(byWho.other.org.id)
      expect([byWho.owner.org.role, byWho.other.org.role]).toEqual(['owner', 'member'])
      expect(await counts(db)).toEqual({ users: 2, orgs: 1, members: 2 })
      expect(await ownersOf(db)).toEqual([byWho.owner.user.id])
    }
  })

  test('the other call wins between this call’s read and its write: the write changes nothing and the winner’s row comes back', async () => {
    const db = makeDb()
    // 1回目の読み（まだ居ない）のすぐ後に、もう1つの呼び出しを最後まで走らせる。
    const realBatch = db.batch.bind(db)
    let winner: Awaited<ReturnType<typeof ensured>> | null = null
    let interrupted = false
    ;(db as { batch: unknown }).batch = async (statements: never) => {
      if (!interrupted) {
        interrupted = true
        winner = await ensured(db, access('sub-1', OWNER_EMAIL))
      }
      return realBatch(statements)
    }
    const loser = await ensured(db, access('sub-1', OWNER_EMAIL))
    if (!winner) throw new Error('the interleaving did not happen')
    const won = winner as Awaited<ReturnType<typeof ensured>>
    expect(won.created).toBe(true)
    expect(loser.created).toBe(false)
    expect(loser.user.id).toBe(won.user.id)
    expect(loser.org).toEqual(won.org)
    expect(loser.org.role).toBe('owner')
    expect(await counts(db)).toEqual({ users: 1, orgs: 1, members: 1 })
  })

  test('the write leans on the unique rule: without the index it is refused, not silently duplicated', async () => {
    const db = makeDb()
    await db.run(sql`DROP INDEX users_identity_unq`)
    // 一意の決まりが無いと、「ぶつかったら何もしない」の文が成り立たない（ぶつかる先が無い）。
    let error: unknown = null
    try {
      await ensureUser(db, access('sub-1'), SINGLE)
    } catch (e) {
      error = e
    }
    const messages: string[] = []
    for (let e: unknown = error; e instanceof Error; e = e.cause) messages.push(e.message)
    expect(messages.join(' | ')).toMatch(/ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint/)
    expect(await db.select().from(users)).toHaveLength(0)
  })
})

describe('ensureUser — never brings back someone who was turned off or removed', () => {
  test('a deactivated user stays deactivated', async () => {
    const db = makeDb()
    const first = await ensured(db, access('sub-1', 'a@example.com', 'A'))
    await db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, first.user.id))
    // 名前が変わっていて、書く道を通っても、有効には戻らない。
    const again = await ensured(db, access('sub-1', 'a@example.com', 'New Name'))
    expect(again.user).toMatchObject({ id: first.user.id, isActive: false, name: 'New Name' })
    expect((await db.select().from(users))[0]).toMatchObject({ isActive: false, deactivatedAt: NOW })
  })

  test('a removed member stays removed', async () => {
    const db = makeDb()
    const owner = await ensured(db, access('sub-1', OWNER_EMAIL))
    const member = await ensured(db, access('sub-2'))
    await db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, member.user.id))
    const again = await ensured(db, access('sub-2'))
    expect(again.org).toEqual({ id: owner.org.id, kind: 'instance', role: 'member', removed: true })
    expect(await db.select().from(orgMembers)).toHaveLength(2)
    expect(await listMemberships(db, member.user.id)).toEqual([])
    // 名前やメールが変わっていて、書く道を通っても、所属は戻らない。役割も変わらない。
    const renamed = await ensured(db, access('sub-2', 'sub-2@example.com', 'New Name'))
    expect(renamed.user.name).toBe('New Name')
    expect(renamed.org).toEqual({ id: owner.org.id, kind: 'instance', role: 'member', removed: true })
    expect((await db.select().from(orgMembers).where(eq(orgMembers.userId, member.user.id)))[0]).toMatchObject({
      role: 'member',
      removedAt: NOW,
    })
  })

  test('the configured email does not bring back a removed person, and does not raise them', async () => {
    const db = makeDb()
    // member として入り、外された人。そのあとで、設定が、この人のメールになった。
    const person = await ensured(db, access('sub-1', OWNER_EMAIL), {
      ...SINGLE,
      bootstrapOwnerEmail: 'old@example.com',
    })
    await db.update(orgMembers).set({ removedAt: NOW }).where(eq(orgMembers.userId, person.user.id))
    for (const identity of [access('sub-1', OWNER_EMAIL), access('sub-1', OWNER_EMAIL, 'Renamed')]) {
      const again = await ensured(db, identity)
      expect(again.org).toMatchObject({ role: 'member', removed: true })
      expect(again.becameOwner).toBe(false)
    }
    expect((await db.select().from(orgMembers))[0]).toMatchObject({ role: 'member', removedAt: NOW })
    expect(await ownersOf(db)).toEqual([])
  })

  test('the configured email does not raise a deactivated person — as a member already in, or coming in for the first time into the org', async () => {
    const db = makeDb()
    const person = await ensured(db, access('sub-1', OWNER_EMAIL), {
      ...SINGLE,
      bootstrapOwnerEmail: 'old@example.com',
    })
    await db.update(users).set({ isActive: false, deactivatedAt: NOW }).where(eq(users.id, person.user.id))
    for (const identity of [access('sub-1', OWNER_EMAIL), access('sub-1', OWNER_EMAIL, 'Renamed')]) {
      const again = await ensured(db, identity)
      expect(again.user.isActive).toBe(false)
      expect(again.org.role).toBe('member')
      expect(again.becameOwner).toBe(false)
    }
    // 利用者の行だけがあって（無効）、所属がまだ無い人。所属は member でできる。
    const db2 = makeDb()
    await seedUser(db2, { loginProvider: 'access', externalId: 'sub-1', email: OWNER_EMAIL, isActive: false })
    const result = await ensured(db2, access('sub-1', OWNER_EMAIL))
    expect(result.org.role).toBe('member')
    expect(await ownersOf(db2)).toEqual([])
  })

  test('a user row that exists without a membership (seeded by hand) is completed, not duplicated', async () => {
    const db = makeDb()
    await seedOrg(db, { kind: 'instance' })
    const id = await seedUser(db, { loginProvider: 'access', externalId: 'sub-1', email: 'a@example.com' })
    const result = await ensured(db, access('sub-1', 'a@example.com'))
    expect(result.user.id).toBe(id)
    expect(result.created).toBe(false)
    expect(result.org.role).toBe('member')
    expect(await db.select().from(users)).toHaveLength(1)
  })
})

describe('getUserById / getUserByIdentity', () => {
  // 元: getUserById の returns-identity-fields
  test('returns-identity-fields: an existing user resolves to the identity fields', async () => {
    const db = makeDb()
    await db
      .insert(users)
      .values({ id: 'u1', loginProvider: 'access', externalId: 'sub-1', email: 'a@x.com', name: 'Ada' })
    const expected = {
      id: 'u1',
      loginProvider: 'access',
      externalId: 'sub-1',
      email: 'a@x.com',
      name: 'Ada',
      avatarUrl: null,
      isActive: true,
    }
    expect(await getUserById(db, 'u1')).toEqual(expected)
    expect(await getUserByIdentity(db, 'access', 'sub-1')).toEqual(expected)
    expect(await getUserByIdentity(db, 'clerk', 'sub-1')).toBeNull()
  })

  // 元: getUserById の null-when-missing
  test('null-when-missing: an unknown id resolves to null (a deleted user is logged out)', async () => {
    const db = makeDb()
    expect(await getUserById(db, 'ghost')).toBeNull()
  })
})

describe('helpers', () => {
  test('checkBootstrapOwnerEmail: a usable value comes back trimmed and lowercased', () => {
    expect(checkBootstrapOwnerEmail(' Owner@Example.com ')).toEqual({ ok: true, email: 'owner@example.com' })
    expect(checkBootstrapOwnerEmail(undefined)).toEqual({ ok: false, detail: 'missing' })
    expect(checkBootstrapOwnerEmail(42)).toEqual({ ok: false, detail: 'missing' })
    expect(checkBootstrapOwnerEmail('REPLACE_WITH_OWNER_EMAIL')).toEqual({ ok: false, detail: 'placeholder' })
    expect(checkBootstrapOwnerEmail('owner')).toEqual({ ok: false, detail: 'not_an_email' })
    expect(checkBootstrapOwnerEmail(`${'a'.repeat(250)}@example.com`)).toEqual({ ok: false, detail: 'not_an_email' })
  })

  test('the value that wrangler.jsonc ships with is refused as a placeholder — and so is every other REPLACE_WITH_… there', () => {
    // 設定のファイル（T1-1 の持ち物。読むだけ）に書いてある、置き換え前の値そのものを確かめる。
    const config = readFileSync(join(import.meta.dir, '../../wrangler.jsonc'), 'utf8')
    const shipped = /"BOOTSTRAP_OWNER_EMAIL":\s*"([^"]*)"/.exec(config)?.[1]
    expect(shipped).toBe('REPLACE_WITH_OWNER_EMAIL')
    expect(checkBootstrapOwnerEmail(shipped)).toEqual({ ok: false, detail: 'placeholder' })
    const placeholders = [...config.matchAll(/"(REPLACE_WITH_[A-Z0-9_]+)"/g)].map((m) => m[1])
    expect(placeholders.length).toBeGreaterThan(1)
    for (const value of placeholders) expect([value, isPlaceholderValue(value)]).toEqual([value, true])
  })

  test('isPlaceholderValue recognises the REPLACE_WITH_… form and nothing else', () => {
    for (const v of ['REPLACE_WITH_OWNER_EMAIL', 'REPLACE_WITH_ACCESS_AUD', ' replace_with_x'])
      expect(isPlaceholderValue(v)).toBe(true)
    for (const v of ['owner@example.com', '', 'please REPLACE_WITH_x', 'replace'])
      expect(isPlaceholderValue(v)).toBe(false)
  })

  test('isBootstrapOwner: only an equal email, ignoring case and spaces; an empty one never', () => {
    expect(isBootstrapOwner(' Owner@Example.com', 'owner@example.com')).toBe(true)
    expect(isBootstrapOwner('other@example.com', 'owner@example.com')).toBe(false)
    for (const empty of [null, undefined, '', '  ']) expect(isBootstrapOwner(empty, 'owner@example.com')).toBe(false)
  })

  test('normalizeEmail trims and lowercases; nothing becomes null', () => {
    expect(normalizeEmail('  Owner@Example.COM ')).toBe('owner@example.com')
    for (const empty of ['', '   ', null, undefined]) expect(normalizeEmail(empty)).toBeNull()
  })

  test('isUniqueConstraintError recognises the error of both drivers, also when it is wrapped', async () => {
    const db = makeDb()
    await seedUser(db, { loginProvider: 'access', externalId: 'dup' })
    let caught: unknown
    try {
      await seedUser(db, { loginProvider: 'access', externalId: 'dup' })
    } catch (e) {
      caught = e
    }
    expect(isUniqueConstraintError(caught)).toBe(true)
    expect(
      isUniqueConstraintError(new Error('D1_ERROR: UNIQUE constraint failed: users.external_id: SQLITE_CONSTRAINT')),
    ).toBe(true)
    expect(isUniqueConstraintError(new Error('FOREIGN KEY constraint failed'))).toBe(false)
  })
})

describe('ensureUser — while writes are frozen nothing is written (SPEC v03 6.1)', () => {
  const FROZEN_SINGLE = { ...SINGLE, writeFrozen: true } as const
  const FROZEN_PERSONAL = { ...PERSONAL, writeFrozen: true } as const

  test('a known person whose name or email changed passes on the current row, and the change lands after the freeze', async () => {
    const db = makeDb()
    const first = await ensured(db, access('u1', 'u1@example.com', 'Old'))
    const before = await getUserById(db, first.user.id)
    const frozen = await ensured(db, access('u1', 'u1-new@example.com', 'New'), FROZEN_SINGLE)
    expect(frozen.user).toMatchObject({ id: first.user.id, name: 'Old', email: 'u1@example.com' })
    expect(frozen.created).toBe(false)
    expect(await getUserById(db, first.user.id)).toEqual(before)
    const after = await ensured(db, access('u1', 'u1-new@example.com', 'New'))
    expect(after.user).toMatchObject({ name: 'New', email: 'u1-new@example.com' })
  })

  test('a first-time person is refused with write_frozen and no user, org or membership row appears; they get in after the freeze', async () => {
    for (const [identity, frozenOptions, options] of [
      [access('fresh'), FROZEN_SINGLE, SINGLE],
      [cloud('fresh-c'), FROZEN_PERSONAL, PERSONAL],
    ] as const) {
      const db = makeDb()
      await ensured(db, access('someone'), SINGLE)
      const before = await counts(db)
      expect(await ensureUser(db, identity, frozenOptions)).toEqual({ ok: false, reason: 'write_frozen' })
      expect(await counts(db)).toEqual(before)
      expect((await ensured(db, identity, options)).created).toBe(true)
    }
  })

  test('the configured person is not promoted to owner during the freeze, and is promoted on the next request after it', async () => {
    const db = makeDb()
    // 設定のメールの人が member で居て、生きている owner が居ない状態を作る。
    const member = await ensured(db, access('boss', 'someone-else@example.com'))
    expect(member.org.role).not.toBe('owner')
    const frozen = await ensured(db, access('boss', OWNER_EMAIL), FROZEN_SINGLE)
    expect(frozen.org.role).toBe(member.org.role)
    expect(await ownersOf(db)).toEqual([])
    const after = await ensured(db, access('boss', OWNER_EMAIL))
    expect(after.org.role).toBe('owner')
  })
})

describe('ensureUser — the signup gate (TK-7)', () => {
  // TX-1b（守りの一覧 K1・N8）: 2重の守りの片方。Access の配置（組織が1つ）では、門を渡されても聞かない。
  test('N8: one org per deployment (Access) never asks the gate, even when one is given; new people get in', async () => {
    const db = makeDb()
    let asked = 0
    const withGate = {
      ...SINGLE,
      admitNew: async () => {
        asked++
        return { admit: false as const }
      },
    }
    expect((await ensureUser(db, access('a-new'), withGate)).ok).toBe(true)
    expect((await ensureUser(db, access('boss', OWNER_EMAIL), withGate)).ok).toBe(true)
    expect(asked).toBe(0)
    expect((await db.select().from(users)).length).toBe(2)
  })

  test('the gate is asked only for a person with no user row; a refusal writes nothing', async () => {
    const db = makeDb()
    let asked = 0
    const refuse = {
      ...PERSONAL,
      admitNew: async () => {
        asked++
        return { admit: false as const }
      },
    }
    expect(await ensureUser(db, cloud('c-new'), refuse)).toEqual({ ok: false, reason: 'not_admitted' })
    expect(asked).toBe(1)
    expect((await db.select().from(users)).length).toBe(0)
    expect((await db.select().from(orgs)).length).toBe(0)
    expect((await db.select().from(orgMembers)).length).toBe(0)
  })

  test('TU-6: a limited gate writes nothing and says so; a person who already has a row is not asked', async () => {
    const db = makeDb()
    let asked = 0
    const limited = {
      ...PERSONAL,
      admitNew: async () => {
        asked++
        return { limited: true as const }
      },
    }
    expect(await ensureUser(db, cloud('c-new'), limited)).toEqual({ ok: false, reason: 'signup_limited' })
    expect((await db.select().from(users)).length).toBe(0)
    expect((await db.select().from(orgs)).length).toBe(0)
    expect((await ensured(db, cloud('c-old'), PERSONAL)).created).toBe(true)
    expect(asked).toBe(1)
    expect((await ensureUser(db, cloud('c-old'), limited)).ok).toBe(true)
    expect(asked).toBe(1)
  })

  test('an unavailable gate writes nothing and says so', async () => {
    const db = makeDb()
    const down = { ...PERSONAL, admitNew: async () => ({ unavailable: true as const }) }
    expect(await ensureUser(db, cloud('c-new'), down)).toEqual({ ok: false, reason: 'admission_unavailable' })
    expect((await db.select().from(users)).length).toBe(0)
  })

  test('an admitted person gets a row with the email the gate checked; an existing person is never asked', async () => {
    const db = makeDb()
    let asked = 0
    const admit = {
      ...PERSONAL,
      admitNew: async () => {
        asked++
        return { admit: true as const, verifiedEmail: 'New@Example.com' }
      },
    }
    const first = await ensureUser(db, cloud('c-new'), admit)
    expect(first.ok && first.created).toBe(true)
    expect(first.ok && first.user.email).toBe('new@example.com')
    const refuse = {
      ...PERSONAL,
      admitNew: async () => {
        asked++
        return { admit: false as const }
      },
    }
    const again = await ensureUser(db, cloud('c-new'), refuse)
    expect(again.ok).toBe(true)
    expect(asked).toBe(1)
  })

  test('during the write freeze, a first-time person gets write_frozen without asking the gate', async () => {
    const db = makeDb()
    let asked = 0
    const frozen = {
      ...PERSONAL,
      writeFrozen: true,
      admitNew: async () => {
        asked++
        return { admit: true as const, verifiedEmail: null }
      },
    }
    expect(await ensureUser(db, cloud('c-new'), frozen)).toEqual({ ok: false, reason: 'write_frozen' })
    expect(asked).toBe(0)
  })
})
