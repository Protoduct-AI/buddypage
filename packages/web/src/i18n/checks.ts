import { createHash } from 'node:crypto'
import type { Locale } from '@app/shared'
import { isHeavyKey } from './heavy-keys'
import { placeholders } from './message'

// 辞書の検査（SPEC_i18n_v01 8.3、9.2）。テスト（i18n.test.ts）と、出す前の検査（scripts/i18n-status.ts）が使う。
// アプリのかたまりには入らない（画面のコードから import しない）。

export type Dict = Readonly<Partial<Record<string, string>>>
/** 訳した時の英語の文のハッシュ（キー → ハッシュ）。locales/<印>/_source.json。 */
export type SourceHashes = Readonly<Record<string, string>>
/** 重い文の訳し戻しの記録。locales/<印>/_review.json。 */
/** `hash` は確かめた時の英語の文、`text` は確かめた訳の文のハッシュ。どちらかが変われば、確かめ直し（レビュー: 寄稿で訳だけ変わる場合）。 */
export type ReviewLog = Readonly<
  Record<string, { hash: string; text: string; date: string; method: string; reviewer?: string }>
>

/** 英語の文のハッシュ（sha256 の頭 12 字）。訳が古いかを見る印。 */
export function textHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12)
}

// 訳に入れてはいけない文字: 制御文字（改行を含む）、向きを変える文字、幅の無い文字、行・段落の区切り、BOM。
// メールのひな形の「消す文字」（packages/api/src/mail/templates.ts の STRIP_RANGES）と同じ範囲。
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
]
const hex4 = (n: number) => `\\u${n.toString(16).padStart(4, '0')}`
const UNSAFE = new RegExp(`[${UNSAFE_RANGES.map(([a, b]) => (a === b ? hex4(a) : `${hex4(a)}-${hex4(b)}`)).join('')}]`)

// リンクに見える形を丸ごと拾う（scheme つきの URL、`www.`、`mailto:`・`javascript:`・`vbscript:`、MIME の形の続く `data:`（ふつうの語の「Data:」は拾わない）、scheme の無いドメイン
// `evil.test/login`）。元の英語に「同じもの」が丸ごとある場合だけ許す（9.2）。
const URL_LIKE =
  /(?:\b(?:https?|ftp):\/\/|\bwww\.|\b(?:mailto|javascript|vbscript):|\bdata:[a-z]+\/[a-z0-9.+-]+[;,])[^\s<>"'（）()「」]*|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/[^\s<>"'（）()「」]*)?/gi

/** 比べるための形（大文字と小文字、末尾の句読点を揃える）。 */
const normalizeLink = (link: string): string => link.toLowerCase().replace(/[.,;:!?。、]+$/, '')

/**
 * 1つの訳を、元の英語と比べて見る（9.2）。問題の文の並びを返す（無ければ空）。
 * - 置き場所の印（`{name}`、数の形）が元と同じ。
 * - URL・`<`・`>`・`javascript:` が無い（元の英語に同じものがある場合を除く）。
 * - 向きを変える文字・幅の無い文字・制御文字が無い。
 * - 長さが英語の 3 倍＋20 字まで。空でない。
 */
export function checkMessage(key: string, text: string, english: string): string[] {
  const problems: string[] = []
  if (!text.trim()) problems.push(`${key}: empty`)
  if (UNSAFE.test(text)) problems.push(`${key}: control, direction or zero-width character`)
  let mine: string[] = []
  try {
    mine = placeholders(text)
  } catch (error) {
    problems.push(`${key}: ${(error as Error).message}`)
  }
  let theirs: string[] = []
  try {
    theirs = placeholders(english)
  } catch {
    /* 英語の側の壊れは、英語の検査で出る */
  }
  if (mine.join(',') !== theirs.join(','))
    problems.push(`${key}: placeholders ${mine.join(',')} ≠ English ${theirs.join(',')}`)
  for (const ch of ['<', '>']) {
    if (text.includes(ch) && !english.includes(ch)) problems.push(`${key}: "${ch}" not in the English text`)
  }
  const englishUrls = new Set((english.match(URL_LIKE) ?? []).map(normalizeLink))
  for (const url of text.match(URL_LIKE) ?? []) {
    if (!englishUrls.has(normalizeLink(url))) problems.push(`${key}: link-like text "${url}" not in the English text`)
  }
  if ([...text].length > [...english].length * 3 + 20) problems.push(`${key}: longer than 3× English + 20`)
  return problems
}

export interface LocaleStatus {
  locale: Locale
  total: number
  translated: number
  missing: string[]
  /** 英語の文が、訳した時から変わったキー（`_source.json` に無いものを含む）。 */
  stale: string[]
  /** 重い文で、今の英語の文に合う訳し戻しの記録が無いキー。 */
  unreviewed: string[]
  /** 9.2 の検査と、余計なキー（ふだんの検査でも落ちる）。 */
  problems: string[]
}

/** ベータの言語の辞書の状態（8.3）。 */
export function localeStatus(
  locale: Locale,
  messages: Dict,
  english: Readonly<Record<string, string>>,
  sources: SourceHashes,
  reviews: ReviewLog,
): LocaleStatus {
  const keys = Object.keys(english)
  const status: LocaleStatus = {
    locale,
    total: keys.length,
    translated: 0,
    missing: [],
    stale: [],
    unreviewed: [],
    problems: [],
  }
  for (const key of Object.keys(messages)) {
    if (!(key in english)) status.problems.push(`${key}: not an English key`)
  }
  for (const key of keys) {
    const text = messages[key]
    const en = english[key] as string
    if (text === undefined) {
      status.missing.push(key)
      continue
    }
    status.translated++
    status.problems.push(...checkMessage(key, text, en))
    const hash = textHash(en)
    if (sources[key] !== hash) status.stale.push(key)
    const review = reviews[key]
    if (isHeavyKey(key) && (review?.hash !== hash || review.text !== textHash(text))) status.unreviewed.push(key)
  }
  return status
}
