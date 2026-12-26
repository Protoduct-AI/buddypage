// 手引き（docs）の訳の検査（SPEC i18n 8.6 の D4〜D7、8.3）。
//
//   bun run i18n:docs                      ふだんの検査（`bun run test` からも、scripts/i18n-docs.test.ts が回す）
//   bun run i18n:docs -- --strict          出す前の検査（ベータの言語の訳も、全部が今の元に合っていること）
//   bun scripts/i18n-docs.ts --stamp docs/en/agents.md [--machine=yes|no]
//                                          元のハッシュを書き直す。**訳を元と見比べて直した後だけ**使う
//
// 決まり:
//   1. 訳したファイルの1行めに `<!-- i18n: source=<元の道> sha256=<元の中身のハッシュの頭 12 字> machine=yes|no -->`。
//      英語（docs/en/*.md）の元は日本語（docs/*.md）。ベータの言語（docs/<印>/*.md）の元は英語（docs/en/*.md。
//      README.md だけは根の README.md）。
//   2. ハッシュは、公開用の木に出る形で取る（`oss-export:private` の間を落とし、この頭の行と言語の並びの2行を除いた後）。
//      手元と公開用の木で、同じ値になる。
//   3. ふだん: 英語のハッシュが今の日本語に合う。ベータの言語は、元の無い余計なファイルが無い、頭の行がある、
//      コードの塊（``` の中）が英語のものと一字も違わない（順も数も。D6）、リンクの先が言語のフォルダの違いのほかは同じ
//      （`#` から後の見出しの印は言語で変わるので比べない）、英語版へのリンクのある機械翻訳の注記の1行がある（D7）。
//   4. 出す前（--strict）: ベータの言語の訳も、全部が今の英語に合う（古い訳 0）。
//   5. README の言語の並び（`<!-- i18n:languages -->` の次の行）は、今ある README の言語だけを、英語・日本語・ほか
//      （言語の一覧の順）に並べる。
//      根の README.md、docs/README.ja.md、docs/<印>/README.md の全部で見る。

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { LOCALE_INFO, LOCALES, type Locale } from '../packages/shared/src/locales'
import { ROOT } from './lib/files'
import { stripPrivate } from './lib/oss-private'

/** 言語の一覧（SPEC i18n 4.1 の順。印と、その言語での名前）。packages/shared/src/locales.ts から読む。 */
export const DOC_LOCALES: readonly (readonly [Locale, string])[] = LOCALES.map(
  (code) => [code, LOCALE_INFO[code].nativeName] as const,
)

export type DocLocale = Locale
/** ベータの言語（日本語と英語のほか）。手引きは docs/<印>/ に置く。 */
export const BETA_LOCALES = DOC_LOCALES.map(([code]) => code).filter((code) => code !== 'ja' && code !== 'en')

/** README の言語の並びの順（英語、日本語、それからベータの言語を一覧の順に）。 */
export const LANGUAGE_BAR_ORDER: readonly string[] = ['en', 'ja', ...BETA_LOCALES]

export const HEADER = /^<!-- i18n: source=(\S+) sha256=([0-9a-f]{12}) machine=(yes|no) -->$/
export const LANGUAGE_BAR_MARK = '<!-- i18n:languages -->'

export interface DocHeader {
  source: string
  sha256: string
  machine: 'yes' | 'no'
}

export interface DocsSummary {
  /** 英語の手引き: ファイルの数と、今の日本語に合っている数。 */
  english: { files: number; fresh: number }
  /** ベータの言語ごと: ファイルの数、今の英語に合っている数、古いファイル。 */
  beta: Record<string, { files: number; fresh: number; stale: string[] }>
  /** README がある言語（言語の並びの順）。 */
  readmeLanguages: string[]
}

export interface DocsReport {
  problems: string[]
  summary: DocsSummary
}

const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8')
const isFile = (root: string, path: string) => existsSync(join(root, path)) && statSync(join(root, path)).isFile()

/** 1行めの頭の行。無い・形が違えば null。 */
export function parseHeader(text: string): DocHeader | null {
  const m = HEADER.exec(text.split('\n', 1)[0] ?? '')
  return m ? { source: m[1] as string, sha256: m[2] as string, machine: m[3] as 'yes' | 'no' } : null
}

/** 言語の並びの2行（印と、次の行）を除く。 */
function withoutLanguageBar(lines: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim() === LANGUAGE_BAR_MARK) {
      i++
      continue
    }
    out.push(lines[i] as string)
  }
  return out
}

/** ハッシュを取る形: 公開用の木の中身（手元だけの段落を落とす）から、頭の行と言語の並びを除いたもの。 */
export function hashableText(path: string, text: string): string {
  const lines = stripPrivate(path, text)
    .split('\n')
    .filter((line) => !HEADER.test(line))
  return withoutLanguageBar(lines).join('\n')
}

export const contentHash = (path: string, text: string) =>
  createHash('sha256').update(hashableText(path, text)).digest('hex').slice(0, 12)

/** 訳したファイルの、元の道。訳でないファイルは null。 */
export function expectedSource(path: string): string | null {
  const m = /^docs\/([^/]+)\/([^/]+\.md)$/.exec(path)
  if (!m) return null
  const [, lang, name] = m as unknown as [string, string, string]
  if (lang === 'en') return `docs/${name}`
  if ((BETA_LOCALES as string[]).includes(lang)) return name === 'README.md' ? 'README.md' : `docs/en/${name}`
  return null
}

/** その言語の README の道。 */
export const readmePath = (lang: string) =>
  lang === 'en' ? 'README.md' : lang === 'ja' ? 'docs/README.ja.md' : `docs/${lang}/README.md`

/** コードの塊（``` か ~~~ の囲み）。開きの行の字下げは除く。囲みの行も含む。 */
export function codeBlocks(text: string): string[] {
  const blocks: string[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(`{3,}|~{3,})/.exec(lines[i] as string)
    if (!open) continue
    const indent = (open[1] as string).length
    const fence = open[2] as string
    const body = [(lines[i] as string).slice(indent)]
    let j = i + 1
    for (; j < lines.length; j++) {
      const line = lines[j] as string
      body.push(line.slice(Math.min(indent, line.length - line.trimStart().length)))
      if (new RegExp(`^\\s*${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(line)) break
    }
    blocks.push(body.join('\n'))
    i = j
  }
  return blocks
}

/** コードの塊の外の行（塊の中は空の行に置き換える。行の番号はそのまま）。 */
function proseLines(text: string): string[] {
  const lines = text.split('\n')
  let fence: string | null = null
  return lines.map((line) => {
    const m = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence === null && m) {
      fence = m[1] as string
      return ''
    }
    if (fence !== null) {
      if (new RegExp(`^\\s*${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(line)) fence = null
      return ''
    }
    return line
  })
}

const LINK = /!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g

/** 1行の中のリンクの先（`code` の中は除く）。 */
const linksIn = (line: string) => [...line.replace(/`[^`]*`/g, '').matchAll(LINK)].map((m) => m[1] as string)

/** リンクの先を、根からの道にする（外の URL はそのまま、`#` から後は落とす）。 */
export function resolveLink(from: string, target: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return target
  const path = target.split('#')[0] as string
  if (path === '') return '#'
  return posix.normalize(posix.join(posix.dirname(from), path))
}

/** 言語のフォルダの違いを消す（英語とベータの言語の手引き・README を、同じ印にする）。 */
function sameAcrossLanguages(path: string): string {
  if (path === 'README.md') return 'docs/{lang}/README.md'
  const langs = ['en', ...BETA_LOCALES].join('|')
  return path.replace(new RegExp(`^docs/(?:${langs})/`), 'docs/{lang}/')
}

/** 言語の並びの、期待する行（そのファイルから見たリンク。自分の言語は太字でリンクなし）。 */
export function expectedLanguageBar(file: string, langs: readonly string[]): string {
  return langs
    .map((lang) => {
      const name = DOC_LOCALES.find(([code]) => code === lang)?.[1] ?? lang
      const target = readmePath(lang)
      if (target === file) return `**${name}**`
      return `[${name}](${posix.relative(posix.dirname(file), target)})`
    })
    .join(' · ')
}

function listMd(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return []
  return readdirSync(join(root, dir))
    .sort()
    .map((name) => `${dir}/${name}`)
}

/** 手引きの訳を検査する。`strict` は出す前（ベータの言語の古い訳も落とす）。 */
export function checkDocs({ strict = false, root = ROOT }: { strict?: boolean; root?: string } = {}): DocsReport {
  const problems: string[] = []
  const summary: DocsSummary = { english: { files: 0, fresh: 0 }, beta: {}, readmeLanguages: [] }

  const headerOf = (path: string, text: string, source: string): DocHeader | null => {
    const header = parseHeader(text)
    if (!header) {
      problems.push(
        `${path}: 1行めに頭の行が無い（\`<!-- i18n: source=${source} sha256=… machine=yes|no -->\`。元と見比べてから \`bun scripts/i18n-docs.ts --stamp ${path}\`）`,
      )
      return null
    }
    if (header.source !== source) {
      problems.push(`${path}: 頭の行の元が ${header.source}（${source} のはず）`)
      return null
    }
    return header
  }

  // 英語: 元は日本語。今の日本語に合うこと（ふだんから）。
  for (const path of listMd(root, 'docs/en')) {
    const source = expectedSource(path)
    if (!source || !isFile(root, path)) {
      problems.push(`${path}: 手引きの訳として扱えない（docs/en/ の下は *.md のファイルだけ）`)
      continue
    }
    summary.english.files++
    if (!isFile(root, source)) {
      problems.push(`${path}: 元の日本語（${source}）が無い`)
      continue
    }
    const header = headerOf(path, read(root, path), source)
    if (!header) continue
    if (header.sha256 === contentHash(source, read(root, source))) summary.english.fresh++
    else
      problems.push(
        `${path}: 日本語（${source}）が、訳した時から変わっている。英語を見直して直し、\`bun scripts/i18n-docs.ts --stamp ${path}\``,
      )
  }

  // ベータの言語: 元は英語。
  for (const lang of BETA_LOCALES) {
    const files = listMd(root, `docs/${lang}`)
    if (files.length === 0) continue
    const state = { files: 0, fresh: 0, stale: [] as string[] }
    summary.beta[lang] = state
    for (const path of files) {
      const source = expectedSource(path)
      if (!source || !isFile(root, path)) {
        problems.push(`${path}: 余計なファイル（docs/${lang}/ の下は、英語の元がある *.md だけ）`)
        continue
      }
      if (!isFile(root, source)) {
        problems.push(`${path}: 余計なファイル（英語の元 ${source} が無い）`)
        continue
      }
      state.files++
      const text = read(root, path)
      const sourceText = read(root, source)
      const header = headerOf(path, text, source)
      if (header) {
        if (header.sha256 === contentHash(source, sourceText)) state.fresh++
        else {
          state.stale.push(path)
          if (strict)
            problems.push(
              `${path}: 英語（${source}）が、訳した時から変わっている（出す前の検査）。訳を直し、\`bun scripts/i18n-docs.ts --stamp ${path}\``,
            )
        }
      }
      problems.push(...compareWithEnglish(path, stripPrivate(path, text), source, stripPrivate(source, sourceText)))
    }
  }

  // README の言語の並び。
  const langs = LANGUAGE_BAR_ORDER.filter((lang) => isFile(root, readmePath(lang)))
  summary.readmeLanguages = langs
  for (const lang of langs) {
    const file = readmePath(lang)
    const lines = read(root, file).split('\n')
    const at = lines.findIndex((line) => line.trim() === LANGUAGE_BAR_MARK)
    const expected = expectedLanguageBar(file, langs)
    if (at < 0) problems.push(`${file}: 言語の並びが無い（\`${LANGUAGE_BAR_MARK}\` の次の行に: ${expected}）`)
    else if ((lines[at + 1] ?? '').trim() !== expected)
      problems.push(`${file}:${at + 2}: 言語の並びが、今ある README と合わない。期待: ${expected}`)
  }

  return { problems, summary }
}

/** ベータの訳と英語を比べる（D6 のコードの塊、リンクの先、D7 の注記の1行）。中身は公開用の形。 */
export function compareWithEnglish(path: string, text: string, source: string, sourceText: string): string[] {
  const problems: string[] = []
  const mine = codeBlocks(text)
  const theirs = codeBlocks(sourceText)
  if (mine.length !== theirs.length)
    problems.push(`${path}: コードの塊の数が英語と違う（${mine.length} と ${theirs.length}。D6）`)
  else
    mine.forEach((block, i) => {
      if (block !== theirs[i])
        problems.push(`${path}: ${i + 1} 番めのコードの塊が、英語（${source}）と違う（一字も変えない。D6）`)
    })

  const lines = withoutLanguageBar(proseLines(text).filter((line) => !HEADER.test(line)))
  // D7: 最初の `## ` の見出しまでに、英語版へのリンクのある1行（機械翻訳の注記）。
  const firstSection = lines.findIndex((line) => /^##\s/.test(line))
  const top = firstSection < 0 ? lines.length : firstSection
  const noteAt = lines.slice(0, top).findIndex((line) => linksIn(line).some((t) => resolveLink(path, t) === source))
  if (noteAt < 0)
    problems.push(
      `${path}: 頭に、機械翻訳の注記と英語版（${source}）へのリンクの1行が無い（最初の \`## \` の見出しより前。D7）`,
    )

  const targets = (file: string, ls: string[]) =>
    ls.flatMap((line) => linksIn(line)).map((t) => sameAcrossLanguages(resolveLink(file, t)))
  const mineLinks = targets(
    path,
    lines.filter((_, i) => i !== noteAt),
  )
  const theirLinks = targets(source, withoutLanguageBar(proseLines(sourceText).filter((line) => !HEADER.test(line))))
  if (mineLinks.join('\n') !== theirLinks.join('\n')) {
    const k = mineLinks.findIndex((t, i) => t !== theirLinks[i])
    const at = k < 0 ? Math.min(mineLinks.length, theirLinks.length) : k
    problems.push(
      `${path}: リンクの先が英語と違う（${at + 1} 番め: ${mineLinks[at] ?? '（無い）'} と ${theirLinks[at] ?? '（無い）'}。言語のフォルダの違いのほかは同じにする）`,
    )
  }
  return problems
}

/**
 * 頭の行を書き直す（無ければ1行めに足す）。元と見比べて、訳を直した後だけ使う。
 * machine を渡さなければ、今の値のまま（新しく足すときは、英語は no、ベータの言語は yes）。
 */
export function stampDoc(
  path: string,
  { root = ROOT, machine }: { root?: string; machine?: 'yes' | 'no' } = {},
): DocHeader {
  const source = expectedSource(path)
  if (!source) throw new Error(`i18n-docs: ${path} は手引きの訳ではない（docs/en/*.md か docs/<印>/*.md）`)
  if (!isFile(root, path)) throw new Error(`i18n-docs: ${path} が無い`)
  if (!isFile(root, source)) throw new Error(`i18n-docs: 元の ${source} が無い`)
  const text = read(root, path)
  const current = parseHeader(text)
  const header: DocHeader = {
    source,
    sha256: contentHash(source, read(root, source)),
    machine: machine ?? current?.machine ?? (path.startsWith('docs/en/') ? 'no' : 'yes'),
  }
  const line = `<!-- i18n: source=${header.source} sha256=${header.sha256} machine=${header.machine} -->`
  const rest = current ? text.slice(text.indexOf('\n') + 1) : text
  writeFileSync(join(root, path), `${line}\n${rest}`)
  return header
}

/** 結果の要約を、人が読む形に。 */
export function formatSummary(summary: DocsSummary): string {
  const out = [`英語の手引き: ${summary.english.fresh}/${summary.english.files} が今の日本語に合う`]
  for (const [lang, s] of Object.entries(summary.beta))
    out.push(
      `${lang}: ${s.fresh}/${s.files} が今の英語に合う${s.stale.length ? `（古い: ${s.stale.join('、')}）` : ''}`,
    )
  if (Object.keys(summary.beta).length === 0) out.push('ベータの言語の手引き: まだ無い')
  out.push(`README の言語: ${summary.readmeLanguages.join('、')}`)
  return out.join('\n')
}

if (import.meta.main) {
  const args = process.argv.slice(2).filter((a) => a !== '--')
  const stampAt = args.indexOf('--stamp')
  if (stampAt >= 0) {
    const machineArg = args.find((a) => a.startsWith('--machine='))?.slice('--machine='.length)
    if (machineArg !== undefined && machineArg !== 'yes' && machineArg !== 'no') {
      console.error('i18n-docs: --machine= は yes か no')
      process.exit(2)
    }
    const paths = args.filter((a, i) => i > stampAt && !a.startsWith('--'))
    if (paths.length === 0) {
      console.error(
        '使い方: bun scripts/i18n-docs.ts --stamp <docs/en/x.md ほか> [--machine=yes|no]（元と見比べた後だけ）',
      )
      process.exit(2)
    }
    try {
      for (const path of paths) {
        const h = stampDoc(path, { machine: machineArg })
        console.log(`i18n-docs: ${path}: source=${h.source} sha256=${h.sha256} machine=${h.machine}`)
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    }
    process.exit(0)
  }
  const strict = args.includes('--strict')
  const { problems, summary } = checkDocs({ strict })
  console.log(formatSummary(summary))
  for (const p of problems) console.error(`i18n-docs: ${p}`)
  console.log(
    problems.length === 0
      ? `i18n-docs: 通過${strict ? '（出す前の検査）' : ''}`
      : `i18n-docs: ${problems.length} 件${strict ? '（出す前の検査）' : ''}`,
  )
  process.exit(problems.length === 0 ? 0 : 1)
}
