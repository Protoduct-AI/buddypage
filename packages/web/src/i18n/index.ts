import { FALLBACK_LOCALE, type Locale, PRODUCT } from '@app/shared'
import { APP_LOCALES, LOADERS, type Messages } from './catalog'
import { formatNumber, pluralCategory } from './format'
import { getLocale, setActiveLocale } from './locale'
import type { MessageKey } from './locales/ja'
import { renderMessage } from './message'

// 画面の言葉の入口。部品は、文を直に書かず `t('…')` を呼ぶ（SPEC_i18n_v01 8.2）。
// 依存を足さない、小さな作り。辞書は言語ごとのかたまり（catalog.ts）で、起動のとき（main.tsx）に
// 画面の言語の辞書を読んでから描く。ベータの言語で欠けた文は、英語で出す。

export type { Locale, MessageKey }
export type { Messages }
export { APP_LOCALES }
export { getLocale, isAppLocale, preferredLocale, setLocale } from './locale'
export {
  compareText,
  dateTimeFormat,
  formatDate,
  formatList,
  formatNumber,
  formatRelative,
  numberFormat,
  relativeTimeFormat,
} from './format'

const loaded: Partial<Record<Locale, Messages>> = {}

/** 読んだ辞書を覚える（起動のときと、テストの準備）。 */
export function registerMessages(locale: Locale, messages: Messages): void {
  loaded[locale] = messages
}

/** その言語の辞書を読んだか。 */
export const hasMessages = (locale: Locale): boolean => loaded[locale] !== undefined

async function load(locale: Locale): Promise<void> {
  if (loaded[locale]) return
  const loader = LOADERS[locale]
  if (!loader) throw new Error(`no messages for ${locale}`)
  registerMessages(locale, await loader())
}

/**
 * 画面の言語の辞書を読む（ベータの言語なら、欠けた文のための英語も）。読めなければ英語で描く（9.4）。
 * 英語も読めなければ投げる（呼ぶ側が、決まった文の「画面を開けませんでした」を出す。lib/startup.ts）。
 * 戻り値は、描く言語。
 */
export async function loadMessages(locale: Locale = getLocale()): Promise<Locale> {
  try {
    await Promise.all(
      locale === 'ja' || locale === FALLBACK_LOCALE ? [load(locale)] : [load(locale), load(FALLBACK_LOCALE)],
    )
    return locale
  } catch (error) {
    if (locale === FALLBACK_LOCALE) throw error
    console.warn(`messages for ${locale} could not load; showing English`, error)
    await load(FALLBACK_LOCALE)
    setActiveLocale(FALLBACK_LOCALE)
    return FALLBACK_LOCALE
  }
}

/**
 * 言葉を引く。`{名前}` の所に `vars` の値を入れる。`{count, plural, …}` は数で形を選ぶ（message.ts）。
 * `{product}` は、いつも製品の名前。その言語に無い文は英語。辞書をどれも読んでいなければ投げる。
 */
export function t(key: MessageKey, vars: Record<string, string | number> = {}, locale: Locale = getLocale()): string {
  const own = loaded[locale]?.[key]
  const text = own ?? loaded[FALLBACK_LOCALE]?.[key]
  if (text === undefined) {
    if (!loaded[locale] && !loaded[FALLBACK_LOCALE]) throw new Error(`messages for ${locale} are not loaded`)
    return key
  }
  const used: Locale = own === undefined ? FALLBACK_LOCALE : locale
  return renderMessage(
    text,
    { product: PRODUCT.name, ...vars },
    (n) => pluralCategory(n, used),
    (n) => formatNumber(n, undefined, used),
  )
}

/**
 * 日本語と英語しか持たない古い所（メールの設定）に渡す言語。日本語のほかは英語。
 * TI-5（メール）で、その所が全部の言語を持ったら外す（クラウド版の差し込み口は TI-6 で外した）。
 */
export const legacyLocale = (): 'ja' | 'en' => (getLocale() === 'ja' ? 'ja' : 'en')
