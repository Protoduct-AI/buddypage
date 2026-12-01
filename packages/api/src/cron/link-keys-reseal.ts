// 公開リンクの鍵を替えた後に、印の暗号を今の鍵で閉じ直す（T2b-8）。1時間ごと。
//
// 手順（docs/self-host.md の「公開リンクの鍵を替える」）: 前の鍵を `LINK_TOKEN_KEY_PREVIOUS` に、新しい鍵を
// `LINK_TOKEN_KEY` に入れる → この処理が、前の鍵で閉じた行を少しずつ閉じ直す → 残りが 0 になったら、前の鍵を消す。
// - 前の鍵が無いときは、何もしない（ふだん）。
// - 1回に閉じ直すのは `RESEAL_BATCH` 行まで。書くときは、読んだ暗号のままの行だけを書き換える（同時の変更を消さない）。
// - 選ぶのは前の鍵の名札の行だけ。どちらの鍵でもない行（前の前の鍵など）は選ばない（もう開けない。要るリンクは作り直す）。
//   前の鍵の名札なのに開けない行（壊れた行）は、数だけを記録に出す。印・暗号は出さない。
// - 書き込み止め（WRITE_FREEZE=1）の間は、何もしない。

import { and, eq, isNotNull, like } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { primaryDb } from '../db/client'
import { shares } from '../db/schema'
import { type LinkKeys, needsReseal, openLinkToken, readLinkKeys, sealLinkToken } from '../lib/link-secret'
import { CRON, type CronJob } from './types'

export const RESEAL_BATCH = 200

export interface ResealReport {
  resealed: number
  unreadable: number
}

/** 前の鍵で閉じた行を、今の鍵で閉じ直す（1回ぶん）。 */
export async function resealLinkTokens(
  db: DrizzleD1Database,
  keys: LinkKeys,
  limit: number = RESEAL_BATCH,
): Promise<ResealReport> {
  const report: ResealReport = { resealed: 0, unreadable: 0 }
  if (keys.previous === null) return report
  const rows = await db
    .select({ id: shares.id, tokenEnc: shares.linkTokenEnc })
    .from(shares)
    // 前の鍵で閉じた行だけを選ぶ（どちらの鍵でもない行は、もう開けない。選ぶと、毎回の枠を占めて先に進まなくなる）。
    .where(and(isNotNull(shares.linkTokenEnc), like(shares.linkTokenEnc, `v1.${keys.previous.kid}.%`)))
    .limit(limit)
  for (const row of rows) {
    if (row.tokenEnc === null || !needsReseal(keys, row.tokenEnc)) continue
    const token = await openLinkToken(keys, row.id, row.tokenEnc)
    if (token === null) {
      report.unreadable += 1
      continue
    }
    const sealed = await sealLinkToken(keys, row.id, token)
    await db
      .update(shares)
      .set({ linkTokenEnc: sealed })
      .where(and(eq(shares.id, row.id), eq(shares.linkTokenEnc, row.tokenEnc)))
    report.resealed += 1
  }
  return report
}

export const linkKeysReseal: CronJob = {
  name: 'link-keys-reseal',
  schedule: CRON.hourly,
  async run(env, _ctx) {
    if (env.WRITE_FREEZE === '1') return
    if (!env.LINK_TOKEN_KEY_PREVIOUS) return
    const checked = await readLinkKeys(env)
    if (!checked.ok) {
      console.warn('link-keys-reseal skipped:', checked.detail)
      return
    }
    const report = await resealLinkTokens(primaryDb(env.DB), checked.keys)
    if (report.resealed > 0 || report.unreadable > 0) {
      console.log('link-keys-reseal:', JSON.stringify(report))
    }
  },
}
