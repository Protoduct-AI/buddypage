import { FALLBACK_LOCALE, type Locale, isLocale, pickLocale, storageKey } from '@app/shared'
import { APP_LOCALES } from './catalog'

// 画面の言語を決める所（SPEC_i18n_v01 4.2 A1）。辞書の読み込みは index.ts、日付と数の形は format.ts。

const KEY = storageKey('locale')

/** 辞書が読めずに、ほかの言語で描いているとき、その言語（index.ts の loadMessages が入れる）。 */
let active: Locale | null = null

/** 画面に出せる言語か（言語の一覧にあり、辞書もある）。 */
export const isAppLocale = (value: unknown): value is Locale =>
  isLocale(value) && (APP_LOCALES as readonly Locale[]).includes(value)

/** 選ばれた言語（辞書を読む前）。(1) この端末で選んだもの (2) ブラウザーの言語の並び (3) 英語。 */
export function preferredLocale(): Locale {
  try {
    const saved = localStorage.getItem(KEY)
    if (isAppLocale(saved)) return saved
  } catch {
    /* 保存が使えない → ブラウザーの言語 */
  }
  if (typeof navigator === 'undefined') return FALLBACK_LOCALE
  const tags = navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : []
  return pickLocale(tags, APP_LOCALES) ?? FALLBACK_LOCALE
}

/** いま画面に出している言語。 */
export function getLocale(): Locale {
  return active ?? preferredLocale()
}

/** 辞書を読めずに別の言語で描くときに、index.ts が呼ぶ（null で戻す）。 */
export function setActiveLocale(locale: Locale | null): void {
  active = locale
  if (locale && typeof document !== 'undefined') document.documentElement.lang = locale
}

/** 利用者が選んだ言語を、この端末に残す。画面は読み直して切り替える（呼ぶ側）。 */
export function setLocale(locale: Locale): void {
  try {
    localStorage.setItem(KEY, locale)
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
  }
  active = null
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}
