// TM-2 招待（SPEC v08 6.2・6.3 の TM-2 の行・12章の招待）。本物のメールは送らない（束ねは、受けたものを覚える偽物）。
//
// 確かめる穴: リンクの転送（別のメールの人）、役割の引き上げ、取り消し後・使用済み・期限切れ、招いた人が共有・管理者を
// 外された後の受け取り、メールでの利用者の探り（答えが同じ）、1日の上限、印を表に残さないこと。

import { describe, expect, test } from 'bun:test'
import { and, eq, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { onError } from '../db/client'
import { auditLog, artifacts, invitations, mailOutbox, orgMembers, shares, TABLE_NAMES, users } from '../db/schema'
import { seedApiKey, seedArtifact, seedCast, seedMember, seedOrg, seedUser } from '../db/seed'
import { INVITE_KEEP_AFTER_EXPIRY_DAYS, deliverMail, purgeMail } from '../mail/deliver'
import { LOGIN_PROVIDERS } from '../login-providers'
import { makeDb } from '../test/harness'
import type { AppEnv, Person, SessionPerson } from '../types'
import { INVITE_LIMITS, createInvitationRoutes } from './invitations'
import { generateLinkToken } from './public'

/** クラウド版のログインの提供元（本体の木に名前を書かない。TO-1a の見張り）。 */
const CLOUD_LOGIN = LOGIN_PROVIDERS.find((p) => p !== 'access') as (typeof LOGIN_PROVIDERS)[number]

const NOW = 1_800_000_000_000
const ORIGIN = 'https://app.example.com'
const DAY = 24 * 60 * 60 * 1000

// biome-ignore lint/suspicious/noExplicitAny: テストの答えの本文（形は各テストが確かめる）
type Json = Record<string, any>

const session = (userId: string): SessionPerson => ({ userId, via: 'session', loginProvider: 'access' })

function fakeMail() {
  const sent: Array<{ to: unknown; subject: string; text: string; html: string }> = []
  return {
    sent,
    binding: {
      async send(msg: { to: unknown; subject: string; text: string; html: string }) {
        sent.push(msg)
        return { messageId: `<m${sent.length}@example.com>` }
      },
    } as unknown as SendEmail,
  }
}

async function fixture(o: { mail?: 'none' | 'cloudflare'; login?: 'access' | 'cloud'; caps?: string } = {}) {
  const db = makeDb()
  const clock = { now: NOW }
  const cast = await seedCast(db, { now: NOW })
  const mail = fakeMail()
  const tokens: string[] = []
  const rooms: string[] = []
  const env = {
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: o.login === 'cloud' ? CLOUD_LOGIN : 'access',
    WRITE_FREEZE: '0',
    MAIL_PROVIDER: o.mail ?? 'none',
    MAIL_FROM: 'notify@example.com',
    MAIL: mail.binding,
    ...(o.caps ? { MAIL_CAPS: o.caps } : {}),
    RL_WRITE: { limit: async () => ({ success: true }) },
  } as unknown as AppEnv['Bindings']
  const app = new Hono<AppEnv>()
  app.onError(onError)
  const people = new Map<string, Person>()
  app.use('/api/*', async (c, next) => {
    const person = people.get(c.req.header('X-Fixture-Person') ?? '')
    if (!person) return c.json({ error: 'unauthorized' }, 401)
    c.set('db', db)
    c.set('person', person)
    return next()
  })
  app.route(
    '/api',
    createInvitationRoutes({
      now: () => clock.now,
      newToken() {
        const token = generateLinkToken()
        tokens.push(token)
        return token
      },
      async notifyRoom(_env, id) {
        rooms.push(id)
        return { delivered: true, status: 200 }
      },
    }),
  )
  let n = 0
  async function call(method: string, path: string, body?: unknown, as: Person | string = cast.owner) {
    const name = String(++n)
    people.set(name, typeof as === 'string' ? session(as) : as)
    const res = await app.request(
      `${ORIGIN}/api${path}`,
      {
        method,
        headers: { 'X-Fixture-Person': name, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
    )
    const text = await res.text()
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json }
  }
  const emailOf = async (userId: string) =>
    (await db.select({ email: users.email }).from(users).where(eq(users.id, userId)))[0]?.email as string
  /** 文書に招く。答えと、リンクの印。 */
  const invite = async (email: string, role = 'editor', artifactId = cast.doc, as: string = cast.owner) => {
    const res = await call('POST', `/artifacts/${artifactId}/invitations`, { email, role }, as)
    const token = typeof res.body?.url === 'string' ? (res.body.url as string).split('#')[1] : undefined
    return { ...res, token }
  }
  const accept = (token: string, as: string) => call('POST', '/invitations/accept', { token }, as)
  const shareOf = async (artifactId: string, userId: string) =>
    (
      await db
        .select()
        .from(shares)
        .where(and(eq(shares.artifactId, artifactId), eq(shares.subjectId, userId), sql`${shares.revokedAt} IS NULL`))
    )[0]
  const memberOf = async (orgId: string, userId: string) =>
    (
      await db
        .select()
        .from(orgMembers)
        .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)))
    )[0]
  return { db, clock, cast, env, mail, tokens, rooms, call, emailOf, invite, accept, shareOf, memberOf }
}

describe('inviting to a document', () => {
  test('the owner invites by email; the answer has a link to copy; mail is off on a deployment without email', async () => {
    const t = await fixture()
    const res = await t.invite('new.person@example.org', 'commenter')
    expect(res.status).toBe(201)
    expect(res.body.invitation).toMatchObject({
      kind: 'artifact',
      email: 'new.person@example.org',
      role: 'commenter',
      state: 'pending',
    })
    expect(res.body.url).toMatch(/^https:\/\/app\.example\.com\/invite#[A-Za-z0-9_-]{43}$/)
    expect(res.body.mail).toBe('off')
    expect(res.body.accessNote).toBe(true)
    expect(Date.parse(res.body.invitation.expiresAt) - NOW).toBe(14 * DAY)
    // 一覧（持ち主）。
    const list = await t.call('GET', `/artifacts/${t.cast.doc}/invitations`)
    expect(list.status).toBe(200)
    expect(list.body.items.map((i: { email: string }) => i.email)).toEqual(['new.person@example.org'])
    // 監査に、メールも印も入れない。
    const audit = await t.db.select().from(auditLog).where(eq(auditLog.action, 'invite.create'))
    expect(audit).toHaveLength(1)
    expect(JSON.stringify(audit)).not.toContain('new.person')
    expect(JSON.stringify(audit)).not.toContain(res.token as string)
  })

  test('the answer is the same for a person who has an account, a member, and nobody (no way to look people up)', async () => {
    const t = await fixture()
    const shape = (b: Json) => ({
      keys: Object.keys(b).sort(),
      inv: Object.keys(b.invitation).sort(),
      state: b.invitation.state,
      mail: b.mail,
    })
    const existing = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    const outsider = await t.invite(await t.emailOf(t.cast.outsider), 'viewer')
    const shared = await t.invite(await t.emailOf(t.cast.editor), 'viewer')
    const nobody = await t.invite('nobody.here@example.net', 'viewer')
    for (const r of [existing, outsider, shared, nobody]) expect(r.status).toBe(201)
    expect(shape(existing.body)).toEqual(shape(nobody.body))
    expect(shape(outsider.body)).toEqual(shape(nobody.body))
    expect(shape(shared.body)).toEqual(shape(nobody.body))
    // 招いただけでは、だれにも共有は足されない（受けるまで）。
    expect(await t.shareOf(t.cast.doc, t.cast.member)).toBeUndefined()
  })

  test('editors, people without a role, and agents cannot invite', async () => {
    const t = await fixture()
    expect((await t.invite('a@example.org', 'viewer', t.cast.doc, t.cast.editor)).status).toBe(403)
    expect((await t.invite('a@example.org', 'viewer', t.cast.doc, t.cast.outsider)).status).toBe(404)
    const key: Person = {
      via: 'api_key',
      userId: t.cast.owner,
      scopes: ['sharing:write'],
      credentialId: await seedApiKey(t.db, { userId: t.cast.owner, scopes: ['sharing:write'], createdAt: NOW }),
    }
    const byKey = await t.call('POST', `/artifacts/${t.cast.doc}/invitations`, { email: 'a@example.org' }, key)
    expect(byKey.status).toBe(403)
    expect(byKey.body.error).toBe('session_required')
    expect((await t.call('GET', `/artifacts/${t.cast.doc}/invitations`, undefined, t.cast.editor)).status).toBe(403)
    expect(await t.db.select().from(invitations)).toHaveLength(0)
  })

  test('bad input and your own address are refused', async () => {
    const t = await fixture()
    expect((await t.invite('not-an-email')).body.error).toBe('invalid_email')
    expect((await t.invite('a@example.org', 'owner')).body.error).toBe('invalid_role')
    const self = await t.invite((await t.emailOf(t.cast.owner)).toUpperCase())
    expect(self.status).toBe(422)
    expect(self.body.error).toBe('cannot_invite_self')
  })

  test('the raw link token is nowhere in the database (only its hash)', async () => {
    const t = await fixture()
    const { token } = await t.invite('x@example.org')
    for (const table of TABLE_NAMES) {
      const rows = await t.db.all(sql.raw(`SELECT * FROM "${table}"`))
      expect(JSON.stringify(rows)).not.toContain(token as string)
    }
    const [row] = await t.db.select().from(invitations)
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('accepting', () => {
  test('only the person with that verified email can use the link (a forwarded link does nothing)', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.member), 'editor')
    const other = await t.accept(token as string, t.cast.outsider)
    expect(other.status).toBe(403)
    expect(other.body.error).toBe('invite_other_email')
    // 違う人には、中身（種類・役割・題）を出さない。
    expect(JSON.stringify(other.body)).not.toMatch(/editor|artifact|title/)
    const peek = await t.call('POST', '/invitations/open', { token }, t.cast.outsider)
    expect(peek.status).toBe(403)
    expect(peek.body.invitation).toBeUndefined()
    expect(await t.shareOf(t.cast.doc, t.cast.outsider)).toBeUndefined()

    const open = await t.call('POST', '/invitations/open', { token }, t.cast.member)
    expect(open.status).toBe(200)
    expect(open.body.target).toMatchObject({ type: 'artifact', artifactId: t.cast.doc })
    expect(open.body.invitation.email).toBeUndefined()
    const ok = await t.accept(token as string, t.cast.member)
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ accepted: true, again: false, target: { artifactId: t.cast.doc } })
    expect((await t.shareOf(t.cast.doc, t.cast.member))?.role).toBe('editor')
    expect((await t.shareOf(t.cast.doc, t.cast.member))?.createdBy).toBe(t.cast.owner)
    expect(t.rooms).toEqual([t.cast.doc])
    // 2回目は同じ答え（何も変えない）。ほかの人は、違うメールのまま。
    expect((await t.accept(token as string, t.cast.member)).body.again).toBe(true)
    expect((await t.accept(token as string, t.cast.outsider)).body.error).toBe('invite_other_email')
    // 受けた招待は一覧から消える。meta_rev が進み、監査が残る。
    expect((await t.call('GET', `/artifacts/${t.cast.doc}/invitations`)).body.items).toHaveLength(0)
    expect(await t.db.select().from(auditLog).where(eq(auditLog.action, 'invite.accept'))).toHaveLength(1)
  })

  test('a person with no confirmed email cannot accept', async () => {
    const t = await fixture()
    const { token } = await t.invite('someone@example.org')
    const noMail = await seedUser(t.db, { email: null })
    await seedMember(t.db, t.cast.orgId, noMail, 'member')
    expect((await t.accept(token as string, noMail)).body.error).toBe('invite_email_unverified')
  })

  test('the email check ignores case and spaces; an agent cannot accept', async () => {
    const t = await fixture()
    const email = await t.emailOf(t.cast.member)
    const { token } = await t.invite(`  ${email.toUpperCase()} `, 'viewer')
    const key: Person = {
      via: 'api_key',
      userId: t.cast.member,
      scopes: ['artifacts:read'],
      credentialId: await seedApiKey(t.db, { userId: t.cast.member, scopes: ['artifacts:read'], createdAt: NOW }),
    }
    expect((await t.call('POST', '/invitations/accept', { token }, key)).body.error).toBe('session_required')
    expect((await t.accept(token as string, t.cast.member)).status).toBe(200)
  })

  test('a non-ASCII capital in the address still accepts (review 1); an email change between the check and the write is caught', async () => {
    const t = await fixture()
    await t.db.update(users).set({ email: 'Äbc@example.org' }).where(eq(users.id, t.cast.member))
    const { token } = await t.invite('äbc@example.org', 'viewer')
    expect((await t.call('POST', '/invitations/open', { token }, t.cast.member)).status).toBe(200)
    const ok = await t.accept(token as string, t.cast.member)
    expect(ok.status).toBe(200)
    expect(ok.body.again).toBe(false)
    expect((await t.shareOf(t.cast.doc, t.cast.member))?.role).toBe('viewer')

    // 確かめの読みの後、書く前に、受ける人のメールが変わる → 書く文の条件で捕まえる。
    const other = await t.invite(await t.emailOf(t.cast.editor), 'viewer', t.cast.doc)
    const realBatch = t.db.batch.bind(t.db)
    let once = true
    ;(t.db as { batch: unknown }).batch = async (stmts: unknown) => {
      if (once) {
        once = false
        await t.db.update(users).set({ email: 'moved@example.org' }).where(eq(users.id, t.cast.editor))
      }
      return realBatch(stmts as never)
    }
    const res = await t.accept(other.token as string, t.cast.editor)
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('invite_other_email')
    const [row] = await t.db.select().from(invitations).where(eq(invitations.id, other.body.invitation.id))
    expect(row.acceptedAt).toBeNull()
  })

  test('two accepts at the same time: one share, and the second answer is "already accepted" (review 1)', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.member), 'commenter')
    const realBatch = t.db.batch.bind(t.db)
    let once = true
    ;(t.db as { batch: unknown }).batch = async (stmts: unknown) => {
      if (once) {
        once = false
        // 1回目の書く前に、同じ人のもう1つの受け取りが先に済む。
        expect((await t.accept(token as string, t.cast.member)).body.again).toBe(false)
      }
      return realBatch(stmts as never)
    }
    const second = await t.accept(token as string, t.cast.member)
    expect(second.status).toBe(200)
    expect(second.body).toMatchObject({ accepted: true, again: true })
    const rows = await t.db
      .select()
      .from(shares)
      .where(and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.member)))
    expect(rows.length).toBe(1)
  })

  test('expired, cancelled and used invitations are refused', async () => {
    const t = await fixture()
    const a = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    t.clock.now = NOW + 14 * DAY
    expect((await t.accept(a.token as string, t.cast.member)).body.error).toBe('invite_expired')
    t.clock.now = NOW

    const b = await t.invite(await t.emailOf(t.cast.outsider), 'viewer')
    const del = await t.call('DELETE', `/invitations/${b.body.invitation.id}`)
    expect(del.status).toBe(200)
    expect((await t.accept(b.token as string, t.cast.outsider)).body.error).toBe('invite_revoked')
    expect(await t.shareOf(t.cast.doc, t.cast.outsider)).toBeUndefined()

    // 使用済み: 同じメールの別のアカウント（ログインの出どころが違う）は、もう使えない。
    const email = 'twin@example.org'
    const first = await seedUser(t.db, { email })
    const second = await seedUser(t.db, { email, loginProvider: CLOUD_LOGIN })
    await seedMember(t.db, t.cast.orgId, first, 'member')
    await seedMember(t.db, t.cast.orgId, second, 'member')
    const c = await t.invite(email, 'viewer')
    expect((await t.accept(c.token as string, first)).status).toBe(200)
    expect((await t.accept(c.token as string, second)).body.error).toBe('invite_used')
    expect(await t.shareOf(t.cast.doc, second)).toBeUndefined()
    // 無い印。
    expect((await t.accept(generateLinkToken(), t.cast.member)).body.error).toBe('invite_not_found')
  })

  test('after the inviter loses the right to share, a pending invitation no longer works', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.member), 'editor')
    // 持ち主が別の人に移った（招いた人は、もう共有を変えられない）。
    await t.db.update(artifacts).set({ ownerId: t.cast.admin }).where(eq(artifacts.id, t.cast.doc))
    const res = await t.accept(token as string, t.cast.member)
    expect(res.status).toBe(410)
    expect(res.body.error).toBe('invite_inviter_lost')
    expect(await t.shareOf(t.cast.doc, t.cast.member)).toBeUndefined()
  })

  test('after the inviter is removed from the organization, a pending invitation no longer works', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    await t.db
      .update(orgMembers)
      .set({ removedAt: NOW })
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.owner)))
    expect((await t.accept(token as string, t.cast.member)).body.error).toBe('invite_inviter_lost')
    // 招いた人が無効にされても同じ。
    await t.db
      .update(orgMembers)
      .set({ removedAt: null })
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.owner)))
    await t.db.update(users).set({ isActive: false }).where(eq(users.id, t.cast.owner))
    expect((await t.accept(token as string, t.cast.member)).body.error).toBe('invite_inviter_lost')
  })

  test('the inviter check is inside the write too (a change between the check and the write is caught)', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    // 確かめの読みの後、書く前に持ち主が変わる（D1 の batch に入る前の割り込み）。
    const realBatch = t.db.batch.bind(t.db)
    let once = true
    ;(t.db as { batch: unknown }).batch = async (stmts: unknown) => {
      if (once) {
        once = false
        await t.db.update(artifacts).set({ ownerId: t.cast.admin }).where(eq(artifacts.id, t.cast.doc))
      }
      return realBatch(stmts as never)
    }
    const res = await t.accept(token as string, t.cast.member)
    expect(res.body.error).toBe('invite_inviter_lost')
    expect(await t.shareOf(t.cast.doc, t.cast.member)).toBeUndefined()
    const [row] = await t.db.select().from(invitations)
    expect(row.acceptedAt).toBeNull()
  })

  test('an invitation never gives a stronger role than it says; an existing stronger share stays', async () => {
    const t = await fixture()
    // 閲覧の人を、編集に招く → 編集に上がる（招いた人＝持ち主が、編集を渡せる）。
    const up = await t.invite(await t.emailOf(t.cast.viewer), 'editor')
    expect((await t.accept(up.token as string, t.cast.viewer)).status).toBe(200)
    expect((await t.shareOf(t.cast.doc, t.cast.viewer))?.role).toBe('editor')
    // 編集の人を、閲覧に招く → 編集のまま（下げない）。
    const down = await t.invite(await t.emailOf(t.cast.editor), 'viewer')
    expect((await t.accept(down.token as string, t.cast.editor)).status).toBe(200)
    expect((await t.shareOf(t.cast.doc, t.cast.editor))?.role).toBe('editor')
    // 生きている共有は1人に1つのまま。
    const rows = await t.db
      .select()
      .from(shares)
      .where(
        and(eq(shares.artifactId, t.cast.doc), eq(shares.subjectId, t.cast.viewer), sql`${shares.revokedAt} IS NULL`),
      )
    expect(rows).toHaveLength(1)
  })

  test('the invitation role is fixed in the row: changing it in the table after the check is caught', async () => {
    const t = await fixture()
    const { token, body } = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    // 印を持つ人が役割を書き換えられないことの確かめ（表の CHECK と、書く文の条件の role の照らし）。
    const realBatch = t.db.batch.bind(t.db)
    let once = true
    ;(t.db as { batch: unknown }).batch = async (stmts: unknown) => {
      if (once) {
        once = false
        await t.db.update(invitations).set({ role: 'editor' }).where(eq(invitations.id, body.invitation.id))
      }
      return realBatch(stmts as never)
    }
    const res = await t.accept(token as string, t.cast.member)
    expect(res.status).toBe(409)
    expect(await t.shareOf(t.cast.doc, t.cast.member)).toBeUndefined()
  })

  test('an outsider becomes a guest; with external sharing off, they cannot accept', async () => {
    const t = await fixture()
    const { token } = await t.invite(await t.emailOf(t.cast.outsider), 'commenter')
    expect((await t.accept(token as string, t.cast.outsider)).status).toBe(200)
    expect((await t.memberOf(t.cast.orgId, t.cast.outsider))?.role).toBe('guest')

    const t2 = await fixture()
    const second = await t2.invite(await t2.emailOf(t2.cast.outsider), 'viewer')
    await t2.db.run(sql`UPDATE "orgs" SET "external_sharing_enabled" = 0 WHERE "id" = ${t2.cast.orgId}`)
    expect((await t2.accept(second.token as string, t2.cast.outsider)).body.error).toBe('invite_external_sharing_off')
    // 外された人も受けられない。
    const third = await t2.invite(await t2.emailOf(t2.cast.removed), 'viewer')
    expect((await t2.accept(third.token as string, t2.cast.removed)).body.error).toBe('invite_removed')
  })

  test('accepting by id from the in-app list needs the same email; mine lists only my invitations, without emails', async () => {
    const t = await fixture()
    const a = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    await t.invite('someone.else@example.org', 'viewer')
    const mine = await t.call('GET', '/invitations/mine', undefined, t.cast.member)
    expect(mine.body.items).toHaveLength(1)
    expect(mine.body.items[0].email).toBeUndefined()
    expect((await t.call('GET', '/invitations/mine', undefined, t.cast.outsider)).body.items).toHaveLength(0)
    const byIdOther = await t.call('POST', '/invitations/accept', { id: a.body.invitation.id }, t.cast.outsider)
    expect(byIdOther.body.error).toBe('invite_other_email')
    expect((await t.call('POST', '/invitations/accept', { id: a.body.invitation.id }, t.cast.member)).status).toBe(200)
  })
})

describe('clearing invitations nobody accepted', () => {
  test('expired and cancelled invitations are deleted 30 days after they expire; accepted ones stay; the purge is safe to repeat', async () => {
    const t = await fixture()
    const expired = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    const cancelled = await t.invite(await t.emailOf(t.cast.outsider), 'viewer')
    expect((await t.call('DELETE', `/invitations/${cancelled.body.invitation.id}`)).status).toBe(200)
    const accepted = await t.invite(await t.emailOf(t.cast.editor), 'viewer')
    expect((await t.accept(accepted.token as string, t.cast.editor)).status).toBe(200)
    const ids = () =>
      t.db
        .select({ id: invitations.id })
        .from(invitations)
        .then((rows) => rows.map((r) => r.id).sort())
    const all = [expired.body.invitation.id, cancelled.body.invitation.id, accepted.body.invitation.id].sort()
    const expiresAt = NOW + INVITE_LIMITS.ttlMs
    // 期限の 30 日後ちょうどまでは残す。
    await purgeMail(t.db, expiresAt + INVITE_KEEP_AFTER_EXPIRY_DAYS * DAY)
    expect(await ids()).toEqual(all)
    // それを過ぎたら、受けていない2つ（期限切れ・取り消し）を消す。受けた招待は残る。
    await purgeMail(t.db, expiresAt + INVITE_KEEP_AFTER_EXPIRY_DAYS * DAY + 1)
    expect(await ids()).toEqual([accepted.body.invitation.id])
    const left = await t.db.select().from(invitations)
    expect(left.map((r) => r.email)).toEqual([await t.emailOf(t.cast.editor)])
    // もう一度回しても同じ。受けた人の共有はそのまま。
    await purgeMail(t.db, expiresAt + 400 * DAY)
    expect(await ids()).toEqual([accepted.body.invitation.id])
    expect(await t.shareOf(t.cast.doc, t.cast.editor)).toBeDefined()
  })

  test('a pending invitation (not yet expired) is never cleared', async () => {
    const t = await fixture()
    t.clock.now = NOW + 100 * DAY
    const pending = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    await purgeMail(t.db, NOW + 100 * DAY + 1)
    expect((await t.db.select({ id: invitations.id }).from(invitations)).map((r) => r.id)).toEqual([
      pending.body.invitation.id,
    ])
  })
})

describe('managing invitations', () => {
  test('inviting the same address again replaces the old link; a new link can be made and the old one stops', async () => {
    const t = await fixture()
    const email = await t.emailOf(t.cast.member)
    const first = await t.invite(email, 'viewer')
    const second = await t.invite(email, 'commenter')
    expect((await t.accept(first.token as string, t.cast.member)).body.error).toBe('invite_revoked')
    const relink = await t.call('POST', `/invitations/${second.body.invitation.id}/link`)
    expect(relink.status).toBe(200)
    const newToken = (relink.body.url as string).split('#')[1]
    expect(newToken).not.toBe(second.token)
    expect((await t.accept(second.token as string, t.cast.member)).body.error).toBe('invite_not_found')
    expect((await t.accept(newToken, t.cast.member)).status).toBe(200)
    expect((await t.shareOf(t.cast.doc, t.cast.member))?.role).toBe('commenter')
  })

  test('only the owner can cancel or relink; others get the same refusals as for shares', async () => {
    const t = await fixture()
    const { body } = await t.invite('p@example.org')
    const id = body.invitation.id
    expect((await t.call('DELETE', `/invitations/${id}`, undefined, t.cast.editor)).status).toBe(403)
    expect((await t.call('DELETE', `/invitations/${id}`, undefined, t.cast.outsider)).status).toBe(404)
    expect((await t.call('POST', `/invitations/${id}/link`, undefined, t.cast.editor)).status).toBe(403)
    expect((await t.call('DELETE', `/invitations/${id}`)).status).toBe(200)
    expect((await t.call('DELETE', `/invitations/${id}`)).status).toBe(404)
    expect((await t.call('POST', `/invitations/${id}/link`)).status).toBe(404)
  })

  test('the daily limit: 20 invitations per person in 24 hours', async () => {
    const t = await fixture()
    for (let i = 0; i < INVITE_LIMITS.perActorPerDay; i++) {
      expect((await t.invite(`p${i}@example.org`, 'viewer')).status).toBe(201)
    }
    const over = await t.invite('one.more@example.org', 'viewer')
    expect(over.status).toBe(429)
    expect(over.body.error).toBe('invite_limit')
    // 送り直し（同じ住所）も数える。
    expect((await t.invite('p0@example.org', 'viewer')).status).toBe(429)
    t.clock.now = NOW + DAY + 1
    expect((await t.invite('one.more@example.org', 'viewer')).status).toBe(201)
  })

  test('the organization limit: 200 invitations per organization in 24 hours', async () => {
    const t = await fixture()
    // 組織の数を、直接 199 + 1 にする（招く人を替えても越えられない）。
    const rows = Array.from({ length: INVITE_LIMITS.perOrgPerDay }, (_, i) => ({
      id: crypto.randomUUID(),
      orgId: t.cast.orgId,
      kind: 'org' as const,
      artifactId: null,
      targetKey: `o:${t.cast.orgId}`,
      role: 'member',
      email: `bulk${i}@example.org`,
      emailHash: `${i.toString(16).padStart(4, '0')}${'a'.repeat(60)}`,
      tokenHash: `${i.toString(16).padStart(4, '0')}${'b'.repeat(60)}`,
      invitedBy: t.cast.admin,
      createdAt: NOW - 1000,
      expiresAt: NOW + DAY,
    }))
    for (const row of rows) await t.db.insert(invitations).values(row)
    const res = await t.invite('late@example.org', 'viewer')
    expect(res.status).toBe(429)
  })
})

describe('inviting to the organization', () => {
  test('an admin invites a member or an admin; the person joins with that role', async () => {
    const t = await fixture()
    const fresh = await seedUser(t.db, { email: 'fresh@example.org' })
    const res = await t.call(
      'POST',
      '/org/invitations',
      { orgId: t.cast.orgId, email: 'fresh@example.org', role: 'admin' },
      t.cast.admin,
    )
    expect(res.status).toBe(201)
    expect(res.body.invitation).toMatchObject({ kind: 'org', role: 'admin' })
    const token = (res.body.url as string).split('#')[1]
    const list = await t.call('GET', `/org/invitations?orgId=${t.cast.orgId}`, undefined, t.cast.admin)
    expect(list.body.items).toHaveLength(1)
    expect((await t.call('GET', `/org/invitations?orgId=${t.cast.orgId}`, undefined, t.cast.member)).status).toBe(403)
    expect((await t.accept(token, fresh)).status).toBe(200)
    expect((await t.memberOf(t.cast.orgId, fresh))?.role).toBe('admin')
  })

  test('members cannot invite; nobody can invite as owner; a personal space takes no invitations', async () => {
    const t = await fixture()
    expect(
      (await t.call('POST', '/org/invitations', { orgId: t.cast.orgId, email: 'x@example.org' }, t.cast.member)).status,
    ).toBe(403)
    expect(
      (
        await t.call(
          'POST',
          '/org/invitations',
          { orgId: t.cast.orgId, email: 'x@example.org', role: 'owner' },
          t.cast.admin,
        )
      ).body.error,
    ).toBe('invalid_role')
    const solo = await seedUser(t.db)
    const personal = await seedOrg(t.db, { kind: 'personal', personalOwnerId: solo })
    await seedMember(t.db, personal, solo, 'owner')
    const res = await t.call('POST', '/org/invitations', { orgId: personal, email: 'x@example.org' }, solo)
    expect(res.body.error).toBe('org_personal')
  })

  test('a guest is raised to the invited role; a stronger role stays; a removed person cannot accept', async () => {
    const t = await fixture()
    const g = await t.call(
      'POST',
      '/org/invitations',
      { orgId: t.cast.orgId, email: await t.emailOf(t.cast.guestViewer) },
      t.cast.admin,
    )
    expect((await t.accept((g.body.url as string).split('#')[1], t.cast.guestViewer)).status).toBe(200)
    expect((await t.memberOf(t.cast.orgId, t.cast.guestViewer))?.role).toBe('member')
    const o = await t.call(
      'POST',
      '/org/invitations',
      { orgId: t.cast.orgId, email: await t.emailOf(t.cast.orgOwner) },
      t.cast.admin,
    )
    expect((await t.accept((o.body.url as string).split('#')[1], t.cast.orgOwner)).status).toBe(200)
    expect((await t.memberOf(t.cast.orgId, t.cast.orgOwner))?.role).toBe('owner')
    const r = await t.call(
      'POST',
      '/org/invitations',
      { orgId: t.cast.orgId, email: await t.emailOf(t.cast.removed) },
      t.cast.admin,
    )
    expect((await t.accept((r.body.url as string).split('#')[1], t.cast.removed)).body.error).toBe('invite_removed')
    expect((await t.memberOf(t.cast.orgId, t.cast.removed))?.removedAt).not.toBeNull()
  })

  test('an admin invitation stops working when the inviter is no longer an admin', async () => {
    const t = await fixture()
    const fresh = await seedUser(t.db, { email: 'fresh2@example.org' })
    const res = await t.call(
      'POST',
      '/org/invitations',
      { orgId: t.cast.orgId, email: 'fresh2@example.org', role: 'admin' },
      t.cast.admin,
    )
    await t.db
      .update(orgMembers)
      .set({ role: 'member' })
      .where(and(eq(orgMembers.orgId, t.cast.orgId), eq(orgMembers.userId, t.cast.admin)))
    const out = await t.accept((res.body.url as string).split('#')[1], fresh)
    expect(out.body.error).toBe('invite_inviter_lost')
    expect(await t.memberOf(t.cast.orgId, fresh)).toBeUndefined()
  })
})

describe('mail', () => {
  test('with mail on, the invitation mail is queued; it is not sent after cancelling, and the token leaves the table', async () => {
    const t = await fixture({ mail: 'cloudflare' })
    const a = await t.invite('first@example.org', 'viewer')
    expect(a.body.mail).toBe('queued')
    const [row] = await t.db.select().from(mailOutbox)
    expect(row.linkPath).toBe(`/invite#${a.token}`)
    expect(row.template).toBe('invite.artifact')
    await t.call('DELETE', `/invitations/${a.body.invitation.id}`)
    const [after] = await t.db.select().from(mailOutbox)
    expect(after.status).toBe('skipped')
    expect(after.linkPath).toBe('/invite')
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(0)

    // 送ったメールは、題も組織の名前も、文書の題も持たない。送り終えた行から印が消える。
    const b = await t.invite('second@example.org', 'viewer')
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(1)
    const msg = t.mail.sent[0]
    expect(msg.text).toContain(`${ORIGIN}/invite#${b.token}`)
    const [title] = await t.db.select({ title: artifacts.title }).from(artifacts).where(eq(artifacts.id, t.cast.doc))
    if (title?.title) expect(msg.text).not.toContain(title.title)
    for (const r of await t.db.select().from(mailOutbox)) expect(r.linkPath).toBe('/invite')
  })

  // TV-2（12/9 本番の通し試験のつまずき2）: 名前の無い人の招待の件名は「ほかの利用者」。表示名を入れた後の招待は、その名前で出る。
  test('the subject names the inviter from users.name at sending time; with no name it says "another user"', async () => {
    const t = await fixture({ mail: 'cloudflare' })
    await t.db.update(users).set({ name: null }).where(eq(users.id, t.cast.owner))
    await t.invite('nameless@example.org', 'viewer')
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(1)
    expect(t.mail.sent[0].subject).toContain('Another user')
    // 表示名を入れた（PUT /api/me/name が書く列）直後の招待は、その名前で出る。
    await t.db.update(users).set({ name: '山田 花子' }).where(eq(users.id, t.cast.owner))
    await t.invite('named@example.org', 'viewer')
    await deliverMail(t.env as never, NOW + 120_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(2)
    expect(t.mail.sent[1].subject).toContain('山田 花子')
    expect(t.mail.sent[1].subject).not.toContain('Another user')
  })

  test('a mail waiting to be sent is dropped when the invitation is accepted, and when the inviter can no longer share', async () => {
    const t = await fixture({ mail: 'cloudflare' })
    const a = await t.invite(await t.emailOf(t.cast.member), 'viewer')
    await t.accept(a.token as string, t.cast.member)
    const b = await t.invite('waiting@example.org', 'viewer')
    expect(b.status).toBe(201)
    await t.db.update(artifacts).set({ ownerId: t.cast.admin }).where(eq(artifacts.id, t.cast.doc))
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(0)
  })

  test('TC-3: a mail waiting to be sent is dropped after the domains are narrowed, or members lose the right to invite', async () => {
    const t = await fixture({ mail: 'cloudflare' })
    // 文書への招待。送る前にドメインを狭めると、外のドメインのメールは出ない。
    const a = await t.invite('out@elsewhere.example', 'viewer')
    expect(a.body.mail).toBe('queued')
    await t.db.run(sql`UPDATE orgs SET invite_domains = '["example.org"]' WHERE id = ${t.cast.orgId}`)
    await deliverMail(t.env as never, NOW + 60_000, { db: t.db })
    expect(t.mail.sent).toHaveLength(0)
    await t.db.run(sql`UPDATE orgs SET invite_domains = NULL WHERE id = ${t.cast.orgId}`)

    // 組織への招待をメンバーが作り、送る前に「管理者だけ」に戻すと、メールは出ない。管理者の招待は出る。
    await t.db.run(sql`UPDATE orgs SET invite_policy = 'members' WHERE id = ${t.cast.orgId}`)
    const m = await t.call('POST', '/org/invitations', { orgId: t.cast.orgId, email: 'm@example.org' }, t.cast.member)
    expect(m.status).toBe(201)
    const adm = await t.call('POST', '/org/invitations', { orgId: t.cast.orgId, email: 'a@example.org' }, t.cast.admin)
    expect(adm.status).toBe(201)
    await t.db.run(sql`UPDATE orgs SET invite_policy = 'admins' WHERE id = ${t.cast.orgId}`)
    await deliverMail(t.env as never, NOW + 120_000, { db: t.db })
    expect(t.mail.sent.map((x) => String(x.to))).toEqual(['a@example.org'])
  })

  test('the per-address mail limit leaves the invitation usable by link (mail not sent)', async () => {
    const t = await fixture({ mail: 'cloudflare' })
    const email = 'popular@example.org'
    const docs = [t.cast.doc]
    for (let i = 0; i < 3; i++) docs.push(await seedArtifact(t.db, { orgId: t.cast.orgId, ownerId: t.cast.owner }))
    const results = []
    for (const d of docs) results.push(await t.invite(email, 'viewer', d))
    expect(results.map((r) => r.body.mail)).toEqual(['queued', 'queued', 'queued', 'not_sent'])
    expect(results.every((r) => r.status === 201)).toBe(true)
  })

  test('TU-3: over the global mail cap the invitation is still made and usable by link (mail not sent, same answer)', async () => {
    const t = await fixture({ mail: 'cloudflare', caps: '{"invitesPerDay": 2}' })
    const results = []
    for (const email of ['a@example.org', 'b@example.org', 'c@example.org']) results.push(await t.invite(email))
    expect(results.map((r) => r.status)).toEqual([201, 201, 201])
    expect(results.map((r) => r.body.mail)).toEqual(['queued', 'queued', 'not_sent'])
    expect(typeof results[2]?.body.url).toBe('string')
    // 答えに「全体の上限」とは出さない（外から全体の量を探らせない）。
    expect(JSON.stringify(results[2]?.body)).not.toMatch(/global|limit/i)
  })

  test('on the cloud login the Access note is off', async () => {
    const t = await fixture({ login: 'cloud' })
    expect((await t.invite('a@example.org')).body.accessNote).toBe(false)
  })
})
