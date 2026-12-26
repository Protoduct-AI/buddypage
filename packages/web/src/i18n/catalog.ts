import { LOCALES, type Locale } from '@app/shared'
import type { MessageKey } from './locales/ja'

// 画面の辞書の置き場（SPEC_i18n_v01 8.2 の決まり1）。言語ごとに別のかたまりにして、使う言語だけを読む。
// 言語を足すときは、locales/<印>/index.ts（`export const messages`）を作り、ここに1行足す。
// 日本語と英語は全部のキーを持つ（型が見張る）。ベータの言語は、欠けてよい（欠けた文は英語で出る）。

export type Messages = Readonly<Partial<Record<MessageKey, string>>>

export const LOADERS: Partial<Record<Locale, () => Promise<Messages>>> = {
  ja: () => import('./locales/ja').then((m) => m.ja),
  en: () => import('./locales/en').then((m) => m.en),
  'zh-Hans': () => import('./locales/zh-Hans').then((m) => m.messages),
  'zh-Hant': () => import('./locales/zh-Hant').then((m) => m.messages),
  ko: () => import('./locales/ko').then((m) => m.messages),
  es: () => import('./locales/es').then((m) => m.messages),
  'pt-BR': () => import('./locales/pt-BR').then((m) => m.messages),
  fr: () => import('./locales/fr').then((m) => m.messages),
  de: () => import('./locales/de').then((m) => m.messages),
  id: () => import('./locales/id').then((m) => m.messages),
}

/** 画面に出せる言語（辞書のあるもの）。並びは言語の一覧（@app/shared の LOCALES）の順。 */
export const APP_LOCALES: readonly Locale[] = LOCALES.filter((locale) => locale in LOADERS)
