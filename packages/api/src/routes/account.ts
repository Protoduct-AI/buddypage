// 退会（TK-5。SPEC v08 の 7.5、2a 章 X3）。中身は lib/account-deletion.ts。
//
// 経路（app.ts が `/api` の下に付ける）:
//   GET    /api/account/deletion  下見（確かめの窓の数と、断る理由）。猶予の間の人には、状態（申し込んだ時刻・消える時刻）
//   POST   /api/account/deletion  退会を申し込む（人だけ。本文 { deleteOrgIds: string[] }）。30 日の後に消える
//   DELETE /api/account/deletion  取り消す（猶予の間の人だけ）
//
// 決まり:
// - **クラウド版（人ごとの組織の配置）だけ。** セルフホスト（Access）では3つとも 404（OSS 版は、退会の道を持たない。
//   人を外すのは組織の管理者、ログインそのものは Access の側。SPEC v08 の 7章はクラウド版の章）。
// - **人（セッション）だけ。** エージェント（API キー・OAuth）は 403 `session_required`（取り返せない操作のため）。
// - 猶予の間の人は、ログインの門（app.ts）で、`GET` と `DELETE` のこの道だけが通る（`account.pending`）。ほかは全部
//   403 `account_deletion_pending`。申し込みで利用者は無効になるので、API キー・OAuth・部屋・メールも、今の判定で止まる。
// - 自分だけが owner のチームの組織は、先に渡す（TK-1d の `POST /api/orgs/:orgId/owner`）か、`deleteOrgIds` に入れて
//   組織ごと消すかを選ぶ。選んでいないものがあれば 409 `owned_orgs_unresolved`（組織の ID と名前。名前は本人が owner の組織）。
// - 断る理由（差し込み口 `AccountDeletionSlot`。課金の契約が残っている、など）があれば 409 `account_deletion_blocked`。
//   差し込みが投げる・形の違う答えは 503（申し込みを受けない側）。
// - 書き込み止め（WRITE_FREEZE）の間は、app.ts の書き込み止めが POST・DELETE を 503 で断る。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { orgModeFor } from '../db/ensure-user'
import {
  ACCOUNT_GRACE_MS,
  MAX_DELETE_ORGS,
  cancelAccountDeletion,
  deletionPreview,
  ownedOrgsOf,
  requestAccountDeletion,
} from '../lib/account-deletion'
import { writeLimit } from '../lib/write-limit'
import { isLoginProvider } from '../login-providers'
import { type AccountDeletionSlot, accountDeletionSlot } from '../slots'
import type { AppEnv } from '../types'

declare module '../types' {
  interface Variables {
    /** 退会の猶予の間の人（TK-5）。ログインの門が、この経路の `GET`・`DELETE` のときだけ入れる（`person` は無い）。 */
    'account.pending'?: { userId: string; requestedAt: number; purgeAt: number }
  }
}

type Ctx = Context<AppEnv>

export const ACCOUNT_DELETION_PATH = '/api/account/deletion'
/** 本文の大きさの上限（バイト）。 */
export const MAX_ACCOUNT_BODY_BYTES = 4 * 1024
/** 断る理由の印の形（差し込みの答えを、本体が確かめ直す）。 */
const BLOCKER = /^[a-z][a-z0-9_]{0,47}$/
const MAX_BLOCKERS = 10
/** 退会の後も残るもの（画面が文にして出す。X3 の (a)(b)）。 */
export const RETAINED = ['audit_ids', 'billing_records', 'consent_records'] as const

/** 猶予の間の人に、門が通してよい要求か（この道の GET・DELETE だけ）。 */
export function isAccountPendingRequest(c: Ctx): boolean {
  const method = c.req.method
  return c.req.path === ACCOUNT_DELETION_PATH && (method === 'GET' || method === 'DELETE')
}

export interface AccountRouteDeps {
  now: () => number
  /** 差し込んだ「退会を断る理由」（無ければ null）。 */
  blockers: () => AccountDeletionSlot | null
}

export const ACCOUNT_ROUTE_DEPS: AccountRouteDeps = { now: () => Date.now(), blockers: accountDeletionSlot }

const noStore = { 'Cache-Control': 'no-store' } as const
const notFound = (c: Ctx) => c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)
const sessionRequired = (c: Ctx) =>
  c.json(
    apiError('session_required', 'Only a signed-in person can do this.', 'Do this in the app, signed in.'),
    API_STATUS.forbidden,
  )
const unavailable = (c: Ctx, error: string) =>
  c.json(
    apiError(error, 'This could not be checked right now.', 'Try again in a little while.'),
    API_STATUS.unavailable,
  )

/** 人ごとの組織の配置（クラウド版）か。配置の設定で決める（routes/orgs.ts の `teamsOpen` と同じ分け方）。 */
function cloudDeployment(env: { readonly LOGIN_PROVIDER?: unknown }): boolean {
  const provider = env.LOGIN_PROVIDER
  return isLoginProvider(provider) && orgModeFor(provider) === 'personal'
}

/** 差し込みに、断る理由を聞く。投げた・形が違うときは 'unavailable'（閉じる側）。 */
async function readBlockers(c: Ctx, deps: AccountRouteDeps, userId: string): Promise<string[] | 'unavailable'> {
  const slot = deps.blockers()
  if (!slot) return []
  const db = c.get('db')
  let orgIds: string[]
  try {
    orgIds = (await ownedOrgsOf(db, userId)).map((o) => o.id)
  } catch {
    return 'unavailable'
  }
  let answer: unknown
  try {
    answer = await slot.blockers({
      env: c.env as unknown as Readonly<Record<string, unknown>>,
      db,
      userId,
      orgIds,
      now: deps.now(),
    })
  } catch {
    console.warn('account deletion: blocker check failed')
    return 'unavailable'
  }
  if (
    !Array.isArray(answer) ||
    answer.length > MAX_BLOCKERS ||
    !answer.every((v) => typeof v === 'string' && BLOCKER.test(v))
  ) {
    console.warn('account deletion: blocker check returned an unreadable answer')
    return 'unavailable'
  }
  return [...new Set(answer as string[])]
}

export function createAccountRoutes(deps: AccountRouteDeps = ACCOUNT_ROUTE_DEPS) {
  const app = new Hono<AppEnv>()
  const limitBody = bodyLimit({
    maxSize: MAX_ACCOUNT_BODY_BYTES,
    onError: (c) => c.json(apiError('body_too_large', 'The request body is too large.'), API_STATUS.tooLarge),
  })

  app.get('/account/deletion', async (c) => {
    if (!cloudDeployment(c.env)) return notFound(c)
    const pending = c.get('account.pending')
    if (pending) {
      return c.json({ state: 'pending', requestedAt: pending.requestedAt, purgeAt: pending.purgeAt }, 200, noStore)
    }
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    const blockers = await readBlockers(c, deps, person.userId)
    if (blockers === 'unavailable') return unavailable(c, 'account_deletion_check_unavailable')
    const preview = await deletionPreview(c.get('db'), person.userId, deps.now())
    return c.json(
      { state: 'none', graceDays: ACCOUNT_GRACE_MS / 86_400_000, ...preview, blockers, retained: RETAINED },
      200,
      noStore,
    )
  })

  app.post('/account/deletion', limitBody, writeLimit, async (c) => {
    if (!cloudDeployment(c.env)) return notFound(c)
    const person = c.get('person')
    if (person.via !== 'session') return sessionRequired(c)
    let body: unknown
    try {
      const text = await c.req.text()
      body = text.trim() === '' ? {} : JSON.parse(text)
    } catch {
      body = null
    }
    const ids = (body as { deleteOrgIds?: unknown } | null)?.deleteOrgIds ?? []
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).some((k) => k !== 'deleteOrgIds') ||
      !Array.isArray(ids) ||
      ids.length > MAX_DELETE_ORGS ||
      !ids.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 128)
    ) {
      return c.json(
        apiError(
          'invalid_body',
          'Send { "deleteOrgIds": [...] } with the team organizations to delete with the account.',
          'List every team organization you alone own, or hand those over first.',
        ),
        API_STATUS.unprocessable,
      )
    }
    const blockers = await readBlockers(c, deps, person.userId)
    if (blockers === 'unavailable') return unavailable(c, 'account_deletion_check_unavailable')
    if (blockers.length > 0) {
      return c.json(
        {
          ...apiError(
            'account_deletion_blocked',
            'The account cannot be deleted yet.',
            'Stop the paid plan of the organizations you own first, then try again.',
          ),
          blockers,
        },
        API_STATUS.conflict,
        noStore,
      )
    }
    const result = await requestAccountDeletion(c.get('db'), {
      userId: person.userId,
      deleteOrgIds: ids as string[],
      now: deps.now(),
    })
    if (!result.ok) {
      if (result.reason === 'orgs_unresolved') {
        return c.json(
          {
            ...apiError(
              'owned_orgs_unresolved',
              'You are the only owner of a team organization.',
              'Hand each of these organizations over first, or choose to delete it with your account.',
            ),
            orgs: result.orgs,
          },
          API_STATUS.conflict,
          noStore,
        )
      }
      return c.json(
        apiError('account_not_active', 'This account cannot be deleted from here.', 'Reload the page.'),
        API_STATUS.conflict,
        noStore,
      )
    }
    return c.json({ state: 'pending', requestedAt: result.requestedAt, purgeAt: result.purgeAt }, 200, noStore)
  })

  app.delete('/account/deletion', async (c) => {
    if (!cloudDeployment(c.env)) return notFound(c)
    const pending = c.get('account.pending')
    if (!pending) {
      const person = c.get('person')
      if (person.via !== 'session') return sessionRequired(c)
      return c.json(
        apiError('deletion_not_pending', 'There is no deletion to cancel.', 'Reload the page.'),
        API_STATUS.conflict,
        noStore,
      )
    }
    // 回数の上限（猶予の間の人は `person` が無いので、門の後の writeLimit は使えない。同じ鍵で数える）。
    const limiter = c.env.RL_WRITE
    if (!limiter) return unavailable(c, 'rate_limit_unavailable')
    try {
      const { success } = await limiter.limit({ key: `write:${pending.userId}` })
      if (!success) {
        return c.json(
          apiError('rate_limited', 'Too many changes in a short time.', 'Wait a minute, then try again.'),
          API_STATUS.tooMany,
        )
      }
    } catch {
      return unavailable(c, 'rate_limit_unavailable')
    }
    const result = await cancelAccountDeletion(c.get('db'), { userId: pending.userId, now: deps.now() })
    if (result !== 'cancelled') {
      return c.json(
        apiError(
          'deletion_in_progress',
          'The deletion has already started and cannot be cancelled.',
          'Contact the service if you need help.',
        ),
        API_STATUS.conflict,
        noStore,
      )
    }
    return c.json({ state: 'none' }, 200, noStore)
  })

  return app
}

export const accountRoutes = createAccountRoutes()
