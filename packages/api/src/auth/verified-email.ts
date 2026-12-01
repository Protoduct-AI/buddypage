import { and, eq, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { normalizeEmail } from '../db/bootstrap-owner'
import { users } from '../db/schema'
import { isEmailShape } from '../mail/config'
import type { SlotEmailResult } from '../slots'
import type { LoginProvider } from '../types'
import { type LoginEnv, loginConfig } from './config'

// 確かめ済みのメールを、ログインの提供元に聞いて、利用者の行（`users.email`）に持つ（TM-4。SPEC v08 6.2）。
//
// セルフホスト（Access）は、毎回の印（JWT）に確かめ済みのメールがあり、ensureUser が毎回そのまま写す。ここは何もしない。
// クラウド版（差し込んだログイン）は、セッションの印にメールが無い。だから、差し込み口の `readVerifiedEmail` で、
// ログインの提供元に聞く（聞き方は差し込む側。docs/SLOTS.md の 8.2）。
//
// 決まり:
//   1. **確かめ済みでないメールは持たない。** 提供元が「確かめ済みのメールが無い」と答えたら、行のメールを空にする
//      （前のメールを残さない。メールを変えた人に、前のメールあての招待が効かないように）。
//   2. いつもの要求では、前に聞いてから `recheckMs`（10 分。仮）を過ぎたときだけ聞き直す（提供元の回数の上限を守る）。
//      初めて（まだ1度も聞いていない）は、その要求の中で待つ。2回目からは、答えを待たずに後で（`waitUntil`）。
//   3. **招待を開く・受ける・自分あての一覧の前と、通知メールを送る前（行が古いとき）は、必ず聞き直す**（`force`）。
//      聞けなければ、受けさせない・送らない（閉じる側。メールは次の回）。
//   4. いつもの要求で聞けなかったら、行はそのまま（前に確かめたメール）。`failHoldMs` の間は、いつもの要求では聞かない
//      （提供元が落ちている・回数の上限の間に、毎回待たせない・聞き続けない）。
//   5. いつもの要求どうしは、同じ人を同時に聞かない: この Worker の中で、聞いている間（`inProgressHoldMs`）は後の要求は
//      聞かずに通す。**ほかの要求の問い合わせ（Promise）は待たない**（workerd では、要求をまたいで Promise を待つと、
//      元の要求が終わったときに止まりうる。レビュー1）。`force` は、いつも自分で聞く。
//   6. 書くのは、聞いた時刻が行の時刻より新しいときだけ（後から始めた問い合わせの答えを、前のもので上書きしない）。
//      書き込み止め（`WRITE_FREEZE`）の間は書かない。
//   7. **メールを記録（console）に出さない。** 出すのは、提供元の名前と決まった短い印だけ。

export const VERIFIED_EMAIL_RULES = {
  /** いつもの要求で、聞き直すまでの間（ミリ秒。仮の値）。 */
  recheckMs: 10 * 60_000,
  /** いつもの要求で聞けなかった後、聞かずに通す間。 */
  failHoldMs: 60_000,
  /** いつもの要求で聞いている間、同じ人のほかの要求が聞かずに通す間（答えが来れば、すぐ外す）。 */
  inProgressHoldMs: 30_000,
} as const

/** 聞いた結果。`skipped` は、聞かなくてよかった（Access、まだ新しい、聞く口が無い）。 */
export type EmailSync = { ok: true; skipped: boolean; email: string | null } | { ok: false }

export interface EmailSyncUser {
  id: string
  loginProvider: LoginProvider
  externalId: string
  email: string | null
  emailCheckedAt: number | null
}

/** いつもの要求で、聞かずに通す時刻（人ごと。この Worker の中だけ）。数だけを持つ（Promise を持たない）。 */
const holdUntil = new Map<string, number>()
const HOLD_MAX_ENTRIES = 10_000

function hold(key: string, until: number) {
  if (holdUntil.size >= HOLD_MAX_ENTRIES) holdUntil.clear()
  holdUntil.set(key, until)
}

/** 提供元の答えを、持てるメールの形にする。形の合わないものは、確かめ済みでないものと同じ（空）。 */
function cleanEmail(value: string | null): string | null {
  const email = normalizeEmail(value)
  return email !== null && isEmailShape(email) ? email : null
}

/**
 * その人の確かめ済みのメールを、要るなら提供元に聞いて、行に書く。
 * `force` は、間に関わらず聞く（招待を開く・受ける前）。
 */
export async function syncVerifiedEmail(
  env: LoginEnv & { WRITE_FREEZE?: string },
  db: DrizzleD1Database,
  user: EmailSyncUser,
  options: { force: boolean; now: number },
): Promise<EmailSync> {
  const keep: EmailSync = { ok: true, skipped: true, email: user.email }
  if (user.loginProvider === 'access') return keep
  const checked = await loginConfig(env)
  if (!checked.ok) return options.force ? { ok: false } : keep
  const config = checked.config
  if (config.provider === 'access' || config.provider !== user.loginProvider) return options.force ? { ok: false } : keep
  const slot = config.slot
  if (typeof slot.readVerifiedEmail !== 'function') return keep
  if (!options.force && !emailCheckIsStale(user.emailCheckedAt, options.now)) return keep

  const key = `${user.loginProvider}:${user.externalId}`
  if (!options.force) {
    if ((holdUntil.get(key) ?? 0) > options.now) return keep
    hold(key, options.now + VERIFIED_EMAIL_RULES.inProgressHoldMs)
  }
  let result: SlotEmailResult
  try {
    result = await slot.readVerifiedEmail(config.config, user.externalId)
  } catch {
    result = { ok: false, reason: 'check_failed' }
  }
  if (!result.ok) {
    if (!options.force) hold(key, options.now + VERIFIED_EMAIL_RULES.failHoldMs)
    console.warn(`verified email check failed: ${user.loginProvider}:${result.reason}`)
    return { ok: false }
  }
  if (!options.force) holdUntil.delete(key)
  const email = cleanEmail(result.email)
  if (env.WRITE_FREEZE !== '1') {
    await db
      .update(users)
      .set({
        email,
        emailCheckedAt: options.now,
        updatedAt: sql`CASE WHEN ${users.email} IS ${email} THEN ${users.updatedAt} ELSE ${options.now} END`,
      })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.loginProvider, user.loginProvider),
          eq(users.externalId, user.externalId),
          sql`(${users.emailCheckedAt} IS NULL OR ${users.emailCheckedAt} <= ${options.now})`,
        ),
      )
  }
  return { ok: true, skipped: false, email }
}

/** 行のメールが、聞き直す時を過ぎているか（まだ1度も聞いていないも含む）。 */
export function emailCheckIsStale(checkedAt: number | null, now: number): boolean {
  return checkedAt === null || now - checkedAt < 0 || now - checkedAt >= VERIFIED_EMAIL_RULES.recheckMs
}

/** 利用者の ID から行を読んで、聞き直す（招待を開く・受ける前。`force`）。行が無ければ `ok: false`。 */
export async function syncVerifiedEmailOf(
  env: LoginEnv & { WRITE_FREEZE?: string },
  db: DrizzleD1Database,
  userId: string,
  options: { force: boolean; now: number },
): Promise<EmailSync> {
  const [row] = await db
    .select({
      id: users.id,
      loginProvider: users.loginProvider,
      externalId: users.externalId,
      email: users.email,
      emailCheckedAt: users.emailCheckedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!row) return { ok: false }
  return syncVerifiedEmail(env, db, row, options)
}
