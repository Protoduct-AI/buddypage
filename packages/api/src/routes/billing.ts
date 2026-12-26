// 課金の口（TK-3。SPEC v08 の 7.3）。中身は差し込み口（クラウド版の `billing`。slots.ts の BillingSlot）が持つ。
// 差し込みが無い配置（OSS 版）では、どの口も 404（定期実行も何もしない。cron/billing-sync.ts）。
//
// 経路:
//   GET  /api/org/billing[?orgId=]            契約の要約（管理者。人だけ）。`canManage` は owner のときだけ true。
//                                             `assigned` が true なら運営がプランを割り当てた組織（申し込みは 409 `plan_assigned`）
//   POST /api/org/billing/checkout            申し込みの画面の URL（owner。人だけ。本文 { orgId?, plan, locale? }）
//   POST /api/org/billing/portal              請求の画面の URL（owner。人だけ。本文 { orgId?, locale? }）
//   POST /billing/webhook                     外からの知らせ（ログインなし。署名を差し込みの側が確かめる）
//
// 決まり:
// - 申し込み・請求の画面へ送るのは、その組織の owner の人（セッション）だけ。エージェント（API キー・OAuth）は通さない
//   （`org.settings.manage` は人だけの操作。その上で owner を見る）。
// - 要求から受け取るのは、組織の ID とプランの名前と画面の言語だけ。外の ID・帰り道の URL は受け取らない（本文に
//   余分な項目があれば 422 で断る。すり替えの道を作らない）。言語は一覧の 10 個のどれかだけを渡す（知らない言語は
//   渡さない＝外の画面がブラウザーの言語で出す。文字列でないものは 422。SPEC_i18n_v01 の A9）。
// - 差し込みの答えの URL は、https のものだけを返す（ほかは 503）。
// - 知らせの口は、本文を 256 KiB まで読む。答えは差し込みが決めた 200・400・500・503 だけ（本文に理由を入れない）。

import { API_STATUS, apiError, isLocale } from '@app/shared'
import { sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { type AccessDecision, authorizeOrg, denyResponse } from '../authz'
import { memberCountSql } from '../lib/limits'
import { writeLimit } from '../lib/write-limit'
import { type BillingRedirect, type BillingSlot, type BillingSummary, billingSlot } from '../slots'
import type { AppEnv } from '../types'
import { pickOrgId } from './org'

type Ctx = Context<AppEnv>

/** 画面の口の本文の上限（組織の ID とプランの名前だけ）。 */
const MAX_BODY_BYTES = 2 * 1024
/** 知らせの本文の上限（外の知らせは数 KiB。余裕を持たせる）。 */
export const MAX_NOTICE_BYTES = 256 * 1024

const noStore = { 'Cache-Control': 'no-store' } as const

const notFound = (c: Ctx) => c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const refuse = (c: Ctx, decision: Exclude<AccessDecision, { ok: true }>) => {
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

const ownerOnly = (c: Ctx) =>
  c.json(
    apiError('owner_required', 'Only an owner of the organization can manage its subscription.', 'Ask an owner.'),
    API_STATUS.forbidden,
  )

const unavailable = (c: Ctx) =>
  c.json(
    apiError('billing_unavailable', 'Billing is not available right now.', 'Try again later.'),
    API_STATUS.unavailable,
  )

const REFUSALS: Record<
  Exclude<BillingRedirect, { ok: true }>['code'],
  { status: 400 | 404 | 409 | 503; message: string; fix: string }
> = {
  not_configured: { status: 503, message: 'Billing is not set up on this server.', fix: 'Ask the operator.' },
  unavailable: { status: 503, message: 'Billing is not available right now.', fix: 'Try again later.' },
  invalid_plan: { status: 400, message: 'That plan cannot be chosen.', fix: 'Choose one of the listed plans.' },
  already_subscribed: {
    status: 409,
    message: 'This organization already has a subscription.',
    fix: 'Open the billing page to change or cancel it.',
  },
  plan_assigned: {
    status: 409,
    message: 'The plan of this organization was assigned by the operator; there is nothing to pay.',
    fix: 'Do not subscribe. To change the plan, ask the operator.',
  },
  no_account: {
    status: 404,
    message: 'There is no billing account for this organization yet.',
    fix: 'Subscribe first.',
  },
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 差し込みの答えの URL を確かめる（https で、資格情報の部分が無いもの）。 */
export function safeRedirect(url: unknown): string | null {
  if (typeof url !== 'string' || url.length > 4096) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null
    return parsed.toString()
  } catch {
    return null
  }
}

const str = (v: unknown, max = 64): string | null => (typeof v === 'string' && v.length <= max ? v : null)

/** 差し込みの要約を、決まった形に直す（知らない項目は落とす）。 */
export function cleanSummary(raw: unknown): BillingSummary | null {
  if (!isRecord(raw) || typeof raw.configured !== 'boolean') return null
  const plans = Array.isArray(raw.plans)
    ? raw.plans.filter((p): p is string => typeof p === 'string' && p.length <= 32)
    : []
  const periodEnd = typeof raw.periodEnd === 'number' && Number.isFinite(raw.periodEnd) ? raw.periodEnd : null
  return {
    configured: raw.configured,
    plan: str(raw.plan, 32),
    status: str(raw.status, 32),
    cancelAtPeriodEnd: raw.cancelAtPeriodEnd === true,
    periodEnd,
    hasAccount: raw.hasAccount === true,
    plans: plans.slice(0, 8),
    assigned: raw.assigned === true,
  }
}

/** 本文を読む（JSON の物で、決まった項目だけ）。だめなら null。 */
async function readBody(c: Ctx, allowed: readonly string[]): Promise<Record<string, unknown> | null> {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return null
  }
  if (!isRecord(body)) return null
  for (const key of Object.keys(body)) if (!allowed.includes(key)) return null
  return body
}

const badBody = (c: Ctx) =>
  c.json(
    apiError(
      'invalid_body',
      'The request body is not what this address expects.',
      'Send only { orgId?, plan, locale? }.',
    ),
    API_STATUS.unprocessable,
  )

/**
 * 席の数（組織のメンバー以上の人。外した人とゲストは数えない）。数え方はプランの上限と同じ `memberCountSql`
 * （メンバーの表を直に読む所を増やさない。TX-1b の見張り）。
 */
async function countSeats(db: DrizzleD1Database, orgId: string): Promise<number> {
  const rows = await db.all<{ n: number }>(sql`SELECT ${memberCountSql(orgId)} AS n`)
  return Math.max(1, Number(rows[0]?.n ?? 1))
}

export interface BillingRouteDeps {
  slot(): BillingSlot | null
  now(): number
}

const DEPS: BillingRouteDeps = { slot: billingSlot, now: () => Date.now() }

/** `/api` の下の口（ログインの門の後ろ）。 */
export function createBillingRoutes(deps: BillingRouteDeps = DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json(apiError('too_large', 'The request is too large.', 'Send only the fields needed.'), 413),
  })

  /** 組織を選び、管理者（人）かを確かめる。`owner` は owner のとき true。 */
  const gate = async (c: Ctx, asked: string | undefined) => {
    const db = c.get('db')
    const person = c.get('person')
    const orgId = await pickOrgId(db, person, asked)
    if (orgId === null) return { res: notFound(c) } as const
    const decision = await authorizeOrg(db, person, orgId, 'org.settings.manage', deps.now())
    if (!decision.ok) return { res: refuse(c, decision) } as const
    return { orgId, owner: decision.orgRole === 'owner' && person.via === 'session' } as const
  }

  app.get('/org/billing', async (c) => {
    const slot = deps.slot()
    if (!slot) return notFound(c)
    const g = await gate(c, c.req.query('orgId'))
    if ('res' in g) return g.res
    let summary: BillingSummary | null
    try {
      summary = cleanSummary(await slot.summary({ env: c.env as never, db: c.get('db'), orgId: g.orgId }))
    } catch (err) {
      console.error('billing summary failed:', err instanceof Error ? err.name : typeof err)
      return unavailable(c)
    }
    if (!summary) return unavailable(c)
    return c.json({ ...summary, canManage: g.owner && summary.configured }, 200, noStore)
  })

  const redirect = (kind: 'checkout' | 'portal') => async (c: Ctx) => {
    const slot = deps.slot()
    if (!slot) return notFound(c)
    const body = await readBody(c, kind === 'checkout' ? ['orgId', 'plan', 'locale'] : ['orgId', 'locale'])
    if (body === null) return badBody(c)
    if (body.orgId !== undefined && typeof body.orgId !== 'string') return badBody(c)
    if (body.locale !== undefined && str(body.locale, 16) === null) return badBody(c)
    const locale = isLocale(body.locale) ? body.locale : undefined
    const g = await gate(c, body.orgId as string | undefined)
    if ('res' in g) return g.res
    if (!g.owner) return ownerOnly(c)
    const db = c.get('db')
    let answer: BillingRedirect
    try {
      if (kind === 'checkout') {
        const plan = str(body.plan, 32)
        if (plan === null) return badBody(c)
        answer = await slot.checkout({
          env: c.env as never,
          db,
          orgId: g.orgId,
          plan,
          seats: await countSeats(db, g.orgId),
          ...(locale ? { locale } : {}),
          now: deps.now(),
        })
      } else {
        answer = await slot.portal({
          env: c.env as never,
          db,
          orgId: g.orgId,
          ...(locale ? { locale } : {}),
          now: deps.now(),
        })
      }
    } catch (err) {
      console.error(`billing ${kind} failed:`, err instanceof Error ? err.name : typeof err)
      return unavailable(c)
    }
    if (!answer.ok) {
      // 知らない印（`toString` のような物の持ち物の名前も）は、503 `unavailable` にする。
      const code = typeof answer.code === 'string' && Object.hasOwn(REFUSALS, answer.code) ? answer.code : 'unavailable'
      const r = REFUSALS[code]
      return c.json(apiError(code, r.message, r.fix), r.status)
    }
    const url = safeRedirect(answer.url)
    if (!url) return unavailable(c)
    return c.json({ url }, 200, noStore)
  }

  app.post('/org/billing/checkout', limitBody, writeLimit, redirect('checkout'))
  app.post('/org/billing/portal', limitBody, writeLimit, redirect('portal'))
  return app
}

/** `/billing` の下の口（ログインの門の外。app.ts が書き込み止めと D1 を付ける）。 */
export function createBillingNotices(deps: BillingRouteDeps = DEPS): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const limitBody = bodyLimit({
    maxSize: MAX_NOTICE_BYTES,
    onError: (c) => c.body(null, 413),
  })
  app.post('/webhook', limitBody, async (c) => {
    const slot = deps.slot()
    if (!slot) return notFound(c)
    const body = await c.req.text()
    let status: 200 | 400 | 500 | 503
    try {
      const answer = await slot.receive({
        env: c.env as never,
        db: c.get('db'),
        body,
        signature: c.req.header(slot.signatureHeader) ?? null,
        now: deps.now(),
      })
      status = ([200, 400, 500, 503] as const).includes(answer.status) ? answer.status : 500
    } catch (err) {
      console.error('billing notice failed:', err instanceof Error ? err.name : typeof err)
      status = 503
    }
    return c.body(null, status, noStore)
  })
  return app
}

export const billing = createBillingRoutes()
export const billingNotices = createBillingNotices()
