// `whoami`（SPEC 7.1）: つないでいるのがだれかを返す。
// 呼ぶたびに、今の利用資格（利用者が有効か、鍵・許可が生きているか）を判定する（`decideAccount`）。
// 判定の材料と名前・組織の読みは、同じ1回の問い合わせ。名前と組織は、判定が通るまで外に出さない。
// メールは返さない（表示名の代わりに出さない。SPEC 6.1。エージェントは利用者 ID で見分ける）。券・鍵の値も返さない。
//
// 組織（TK-1c。SPEC v08 2f 章 F6「TK-1 の決め」の 2）: 自分が owner・admin・member の組織だけ（ID・名前・種類・自分の役割）。
// ゲストとしてだけ居る組織は出さない（そこでは作れない。共有されたものは、一覧の結果の組織で分かる）。`list_orgs` は作らない。
// `defaultOrgId` は、作る道具で `orgId` を言わなかったときの作る先（`db/my-orgs.ts` の1つの関数と同じ決め方。
// 画面で覚えた「今の組織」は使わない。申し送り 30 (b)）。決まらなければ null（作る道具は `org_required` で断る）。

import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { collectFacts, decideAccount } from '../../authz'
import { MAX_LISTED_ORGS, chooseDefaultOrg, listMyOrgs } from '../../db/my-orgs'
import { users } from '../../db/schema'
import { defineTool, denied, ok } from '../tool'
import { toolOrg } from './list-artifacts'

export const whoami = defineTool({
  name: 'whoami',
  title: 'Who am I',
  description:
    'Returns who this connection acts for: the user id and display name, how it connected (oauth or api_key), the ' +
    'permissions (scopes) it has, and the organizations the person belongs to as owner, admin or member ("orgs": ' +
    'id, name, kind, role; organizations where the person is only a guest are not listed). "defaultOrgId" is where ' +
    'the create tools put a new item when you do not send "orgId" (null: you must send one). Use it to check the ' +
    'connection before other calls. It never returns tokens, keys or email addresses.',
  kind: 'read',
  scope: null,
  input: z.strictObject({}),
  async run(_args, ctx) {
    const userId = ctx.caller.userId
    const { facts, extras } = await collectFacts(
      ctx.db,
      { principals: [ctx.caller] },
      ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1),
      listMyOrgs(ctx.db, userId, MAX_LISTED_ORGS + 1),
    )
    const decision = decideAccount(facts, ctx.caller, 'account.read', ctx.now())
    if (!decision.ok) return denied(decision)
    const raw = extras[0][0]?.name
    const rows = extras[1]
    const listed = rows.slice(0, MAX_LISTED_ORGS)
    return ok({
      user: { id: userId, name: typeof raw === 'string' && raw.trim() !== '' ? raw : null },
      via: ctx.caller.via,
      ...(ctx.caller.via === 'oauth' ? { clientId: ctx.caller.clientId } : {}),
      scopes: [...ctx.caller.scopes],
      orgs: listed.map((r) => ({ ...toolOrg(r.id, r.name, r.kind), role: r.role })),
      ...(rows.length > MAX_LISTED_ORGS ? { orgsTruncated: true } : {}),
      defaultOrgId: chooseDefaultOrg(listed, userId),
    })
  },
})
