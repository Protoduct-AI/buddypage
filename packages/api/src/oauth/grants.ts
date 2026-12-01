// つないだエージェント（OAuth の許可）の一覧と取り消し（T1-8a1。SPEC 6.3、7.3）。画面は T1-10。
//
// 経路（app.ts が `/api` の下に付ける。ここでは `/api` を除いた道を書く）:
//   GET    /api/oauth-grants         自分の、生きている許可の一覧（新しい順。券もハッシュも返さない）
//   DELETE /api/oauth-grants         自分の許可を全部取り消す
//   DELETE /api/oauth-grants/:id     1つ取り消す（ほかの人の許可・無い ID は、同じ 404）
//
// 決まり:
// - ログインは app.ts の門が先に確かめている。`c.get('person')` を読む（自分では確かめない）。
// - **人（セッション）だけ。** 判定は authz の `authorizeAccount`（操作 `oauth_grant.manage`。SESSION_ONLY）。
//   エージェント（API キー・OAuth）からは、一覧も取り消しもできない（403 `session_required`）。判定は ID を見る前。
// - 取り消しは、許可の単位。まだ使っていないコード、アクセス券、更新券がまとめて止まる（台帳の `/mcp` の確かめが
//   許可を見るため）。**D1 の1文で止めてから**（保存先の反映を待たない）、D1 で止めたと確定した ID だけを KV から
//   消す。止めたことは、本人の操作として監査の記録に残る（同じ取引）。
// - 書き込み止め（WRITE_FREEZE）の間は、app.ts の書き込み止めが DELETE を 503 で断る。

import { API_STATUS, apiError } from '@app/shared'
import { type Context, Hono } from 'hono'
import { type AccessDecision, authorizeAccount, denyResponse } from '../authz'
import type { AppEnv } from '../types'
import { publicOrigin } from './issuer'
import { forgetGrantsInKv, ledgerFor } from './provider'

/** 一覧に出す行の上限。 */
export const MAX_LISTED_GRANTS = 200

export const oauthGrants = new Hono<AppEnv>()

/** 一覧の1行。クライアントの名前は、クライアントが言ってきた文字（同意のときに無害にしてある）。 */
export interface OAuthGrantView {
  id: string
  clientId: string
  clientName: string | null
  /** 許可を送った先のホスト。 */
  redirectHost: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
}

const refuse = (c: Context<AppEnv>, decision: Exclude<AccessDecision, { ok: true }>) => {
  const { status, body } = denyResponse(decision)
  return c.json(body, status)
}

const notFound = (c: Context<AppEnv>) =>
  c.json(apiError('not_found', 'There is nothing at this address.'), API_STATUS.notFound)

const hostOf = (uri: string) => {
  try {
    return new URL(uri).host
  } catch {
    return ''
  }
}

oauthGrants.get('/oauth-grants', async (c) => {
  const person = c.get('person')
  const decision = await authorizeAccount(c.get('db'), person, 'oauth_grant.manage')
  if (!decision.ok) return refuse(c, decision)
  const rows = await ledgerFor(c.env).listLiveGrants(person.userId, Date.now(), MAX_LISTED_GRANTS)
  const items: OAuthGrantView[] = rows.map((r) => ({
    id: r.id,
    clientId: r.clientId,
    clientName: r.clientName,
    redirectHost: hostOf(r.redirectUri),
    scopes: [...r.scopes],
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    lastUsedAt: r.lastUsedAt,
  }))
  return c.json({ items }, 200, { 'Cache-Control': 'no-store' })
})

async function revoke(c: Context<AppEnv>, grantId?: string) {
  const person = c.get('person')
  const decision = await authorizeAccount(c.get('db'), person, 'oauth_grant.manage')
  if (!decision.ok) return refuse(c, decision)
  const revoked = await ledgerFor(c.env).revokeByPerson({ userId: person.userId, grantId, now: Date.now() })
  if (grantId !== undefined && revoked.length === 0) return notFound(c)
  const origin = publicOrigin(c.env)
  if (origin) await forgetGrantsInKv(c.env, origin, revoked, person.userId)
  return c.json({ revoked: revoked.length }, 200, { 'Cache-Control': 'no-store' })
}

oauthGrants.delete('/oauth-grants', (c) => revoke(c))
oauthGrants.delete('/oauth-grants/:id', (c) => revoke(c, c.req.param('id')))
