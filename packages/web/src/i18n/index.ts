import { PRODUCT, storageKey } from '@app/shared'
import { en } from './en'
import { type MessageKey, ja } from './ja'

// 画面の言葉の入口。部品は、文を直に書かず `t('…')` を呼ぶ。
// 依存を足さない、小さな作り。言葉が増えて足りなくなったら、仕様設計に言う。

export type { MessageKey }
export const LOCALES = ['ja', 'en'] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = 'ja'

const MESSAGES: Record<Locale, Record<MessageKey, string>> = { ja, en }
const KEY = storageKey('locale')

const isLocale = (value: unknown): value is Locale => (LOCALES as readonly unknown[]).includes(value)

/** 利用者が選んだ言葉。無ければ、ブラウザーの言葉（日本語なら日本語、ほかは英語）。 */
export function getLocale(): Locale {
  try {
    const saved = localStorage.getItem(KEY)
    if (isLocale(saved)) return saved
  } catch {
    /* 保存が使えない → ブラウザーの言葉 */
  }
  if (typeof navigator === 'undefined' || !navigator.language) return DEFAULT_LOCALE
  return navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

export function setLocale(locale: Locale): void {
  try {
    localStorage.setItem(KEY, locale)
  } catch {
    /* 保存が使えなくても、この画面の間は切り替える */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}

/** 言葉を引く。`{名前}` の所に `vars` の値を入れる。`{product}` は、いつも製品の名前。 */
export function t(key: MessageKey, vars: Record<string, string | number> = {}, locale: Locale = getLocale()): string {
  const all: Record<string, string | number> = { product: PRODUCT.name, ...vars }
  return MESSAGES[locale][key].replace(/\{(\w+)\}/g, (whole, name: string) => (name in all ? String(all[name]) : whole))
}
