// TC-4 上限の口そのもの（lib/limits）。経路を並べた見張りは routes/limits.test.ts。
//
// 見張ること: 設定（OSS）の読み方（置かなければ上限なし、読めない値は閉じる側で名前を出す）、差し込み口（クラウド版）の
// 答えを形の確かなものに直す、答えない差し込み口は「作らない」に倒す、使用量の数え方（同じ中身は1回、ゲストは数えない、
// ごみ箱の中の文書は数えないが、その添付と取り消していない公開リンクは数える）、セルフホストの自動参加。

import { describe, expect, test } from 'bun:test'
import { ARTIFACT_KINDS, NO_ORG_LIMITS } from '@app/shared'
import { eq } from 'drizzle-orm'
import { ensureUser } from '../../db/ensure-user'
import { orgMembers, orgs } from '../../db/schema'
import { seedArtifact, seedAttachment, seedLinkShare, seedMember, seedOrg, seedUser } from '../../db/seed'
import { makeDb } from '../../test/harness'
import {
  LIMIT_SETTINGS,
  LimitsUnavailable,
  checkLimits,
  limitReachedBody,
  limitsFromConfig,
  orgAllowance,
  orgLimits,
  orgUsage,
  sanitizeLimits,
} from '.'

describe('limits from the deployment settings (self-host)', () => {
  test('nothing set means no limit at all (the same as the shared default)', () => {
    expect(limitsFromConfig({})).toEqual(NO_ORG_LIMITS)
    expect(limitsFromConfig({ LIMIT_ARTIFACTS: '', LIMIT_KINDS_OFF: ' ' })).toEqual(NO_ORG_LIMITS)
  })

  test('numbers, MiB and kind lists are read; "0" is a real limit', () => {
    const l = limitsFromConfig({
      LIMIT_ARTIFACTS: '30',
      LIMIT_ATTACHMENT_MB: '100',
      LIMIT_PUBLIC_LINKS: '0',
      LIMIT_MEMBERS: ' 5 ',
      LIMIT_KINDS_OFF: 'page,sheet',
      LIMIT_PUBLIC_LINK_KINDS_OFF: 'page',
    })
    expect(l.source).toBe('config')
    expect(l.artifacts).toBe(30)
    expect(l.attachmentBytes).toBe(100 * 1024 * 1024)
    expect(l.publicLinks).toBe(0)
    expect(l.members).toBe(5)
    expect(l.kinds.page).toEqual({ create: false, publicLink: false })
    expect(l.kinds.sheet).toEqual({ create: false, publicLink: true })
    expect(l.kinds.doc).toEqual({ create: true, publicLink: true })
    expect(l.problems).toEqual([])
  })

  test('unreadable values close (0 or every kind off) and name the setting, never the value', () => {
    for (const bad of ['-1', '1.5', 'ten', '1e3', '99999999999', '0x10']) {
      const l = limitsFromConfig({ LIMIT_ARTIFACTS: bad })
      expect(l.artifacts).toBe(0)
      expect(l.problems).toEqual([LIMIT_SETTINGS.artifacts])
      expect(JSON.stringify(l)).not.toContain(bad === '-1' ? 'x-1' : bad === '0x10' ? '0x10' : `"${bad}"`)
    }
    // setup が形の違う値を文字にして引き継いだもの（'-1'・'["page"]'）も、閉じる側。
    expect(limitsFromConfig({ LIMIT_MEMBERS: '-1' }).members).toBe(0)
    expect(limitsFromConfig({ LIMIT_KINDS_OFF: '["page"]' }).kinds.doc.create).toBe(false)
    const kinds = limitsFromConfig({ LIMIT_KINDS_OFF: 'doc,spreadsheet' })
    for (const k of ARTIFACT_KINDS) expect(kinds.kinds[k].create).toBe(false)
    expect(kinds.problems).toEqual([LIMIT_SETTINGS.kindsOff])
    // 数のまま書いた値（wrangler の vars に 100 と書いた）は読む。負・小数・ほかの形は読めない。
    expect(limitsFromConfig({ LIMIT_MEMBERS: 5 as unknown as string }).members).toBe(5)
    expect(limitsFromConfig({ LIMIT_MEMBERS: 0 as unknown as string }).members).toBe(0)
    for (const bad of [-1, 1.5, Number.NaN, 2 ** 60, true, {}]) {
      const l = limitsFromConfig({ LIMIT_MEMBERS: bad as unknown as string })
      expect(l.members).toBe(0)
      expect(l.problems).toEqual([LIMIT_SETTINGS.members])
    }
  })
})

describe('limits from the plug-in slot (cloud plans)', () => {
  const db = makeDb()
  test('the slot answers; the core checks the shape again (bad values close)', async () => {
    const slot = {
      forOrg: async ({ orgId }: { orgId: string }) => ({
        source: 'plan',
        plan: `Free for ${orgId}`,
        artifacts: 30,
        attachmentBytes: 100,
        publicLinks: -1,
        members: 1.5,
        kinds: { page: { create: true, publicLink: false }, sheet: { create: 'yes' } },
      }),
    }
    const l = await orgLimits({ LIMIT_ARTIFACTS: '999' }, db, 'org1', slot)
    expect(l.source).toBe('plan')
    expect(l.plan).toBe('Free for org1')
    // 差し込み口があるときは、配置の設定は読まない。
    expect(l.artifacts).toBe(30)
    expect(l.publicLinks).toBe(0)
    expect(l.members).toBe(0)
    expect(l.kinds.page).toEqual({ create: true, publicLink: false })
    expect(l.kinds.sheet).toEqual({ create: false, publicLink: false })
    expect(l.kinds.doc).toEqual({ create: true, publicLink: true })
    expect([...l.problems].sort()).toEqual(['kinds.sheet', 'members', 'publicLinks'])
  })

  test('a slot that throws or answers nothing makes the core refuse to create (503), not allow everything', async () => {
    const throwing = { forOrg: async () => Promise.reject(new Error('plans are down')) }
    await expect(orgLimits({}, db, 'o', throwing)).rejects.toBeInstanceOf(LimitsUnavailable)
    expect(() => sanitizeLimits(null)).toThrow(LimitsUnavailable)
    expect(() => sanitizeLimits('free')).toThrow(LimitsUnavailable)
  })
})

describe('usage is counted from the tables at once (no stored counters to drift)', () => {
  test('artifacts, attachments (same content once), public links and members', async () => {
    const db = makeDb()
    const orgId = await seedOrg(db)
    const other = await seedOrg(db)
    const owner = await seedUser(db)
    await seedMember(db, orgId, owner, 'owner')
    await seedMember(db, orgId, await seedUser(db), 'admin')
    await seedMember(db, orgId, await seedUser(db), 'member')
    await seedMember(db, orgId, await seedUser(db), 'guest')
    await seedMember(db, orgId, await seedUser(db), 'member', { removedAt: 1 })
    const a = await seedArtifact(db, { orgId, ownerId: owner })
    const b = await seedArtifact(db, { orgId, ownerId: owner })
    const trashed = await seedArtifact(db, { orgId, ownerId: owner, deletedAt: 5, deletedBy: owner })
    await seedArtifact(db, { orgId: other, ownerId: owner })
    // 同じ中身（ハッシュ）を3か所（下書き・版・別の文書）: 1回だけ数える。
    const same = 'a'.repeat(64)
    await seedAttachment(db, { artifactId: a, contentHash: same, sizeBytes: 1000 })
    await seedAttachment(db, { artifactId: b, contentHash: same, sizeBytes: 1000 })
    await seedAttachment(db, { artifactId: trashed, sizeBytes: 300 })
    await seedLinkShare(db, { artifactId: a, createdBy: owner })
    await seedLinkShare(db, { artifactId: b, createdBy: owner, revokedAt: 9 })
    await seedLinkShare(db, { artifactId: trashed, createdBy: owner, expiresAt: 1 })
    expect(await orgUsage(db, orgId)).toEqual({ artifacts: 2, attachmentBytes: 1300, publicLinks: 2, members: 3 })
    expect(await orgUsage(db, other)).toEqual({ artifacts: 1, attachmentBytes: 0, publicLinks: 0, members: 0 })

    const allowance = await orgAllowance({ LIMIT_ARTIFACTS: '2', LIMIT_MEMBERS: '10' }, db, orgId)
    expect(allowance.items.artifacts).toEqual({ used: 2, max: 2, remaining: 0 })
    expect(allowance.items.members).toEqual({ used: 3, max: 10, remaining: 7 })
    expect(allowance.items.publicLinks).toEqual({ used: 2, max: null, remaining: null })
  })

  test('checkLimits answers with the limit that is hit, and its numbers', async () => {
    const db = makeDb()
    const orgId = await seedOrg(db)
    const owner = await seedUser(db)
    await seedMember(db, orgId, owner, 'owner')
    await seedArtifact(db, { orgId, ownerId: owner })
    const hit = await checkLimits({ LIMIT_ARTIFACTS: '1' }, db, orgId, { artifact: 'doc' })
    expect(hit).toMatchObject({
      ok: false,
      status: 403,
      body: { error: 'limit_reached', limit: 'artifacts', max: 1, used: 1 },
    })
    const kind = await checkLimits({ LIMIT_KINDS_OFF: 'board' }, db, orgId, { artifact: 'board' })
    expect(kind).toMatchObject({ ok: false, body: { limit: 'kind', kind: 'board' } })
    // メンバーの席: もうメンバーの人は数が増えないので通る。新しい人は断る。
    expect((await checkLimits({ LIMIT_MEMBERS: '1' }, db, orgId, { member: owner })).ok).toBe(true)
    expect((await checkLimits({ LIMIT_MEMBERS: '1' }, db, orgId, { member: 'someone-new' })).ok).toBe(false)
    expect((await checkLimits({ LIMIT_MEMBERS: '1' }, db, orgId, { member: null })).ok).toBe(false)
    expect((await checkLimits({}, db, orgId, { artifact: 'doc' })).ok).toBe(true)
  })

  test('the refusal says which limit, the numbers, that reading still works, and the fix fits the source', () => {
    const config = limitsFromConfig({ LIMIT_ATTACHMENT_MB: '1' })
    const body = limitReachedBody('attachmentBytes', config, { used: 1024 * 1024 })
    expect(body.message).toContain('attachment storage (1 MiB of 1 MiB)')
    expect(body.message).toContain('Reading, exporting and deleting still work.')
    expect(body.fix).toContain('LIMIT_')
    const plan = sanitizeLimits({ source: 'plan', plan: 'Free', artifacts: 30 })
    const planBody = limitReachedBody('artifacts', plan, { used: 30 })
    expect(planBody.fix).toContain('plan')
    expect(planBody).toMatchObject({ limit: 'artifacts', max: 30, used: 30 })
  })
})

describe('self-host: people who sign in for the first time join as guests once the member limit is reached', () => {
  const access = (id: string) => ({
    loginProvider: 'access' as const,
    externalId: id,
    verifiedEmail: `${id}@example.com`,
  })
  const opts = (memberMax: number | null) =>
    ({ orgMode: 'single', bootstrapOwnerEmail: 'boss@example.com', memberMax, now: 1 }) as const
  test('the configured owner is always the owner; members up to the limit; then guests; no limit means members', async () => {
    const db = makeDb()
    const roleOf = async (id: string) => {
      const r = await ensureUser(db, access(id), opts(2))
      if (!r.ok) throw new Error('refused')
      return r.org.role
    }
    expect(await roleOf('alice')).toBe('member')
    expect(await roleOf('boss')).toBe('owner')
    expect(await roleOf('bob')).toBe('guest')
    // 入り直しても、役割は変わらない（上げない）。
    expect(await roleOf('bob')).toBe('guest')
    const free = await ensureUser(db, access('carol'), opts(null))
    expect(free.ok && free.org.role).toBe('member')
    const [org] = await db.select().from(orgs)
    expect((await db.select().from(orgMembers).where(eq(orgMembers.orgId, org.id))).length).toBe(4)
  })
})
