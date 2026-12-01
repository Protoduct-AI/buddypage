// 入口ごとの頻度の制限（SPEC 7.3）。Workers の Rate Limiting の束ね（RL_REGISTER・RL_TOKEN・RL_AUTHORIZE）。
// 拠点ごと・近似の、荒いブレーキ。正確な回数（コードは1回、更新券は1回）は台帳で決める。
//
// 元にしたもの: 試作D の auth/src/lib/rate-limit.ts（社内）。
// 公式資料: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ （試作D が 2026-11-24 に確かめた）

export type Allowance = 'ok' | 'limited' | 'not_configured'

/** Cloudflare が付ける、呼んだ側の住所。無ければ 'unknown'（同じ枠を分け合う）。 */
export function clientAddress(request: Request): string {
  return request.headers.get('CF-Connecting-IP')?.trim() || 'unknown'
}

/** 束ねが無いのは設定の誤り。その入口は断る（制限するはずの入口を、制限なしで動かさない）。 */
export async function allow(limiter: RateLimit | undefined, key: string): Promise<Allowance> {
  if (!limiter) return 'not_configured'
  const { success } = await limiter.limit({ key })
  return success ? 'ok' : 'limited'
}
