// メールの口（TM-1。SPEC v08 6.1）。
//
// 1. 止めるリンク（ログインなし）: `/mail/unsubscribe?m=<行の ID>&t=<印>&l=<言語>`
//    - ページは、メールの言語で1つだけ出す（SPEC_i18n_v01 4.5 M5）。`l` は表示の言語にしか使わない（10 の言語の
//      ほかと、無いときは英語）。`<html lang>` も合わせる。止める範囲・権限には関わらない。
//    - GET は、確かめのページだけを返す（押すまで止めない。メールの安全の確かめの仕組みが、リンクを先に開くため）。
//    - POST で止める。ページのボタンからと、メールの仕組みの「ワンクリック」（RFC 8058。本文
//      `List-Unsubscribe=One-Click`）の両方。
//    - **印は、その1通の行の SHA-256 と照らす**（でたらめな 32 バイト。表には SHA-256 だけ）。止められるのは、その
//      行の宛先の設定だけ（ほかの人の設定は、印を持たないので変えられない）。範囲は、その行に合うものだけ
//      （通知: その種類か全部。招待: その人からの招待か全部）。
//    - 印の付いた URL を外に漏らさない（`Referrer-Policy: no-referrer`。middleware/security-headers.ts）。覚えさせない
//      （`no-store`）。検索に載せない。回数の制限は `RL_PUBLIC`（接続元の IP ごと。束ねが無ければ 503）。
//    - 行が片づけで消えた後（180 日）は、使えない（設定の画面で止められる、と出す）。
// 2. 管理者の口（ログインの後ろ）:
//    - `GET /api/mail/status?orgId=` … メールの状態（none・cloudflare・使えない、止めているか、翌日まで待つか、数）。
//    - `POST /api/mail/resume` … 止めたのを戻す。**セルフホスト（Access）の配置の組織（`instance`）の管理者だけ**（クラウド版では、送る
//      アカウントは運営のもので、1つの組織の管理者が全体を戻せてはいけない。運営の画面（TK-4）で戻す）。

import { API_STATUS, apiError } from '@app/shared'
import { and, count, eq, gt, sql } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { authorizeOrg, denyResponse } from '../authz'
import { actorOf } from '../db/actor'
import { sha256Hex } from '../db/hash'
import { auditLog, mailBlocks, mailOutbox, mailState, orgs } from '../db/schema'
import { mailMode } from '../mail/config'
import { emailKey, readMailState, userKey } from '../mail/outbox'
import { type MailLocale, fillText, pageLocaleOf } from '../mail/locale'
import { MAIL_TEXTS, type MailTexts } from '../mail/locales'
import { escapeHtml } from '../mail/templates'
import { writeFreeze } from '../middleware/write-freeze'
import type { AppEnv } from '../types'

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TOKEN = /^[A-Za-z0-9_-]{43}$/

type Scope = 'category' | 'from' | 'all'

const PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Type': 'text/html; charset=utf-8',
} as const

/** ページの言語（リンクの `l`）。 */
const localeOf = (c: Context<AppEnv>): MailLocale => pageLocaleOf(c.req.query('l'))
const textsOf = (c: Context<AppEnv>): MailTexts => MAIL_TEXTS[localeOf(c)]

function page(c: Context<AppEnv>, status: 200 | 400 | 404 | 503, bodyHtml: string) {
  const locale = localeOf(c)
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>${escapeHtml(MAIL_TEXTS[locale]['page.title'])}</title></head>
<body style="margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Hiragino Sans','PingFang SC','Microsoft YaHei','Malgun Gothic','Noto Sans JP','Noto Sans',sans-serif;background:Canvas;color:CanvasText;">
<main style="max-width:520px;margin:0 auto;padding:64px 24px;line-height:1.6;">${bodyHtml}</main></body></html>`
  return c.body(html, status, PAGE_HEADERS)
}

const BTN =
  'display:block;width:100%;margin:0 0 12px;padding:14px 20px;border:0;border-radius:999px;font-size:16px;font-weight:600;cursor:pointer;'
const PRIMARY = `${BTN}background:#0d0d0d;color:#ffffff;`
const SECONDARY = `${BTN}background:#f0f0f0;color:#0d0d0d;`

const unusable = (c: Context<AppEnv>) => {
  const w = textsOf(c)
  return page(
    c,
    404,
    `<h1 style="font-size:22px;">${escapeHtml(w['page.unusable.heading'])}</h1><p>${escapeHtml(w['page.unusable.body'])}</p>`,
  )
}
const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`

/** 回数の制限（公開リンクと同じ束ね・同じ数え方）。束ねが無い・確かめられないときは、通さない。 */
const limit = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = c.env.RL_PUBLIC
  if (!limiter) return page(c, 503, paragraph(textsOf(c)['page.tryLater']))
  let success: boolean
  try {
    ;({ success } = await limiter.limit({ key: `public:${c.req.header('CF-Connecting-IP') ?? 'unknown'}` }))
  } catch {
    return page(c, 503, paragraph(textsOf(c)['page.tryLater']))
  }
  if (!success) return page(c, 503, paragraph(textsOf(c)['page.tooMany']))
  await next()
})

/** 印を照らして、その行を返す。合わなければ null（無い・違う・消えた、を区別しない）。 */
async function rowFor(c: Context<AppEnv>) {
  const id = c.req.query('m') ?? ''
  const token = c.req.query('t') ?? ''
  if (!ID.test(id) || !TOKEN.test(token)) return null
  const db = c.get('db')
  const [row] = await db
    .select({
      id: mailOutbox.id,
      purpose: mailOutbox.purpose,
      category: mailOutbox.category,
      recipientUserId: mailOutbox.recipientUserId,
      recipientEmailHash: mailOutbox.recipientEmailHash,
      actorUserId: mailOutbox.actorUserId,
      unsubscribeHash: mailOutbox.unsubscribeHash,
    })
    .from(mailOutbox)
    .where(eq(mailOutbox.id, id))
    .limit(1)
  if (!row?.unsubscribeHash) return null
  const hash = await sha256Hex(token)
  // 長さの同じ16進どうしを、時間の差が出ない形で比べる。
  let diff = 0
  for (let i = 0; i < 64; i++) diff |= hash.charCodeAt(i) ^ row.unsubscribeHash.charCodeAt(i)
  return diff === 0 ? row : null
}

type UnsubRow = NonNullable<Awaited<ReturnType<typeof rowFor>>>

function scopesFor(row: UnsubRow): Scope[] {
  if (row.purpose === 'invite') return row.actorUserId ? ['from', 'all'] : ['all']
  return ['category', 'all']
}

const LABEL = {
  category: 'page.stop.category',
  from: 'page.stop.from',
  all: 'page.stop.all',
} as const satisfies Record<Scope, keyof MailTexts>

export const mailPages = new Hono<AppEnv>()

mailPages.get('/unsubscribe', limit, async (c) => {
  const row = await rowFor(c)
  if (!row) return unusable(c)
  const w = textsOf(c)
  const action = `/mail/unsubscribe?m=${encodeURIComponent(c.req.query('m') ?? '')}&t=${encodeURIComponent(c.req.query('t') ?? '')}&l=${encodeURIComponent(localeOf(c))}`
  const buttons = scopesFor(row)
    .map(
      (scope, i) =>
        `<button type="submit" name="scope" value="${scope}" style="${i === 0 ? PRIMARY : SECONDARY}">${escapeHtml(w[LABEL[scope]])}</button>`,
    )
    .join('')
  return page(
    c,
    200,
    `<h1 style="font-size:22px;margin:0 0 12px;">${escapeHtml(w['page.heading'])}</h1><p style="margin:0 0 32px;">${escapeHtml(w['page.choose'])}</p>
<form method="post" action="${escapeHtml(action)}">${buttons}</form>`,
  )
})

mailPages.post('/unsubscribe', writeFreeze, limit, async (c) => {
  const row = await rowFor(c)
  if (!row) return unusable(c)
  let asked: string | null = null
  try {
    const form = await c.req.parseBody()
    if (form['List-Unsubscribe'] === 'One-Click') asked = row.purpose === 'invite' ? 'from' : 'category'
    else if (typeof form.scope === 'string') asked = form.scope
  } catch {
    asked = null
  }
  const allowed = scopesFor(row)
  const scope = (allowed as string[]).includes(asked ?? '') ? (asked as Scope) : null
  if (!scope) return page(c, 400, paragraph(textsOf(c)['page.badChoice']))

  // 止める相手: 利用者あては、その人（メールを変えても効く）。招待は、メールあて。
  // 「すべて」は、その住所あて（招待）にも効かせる（利用者あての行の SHA-256 は、入れた時のその人のメール）。
  const keys = row.recipientUserId ? [userKey(row.recipientUserId)] : [emailKey(row.recipientEmailHash)]
  if (scope === 'all' && row.recipientUserId) keys.push(emailKey(row.recipientEmailHash))
  const stored = scope === 'all' ? 'all' : scope === 'category' ? `category:${row.category}` : `from:${row.actorUserId}`
  const now = Date.now()
  await c
    .get('db')
    .insert(mailBlocks)
    .values(
      keys.map((key) => ({
        recipientKey: key,
        scope: stored,
        reason: 'unsubscribed' as const,
        createdAt: now,
        expiresAt: null,
      })),
    )
    .onConflictDoUpdate({
      target: [mailBlocks.recipientKey, mailBlocks.scope],
      set: { reason: 'unsubscribed', expiresAt: null },
    })
  const w = textsOf(c)
  return page(
    c,
    200,
    `<h1 style="font-size:22px;">${escapeHtml(w['page.done.heading'])}</h1>${paragraph(fillText(w['page.done.body'], { choice: w[LABEL[scope]] }))}`,
  )
})

// ---------------------------------------------------------------------------------------------
// 管理者の口
// ---------------------------------------------------------------------------------------------

export const mailAdmin = new Hono<AppEnv>()

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

mailAdmin.get('/mail/status', async (c) => {
  const orgId = c.req.query('orgId') ?? ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) return notFound(c)
  const db = c.get('db')
  const now = Date.now()
  const decision = await authorizeOrg(db, c.get('person'), orgId, 'org.settings.manage', now)
  if (!decision.ok) {
    const { status, body } = denyResponse(decision)
    return c.json(body, status)
  }
  const state = await readMailState(db)
  const [org] = await db.select({ kind: orgs.kind }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
  const counted = await db
    .select({ status: mailOutbox.status, n: count() })
    .from(mailOutbox)
    .where(and(eq(mailOutbox.orgId, orgId), gt(mailOutbox.createdAt, now - 24 * 60 * 60 * 1000)))
    .groupBy(mailOutbox.status)
  const counts = Object.fromEntries(counted.map((r) => [r.status, r.n]))
  return c.json(
    {
      mode: mailMode(c.env),
      paused: state?.pausedReason ? { reason: state.pausedReason, code: state.pausedError, at: state.pausedAt } : null,
      holdUntil: state?.holdUntil && state.holdUntil > now ? state.holdUntil : null,
      canResume: Boolean(state?.pausedReason) && c.env.LOGIN_PROVIDER === 'access' && org?.kind === 'instance',
      last24h: counts,
    },
    200,
    { 'Cache-Control': 'no-store' },
  )
})

mailAdmin.post('/mail/resume', async (c) => {
  let orgId = ''
  try {
    const body = (await c.req.json()) as { orgId?: unknown }
    orgId = typeof body.orgId === 'string' ? body.orgId : ''
  } catch {
    orgId = ''
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId)) return notFound(c)
  const db = c.get('db')
  const person = c.get('person')
  const now = Date.now()
  const decision = await authorizeOrg(db, person, orgId, 'org.settings.manage', now)
  if (!decision.ok) {
    const { status, body } = denyResponse(decision)
    return c.json(body, status)
  }
  // 止めているのは配置の全体。戻せるのは、セルフホストの配置そのものの組織（`instance`）の管理者だけ（レビュー1）。
  // クラウド版（Access 以外）と、ほかの組織の管理者は戻せない。
  const [org] = await db.select({ kind: orgs.kind }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
  if (c.env.LOGIN_PROVIDER !== 'access' || org?.kind !== 'instance')
    return c.json(
      apiError('forbidden', 'Mail sending is resumed by the administrator of the whole deployment.', 'Ask them.'),
      API_STATUS.forbidden,
    )
  const resumed = await db
    .update(mailState)
    .set({ pausedReason: null, pausedError: null, pausedAt: null, updatedAt: now })
    .where(and(eq(mailState.key, 'sending'), sql`${mailState.pausedReason} IS NOT NULL`))
    .returning({ key: mailState.key })
  if (resumed.length > 0) {
    await db.insert(auditLog).values({
      id: crypto.randomUUID(),
      orgId,
      ...actorOf(person),
      action: 'mail.resumed',
      targetType: 'mail',
      targetId: 'sending',
      createdAt: now,
    })
  }
  return c.json({ resumed: resumed.length > 0 }, 200, { 'Cache-Control': 'no-store' })
})
