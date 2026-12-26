import { describe, expect, spyOn, test } from 'bun:test'
import { PRODUCT } from '@app/shared'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { app as realApp } from '../app'
import { auditLog, mailBlocks, mailOutbox, mailState, notifications, shares } from '../db/schema'
import { seedArtifact, seedMember, seedOrg, seedShare, seedUser } from '../db/seed'
import { mailAdmin, mailPages } from '../routes/mail'
import { makeDb } from '../test/harness'
import type { AppEnv, Person } from '../types'
import { readMailConfig } from './config'
import { DELIVER, deliverMail, nextDayUtc, purgeMail } from './deliver'
import { DAY_MS, MAIL_LIMITS, type EnqueueMail, enqueueMail, isMailLinkPath } from './outbox'
import { cleanUserText, renderMail } from './templates'
import { classifySendError } from './transport'

// TM-1（SPEC v08 6.1・6.3 の TM-1 の行・12章のメール）。本物のメールは送らない: 束ねは、受けたものを覚える偽物。
// 手元の `wrangler dev` の「送るまね」は、断りの種類を返さないので、断りの動きは、ここで偽物に投げさせて確かめる。

const ORIGIN = 'https://app.example.com'
const FROM = 'notify@example.com'
const NOW = Date.UTC(2026, 10, 28, 12, 0)

type Sent = { to: unknown; from: unknown; subject: string; text: string; html: string; headers: Record<string, string> }

function fakeBinding() {
  const sent: Sent[] = []
  let failures: (string | Error)[] = []
  const binding = {
    async send(msg: Sent) {
      const next = failures.shift()
      if (next !== undefined) {
        throw typeof next === 'string' ? Object.assign(new Error(`refused ${next}`), { code: next }) : next
      }
      sent.push(msg)
      return { messageId: `<m${sent.length}@example.com>` }
    },
  }
  return {
    binding: binding as unknown as SendEmail,
    sent,
    failWith: (...codes: (string | Error)[]) => {
      failures = codes
    },
  }
}

async function world(o: { provider?: 'cloudflare' | 'none' } = {}) {
  const db = makeDb()
  const mail = fakeBinding()
  const env = {
    MAIL_PROVIDER: o.provider ?? 'cloudflare',
    MAIL_FROM: FROM,
    MAIL: mail.binding,
    DB: {} as D1Database,
    PUBLIC_ORIGIN: ORIGIN,
    LOGIN_PROVIDER: 'access',
    WRITE_FREEZE: '0',
    RL_PUBLIC: { limit: async () => ({ success: true }) },
  }
  const org = await seedOrg(db, { kind: 'instance' })
  const owner = await seedUser(db, { name: 'Owner Person', email: 'owner@example.com' })
  const reader = await seedUser(db, { name: 'Reader', email: 'reader@example.com' })
  const outsider = await seedUser(db, { name: 'Outsider', email: 'outsider@example.com' })
  await seedMember(db, org, owner, 'owner')
  await seedMember(db, org, reader, 'member')
  await seedMember(db, org, outsider, 'member')
  const doc = await seedArtifact(db, { orgId: org, ownerId: owner, title: 'Secret plan' })
  await seedShare(db, { artifactId: doc, createdBy: owner, userId: reader, role: 'viewer' })

  const deliver = (at = NOW, deps: Parameters<typeof deliverMail>[2] = {}) => deliverMail(env, at, { db, ...deps })
  const notify = (over: Partial<EnqueueMail> = {}) =>
    enqueueMail(db, env, {
      orgId: org,
      template: 'notify.mention',
      locale: 'en',
      to: { userId: reader },
      actorUserId: owner,
      artifactId: doc,
      check: { userId: reader, artifactAction: 'artifact.read' },
      linkPath: `/d/${doc}`,
      dedupeKey: `mention:${crypto.randomUUID()}`,
      now: NOW,
      ...over,
    })
  const invite = (over: Partial<EnqueueMail> = {}) =>
    enqueueMail(db, env, {
      orgId: org,
      template: 'invite.artifact',
      locale: 'ja',
      to: { email: 'new.person@example.org' },
      actorUserId: owner,
      artifactId: doc,
      check: { userId: owner, artifactAction: 'artifact.read' },
      linkPath: `/invite/${crypto.randomUUID()}`,
      // `invite:` の形の印は、招待の表（TM-2）を見る。ここは表に行の無い、送る仕組みだけの招待。
      dedupeKey: `invite-test:${crypto.randomUUID()}`,
      now: NOW,
      ...over,
    })

  // 経路（止めるリンクと管理者の口）。ログインの門は、テストの小さなミドルウェアで差し替える。
  let person: Person | null = null
  const http = new Hono<AppEnv>()
  http.use('*', async (c, next) => {
    c.set('db', db)
    if (person) c.set('person', person)
    await next()
  })
  http.route('/mail', mailPages)
  http.route('/api', mailAdmin)
  const call = (path: string, init: RequestInit = {}, as: string | null = null) => {
    person = as ? { via: 'session', userId: as, loginProvider: 'access' } : null
    return http.request(`${ORIGIN}${path}`, init, env as unknown as AppEnv['Bindings'])
  }
  const rows = () => db.select().from(mailOutbox)
  return { db, env, mail, org, owner, reader, outsider, doc, deliver, notify, invite, call, rows }
}

/** 送ったメールの本文から、止めるページの道（`/mail/unsubscribe?…`）を取り出す。 */
const unsubscribePath = (sent: Sent) => {
  const m = sent.text.match(/https:\/\/app\.example\.com(\/mail\/unsubscribe\?m=[^\s]+)/)
  if (!m) throw new Error('no unsubscribe link')
  return m[1] as string
}

// ---------------------------------------------------------------------------------------------

describe('settings: two providers, none by default, a broken cloudflare setting is found', () => {
  test('none is the default (missing, blank, "none")', () => {
    for (const value of [undefined, '', ' ', 'none'])
      expect(readMailConfig({ MAIL_PROVIDER: value })).toEqual({ ok: true, config: { provider: 'none' } })
  })

  test('cloudflare needs the binding and one sender address; other providers are not known', () => {
    const binding = fakeBinding().binding
    expect(readMailConfig({ MAIL_PROVIDER: 'resend' })).toEqual({
      ok: false,
      problem: { setting: 'MAIL_PROVIDER', reason: 'unknown' },
    })
    expect(readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: FROM })).toEqual({
      ok: false,
      problem: { setting: 'MAIL', reason: 'missing' },
    })
    expect(readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: FROM, MAIL: {} })).toEqual({
      ok: false,
      problem: { setting: 'MAIL', reason: 'not_a_binding' },
    })
    expect(readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL: binding })).toMatchObject({
      problem: { setting: 'MAIL_FROM', reason: 'missing' },
    })
    expect(
      readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: 'REPLACE_WITH_MAIL_FROM', MAIL: binding }),
    ).toMatchObject({
      problem: { setting: 'MAIL_FROM', reason: 'placeholder' },
    })
    for (const bad of ['notify', 'a@b', 'x@example.com\r\nBcc: y@example.com', 'Name <x@example.com>'])
      expect(readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: bad, MAIL: binding })).toMatchObject({
        problem: { setting: 'MAIL_FROM', reason: 'not_an_email' },
      })
    expect(readMailConfig({ MAIL_PROVIDER: 'cloudflare', MAIL_FROM: FROM, MAIL: binding })).toMatchObject({
      ok: true,
      config: { provider: 'cloudflare', from: FROM },
    })
  })

  test('/api/health answers 503 with the setting name (no value) when cloudflare is chosen without the binding', async () => {
    const env = { PUBLIC_ORIGIN: ORIGIN, LOGIN_PROVIDER: 'access', MAIL_PROVIDER: 'cloudflare', MAIL_FROM: FROM }
    const res = await realApp.request(`${ORIGIN}/api/health`, {}, env)
    expect(res.status).toBe(503)
    const body = await res.text()
    expect(JSON.parse(body)).toEqual({ status: 'misconfigured', setting: 'MAIL', reason: 'missing' })
    expect(body).not.toContain(FROM)
    const ok = await realApp.request(`${ORIGIN}/api/health`, {}, { ...env, MAIL_PROVIDER: 'none' })
    expect(ok.status).toBe(200)
  })

  test('the minute job fails loudly on a broken setting, and does nothing on none', async () => {
    const w = await world()
    await expect(deliverMail({ ...w.env, MAIL: undefined }, NOW, { db: w.db })).rejects.toThrow(/MAIL missing/)
    const none = await world({ provider: 'none' })
    expect(await none.deliver()).toEqual({ sent: 0, skipped: 0, failed: 0, deferred: 0, stopped: null })
  })
})

describe('none: nothing is queued, nothing is sent, nothing breaks', () => {
  test('enqueue answers off and writes no row; the job sends nothing', async () => {
    const w = await world({ provider: 'none' })
    expect(await w.notify()).toEqual({ status: 'off', mode: 'none' })
    expect(await w.invite()).toEqual({ status: 'off', mode: 'none' })
    expect(await w.rows()).toEqual([])
    await w.deliver()
    expect(w.mail.sent).toEqual([])
  })

  test('a broken setting is "unavailable" to callers (they keep going with a copied link)', async () => {
    const w = await world()
    const env = { ...w.env, MAIL: undefined }
    expect(
      await enqueueMail(w.db, env, {
        orgId: w.org,
        template: 'notify.mention',
        locale: 'en',
        to: { userId: w.reader },
        actorUserId: w.owner,
        artifactId: w.doc,
        check: { userId: w.reader, artifactAction: 'artifact.read' },
        linkPath: '/d/x',
        dedupeKey: 'k',
        now: NOW,
      }),
    ).toEqual({ status: 'off', mode: 'unavailable' })
  })
})

describe('the queue: no content, one row per key, limits counted in the same statement', () => {
  test('a row holds ids, the template name and the app path only (no title, no body)', async () => {
    const w = await world()
    expect(await w.notify()).toMatchObject({ status: 'queued', delayed: false })
    const [row] = await w.rows()
    expect(JSON.stringify(row)).not.toContain('Secret plan')
    expect(row?.recipientEmail).toBeNull()
    expect(row?.unsubscribeHash).toBeNull()
  })

  test('the same dedupe key is queued once', async () => {
    const w = await world()
    expect((await w.notify({ dedupeKey: 'same' })).status).toBe('queued')
    expect(await w.notify({ dedupeKey: 'same' })).toEqual({ status: 'duplicate' })
    expect((await w.rows()).length).toBe(1)
  })

  test('not to yourself; not to an address that is not an email; links must be app paths', async () => {
    const w = await world()
    expect(await w.notify({ to: { userId: w.owner } })).toEqual({ status: 'refused', reason: 'self' })
    expect(await w.invite({ to: { email: 'OWNER@example.com' } })).toEqual({ status: 'refused', reason: 'self' })
    expect(await w.invite({ to: { email: 'x@y\r\nBcc: z@example.com' } })).toEqual({
      status: 'refused',
      reason: 'no_email',
    })
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example/', '/a b', '/a\nb'])
      expect(isMailLinkPath(bad)).toBe(false)
    await expect(w.notify({ linkPath: '//evil.example/x' })).rejects.toThrow(/app path/)
  })

  test(`one person can queue ${MAIL_LIMITS.invitesPerActorPerDay} invites in 24 hours; the next is refused, and a day later it works`, async () => {
    const w = await world()
    for (let i = 0; i < MAIL_LIMITS.invitesPerActorPerDay; i++)
      expect((await w.invite({ to: { email: `p${i}@example.org` } })).status).toBe('queued')
    expect(await w.invite({ to: { email: 'one.more@example.org' } })).toEqual({
      status: 'refused',
      reason: 'limit_actor',
    })
    expect((await w.invite({ to: { email: 'later@example.org' }, now: NOW + DAY_MS + 1 })).status).toBe('queued')
  })

  test('many at once do not pass the limit (the count and the insert are one statement)', async () => {
    const w = await world()
    const results = await Promise.all(
      Array.from({ length: MAIL_LIMITS.invitesPerActorPerDay + 10 }, (_, i) =>
        w.invite({ to: { email: `c${i}@example.org` } }),
      ),
    )
    expect(results.filter((r) => r.status === 'queued').length).toBe(MAIL_LIMITS.invitesPerActorPerDay)
    expect((await w.rows()).length).toBe(MAIL_LIMITS.invitesPerActorPerDay)
  })

  test(`one org can queue ${MAIL_LIMITS.invitesPerOrgPerDay} invites in 24 hours`, async () => {
    const w = await world()
    const actors = await Promise.all(
      Array.from({ length: MAIL_LIMITS.invitesPerOrgPerDay / MAIL_LIMITS.invitesPerActorPerDay + 1 }, async () => {
        const id = await seedUser(w.db)
        await seedMember(w.db, w.org, id, 'member')
        return id
      }),
    )
    let queued = 0
    let last: unknown = null
    for (const [a, actor] of actors.entries())
      for (let i = 0; i < MAIL_LIMITS.invitesPerActorPerDay; i++) {
        last = await w.invite({ actorUserId: actor, to: { email: `o${a}-${i}@example.org` } })
        if ((last as { status: string }).status === 'queued') queued++
      }
    expect(queued).toBe(MAIL_LIMITS.invitesPerOrgPerDay)
    expect(last).toEqual({ status: 'refused', reason: 'limit_org' })
  })

  test(`one address receives at most ${MAIL_LIMITS.invitesPerRecipientPerDay} invitations in 24 hours, from anyone`, async () => {
    const w = await world()
    const others = await Promise.all(
      Array.from({ length: MAIL_LIMITS.invitesPerRecipientPerDay + 1 }, async () => {
        const id = await seedUser(w.db)
        await seedMember(w.db, w.org, id, 'member')
        return id
      }),
    )
    for (const [i, actor] of others.entries()) {
      const r = await w.invite({ actorUserId: actor, to: { email: 'target@example.org' } })
      expect(r.status).toBe(i < MAIL_LIMITS.invitesPerRecipientPerDay ? 'queued' : 'refused')
      if (i >= MAIL_LIMITS.invitesPerRecipientPerDay)
        expect(r).toEqual({ status: 'refused', reason: 'limit_recipient' })
    }
  })

  test('an invitation needs the inviting person (the per-person limit counts by them)', async () => {
    const w = await world()
    await expect(w.invite({ actorUserId: null })).rejects.toThrow(/inviting person/)
  })

  test(`one person receives at most ${MAIL_LIMITS.noticesPerRecipientPerDay} notices in 24 hours`, async () => {
    const w = await world()
    for (let i = 0; i < MAIL_LIMITS.noticesPerRecipientPerDay; i++) expect((await w.notify()).status).toBe('queued')
    expect(await w.notify()).toEqual({ status: 'refused', reason: 'limit_recipient' })
  })
})

describe('sending: once, after checking permission again, invitations first', () => {
  test('a notice is sent once, from the one configured sender, with the title the reader can see', async () => {
    const w = await world()
    await w.notify()
    expect(await w.deliver()).toMatchObject({ sent: 1 })
    expect(w.mail.sent.length).toBe(1)
    const m = w.mail.sent[0] as Sent
    // 送り元の表示名は製品の名前だけ（受け取った人の一覧に「notify」と出さない）。
    expect(m.from).toEqual({ email: FROM, name: PRODUCT.name })
    expect(m.to).toBe('reader@example.com')
    expect(m.subject).toBe('Owner Person mentioned you in "Secret plan"')
    expect(m.text).toContain(`${ORIGIN}/d/${w.doc}`)
    expect(m.headers['List-Unsubscribe']).toMatch(/^<https:\/\/app\.example\.com\/mail\/unsubscribe\?m=/)
    expect(m.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    const [row] = await w.rows()
    expect(row).toMatchObject({ status: 'sent', messageId: '<m1@example.com>', claimId: null })
    expect(row?.unsubscribeHash).toMatch(/^[0-9a-f]{64}$/)
    // 2回目は何も送らない。
    await w.deliver(NOW + 60_000)
    expect(w.mail.sent.length).toBe(1)
  })

  test('an invitation carries no title (it has not been accepted yet)', async () => {
    const w = await world()
    await w.invite()
    await w.deliver()
    const m = w.mail.sent[0] as Sent
    expect(m.subject).toBe('Owner Person さんが文書を共有しました')
    expect(`${m.subject}${m.text}${m.html}`).not.toContain('Secret plan')
  })

  test('two overlapping runs never send the same row twice', async () => {
    const w = await world()
    for (let i = 0; i < 30; i++) await w.notify()
    await Promise.all([w.deliver(), w.deliver(), w.deliver()])
    await Promise.all([w.deliver(NOW + 1), w.deliver(NOW + 1)])
    expect(w.mail.sent.length).toBe(30)
    expect((await w.rows()).every((r) => r.status === 'sent')).toBe(true)
  })

  test('a row left "sending" past its lease is closed as unknown, not sent again', async () => {
    const w = await world()
    await w.notify()
    await w.db.update(mailOutbox).set({ status: 'sending', claimId: 'crashed', claimedUntil: NOW - 1 })
    await w.deliver()
    expect(w.mail.sent).toEqual([])
    expect((await w.rows())[0]).toMatchObject({ status: 'failed', lastError: 'E_UNKNOWN_OUTCOME' })
  })

  test('when the reader lost access before sending, nothing is sent', async () => {
    const w = await world()
    await w.notify()
    await w.db
      .update(shares)
      .set({ revokedAt: NOW - 1 })
      .where(eq(shares.artifactId, w.doc))
    await w.deliver()
    expect(w.mail.sent).toEqual([])
    expect((await w.rows())[0]).toMatchObject({ status: 'skipped', lastError: 'denied' })
  })

  test('a check for someone who never had access is skipped (the queue does not grant anything)', async () => {
    const w = await world()
    await w.notify({ to: { userId: w.outsider }, check: { userId: w.outsider, artifactAction: 'artifact.read' } })
    await w.deliver()
    expect(w.mail.sent).toEqual([])
  })

  test('invitations go before notices', async () => {
    const w = await world()
    await w.notify()
    await w.invite({ now: NOW + 1 })
    await w.deliver(NOW + 2)
    expect(w.mail.sent.map((m) => m.to)).toEqual(['new.person@example.org', 'reader@example.com'])
  })

  test('typed names and titles never become HTML, and link-like names are not used', async () => {
    const w = await world()
    const html = renderMail({
      template: 'notify.mention',
      locale: 'en',
      actorName: '<img src=x onerror=alert(1)>',
      title: '"><script>alert(1)</script>\r\nBcc: x@example.com',
      openUrl: `${ORIGIN}/d/1`,
      unsubscribeUrl: `${ORIGIN}/mail/unsubscribe?m=1&t=2`,
    })
    expect(html.html).not.toContain('<img src=x')
    expect(html.html).not.toContain('<script>')
    expect(html.html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html.subject).not.toMatch(/[\r\n]/)
    // 名前がリンクや住所に見えるときは、決まった言葉。
    for (const name of [
      'Win at evil.com',
      'http://evil.example',
      'www.prize',
      'mail me@x.org',
      '1.2.3.4',
      'evil．com',
      // レビュー1: 一覧に無い最上位のドメインも通さない。
      'evil.live',
      'evil.fun',
      'evil.ai',
      'evil.store',
      'evil.club',
      'evil.icu',
      'evil.vip',
      'evil.in',
      'evil．live',
      'Win 100万円 evil.live/x',
      '賞金 evil 。live',
      'evil . live',
      'ｅｖｉｌ．ｌｉｖｅ',
    ])
      expect(cleanUserText(name, 40)).toBeNull()
    // 日本語の句点の後が日本語なら通す。点の無い名前も通す。
    expect(cleanUserText('計画。次へ', 40)).toBe('計画。次へ')
    expect(cleanUserText('Owner Person', 40)).toBe('Owner Person')
    expect(cleanUserText('J. Smith', 40)).toBeNull()
    await w.db
      .update((await import('../db/schema')).users)
      .set({ name: 'Free money at evil.com' })
      .where(eq((await import('../db/schema')).users.id, w.owner))
    await w.notify()
    await w.deliver()
    expect((w.mail.sent[0] as Sent).subject).toBe('Another user mentioned you in "Secret plan"')
  })

  test('templates: Japanese and English, text and HTML, no body text input at all', () => {
    for (const locale of ['ja', 'en'] as const)
      for (const template of [
        'invite.artifact',
        'invite.org',
        'notify.mention',
        'notify.reply',
        'notify.approval',
        'notify.question',
        'notify.comment',
      ] as const) {
        const m = renderMail({
          template,
          locale,
          actorName: 'A',
          title: 'T',
          artifactKind: 'board',
          openUrl: `${ORIGIN}/b/1`,
          unsubscribeUrl: `${ORIGIN}/mail/unsubscribe?m=1&t=2`,
        })
        expect(m.subject.length).toBeGreaterThan(0)
        expect(m.text).toContain(`${ORIGIN}/b/1`)
        expect(m.html).toContain(`lang="${locale}"`)
        expect(m.html).toContain('/mail/unsubscribe?m=1&amp;t=2')
      }
    // http の手元では、List-Unsubscribe を付けない（資料: https だけ）。ひな形は javascript: を受けない。
    expect(() =>
      renderMail({
        template: 'notify.reply',
        locale: 'en',
        actorName: 'A',
        openUrl: 'javascript:alert(1)',
        unsubscribeUrl: `${ORIGIN}/u`,
      }),
    ).toThrow()
  })
})

describe('refusals: daily limit, suppressed recipient, suspended account', () => {
  test('daily limit: the row and the rest wait until the next day; nothing is sent before then', async () => {
    const w = await world()
    await w.notify()
    await w.notify()
    w.mail.failWith('E_DAILY_LIMIT_EXCEEDED')
    expect(await w.deliver()).toMatchObject({ stopped: 'daily_limit', sent: 0, deferred: 2 })
    const tomorrow = nextDayUtc(NOW)
    expect(new Date(tomorrow).toISOString()).toBe('2026-11-29T00:05:00.000Z')
    expect(
      (await w.rows()).every((r) => r.status === 'pending' && r.nextAttemptAt === tomorrow && r.attempts === 0),
    ).toBe(true)
    // その日の間は、新しいものも送らない（全体が待つ）。入れる口は「遅れています」と答える。
    expect(await w.notify({ now: NOW + 1000 })).toMatchObject({ status: 'queued', delayed: true })
    await w.deliver(NOW + 60_000)
    expect(w.mail.sent).toEqual([])
    await w.deliver(tomorrow)
    expect(w.mail.sent.length).toBe(3)
  })

  test('suppressed recipient: remembered as undeliverable, the inviter is told, the next invitation is refused', async () => {
    const w = await world()
    await w.invite()
    w.mail.failWith('E_RECIPIENT_SUPPRESSED')
    expect(await w.deliver()).toMatchObject({ failed: 1 })
    expect((await w.rows())[0]).toMatchObject({ status: 'failed', lastError: 'E_RECIPIENT_SUPPRESSED' })
    const [block] = await w.db.select().from(mailBlocks)
    expect(block).toMatchObject({
      reason: 'undeliverable',
      scope: 'all',
      expiresAt: NOW + MAIL_LIMITS.undeliverableDays * DAY_MS,
    })
    const told = await w.db.select().from(notifications).where(eq(notifications.type, 'mail.undeliverable'))
    expect(told.map((n) => n.recipientId)).toEqual([w.owner])
    expect(await w.invite({ now: NOW + 1 })).toEqual({ status: 'refused', reason: 'blocked' })
    // 期限が過ぎれば、また送れる（片づけが消す）。
    await purgeMail(w.db, NOW + MAIL_LIMITS.undeliverableDays * DAY_MS + 1)
    expect((await w.invite({ now: NOW + MAIL_LIMITS.undeliverableDays * DAY_MS + 2 })).status).toBe('queued')
  })

  test('suspended account: everything stops, admins are told, and only a self-host admin can resume', async () => {
    const w = await world()
    await w.notify()
    await w.invite()
    w.mail.failWith('E_ACCOUNT_SUSPENDED')
    expect(await w.deliver()).toMatchObject({ stopped: 'account_suspended', sent: 0 })
    expect((await w.rows()).every((r) => r.status === 'pending' && r.attempts === 0)).toBe(true)
    const [state] = await w.db.select().from(mailState)
    expect(state).toMatchObject({ pausedReason: 'account_suspended', pausedError: 'E_ACCOUNT_SUSPENDED' })
    const told = await w.db.select().from(notifications).where(eq(notifications.type, 'mail.paused'))
    expect(told.map((n) => n.recipientId)).toEqual([w.owner])
    expect((await w.db.select().from(auditLog).where(eq(auditLog.action, 'mail.paused'))).length).toBe(1)

    // 止まっている間は、何度回しても送らない。
    await w.deliver(NOW + 60_000)
    expect(w.mail.sent).toEqual([])

    // 管理者でない人は戻せない。管理者は状態を見て、戻せる。
    const status = await w.call(`/api/mail/status?orgId=${w.org}`, {}, w.owner)
    expect(await status.json()).toMatchObject({
      mode: 'cloudflare',
      paused: { reason: 'account_suspended' },
      canResume: true,
    })
    const post = (as: string) =>
      w.call('/api/mail/resume', { method: 'POST', body: JSON.stringify({ orgId: w.org }) }, as)
    expect((await post(w.reader)).status).toBe(403)
    expect((await w.call(`/api/mail/status?orgId=${w.org}`, {}, w.reader)).status).toBe(403)
    expect(await (await post(w.owner)).json()).toEqual({ resumed: true })
    await w.deliver(NOW + 120_000)
    expect(w.mail.sent.length).toBe(2)
  })

  test('on the cloud entry, an org admin cannot resume the shared sending account', async () => {
    const w = await world()
    ;(w.env as { LOGIN_PROVIDER: string }).LOGIN_PROVIDER = 'cloud-slot'
    await w.db
      .insert(mailState)
      .values({ key: 'sending', pausedReason: 'account_suspended', pausedAt: NOW, updatedAt: NOW })
    const res = await w.call('/api/mail/resume', { method: 'POST', body: JSON.stringify({ orgId: w.org }) }, w.owner)
    expect(res.status).toBe(403)
    expect((await w.db.select().from(mailState))[0]?.pausedReason).toBe('account_suspended')
  })

  test('only the admin of the deployment org can resume; an admin of another org cannot', async () => {
    const w = await world()
    await w.db
      .insert(mailState)
      .values({ key: 'sending', pausedReason: 'account_suspended', pausedAt: NOW, updatedAt: NOW })
    const team = await seedOrg(w.db, { kind: 'team' })
    const boss = await seedUser(w.db)
    await seedMember(w.db, team, boss, 'owner')
    const res = await w.call('/api/mail/resume', { method: 'POST', body: JSON.stringify({ orgId: team }) }, boss)
    expect(res.status).toBe(403)
    expect(await (await w.call(`/api/mail/status?orgId=${team}`, {}, boss)).json()).toMatchObject({ canResume: false })
    expect((await w.db.select().from(mailState))[0]?.pausedReason).toBe('account_suspended')
  })

  test('sender domain not set up: same as suspended (nothing can be sent until fixed)', async () => {
    const w = await world()
    await w.notify()
    w.mail.failWith('E_SENDER_DOMAIN_NOT_CONFIGURED')
    expect(await w.deliver()).toMatchObject({ stopped: 'sender_not_ready' })
    expect((await w.db.select().from(mailState))[0]?.pausedReason).toBe('sender_not_ready')
  })

  test('temporary failures are tried 3 times with growing gaps; a permanent one stops at once', async () => {
    const w = await world()
    await w.notify()
    w.mail.failWith('E_INTERNAL_SERVER_ERROR', 'E_INTERNAL_SERVER_ERROR', 'E_INTERNAL_SERVER_ERROR')
    await w.deliver()
    let [row] = await w.rows()
    expect(row).toMatchObject({ status: 'pending', attempts: 1, nextAttemptAt: NOW + (DELIVER.backoffMs[0] as number) })
    await w.deliver(row?.nextAttemptAt)
    ;[row] = await w.rows()
    expect(row).toMatchObject({ status: 'pending', attempts: 2 })
    await w.deliver(row?.nextAttemptAt)
    ;[row] = await w.rows()
    expect(row).toMatchObject({ status: 'failed', attempts: 3, lastError: 'E_INTERNAL_SERVER_ERROR' })
    expect(w.mail.sent).toEqual([])

    const p = await world()
    await p.notify()
    p.mail.failWith('E_RECIPIENT_PLAN_RESTRICTED')
    await p.deliver()
    expect((await p.rows())[0]).toMatchObject({
      status: 'failed',
      attempts: 0,
      lastError: 'E_RECIPIENT_PLAN_RESTRICTED',
    })
  })

  test('an error with no code (lost connection) is not sent again', async () => {
    const w = await world()
    await w.notify()
    w.mail.failWith(new Error('network lost'))
    await w.deliver()
    expect((await w.rows())[0]).toMatchObject({ status: 'failed', lastError: 'E_UNKNOWN_OUTCOME' })
    await w.deliver(NOW + DAY_MS)
    expect(w.mail.sent).toEqual([])
  })

  test('after a long stop, notices older than 24 hours are not sent (invitations still are)', async () => {
    const w = await world()
    await w.notify()
    await w.invite()
    await w.db
      .insert(mailState)
      .values({ key: 'sending', pausedReason: 'account_suspended', pausedAt: NOW, updatedAt: NOW })
    await w.deliver(NOW + 60_000)
    expect(w.mail.sent).toEqual([])
    await w.call('/api/mail/resume', { method: 'POST', body: JSON.stringify({ orgId: w.org }) }, w.owner)
    await w.deliver(NOW + 2 * DAY_MS)
    expect(w.mail.sent.map((m) => m.to)).toEqual(['new.person@example.org'])
    expect((await w.rows()).find((r) => r.purpose === 'notify')).toMatchObject({
      status: 'skipped',
      lastError: 'stale',
    })
  })

  test('error codes from the docs map to the three handlings; odd codes are not trusted', () => {
    expect(classifySendError(Object.assign(new Error(), { code: 'E_DAILY_LIMIT_EXCEEDED' })).kind).toBe('daily_limit')
    expect(classifySendError(Object.assign(new Error(), { code: 'E_RECIPIENT_SUPPRESSED' })).kind).toBe('suppressed')
    expect(classifySendError(Object.assign(new Error(), { code: 'E_ACCOUNT_SUSPENDED' })).kind).toBe(
      'account_suspended',
    )
    expect(classifySendError(Object.assign(new Error(), { code: 'E_SOMETHING_NEW' })).kind).toBe('transient')
    expect(classifySendError(Object.assign(new Error(), { code: 'x\ny' })).code).toBe('E_UNKNOWN')
    expect(classifySendError(new TypeError('bad')).kind).toBe('permanent')
    // code の無い例外（接続が切れたなど）は、届いたかが分からないので送り直さない（レビュー1）。
    expect(classifySendError(new Error('network lost'))).toEqual({ kind: 'permanent', code: 'E_UNKNOWN_OUTCOME' })
  })
})

describe('mail_outbox language columns (drizzle/0017_mail_locale.sql)', () => {
  test('a row waiting to send from before the migration (old column only) is sent in its language', async () => {
    const w = await world()
    await w.notify()
    // 前の版のコードが入れた形: 新しい列は空、古い列だけ。
    await w.db.update(mailOutbox).set({ locale: 'ja', localeV2: null })
    await w.deliver()
    expect((w.mail.sent[0] as Sent).subject).toBe('Owner Person さんが「Secret plan」であなたをメンションしました')
  })

  test('beta languages are kept in the new column; the old column stays ja/en (the old code can still send)', async () => {
    const w = await world()
    await w.notify({ locale: 'pt-BR' })
    await w.invite({ locale: 'ja' })
    const rows = await w.rows()
    expect(rows.map((r) => [r.locale, r.localeV2]).sort()).toEqual([
      ['en', 'pt-BR'],
      ['ja', 'ja'],
    ])
    await w.deliver()
    expect(w.mail.sent.map((m) => m.subject).sort()).toEqual([
      'Owner Person mencionou você em “Secret plan”',
      'Owner Person さんが文書を共有しました',
    ])
    // 招待（日本語）には英語の1行。
    expect(w.mail.sent.find((m) => m.subject.includes('共有'))?.text).toContain(
      'Owner Person shared a document with you.',
    )
  })

  test('the old CHECK still refuses anything but ja/en in the old column; the new column has no CHECK', async () => {
    const w = await world()
    await w.notify()
    await expect(
      Promise.resolve().then(() =>
        w.db
          .update(mailOutbox)
          .set({ locale: 'fr' as 'en' })
          .run(),
      ),
    ).rejects.toThrow()
    await w.db.update(mailOutbox).set({ localeV2: 'not-a-language' })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await w.deliver()
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
    expect((w.mail.sent[0] as Sent).subject).toBe('Owner Person mentioned you in "Secret plan"')
  })
})

describe('the unsubscribe link: works without login, cannot change anyone else', () => {
  test('GET shows a page and changes nothing; POST stops this kind; the next notice is not queued', async () => {
    const w = await world()
    await w.notify()
    await w.deliver()
    const path = unsubscribePath(w.mail.sent[0] as Sent)
    const page = await w.call(path)
    expect(page.status).toBe(200)
    expect(page.headers.get('Cache-Control')).toBe('no-store')
    expect(await page.text()).toContain('name="scope" value="category"')
    expect(await w.db.select().from(mailBlocks)).toEqual([])

    const res = await w.call(path, { method: 'POST', body: new URLSearchParams({ scope: 'category' }) })
    expect(res.status).toBe(200)
    const blocks = await w.db.select().from(mailBlocks)
    expect(blocks.map((b) => [b.recipientKey, b.scope, b.reason])).toEqual([
      [`u:${w.reader}`, 'category:mention', 'unsubscribed'],
    ])
    expect(await w.notify({ now: NOW + 1 })).toEqual({ status: 'refused', reason: 'blocked' })
    // ほかの種類は止めていない。
    expect((await w.notify({ template: 'notify.reply', now: NOW + 1 })).status).toBe('queued')
  })

  test('the page is in the mail language only, with <html lang>; the mark changes only the display (M5)', async () => {
    const w = await world()
    await w.notify({ locale: 'de' })
    await w.deliver()
    const path = unsubscribePath(w.mail.sent[0] as Sent)
    expect(path).toContain('&l=de')
    const html = await (await w.call(path)).text()
    expect(html).toContain('<html lang="de">')
    expect(html).toContain('Diese Art von Benachrichtigung abbestellen')
    expect(html).toContain('&amp;l=de')
    // 日本語と英語を並べない。
    expect(html).not.toContain('この種類の知らせを止める')
    expect(html).not.toContain('Stop this kind of notification')
    // 印を変えても、表示の言語だけが変わる。知らない印・無い印は英語。
    for (const [mark, lang, label] of [
      ['ja', 'ja', 'この種類の知らせを止める'],
      ['xx', 'en', 'Stop this kind of notification'],
      ['%3Cscript%3E', 'en', 'Stop this kind of notification'],
    ] as const) {
      const other = await (await w.call(path.replace('&l=de', `&l=${mark}`))).text()
      expect(other).toContain(`<html lang="${lang}">`)
      expect(other).toContain(label)
      expect(other).not.toContain('<script>')
    }
    const noMark = await (await w.call(path.replace('&l=de', ''))).text()
    expect(noMark).toContain('<html lang="en">')
    const done = await w.call(path, { method: 'POST', body: new URLSearchParams({ scope: 'category' }) })
    expect(await done.text()).toContain('Ihre Auswahl wurde gespeichert: Diese Art von Benachrichtigung abbestellen.')
    // 使えないリンクも、その言語で。
    const bad = await w.call('/mail/unsubscribe?m=x&t=y&l=ko')
    expect(bad.status).toBe(404)
    expect(await bad.text()).toContain('이 링크는 사용할 수 없습니다')
  })

  test('"stop all" from a notice also stops invitations to the same address', async () => {
    const w = await world()
    await w.notify()
    await w.deliver()
    const path = unsubscribePath(w.mail.sent[0] as Sent)
    expect((await w.call(path, { method: 'POST', body: new URLSearchParams({ scope: 'all' }) })).status).toBe(200)
    expect(await w.notify({ template: 'notify.reply', now: NOW + 1 })).toEqual({ status: 'refused', reason: 'blocked' })
    expect(await w.invite({ to: { email: 'Reader@example.com' }, now: NOW + 1 })).toEqual({
      status: 'refused',
      reason: 'blocked',
    })
  })

  test('one-click (RFC 8058) from the mail provider works without a cookie or an origin', async () => {
    const w = await world()
    await w.invite()
    await w.deliver()
    const path = unsubscribePath(w.mail.sent[0] as Sent)
    const res = await w.call(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    })
    expect(res.status).toBe(200)
    const [block] = await w.db.select().from(mailBlocks)
    expect(block?.scope).toBe(`from:${w.owner}`)
    expect(block?.recipientKey).toMatch(/^e:[0-9a-f]{64}$/)
    expect(await w.invite({ now: NOW + 1 })).toEqual({ status: 'refused', reason: 'blocked' })
    // 別の人からの招待は止めていない。
    const other = await seedUser(w.db, { name: 'Other' })
    await seedMember(w.db, w.org, other, 'member')
    expect(
      (
        await w.invite({
          actorUserId: other,
          check: { userId: w.owner, artifactAction: 'artifact.read' },
          now: NOW + 1,
        })
      ).status,
    ).toBe('queued')
  })

  test('a forged, changed or swapped token does nothing; a token only acts on its own row', async () => {
    const w = await world()
    await w.notify()
    await w.notify({ template: 'notify.reply' })
    await w.deliver()
    const [a, b] = w.mail.sent as [Sent, Sent]
    const pa = new URL(`${ORIGIN}${unsubscribePath(a)}`)
    const pb = new URL(`${ORIGIN}${unsubscribePath(b)}`)
    const tries = [
      `/mail/unsubscribe?m=${pa.searchParams.get('m')}&t=${pb.searchParams.get('t')}`,
      `/mail/unsubscribe?m=${pa.searchParams.get('m')}&t=${'A'.repeat(43)}`,
      `/mail/unsubscribe?m=${crypto.randomUUID()}&t=${pa.searchParams.get('t')}`,
      `/mail/unsubscribe?m=${pa.searchParams.get('m')}`,
      `/mail/unsubscribe?m=${pa.searchParams.get('m')}&t=${pa.searchParams.get('t')}x`,
    ]
    for (const path of tries) {
      const res = await w.call(path, { method: 'POST', body: new URLSearchParams({ scope: 'all' }) })
      expect(res.status).toBe(404)
    }
    expect(await w.db.select().from(mailBlocks)).toEqual([])
    // 行に合わない範囲（通知の行で「この人からの招待」）は、断る。
    const wrong = await w.call(`${pa.pathname}${pa.search}`, {
      method: 'POST',
      body: new URLSearchParams({ scope: 'from' }),
    })
    expect(wrong.status).toBe(400)
    // 表には、印そのものは無い。
    const rows = await w.rows()
    expect(JSON.stringify(rows)).not.toContain(pa.searchParams.get('t') as string)
  })

  test('the pages are not cached, not indexed, and do not send the token as a referrer (real app)', async () => {
    const w = await world()
    await w.notify()
    await w.deliver()
    const path = unsubscribePath(w.mail.sent[0] as Sent)
    const env = { ...w.env, DB: undefined }
    // 本物のアプリの安全のヘッダー（D1 を引く前に答える、壊れた印で確かめる）。
    const res = await realApp.request(`${ORIGIN}/mail/unsubscribe?m=x&t=y`, {}, env as unknown as AppEnv['Bindings'])
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(res.status).toBe(404)
    expect(path).toContain('/mail/unsubscribe?m=')
  })
})

describe('clean-up', () => {
  test('the recipient address is cleared 30 days after sending and the row goes after 180 days', async () => {
    const w = await world()
    await w.invite()
    await w.deliver()
    expect((await w.rows())[0]?.recipientEmail).toBe('new.person@example.org')
    await purgeMail(w.db, NOW + MAIL_LIMITS.keepEmailDays * DAY_MS - 1)
    expect((await w.rows())[0]?.recipientEmail).toBe('new.person@example.org')
    await purgeMail(w.db, NOW + MAIL_LIMITS.keepEmailDays * DAY_MS + 1)
    expect((await w.rows())[0]?.recipientEmail).toBeNull()
    await purgeMail(w.db, NOW + MAIL_LIMITS.keepRowDays * DAY_MS + 1)
    expect(await w.rows()).toEqual([])
  })

  test('the job does not touch pending rows or "unsubscribed" (forever) blocks', async () => {
    const w = await world()
    await w.notify()
    await w.db
      .insert(mailBlocks)
      .values({ recipientKey: `u:${w.outsider}`, scope: 'all', reason: 'unsubscribed', createdAt: NOW })
    await purgeMail(w.db, NOW + 400 * DAY_MS)
    expect((await w.rows()).length).toBe(1)
    expect(
      (
        await w.db
          .select()
          .from(mailBlocks)
          .where(and(eq(mailBlocks.scope, 'all')))
      ).length,
    ).toBe(1)
  })
})
