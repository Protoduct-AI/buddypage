// 訳の印を書く道具（SPEC_i18n_v01 8.3、8.5）。手で JSON を書かずに、今の英語の文のハッシュを記録する。
//
//   bun scripts/i18n-stamp.ts source <印> [キー…]
//       locales/<印>/_source.json に、訳したキーの「今の英語の文のハッシュ」を書く。キーを書かなければ、
//       まだ印の無いキーだけ（全部を書き直すのは --force）。英語を見て訳し直した後にだけ使う（古い訳のまま印を新しくしない）。
//   bun scripts/i18n-stamp.ts review <印> --method <確かめ方> --reviewer <だれ> --date YYYY-MM-DD --table <表> --keys <ファイル>
//       locales/<印>/_review.json に、重い文の訳し戻しの確かめの記録を書く。<表> は確かめに出した表（下の heavy の出力。
//       キー、英語、訳）、<ファイル> は確かめが通ったキーを1行に1つ。表の英語と訳が今の辞書と1字でも違うキーは、
//       確かめた後に文が変わったので、何も書かずに止める（直した文は、もう一度確かめてから押す）。
//       重い文の一覧（heavy-keys.ts）に当たらないキー、表に無いキーも断る。
//
//   bun scripts/i18n-stamp.ts heavy <印> [--all]
//       訳し戻しを頼むための表（キー、英語、訳。タブ区切り）。既定は、今の英語に合う確かめの記録が無いものだけ。
//
// source・review は、辞書に無いキー・英語に無いキーは断る。

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isLocale, LOCALE_INFO, type Locale } from '../packages/shared/src/locales'
import { LOADERS } from '../packages/web/src/i18n/catalog'
import { type ReviewLog, textHash } from '../packages/web/src/i18n/checks'
import { isHeavyKey } from '../packages/web/src/i18n/heavy-keys'
import { en } from '../packages/web/src/i18n/locales/en'
import { LOCALES_DIR } from './i18n-status'

const english = en as Readonly<Record<string, string>>

function sorted<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))
}

function readJson<T>(path: string, empty: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : empty
}

export async function messagesOf(locale: Locale): Promise<Readonly<Partial<Record<string, string>>>> {
  const loader = LOADERS[locale]
  if (!loader) throw new Error(`${locale}: no dictionary in packages/web/src/i18n/catalog.ts`)
  return (await loader()) as Readonly<Partial<Record<string, string>>>
}

export function stampSource(
  current: Record<string, string>,
  messages: Readonly<Partial<Record<string, string>>>,
  keys: readonly string[],
): Record<string, string> {
  const out = { ...current }
  for (const key of keys) {
    if (!(key in english)) throw new Error(`${key}: not an English key`)
    if (messages[key] === undefined) throw new Error(`${key}: not translated`)
    out[key] = textHash(english[key] as string)
  }
  return sorted(out)
}

/** 表の1行（heavy の出力と同じ形。空白の並びは1つの空白にしてある）。 */
export interface ReviewedRow {
  key: string
  english: string
  text: string
}

export const flat = (text: string) => text.replace(/\s+/g, ' ')

export function parseTable(tsv: string): Map<string, ReviewedRow> {
  const rows = new Map<string, ReviewedRow>()
  for (const line of tsv.split('\n')) {
    if (line.trim() === '') continue
    const [key, english, text, ...rest] = line.split('\t')
    if (!key || english === undefined || text === undefined || rest.length > 0)
      throw new Error(`table: not "key<TAB>English<TAB>translation": ${line.slice(0, 80)}`)
    rows.set(key, { key, english, text })
  }
  return rows
}

export function stampReview(
  current: ReviewLog,
  messages: Readonly<Partial<Record<string, string>>>,
  rows: readonly ReviewedRow[],
  entry: { method: string; reviewer: string; date: string },
): ReviewLog {
  const out: Record<string, ReviewLog[string]> = { ...current }
  for (const { key, english: seenEnglish, text: seenText } of rows) {
    if (!(key in english)) throw new Error(`${key}: not an English key`)
    const text = messages[key]
    if (text === undefined) throw new Error(`${key}: not translated`)
    if (!isHeavyKey(key)) throw new Error(`${key}: not a heavy key (heavy-keys.ts)`)
    // 確かめた文と今の文が違えば、確かめは今の文に当たらない。1つでもあれば何も書かない。
    if (flat(english[key] as string) !== seenEnglish)
      throw new Error(`${key}: the English text changed since the review`)
    if (flat(text) !== seenText) throw new Error(`${key}: the translation changed since the review`)
    out[key] = { hash: textHash(english[key] as string), text: textHash(text), ...entry }
  }
  return sorted(out)
}

if (import.meta.main) {
  const [mode, code, ...rest] = process.argv.slice(2)
  if (!isLocale(code) || LOCALE_INFO[code].tier !== 'beta' || !['source', 'review', 'heavy'].includes(mode ?? '')) {
    console.error('usage: bun scripts/i18n-stamp.ts source|review|heavy <beta locale> …')
    process.exit(2)
  }
  const messages = await messagesOf(code)
  const dir = join(LOCALES_DIR, code)
  if (mode === 'heavy') {
    const reviews = readJson<ReviewLog>(join(dir, '_review.json'), {})
    for (const [key, text] of Object.entries(messages)) {
      if (text === undefined || !isHeavyKey(key)) continue
      const hash = textHash(english[key] as string)
      if (!rest.includes('--all') && reviews[key]?.hash === hash && reviews[key]?.text === textHash(text)) continue
      console.log(`${key}\t${flat(english[key] as string)}\t${flat(text)}`)
    }
  } else if (mode === 'source') {
    const path = join(dir, '_source.json')
    // キーを書かなければ、まだ印の無いキーだけ（英語が変わった後に回して、古い訳を「新しい」にしないため）。
    // 全部を書き直すのは --force のときだけ。
    const current = readJson<Record<string, string>>(path, {})
    const named = rest.filter((arg) => arg !== '--force')
    const keys =
      named.length > 0
        ? named
        : Object.keys(messages).filter((key) => rest.includes('--force') || current[key] === undefined)
    writeFileSync(path, `${JSON.stringify(stampSource(current, messages, keys), null, 2)}\n`)
    console.log(`${code}: stamped ${keys.length} key(s) in _source.json`)
  } else {
    const opt = (name: string) => {
      const at = rest.indexOf(`--${name}`)
      const value = at >= 0 ? rest[at + 1] : undefined
      if (!value) throw new Error(`--${name} is required`)
      return value
    }
    const date = opt('date')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date must be YYYY-MM-DD')
    const keys = readFileSync(opt('keys'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const table = parseTable(readFileSync(opt('table'), 'utf8'))
    const rows = keys.map((key) => {
      const row = table.get(key)
      if (!row) throw new Error(`${key}: not in the reviewed table`)
      return row
    })
    const path = join(dir, '_review.json')
    const next = stampReview(readJson(path, {}), messages, rows, {
      method: opt('method'),
      reviewer: opt('reviewer'),
      date,
    })
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`)
    console.log(`${code}: recorded ${keys.length} reviewed key(s) in _review.json`)
  }
}
