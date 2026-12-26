// 通知メールの、その人の設定（TM-3。SPEC v08 6.1「止める道: 設定の画面で、種類ごとに切れる」）。
// 経路は routes/notifications.ts の `GET/PUT /api/notifications/mail`。
//
// 決まり:
// - 止めた設定は、止めるリンク（routes/mail.ts）と同じ表 `mail_blocks` に持つ（どちらで止めても、どちらでも戻せる）。
//   利用者の印（`u:<人>`）に、範囲 `category:<種類>` か `all`。
// - 戻すとき、消すのは「止めた」（unsubscribed）だけ。「届かない」（undeliverable。送り先に止められた宛先）は、
//   本人でも消せない（期限で消える。届かない宛先に送り続けない）。
// - 「すべて」を戻すときは、今のメールの住所の印（`e:<SHA-256>`）の「すべて」も消す（止めるリンクの「すべて」は、
//   住所にも効かせてあるため）。ログインのメールは確かめ済みなので、本人の住所。
// - 言葉は `users.preferences.mailLocale`（画面の設定の列。権限の意味は持たない）。10 の言語。無い人は英語
//   （SPEC_i18n_v01 4.5 M1・M2）。画面は、画面の言語が決まった・変わったときに `{ "locale": … }` を送る。

import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { mailBlocks, users } from '../db/schema'
import { type MailEnv, isEmailShape, mailMode } from './config'
import { emailHash, emailKey, userKey } from './outbox'
import { MAIL_LOCALES, type MailLocale, mailLocaleOf } from './locale'

/** 設定の画面に出す種類（mail/templates.ts の通知のひな形の category と同じ）。 */
export const MAIL_CATEGORIES = ['mention', 'reply', 'comment', 'approval', 'question'] as const
export type MailCategory = (typeof MAIL_CATEGORIES)[number]

export interface MailSettings {
  /** 配置のメール（`on` = 送れる配置。`none` = メールの無い配置。`unavailable` = 設定が壊れている）。 */
  mail: 'on' | 'none' | 'unavailable'
  /** ログインのメールがあるか（クラウド版で、まだ無いことがある）。 */
  hasEmail: boolean
  locale: MailLocale
  /** 通知のメールを、まとめて受け取るか（false = すべて止めた）。 */
  all: boolean
  categories: Record<MailCategory, boolean>
  /** 今のメールの住所に、届かなかった（送り先に止められた）。期限まで、送らない。 */
  undeliverable: boolean
}

export interface MailSettingsChange {
  all?: boolean
  categories?: Partial<Record<MailCategory, boolean>>
  locale?: MailLocale
}

export async function readMailSettings(
  db: DrizzleD1Database,
  env: MailEnv,
  userId: string,
  now: number,
): Promise<MailSettings | null> {
  const [user] = await db
    .select({
      email: users.email,
      isActive: users.isActive,
      locale: sql<string | null>`json_extract(${users.preferences}, '$.mailLocale')`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!user?.isActive) return null
  const hasEmail = isEmailShape(user.email)
  const keys = [userKey(userId), ...(hasEmail ? [emailKey(await emailHash(user.email as string))] : [])]
  const rows = await db
    .select({ key: mailBlocks.recipientKey, scope: mailBlocks.scope, reason: mailBlocks.reason })
    .from(mailBlocks)
    .where(and(inArray(mailBlocks.recipientKey, keys), or(isNull(mailBlocks.expiresAt), gt(mailBlocks.expiresAt, now))))
  const blocked = (scope: string) => rows.some((r) => r.scope === scope && r.reason === 'unsubscribed')
  const mode = mailMode(env)
  return {
    mail: mode === 'cloudflare' ? 'on' : mode,
    hasEmail,
    locale: mailLocaleOf(user.locale, 'settings'),
    all: !blocked('all'),
    categories: Object.fromEntries(MAIL_CATEGORIES.map((c) => [c, !blocked(`category:${c}`)])) as Record<
      MailCategory,
      boolean
    >,
    undeliverable: rows.some((r) => r.reason === 'undeliverable'),
  }
}

/** 本文を読む。知らない項目・形の違う値は、理由を返す。 */
export function parseMailSettingsChange(body: Record<string, unknown>): MailSettingsChange | string {
  const out: MailSettingsChange = {}
  const keys = Object.keys(body)
  if (keys.length === 0) return 'No setting was sent.'
  for (const key of keys) {
    const value = body[key]
    if (key === 'all') {
      if (typeof value !== 'boolean') return 'all must be true or false.'
      out.all = value
    } else if (key === 'locale') {
      if (typeof value !== 'string' || !(MAIL_LOCALES as readonly string[]).includes(value))
        return `locale must be one of ${MAIL_LOCALES.map((l) => `"${l}"`).join(', ')}.`
      out.locale = value as MailLocale
    } else if (key === 'categories') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'categories must be an object.'
      const cats: Partial<Record<MailCategory, boolean>> = {}
      for (const [c, on] of Object.entries(value)) {
        if (!(MAIL_CATEGORIES as readonly string[]).includes(c)) return `Unknown kind: ${c.slice(0, 40)}.`
        if (typeof on !== 'boolean') return `${c} must be true or false.`
        cats[c as MailCategory] = on
      }
      out.categories = cats
    } else {
      return `Unknown setting: ${key.slice(0, 40)}.`
    }
  }
  return out
}

/** 設定を変える（自分の分だけ）。無効の人なら false。 */
export async function writeMailSettings(
  db: DrizzleD1Database,
  userId: string,
  change: MailSettingsChange,
  now: number,
): Promise<boolean> {
  const [user] = await db
    .select({ email: users.email, isActive: users.isActive })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  if (!user?.isActive) return false
  const mine = userKey(userId)
  const changes: { scope: string; on: boolean }[] = [
    ...(change.all === undefined ? [] : [{ scope: 'all', on: change.all }]),
    ...Object.entries(change.categories ?? {}).map(([c, on]) => ({ scope: `category:${c}`, on: on as boolean })),
  ]
  for (const { scope, on } of changes) {
    if (on) {
      const keys = [mine]
      if (scope === 'all' && isEmailShape(user.email)) keys.push(emailKey(await emailHash(user.email)))
      await db
        .delete(mailBlocks)
        .where(
          and(
            inArray(mailBlocks.recipientKey, keys),
            eq(mailBlocks.scope, scope),
            eq(mailBlocks.reason, 'unsubscribed'),
          ),
        )
    } else {
      await db
        .insert(mailBlocks)
        .values({ recipientKey: mine, scope, reason: 'unsubscribed', createdAt: now, expiresAt: null })
        .onConflictDoUpdate({
          target: [mailBlocks.recipientKey, mailBlocks.scope],
          set: { reason: 'unsubscribed', expiresAt: null },
        })
    }
  }
  if (change.locale) {
    await db
      .update(users)
      .set({
        preferences: sql`json_set(coalesce(${users.preferences}, '{}'), '$.mailLocale', ${change.locale})`,
        updatedAt: now,
      })
      .where(and(eq(users.id, userId), eq(users.isActive, true)))
  }
  return true
}
