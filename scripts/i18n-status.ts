// `bun run i18n:status`（SPEC_i18n_v01 8.3）。言語ごとの辞書の状態を出す。
//
//   bun run i18n:status            表を出す。9.2 の検査と余計なキーだけで落ちる（ふだんの検査と同じ）
//   bun run i18n:status --strict   出す前の検査。ベータの言語も、抜け 0・古い訳 0・重い文の確かめの記録が今の英語に合う、で通す
//                                  （本番へ出すスクリプト packages/cloud/scripts/release.ts と check:publish が呼ぶ）
//   bun run i18n:status --json     表の代わりに JSON
//
// 日本語と英語は、キーと置き場所の印がそろっていることを、型とテスト（i18n.test.ts）が見る。ここでも見る。
// 手引きの訳（8.6）も、scripts/i18n-docs.ts の checkDocs をここから呼ぶ（--strict ならベータの手引きの古い訳 0 まで）。

import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { LOCALE_INFO, type Locale } from '../packages/shared/src/locales'
import { APP_LOCALES, LOADERS } from '../packages/web/src/i18n/catalog'
import {
  checkMessage,
  type LocaleStatus,
  localeStatus,
  type ReviewLog,
  type SourceHashes,
} from '../packages/web/src/i18n/checks'
import { ja } from '../packages/web/src/i18n/locales/ja'
import { en } from '../packages/web/src/i18n/locales/en'
import { placeholders } from '../packages/web/src/i18n/message'
import { checkDocs, type DocsReport, formatSummary } from './i18n-docs'

const ROOT = resolve(import.meta.dir, '..')
export const LOCALES_DIR = join(ROOT, 'packages', 'web', 'src', 'i18n', 'locales')

function readJson<T>(path: string, empty: T): T {
  if (!existsSync(path)) return empty
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

export interface Report {
  /** 日本語と英語の問題（いつも落ちる）。 */
  primary: string[]
  beta: LocaleStatus[]
  /** 手引きの訳の検査（scripts/i18n-docs.ts）。problems は buildReport に渡した strict で決まる。 */
  docs: DocsReport
}

/** 日本語と英語: 同じキー、空でない、同じ置き場所の印、9.2 の文字の検査。 */
export function checkPrimary(
  jaDict: Readonly<Record<string, string>>,
  enDict: Readonly<Record<string, string>>,
): string[] {
  const problems: string[] = []
  const jaKeys = new Set(Object.keys(jaDict))
  for (const key of Object.keys(enDict)) if (!jaKeys.has(key)) problems.push(`en ${key}: not a Japanese key`)
  for (const key of jaKeys) {
    const jaText = jaDict[key] as string
    const enText = enDict[key]
    if (enText === undefined) {
      problems.push(`en ${key}: missing`)
      continue
    }
    for (const [name, text] of [
      ['ja', jaText],
      ['en', enText],
    ] as const) {
      try {
        placeholders(text)
      } catch (error) {
        problems.push(`${name} ${key}: ${(error as Error).message}`)
      }
    }
    // 日本語は英語の訳ではないが、置き場所の印と、入れてはいけない文字の決まりは同じ。
    // `<`・`>`・URL は、どちらかにあれば許す（日本語と英語は対で、本人とレビューが読む）。
    for (const p of checkMessage(key, jaText, enText)) {
      if (!/not in the English text|longer than/.test(p)) problems.push(`ja ${p}`)
    }
    for (const p of checkMessage(key, enText, enText)) problems.push(`en ${p}`)
  }
  return problems
}

export async function buildReport(strict = false): Promise<Report> {
  const beta: LocaleStatus[] = []
  for (const locale of APP_LOCALES) {
    if (LOCALE_INFO[locale].tier !== 'beta') continue
    const loader = LOADERS[locale] as () => Promise<Readonly<Partial<Record<string, string>>>>
    const messages = await loader()
    const dir = join(LOCALES_DIR, locale)
    const sources = readJson<SourceHashes>(join(dir, '_source.json'), {})
    const reviews = readJson<ReviewLog>(join(dir, '_review.json'), {})
    beta.push(localeStatus(locale, messages, en, sources, reviews))
  }
  return { primary: checkPrimary(ja, en), beta, docs: checkDocs({ strict }) }
}

/** 落ちる理由の並び。strict なら、ベータの抜け・古い訳・確かめの無い重い文も（手引きは buildReport の strict で）。 */
export function failures(report: Report, strict: boolean): string[] {
  const out = [...report.primary, ...report.docs.problems.map((p) => `docs ${p}`)]
  for (const s of report.beta) {
    out.push(...s.problems.map((p) => `${s.locale} ${p}`))
    if (!strict) continue
    if (s.missing.length > 0)
      out.push(`${s.locale}: ${s.missing.length} missing (e.g. ${s.missing.slice(0, 3).join(', ')})`)
    if (s.stale.length > 0) out.push(`${s.locale}: ${s.stale.length} stale (e.g. ${s.stale.slice(0, 3).join(', ')})`)
    if (s.unreviewed.length > 0)
      out.push(
        `${s.locale}: ${s.unreviewed.length} heavy keys not back-translated (e.g. ${s.unreviewed.slice(0, 3).join(', ')})`,
      )
  }
  return out
}

function table(report: Report): string {
  const rows = [
    ['locale', 'tier', 'translated', 'missing', 'stale', 'heavy unreviewed', 'problems'],
    ['ja', 'primary', String(Object.keys(ja).length), '0', '-', '-', '-'],
    ['en', 'primary', String(Object.keys(en).length), '0', '-', '-', String(report.primary.length)],
    ...report.beta.map((s) => [
      s.locale,
      'beta',
      `${s.translated}/${s.total}`,
      String(s.missing.length),
      String(s.stale.length),
      String(s.unreviewed.length),
      String(s.problems.length),
    ]),
  ]
  const missingLocales = (Object.keys(LOCALE_INFO) as Locale[]).filter((l) => !APP_LOCALES.includes(l))
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length))) ?? []
  const lines = rows.map((r) => r.map((c, i) => c.padEnd(widths[i] ?? 0)).join('  '))
  if (missingLocales.length > 0) lines.push(`no UI dictionary yet: ${missingLocales.join(', ')}`)
  return lines.join('\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const strict = args.includes('--strict')
  const report = await buildReport(strict)
  const failed = failures(report, strict)
  if (args.includes('--json')) console.log(JSON.stringify({ ...report, failures: failed }, null, 2))
  else {
    console.log(table(report))
    console.log(formatSummary(report.docs.summary))
    for (const f of failed.slice(0, 50)) console.log(`  ✗ ${f}`)
    if (failed.length > 50) console.log(`  … and ${failed.length - 50} more`)
    console.log(
      failed.length === 0 ? `i18n:status${strict ? ' --strict' : ''}: OK` : `i18n:status: ${failed.length} problem(s)`,
    )
  }
  process.exit(failed.length === 0 ? 0 : 1)
}
