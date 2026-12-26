// `set_star`（SPEC_projects v05 7章、T1。引数はほかの1件の道具と同じ `id`）: 自分のスター（自分だけの印）を付ける、外す。
// HTTP の `PUT`・`DELETE /api/artifacts/:id/star` と同じ判定（`artifact.star`。閲覧より上、範囲 `artifacts:write`）と、
// 同じ文（lib/stars.ts）。ほかの人には見えず、権限も変えないので、人の承認は要らない。
// 付けても外しても、同じ答えになる（送り直しても同じ。冪等キーは要らない）。監査の記録には残さない。

import { z } from 'zod'
import { authorize } from '../../authz'
import { artifacts } from '../../db/schema'
import { batchAll } from '../../lib/d1'
import { starStatements } from '../../lib/stars'
import { defineTool, denied, notFound, ok } from '../tool'
import { TOOL_ID_PATTERN } from '../untrusted'

export const setStar = defineTool({
  name: 'set_star',
  title: 'Star or unstar an item',
  description:
    'Stars or unstars one document, board, slide deck, sheet or page for the connected person. A star is a private ' +
    'mark: only this person sees it, and it does not change who can open the item. Starred items are listed with ' +
    'list_artifacts filter "starred". Sending the same request again gives the same result. "not_found" means it ' +
    'does not exist or you may not see it.',
  kind: 'write',
  scope: 'artifacts:write',
  input: z.strictObject({
    id: z.string().regex(TOOL_ID_PATTERN).describe('The id from list_artifacts.'),
    starred: z.boolean().describe('true to star it, false to remove the star.'),
  }),
  async run(args, ctx) {
    const now = ctx.now()
    const decision = await authorize(ctx.db, ctx.caller, args.id, 'artifact.star', now)
    if (!decision.ok) return denied(decision)
    const { change, visible } = starStatements(ctx.db, ctx.caller, args.id, args.starred, now)
    const results = await batchAll(ctx.db, [
      change,
      ctx.db.select({ id: artifacts.id }).from(artifacts).where(visible).limit(1),
    ])
    // 判定の後に開けなくなった（共有が取り消された、ごみ箱へ）なら、何も書いていない。
    if ((results[1] as { id: string }[]).length === 0) return notFound()
    return ok({ id: args.id, starred: args.starred })
  },
})
