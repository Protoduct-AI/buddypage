// The language of the setup / upgrade CLI (SPEC i18n 4.6). English and Japanese.
//
// Language: `--lang=ja|en` (or `--lang ja`) → environment (`LC_ALL`, then `LANG`; a value starting with `ja` is Japanese) → English.
// The text lives in the tables ja.ts and en.ts with `{name}` placeholders. Both tables have the same keys and placeholders
// (scripts/messages.test.ts).

import { en } from './en'
import { ja } from './ja'

export type Lang = 'ja' | 'en'
export type MessageKey = keyof typeof ja
export const LANGS: readonly Lang[] = ['ja', 'en']
export const TABLES: Readonly<Record<Lang, Readonly<Record<MessageKey, string>>>> = { ja, en }

let current: Lang = 'en'

export const setLang = (lang: Lang) => {
  current = lang
}
export const getLang = (): Lang => current

const isLang = (v: string): v is Lang => (LANGS as readonly string[]).includes(v)

/** The value of `--lang` (`--lang=ja` or `--lang ja`). undefined when absent. */
export function langArg(argv: readonly string[]): string | undefined {
  for (const [i, a] of argv.entries()) {
    if (a.startsWith('--lang=')) return a.slice('--lang='.length)
    if (a === '--lang') return argv[i + 1] ?? ''
  }
  return undefined
}

/** The language from the environment: the first non-empty of LC_ALL and LANG; `ja…` is Japanese, anything else English. */
export function envLang(env: Readonly<Record<string, string | undefined>>): Lang {
  const v = env.LC_ALL || env.LANG || ''
  return v.toLowerCase().startsWith('ja') ? 'ja' : 'en'
}

/** Decide the language. `ok: false` when `--lang` has a value other than ja / en (lang is then the environment's). */
export function resolveLang(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { lang: Lang; ok: boolean } {
  const a = langArg(argv)
  if (a === undefined) return { lang: envLang(env), ok: true }
  const v = a.toLowerCase()
  return isLang(v) ? { lang: v, ok: true } : { lang: envLang(env), ok: false }
}

/** The `{name}` placeholders in a message (each name once). */
export const placeholders = (text: string) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()

/** The message in the current language, with `{name}` replaced. Unknown placeholders stay as they are. */
export function t(key: MessageKey, vars: Readonly<Record<string, string | number>> = {}, lang: Lang = current): string {
  return TABLES[lang][key].replace(/\{(\w+)\}/g, (m, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : m,
  )
}

/** Join a list with the language's separator (、 / , ). */
export const list = (items: readonly string[]) => items.join(t('common.listSep'))
