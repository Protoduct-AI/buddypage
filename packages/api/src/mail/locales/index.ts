import type { Locale } from '@app/shared'
import { de } from './de'
import { en } from './en'
import { es } from './es'
import { fr } from './fr'
import { id } from './id'
import { ja } from './ja'
import { ko } from './ko'
import { ptBR } from './pt-BR'
import type { MailTexts } from './types'
import { zhHans } from './zh-Hans'
import { zhHant } from './zh-Hant'

export type { MailTextKey, MailTexts } from './types'
export { MAIL_TEXT_KEYS } from './types'

/** 10 の言語の表（どれも全部のキーを持つ。言語の一覧に1つ足すと、ここで型が落ちる）。 */
export const MAIL_TEXTS: Readonly<Record<Locale, MailTexts>> = {
  ja,
  en,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant,
  ko,
  es,
  fr,
  de,
  'pt-BR': ptBR,
  id,
}
