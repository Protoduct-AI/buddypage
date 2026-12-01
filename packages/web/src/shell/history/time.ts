// 日時の書き方（版の履歴・共有・公開リンク）。ブラウザーの Intl で、言葉に合わせて書く。
import { getLocale, type Locale } from '@/i18n'

/** 「3分前」「今日 9:10」「11月20日」の形。 */
export function formatWhen(iso: string, now: number = Date.now(), locale: Locale = getLocale()): string {
  const at = new Date(iso)
  const ms = at.getTime()
  if (Number.isNaN(ms)) return ''
  const diff = Math.max(0, now - ms)
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (diff < 60_000) return rtf.format(0, 'second')
  if (diff < 3_600_000) return rtf.format(-Math.floor(diff / 60_000), 'minute')
  const today = new Date(now)
  if (at.toDateString() === today.toDateString()) return formatTime(iso, locale)
  return formatShortDate(iso, now, locale)
}

/** 「9:10」の形。 */
export function formatTime(iso: string, locale: Locale = getLocale()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(at)
}

/** 「11月20日」（年が違えば年も）。 */
export function formatShortDate(iso: string, now: number = Date.now(), locale: Locale = getLocale()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const sameYear = at.getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(
    locale,
    sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' },
  ).format(at)
}

/** 「2026年11月20日 9:10」の形。 */
export function formatDateTime(iso: string, locale: Locale = getLocale()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
}

/** 同じ日かを見分ける鍵（その端末の暦で）。 */
export function dayKey(iso: string): string {
  return new Date(iso).toDateString()
}
