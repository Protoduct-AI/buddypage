import type { Locale } from '@app/shared'
import { getLocale } from './locale'

// 日付・数・並べ方・数の形は、ここからだけ `Intl` を呼ぶ（SPEC_i18n_v01 4.2 A6、8.2 の決まり3）。
// 言語は、いつも画面の言語（getLocale）。呼ぶ側で言語を選ばない（`'ja-JP'` と `'en-US'` の2択などにしない）。
// 作り直しを減らすため、言語と形の組ごとに `Intl` の部品を覚えておく。

const cache = new Map<string, unknown>()
function cached<T>(kind: string, locale: Locale, options: object | undefined, make: () => T): T {
  const id = `${kind}|${locale}|${options ? JSON.stringify(options) : ''}`
  let hit = cache.get(id) as T | undefined
  if (hit === undefined) {
    hit = make()
    cache.set(id, hit)
  }
  return hit
}

export function dateTimeFormat(
  options?: Intl.DateTimeFormatOptions,
  locale: Locale = getLocale(),
): Intl.DateTimeFormat {
  return cached('dt', locale, options, () => new Intl.DateTimeFormat(locale, options))
}

export function numberFormat(options?: Intl.NumberFormatOptions, locale: Locale = getLocale()): Intl.NumberFormat {
  return cached('num', locale, options, () => new Intl.NumberFormat(locale, options))
}

export function relativeTimeFormat(
  options: Intl.RelativeTimeFormatOptions = { numeric: 'auto' },
  locale: Locale = getLocale(),
): Intl.RelativeTimeFormat {
  return cached('rel', locale, options, () => new Intl.RelativeTimeFormat(locale, options))
}

/** 日付と時刻。値が壊れていれば空の文字。 */
export function formatDate(
  value: Date | number | string,
  options?: Intl.DateTimeFormatOptions,
  locale: Locale = getLocale(),
): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return dateTimeFormat(options, locale).format(date)
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale: Locale = getLocale()): string {
  return numberFormat(options, locale).format(value)
}

/** 「A、B、C」「A, B, and C」のような並べ方。 */
export function formatList(
  items: readonly string[],
  options: Intl.ListFormatOptions = { style: 'long', type: 'conjunction' },
  locale: Locale = getLocale(),
): string {
  return cached('list', locale, options, () => new Intl.ListFormat(locale, options)).format(items)
}

/** 「3 分前」「in 2 days」のような、今からの時。 */
export function formatRelative(
  value: number,
  unit: Intl.RelativeTimeFormatUnit,
  options: Intl.RelativeTimeFormatOptions = { numeric: 'auto' },
  locale: Locale = getLocale(),
): string {
  return relativeTimeFormat(options, locale).format(value, unit)
}

/** 名前の並べ方（大文字と小文字、数の大きさを、その言語のやり方で比べる）。 */
export function compareText(
  a: string,
  b: string,
  options?: Intl.CollatorOptions,
  locale: Locale = getLocale(),
): number {
  return cached('coll', locale, options, () => new Intl.Collator(locale, options)).compare(a, b)
}

/** 数の形（`one`・`other` など。CLDR の決まり）。辞書の `{count, plural, …}` を読むのに使う。 */
export function pluralCategory(value: number, locale: Locale = getLocale()): Intl.LDMLPluralRule {
  return cached('plural', locale, undefined, () => new Intl.PluralRules(locale)).select(value)
}
