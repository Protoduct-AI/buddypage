// メールの言語（SPEC_i18n_v01 4.5 M1・M2・M6、5章、9.4）。
//
// - 値は `@app/shared` の LOCALES の 10 の言語。受け取る人の `users.preferences.mailLocale`（名前は変えない）。
// - 無い人は英語（M2）。知らない値も英語で、記録に1行（9.4。値そのものは書かない: 利用者の入れたものでありうるため）。
// - `mail_outbox` は、古い列 `locale`（ja・en だけ。CHECK つき。前の版のコードが読む）と、新しい列 `locale_v2`
//   （CHECK なし。値はここで確かめる）を持つ（drizzle/0017_mail_locale.sql）。

import { FALLBACK_LOCALE, LOCALES, type Locale, isLocale } from '@app/shared'

export type MailLocale = Locale
export const MAIL_LOCALES: readonly MailLocale[] = LOCALES

/** 設定や表から読んだ値を、メールの言語にする。無ければ英語。知らない値は英語にして、記録に1行。 */
export function mailLocaleOf(value: unknown, where: string): MailLocale {
  if (value === null || value === undefined) return FALLBACK_LOCALE
  if (isLocale(value)) return value
  console.warn(`mail: unknown mail locale (${where}); using English`)
  return FALLBACK_LOCALE
}

/** 古い列 `mail_outbox.locale` に入れる値（前の版のコードが読める ja・en。ほかの言語は英語）。 */
export const legacyLocaleColumn = (locale: MailLocale): 'ja' | 'en' => (locale === 'ja' ? 'ja' : 'en')

/** 止めるページのリンクの言語の印（表示にだけ使う。知らない値・無い値は英語。M5）。 */
export const pageLocaleOf = (value: string | undefined | null): MailLocale =>
  isLocale(value) ? value : FALLBACK_LOCALE

/** メールの中の日付（M6）。その言語を `Intl` に渡す。時刻の帯は UTC（受け取る人の帯は分からない）。 */
export function formatMailDate(ms: number, locale: MailLocale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(ms))
}

/** 文の中の `{name}` を値に替える（1回だけ。値の中の `{…}` は、もう替えない）。 */
export function fillText(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(vars, name) ? (vars[name] as string) : whole,
  )
}
