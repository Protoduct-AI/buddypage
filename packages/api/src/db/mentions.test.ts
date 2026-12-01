// メンションの候補（T2b-7）。止め置きの元のソース packages/api/src/db/mentionable.test.ts（Glance。MIT）の4本
// （C5 private、C6 members、C7 team と呼んだ人を除く、止めたサイト）を、今の共有の形で書き直して戻した:
// 「候補は、権限の判定が通す人と、ちょうど同じ（メンションが、文書を開けない人に届かない）。呼んだ人は、いつも除く」。
import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from './seed'
import { makeDb } from '../test/harness'
import {
  commentMentions,
  labelCommentMentions,
  mentionCandidates,
  stripCommentMentionNames,
  unknownMentions,
  viewersAmong,
} from './mentions'
import { artifacts } from './schema'

const ids = (list: { id: string }[]) => new Set(list.map((u) => u.id))

async function base() {
  const db = makeDb()
  const org = await seedOrg(db)
  const owner = await seedUser(db)
  const caller = await seedUser(db)
  await seedMember(db, org, owner, 'member')
  await seedMember(db, org, caller, 'member')
  return { db, org, owner, caller }
}

const all = (db: ReturnType<typeof makeDb>, artifactId: string, callerId: string, place: 'body' | 'comment' = 'body') =>
  mentionCandidates(db, { artifactId, callerId, query: '', place, now: Date.now() })

describe('C5 — 指名の共有だけの文書: 持ち主と指名の相手だけ（共有の無い組織のメンバーは入らない）', () => {
  test('named shares', async () => {
    const { db, org, owner, caller } = await base()
    const shared = await seedUser(db)
    const plainMember = await seedUser(db)
    const guest = await seedUser(db)
    const guestNoShare = await seedUser(db)
    await seedMember(db, org, shared, 'member')
    await seedMember(db, org, plainMember, 'member')
    await seedMember(db, org, guest, 'guest')
    await seedMember(db, org, guestNoShare, 'guest')
    const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
    await seedShare(db, { artifactId: doc, userId: caller, role: 'editor', createdBy: owner })
    await seedShare(db, { artifactId: doc, userId: shared, role: 'viewer', createdBy: owner })
    await seedShare(db, { artifactId: doc, userId: guest, role: 'commenter', createdBy: owner })
    const got = ids(await all(db, doc, caller))
    expect(got).toEqual(new Set([owner, shared, guest]))
    expect(got.has(plainMember)).toBe(false)
    expect(got.has(guestNoShare)).toBe(false)
    expect(got.has(caller)).toBe(false)
  })
})

describe('C6 — 組織の全員あての共有: 組織のメンバーが入る（ゲストは、指名が無ければ入らない）', () => {
  test('org-wide share', async () => {
    const { db, org, owner, caller } = await base()
    const member = await seedUser(db)
    const admin = await seedUser(db)
    const removed = await seedUser(db)
    const guest = await seedUser(db)
    const other = await seedUser(db)
    await seedMember(db, org, member, 'member')
    await seedMember(db, org, admin, 'admin')
    await seedMember(db, org, removed, 'member', { removedAt: Date.now() - 1 })
    await seedMember(db, org, guest, 'guest')
    await seedMember(db, await seedOrg(db), other, 'owner')
    const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
    await seedShare(db, { artifactId: doc, orgId: org, role: 'viewer', createdBy: owner })
    await seedShare(db, { artifactId: doc, userId: caller, role: 'editor', createdBy: owner })
    expect(ids(await all(db, doc, caller))).toEqual(new Set([owner, member, admin]))
    // コメントの候補は、コメントの役割から（全員あてが閲覧なら、持ち主だけ）。
    expect(ids(await all(db, doc, caller, 'comment'))).toEqual(new Set([owner]))
  })
})

describe('C7 — 呼んだ人は、いつも除く。取り消し・期限切れの共有は数えない', () => {
  test('caller excluded; dead shares do not count', async () => {
    const { db, org, owner, caller } = await base()
    const revoked = await seedUser(db)
    const expired = await seedUser(db)
    for (const u of [revoked, expired]) await seedMember(db, org, u, 'member')
    const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
    await seedShare(db, { artifactId: doc, userId: caller, role: 'editor', createdBy: owner })
    await seedShare(db, {
      artifactId: doc,
      userId: revoked,
      role: 'editor',
      createdBy: owner,
      revokedAt: Date.now() - 1,
    })
    await seedShare(db, {
      artifactId: doc,
      userId: expired,
      role: 'editor',
      createdBy: owner,
      expiresAt: Date.now() - 1,
    })
    expect(ids(await all(db, doc, caller))).toEqual(new Set([owner]))
    expect(ids(await all(db, doc, owner))).toEqual(new Set([caller]))
  })
})

describe('止めた文書（ごみ箱）では、だれも候補・名前に出ない', () => {
  test('trashed → nobody', async () => {
    const { db, org, owner, caller } = await base()
    const doc = await seedArtifact(db, { orgId: org, ownerId: owner })
    await seedShare(db, { artifactId: doc, userId: caller, role: 'editor', createdBy: owner })
    await db
      .update(artifacts)
      .set({ deletedAt: Date.now() - 1, deletedBy: owner })
      .where(eq(artifacts.id, doc))
    expect(await all(db, doc, caller)).toEqual([])
    expect((await viewersAmong(db, doc, [owner, caller], 'body', Date.now())).size).toBe(0)
    expect(await unknownMentions(db, { artifactId: doc, people: [owner], place: 'body', now: Date.now() })).toEqual([
      owner,
    ])
  })
})

describe('コメントの本文の中の形', () => {
  test('名前は保存しない。読むときに、今の名前か「見られない人」を入れる。逃がした名前でも崩れない', () => {
    const body = '見て @[梅野\\]x](person:u_1) と @[](person:u_2) と @[a](person:bad id)'
    expect(commentMentions(body)).toEqual(['u_1', 'u_2'])
    const stored = stripCommentMentionNames(body)
    expect(stored).toBe('見て @[](person:u_1) と @[](person:u_2) と @[a](person:bad id)')
    const shown = labelCommentMentions(stored, new Map([['u_1', 'A]B']]), '(hidden)')
    expect(shown).toBe('見て @[A\\]B](person:u_1) と @[(hidden)](person:u_2) と @[a](person:bad id)')
    expect(commentMentions(shown)).toEqual(['u_1', 'u_2'])
  })
})
